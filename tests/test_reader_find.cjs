const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function searchReader() {
  let keydown, focused = null;
  const previous = { isConnected: true, focus() { focused = "previous"; } };
  const input = { value: "", focus() { focused = "search"; }, select() {}, blur() { focused = null; } };
  const nodes = { input, ".find-count": {}, "[data-prev]": {}, "[data-next]": {}, "[data-close]": {} };
  const panel = { hidden: true, querySelector: s => nodes[s], contains: n => n === input };
  const PR = { el: () => panel, t: s => s, $$: () => [], on() {} };
  const document = { body: { append() {} }, activeElement: previous,
    querySelector: () => null, addEventListener(type, fn) { if (type === "keydown") keydown = fn; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/find.js"), "utf8"), { window: { PR }, document });
  return { panel, input, previous, focused: () => focused, press(key, modifiers = {}) {
    const event = { key, target: input, preventDefault() { this.prevented = true; }, stopImmediatePropagation() {}, ...modifiers };
    keydown(event); return event;
  } };
}

test("Ctrl+F and Command+F open reader search without a toolbar button", () => {
  for (const modifier of ["ctrlKey", "metaKey"]) {
    const r = searchReader();
    assert.equal(r.press("f", { [modifier]: true }).prevented, true);
    assert.equal(r.panel.hidden, false);
    assert.equal(r.focused(), "search");
  }
});

test("Escape closes reader search and restores the previous focus", () => {
  const r = searchReader();
  r.press("f", { ctrlKey: true });
  r.press("f", { ctrlKey: true });
  r.press("Escape");
  assert.equal(r.panel.hidden, true);
  assert.equal(r.focused(), "previous");
});

test("closing search handles a removed focus target", () => {
  const r = searchReader();
  r.press("f", { metaKey: true });
  r.previous.isConnected = false;
  r.press("Escape");
  assert.equal(r.panel.hidden, true);
  assert.equal(r.focused(), null);
});

function searchPage(texts, top = 100) {
  const handlers = {}, jumps = [], centered = [], nodes = {};
  for (const s of ["input", ".find-count", "[data-prev]", "[data-next]", "[data-close]"]) nodes[s] = { value: "", focus() {}, select() {}, blur() {} };
  const panel = { hidden: true, querySelector: (s) => nodes[s], contains: () => true };
  const page = texts.map((data, n) => ({ id: "b-p" + n, data }));
  const PR = { el: () => panel, t: (s) => s, on: (name, fn) => { handlers[name] = fn; }, $: () => null,
    $$: (s) => (s.includes(".flash") ? [] : page), readingView: () => "both", centerOn: (range) => centered.push(range),
    jumpTo: (id, opts) => { jumps.push([id, opts.noBack]); return !opts.noBack; } };
  let keydown;
  const document = { body: { append() {} }, activeElement: null, querySelector: () => null,
    addEventListener: (type, fn) => { keydown = fn; },
    createTreeWalker: (block) => { const left = [{ data: block.data, length: block.data.length }]; return { nextNode: () => left.shift() }; },
    createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [1], getBoundingClientRect: () => ({ top, bottom: top + 20, height: 20 }) }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/find.js"), "utf8"),
    { window: { PR }, document, NodeFilter: {}, innerHeight: 800, requestAnimationFrame: (fn) => fn() });
  const press = (key, more) => keydown({ key, target: nodes.input, preventDefault() {}, stopImmediatePropagation() {}, ...more });
  press("f", { ctrlKey: true });
  return { handlers, jumps, centered, press, input: nodes.input, count: () => nodes[".find-count"].textContent };
}

test("a redrawn page keeps the current result", () => {
  const r = searchPage(["loss", "loss", "loss"]);
  r.input.value = "loss"; r.input.oninput({});
  r.press("Enter");
  assert.equal(r.count(), "2 / 3");
  r.handlers["block-rendered"]();
  assert.equal(r.count(), "2 / 3");
});

test("stepping through results leaves one way back", () => {
  const r = searchPage(["loss", "loss", "loss"]);
  r.input.value = "loss"; r.input.oninput({});
  r.press("Enter"); r.press("Enter");
  assert.deepEqual(r.jumps, [["b-p0", false], ["b-p1", true], ["b-p2", true]]);
});

test("an input method's Enter chooses a character instead of the next result", () => {
  const r = searchPage(["損失", "損失"]);
  r.input.value = "ㄙ"; r.input.oninput({ isComposing: true });
  assert.equal(r.jumps.length, 0);
  r.input.value = "損失"; r.press("Enter", { isComposing: true });
  assert.equal(r.jumps.length, 0);
  r.input.oncompositionend();
  assert.equal(r.count(), "1 / 2");
});

test("a match below the fold of a long paragraph is scrolled into view", () => {
  for (const [top, moved] of [[100, false], [900, true], [-50, true]]) {
    const r = searchPage(["loss"], top);
    r.input.value = "loss"; r.input.oninput({});
    assert.equal(r.centered.length > 0, moved);
  }
});
