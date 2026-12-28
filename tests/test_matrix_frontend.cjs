const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const source = fs.readFileSync(path.join(__dirname, "../easyread/web/js/research/matrix.js"), "utf8");
const settled = () => new Promise((resolve) => setImmediate(resolve));

const cell = (value, extra = {}) => ({ value, status: value ? "filled" : "empty", edited_by_user: false, evidence: [], structured: null, ...extra });

function sampleMatrix() {
  return {
    id: "m1", title: "Matrix", focus: "", updated: 1, paper_ids: ["p1", "p2", "p3"],
    columns: [{ id: "c1", name: "方法", prompt_hint: "" }],
    cells: { p1: { c1: cell("alpha") }, p2: { c1: cell("beta") }, p3: { c1: cell("") } },
  };
}

function setup(options = {}) {
  const matrix = sampleMatrix();
  const calls = [], toasts = [], confirms = [], timers = [];
  const routes = options.routes || {};
  let answer = true, items = options.items || matrix.paper_ids.map((id) => ({ id, title_zh: "Paper " + id, parsed_blocks: 9 }));
  const PR = {
    t: (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : _)) : s),
    esc: (s) => String(s ?? ""),
    $: () => null,
    toast: (html, action) => toasts.push({ html, action }),
    confirm: async (o) => { confirms.push(o); return answer; },
    api: async (url, opts) => {
      calls.push({ url, body: opts?.body });
      const tail = url.replace("/api/research/v2/matrices", "");
      if (routes[tail]) return routes[tail](opts?.body, matrix);
      if (tail === "") return { matrices: [matrix] };
      return { matrix: structuredClone(matrix), fill_task: null };
    },
  };
  const textarea = { value: "", focus() {}, setSelectionRange() {} };
  const context = {
    window: { PR },
    document: { hidden: false, activeElement: null, body: {}, querySelector: (s) => (s === "[data-matrix-cell-input]" ? textarea : null), createElement: () => ({}) },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    URLSearchParams,
  };
  vm.runInNewContext(source, context);
  const M = context.window.PRMatrix;
  const host = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [], contains: () => false };
  M.init({
    apiBase: "/api/research/v2",
    getItems: () => items,
    getCategories: () => [],
    getReports: () => [],
    openModal() {},
    renderMatrixView: () => M.render(host, "", ""),
  });
  return {
    M, PR, host, calls, toasts, confirms, timers, matrix, textarea,
    act: (action, data = {}) => M.handleAction({ dataset: { action, ...data } }),
    answer: (v) => { answer = v; },
    setItems: (v) => { items = v; },
  };
}

const task = (state, result = {}) => ({ id: "t1", kind: "matrix-fill", matrix_id: "m1", state, done: 0, total: 3, result });

test("a polling failure keeps the table, backs off, and recovers", async () => {
  let fail = false;
  const env = setup({ routes: {
    "/m1": (_, matrix) => {
      if (fail) throw new Error("offline");
      return { matrix: structuredClone(matrix), fill_task: task("running") };
    },
  } });
  await env.M.loadList("m1");
  const first = env.timers.at(-1).ms;
  fail = true;
  await env.timers.at(-1).fn();
  const second = env.timers.at(-1).ms;
  await env.timers.at(-1).fn();
  assert.ok(second > first && env.timers.at(-1).ms > second, "waits longer after every failure");
  assert.ok(env.M.state.activeMatrix, "the matrix stays on screen");
  assert.equal(env.M.state.error, "");
  fail = false;
  await env.timers.at(-1).fn();
  assert.equal(env.timers.at(-1).ms, first);
});

test("the end of a fill is reported once, with failures and stops told apart", async () => {
  for (const [state, result, expected] of [
    ["completed", {}, "文獻矩陣補格已完成"],
    ["completed", { papers_failed: 2 }, "有 2 篇論文未能抽取"],
    ["cancelled", {}, "補格已停止"],
  ]) {
    let next = "running";
    const env = setup({ routes: { "/m1": (_, matrix) => ({ matrix: structuredClone(matrix), fill_task: task(next, result) }) } });
    await env.M.loadList("m1");
    next = state;
    await env.timers.at(-1).fn();
    assert.equal(env.toasts.length, 1);
    assert.ok(env.toasts[0].html.includes(expected), env.toasts[0].html);
  }
});

test("clicking fill twice sends one request", async () => {
  let release;
  const env = setup({ routes: { "/m1/fill": () => new Promise((resolve) => { release = () => resolve({ queued_cells: 1, task: task("running") }); }) } });
  await env.M.loadList("m1");
  const one = env.act("matrix-fill-missing"), two = env.act("matrix-fill-missing");
  await settled();
  release();
  await Promise.all([one, two]);
  assert.equal(env.calls.filter((c) => c.url.endsWith("/fill")).length, 1);
});

