const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

/* 版面用 document 座標的 top / height 表示；視口 800 高，記的是 240（30%）那條線 */
function reader({ mode = "server", progress = {}, scrollY = 0 } = {}) {
  const layout = new Map([["head", { top: 0, height: 200 }]]);
  const timers = [], toasts = [], scrolls = [], on = new Map(), classes = new Set();
  const sandbox = {
    scrollY, innerHeight: 800,
    document: {
      documentElement: { scrollHeight: 5000 },  // 可滾 4200
      fonts: null,
      getElementById: id => {
        const box = layout.get(id.replace(/^b-/, ""));
        return box ? { getBoundingClientRect: () => ({ top: box.top - sandbox.scrollY, height: box.height }) } : null;
      },
    },
    window: {
      scrollTo: ({ top }) => { scrolls.push(top); sandbox.scrollY = top; },
      addEventListener: (name, fn) => on.set(name, fn),
      removeEventListener: (name, fn) => { if (on.get(name) === fn) on.delete(name); },
    },
    setTimeout: fn => timers.push(fn),
    clearTimeout() {},
  };
  const PR = {
    state: { paper: { blocks: [] }, reader: { progress } },
    t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s),
    plain: s => s, textFor: id => "正文 " + id, readingLine: () => 240,
    throttle: fn => fn,  // 多久記一次由 util.js 的節流管，這裡只看記了什麼
    readingBlock: () => "head",
    $: (sel) => (sel === "#paper" ? { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } } : null),
    blockById: {}, store: { mode },
    commit: op => { PR.committed.push(op); PR.state.reader.progress = { block: op.block, off: op.off, ratio: op.ratio }; },
    committed: [],
    toast: (text, opts) => toasts.push({ text, label: opts && opts.label }),
    flushPending: () => { PR.flushed = true; },
  };
  sandbox.PR = sandbox.window.PR = PR;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/progress.js"), "utf8"), sandbox);
  return {
    PR, sandbox, toasts, scrolls, on, classes,
    block(id, top, height) { layout.set(id, { top, height }); },
    read(id) { PR.readingBlock = () => id; },
    settle: async (n = 0) => { timers.splice(0, n || timers.length).forEach(fn => fn()); await new Promise(r => setImmediate(r)); },
  };
}

test("progress records the block, the position inside it, and the document ratio", () => {
  const r = reader({ scrollY: 1400 });
  r.block("p2", 1000, 2000);  // 240 那條線落在塊頂下 640，塊高 2000
  r.read("p2");
  assert.deepEqual({ ...r.PR.progressOp() }, { op: "progress", block: "p2", off: 0.32, ratio: 0.33 });
});

test("leaving captures the final scroll before sending pending operations", () => {
  const r = reader({ scrollY: 1400 });
  r.block("p2", 1000, 2000); r.read("p2"); r.PR.watchProgress();
  r.on.get("pagehide")();
  assert.equal(r.PR.committed[0].block, "p2");
  assert.equal(r.PR.committed[0].off, 0.32);
  assert.equal(r.PR.flushed, true);
});

test("nothing is recorded until the saved spot has been restored", async () => {
  const r = reader({ scrollY: 1400, progress: { block: "p2", off: 0.32, ratio: 0.33 } });
  r.block("p2", 1000, 2000);
  r.read("p2");
  await r.PR.flushProgress();
  assert.deepEqual(r.PR.committed, [], "還沒回到上次的位置，不能拿現在的位置把記錄蓋掉");
  r.PR.watchProgress();
  await r.PR.flushProgress();
  assert.deepEqual(r.PR.committed, [], "回到原處沒動，也不用寫");
  r.sandbox.scrollY = 1600;
  await r.PR.flushProgress();
  assert.equal(r.PR.committed.length, 1, "之後往下讀了才記");
});

test("the same spot is not written twice, a real move is", async () => {
  const r = reader({ scrollY: 1400 });
  r.block("p2", 1000, 2000);
  r.read("p2");
  r.PR.watchProgress();
  await r.PR.flushProgress();
  assert.equal(r.PR.committed.length, 1);
  assert.deepEqual({ ...r.PR.committed[0] }, { op: "progress", block: "p2", off: 0.32, ratio: 0.33 });
  assert.equal(r.PR.flushed, true, "退出前要把待發的操作發出去");
  await r.PR.flushProgress();
  assert.equal(r.PR.committed.length, 1, "沒動就不重複記");
  r.block("p2", 1020, 2000);  // 挪一點，塊內位置差 0.01
  await r.PR.flushProgress();
  assert.equal(r.PR.committed.length, 1);
  r.block("p2", 600, 2000);  // 塊往上走一大截，塊內位置差 0.2
  await r.PR.flushProgress();
  assert.equal(r.PR.committed.length, 2);
  assert.equal(r.PR.committed[1].off, 0.52);
});

