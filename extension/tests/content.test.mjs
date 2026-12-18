import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const contentSource = await readFile(
  new URL("../content.js", import.meta.url),
  "utf8",
);

function createHarness({ version = "0.5.4", manifestError = false } = {}) {
  const messages = [];
  let messageListener;
  const window = {
    location: { origin: "https://app.example.com" },
    postMessage(data, targetOrigin) {
      messages.push({ data, targetOrigin });
    },
    addEventListener(type, listener) {
      if (type === "message") {
        messageListener = listener;
      }
    },
  };
  const chrome = {
    runtime: {
      getManifest() {
        if (manifestError) {
          throw new Error("manifest unavailable");
        }
        return { version };
      },
      sendMessage() {
        return Promise.resolve({ ok: true });
      },
    },
  };

  vm.runInNewContext(contentSource, { chrome, window }, {
    filename: fileURLToPath(new URL("../content.js", import.meta.url)),
  });

  return {
    messages,
    window,
    dispatch(data, overrides = {}) {
      messageListener({
        source: window,
        origin: window.location.origin,
        data,
        ...overrides,
      });
    },
  };
}

test("同源网页询问时返回扩展版本", () => {
  const harness = createHarness();

  harness.dispatch({
    source: "memoisle-web",
    type: "request-extension-info",
    requestId: "version-check-1",
  });

  const response = harness.messages.find(
    ({ data }) => data.type === "extension-info",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(response?.data)), {
    source: "memoisle-extension",
    type: "extension-info",
    requestId: "version-check-1",
    version: "0.5.4",
  });
  assert.equal(response?.targetOrigin, "https://app.example.com");
  const ready = harness.messages.find(({ data }) => data.type === "ready");
  assert.equal(ready?.data.version, "0.5.4");
});

test("凭证同步回包包含扩展版本", async () => {
  const harness = createHarness();

  harness.dispatch({
    source: "memoisle-web",
    type: "set-access-token",
    accessToken: "test-token",
    requestId: "token-sync-1",
  });
  await Promise.resolve();

  const response = harness.messages.find(
    ({ data }) => data.type === "access-token-synced",
  );
  assert.equal(response?.data.version, "0.5.4");
});

test("忽略其他源发来的版本询问", () => {
  const harness = createHarness();

  harness.dispatch({
    source: "memoisle-web",
    type: "request-extension-info",
    requestId: "version-check-2",
  }, { source: {} });
  harness.dispatch({
    source: "memoisle-web",
    type: "request-extension-info",
    requestId: "version-check-3",
  }, { origin: "https://other.example.com" });

  assert.equal(
    harness.messages.some(({ data }) => data.type === "extension-info"),
    false,
  );
});

test("读取 manifest 失败时使用 null 版本而不抛错", () => {
  const harness = createHarness({ manifestError: true });

  harness.dispatch({
    source: "memoisle-web",
    type: "request-extension-info",
    requestId: "version-check-4",
  });

  const response = harness.messages.find(
    ({ data }) => data.type === "extension-info",
  );
  assert.equal(response?.data.version, null);
});

test("本机测试仅转发同源消息，用同一请求编号确认接收和返回结果", async () => {
  const harness = createHarness();
  const message = {
    source: "memoisle-web", type: "test-local-model", requestId: "local-test",
    base_url: "http://localhost:11434/v1", model: "local",
  };
  harness.dispatch(message, { source: {} });
  harness.dispatch(message);
  await new Promise((resolve) => setImmediate(resolve));
  const replies = harness.messages.filter(({ data }) => data.requestId === message.requestId);
  assert.deepEqual(replies.map(({ data }) => data.type), [
    "local-model-test-started", "local-model-test-result",
  ]);
  assert.equal(replies[1].data.ok, true);
});

test("获取本机模型列表按同一请求编号先确认再返回", async () => {
  const harness = createHarness();
  const message = {
    source: "memoisle-web", type: "list-local-models", requestId: "local-list",
    base_url: "http://localhost:11434/v1",
  };
  harness.dispatch(message, { source: {} });
  harness.dispatch(message);
  await new Promise((resolve) => setImmediate(resolve));
  const replies = harness.messages.filter(({ data }) => data.requestId === message.requestId);
  assert.deepEqual(replies.map(({ data }) => data.type), [
    "local-models-started", "local-models-result",
  ]);
});
