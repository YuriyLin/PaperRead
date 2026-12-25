const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const readWeb = (rel) => fs.readFileSync(path.join(__dirname, "../easyread/web", rel), "utf8");

function makeNode(tag = "div", id = "") {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const n = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    value: "",
    checked: false,
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
    children: [],
    parentNode: null,
    _html: "",
    _text: "",
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v); },
    get firstElementChild() { return this.children[0] || this._fec || (this._fec = makeNode("button")); },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v); },
    classList: {
      add(...xs) { xs.forEach((x) => classes.add(x)); },
      remove(...xs) { xs.forEach((x) => classes.delete(x)); },
      toggle(x, f) { if (f === undefined) { if (classes.has(x)) { classes.delete(x); return false; } classes.add(x); return true; } f ? classes.add(x) : classes.delete(x); return !!f; },
      contains(x) { return classes.has(x); },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    append(...xs) { xs.forEach((c) => { if (c && typeof c === "object") { c.parentNode = this; this.children.push(c); } }); },
    appendChild(c) { this.append(c); return c; },
    prepend(c) { if (c && typeof c === "object") { c.parentNode = this; this.children.unshift(c); } },
    insertBefore(c) { if (c && typeof c === "object") { c.parentNode = this; this.children.push(c); } },
    remove() {},
    closest() { return null; },
    _sub: new Map(),
    querySelector(sel) {
      if (!this._sub.has(sel)) this._sub.set(sel, makeNode("div"));
      return this._sub.get(sel);
    },
    querySelectorAll() { return []; },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatchEvent(ev, payload = {}) {
      for (const fn of listeners.get(ev) || []) fn(payload);
    },
    focus() {},
    click() {},
    scrollIntoView() {},
  };
  return n;
}

test("research-task-monitor handles PR.lang string and auto-hides capsule on completion", async () => {
  const capsule = makeNode("div", "pr-research-task-entry");
  capsule.hidden = true;
  const dialog = makeNode("div", "prTaskMonitorDlg");
  dialog.hidden = true;
  const body = makeNode("body");
  let taskState = "running";
  let ackCalls = 0;

  const PR = {
    lang: "en", // string, NOT function — must not throw "PR.lang is not a function"
    t: (s) => s,
    esc: (s) => String(s || ""),
    toast: () => {},
    icon: () => "",
    api: async (url) => {
      if (url.includes("/ack")) {
        ackCalls++;
        return { task: { id: "t1", kind: "smart-annotate", state: "completed", acknowledged: true } };
      }
      if (url.includes("/tasks/")) {
        return { task: { id: "t1", kind: "smart-annotate", state: taskState, message: "done", result: { count: 2 } } };
      }
      return {};
    },
  };

  const doc = {
    body,
    head: makeNode("head"),
    hidden: false,
    getElementById: (id) => (id === "pr-research-task-entry" ? capsule : id === "prTaskMonitorDlg" ? dialog : null),
    querySelector: (sel) => (sel === "#pr-research-task-entry" ? capsule : null),
    createElement: (t) => makeNode(t),
    addEventListener() {},
  };
  PR.$ = (sel) => doc.querySelector(sel);
  PR.el = (tag, attrs = {}, html = "") => {
    const el = makeNode(tag, attrs?.id || "");
    if (html) el.innerHTML = html;
    return el;
  };

  const ctx = {
    window: { PR, addEventListener() {}, location: { pathname: "/" } },
    document: doc,
    location: { pathname: "/" },
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem() {} },
  };
  vm.runInNewContext(readWeb("js/common/research-task-monitor.js"), ctx);

  // Should format time cleanly with PR.lang === "en" without throwing
  PR.researchTaskMonitor.track({
    id: "t1",
    kind: "smart-annotate",
    paper_id: "p1",
    state: "completed",
    updated: 1700000000,
    message: "完成",
    result: { count: 2 },
  }, true);
  await new Promise((r) => setTimeout(r, 30));

  // smart-annotate completion must acknowledge/auto-hide capsule so it never gets stuck
  assert.ok(ackCalls >= 1, "smart-annotate completion auto-acknowledges capsule");
  assert.equal(capsule.hidden, true, "capsule hides after terminal smart-annotate completion");
});

test("tabs.js respects PR.canSleepTab hook when > 5 tabs are open", () => {
  const docEvents = new Map();
  let canSleepResult = false;
  const panes = makeNode("div");
  const tabsStrip = makeNode("div");
  const doc = {
    head: makeNode("head"),
    body: makeNode("body"),
    documentElement: { dataset: {} },
    createElement: (t) => makeNode(t),
    createDocumentFragment: () => makeNode("fragment"),
    querySelector: (s) => (s === "#tabs" ? tabsStrip : s === "#panes" ? panes : null),
    addEventListener: (ev, fn, cap) => docEvents.set((cap ? "cap:" : "") + ev, fn),
  };

  const storage = new Map();
  const ctx = {
    document: doc,
    window: { PR: { t: (s) => s }, addEventListener() {} },
    URL,
    URLSearchParams,
    location: { origin: "http://127.0.0.1:8765", search: "" },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
  };
  vm.runInNewContext(readWeb("js/tabs.js"), ctx);

  // Open 6 paper tabs in addition to library/research
  for (let i = 1; i <= 6; i++) {
    ctx.window.easyreadTabs.open("/read/p" + i, "Paper " + i);
  }
  const researchFrame = panes.children.find((f) => f.src && f.src.includes("research")) || panes.children[1];
  researchFrame.contentWindow = { PR: { canSleepTab: () => canSleepResult } };

  // Make research frame the oldest LRU live pane by touching all other frames after it
  const frames = panes.children.filter((f) => f.tagName === "IFRAME");
  assert.ok(frames.length >= 6);
  // Ensure researchFrame is never slept while canSleepTab() returns false
  for (let i = 1; i <= 6; i++) {
    ctx.window.easyreadTabs.open("/read/p" + i, "Paper " + i);
  }
  assert.ok(researchFrame.src, "research iframe stays alive while canSleepTab returns false");

  // Once canSleepTab returns true, tabs.js source clearly checks canSleepTab before sleepTab
  canSleepResult = true;
  const tabsSrc = readWeb("js/tabs.js");
  assert.match(tabsSrc, /function canSleepTab\b/);
  assert.match(tabsSrc, /if\s*\(!canSleepTab\(tab\)\)\s*return;/);
});

