const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const readWeb = (rel) => fs.readFileSync(path.join(__dirname, "../easyread/web", rel), "utf8");

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) { names.forEach((n) => set.add(n)); },
    remove(...names) { names.forEach((n) => set.delete(n)); },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) { set.delete(name); return false; }
        set.add(name); return true;
      }
      if (force) set.add(name); else set.delete(name);
      return !!force;
    },
    contains(name) { return set.has(name); },
  };
}

function makeElement(tag = "div") {
  const attrs = {};
  const listeners = {};
  let capturedPointer = null;
  const el = {
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = String(v); },
      getPropertyValue(k) { return this[k] || ""; },
      removeProperty(k) { delete this[k]; },
    },
    hidden: false,
    disabled: false,
    draggable: false,
    tabIndex: 0,
    title: "",
    value: "",
    children: [],
    childNodes: [],
    parentNode: null,
    classList: makeClassList(),
    _innerHTML: "",
    _textContent: "",
    _popoverOpen: false,
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) { this._innerHTML = String(v); },
    get textContent() { return this._textContent; },
    set textContent(v) { this._textContent = String(v); },
    get firstElementChild() { return this.children[0] || null; },
    get lastElementChild() { return this.children[this.children.length - 1] || null; },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === "id") this.id = String(v);
    },
    getAttribute(k) { return attrs[k] ?? null; },
    removeAttribute(k) { delete attrs[k]; },
    hasAttribute(k) { return k in attrs; },
    matches(sel) {
      if (sel === ":popover-open") return !!this._popoverOpen;
      return matchesSimple(this, sel);
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSimple(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") {
          n.parentNode = this;
          this.children.push(n);
          this.childNodes.push(n);
        }
      }
    },
    insertBefore(n, ref) {
      if (!n) return n;
      n.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx < 0) { this.children.push(n); this.childNodes.push(n); }
      else { this.children.splice(idx, 0, n); this.childNodes.splice(idx, 0, n); }
      return n;
    },
    replaceChildren(...nodes) {
      this.children = [];
      this.childNodes = [];
      this.append(...nodes);
    },
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this);
        this.parentNode = null;
      }
    },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) {
      if (listeners[type]) listeners[type] = listeners[type].filter((f) => f !== fn);
    },
    dispatch(type, event = {}) {
      event.target ||= this;
      event.preventDefault ||= () => { event.defaultPrevented = true; };
      event.stopPropagation ||= () => { event.stopped = true; };
      event.stopImmediatePropagation ||= () => { event.stoppedImmediate = true; };
      for (const fn of listeners[type] || []) fn.call(this, event);
      if (this["on" + type]) this["on" + type](event);
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (matchesSimple(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    contains(node) {
      let cur = node;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
    },
    focus() { this._focused = true; },
    insertAdjacentHTML(_pos, html) { this._innerHTML += String(html); },
    showPopover() { this._popoverOpen = true; },
    hidePopover() { this._popoverOpen = false; },
    setPointerCapture(id) { capturedPointer = id; },
    hasPointerCapture(id) { return capturedPointer === id; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; },
  };
  return el;
}

function matchesSimple(el, sel) {
  if (!el || !sel) return false;
  if (sel === "button") return el.tagName === "BUTTON";
  if (sel === '.dock-tab[aria-pressed="true"]') {
    return el.className.split(/\s+/).includes("dock-tab") && el.getAttribute("aria-pressed") === "true";
  }
  if (sel === ".dock-tab[data-key]") {
    return el.className.split(/\s+/).includes("dock-tab") && el.dataset?.key !== undefined;
  }
  if (sel.startsWith(".")) return el.className.split(/\s+/).includes(sel.slice(1));
  if (sel === "[data-preset]") return el.dataset?.preset !== undefined;
  if (sel === "[data-open]") return el.dataset?.open !== undefined;
  if (sel === "[data-close]") return el.dataset?.close !== undefined;
  if (sel === "[data-key]") return el.dataset?.key !== undefined;
  const m = sel.match(/^\[data-(\w+)="([^"]+)"\]$/);
  if (m) return el.dataset?.[m[1]] === m[2];
  return false;
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    _map: map,
  };
}

