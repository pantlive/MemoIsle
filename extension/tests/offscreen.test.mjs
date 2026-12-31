import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../offscreen.js", import.meta.url), "utf8");
const html = await readFile(new URL("../offscreen.html", import.meta.url), "utf8");
const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";

function createOffscreen({ clipboard = "", pasteSucceeds = true } = {}) {
  const sink = { value: "", focused: false, focus() { this.focused = true; } };
  const commands = [];
  let listener;
  vm.runInContext(source, vm.createContext({
    chrome: {
      runtime: {
        id: EXTENSION_ID,
        onMessage: { addListener(callback) { listener = callback; } },
      },
    },
    document: {
      querySelector: () => sink,
      execCommand(command) {
        commands.push(command);
        assert.ok(sink.focused);
        if (pasteSucceeds) {
          sink.value += clipboard;
        }
        return pasteSucceeds;
      },
    },
  }));
  const send = (message, sender = { id: EXTENSION_ID }) => {
    const responses = [];
    listener(message, sender, (response) => responses.push({ ...response }));
    return responses;
  };
  return { sink, commands, send };
}

test("页面只用外部脚本并提供粘贴用的文本框", () => {
  assert.match(html, /<textarea id="clipboard-sink"><\/textarea>/);
  assert.match(html, /<script src="offscreen\.js"><\/script>/);
  assert.equal(html.match(/<script/g).length, 1);
});

test("返回剪贴板纯文本，读取后清空文本框", () => {
  const offscreen = createOffscreen({ clipboard: "https://example.com/a" });

  for (let round = 0; round < 2; round += 1) {
    assert.deepEqual(offscreen.send({ type: "read-clipboard-text" }), [
      { ok: true, text: "https://example.com/a" },
    ]);
    assert.equal(offscreen.sink.value, "");
  }
  assert.deepEqual(offscreen.commands, ["paste", "paste"]);
});

test("粘贴失败时明确返回失败", () => {
  const offscreen = createOffscreen({ pasteSucceeds: false });

  assert.deepEqual(offscreen.send({ type: "read-clipboard-text" }), [{ ok: false }]);
});

test("忽略内容脚本、其他扩展和无关消息", () => {
  const offscreen = createOffscreen({ clipboard: "secret" });

  assert.deepEqual(offscreen.send({ type: "other" }), []);
  assert.deepEqual(offscreen.send({ type: "read-clipboard-text" }, { id: "other" }), []);
  assert.deepEqual(
    offscreen.send({ type: "read-clipboard-text" }, { id: EXTENSION_ID, tab: { id: 1 } }),
    [],
  );
  assert.deepEqual(offscreen.commands, []);
});