test("shortcuts sync: palette shortcut is customizable in settings & help; sticker S shortcut removed", () => {
  const settingsTabs = readWeb("js/common/settings-tabs.js");
  assert.doesNotMatch(settingsTabs, /Ctrl\+K \/ ⌘K/, "palette shortcut is no longer a fixed row");
  assert.match(settingsTabs, /PR\.keyCombo/);

  const helpJs = readWeb("js/library/help.js");
  assert.match(helpJs, /PR\.keymap\.palette/);
  assert.match(helpJs, /全域搜尋與指令面板/);
  assert.doesNotMatch(helpJs, /stickerToggle/);

  const featuresJs = readWeb("js/common/features.js");
  assert.doesNotMatch(featuresJs, /stickerToggle/);
  assert.match(featuresJs, /\["palette", PR\.t\("全域搜尋與指令面板"\), "mod\+k"/);

  const keysJs = readWeb("js/reader/keys.js");
  assert.doesNotMatch(keysJs, /stickerToggle/);

  const panelsJs = readWeb("js/reader/panels.js");
  assert.doesNotMatch(panelsJs, /Ctrl\/⌘\+K/, "help reads the palette key from the keymap");
  assert.doesNotMatch(panelsJs, /我的關鍵字/);
  assert.doesNotMatch(panelsJs, /keyOf\(["']stickerToggle/);

  const anchorJs = readWeb("js/reader/anchor.js");
  assert.doesNotMatch(anchorJs, /data-s="keyword"/);
});

test("PRMatrix supports >5 papers, sorted page citations, passage/page footer, bottom add row, and clean toolbar", async () => {
  const apiCalls = [];
  const sampleMatrix = {
    id: "m1",
    title: "VLM 實證比較",
    focus: "",
    paper_ids: ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"],
    paper_count: 8,
    columns: [
      { id: "c1", name: "核心方法", prompt_hint: "模型架構與剪枝策略" },
      { id: "c2", name: "現有侷限", prompt_hint: "" },
    ],
    cells: {
      p1: {
        c1: {
          value: "**採用動態稀疏路由降低計算量**\n- **稀疏路由**：依分數丟棄 50% token",
          status: "filled",
          edited_by_user: false,
          evidence: [
            { block_id: "b31", page: 5, quote: "Page 5 detail." },
            { block_id: "b19", page: 2, quote: "Page 2 first." },
            { block_id: "b04", page: 1, quote: "Page 1 intro." },
            { block_id: "b20", page: 2, quote: "Page 2 second." },
          ],
          structured: {
            summary: "採用動態稀疏路由降低計算量",
            points: [
              {
                label: "稀疏路由",
                text: "依分數丟棄 50% token",
                evidence_refs: [
                  { block_id: "b31", page: 5, quote: "Page 5 detail." },
                  { block_id: "b19", page: 2, quote: "Page 2 first." },
                  { block_id: "b04", page: 1, quote: "Page 1 intro." },
                  { block_id: "b20", page: 2, quote: "Page 2 second." },
                ],
              },
            ],
          },
        },
        c2: {
          value: "Legacy plain text cell without structured json。；",
          status: "filled",
          edited_by_user: false,
          evidence: [{ block_id: "b22", page: 6, quote: "Limited to single turn." }],
          structured: null,
        },
      },
      p2: {
        c1: {
          value: "User manual text with semicolon。；",
          status: "filled",
          edited_by_user: true,
          evidence: [],
          structured: null,
        },
      },
    },
  };
  let modalTitle = "";
  let modalHtml = "";

  const PR = {
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    api: async (url, opts) => {
      apiCalls.push({ url, opts });
      if (url.endsWith("/matrices")) return { matrices: [sampleMatrix] };
      if (url.endsWith("/matrices/m1")) return { matrix: sampleMatrix, fill_task: null };
      if (url.endsWith("/matrices/m1/columns/reorder")) {
        sampleMatrix.columns.reverse();
        return { matrix: sampleMatrix };
      }
      if (url.endsWith("/matrices/m1/cells")) {
        sampleMatrix.cells.p1.c1.value = opts.body.value;
        sampleMatrix.cells.p1.c1.structured = null;
        sampleMatrix.cells.p1.c1.edited_by_user = true;
        return { matrix: sampleMatrix, cell: sampleMatrix.cells.p1.c1 };
      }
      return {};
    },
    toast: () => {},
  };

  const doc = {
    querySelector: (sel) => (sel === "[data-matrix-cell-input]" ? { value: "Edited method", focus() {}, setSelectionRange() {} } : null),
    createElement: (t) => makeNode(t),
    body: makeNode("body"),
  };
  const ctx = { window: { PR }, document: doc, setTimeout, clearTimeout };
  vm.runInNewContext(readWeb("js/research/matrix.js"), ctx);

  const host = makeNode("section");
  ctx.window.PRMatrix.init({
    apiBase: "/api/research/v2",
    getItems: () => sampleMatrix.paper_ids.map((id) => ({ id, title_zh: "Paper " + id, year: "2026", venue: "CVPR", tags: ["VLM"], parsed_blocks: 10 })),
    getCategories: () => ["VLM"],
    getReports: () => [],
    openModal: (t, h) => { modalTitle = t; modalHtml = h; },
    renderMatrixView: () => ctx.window.PRMatrix.render(host, "<div id='rep-stub'></div>", ""),
  });

  await ctx.window.PRMatrix.loadList("m1");
  ctx.window.PRMatrix.render(host, "", "");
  assert.ok(host.innerHTML.includes("論文 (8 篇)"), "renders matrix with 8 papers (> 5 limit)");
  assert.ok(host.innerHTML.includes("採用動態稀疏路由降低計算量"), "renders structured cell summary");
  assert.ok(host.innerHTML.includes("rw-m-points"), "renders structured bullet points");
  assert.ok(host.innerHTML.includes("rw-m-cell-inner"), "wraps cell content and footer in flex container");
  assert.ok(host.innerHTML.includes("rw-m-addrow"), "renders bottom + 加入論文 row");
  assert.ok(host.innerHTML.includes('rw-m-sw-current">VLM 實證比較<'), "switcher trigger omits ambiguous (8) suffix");
  assert.ok(host.innerHTML.includes("補齊 13 個空白格"), "fill button shows exact empty count");

  // Verify ascending page sort: [p.1] before [p.2 (2)] before [p.5]
  const idxP1 = host.innerHTML.indexOf("[p.1]");
  const idxP2 = host.innerHTML.indexOf("[p.2 (2)]");
  const idxP5 = host.innerHTML.indexOf("[p.5]");
  assert.ok(idxP1 > 0 && idxP2 > idxP1 && idxP5 > idxP2, "page badges sorted ascending and show multi-passage count");
  assert.ok(host.innerHTML.includes("4 處段落 · 3 頁"), "footer distinguishes total evidence passages vs unique pages");
  assert.ok(host.innerHTML.includes("Legacy plain text cell without structured json。"), "cleans trailing mixed punctuation 。； on non-edited cell display");
  assert.ok(!host.innerHTML.includes("Legacy plain text cell without structured json。；"), "does not display residual 。； on auto-extracted cell");
  assert.ok(host.innerHTML.includes("User manual text with semicolon。；"), "preserves user-edited cell text verbatim");
  assert.ok(host.innerHTML.includes("rw-matrix-summary"), "renders status summary strip");
  assert.ok(host.innerHTML.includes("rw-m-export-menu"), "consolidates export options into dropdown menu");
  assert.ok(host.innerHTML.includes("生成綜述報告") && !host.innerHTML.includes("一鍵生成綜述報告"), "report button uses the short label");
  assert.ok(!host.innerHTML.includes('data-format="latex"'), "no LaTeX export");
  assert.ok(!host.innerHTML.includes("傳統報告精靈"), "no legacy report wizard");

  // When 0 empty cells exist, no disabled 已全數填妥 button is rendered
  const savedPids = sampleMatrix.paper_ids;
  sampleMatrix.paper_ids = ["p1"];
  ctx.window.PRMatrix.render(host, "", "");
  assert.ok(!host.innerHTML.includes("已全數填妥") && !host.innerHTML.includes('data-action="matrix-fill-missing"'), "hides fill button when 0 empty cells");
  sampleMatrix.paper_ids = savedPids;

  // Switching to report view makes top-right menu contextual
  await ctx.window.PRMatrix.handleAction({ dataset: { action: "cmp-view-mode", mode: "report" } });
  assert.ok(host.innerHTML.includes("報告管理選項"), "report view uses report contextual header menu");
  assert.ok(!host.innerHTML.includes('data-action="matrix-delete"'), "report view does not show matrix-delete in top menu");
  await ctx.window.PRMatrix.handleAction({ dataset: { action: "cmp-view-mode", mode: "matrix" } });

  // Backward compatible evidence modal helper
  await ctx.window.PRMatrix.handleAction({ dataset: { action: "matrix-view-evidence", paperId: "p1", colId: "c1", evIndex: "1" } });
  assert.equal(modalTitle, "原文證據來源預覽");
  assert.ok(modalHtml.includes('/read/p1#b-b19'));

  // Reorder column action
  await ctx.window.PRMatrix.handleAction({ dataset: { action: "matrix-move-col", colId: "c1", dir: "1" } });
  assert.ok(apiCalls.some((c) => c.url.endsWith("/columns/reorder")));

  // Inline edit opens editor -> hasActiveEditor() becomes true (sleep guard) -> save locks cell
  await ctx.window.PRMatrix.handleAction({ dataset: { action: "matrix-edit-cell", paperId: "p1", colId: "c1" } });
  assert.equal(ctx.window.PRMatrix.hasActiveEditor(), true);
  await ctx.window.PRMatrix.handleAction({ dataset: { action: "matrix-cell-save", paperId: "p1", colId: "c1" } });
  assert.equal(ctx.window.PRMatrix.hasActiveEditor(), false);
  assert.ok(host.innerHTML.includes("Edited method"));
  assert.ok(host.innerHTML.includes("手動編修 · 已鎖定"));
});

test("PRRadar renders ranked gaps, lazy preview, ignore, and imports through the citing paper's reference", async () => {
  const host = makeNode("section");
  const calls = [];
  const hub = {
    id: "hub:abc", title: "Attention Is All You Need", year: "2017", year_num: 2017, authors: "Vaswani, A.", venue: "NeurIPS",
    doi: "10.5555/attn", arxiv: "", aliases: ["doi:10.5555/attn"], co_citation_count: 2, citation_text: "Vaswani 2017 Attention Is All You Need",
    cited_by: [
      { id: "p1", title: "Paper One", ref_id: "1", ref_label: "1", fingerprint: "fp1", passages: [{ block: "b5", page: 3, section: "2 Related Work", excerpt: "Transformers [1] replaced recurrence." }] },
      { id: "p2", title: "Paper Two", ref_id: "r2", ref_label: "r2", fingerprint: "fp2", passages: [] },
    ],
  };
  let listing = { hubs: [hub], total: 1, ignored_count: 0, scope_count: 2, incomplete: false };
  const PR = {
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    esc: (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m])),
    icon: (name) => "<svg data-icon=\"" + name + "\"></svg>",
    ls: { get: (k, d) => d, set() {} },
    toast: () => {},
    api: async (url, opts) => {
      calls.push({ url, opts });
      if (url.startsWith("/api/research/v2/radar?")) return listing;
      if (url.endsWith("/radar/preview")) return { preview: { id: hub.id, found: true, title: hub.title, abstract: "We propose the Transformer.", pdf_kind: "none", scholar_url: "https://scholar.google.com/scholar?q=x" } };
      if (url.endsWith("/radar/ignore")) { listing = { ...listing, hubs: [], total: 0, ignored_count: 1 }; return { ignored: true }; }
      if (url.includes("/citation-import")) return { id: "new1", new: true, queued: true };
      return {};
    },
  };
  const doc = {
    querySelector: (sel) => (sel === "[data-view='radar']" ? host : null),
    addEventListener() {},
    activeElement: null,
  };
  const ctx = { window: { PR }, PR, document: doc, location: { search: "" }, URLSearchParams, setTimeout, clearTimeout, CSS: { escape: (v) => v } };
  vm.runInNewContext(readWeb("js/research/radar.js"), ctx);
  const added = [];
  ctx.window.PRRadar.init({ apiBase: "/api/research/v2", getItems: () => [], getCategories: () => ["NLP"], isCandidate: () => false, addCandidate: async (w) => { added.push(w); return w; }, refreshLibrary: async () => {} });

  await ctx.window.PRRadar.load();
  assert.match(calls[0].url, /scope=all&min=2&sort=count/);
  assert.ok(host.innerHTML.includes("Attention Is All You Need"));
  assert.ok(host.innerHTML.includes("篇引用"), "weight badge");
  assert.ok(host.innerHTML.includes("引用自 Paper One、Paper Two"), "citing accordion toggle shows citing papers preview");
  assert.ok(!calls.some((c) => c.url.endsWith("/radar/preview")), "no preview fetched while listing");

  await ctx.window.PRRadar.handleAction({ dataset: { action: "radar-context", id: hub.id } });
  assert.ok(host.innerHTML.includes("/read/p1#b-b5"), "jumps to the citing paragraph");
  assert.ok(host.innerHTML.includes("/read/p2#ref-r2"), "falls back to the reference entry");
  assert.ok(host.innerHTML.includes("2 Related Work"));

  await ctx.window.PRRadar.handleAction({ dataset: { action: "radar-preview", id: hub.id } });
  assert.ok(host.innerHTML.includes("We propose the Transformer."));
  assert.ok(host.innerHTML.includes("在 Google Scholar 搜尋") && host.innerHTML.includes("手動上傳 PDF 綁定此書目"), "OA fallback actions");

  await ctx.window.PRRadar.handleAction({ dataset: { action: "radar-candidate", id: hub.id } });
  assert.equal(added[0].doi, "10.5555/attn");

  await ctx.window.PRRadar.handleAction({ dataset: { action: "radar-import", id: hub.id, translate: "1" } });
  const imp = calls.find((c) => c.url === "/api/p/p1/citation-import");
  assert.ok(imp, "imports through the first citing paper");
  assert.deepEqual({ ref: imp.opts.body.ref_id, fp: imp.opts.body.fingerprint, tr: imp.opts.body.translate }, { ref: "1", fp: "fp1", tr: true });

  await ctx.window.PRRadar.handleAction({ dataset: { action: "radar-ignore", id: hub.id } });
  const ign = calls.find((c) => c.url.endsWith("/radar/ignore"));
  assert.deepEqual(ign.opts.body.hub.aliases, ["doi:10.5555/attn"]);
  assert.ok(host.innerHTML.includes("沒有符合條件的共引缺口"), "empty state after ignoring");
});

test("research-task-monitor handles matrix-fill tasks, cancelled tasks, and poll ack races cleanly", async () => {
  const capsule = makeNode("div", "pr-research-task-entry");
  capsule.hidden = true;
  const dialog = makeNode("div", "pr-research-task-modal");
  dialog.hidden = true;
  const body = makeNode("body");
  let monitorTasks = [];
  const ls = new Map();

  const PR = {
    lang: "zh-TW",
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    esc: (s) => String(s || ""),
    toast: () => {},
    icon: () => "",
    on() {},
    emit() {},
    api: async (url) => {
      if (url === "/api/library") return { token: "tok" };
      if (url === "/api/research/v1/monitor") return { scope_id: "scope-abc", tasks: monitorTasks };
      if (url.endsWith("/current")) return { task: null };
      if (url.includes("/ack")) return { ok: true };
      return {};
    },
  };
  const doc = {
    body,
    head: makeNode("head"),
    hidden: false,
    getElementById: (id) => (id === "pr-research-task-entry" ? capsule : id === "pr-research-task-modal" ? dialog : null),
    querySelector: (sel) => (sel === "#pr-research-task-entry" ? capsule : sel === "#pr-research-task-modal" ? dialog : null),
    createElement: (t) => makeNode(t),
    addEventListener() {},
  };
  PR.$ = (sel) => doc.querySelector(sel);
  PR.el = (tag, attrs = {}, html = "") => {
    const el = makeNode(tag, attrs?.id || "");
    if (html) el.innerHTML = html;
    return el;
  };
  const ctx = {
    window: { PR, addEventListener() {}, location: { pathname: "/research", protocol: "http:" } },
    document: doc,
    location: { pathname: "/research", protocol: "http:" },
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v)),
    },
  };
  vm.runInNewContext(readWeb("js/common/research-task-monitor.js"), ctx);
  await new Promise((r) => setTimeout(r, 20));

  // Track running matrix-fill task with dialog open
  PR.researchTaskMonitor.track({ id: "mf1", kind: "matrix-fill", state: "running", message: "正在抽取" }, true);
  assert.equal(dialog.hidden, false);
  assert.ok(dialog.innerHTML.includes("正在補齊文獻矩陣"), "renders matrix-fill running title");
  assert.equal(capsule.hidden, false);

  // Cancel via track -> capsule must NOT stay stuck as unread "研究分析已完成"
  PR.researchTaskMonitor.track({ id: "mf1", kind: "matrix-fill", state: "cancelled", message: "已取消" }, false);
  assert.equal(capsule.hidden, true, "cancelled task must hide capsule");

  // Even if server poll returns same cancelled task without acknowledged flag, capsule stays hidden
  monitorTasks = [{ id: "mf1", kind: "matrix-fill", state: "cancelled", message: "已取消" }];
  await PR.researchTaskMonitor.poll();
  assert.equal(capsule.hidden, true, "poll of cancelled task keeps capsule hidden");

  // Completed task tracked & acked before poll returns under new scope stays hidden
  PR.researchTaskMonitor.track({ id: "sa1", kind: "smart-annotate", paper_id: "p1", state: "completed", message: "完成" }, false);
  monitorTasks = [{ id: "sa1", kind: "smart-annotate", paper_id: "p1", state: "completed", message: "完成" }];
  await PR.researchTaskMonitor.poll();
  assert.equal(capsule.hidden, true, "acked task stays hidden across poll overwrites");
});