function setupDock(opts = {}) {
  const body = makeElement("body");
  const dock = makeElement("aside");
  dock.id = "readerDock";
  dock.hidden = true;
  const pageview = makeElement("section"); pageview.id = "pageview";
  const notespanel = makeElement("section"); notespanel.id = "notespanel";
  const chatpanel = makeElement("section"); chatpanel.id = "chatpanel";
  const researchpanel = makeElement("section"); researchpanel.id = "researchpanel";
  const toolbarBtns = {
    pages: makeElement("button"),
    notes: makeElement("button"),
    chat: makeElement("button"),
    research: makeElement("button"),
  };
  body.append(dock, pageview, notespanel, chatpanel, researchpanel);

  const bySel = {
    "#readerDock": dock,
    "#pageview": pageview,
    "#notespanel": notespanel,
    "#chatpanel": chatpanel,
    "#researchpanel": researchpanel,
    '[data-act="pages"]': toolbarBtns.pages,
    '[data-act="notes"]': toolbarBtns.notes,
    '[data-act="chat"]': toolbarBtns.chat,
    '[data-act="research"]': toolbarBtns.research,
  };

  const document = {
    body,
    createElement(tag) {
      const el = makeElement(tag);
      Object.defineProperty(el, "innerHTML", {
        get() { return this._innerHTML; },
        set(html) {
          this._innerHTML = String(html);
          this.children = [];
          this.childNodes = [];
          if (this._innerHTML.includes("dock-head")) {
            const head = makeElement("div"); head.className = "dock-head";
            const tabs = makeElement("div"); tabs.className = "dock-tabs";
            const add = makeElement("button"); add.className = "btn dock-add";
            const split = makeElement("button"); split.className = "btn dock-split";
            const menu = makeElement("div"); menu.className = "dock-menu";
            const list = makeElement("div"); list.className = "menu-list";
            menu.append(list);
            head.append(tabs, add, split, menu);
            const content = makeElement("div"); content.className = "dock-content";
            this.append(head, content);
          }
        },
      });
      return el;
    },
    addEventListener() {},
  };

  const events = new Map();
  const calls = { renderNotes: 0, renderResearch: 0, syncPage: 0, toggleChat: 0, toggleResearch: 0, togglePages: 0, toggleNotes: 0, resources: [] };
  const PR = {
    pid: "paper-1",
    paperKey: "paper-1",
    $: (sel) => bySel[sel] || null,
    $$: () => [],
    t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (_, k) => v[k]) : s),
    icon: (name) => `<svg data-icon="${name}"></svg>`,
    feature: opts.feature || (() => true),
    chatView: opts.chatView !== undefined ? opts.chatView : () => true,
    store: { mode: opts.mode || "server" },
    blockById: {
      fig1: { id: "fig1", type: "figure", num: "1" },
    },
    media: { isMedia: (b) => !!b && b.type === "figure", label: (b) => `圖 ${b.num}` },
    state: {
      paper: opts.paper !== undefined ? opts.paper : { meta: { source_type: opts.sourceType || "pdf" } },
    },
    on(name, fn) { (events.get(name) || events.set(name, []).get(name)).push(fn); },
    emit(name, arg) { for (const fn of events.get(name) || []) fn(arg); },
    setSideSpace() {},
    renderNotesPanel() {
      if (opts.requireOrder && !PR.order) throw new TypeError("Cannot read properties of undefined");
      calls.renderNotes++;
    },
    renderResearchPanel() { calls.renderResearch++; researchpanel.append(makeElement("div")); },
    syncPage() { calls.syncPage++; },
    toggleChat: opts.withToggleChat ? (force) => {
      calls.toggleChat++;
      if (force !== false) { PR.openSide("chat"); chatpanel.append(makeElement("div")); }
    } : undefined,
    toggleResearch: opts.withTogglePanelFns ? (force) => {
      calls.toggleResearch++;
      if (force !== false) PR.openSide("research");
    } : undefined,
    togglePages: opts.withTogglePanelFns ? (force) => {
      calls.togglePages++;
      if (force !== false) PR.openSide("pages");
    } : undefined,
    toggleNotesPanel: opts.withTogglePanelFns ? (force) => {
      calls.toggleNotes++;
      if (force !== false) PR.openSide("notes");
    } : undefined,
    renderDockResource(key) { calls.resources.push(key); },
    ...(opts.prExtra || {}),
  };

  const ctx = {
    window: { PR },
    innerWidth: 1280,
    innerHeight: 800,
    document,
    console,
  };
  if (opts.localStorage !== undefined) {
    ctx.localStorage = opts.localStorage;
    ctx.window.localStorage = opts.localStorage;
  }

  vm.runInNewContext(readWeb("js/reader/reader-dock.js"), ctx);
  return { PR, dock, body, calls, localStorage: opts.localStorage };
}