test("an unsaved cell asks before it is discarded or replaced by another cell", async () => {
  const env = setup();
  await env.M.loadList("m1");
  await env.act("matrix-edit-cell", { paperId: "p1", colId: "c1" });
  await env.act("matrix-cell-cancel");
  assert.equal(env.confirms.length, 0, "nothing was typed, so nothing to ask");

  await env.act("matrix-edit-cell", { paperId: "p1", colId: "c1" });
  env.M.state.editingCell.draft = "alpha, revised";
  env.answer(false);
  await env.act("matrix-edit-cell", { paperId: "p2", colId: "c1" });
  await env.act("matrix-cell-cancel");
  assert.equal(env.confirms.length, 2);
  assert.equal(env.M.state.editingCell.paperId, "p1");
  assert.equal(env.M.state.editingCell.draft, "alpha, revised");
  env.answer(true);
  await env.act("matrix-cell-cancel");
  assert.equal(env.M.state.editingCell, null);
});

test("undo puts a removed paper back in its old position", async () => {
  const env = setup({ routes: {
    "/m1/update": (body, matrix) => { matrix.paper_ids = body.paper_ids; return { matrix: structuredClone(matrix) }; },
  } });
  await env.M.loadList("m1");
  await env.act("matrix-remove-paper", { paperId: "p2" });
  assert.deepEqual([...env.matrix.paper_ids], ["p1", "p3"]);
  const undo = env.toasts.at(-1).action;
  assert.equal(undo.label, "復原");
  await undo.fn();
  assert.deepEqual([...env.matrix.paper_ids], ["p1", "p2", "p3"]);
});

test("papers added while the model is unavailable are kept and the reason is shown", async () => {
  const env = setup({ routes: {
    "/m1/update": (_, matrix) => ({ matrix: structuredClone(matrix), fill_task: null, fill_error: "尚未設定模型" }),
  } });
  await env.M.loadList("m1");
  env.M.state.pickerAddingToId = "m1";
  env.setItems([{ id: "p4", title_zh: "Paper p4", parsed_blocks: 9 }]);
  env.M.state.pickerSelected = new Set(["p4"]);
  await env.act("matrix-confirm-add-papers");
  assert.equal(env.M.state.pickerOpen, false);
  assert.ok(env.toasts.at(-1).html.includes("變更已儲存") && env.toasts.at(-1).html.includes("尚未設定模型"));
});

test("a link that opens the matrix before the library has loaded keeps its papers", () => {
  const env = setup({ items: [] });
  env.M.openCreateFromPapers(["p1", "p2"], "Linked");
  assert.equal(env.M.state.setupOpen, true);
  assert.deepEqual([...env.M.state.pickerSelected], ["p1", "p2"]);
  env.setItems([{ id: "p1", title_zh: "Paper p1", parsed_blocks: 9 }]);
  env.M.render(env.host, "", "");
  assert.ok(env.host.innerHTML.includes("已選 1 篇論文"), "ids that are not in the library are dropped once it is known");
});

test("a failed re-extraction keeps the previous content and says so", async () => {
  const env = setup();
  env.matrix.cells.p1.c1.error = "timeout";
  await env.M.loadList("m1");
  env.M.render(env.host, "", "");
  assert.ok(env.host.innerHTML.includes("alpha"));
  assert.ok(env.host.innerHTML.includes("重新抽取失敗，保留原內容"));
});

test("papers no longer in the library are labelled instead of showing a bare id", async () => {
  const env = setup();
  env.setItems([{ id: "p1", title_zh: "Paper p1", parsed_blocks: 9 }]);
  await env.M.loadList("m1");
  env.M.render(env.host, "", "");
  assert.ok(env.host.innerHTML.includes("已不在文獻庫的論文"));
});

test("a quote that is not in the paper is never shown as confirmed", async () => {
  const env = setup();
  const show = async (evidence) => {
    env.matrix.cells.p1.c1 = cell("alpha", { evidence, structured: { summary: "s", points: [{ label: "l", text: "t", evidence_refs: evidence }] } });
    env.matrix.cells.p2.c1 = cell("");
    await env.M.loadList("m1");
    await settled();
    return env.host.innerHTML;
  };
  const found = { block_id: "b1", page: 4, quote: "real", check: "found" };
  let html = await show([found]);
  assert.match(html, /is-verified/);
  assert.match(html, /證據均已核對/);
  assert.doesNotMatch(html, /is-unchecked/);
  html = await show([found, { block_id: "b2", page: 5, quote: "made up", check: "missing" }]);
  assert.doesNotMatch(html, /is-verified|證據均已核對/);
  assert.match(html, /1 處引句待核對/);
  assert.match(html, /引句待核對 1 格/);
  assert.match(html, /\[p\.4\]/);
  assert.match(html, /is-unchecked"[^>]*>\[p\.5 \?\]/);
  assert.match(html, /data-action="matrix-next-unchecked"/);
  assert.match(html, /data-action="matrix-confirm-quotes"/);
  html = await show([found, { block_id: "b2", page: 5, quote: "", check: "none" }]);
  assert.match(html, /沒有附上引句/);
  assert.doesNotMatch(html, /找不到，可能被改寫過/);
  html = await show([found, { block_id: "b2", page: 5, quote: "made up", check: "confirmed" }]);
  assert.match(html, /已由你確認/);
  assert.doesNotMatch(html, /is-unchecked|matrix-confirm-quotes|待核對/);
});