test("workspace.js wires PRMatrix & PRRadar to /api/research/v2, loads confirm.js, and parses [P1 | 頁 1 | p1-1、p1-3 | ...] citations", () => {
  const workspaceSrc = readWeb("js/research/workspace.js");
  assert.match(workspaceSrc, /window\.PRMatrix\.init\(\{\s*apiBase:\s*API\b/);
  assert.match(workspaceSrc, /window\.PRRadar\.init\(\{\s*apiBase:\s*API\b/);
  assert.match(workspaceSrc, /S\.pathStartPaper/);
  assert.doesNotMatch(workspaceSrc, /window\.PRMatrix\.init\(\{\s*apiBase:\s*RESEARCH_API\b/);
  assert.doesNotMatch(workspaceSrc, /PRCitationGraph|compare-start|renderComparisonPicker/);

  const matrixSrc = readWeb("js/research/matrix.js");
  assert.doesNotMatch(matrixSrc, /window\.prompt\s*\(/);
  assert.doesNotMatch(matrixSrc, /window\.confirm\s*\(/);

  const researchHtml = readWeb("research.html");
  assert.match(researchHtml, /common\/confirm\.js/);
  assert.doesNotMatch(researchHtml, /cytoscape|citation-graph|data-tab="summaries"|data-tab="comparisons"/);
  assert.match(researchHtml, /data-tab="matrix">文獻矩陣</);
  assert.match(researchHtml, /data-tab="radar">必讀雷達</);

  // Verify regex inside formatReportMarkdown matches "[P1 | 頁 1 | p1-1、p1-3 | 資料卡轉述]"
  const citeRegex = /\[P(\d+)\s*(?:\|\s*(?:(?:第\s*)?(\d+)(?:\s*[–\-~、,]\s*\d+)*\s*頁|頁\s*(\d+)(?:\s*[–\-~、,]\s*\d+)*))?\s*\|\s*([a-zA-Z0-9_\-]+(?:\s*[、,]\s*[a-zA-Z0-9_\-]+)*)(?:\s*\|\s*([^\]]+))?\]/g;
  const sample = "[P1 | 頁 1 | p1-1、p1-3 | 資料卡轉述：影像提供可驗證事實]";
  const m = citeRegex.exec(sample);
  assert.ok(m, "citation regex matches '[P1 | 頁 1 | p1-1、p1-3 | ...]'");
  assert.equal(m[1], "1");
  assert.equal(m[2] || m[3], "1");
  assert.equal(m[4], "p1-1、p1-3");
  // Evidence links must survive markdown rendering (which escapes raw HTML).
  assert.match(workspaceSrc, /links\.push\('<a class="rw-evidence-jump"/);
  assert.match(workspaceSrc, /PATH_ROLE_LABELS = \{ start: "起點核心"/);
  assert.doesNotMatch(workspaceSrc, /step\.role \? PR\.t\(step\.role\)/);
  assert.match(workspaceSrc, /html\.replace\(\/RWCITE\(\\d\+\)X\/g/);
});

test("Report View renders search/sort bar, source & stale-matrix badges, preview, and ⋯ menu", async () => {
  const workspaceSrc = readWeb("js/research/workspace.js");
  const nodes = new Map();
  const getNode = (sel) => {
    if (!nodes.has(sel)) nodes.set(sel, makeNode("div"));
    return nodes.get(sel);
  };
  let renderedReportHtml = "";
  const PR = {
    lang: "zh-TW",
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    esc: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m])),
    escAttr: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m])),
    mdBlocks: (s) => "<p>" + String(s || "") + "</p>",
    $: (sel) => getNode(sel),
    $$: () => [],
    on() {},
    toast() {},
    api: async (url) => {
      if (url === "/api/research/v2") return { items: [], saved: [], candidates: [], summaries: [], statuses: [], categories: [] };
      if (url === "/api/research/v1/reports") {
        return {
          reports: [
            {
              id: "rep-1",
              title: "VLM 諂媚現象與 PaliGemma 遷移方法比較",
              matrix_id: "mat-1",
              papers: [{ id: "p1", title: "VLM-3R" }, { id: "p2", title: "VLM-R1" }],
              preview: "比較兩種模型在視覺注意力分配與幻覺抑制上的表現差異。",
              updated: "2026-12-20T10:00:00+00:00",
            },
            {
              id: "rep-2",
              title: "舊版跨論文分析",
              matrix_id: "",
              papers: [{ id: "p1", title: "VLM-3R" }],
              preview: "早期生成的比較報告。",
              updated: "2026-12-18T08:00:00+00:00",
            },
          ],
        };
      }
      if (url === "/api/research/v1/status") return { configured: false, vault: "", tasks: [] };
      return {};
    },
  };
  const doc = {
    body: makeNode("body"),
    querySelector: (sel) => getNode(sel),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const win = {
    PR,
    PRMatrix: {
      state: { matrices: [{ id: "mat-1", title: "M1", updated: "2026-12-21T12:00:00+00:00" }], viewMode: "report" },
      init() {},
      loadList: async () => {},
      handleAction: async () => false,
      render(_host, reportHtml) { renderedReportHtml = reportHtml; },
    },
    PRRadar: { init() {}, handleAction: async () => false },
    matchMedia: () => ({ matches: false }),
    location: { search: "?mode=matrix", pathname: "/research" },
    history: { replaceState() {} },
  };
  const vmTimers = new Set();
  const trackTimeout = (fn, ms) => {
    const id = setTimeout(() => { vmTimers.delete(id); fn(); }, ms);
    vmTimers.add(id);
    return id;
  };
  const trackClear = (id) => { vmTimers.delete(id); clearTimeout(id); };
  const ctx = { window: win, document: doc, location: win.location, history: win.history, URLSearchParams, setTimeout: trackTimeout, clearTimeout: trackClear, localStorage: { getItem: () => null, setItem() {} } };
  try {
    vm.runInNewContext(workspaceSrc, ctx);
    await new Promise((r) => setTimeout(r, 40));

    assert.ok(renderedReportHtml.includes("rw-report-bar"), "renders search and sort toolbar");
    assert.ok(!renderedReportHtml.includes("來自矩陣") && !renderedReportHtml.includes("跨論文比較"), "removes both 來自矩陣 and 跨論文比較 badges from report cards");
    assert.ok(renderedReportHtml.includes("來源矩陣已更新"), "flags stale report when source matrix updated timestamp is newer");
    assert.ok(renderedReportHtml.includes("VLM-3R、VLM-R1"), "renders covered paper short labels");
    assert.ok(renderedReportHtml.includes("rw-report-menu") && renderedReportHtml.includes("跳回來源矩陣"), "moves secondary report actions into ⋯ menu");
    assert.ok(!renderedReportHtml.includes('btn sm line danger" data-action="delete-report"'), "no exposed red outline delete button outside ⋯ menu");
  } finally {
    vmTimers.forEach((id) => clearTimeout(id));
    vmTimers.clear();
  }
});

test("Report modal converts easyread:// links, strips nested-bracket leaks/orphan ], folds dense citations, and prioritizes Markdown export", async () => {
  const workspaceSrc = readWeb("js/research/workspace.js");
  const nodes = new Map();
  const getNode = (sel) => {
    if (!nodes.has(sel)) nodes.set(sel, makeNode("div"));
    return nodes.get(sel);
  };
  let renderedReportHtml = "";
  let savedMd = null;
  const sha1 = "a".repeat(64);
  const sha2 = "b".repeat(64);
  const reportContent = [
    "## 比較範圍",
    "本報告只比較兩篇論文。",
    "## 論文對照表",
    "| 維度 | P1 | P2 | P3 |",
    "| --- | --- | --- | --- |",
    "| 方法 | 3D | RL | Hybrid |",
    "",
    "- P1：[P1 | 頁 3 | p3-1 | we leverage CUT3R [70], a multi-view geometry model from monocular vi]",
    "- P2：[P2 | 頁 2 | p2-4 | supports native GRPO [46] algorithm with fine-grained control over all hyperparameters.]]",
    "- P3：[P1 | 頁 6 | p6-3 | for temporal reasoning, VSTemporalI-Bench [75] measures dynamics]",
    "## 主要異同與評估條件",
    "- 兩者皆強化視覺對齊。[AI 推論] [P1 · 第 5 頁 #p5-2]",
    "## 參考論文",
    `- HAVE THE VISION-LANGUAGE MODELS LOST CONFIDENCE?（2024） — [在 PaperRead 開啟](easyread://open?sha256=${sha1})`,
    `- VLM-R1（2025） — [在 PaperRead 開啟](easyread://open?sha256=${sha2})`,
  ].join("\n");

  const doc = {
    body: makeNode("body"),
    createElement: (t) => makeNode(t),
    querySelector: (sel) => getNode(sel),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const docClicks = [];
  doc.addEventListener = (ev, fn) => { if (ev === "click") docClicks.push(fn); };

  const PR = {
    lang: "zh-TW",
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    esc: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m])),
    escAttr: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m])),
    mdBlocks: (s) => "<p>" + String(s || "") + "</p>",
    $: (sel) => getNode(sel),
    $$: () => [],
    on() {},
    toast() {},
    mdBlocks: (src) => {
      // Minimal block/table/list renderer mirroring markdown-it structure
      const lines = String(src || "").split("\n");
      let out = "";
      let inList = false;
      let inTbl = false;
      for (const line of lines) {
        if (/^##\s+(.+)/.test(line)) {
          if (inList) { out += "</ul>"; inList = false; }
          if (inTbl) { out += "</tbody></table>"; inTbl = false; }
          out += "<h2>" + line.replace(/^##\s+/, "") + "</h2>";
        } else if (line.startsWith("|")) {
          if (inList) { out += "</ul>"; inList = false; }
          if (!inTbl) { out += "<table><tbody>"; inTbl = true; }
          out += "<tr><td>" + line + "</td></tr>";
        } else if (line.startsWith("- ")) {
          if (inTbl) { out += "</tbody></table>"; inTbl = false; }
          if (!inList) { out += "<ul>"; inList = true; }
          out += "<li>" + line.slice(2) + "</li>";
        } else if (line.trim()) {
          if (inList) { out += "</ul>"; inList = false; }
          if (inTbl) { out += "</tbody></table>"; inTbl = false; }
          out += "<p>" + line + "</p>";
        }
      }
      if (inList) out += "</ul>";
      if (inTbl) out += "</tbody></table>";
      return out;
    },
    api: async (url) => {
      if (url === "/api/research/v2") return { items: [], saved: [], candidates: [], summaries: [], statuses: [], categories: [] };
      if (url === "/api/research/v1/reports") {
        return {
          reports: [{
            id: "rep-1",
            title: "VLM諂媚現象與PaliGemma遷移方法比較",
            matrix_id: "mat-1",
            papers: [
              { id: "paper001", title: "HAVE THE VISION-LANGUAGE MODELS LOST CONFIDENCE?", sha256: sha1 },
              { id: "paper002", title: "VLM-R1", sha256: sha2 },
            ],
            preview: "比較研究問題與限制",
            updated: "2026-12-20T10:00:00+00:00",
          }],
        };
      }
      if (url === "/api/research/v1/reports/rep-1") {
        return {
          id: "rep-1",
          title: "VLM諂媚現象與PaliGemma遷移方法比較",
          matrix_id: "mat-1",
          papers: [
            { id: "paper001", title: "HAVE THE VISION-LANGUAGE MODELS LOST CONFIDENCE?", sha256: sha1 },
            { id: "paper002", title: "VLM-R1", sha256: sha2 },
          ],
          content: reportContent,
          updated: "2026-12-20T10:00:00+00:00",
        };
      }
      if (url === "/api/research/v1/status") return { configured: false, vault: "", tasks: [] };
      return {};
    },
  };
  const win = {
    PR,
    PRMatrix: {
      state: { matrices: [{ id: "mat-1", title: "M1", updated: "2026-12-21T12:00:00+00:00" }], viewMode: "report" },
      init() {},
      loadList: async () => {},
      handleAction: async () => false,
      render(_host, reportHtml) { renderedReportHtml = reportHtml; },
    },
    PRRadar: { init() {}, handleAction: async () => false },
    showSaveFilePicker: async (opts) => {
      savedMd = { name: opts.suggestedName, text: "" };
      return { createWritable: async () => ({ write: async (t) => { savedMd.text = t; }, close: async () => {} }) };
    },
    matchMedia: () => ({ matches: false }),
    location: { search: "?mode=matrix", pathname: "/research" },
    history: { replaceState() {} },
  };
  const vmTimers = new Set();
  const trackTimeout = (fn, ms) => { const id = setTimeout(() => { vmTimers.delete(id); fn(); }, ms); vmTimers.add(id); return id; };
  const trackClear = (id) => { vmTimers.delete(id); clearTimeout(id); };
  const ctx = { window: win, document: doc, location: win.location, history: win.history, URLSearchParams, setTimeout: trackTimeout, clearTimeout: trackClear, localStorage: { getItem: () => null, setItem() {} } };
  try {
    vm.runInNewContext(workspaceSrc, ctx);
    await new Promise((r) => setTimeout(r, 40));

    // Report card checks: CJK-Latin spacing + Title Case short labels
    assert.ok(renderedReportHtml.includes("VLM 諂媚現象與 PaliGemma 遷移方法比較"), "adds spaces at CJK/Latin boundaries in report card title");
    assert.ok(renderedReportHtml.includes("Have the Vision-Language M"), "converts ALL-CAPS paper short label to Title Case");

    // Open modal via click handler
    const btnNode = makeNode("button");
    btnNode.dataset = { action: "view-report", id: "rep-1" };
    btnNode.closest = (sel) => (sel === "[data-action]" ? btnNode : null);
    for (const fn of docClicks) await fn({ target: btnNode });

    const modalHtml = getNode("#rw-modal").innerHTML;
    assert.ok(!modalHtml.includes("easyread://"), "modal converts easyread:// links cleanly");
    assert.ok(!modalHtml.includes(sha1) && !modalHtml.includes(sha2), "modal hides raw 64-char sha256 strings");
    assert.ok(modalHtml.includes('href="/read/paper001"') && modalHtml.includes("在 PaperRead 開啟 ↗"), "modal links open in-app reader routes");
    const textWithoutAttrs = modalHtml.replace(/\s+title="[^"]*"/g, "");
    assert.ok(!textWithoutAttrs.includes("]]") && !/↗\]\s*\]/.test(textWithoutAttrs) && !textWithoutAttrs.includes("a multi-view geometry model"), "no orphan ] or leaked quote fragment outside anchor");
    assert.ok(modalHtml.includes('class="rw-cite-fold"') && modalHtml.includes("展開 3 處原文出處索引"), "folds dense 3+ item citation list by default");
    assert.ok(modalHtml.includes('class="rw-table-wrap"'), "wraps comparison table in horizontal scroll wrapper");
    assert.ok(modalHtml.includes('class="rw-report-toc"'), "renders lightweight Mini TOC");
    assert.ok(!modalHtml.includes('class="rw-evidence"'), "removes fixed bottom 證據來源 block");
    assert.ok(modalHtml.includes('class="rw-inline-tag">AI 推論<'), "renders AI inference inline pill");
    assert.ok(modalHtml.includes('btn sm accent" data-action="download-report"'), "promotes 匯出 Markdown to primary accent button");
    assert.ok(modalHtml.includes('class="rw-m-menu rw-report-modal-menu"') && modalHtml.includes("刪除報告"), "moves Edit Name and Delete into header ⋯ menu");

    // Verify Markdown export keeps single-line easyread:// links
    const dlNode = makeNode("button");
    dlNode.dataset = { action: "download-report", id: "rep-1" };
    dlNode.closest = (sel) => (sel === "[data-action]" ? dlNode : null);
    for (const fn of docClicks) await fn({ target: dlNode });
    assert.ok(savedMd && savedMd.text.includes(`[在 PaperRead 開啟](easyread://open?sha256=${sha1})`), "exported Markdown keeps single-line easyread:// link");
  } finally {
    vmTimers.forEach((id) => clearTimeout(id));
    vmTimers.clear();
  }
});