test("saves dock state on draw() and divider drag/keydown, and handles missing or broken localStorage", () => {
  // Missing localStorage does not throw
  const noLs = setupDock({ localStorage: undefined });
  noLs.PR.openSide("notes");
  assert.equal(noLs.PR.side, "notes");

  // Throwing localStorage does not throw
  const badLs = setupDock({
    localStorage: {
      getItem() { throw new Error("SecurityError"); },
      setItem() { throw new Error("QuotaExceededError"); },
    },
  });
  badLs.PR.openSide("pages");
  assert.equal(badLs.PR.side, "pages");

  // Invalid JSON or array in localStorage is ignored cleanly
  const corruptLs = makeMemoryStorage({ "paperread-dock-layout": "{not-valid-json" });
  const corrupt = setupDock({ localStorage: corruptLs });
  assert.equal(corrupt.dock.hidden, true);

  // Empty string / boolean / NaN ratio in localStorage does not overwrite default ratio=50,
  // and 0-height dock rect during pointermove does not produce NaN%
  const badRatioLs = makeMemoryStorage({
    "paperread-dock-layout": JSON.stringify({
      open: true,
      current: 0,
      ratio: "",
      groups: [{ tabs: ["pages"], active: "pages" }, { tabs: ["notes"], active: "notes" }],
    }),
  });
  const badRatioEnv = setupDock({ localStorage: badRatioLs });
  assert.equal(badRatioEnv.dock.style.getPropertyValue("--dock-first"), "50%");
  const badDivider = badRatioEnv.dock.querySelector(".dock-divider");
  badRatioEnv.dock.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 0 });
  badDivider.dispatch("pointerdown", { pointerId: 2 });
  badDivider.dispatch("pointermove", { pointerId: 2, clientY: 100 });
  badDivider.dispatch("pointerup", { pointerId: 2 });
  assert.equal(badRatioEnv.dock.style.getPropertyValue("--dock-first"), "50%");

  // Normal persistence on draw and divider drag
  const ls = makeMemoryStorage();
  const { PR, dock } = setupDock({ localStorage: ls });
  PR.openSide("pages");
  let saved = JSON.parse(ls.getItem("paperread-dock-layout"));
  assert.equal(saved.open, true);
  assert.equal(saved.current, 0);
  assert.equal(saved.ratio, 50);
  assert.deepEqual(saved.groups, [
    { tabs: ["pages"], active: "pages" },
    { tabs: [], active: null },
  ]);

  PR.openSide("notes");
  const splitBtn = dock.querySelector(".dock-split");
  dock.dispatch("click", { target: splitBtn });
  saved = JSON.parse(ls.getItem("paperread-dock-layout"));
  assert.equal(saved.groups[0].active, "pages");
  assert.equal(saved.groups[1].active, "notes");

  // Drag divider to 62% (248 / 400 = 0.62) and release
  const divider = dock.querySelector(".dock-divider");
  divider.dispatch("pointerdown", { pointerId: 1 });
  divider.dispatch("pointermove", { pointerId: 1, clientY: 248 });
  divider.dispatch("pointerup", { pointerId: 1 });
  saved = JSON.parse(ls.getItem("paperread-dock-layout"));
  assert.equal(saved.ratio, 62);
  assert.equal(dock.style.getPropertyValue("--dock-first"), "62%");

  // Keyboard resize also persists ratio
  divider.dispatch("keydown", { key: "ArrowDown" });
  saved = JSON.parse(ls.getItem("paperread-dock-layout"));
  assert.equal(saved.ratio, 67);

  // Closing dock records open: false while preserving tabs & ratio
  PR.openSide(null);
  saved = JSON.parse(ls.getItem("paperread-dock-layout"));
  assert.equal(saved.open, false);
  assert.equal(saved.ratio, 67);
  assert.deepEqual(saved.groups, [
    { tabs: ["pages"], active: "pages" },
    { tabs: ["notes"], active: "notes" },
  ]);
});