test("opening a paper jumps straight to the saved spot", async () => {
  const r = reader({ progress: { block: "p2", off: 0.32, ratio: 0.33 } });
  r.block("p2", 1000, 2000);
  r.PR.blockById = { p2: { id: "p2", page: 3 } };
  assert.equal(r.PR.restoreProgress(), true);
  assert.deepEqual(r.scrolls, [1400], "塊頂 + 塊內位置 - 30% 那條線");
  assert.deepEqual(r.toasts, [{ text: "已回到上次讀到第 3 頁", label: "回到頂部" }]);
});

test("the jump is corrected once the page has laid out", async () => {
  const r = reader({ progress: { block: "p2", off: 0.32, ratio: 0.33 } });
  r.block("p2", 1000, 2000);
  r.PR.restoreProgress();
  r.block("p2", 1600, 2000);  // 上面的段落排過版，比佔位高度高
  await r.settle();
  assert.deepEqual(r.scrolls, [1400, 2000], "排好版後再對一次");
});

test("the jump keeps up while the page is still laying out", async () => {
  const r = reader({ progress: { block: "p2", off: 0.32, ratio: 0.33 } });
  r.block("p2", 1000, 2000);
  r.PR.restoreProgress();
  r.block("p2", 1600, 2000);  // 字型排好，上面的段落比佔位高度高
  await r.settle(1);
  assert.deepEqual(r.scrolls, [1400, 2000]);
  r.block("p2", 1900, 2000);  // 圖片又排進來，接著把它擠走
  await r.settle(1);
  assert.deepEqual(r.scrolls, [1400, 2000, 2300], "版面還在變就繼續跟，別隻在最後對一次");
});

test("the estimated landing is never written over the recorded spot", async () => {
  const r = reader({ progress: { block: "p2", off: 0.32, ratio: 0.33 } });
  r.block("p2", 1000, 2000);
  r.PR.restoreProgress();
  r.PR.watchProgress();          // 啟動流程末尾會調它，但此刻位置還沒對準
  r.block("p2", 1300, 2000);     // 字型還沒排好，這時候量出來的是估的位置
  await r.PR.flushProgress();
  assert.deepEqual(r.PR.committed, [], "沒對準就記下來，下次開啟就會回到錯的地方");
  await r.settle();              // 對準、亮出來
  r.block("p2", 2000, 2000);     // 之後真的往下讀了
  await r.PR.flushProgress();
  assert.equal(r.PR.committed.length, 1, "對準之後照常記");
});

test("the paper stays hidden until the position is right", async () => {
  const r = reader({ progress: { block: "p2", off: 0.32, ratio: 0.33 } });
  r.block("p2", 1000, 2000);
  r.PR.restoreProgress();
  assert.ok(r.classes.has("landing"), "落定之前先把正文藏起來，別讓人看見估出來的位置");
  await r.settle();
  assert.ok(!r.classes.has("landing"), "對準了就亮出來");
});

test("the paper is shown at once when the user starts reading it", () => {
  const r = reader({ progress: { block: "p2", off: 0.32, ratio: 0.33 } });
  r.block("p2", 1000, 2000);
  r.PR.restoreProgress();
  r.on.get("wheel")();
  assert.ok(!r.classes.has("landing"), "使用者自己動了就立刻顯示，不能留個空白");
});

test("the correction is skipped once the user has scrolled", async () => {
  const r = reader({ progress: { block: "p2", off: 0.32, ratio: 0.33 } });
  r.block("p2", 1000, 2000);
  r.PR.restoreProgress();
  r.block("p2", 1600, 2000);
  r.on.get("wheel")();
  await r.settle();
  assert.deepEqual(r.scrolls, [1400], "使用者自己動了就不打擾");
});

test("a paper left at the top is left alone", () => {
  const r = reader({ progress: { block: "head", off: 0, ratio: 0 } });
  assert.equal(r.PR.restoreProgress(), false);
  assert.deepEqual(r.scrolls, []);
  assert.deepEqual(r.toasts, []);
});

test("an old record without a position inside the block starts at that block", () => {
  const r = reader({ progress: { block: "p2", ratio: 0.5 } });  // 1.4.2 及以前記的只有 ratio
  r.block("p2", 1000, 2000);
  assert.equal(r.PR.restoreProgress(), true);
  assert.deepEqual(r.scrolls, [760], "有塊就按塊落位：全文比例是拿當時的估算高度算的，能差好幾段");
});

test("a block that is gone falls back to the document ratio", () => {
  const r = reader({ progress: { block: "p9", off: 0.5, ratio: 0.5 } });
  assert.equal(r.PR.restoreProgress(), true);
  assert.deepEqual(r.scrolls, [2100]);
  assert.equal(r.toasts[0].label, "回到頂部");
});

test("the offline single-file build still asks before moving", () => {
  const r = reader({ mode: "static", progress: { block: "p2", off: 0.32, ratio: 0.33 } });
  r.block("p2", 1000, 2000);
  r.PR.blockById = { p2: { id: "p2", page: 3 } };
  assert.equal(r.PR.restoreProgress(), true);
  assert.deepEqual(r.scrolls, [], "匯出的單檔案版不替人決定");
  assert.deepEqual(r.toasts, [{ text: "上次讀到第 3 頁", label: "接著讀" }]);
});