test("Candidate Papers overhaul: status pills, simplified venues, formatted authors, summary preview, filter/sort, and batch path scope", async () => {
  const workspaceSrc = readWeb("js/research/workspace.js");
  const nodes = new Map();
  const getNode = (sel) => {
    if (!nodes.has(sel)) nodes.set(sel, makeNode("div"));
    return nodes.get(sel);
  };
  const docClicks = [];
  const docChanges = [];
  const docInputs = [];
  const posted = [];
  const doc = {
    body: makeNode("body"),
    activeElement: null,
    createElement: (t) => makeNode(t),
    querySelector: (sel) => getNode(sel),
    querySelectorAll: () => [],
    addEventListener(ev, fn) {
      if (ev === "click") docClicks.push(fn);
      if (ev === "change") docChanges.push(fn);
      if (ev === "input") docInputs.push(fn);
    },
  };
  const PR = {
    lang: "zh-TW",
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    esc: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m])),
    escAttr: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m])),
    mdBlocks: (s) => "<p>" + String(s || "") + "</p>",
    $: (sel) => getNode(sel),
    $$: () => [],
    on() {},
    toast() {},
    confirm: async () => true,
    api: async (url, opts) => {
      if (opts?.method === "POST") posted.push({ url, body: opts.body });
      if (url === "/api/library") return { token: "tok", items: [{ id: "lib-vlm", title_en: "ME-VLM", arxiv: "2609.24526", year: 2026 }] };
      if (url === "/api/research/v2") {
        return {
          items: [{ id: "lib-vlm", title_en: "ME-VLM", arxiv: "2609.24526", year: 2026 }],
          saved: [
            { paper_key: "doi:10.1609/aaai.fail", metadata: { doi: "10.1609/aaai.fail", title: "No PDF Paper", year: 2020 }, pdf_state: "failed", pdf_error: "沒有可公開下載的 PDF，請手動上傳。；這個網頁裡沒找到能下載的 PDF。" },
          ],
          candidates: [
            {
              paper_key: "doi:10.48550/arxiv.2609.24526",
              summary_status: "ready",
              summary_markdown: "## 研究問題\n探討具身認知與代理協調問題。\n\n## 方法\n- 提出 **ME-VLM** 統一模型。",
              paper: {
                arxiv: "2609.24526",
                title: "ME-VLM: A Unified VLM for Embodied Cognition",
                authors: "Li, Shuo, Ji, Tao, Xiaoran Fan, Xuanjing Huang",
                year: 2026,
                venue: "arXiv (Cornell University)",
                url: "https://arxiv.org/abs/2609.24526",
                abstract: "Raw English abstract fallback",
              },
            },
            {
              paper_key: "doi:10.1609/aaai.fail",
              summary_status: "ready",
              summary_markdown: "",
              paper: {
                doi: "10.1609/aaai.fail",
                title: "No PDF Paper",
                authors: "Foundation Model, Li Auto Inc",
                year: 2020,
                venue: "Proceedings of the AAAI Conference on Artificial Intelligence",
                abstract: "Raw abstract for failed PDF paper.",
              },
            },
            {
              paper_key: "doi:10.1109/cvpr.unqueued",
              summary_status: "ready",
              summary_markdown: "## 研究問題\n3D 點雲邊界分割分析。",
              paper: {
                doi: "10.1109/cvpr.unqueued",
                title: "Contrastive Boundary Learning",
                authors: "Liyao Tang, Yibing Zhan",
                year: 2022,
                venue: "IEEE Computer Society Conference on Computer Vision and Pattern Recognition/Proceedings - IEEE Computer Society Conference on Computer Vision and Pattern Recognition/Proceedings",
                abstract: "Raw CVPR abstract.",
              },
            },
          ],
          summaries: [],
          statuses: [],
          categories: [],
        };
      }
      if (url === "/api/research/v2/reading-path/tasks") return { task: { id: "rp-1", kind: "reading-path", state: "queued" } };
      return {};
    },
  };
  const win = {
    PR,
    PRMatrix: { state: { matrices: [], viewMode: "matrix" }, init() {}, loadList: async () => {}, handleAction: async () => false, handleInput: () => false, handleChange: () => false, render() {} },
    PRRadar: { init() {}, handleAction: async () => false, handleInput: () => false, handleChange: () => false },
    matchMedia: () => ({ matches: false }),
    location: { search: "?mode=candidates", pathname: "/research" },
    history: { replaceState() {} },
  };
  const vmTimers = new Set();
  const trackTimeout = (fn, ms) => { const id = setTimeout(() => { vmTimers.delete(id); fn(); }, ms); vmTimers.add(id); return id; };
  const trackClear = (id) => { vmTimers.delete(id); clearTimeout(id); };
  const ctx = { window: win, document: doc, location: win.location, history: win.history, URLSearchParams, setTimeout: trackTimeout, clearTimeout: trackClear, localStorage: { getItem: () => null, setItem() {} } };
  try {
    vm.runInNewContext(workspaceSrc, ctx);
    await new Promise((r) => setTimeout(r, 40));

    const hostHtml = getNode("[data-view='candidates']").innerHTML;
    assert.ok(!hostHtml.includes("已整理來源摘要"), "deduplicates redundant 已整理來源摘要 chip on cards");
    assert.ok(!hostHtml.includes('data-tab="summaries"'), "removes redundant 已整理摘要 top-right button");
    assert.ok(!hostHtml.includes("共 3 篇候選"), "removes static redundant stats line");
    assert.ok(hostHtml.includes("rw-state-icon is-ok") && !hostHtml.includes("rw-state-pill"), "renders pure icon status instead of text pill on cards");
    assert.ok(hostHtml.includes("rw-state-icon is-danger") && hostHtml.includes("未找到公開 PDF · 點此上傳") && hostHtml.includes('data-action="attach-pdf"'), "replaces tall alert box with compact single-line PDF upload prompt");
    assert.ok(!hostHtml.includes("。；"), "cleans 。； punctuation artifact and deduplicates repeated no-PDF errors");
    assert.ok(hostHtml.includes("rw-cand-legend is-ok") && hostHtml.includes("rw-cand-legend is-danger"), "includes matching mini status legend icons in filter pills");
    assert.ok(hostHtml.includes("rw-state-icon is-muted") && hostHtml.includes("待篩選"), "renders explicit 待篩選 state");
    assert.ok(hostHtml.includes("2026 · arXiv") && !hostHtml.includes(">2026 · arXiv (Cornell University)<"), "simplifies arXiv (Cornell University) to arXiv on venue line");
    assert.ok(hostHtml.includes("2020 · AAAI") && hostHtml.includes("2022 · CVPR"), "simplifies AAAI and CVPR venue names");
    assert.ok(hostHtml.includes("Shuo Li, Tao Ji, Xiaoran Fan et al."), "normalizes mixed Last, First authors and appends et al.");
    assert.ok(hostHtml.includes("Foundation Model, Li Auto Inc"), "preserves organization names without flipping words");
    assert.ok(hostHtml.includes("探討具身認知與代理協調問題。"), "renders concise Chinese summary preview instead of repeating raw English abstract");
    assert.ok(hostHtml.includes("rw-cand-menu") && !hostHtml.includes(">更多</summary>"), "uses unified ⋯ menu instead of bordered 更多 button");
    assert.ok(hostHtml.includes('class="btn sm accent" href="/read/lib-vlm"'), "elevates 開啟閱讀 to primary accent button for in-library papers");

    // Clicking candidate card opens summary modal cleanly
    const candCardNode = makeNode("article");
    candCardNode.dataset = { summaryCard: "doi:10.48550/arxiv.2609.24526" };
    const cardTarget = makeNode("p");
    cardTarget.closest = (sel) => (sel === ".rw-candidate-card[data-summary-card]" ? candCardNode : null);
    for (const fn of docClicks) await fn({ target: cardTarget });
    assert.ok(getNode("#rw-modal").innerHTML.includes("論文摘要整理") && getNode("#rw-modal").innerHTML.includes("ME-VLM"), "clicking card body opens summary modal");

    // Status filter: 需留意 (attention) -> only "No PDF Paper"
    const filterBtn = makeNode("button");
    filterBtn.dataset = { action: "cand-filter", filter: "attention" };
    filterBtn.closest = (sel) => (sel === "[data-action]" ? filterBtn : null);
    for (const fn of docClicks) await fn({ target: filterBtn });
    const filteredHtml = getNode("[data-view='candidates']").innerHTML;
    assert.ok(filteredHtml.includes("No PDF Paper") && !filteredHtml.includes("Contrastive Boundary Learning"), "attention filter isolates failed/unlinked papers");

    // Reset filter to all & test batch selection -> Reading Path scope
    const allBtn = makeNode("button");
    allBtn.dataset = { action: "cand-filter", filter: "all" };
    allBtn.closest = (sel) => (sel === "[data-action]" ? allBtn : null);
    for (const fn of docClicks) await fn({ target: allBtn });

    const cb = makeNode("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.value = "doi:10.1109/cvpr.unqueued";
    cb.matches = (sel) => sel === "[data-cand-select]";
    for (const fn of docChanges) await fn({ target: cb });
    assert.ok(getNode("[data-view='candidates']").innerHTML.includes("已選取 1 篇"), "checkbox shows batch bar");

    const pathBtn = makeNode("button");
    pathBtn.dataset = { action: "cand-batch-path" };
    pathBtn.closest = (sel) => (sel === "[data-action]" ? pathBtn : null);
    for (const fn of docClicks) await fn({ target: pathBtn });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(getNode("[data-view='path']").innerHTML.includes("已選定候選清單中的 1 篇論文作為規劃範圍"), "reading path displays selected candidate subset notice");

    const genBtn = makeNode("button");
    genBtn.dataset = { action: "generate-path" };
    genBtn.closest = (sel) => (sel === "[data-action]" ? genBtn : null);
    // set topic so generatePath submits
    getNode("#rw-path-topic").value = "Point Cloud Boundaries";
    for (const fn of docClicks) await fn({ target: genBtn });

    const rpPost = posted.find((p) => p.url === "/api/research/v2/reading-path/tasks");
    assert.ok(rpPost, "submits reading path task");
    assert.equal(rpPost.body.candidate_papers.length, 1, "passes only the batch-selected candidate subset to reading path");
    assert.equal(rpPost.body.candidate_papers[0].doi, "10.1109/cvpr.unqueued");
  } finally {
    vmTimers.forEach((id) => clearTimeout(id));
    vmTimers.clear();
  }
});