test("restores saved layout, applies ratio, filters fig:* temporary tabs, and respects allowed(key)", () => {
  const ls = makeMemoryStorage();
  ls.setItem("paperread-dock-layout", JSON.stringify({
    open: true,
    current: 1,
    ratio: 64,
    groups: [
      { tabs: ["pages", "fig:fig1"], active: "fig:fig1" },
      { tabs: ["notes", "fig:fig2", "map"], active: "notes" },
    ],
  }));

  // 1. Standard PDF paper: restores split layout, ratio=64, strips fig:* and picks fallback active "pages" for group 0
  const env1 = setupDock({ localStorage: ls, sourceType: "pdf" });
  assert.equal(env1.dock.hidden, false);
  assert.equal(env1.dock.classList.contains("split"), true);
  assert.equal(env1.dock.style.getPropertyValue("--dock-first"), "64%");
  assert.equal(env1.dock.querySelector(".dock-divider").getAttribute("aria-valuenow"), "64");
  assert.equal(env1.PR.dockVisible("pages"), true);
  assert.equal(env1.PR.dockVisible("notes"), true);
  assert.equal(env1.PR.dockVisible("fig:fig1"), false);
  assert.equal(env1.PR.side, "notes"); // current=1 -> notes
  const normalized = JSON.parse(ls.getItem("paperread-dock-layout"));
  assert.deepEqual(normalized.groups, [
    { tabs: ["pages"], active: "pages" },
    { tabs: ["notes", "map"], active: "notes" },
  ]);

  // 2. Web paper: filters out "pages", leaving group 0 empty -> promotes group 1 ("notes", "map") into group 0
  ls.setItem("paperread-dock-layout", JSON.stringify({
    open: true,
    current: 0,
    ratio: 58,
    groups: [
      { tabs: ["pages"], active: "pages" },
      { tabs: ["notes", "map"], active: "map" },
    ],
  }));
  const env2 = setupDock({ localStorage: ls, sourceType: "web" });
  assert.equal(env2.dock.hidden, false);
  assert.equal(env2.dock.classList.contains("split"), false);
  assert.equal(env2.PR.dockVisible("pages"), false);
  assert.equal(env2.PR.dockVisible("map"), true);
  assert.equal(env2.PR.side, "map");

  // 3. Only fig:* saved -> filtered to empty, dock remains hidden
  ls.setItem("paperread-dock-layout", JSON.stringify({
    open: true,
    current: 0,
    ratio: 55,
    groups: [
      { tabs: ["fig:fig1"], active: "fig:fig1" },
      { tabs: [], active: null },
    ],
  }));
  const env3 = setupDock({ localStorage: ls });
  assert.equal(env3.dock.hidden, true);
  assert.equal(env3.PR.side, null);

  // 4. open: false restores tabs & ratio without opening dock, and toggleDock() reopens remembered tab
  ls.setItem("paperread-dock-layout", JSON.stringify({
    open: false,
    current: 0,
    ratio: 57,
    groups: [
      { tabs: ["notes"], active: "notes" },
      { tabs: [], active: null },
    ],
  }));
  const env4 = setupDock({ localStorage: ls });
  assert.equal(env4.dock.hidden, true);
  assert.equal(env4.dock.style.getPropertyValue("--dock-first"), "57%");
  env4.PR.toggleDock();
  assert.equal(env4.dock.hidden, false);
  assert.equal(env4.PR.side, "notes");

  // 5. Deferred browser boot (paper initially null + PR.load exists) waits for syncDockFeatures()
  // and when PR.renderPaper exists, waits for "rendered" so PR.order is ready before renderNotesPanel()
  ls.setItem("paperread-dock-layout", JSON.stringify({
    open: true,
    current: 0,
    ratio: 55,
    groups: [
      { tabs: ["chat"], active: "chat" },
      { tabs: ["research"], active: "research" },
    ],
  }));
  const env5 = setupDock({
    localStorage: ls,
    paper: null,
    chatView: undefined,
    withToggleChat: true,
    prExtra: { load: async () => {} },
  });
  assert.equal(env5.dock.hidden, true, "does not prematurely restore/strip chat before PR.load()");
  env5.PR.state.paper = { meta: { source_type: "pdf" } };
  env5.PR.chatView = () => true;
  env5.PR.syncDockFeatures();
  assert.equal(env5.dock.hidden, false);
  assert.equal(env5.PR.dockVisible("chat"), true);
  assert.equal(env5.PR.dockVisible("research"), true);
  assert.equal(env5.calls.toggleChat, 1);

  // 6. Full browser boot with PR.renderPaper + "notes" saved: syncDockFeatures() defers until "rendered"
  ls.setItem("paperread-dock-layout", JSON.stringify({
    open: true,
    current: 0,
    ratio: 60,
    groups: [
      { tabs: ["notes"], active: "notes" },
      { tabs: [], active: null },
    ],
  }));
  const env6 = setupDock({
    localStorage: ls,
    paper: null,
    requireOrder: true,
    prExtra: {
      load: async () => {},
      renderPaper() {
        env6.PR.order = { b1: 0 };
        env6.PR.emit("rendered");
      },
    },
  });
  env6.PR.state.paper = { meta: { source_type: "pdf" } };
  env6.PR.syncDockFeatures();
  assert.equal(env6.calls.renderNotes, 0, "does not call renderNotesPanel before PR.renderPaper() builds PR.order");
  env6.PR.renderPaper();
  assert.equal(env6.calls.renderNotes, 1);
  assert.equal(env6.dock.hidden, false);
  assert.equal(env6.PR.dockVisible("notes"), true);
  assert.equal(env6.dock.style.getPropertyValue("--dock-first"), "60%");
});

