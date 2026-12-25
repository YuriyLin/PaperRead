const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function createFakeDom() {
  const listeners = new Map();
  const children = [];
  function mkEl(tag, attrs = {}) {
    const el = {
      tagName: tag.toUpperCase(),
      attrs: { ...attrs },
      hidden: false,
      children: [],
      innerHTML: "",
      onclick: null,
      appendChild(c) { this.children.push(c); return c; },
      querySelector(sel) {
        const cls = sel.startsWith(".") ? sel.slice(1) : "";
        return this.children.find((c) => (c.attrs.class || "").split(/\s+/).includes(cls)) || null;
      },
    };
    return el;
  }
  const document = {
    body: {
      children,
      appendChild(c) { children.push(c); return c; },
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    getElementById(id) {
      if (id === "b-p1") return { getBoundingClientRect: () => ({ top: 100, bottom: 200 }) };
      return null;
    },
  };
  return { document, mkEl, listeners };
}

test("jump-back pill can be dismissed without scrolling or navigating history", () => {
  const { document, mkEl } = createFakeDom();
  const winListeners = new Map();
  let scrollCalls = 0;
  let historyBackCalls = 0;
  let popstateHandler = null;
  const PR = {
    t: (s) => s,
    esc: (s) => String(s),
    icon: (name) => `<svg data-icon="${name}"></svg>`,
    el: (tag, attrs) => mkEl(tag, attrs),
    debounce: (fn) => fn,
    readingBlock: () => "p1",
    blockById: { p1: { id: "p1", page: 1 } },
    sectionOf: () => "Section 1",
    centerOn() { scrollCalls++; },
  };
  const windowObj = {
    PR,
    innerHeight: 800,
    scrollY: 120,
    scrollTo() { scrollCalls++; },
    addEventListener(ev, fn) {
      winListeners.set(ev, fn);
      if (ev === "popstate") popstateHandler = fn;
    },
  };
  const historyObj = {
    state: null,
    pushState(s) { this.state = s; },
    back() { historyBackCalls++; },
  };

  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/jumpback.js"), "utf8"), {
    window: windowObj,
    document,
    history: historyObj,
    location: { href: "http://127.0.0.1/read/p1" },
    innerHeight: 800,
    scrollY: 120,
    Date,
  });

  PR.rememberSpot({ getBoundingClientRect: () => ({ top: 2400, bottom: 2500 }) });
  const pill = document.body.children[0];
  assert.ok(pill, "jump-back pill should be mounted");
  assert.equal(pill.hidden, false);

  const goBtn = pill.querySelector(".jb-go");
  const closeBtn = pill.querySelector(".jb-close");
  assert.ok(goBtn && closeBtn, "pill must have go and close buttons");

  closeBtn.onclick({ stopPropagation() {} });
  assert.equal(pill.hidden, true);
  assert.equal(scrollCalls, 0);
  assert.equal(historyBackCalls, 0);

  if (popstateHandler) popstateHandler({});
  assert.equal(scrollCalls, 0);

  // Re-triggering rememberSpot shows the pill again.
  PR.rememberSpot({ getBoundingClientRect: () => ({ top: 3200, bottom: 3300 }) });
  assert.equal(pill.hidden, false);
});

test("jump-back restores clicked citation element and supports popstate Back and Forward", () => {
  const { document, mkEl } = createFakeDom();
  let popstateHandler = null;
  const centered = [];
  const jumped = [];
  const blockEl = {
    getBoundingClientRect: () => ({ top: 100, bottom: 200 }),
    classList: { remove() {}, add() {} },
    offsetWidth: 10,
  };
  const citeEl = {
    isConnected: true,
    getClientRects: () => [{ top: 140 }],
    closest: (sel) => (sel === '#paper [id^="b-"]' ? { id: "b-p1" } : null),
  };
  document.getElementById = (id) => (id === "b-p1" ? blockEl : null);

  const PR = {
    t: (s) => s,
    esc: (s) => String(s),
    icon: (name) => `<svg data-icon="${name}"></svg>`,
    el: (tag, attrs) => mkEl(tag, attrs),
    debounce: (fn) => fn,
    readingBlock: () => "p1",
    blockById: { p1: { id: "p1", page: 1 } },
    sectionOf: () => "Section 1",
    centerOn(el) { centered.push(el); },
    jumpTo(id, opts) { jumped.push({ id, opts }); },
    jumpBehavior: () => "smooth",
  };
  const historyObj = {
    state: null,
    scrollRestoration: "auto",
    pushState(s) { this.state = s; },
  };
  const loc = { href: "http://127.0.0.1/read/p1", hash: "" };

  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/jumpback.js"), "utf8"), {
    window: {
      PR,
      innerHeight: 800,
      scrollY: 120,
      scrollTo() {},
      addEventListener(ev, fn) { if (ev === "popstate") popstateHandler = fn; },
    },
    document,
    history: historyObj,
    location: loc,
    innerHeight: 800,
    scrollY: 120,
    Date,
  });

  PR.rememberSpot({ id: "ref-7", getBoundingClientRect: () => ({ top: 2800, bottom: 2900 }) }, citeEl);
  assert.equal(historyObj.scrollRestoration, "manual");
  assert.equal(historyObj.state.easyreadBack, 1);

  // Browser Back (delta < 0) centers on the exact clicked citation element
  popstateHandler({ state: { easyreadBack: 0 } });
  assert.equal(centered.length, 1);
  assert.equal(centered[0], citeEl);

  // Browser Forward (delta > 0) with malformed/empty hash falls back to stored targetId
  loc.hash = "#%E0%A4%A";
  popstateHandler({ state: { easyreadBack: 1 } });
  assert.equal(jumped.length, 1);
  assert.equal(jumped[0].id, "ref-7");
  assert.equal(jumped[0].opts.noBack, true);
});


test("a jump corrects itself when the page shifted under it, unless the reader scrolls", () => {
  const source = fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/actions.js"), "utf8");
  const code = source.slice(source.indexOf("  const reducedMotion"), source.indexOf("  /* opts："));
  assert.ok(code.includes("PR.centerOn"));
  for (const takeOver of [false, true]) {
    const frames = [], listeners = {}, calls = [];
    const ctx = { PR: { $: () => ({ offsetHeight: 50 }) }, scrollY: 0, innerHeight: 850, document: { documentElement: { scrollHeight: 50000 } },
      requestAnimationFrame: (fn) => frames.push(fn) };
    let place = 10000;  // where the block really is on the page
    ctx.window = { addEventListener: (type, fn) => { listeners[type] = fn; }, scrollTo: (o) => { calls.push(o.behavior); ctx.scrollY = o.top; } };
    vm.runInNewContext(code, ctx);
    const block = { isConnected: true, getBoundingClientRect: () => ({ top: place - ctx.scrollY, height: 100 }) };
    ctx.PR.centerOn(block);
    place += 3000;
    if (takeOver) listeners.wheel();
    for (let n = 0; n < 100 && frames.length; n++) frames.shift()();
    assert.deepEqual(calls, takeOver ? ["smooth"] : ["smooth", "instant"]);
    assert.equal(block.getBoundingClientRect().top, takeOver ? 3400 : 400);
    assert.equal(frames.length, 0);
  }
});