test("Report modal unifies 2+ citation folding with 2-column layout and binds Scroll-spy", async () => {
  const workspaceSrc = readWeb("js/research/workspace.js");
  const scrollBox = makeNode("div");
  scrollBox.scrollTop = 0;
  scrollBox.scrollHeight = 1000;
  scrollBox.clientHeight = 400;
  scrollBox.getBoundingClientRect = () => ({ top: 100 });
  const h0 = makeNode("h2", "rw-sec-0");
  const h1 = makeNode("h2", "rw-sec-1");
  let h1Top = 320;
  h0.getBoundingClientRect = () => ({ top: 90 });
  h1.getBoundingClientRect = () => ({ top: h1Top });
  const pill0 = makeNode("button"); pill0.dataset = { reportSec: "rw-sec-0" };
  const pill1 = makeNode("button"); pill1.dataset = { reportSec: "rw-sec-1" };
  scrollBox.querySelectorAll = (sel) => (sel === "h2[id^='rw-sec-']" ? [h0, h1] : []);

  const modalNode = makeNode("div", "rw-modal");
  modalNode.querySelector = (sel) => (sel === ".rw-report-scroll" ? scrollBox : makeNode("div"));
  modalNode.querySelectorAll = (sel) => {
    if (sel === ".rw-toc-pill[data-report-sec]") return [pill0, pill1];
    if (sel === "h2[id^='rw-sec-']") return [h0, h1];
    return [];
  };
  const extraNodes = new Map([["#rw-modal", modalNode]]);
  const getNode = (sel) => {
    if (!extraNodes.has(sel)) extraNodes.set(sel, makeNode("div"));
    return extraNodes.get(sel);
  };
  const docClicks = [];
  const doc = {
    body: makeNode("body"),
    createElement: (t) => makeNode(t),
    querySelector: (sel) => getNode(sel),
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => { if (ev === "click") docClicks.push(fn); },
  };
  const richContent = [
    "## 比較範圍",
    "比較範圍描述。",
    "- 條目一：[P1 · 第 1 頁 #b1]",
    "- 條目二：[P2 · 第 2 頁 #b2]",
    "## 主要異同與評估條件",
    "- 核心差異摘要：兩者各有側重。",
    "  - [P1 · 第 1 頁 #b1]",
    "  - [P2 · 第 2 頁 #b2]",
    "來源列表：",
    "- 依據 1：[P1 · 第 1 頁 #b1]",
    "- 依據 2：[P1 · 第 2 頁 #b2]",
    "- 依據 3：[P1 · 第 3 頁 #b3]",
    "- 依據 4：[P2 · 第 1 頁 #b4]",
    "- 依據 5：[P2 · 第 2 頁 #b5]",
    "- 依據 6：[P2 · 第 3 頁 #b6]",
  ].join("\n");
  const PR = {
    lang: "zh-TW",
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    esc: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m])),
    escAttr: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m])),
    $: (sel, root) => (root && root.querySelector ? root.querySelector(sel) : getNode(sel)),
    $$: (sel, root) => (root && root.querySelectorAll ? root.querySelectorAll(sel) : []),
    on() {},
    toast() {},
    mdBlocks: (src) => {
      const lines = String(src || "").split("\n");
      let out = "", inList = false, inSub = false;
      for (const l of lines) {
        if (/^##\s+(.+)/.test(l)) { if (inSub) { out += "</ul></li>"; inSub = false; } if (inList) { out += "</ul>"; inList = false; } out += "<h2>" + l.slice(3) + "</h2>"; }
        else if (l.startsWith("  - ")) { if (!inSub) { out = out.replace(/<\/li>$/, ""); out += "<ul>"; inSub = true; } out += "<li>" + l.slice(4) + "</li>"; }
        else if (l.startsWith("- ")) { if (inSub) { out += "</ul></li>"; inSub = false; } if (!inList) { out += "<ul>"; inList = true; } out += "<li>" + l.slice(2) + "</li>"; }
        else if (l.trim()) { if (inSub) { out += "</ul></li>"; inSub = false; } if (inList) { out += "</ul>"; inList = false; } out += "<p>" + l + "</p>"; }
      }
      if (inSub) out += "</ul></li>";
      if (inList) out += "</ul>";
      return out;
    },
    api: async (url) => {
      if (url === "/api/library") return { token: "t", items: [] };
      if (url === "/api/research/v2") return { items: [], saved: [], candidates: [], summaries: [], statuses: [], categories: [] };
      if (url === "/api/research/v1/reports") return { reports: [{ id: "r99", title: "Test Report", papers: [{ id: "p1", title: "Paper One" }, { id: "p2", title: "Paper Two" }], updated: "2026-12-20T10:00:00Z" }] };
      if (url === "/api/research/v1/reports/r99") return { id: "r99", title: "Test Report", papers: [{ id: "p1", title: "Paper One" }, { id: "p2", title: "Paper Two" }], content: richContent, updated: "2026-12-20T10:00:00Z" };
      if (url === "/api/research/v1/status") return { configured: false, vault: "", tasks: [] };
      return {};
    },
  };
  const win = {
    PR,
    PRMatrix: { state: { matrices: [], viewMode: "report" }, init() {}, loadList: async () => {}, handleAction: async () => false, render() {} },
    PRRadar: { init() {}, handleAction: async () => false },
    matchMedia: () => ({ matches: false }),
    location: { search: "?mode=matrix", pathname: "/research" },
    history: { replaceState() {} },
  };
  const vmTimers = new Set();
  const trackTimeout = (fn, ms) => { const id = setTimeout(() => { vmTimers.delete(id); fn(); }, ms); vmTimers.add(id); return id; };
  const trackClear = (id) => { vmTimers.delete(id); clearTimeout(id); };
  const ctx = { window: win, document: doc, location: win.location, history: win.history, URLSearchParams, setTimeout: trackTimeout, clearTimeout: trackClear, localStorage: { getItem: () => null, setItem() {} } };
  try {
    vm.runInNewContext(workspaceSrc, ctx);
    await new Promise((r) => setTimeout(r, 40));

    const btnNode = makeNode("button");
    btnNode.dataset = { action: "view-report", id: "r99" };
    btnNode.closest = (sel) => (sel === "[data-action]" ? btnNode : null);
    for (const fn of docClicks) await fn({ target: btnNode });

    const modalHtml = modalNode.innerHTML;
    assert.equal((modalHtml.match(/展開 2 處原文出處索引/g) || []).length, 2, "unifies folding rule to also collapse both top-level and nested 2-item citation blocks");
    assert.ok(modalHtml.includes("展開 6 處原文出處索引") && modalHtml.includes('class="rw-cite-cols"'), "groups 6+ multi-paper citation block into 2-column rw-cite-cols");
    assert.ok(modalHtml.includes("[P1] Paper One ↗") && modalHtml.includes('href="/read/p1"'), "renders explicit clickable arrow indicator on report header paper pills");

    // Scroll-spy checks: initially pill0 active, after scrolling to h1 pill1 becomes active
    assert.equal(pill0.classList.contains("is-active"), true, "initial Scroll-spy activates first section pill");
    h1Top = 110;
    scrollBox.dispatchEvent("scroll");
    assert.equal(pill0.classList.contains("is-active"), false, "scroll-spy deactivates passed section pill");
    assert.equal(pill1.classList.contains("is-active"), true, "scroll-spy activates current scrolled section pill");
  } finally {
    vmTimers.forEach((id) => clearTimeout(id));
    vmTimers.clear();
  }
});