test("PR.applyDockPreset is removed while Dock layout state still auto-persists and restores", () => {
  const ls = makeMemoryStorage();
  const env1 = setupDock({ localStorage: ls, withToggleChat: true });
  assert.equal(env1.PR.applyDockPreset, undefined, "Dock presets helper is removed");
  env1.PR.openSide("pages");
  env1.PR.openSide("notes");
  env1.dock.dispatch("click", { target: env1.dock.querySelector(".dock-split") });
  const saved = JSON.parse(ls.getItem("paperread-dock-layout"));
  assert.ok(saved && saved.ratio);
  assert.equal(env1.PR.dockVisible("pages"), true);
  assert.equal(env1.PR.dockVisible("notes"), true);

  const env2 = setupDock({ localStorage: ls, withToggleChat: true });
  env2.PR.syncDockFeatures();
  assert.equal(env2.PR.dockVisible("pages"), true);
  assert.equal(env2.PR.dockVisible("notes"), true);
});

test("+ menu does not render presets block and filters panels by allowed(key)", () => {
  const ls = makeMemoryStorage();
  const pdfEnv = setupDock({ localStorage: ls, sourceType: "pdf" });
  pdfEnv.PR.openSide("pages");
  const addBtn = pdfEnv.dock.querySelector(".dock-add");
  pdfEnv.dock.dispatch("click", { target: addBtn });
  assert.equal(pdfEnv.dock.querySelector(".dock-menu-presets"), null, "dock-menu-presets block is removed");
  const items = pdfEnv.dock.querySelectorAll("[data-open]");
  assert.ok(items.some((el) => el.dataset.open === "notes"));
  assert.ok(items.some((el) => el.dataset.open === "chat"));
});

test("reader.html, reader.css, and reader-dock.css reflect sticker consolidation into #inkTools and preset removal", () => {
  const html = readWeb("reader.html");
  assert.doesNotMatch(html, /class="seg annot-seg"/);
  assert.match(
    html,
    /<div[^>]*id="inkTools"[\s\S]*?<button[^>]*id="stickerToggle"[^>]*>/
  );
  assert.doesNotMatch(html, /title="貼紙（S）"/);

  const readerCss = readWeb("css/reader.css");
  assert.doesNotMatch(readerCss, /\.annot-seg\b/);
  const midRule = readerCss.match(/@media\s*\(min-width:\s*761px\)\s*and\s*\(max-width:\s*1180px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(midRule, "761px-1180px media query exists in reader.css");
  for (const token of [
    '[data-act="pages"]',
    '[data-act="notes"]',
    '[data-act="chat"]',
    '[data-act="research"]',
    "#bar .ink-toggle > span",
    ".save-state > span",
    ".bar-section",
  ]) {
    assert.ok(midRule[1].includes(token), `761px-1180px rule covers ${token}`);
  }
  assert.match(readerCss, /#bar\s*>\s*\.view-seg\s*\{\s*display:\s*none;\s*\}/);

  const dockCss = readWeb("css/reader-dock.css");
  assert.doesNotMatch(dockCss, /\.dock-menu-presets\b/);
  assert.doesNotMatch(dockCss, /\.dock-preset-btn\b/);
});
