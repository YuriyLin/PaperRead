const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const read = (p) => fs.readFileSync(path.join(__dirname, "../easyread/web/js/" + p), "utf8");

test("typeSlider renders inline step buttons and unit-free numeric input", () => {
  const lsStore = new Map();
  const PR = {
    t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s),
    esc: (s) => String(s || ""),
    ls: { get: (k, d) => (lsStore.has(k) ? lsStore.get(k) : d), set: (k, v) => lsStore.set(k, v) },
    on() {},
  };
  vm.runInNewContext(read("common/features.js"), { window: { PR }, matchMedia: () => ({ addEventListener() {} }) });

  const html = PR.typeSlider("fs", "字號", " px", 21, PR.typeRanges.fs);
  assert.ok(html.includes('data-step="-1"'));
  assert.ok(html.includes('data-step="1"'));
  assert.ok(html.includes('data-rv="fs"'));
  assert.ok(html.endsWith("></label></div>"), "numeric value must not append unit suffix after input");

  assert.equal(PR.savedDockSide({}), "right");
  lsStore.set("easyread-dock-left", true);
  assert.equal(PR.savedDockSide({}), "left");
  assert.equal(PR.savedDockSide({ dockSide: "right" }), "right");
});

test("side-resize inverts keyboard and drag direction when docked on the left", () => {
  const classes = new Set();
  const rootProps = new Map();
  const lsStore = new Map();
  let grip;
  const body = {
    classList: {
      contains: (c) => classes.has(c),
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
    },
    appendChild(el) { grip = el; },
  };
  const PR = {
    t: (s) => s,
    ls: { get: (k, d) => (lsStore.has(k) ? lsStore.get(k) : d), set: (k, v) => lsStore.set(k, v) },
    $: (sel) => (sel === "#readerDock" ? { getBoundingClientRect: () => ({ width: 500 }) } : null),
    el: (tag, attrs) => {
      const listeners = new Map();
      return {
        tag, ...attrs,
        listeners,
        addEventListener(n, fn) { listeners.set(n, fn); },
        setAttribute() {},
        hasPointerCapture: () => true,
        setPointerCapture() {},
      };
    },
    fitWide() {}, renderMargin() {}, readingBlock: () => null,
  };
  vm.runInNewContext(read("reader/side-resize.js"), {
    window: { PR, addEventListener() {} },
    document: {
      body,
      documentElement: {
        clientWidth: 1200,
        style: { setProperty: (k, v) => rootProps.set(k, v), removeProperty: (k) => rootProps.delete(k) },
      },
      getElementById: () => null,
    },
  });

  // Right dock: ArrowLeft widens (+32 -> 532px), dragging left (clientX=750) sets width 1200-750=450px
  grip.listeners.get("keydown")({ key: "ArrowLeft", preventDefault() {} });
  assert.equal(rootProps.get("--side-w"), "532px");
  grip.listeners.get("pointermove")({ pointerId: 1, clientX: 750 });
  assert.equal(rootProps.get("--side-w"), "450px");

  // Left dock: ArrowLeft narrows (-32 -> 468px), dragging right (clientX=600) sets width 600px
  classes.add("dock-left");
  grip.listeners.get("keydown")({ key: "ArrowLeft", preventDefault() {} });
  assert.equal(rootProps.get("--side-w"), "468px");
  grip.listeners.get("pointermove")({ pointerId: 1, clientX: 600 });
  assert.equal(rootProps.get("--side-w"), "600px");
});

test("reader-dock moves focus to toolbar action button when closing the last tab", () => {
  const dockListeners = new Map();
  let focused = null;
  const makeNode = (name) => ({
    name,
    hidden: false,
    children: [],
    dataset: {},
    classList: { toggle() {}, add() {}, remove() {} },
    style: { setProperty() {}, removeProperty() {} },
    append(...els) { this.children.push(...els); },
    appendChild(el) { this.children.push(el); },
    insertBefore(el) { this.children.push(el); },
    setAttribute() {},
    addEventListener(n, fn) { if (this === dock) dockListeners.set(n, fn); },
    querySelector(sel) {
      if (sel === ".dock-tabs") return { replaceChildren() {} };
      if (sel === ".dock-add") return { popoverTargetElement: null, setAttribute() {} };
      if (sel === ".dock-split") return { hidden: false, disabled: false, setAttribute() {} };
      if (sel === ".dock-menu") return { id: "", addEventListener() {}, matches: () => false };
      return null;
    },
    focus() { focused = name; },
  });
  const dock = makeNode("dock");
  const pagesBtn = makeNode("pages-btn");
  const notesBtn = makeNode("notes-btn");
  const PR = {
    t: s => s,
    icon: () => "",
    feature: () => true,
    store: { mode: "server" },
    state: { paper: { meta: {} } },
    setSideSpace() {},
    syncPage() {},
    $: (sel) => {
      if (sel === "#readerDock") return dock;
      if (sel === '[data-act="pages"]') return pagesBtn;
      if (sel === '[data-act="notes"]') return notesBtn;
      if (sel === "#pageview") return makeNode("pageview");
      if (sel === "#notespanel") return makeNode("notespanel");
      if (sel === "#chatpanel") return makeNode("chatpanel");
      if (sel === "#researchpanel") return makeNode("researchpanel");
      return null;
    },
  };
  vm.runInNewContext(read("reader/reader-dock.js"), {
    window: { PR, addEventListener() {} },
    document: {
      createElement: () => makeNode("el"),
      addEventListener() {},
      body: { classList: { toggle() {} } },
    },
  });
  PR.openSide("notes");
  assert.equal(dock.hidden, false);
  const closeTarget = { dataset: { close: "notes" } };
  const groupEl = { dataset: { group: "0" } };
  dockListeners.get("click")({
    target: {
      closest: (sel) => (sel === ".dock-group" ? groupEl : sel === "[data-close]" ? closeTarget : null),
    },
  });
  assert.equal(dock.hidden, true);
  assert.equal(focused, "notes-btn");
});