test("PRRadar truncates authors, renders arXiv link, clickable title, context preview, split import menu, custom tooltips, and scope persistence", async () => {
  const radarSrc = readWeb("js/research/radar.js");
  const radarHost = makeNode("div");
  const storage = new Map([
    ["easyread-radar-filters", JSON.stringify({ scope: "category", category: "DeletedCat", min: 2 })],
  ]);
  const apiUrls = [];
  let importPosts = [];
  let currentCategories = ["CV", "NLP"];
  const doc = {
    body: makeNode("body"),
    activeElement: null,
    querySelector: (sel) => (sel === "[data-view='radar']" ? radarHost : null),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const PR = {
    lang: "zh-TW",
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    esc: (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m])),
    icon: (name) => `<svg data-icon="${name}"></svg>`,
    toast() {},
    ls: {
      get: (k, d) => (storage.has(k) ? JSON.parse(storage.get(k)) : d),
      set: (k, v) => storage.set(k, JSON.stringify(v)),
    },
    api: async (url, opts) => {
      apiUrls.push(url);
      if (url.includes("/citation-import")) {
        importPosts.push({ url, body: opts.body });
        return { id: "imp-1", new: true };
      }
      if (url.startsWith("/api/research/v2/radar")) {
        return {
          total: 1,
          scope_count: 4,
          ignored_count: 0,
          hubs: [{
            id: "hub:1",
            title: "Qwen2.5-VL technical report",
            year: "2025",
            authors: "Shuai Bai, Keqin Chen, Xuejing Liu, Jialin Wang, Wenbin Ge, Sibo Song, et al",
            venue: "",
            arxiv: "2502.13923",
            co_citation_count: 2,
            cited_by: [
              { id: "p1", title: "VLM-3R：三維重建", ref_id: "r1", fingerprint: "f1", passages: [] },
              { id: "p2", title: "VLM-R1：泛化推理", ref_id: "r2", fingerprint: "f2", passages: [] },
            ],
          }],
        };
      }
      return {};
    },
  };
  const win = {
    PR,
    location: { search: "" },
    open() {},
  };
  const ctx = { window: win, document: doc, location: win.location, URLSearchParams, setTimeout, clearTimeout };
  vm.runInNewContext(radarSrc, ctx);
  const Radar = win.PRRadar;
  let candAdded = false;
  Radar.init({
    apiBase: "/api/research/v2",
    esc: PR.esc,
    escAttr: PR.esc,
    titleHtml: (v) => PR.esc(v),
    getItems: () => [{ id: "p1" }],
    getCategories: () => currentCategories,
    isCandidate: () => candAdded,
    addCandidate: async () => { candAdded = true; },
  });

  await Radar.load();
  // Saved category "DeletedCat" does not exist in ["CV", "NLP"], so scope must safely fall back to "all"
  assert.equal(Radar.state.scope, "all", "falls back to all when persisted category no longer exists");
  assert.equal(Radar.state.category, "");
  assert.ok(apiUrls.some((u) => u.includes("scope=all")), "requests all scope after deleted category fallback");

  const html = radarHost.innerHTML;
  assert.ok(html.includes("Shuai Bai, Keqin Chen, Xuejing Liu et al."), "truncates authors to 3 + et al.");
  assert.ok(!html.replace(/\stitle="[^"]*"/g, "").includes("Wenbin Ge"), "does not show 5th author outside hover title attribute");
  assert.ok(html.includes('href="https://arxiv.org/abs/2502.13923"') && html.includes("arXiv:2502.13923 ↗"), "renders clickable arXiv link");
  assert.ok(html.includes('class="rw-radar-titlebtn" data-action="radar-preview"'), "makes card title clickable for preview");
  assert.ok(!html.includes("被庫內 2 篇引用") && html.includes("引用自 VLM-3R、VLM-R1"), "replaces redundant count with citing paper context preview");
  assert.ok(html.includes("預設：僅下載 PDF 入庫（不自動翻譯）"), "renders custom Tooltip describing default import action");
  assert.ok(html.includes("忽略此論文，可於右上角「顯示已忽略項目」還原"), "renders custom ignore Tooltip without native title");
  assert.ok(!html.includes('data-action="radar-ignore" data-id="hub:1" aria-label=') || !html.includes('title="忽略"'), "ignore icon uses custom tooltip instead of native title");

  // Open import split menu -> lists both options; select "入庫並翻譯" -> persists preference & locks button
  await Radar.handleAction({ dataset: { action: "radar-import-menu", id: "hub:1" } });
  const menuHtml = radarHost.innerHTML;
  assert.ok(menuHtml.includes("僅下載 PDF 入庫") && menuHtml.includes("入庫並翻譯"), "dropdown lists both PDF-only and translate import options");

  await Radar.handleAction({ dataset: { action: "radar-import", id: "hub:1", translate: "1" } });
  assert.equal(Radar.state.importMode, "translate", "remembers last chosen import mode");
  assert.equal(importPosts.length, 1);
  assert.equal(importPosts[0].body.translate, true);
  assert.ok(radarHost.innerHTML.includes("已在文獻庫") && radarHost.innerHTML.includes("目前預設：下載 PDF 入庫並自動排入翻譯"), "shows immediate 已在文獻庫 state and updated default tooltip");

  // Click 加入候選 -> immediately transitions to disabled 已在候選
  await Radar.handleAction({ dataset: { action: "radar-candidate", id: "hub:1" } });
  assert.ok(radarHost.innerHTML.includes('data-action="radar-candidate" data-id="hub:1" disabled>已在候選<'), "disables 加入候選 immediately after adding");
});
