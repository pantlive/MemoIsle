import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const translateContentSource = await readFile(
  new URL("../translate-content.js", import.meta.url),
  "utf8",
);

function createHarness() {
  const documentListeners = new Map();
  const windowListeners = new Map();
  const storageListeners = new Set();
  let nextTimerId = 1;

  class FakeElement {
    constructor(tagName, ownerDocument, isShadowRoot = false) {
      this.tagName = tagName.toUpperCase();
      this.nodeType = isShadowRoot ? 11 : 1;
      this.ownerDocument = ownerDocument;
      this.parentElement = null;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.id = "";
      this.textContent = "";
      this.isContentEditable = false;
      this.isShadowRoot = isShadowRoot;
    }

    get isConnected() {
      let current = this;
      while (current) {
        if (current === this.ownerDocument.documentElement) {
          return true;
        }
        current = current.host || current.parentNode;
      }
      return false;
    }

    appendChild(child) {
      child.remove();
      child.parentNode = this;
      child.parentElement = this.isShadowRoot ? null : this;
      this.children.push(child);
      return child;
    }

    remove() {
      const parent = this.parentNode;
      if (parent) {
        parent.children = parent.children.filter((child) => child !== this);
      }
      this.parentNode = null;
      this.parentElement = null;
    }

    replaceChildren(...children) {
      for (const child of this.children) {
        child.parentNode = null;
        child.parentElement = null;
      }
      this.children = [];
      for (const child of children) {
        this.appendChild(child);
      }
    }

    attachShadow() {
      const shadow = new FakeElement("#shadow-root", this.ownerDocument, true);
      shadow.host = this;
      this.shadowRoot = shadow;
      return shadow;
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
    }

    addEventListener(type, listener) {
      const listeners = this.listeners.get(type) || [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }
  }

  const document = {
    nodeType: 9,
    activeElement: null,
    addEventListener(type, listener, options = false) {
      const listeners = documentListeners.get(type) || [];
      listeners.push({ listener, capture: options === true || options.capture === true });
      documentListeners.set(type, listeners);
    },
    removeEventListener(type, listener) {
      documentListeners.set(
        type,
        (documentListeners.get(type) || []).filter((entry) => entry.listener !== listener),
      );
    },
    createElement(tagName) {
      return new FakeElement(tagName, document);
    },
    getElementById(id) {
      const visit = (element) => {
        if (element.id === id) {
          return element;
        }
        for (const child of element.children) {
          const found = visit(child);
          if (found) {
            return found;
          }
        }
        return null;
      };
      return visit(document.documentElement);
    },
    getSelection() {
      return selection;
    },
  };
  document.documentElement = new FakeElement("html", document);
  document.body = new FakeElement("body", document);
  document.documentElement.appendChild(document.body);
  document.activeElement = document.body;
  const pageText = new FakeElement("p", document);
  document.body.appendChild(pageText);

  const selection = {
    text: "first selected passage",
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: pageText,
    focusNode: pageText,
    toString() {
      return this.text;
    },
    getRangeAt() {
      return {
        getBoundingClientRect() {
          return { left: 30, right: 90, top: 20, bottom: 35, width: 60, height: 15 };
        },
        getClientRects() {
          return [{ left: 30, right: 90, top: 20, bottom: 35, width: 60, height: 15 }];
        },
      };
    },
  };
  pageText.getRootNode = () => document;

  const window = {
    innerWidth: 1024,
    innerHeight: 768,
    getSelection: () => selection,
    addEventListener(type, listener, options = false) {
      const listeners = windowListeners.get(type) || [];
      listeners.push({ listener, capture: options === true || options.capture === true });
      windowListeners.set(type, listeners);
    },
    removeEventListener(type, listener) {
      windowListeners.set(
        type,
        (windowListeners.get(type) || []).filter((entry) => entry.listener !== listener),
      );
    },
    setTimeout(callback) {
      const timerId = nextTimerId;
      nextTimerId += 1;
      callback();
      return timerId;
    },
    clearTimeout() {},
  };
  const chrome = {
    runtime: {
      id: "memoisle-test-extension",
      lastError: null,
      sendMessage() {},
    },
    storage: {
      sync: {
        async get() {
          return {};
        },
      },
      onChanged: {
        addListener(listener) {
          storageListeners.add(listener);
        },
        removeListener(listener) {
          storageListeners.delete(listener);
        },
      },
    },
  };

  const context = vm.createContext({ chrome, document, window });
  const filename = fileURLToPath(new URL("../translate-content.js", import.meta.url));
  const inject = () => vm.runInContext(translateContentSource, context, { filename });
  const dispatchWindow = (type, overrides = {}) => {
    const event = {
      type,
      target: pageText,
      key: "",
      preventDefault() {},
      stopPropagation() {
        this.propagationStopped = true;
      },
      ...overrides,
    };
    for (const { listener, capture } of windowListeners.get(type) || []) {
      if (capture) {
        listener(event);
      }
    }
    if (!event.propagationStopped) {
      for (const { listener, capture } of documentListeners.get(type) || []) {
        if (!capture) {
          listener(event);
        }
      }
    }
    return event;
  };
  const dispatchDocument = (type) => {
    for (const { listener } of documentListeners.get(type) || []) {
      listener({ type, target: document });
    }
  };
  const hostElements = () => document.body.children.filter(
    (element) => element.id === "memoisle-translate-host",
  );
  const setSelection = (text) => {
    selection.text = text;
    selection.isCollapsed = !text;
  };

  return {
    chrome,
    document,
    documentListeners,
    dispatchDocument,
    dispatchWindow,
    hostElements,
    inject,
    selection,
    setSelection,
    storageListeners,
    windowListeners,
  };
}

test("首次划词和连续拖选都会显示 MemoIsle 图标", () => {
  const harness = createHarness();
  harness.inject();

  harness.dispatchWindow("pointerdown");
  harness.setSelection("first selected passage");
  harness.dispatchDocument("selectionchange");
  harness.dispatchWindow("pointerup");
  harness.dispatchWindow("mouseup");
  assert.equal(harness.hostElements().length, 1);

  harness.dispatchWindow("pointerdown");
  assert.equal(harness.hostElements().length, 0);
  harness.setSelection("second selected passage");
  harness.dispatchDocument("selectionchange");
  harness.dispatchWindow("pointerup");
  harness.dispatchWindow("mouseup");

  const hosts = harness.hostElements();
  assert.equal(hosts.length, 1);
  assert.equal(hosts[0].shadowRoot.children[0].textContent, "译");
});

test("页面阻止冒泡阶段事件时，捕获阶段仍能显示图标", () => {
  const harness = createHarness();
  harness.inject();
  harness.document.addEventListener("mouseup", (event) => event.stopPropagation());

  const captureListeners = harness.windowListeners.get("mouseup");
  assert.equal(captureListeners.some((entry) => entry.capture), true);
  harness.dispatchWindow("mouseup");

  assert.equal(harness.hostElements().length, 1);
});

test("selectionchange 在没有鼠标事件时也能显示图标", () => {
  const harness = createHarness();
  harness.inject();
  harness.setSelection("selected by keyboard");

  harness.dispatchDocument("selectionchange");

  assert.equal(harness.hostElements().length, 1);
});

test("重复注入后只有当前实例处理划词", () => {
  const harness = createHarness();
  harness.inject();
  harness.dispatchWindow("mouseup");
  harness.inject();
  assert.equal(harness.hostElements().length, 1);

  harness.setSelection("selected after reinjection");
  harness.dispatchWindow("mouseup");

  assert.equal(harness.hostElements().length, 1);
  assert.equal(harness.windowListeners.get("mouseup").length, 1);
});

test("扩展运行时失效后旧实例停止响应并移除图标", () => {
  const harness = createHarness();
  harness.inject();
  harness.dispatchWindow("mouseup");
  harness.chrome.runtime.id = null;

  harness.dispatchWindow("mouseup");

  assert.equal(harness.hostElements().length, 0);
  assert.equal(harness.windowListeners.get("mouseup").length, 0);
});

test("关闭划词开关后不再显示图标", () => {
  const harness = createHarness();
  harness.inject();
  harness.dispatchWindow("mouseup");

  for (const listener of harness.storageListeners) {
    listener({ selectionTranslateEnabled: { newValue: false } }, "sync");
  }
  harness.dispatchWindow("mouseup");

  assert.equal(harness.hostElements().length, 0);
});
