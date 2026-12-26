const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const readWeb = (rel) => fs.readFileSync(path.join(__dirname, "../easyread/web", rel), "utf8");
const settled = () => new Promise((resolve) => setImmediate(resolve));

class MockNode {
  constructor(tag = "div", id = "") {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.dataset = {};
    this._classes = new Set();
    this._listeners = new Map();
    this._html = "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.style = {};
    this.classList = {
      add: (...cs) => cs.forEach((c) => this._classes.add(c)),
      remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
      toggle: (c, force) => {
        const on = force === undefined ? !this._classes.has(c) : !!force;
        if (on) this._classes.add(c);
        else this._classes.delete(c);
        return on;
      },
      contains: (c) => this._classes.has(c),
    };
  }
  get className() { return [...this._classes].join(" "); }
  set className(v) { this._classes = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v || ""); }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.get(k) || null; }
  append(...nodes) {
    for (const n of nodes) {
      if (!n) continue;
      n.parentElement = this;
      this.children.push(n);
    }
  }
  appendChild(n) {
    this.append(n);
    return n;
  }
  addEventListener(ev, fn) {
    if (!this._listeners.has(ev)) this._listeners.set(ev, []);
    this._listeners.get(ev).push(fn);
  }
  dispatchEvent(ev, eventObj) {
    for (const fn of this._listeners.get(ev) || []) fn(eventObj);
  }
  focus() { this._doc && (this._doc.activeElement = this); }
  select() {}
  scrollIntoView() {}
  closest(sel) {
    let cur = this;
    while (cur) {
      if (matchesSimple(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
}

function matchesSimple(el, sel) {
  if (!el || !sel) return false;
  return sel.split(",").some((part) => {
    const s = part.trim();
    if (!s) return false;
    if (s.startsWith("#")) return el.id === s.slice(1);
    if (s.startsWith(".")) return el.classList && el.classList.contains(s.slice(1));
    if (s.startsWith("[") && s.endsWith("]")) {
      const inner = s.slice(1, -1);
      const eqIdx = inner.indexOf("=");
      if (eqIdx === -1) return el.attributes && (el.attributes.has(inner) || (inner.startsWith("data-") && inner.slice(5) in (el.dataset || {})));
      const attr = inner.slice(0, eqIdx);
      const val = inner.slice(eqIdx + 1).replace(/^["']|["']$/g, "");
      return el.getAttribute && el.getAttribute(attr) === val;
    }
    return el.tagName === s.toUpperCase();
  });
}

function createPaletteEnv(opts = {}) {
  const docListeners = new Map();
  const body = new MockNode("body");
  const head = new MockNode("head");
  const defaultFocus = new MockNode("button", "originBtn");
  const byId = new Map();
  const fetchCalls = [];
  const postedMessages = [];
  const navUrls = [];
  const openTabsCalls = [];

  const cpSubNodes = {
    "#cpInput": new MockNode("input", "cpInput"),
    "#cpFilters": new MockNode("div", "cpFilters"),
    "#cpResults": new MockNode("div", "cpResults"),
    "#cpSemanticPop": new MockNode("div", "cpSemanticPop"),
    "#cpHfMirror": new MockNode("input", "cpHfMirror"),
    "#cpSemCancel": new MockNode("button", "cpSemCancel"),
    "#cpSemConfirm": new MockNode("button", "cpSemConfirm"),
    "#cpStatus": new MockNode("div", "cpStatus"),
    "#cpAskBtn": new MockNode("button", "cpAskBtn"),
  };
  Object.values(cpSubNodes).forEach((n) => { n._doc = docProxy; });

  function makePaletteNode(id) {
    const wrap = new MockNode("div", id);
    wrap.hidden = true;
    wrap.querySelector = (sel) => cpSubNodes[sel] || null;
    wrap.querySelectorAll = (sel) => {
      if (sel === "[data-cp-idx]") {
        const html = cpSubNodes["#cpResults"].innerHTML;
        const matches = [...html.matchAll(/data-cp-idx="(\d+)"/g)];
        return matches.map((m) => {
          const item = new MockNode("button");
          item.dataset.cpIdx = m[1];
          return item;
        });
      }
      return [];
    };
    byId.set(id, wrap);
    return wrap;
  }

  var docProxy = {
    body,
    head,
    activeElement: defaultFocus,
    documentElement: { dataset: { theme: "light" } },
    getElementById(id) { return byId.get(id) || null; },
    createElement(tag) {
      const n = new MockNode(tag);
      n._doc = docProxy;
      if (tag === "div") {
        const origSet = Object.getOwnPropertyDescriptor(MockNode.prototype, "innerHTML").set;
        Object.defineProperty(n, "innerHTML", {
          get() { return this._html; },
          set(val) {
            origSet.call(this, val);
            if (this.id === "prCmdPalette") {
              this.querySelector = (sel) => cpSubNodes[sel] || null;
              this.querySelectorAll = (sel) => {
                if (sel === "[data-cp-idx]") {
                  return [...cpSubNodes["#cpResults"].innerHTML.matchAll(/data-cp-idx="(\d+)"/g)].map((m) => {
                    const b = new MockNode("button");
                    b.dataset.cpIdx = m[1];
                    return b;
                  });
                }
                return [];
              };
            }
          },
        });
        const origIdDesc = Object.getOwnPropertyDescriptor(n, "id");
        let _id = n.id;
        Object.defineProperty(n, "id", {
          get() { return _id; },
          set(v) {
            _id = v;
            if (v) byId.set(v, n);
          },
        });
      }
      return n;
    },
    addEventListener(ev, fn, capture) {
      const key = (capture ? "capture:" : "") + ev;
      if (!docListeners.has(key)) docListeners.set(key, []);
      docListeners.get(key).push(fn);
    },
  };
  defaultFocus._doc = docProxy;

  const PR = Object.assign({
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    toast: () => {},
  }, opts.PR || {});

  const windowObj = {
    PR,
    parent: null,
    addEventListener() {},
  };
  windowObj.parent = opts.isIframe
    ? { postMessage(msg, targetOrigin) { postedMessages.push({ msg, targetOrigin }); } }
    : windowObj;

  const locationObj = {
    origin: "http://127.0.0.1:8765",
    _href: "http://127.0.0.1:8765/",
    get href() { return this._href; },
    set href(v) { this._href = v; navUrls.push(v); },
  };

  const easyreadTabsObj = opts.withTabs ? {
    open: async (u) => { openTabsCalls.push(u); },
    getActiveTab: () => opts.activeTab || null,
    openLibraryAsk: opts.onTabsOpenAsk || (() => {}),
    goLibrary: () => openTabsCalls.push("goLibrary"),
    goResearch: () => openTabsCalls.push("goResearch"),
  } : undefined;
  if (easyreadTabsObj) windowObj.easyreadTabs = easyreadTabsObj;

  const context = {
    window: windowObj,
    document: docProxy,
    location: locationObj,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.get(k) || null; },
      setItem(k, v) { this._m.set(k, String(v)); },
    },
    easyreadTabs: easyreadTabsObj,
    fetch: async (url, init = {}) => {
      fetchCalls.push({ url, init });
      if (opts.fetchHandler) return opts.fetchHandler(url, init);
      if (url.startsWith("/api/search/status")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ indexed_papers: 3, total_papers: 3, fts_ready: true, semantic_enabled: false, model_cached: false }),
        };
      }
      if (url.startsWith("/api/search?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            papers: [{ id: "p1", title_zh: "注意力機制", authors: "Vaswani", year: 2017, tags: ["NLP"] }],
            hits: [
              { id: "h1", paper_id: "p1", title: "Attention Is All You Need", section: "3.2", content: "Self-attention mechanism", kind: "para", block_id: "b12", page: 4 },
              { id: "h2", paper_id: "p1", title: "Attention Is All You Need", section: "Note", content: "Key insight note", kind: "note", block_id: "b20", page: 5 },
            ],
            mode: "fts",
            semantic_enabled: false,
            model_cached: false,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  };

  vm.runInNewContext(readWeb("js/common/command-palette.js"), context);

  function dispatchKeydown(evInit) {
    let prevented = false;
    let stopped = false;
    const ev = Object.assign({
      key: "",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: defaultFocus,
      get defaultPrevented() { return prevented; },
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
      stopImmediatePropagation() { stopped = true; },
    }, evInit);
    for (const fn of docListeners.get("capture:keydown") || []) {
      fn(ev);
    }
    return { ev, prevented, stopped };
  }

  return { PR, context, docProxy, cpSubNodes, byId, defaultFocus, dispatchKeydown, fetchCalls, postedMessages, navUrls, openTabsCalls };
}

test("Ctrl+K opens command palette on normal focus and restores focus on ESC / backdrop click", () => {
  const env = createPaletteEnv();
  const { PR, docProxy, byId, defaultFocus, dispatchKeydown } = env;

  assert.equal(PR.isCommandPaletteOpen(), false);
  const res = dispatchKeydown({ key: "k", ctrlKey: true, target: defaultFocus });
  assert.equal(res.prevented, true);
  assert.equal(PR.isCommandPaletteOpen(), true);
  const wrap = byId.get("prCmdPalette");
  assert.equal(wrap.hidden, false);

  // ESC closes and restores focus to defaultFocus
  docProxy.activeElement = env.cpSubNodes["#cpInput"];
  let escPrevented = false;
  env.cpSubNodes["#cpInput"].dispatchEvent("keydown", {
    key: "Escape",
    preventDefault() { escPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(escPrevented, true);
  assert.equal(PR.isCommandPaletteOpen(), false);
  assert.equal(wrap.hidden, true);
  assert.equal(docProxy.activeElement, defaultFocus);

  // Re-open with Cmd+K and close via backdrop mousedown
  dispatchKeydown({ key: "k", metaKey: true, target: defaultFocus });
  assert.equal(PR.isCommandPaletteOpen(), true);
  wrap.dispatchEvent("mousedown", { target: wrap });
  assert.equal(PR.isCommandPaletteOpen(), false);
  assert.equal(docProxy.activeElement, defaultFocus);
});

test("Ctrl+K / Cmd+K is NOT intercepted inside .ProseMirror, .tiptap, .cm-editor, or [data-note-editor]", () => {
  const env = createPaletteEnv();
  const { PR, docProxy, dispatchKeydown } = env;

  for (const selectorType of ["ProseMirror", "tiptap", "cm-editor", "data-note-editor"]) {
    const editor = new MockNode("div");
    if (selectorType === "data-note-editor") editor.setAttribute("data-note-editor", "");
    else editor.classList.add(selectorType);
    const inner = new MockNode("p");
    inner.parentElement = editor;
    inner._doc = docProxy;
    docProxy.activeElement = inner;

    const r1 = dispatchKeydown({ key: "k", ctrlKey: true, target: inner });
    assert.equal(r1.prevented, false, `Ctrl+K should pass through in ${selectorType}`);
    assert.equal(PR.isCommandPaletteOpen(), false);

    // Also test text node target inside editor
    const textTarget = { nodeType: 3, parentElement: inner, ownerDocument: docProxy };
    const r2 = dispatchKeydown({ key: "k", metaKey: true, target: textTarget });
    assert.equal(r2.prevented, false, `Cmd+K should pass through for text node in ${selectorType}`);
    assert.equal(PR.isCommandPaletteOpen(), false);
  }
});

test("iframe child Ctrl+K forwards postMessage to parent with same origin and does not open locally", () => {
  const env = createPaletteEnv({ isIframe: true });
  const { PR, dispatchKeydown, postedMessages, defaultFocus } = env;

  const res = dispatchKeydown({ key: "k", ctrlKey: true, target: defaultFocus });
  assert.equal(res.prevented, true);
  assert.equal(PR.isCommandPaletteOpen(), false);
  assert.equal(postedMessages.length, 1);
  assert.deepEqual(structuredClone(postedMessages[0]), {
    msg: { type: "paperread:open-command-palette" },
    targetOrigin: "http://127.0.0.1:8765",
  });
});

test("command palette searches /api/search with 150ms debounce, highlights matches, navigates on Enter, and enables semantic model", async () => {
  let askedWith = null;
  const semanticBodies = [];
  const env = createPaletteEnv({
    withTabs: true,
    PR: {
      openLibraryAsk: (q) => { askedWith = q; },
    },
    fetchHandler: async (url, init) => {
      if (url === "/api/search/semantic/enable") {
        semanticBodies.push(JSON.parse(init.body));
        return { ok: true, status: 200, json: async () => ({ semantic_enabled: true, mode: "hybrid" }) };
      }
      if (url.startsWith("/api/search/status")) {
        return { ok: true, status: 200, json: async () => ({ fts_ready: true, semantic_enabled: semanticBodies.length > 0 }) };
      }
      if (url.startsWith("/api/search?")) {
        const hybrid = semanticBodies.length > 0;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            papers: [{ id: "p42", title_zh: "Attention Is All You Need", authors: "Vaswani", year: 2017, tags: ["NLP"] }],
            hits: [{ id: "h9", paper_id: "p42", title: "Attention Is All You Need", section: "Method", content: "Scaled dot-product attention", kind: "para", block_id: "b15", page: 3 }],
            mode: hybrid ? "hybrid" : "fts",
            semantic_enabled: hybrid,
            model_cached: hybrid,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  env.PR.openCommandPalette();
  await settled();
  assert.ok(env.cpSubNodes["#cpStatus"].innerHTML.includes("本機全文（FTS5）"));
  assert.ok(env.cpSubNodes["#cpStatus"].innerHTML.includes("啟用語意搜尋 (250MB) ↗"));
  assert.ok(env.cpSubNodes["#cpStatus"].innerHTML.includes("支援跨語種概念搜尋"));

  // Type query and wait past 150ms debounce
  const input = env.cpSubNodes["#cpInput"];
  input.value = "attention";
  input.dispatchEvent("input", {});
  await new Promise((r) => setTimeout(r, 200));
  await settled();

  const searchFetch = env.fetchCalls.find((c) => c.url.startsWith("/api/search?"));
  assert.ok(searchFetch, "should call /api/search after debounce");
  assert.ok(searchFetch.url.includes("q=attention"));
  const resultsHtml = env.cpSubNodes["#cpResults"].innerHTML;
  assert.ok(resultsHtml.includes('<mark class="cp-mark">Attention</mark>'), "highlights query in title");
  assert.ok(resultsHtml.includes('<mark class="cp-mark">attention</mark>'), "highlights query in passage");
  assert.ok(resultsHtml.includes("cp-item-sub is-single"), "author/year row uses single-line class");
  assert.ok(!resultsHtml.includes('class="cp-badge">論文</span>'), "paper rows omit redundant 論文 badge");
  assert.ok(!resultsHtml.includes('class="cp-badge">段落</span>'), "passage rows omit redundant 段落 badge");

  // ArrowDown to second item (the paragraph hit) and Enter -> opens /read/p42#b-b15 via easyreadTabs
  input.dispatchEvent("keydown", { key: "ArrowDown", preventDefault() {}, stopPropagation() {} });
  input.dispatchEvent("keydown", { key: "Enter", preventDefault() {}, stopPropagation() {} });
  assert.equal(env.openTabsCalls.at(-1), "/read/p42#b-b15");
  assert.equal(env.PR.isCommandPaletteOpen(), false);

  // Shift+Enter no longer triggers removed Ask Library drawer
  env.PR.openCommandPalette("cross-paper query");
  input.dispatchEvent("keydown", { key: "Enter", shiftKey: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(askedWith, null);
  assert.equal(env.byId.get("prCmdPalette").innerHTML.includes("全庫問 AI"), false);

  // Open semantic enable popover and submit HF mirror
  env.PR.openCommandPalette();
  await settled();
  env.cpSubNodes["#cpStatus"].dispatchEvent("click", {
    target: { closest: (s) => (s === "[data-cp-sem-open]" ? {} : null) },
  });
  assert.equal(env.cpSubNodes["#cpSemanticPop"].hidden, false);
  env.cpSubNodes["#cpHfMirror"].value = "https://models.example.com";
  env.cpSubNodes["#cpSemConfirm"].dispatchEvent("click", {});
  await settled();
  assert.deepEqual(structuredClone(semanticBodies), [{ hf_endpoint: "https://models.example.com" }]);
  assert.ok(env.cpSubNodes["#cpStatus"].innerHTML.includes("混合語意（FTS5 + E5）"));

  // CSS polish checks
  const cpCss = readWeb("css/command-palette.css");
  assert.match(cpCss, /overflow-x:\s*hidden/);
  assert.match(cpCss, /scrollbar-width:\s*thin/);
  assert.match(cpCss, /\.cp-mark\b/);
  assert.match(cpCss, /\.cp-link-btn\b/);
});

test("command palette executes reader actions via safe event bridge", () => {
  const bridged = [];
  const called = [];
  const readerWin = {
    PR: {
      state: { paper: { id: "p1" } },
      emit: (ev, data) => bridged.push({ ev, data }),
      toggleView: () => called.push("toggleView"),
      toggleNotesPanel: (open) => called.push(["toggleNotesPanel", open]),
      openExport: () => called.push("openExport"),
    },
  };
  const env = createPaletteEnv({
    withTabs: true,
    activeTab: { id: "p1", frame: { contentWindow: readerWin } },
  });

  assert.equal(env.PR.commandPalette.runReaderAction("toggleView"), true);
  assert.equal(env.PR.commandPalette.runReaderAction("openSide", { panel: "notes" }), true);
  assert.equal(env.PR.commandPalette.runReaderAction("openExport"), true);

  assert.deepEqual(structuredClone(called), ["toggleView", ["toggleNotesPanel", true], "openExport"]);
  assert.equal(bridged.length, 3);
  assert.equal(bridged[0].ev, "command-palette:action");
  assert.equal(bridged[0].data.action, "toggleView");
});

test("tabs.js validates postMessage origin, handles open-command-palette & open-library-ask, and injects assets", async () => {
  const docEvents = new Map();
  const windowEvents = new Map();
  const appendedToHead = [];
  const openedPaletteArgs = [];
  const libAskCalls = [];

  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this._classes = new Set();
      this.classList = {
        add: (c) => this._classes.add(c),
        remove: (c) => this._classes.delete(c),
        toggle: (c, v) => (v ? this._classes.add(c) : this._classes.delete(c)),
        contains: (c) => this._classes.has(c),
      };
      this.style = { setProperty() {}, removeProperty() {} };
      this.contentWindow = {
        location: { pathname: "/" },
        focus() {},
        scrollTo() {},
        PR: {
          t: (s) => s,
          openLibraryAsk: (q, scope) => libAskCalls.push({ q, scope }),
        },
        document: {
          title: "文獻庫",
          head: {},
          documentElement: { dataset: { theme: "light" } },
          addEventListener() {},
          querySelector: () => null,
        },
      };
      this.contentDocument = this.contentWindow.document;
    }
    setAttribute() {}
    append(...cs) {
      for (const c of cs) {
        c.parentElement = this;
        this.children.push(c);
      }
    }
    prepend() {}
    insertBefore() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
    addEventListener(n, fn) { if (n === "load") setTimeout(fn, 5); }
    scrollIntoView() {}
  }

  const strip = new El("div");
  const panes = new El("div");
  const head = {
    append(el) { appendedToHead.push(el); },
  };
  const doc = {
    head,
    body: new El("body"),
    documentElement: { dataset: {} },
    createElement: (t) => new El(t),
    createDocumentFragment: () => new El("fragment"),
    querySelector: (s) => (s === "#tabs" ? strip : s === "#panes" ? panes : null),
    addEventListener: (ev, fn, cap) => docEvents.set((cap ? "cap:" : "") + ev, fn),
  };

  const ctx = {
    document: doc,
    window: {
      PR: {
        t: (s) => s,
        openCommandPalette: (q) => openedPaletteArgs.push(q),
        isCommandPaletteOpen: () => false,
      },
      addEventListener(ev, fn) {
        if (!windowEvents.has(ev)) windowEvents.set(ev, []);
        windowEvents.get(ev).push(fn);
      },
    },
    URL,
    URLSearchParams,
    location: { origin: "http://127.0.0.1:8765", search: "" },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };

  vm.runInNewContext(readWeb("js/tabs.js"), ctx);
  await new Promise((r) => setTimeout(r, 20));

  // Verify CSS injected into tabs.html head, and verify script injection when PR.openCommandPalette is not pre-defined
  assert.ok(appendedToHead.some((n) => n.href === "/web/css/command-palette.css"));
  const appendedNoPreload = [];
  const ctx2 = {
    document: {
      head: { append(el) { appendedNoPreload.push(el); } },
      body: new El("body"),
      documentElement: { dataset: {} },
      createElement: (t) => new El(t),
      createDocumentFragment: () => new El("fragment"),
      querySelector: (s) => (s === "#tabs" ? new El("div") : s === "#panes" ? new El("div") : null),
      addEventListener() {},
    },
    window: { PR: { t: (s) => s }, addEventListener() {} },
    URL,
    URLSearchParams,
    location: { origin: "http://127.0.0.1:8765", search: "" },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  vm.runInNewContext(readWeb("js/tabs.js"), ctx2);
  assert.ok(appendedNoPreload.some((n) => n.src === "/web/js/common/command-palette.js"));

  const msgHandlers = windowEvents.get("message") || [];
  assert.ok(msgHandlers.length > 0);

  // Cross-origin message MUST be rejected
  msgHandlers.forEach((fn) => fn({
    origin: "https://evil.example.com",
    data: { type: "paperread:open-command-palette" },
  }));
  assert.equal(openedPaletteArgs.length, 0);

  // Malformed payload rejected
  msgHandlers.forEach((fn) => fn({
    origin: "http://127.0.0.1:8765",
    data: null,
  }));
  assert.equal(openedPaletteArgs.length, 0);

  // Same-origin open-command-palette accepted
  msgHandlers.forEach((fn) => fn({
    origin: "http://127.0.0.1:8765",
    source: panes.children[0].contentWindow,
    data: { type: "paperread:open-command-palette" },
  }));
  assert.equal(openedPaletteArgs.length, 1);

  // Same-origin open-library-ask is removed and ignored
  msgHandlers.forEach((fn) => fn({
    origin: "http://127.0.0.1:8765",
    source: panes.children[0].contentWindow,
    data: { type: "paperread:open-library-ask", query: "summarize methods", scope: { category: "NLP" } },
  }));
  assert.equal(libAskCalls.length, 0);

  // Capture-phase Ctrl+K in tabs.js opens command palette, but passes through inside .ProseMirror
  const keydown = docEvents.get("cap:keydown");
  assert.ok(keydown);
  let p1 = false;
  keydown({
    key: "k",
    ctrlKey: true,
    target: { closest: (sel) => (sel.includes(".ProseMirror") ? {} : null) },
    preventDefault() { p1 = true; },
    stopImmediatePropagation() {},
  });
  assert.equal(p1, false);
  assert.equal(openedPaletteArgs.length, 1);

  let p2 = false;
  keydown({
    key: "k",
    ctrlKey: true,
    target: { closest: () => null },
    preventDefault() { p2 = true; },
    stopImmediatePropagation() {},
  });
  assert.equal(p2, true);
  assert.equal(openedPaletteArgs.length, 2);
});

test("library/app.js preserves / focusing #q and does not intercept Ctrl+K", () => {
  const listeners = new Map();
  const nodes = new Map();
  const makeNode = (sel) => {
    if (sel === ".dialog-backdrop.open") return null;
    if (!nodes.has(sel)) {
      nodes.set(sel, {
        value: "",
        style: {},
        dataset: {},
        focusedCount: 0,
        classList: { toggle() {}, add() {}, remove() {} },
        addEventListener() {},
        focus() { this.focusedCount++; },
        getBoundingClientRect() { return { top: 0, bottom: 100 }; },
      });
    }
    return nodes.get(sel);
  };

  const PR = {
    t: (s) => s,
    ls: { get: (_, d) => d, set() {} },
    applyTheme() {},
    icon: () => "",
    esc: (s) => String(s || ""),
    $: makeNode,
    $$: () => [],
    debounce: (fn) => fn,
    libraryNav: { readerUrl: (id) => "/read/" + id, restore: () => null },
    renderSide() {},
  };

  const ctx = {
    window: { PR, addEventListener() {} },
    document: {
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
    },
    location: { href: "http://127.0.0.1:8765/" },
    AbortController,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => {},
    fetch: async () => ({ ok: true, json: async () => ({ items: [], token: "t" }) }),
  };

  vm.runInNewContext(readWeb("js/library/app.js"), ctx);
  const keydowns = listeners.get("keydown") || [];
  assert.ok(keydowns.length > 0);

  const qInput = makeNode("#q");
  let slashPrevented = false;
  keydowns.forEach((fn) => fn({
    key: "/",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { closest: () => null },
    preventDefault() { slashPrevented = true; },
  }));
  assert.equal(slashPrevented, true);
  assert.equal(qInput.focusedCount, 1);

  let ctrlKPrevented = false;
  keydowns.forEach((fn) => fn({
    key: "k",
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    target: { closest: () => null },
    preventDefault() { ctrlKPrevented = true; },
  }));
  assert.equal(ctrlKPrevented, false);
  assert.equal(qInput.focusedCount, 1);
});

test("command palette filter capsules, > prefix commands, and search error handling", async () => {
  let failSearch = false;
  const env = createPaletteEnv({
    fetchHandler: async (url) => {
      if (url.startsWith("/api/search/status")) {
        return { ok: true, status: 200, json: async () => ({ fts_ready: true, semantic_enabled: false }) };
      }
      if (url.startsWith("/api/search?")) {
        if (failSearch) return { ok: false, status: 500, json: async () => ({ error: "索引維護中" }) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            papers: [{ id: "p1", title_zh: "Paper A", authors: "A", year: 2024, tags: [] }],
            hits: [
              { id: "h1", paper_id: "p1", title: "Paper A", section: "1", content: "Body passage text", kind: "para", block_id: "b1", page: 1 },
              { id: "h2", paper_id: "p1", title: "Paper A", section: "Note", content: "My highlight note", kind: "highlight", block_id: "b2", page: 2 },
            ],
            mode: "fts",
            semantic_enabled: false,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  // Open with empty query -> no /api/search call, shows built-in commands
  env.PR.openCommandPalette("");
  await settled();
  assert.equal(env.fetchCalls.some((c) => c.url.startsWith("/api/search?")), false);
  assert.ok(env.cpSubNodes["#cpResults"].innerHTML.includes("切換深淺色主題"));

  // > prefix switches to command filter and filters locally without /api/search
  const input = env.cpSubNodes["#cpInput"];
  input.value = "> 深淺色";
  input.dispatchEvent("input", {});
  await settled();
  assert.equal(env.PR.commandPalette.getState().filter, "command");
  assert.ok(env.cpSubNodes["#cpResults"].innerHTML.includes('切換<mark class="cp-mark">深淺色</mark>主題'));
  assert.ok(!env.cpSubNodes["#cpResults"].innerHTML.includes("前往研究探索"));

  // Switch to passage filter and type query -> hides papers & highlight/note hits
  env.cpSubNodes["#cpFilters"].dispatchEvent("click", {
    target: { closest: (s) => (s === "[data-filter]" ? { dataset: { filter: "passage" } } : null) },
  });
  input.value = "text";
  input.dispatchEvent("input", {});
  await new Promise((r) => setTimeout(r, 180));
  await settled();
  assert.ok(env.cpSubNodes["#cpResults"].innerHTML.includes('Body passage <mark class="cp-mark">text</mark>'));
  assert.ok(!env.cpSubNodes["#cpResults"].innerHTML.includes("My highlight note"));

  // Switch to mark filter -> calls kind=note & kind=highlight
  env.cpSubNodes["#cpFilters"].dispatchEvent("click", {
    target: { closest: (s) => (s === "[data-filter]" ? { dataset: { filter: "mark" } } : null) },
  });
  await settled();
  assert.ok(env.fetchCalls.some((c) => c.url.includes("kind=note")));
  assert.ok(env.fetchCalls.some((c) => c.url.includes("kind=highlight")));
  assert.ok(env.cpSubNodes["#cpResults"].innerHTML.includes("My highlight note"));

  // Search 500 error displays error cleanly without throwing
  failSearch = true;
  env.cpSubNodes["#cpFilters"].dispatchEvent("click", {
    target: { closest: (s) => (s === "[data-filter]" ? { dataset: { filter: "all" } } : null) },
  });
  await settled();
  assert.ok(env.cpSubNodes["#cpResults"].innerHTML.includes("索引維護中"));
});

test("command palette handles real backend hit shape (snippet, paper_note, page=0, vault), > filter restore, mark error, and 403 X-Token retry", async () => {
  let failBothMarks = false;
  let tokenAttempt = 0;
  const env = createPaletteEnv({
    withTabs: true,
    fetchHandler: async (url, init = {}) => {
      if (url === "/api/library") {
        return { ok: true, status: 200, json: async () => ({ token: "fresh-tok" }) };
      }
      if (url === "/api/search/semantic/enable") {
        tokenAttempt++;
        if (init.headers?.["X-Token"] !== "fresh-tok") {
          return { ok: false, status: 403, json: async () => ({ error: "bad token" }) };
        }
        return { ok: true, status: 200, json: async () => ({ semantic_enabled: true, mode: "hybrid" }) };
      }
      if (url.startsWith("/api/search/status")) {
        return { ok: true, status: 200, json: async () => ({ semantic_enabled: false, model_cached: false }) };
      }
      if (url.startsWith("/api/search?")) {
        if (failBothMarks) {
          return { ok: false, status: 500, json: async () => ({ error: "筆記索引錯誤" }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            papers: [],
            hits: [
              { id: "n1", paper_id: "p10", title: "Paper Ten", section: "筆記", snippet: "Paper note snippet", kind: "paper_note", block_id: "b8", page: 0 },
              { id: "v1", paper_id: "", title: "Vault Note", section: "Vault", text: "Vault body text", kind: "vault", block_id: "", page: 0 },
            ],
            mode: "lexical",
            semantic_enabled: false,
            model_cached: false,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  env.PR.openCommandPalette("");
  await settled();
  const input = env.cpSubNodes["#cpInput"];

  // Start in passage filter, type >, verify switch to command, delete > and verify restore to passage
  env.cpSubNodes["#cpFilters"].dispatchEvent("click", {
    target: { closest: (s) => (s === "[data-filter]" ? { dataset: { filter: "passage" } } : null) },
  });
  input.value = "> 主題";
  input.dispatchEvent("input", {});
  assert.equal(env.PR.commandPalette.getState().filter, "command");

  input.value = "note";
  input.dispatchEvent("input", {});
  assert.equal(env.PR.commandPalette.getState().filter, "passage");

  // Switch to mark filter -> paper_note with snippet & page:0 renders without "第 0 頁"
  env.cpSubNodes["#cpFilters"].dispatchEvent("click", {
    target: { closest: (s) => (s === "[data-filter]" ? { dataset: { filter: "mark" } } : null) },
  });
  await settled();
  const markHtml = env.cpSubNodes["#cpResults"].innerHTML;
  assert.ok(markHtml.includes('Paper <mark class="cp-mark">note</mark> snippet'), "should display highlighted backend snippet");
  assert.ok(!markHtml.includes("第 0 頁"), "page 0 should not display 第 0 頁");

  // When both note & highlight fail under mark filter, error must surface instead of empty
  failBothMarks = true;
  env.cpSubNodes["#cpFilters"].dispatchEvent("click", {
    target: { closest: (s) => (s === "[data-filter]" ? { dataset: { filter: "mark" } } : null) },
  });
  await settled();
  assert.ok(env.cpSubNodes["#cpResults"].innerHTML.includes("筆記索引錯誤"));

  // Vault hit navigates to goResearch instead of broken /read/
  failBothMarks = false;
  env.cpSubNodes["#cpFilters"].dispatchEvent("click", {
    target: { closest: (s) => (s === "[data-filter]" ? { dataset: { filter: "all" } } : null) },
  });
  await settled();
  input.dispatchEvent("keydown", { key: "ArrowDown", preventDefault() {}, stopPropagation() {} });
  input.dispatchEvent("keydown", { key: "Enter", preventDefault() {}, stopPropagation() {} });
  assert.equal(env.openTabsCalls.at(-1), "goResearch");

  // Semantic enable with missing token retries 403 bad token via /api/library
  env.PR.openCommandPalette("");
  await settled();
  env.cpSubNodes["#cpSemConfirm"].dispatchEvent("click", {});
  await settled();
  assert.equal(tokenAttempt, 2);
  assert.equal(env.PR.token, "fresh-tok");
  assert.ok(env.cpSubNodes["#cpStatus"].innerHTML.includes("混合語意（FTS5 + E5）"));
});

test("tabs.js ignores defaultPrevented Ctrl+K and opens palette once script loads", () => {
  const docEvents = new Map();
  const appended = [];
  class El {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.style = { setProperty() {}, removeProperty() {} }; this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } }; }
    setAttribute() {}
    append(...cs) { this.children.push(...cs); }
    prepend() {}
    insertBefore() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
    addEventListener() {}
    scrollIntoView() {}
  }
  let openedCount = 0;
  const ctx = {
    document: {
      head: { append(el) { appended.push(el); } },
      body: new El("body"),
      documentElement: { dataset: {} },
      createElement: (t) => new El(t),
      createDocumentFragment: () => new El("fragment"),
      querySelector: (s) => (s === "#tabs" || s === "#panes" ? new El("div") : null),
      addEventListener: (ev, fn, cap) => docEvents.set((cap ? "cap:" : "") + ev, fn),
    },
    window: { PR: { t: (s) => s }, addEventListener() {} },
    URL,
    URLSearchParams,
    location: { origin: "http://127.0.0.1:8765", search: "" },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  vm.runInNewContext(readWeb("js/tabs.js"), ctx);
  const keydown = docEvents.get("cap:keydown");

  // Already defaultPrevented (e.g. handled by iframe command-palette.js) -> tabs.js skips
  let stopped = false;
  keydown({
    key: "k",
    ctrlKey: true,
    defaultPrevented: true,
    target: { closest: () => null },
    preventDefault() {},
    stopImmediatePropagation() { stopped = true; },
  });
  assert.equal(stopped, false);

  // Pressed before command-palette.js finishes loading -> queues and opens on onload
  keydown({
    key: "k",
    ctrlKey: true,
    defaultPrevented: false,
    target: { closest: () => null },
    preventDefault() {},
    stopImmediatePropagation() {},
  });
  const scriptEl = appended.find((n) => n.src === "/web/js/common/command-palette.js");
  assert.ok(scriptEl && typeof scriptEl.onload === "function");
  ctx.window.PR.openCommandPalette = () => { openedCount++; };
  scriptEl.onload();
  assert.equal(openedCount, 1);
});

const pressKey = (input, init) => input.dispatchEvent("keydown", { preventDefault() {}, stopPropagation() {}, ...init });

test("Enter while composing Chinese does not run the highlighted result", async () => {
  const env = createPaletteEnv({ withTabs: true });
  env.PR.openCommandPalette();
  await settled();
  const input = env.cpSubNodes["#cpInput"];
  pressKey(input, { key: "Enter", isComposing: true });
  pressKey(input, { key: "Enter", keyCode: 229 });
  assert.equal(env.PR.isCommandPaletteOpen(), true);
  assert.equal(env.openTabsCalls.length, 0);
});

test("Enter pressed before the results arrive opens the new first result, not the old one", async () => {
  const env = createPaletteEnv({ withTabs: true });
  env.PR.openCommandPalette();
  await settled();
  const input = env.cpSubNodes["#cpInput"];
  input.value = "attention";
  input.dispatchEvent("input", {});
  pressKey(input, { key: "Enter" });
  assert.equal(env.openTabsCalls.length, 0, "waits for the search");
  await new Promise((r) => setTimeout(r, 220));
  await settled();
  assert.equal(env.openTabsCalls.length, 1);
  assert.ok(env.openTabsCalls[0].startsWith("/read/p1"));
});

test("search results draw LaTeX, and a long passage is never cut inside a formula", async () => {
  const long = "前文".repeat(40) + "$" + String.raw`\mathcal{L}_{a} + `.repeat(6) + "x$ 之後的 VLM 模型" + "後文".repeat(300);
  const env = createPaletteEnv({ fetchHandler: async (url) => ({ ok: true, status: 200, json: async () => (url.startsWith("/api/search?") ? {
    papers: [{ id: "p1", title: "$X^2$-VLM: All-in-One" }],
    hits: [{ id: "h1", paper_id: "p1", title: "$X^2$-VLM", kind: "note", snippet: "定義 $X^2$-VLM" }, { id: "h2", paper_id: "p1", title: "T", kind: "paper", snippet: long }],
  } : {}) }) });
  const context = { window: { PR: env.PR }, URL, katex: require("../easyread/web/vendor/katex/katex.min.js") };
  vm.runInNewContext(readWeb("js/common/markup.js"), context);
  env.PR.openCommandPalette("VLM");
  await new Promise((resolve) => setTimeout(resolve, 220));
  const html = env.cpSubNodes["#cpResults"].innerHTML;
  assert.equal((html.match(/class="katex"/g) || []).length, 4);
  assert.ok(!html.includes("$"));
  assert.ok(html.includes('<span class="cp-item-sub">…<span class="katex">'));
  assert.ok(html.includes('<mark class="cp-mark">VLM</mark>'));
});

test("the desktop tab shell loads what the palette needs to draw formulas", () => {
  const shell = readWeb("tabs.html");
  for (const asset of ["vendor/katex/katex.min.css", "vendor/katex/katex.min.js", "js/common/markup.js"]) assert.ok(shell.includes("/web/" + asset), asset);
  assert.ok(shell.indexOf("katex.min.js") < shell.indexOf("markup.js"));
  const window = { PR: {} }; // no util.js there
  vm.runInNewContext(readWeb("js/common/markup.js"), { window, URL, katex: require("../easyread/web/vendor/katex/katex.min.js") });
  assert.ok(window.PR.highlightSnippet("<b> $x$", [], "cp-mark").startsWith('&lt;b&gt; <span class="katex">'));
});

test("a failed search offers a retry that searches again", async () => {
  let fail = true;
  const env = createPaletteEnv({
    fetchHandler: async (url) => {
      if (url.startsWith("/api/search?") && fail) throw new TypeError("Failed to fetch");
      return { ok: true, status: 200, json: async () => ({ papers: [{ id: "p1", title_zh: "注意力機制" }], hits: [], mode: "fts" }) };
    },
  });
  env.PR.openCommandPalette();
  await settled();
  const input = env.cpSubNodes["#cpInput"], results = env.cpSubNodes["#cpResults"];
  input.value = "attention";
  input.dispatchEvent("input", {});
  await new Promise((r) => setTimeout(r, 220));
  await settled();
  assert.ok(results.innerHTML.includes("data-cp-retry"));
  fail = false;
  results.dispatchEvent("click", { target: { closest: (s) => (s === "[data-cp-retry]" ? {} : null) } });
  await new Promise((r) => setTimeout(r, 50));
  await settled();
  assert.ok(results.innerHTML.includes("注意力機制"));
});

test("the palette shortcut follows the one set in Settings and can be turned off", () => {
  for (const [saved, press, opens] of [
    [{ palette: "mod+shift+p" }, { key: "p", ctrlKey: true, shiftKey: true }, true],
    [{ palette: "mod+shift+p" }, { key: "k", ctrlKey: true }, false],
    [{ palette: "" }, { key: "k", ctrlKey: true }, false],
  ]) {
    const env = createPaletteEnv();
    env.context.localStorage.setItem("easyread-keys", JSON.stringify(saved));
    env.dispatchKeydown(press);
    assert.equal(env.PR.isCommandPaletteOpen(), opens, JSON.stringify([saved, press]));
  }
});

test("Claude models that start at medium effort are labelled so", () => {
  const window = { PR: { t: (s) => s, esc: (s) => s } };
  vm.runInNewContext(readWeb("js/reader/chat-effort.js"), { window });
  const at = (actual) => window.PR.chatEffort.fallback({ catalog: { claude: { models: [{ id: "opus", actual }] } } }, { engine: "claude", model: "opus" });
  assert.equal(at("Claude Opus 5.5"), "medium");
  assert.equal(at("Claude Opus 5.6"), "medium");
  assert.equal(at("Claude Sonnet 5.6"), "medium");
  assert.equal(at("Claude Opus 5"), "high");
});
