const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

async function offlineReader() {
  const storage = new Map();
  const PR = {
    t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s),
    uid: () => "client", nowIso: () => "2026-10-01T00:00:00Z", emit() {},
    ls: { get: (key, fallback) => storage.get(key) || fallback, set: (key, value) => { storage.set(key, value); return true; } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/store.js"), "utf8"), {
    window: { PR, addEventListener() {} }, location: { pathname: "" },
    document: { getElementById: () => ({ textContent: JSON.stringify({ paper: { meta: { source_sha256: "paper0001" } }, reader: {} }) }) },
    setTimeout() {}, clearTimeout() {},
  });
  await PR.load();
  return PR;
}

test("progress keeps the block, the position inside it and the ratio", async () => {
  const PR = await offlineReader();
  PR.commit({ op: "progress", block: "p2", off: 0.32, ratio: 0.43 });
  assert.equal(PR.state.reader.progress.block, "p2");
  assert.equal(PR.state.reader.progress.off, 0.32);
  assert.equal(PR.state.reader.progress.ratio, 0.43);
  PR.commit({ op: "progress", block: "p9", off: 0.1, ratio: 0.8 });  // 後到的位置說了算
  assert.equal(PR.state.reader.progress.block, "p9");
  assert.equal(PR.state.reader.progress.off, 0.1);
  PR.commit({ op: "progress", block: "p10", ratio: 0.9 });
  assert.equal(PR.state.reader.progress.off, undefined);
});

test("sticker edits and deletes survive offline replay and export", async () => {
  const PR = await offlineReader();
  const sticker = { id: "s1", assetId: "doodle-fox", anchor: "p1", ref: [200, 100], x: 10, y: 20,
    width: 40, height: 30, rotation: 90, opacity: 0.5, z: 1, locked: false, textHash: "1234abcd" };
  PR.commit({ op: "sticker", sticker, at: "2026-10-01T00:01:00Z" });
  PR.commit({ op: "sticker_del", id: "s1", at: "2026-10-01T00:02:00Z" });
  PR.commit({ op: "sticker", sticker, at: "2026-10-01T00:01:00Z" });
  assert.equal(PR.state.reader.stickers.s1.deleted, true);
  assert.equal(PR.exportOps().ops.find(op => op.id === "s1").op, "sticker_del");
  PR.commit({ op: "sticker", sticker, at: "2026-10-01T00:03:00Z" });
  assert.equal(PR.state.reader.stickers.s1.rotation, 90);
  assert.equal(PR.state.reader.stickers.s1.deleted, undefined);
});

test("text boxes and sticker links survive offline export", async () => {
  const PR = await offlineReader();
  const base = { anchor:"p1", ref:[200,100], x:10, y:20, width:100, height:50, rotation:0, opacity:1, z:1, locked:false, textHash:"1234abcd" };
  PR.commit({op:"sticker",sticker:{...base,id:"t1",assetId:"paperread-text-box",text:"First\n第二行",textColor:"#335577",textSize:24}});
  PR.commit({op:"sticker",sticker:{...base,id:"s1",assetId:"book-open",href:"https://example.com/paper"}});
  const ops=PR.exportOps().ops;
  assert.equal(ops.find(op=>op.sticker?.id==="t1").sticker.text,"First\n第二行");
  assert.equal(ops.find(op=>op.sticker?.id==="t1").sticker.textSize,24);
  assert.equal(ops.find(op=>op.sticker?.id==="s1").sticker.href,"https://example.com/paper");
});

test("exit waits for an in-flight save and drains the newer progress", async () => {
  const pending = [];
  const PR = { t: s => s, uid: () => "client", nowIso: () => "2026-10-14T00:00:00Z", emit() {},
    ls: { get: (_key, fallback) => fallback, set: () => true } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/store.js"), "utf8"), {
    window: { PR, addEventListener() {} }, location: { pathname: "/read/paper" },
    document: { getElementById: () => null }, setTimeout() {}, clearTimeout() {},
    fetch: async (url, options) => url.endsWith("/state")
      ? { ok: true, json: async () => ({ paper: { meta: {} }, reader: {}, token: "token" }) }
      : new Promise(resolve => pending.push({ options, finish: () => resolve({ ok: true, json: async () => ({ rev: 1 }) }) })),
  });
  await PR.load();
  PR.commit({ op: "progress", block: "p1", off: 0.1 });
  const first = PR.flush();
  PR.commit({ op: "progress", block: "p2", off: 0.2 });
  let saved = false;
  const exit = PR.flushPending().then(value => { saved = value; });
  await Promise.resolve();
  assert.equal(saved, false);
  pending[0].finish();
  await first;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 2);
  assert.equal(JSON.parse(pending[1].options.body).ops[0].block, "p2");
  assert.equal(pending[1].options.keepalive, true);
  assert.equal(saved, false);
  pending[1].finish(); await exit;
  assert.equal(saved, true);
  assert.equal(PR.store.pending, 0);
});

test("offline deletes survive delayed note creation and export/import", async () => {
  const note = { op: "note", note: { id: "n1", body: "old", updated: "2026-10-01T00:01:00Z" } };
  const remove = { op: "note_del", id: "n1", at: "2026-10-01T00:02:00Z" };
  for (const ops of [[note, remove], [remove, note]]) {
    const PR = await offlineReader();
    ops.forEach(op => PR.commit(op));
    assert.equal(PR.state.reader.notes.n1.deleted, true);
    assert.equal(PR.exportOps().ops.find(op => op.op === "note").note.deleted, true);
    PR.commit({ ...note, note: { ...note.note, updated: "2026-10-01T00:03:00Z" } });
    assert.ok(!PR.state.reader.notes.n1.deleted);
  }
});

test("ink strokes persist independently and deletion prevents a delayed replay", async () => {
  const PR = await offlineReader();
  const stroke = { id: "i1", group: "g1", anchor: "p1", textHash: "1234abcd", ref: [200, 100], points: [[1, 2], [3, 8]], color: "#d94b4b", width: 2 };
  PR.commit({ op: "ink", stroke, at: "2026-10-01T00:01:00Z" });
  assert.equal(PR.state.reader.ink.i1.points.length, 2);
  PR.commit({ op: "ink_del", id: "i1", at: "2026-10-01T00:02:00Z" });
  PR.commit({ op: "ink", stroke, at: "2026-10-01T00:01:00Z" });
  assert.equal(PR.state.reader.ink.i1.deleted, true);
  assert.equal(PR.exportOps().ops.filter(op => op.op.startsWith("ink")).length, 1);
  assert.equal(PR.exportOps().ops.find(op => op.op === "ink_del").id, "i1");
});

test("own wording for a symbol replaces the queued one, survives export and can be cleared", async () => {
  const PR = await offlineReader();
  PR.commit({ op: "symbol_note", key: "d_{k}", text: " key size ", at: "2026-10-01T00:01:00Z" });
  PR.commit({ op: "symbol_note", key: "d_{k}", text: "key dimension", at: "2026-10-01T00:02:00Z" });
  assert.equal(PR.store.pending, 1);
  assert.equal(PR.state.reader.symbol_notes["d_{k}"].text, "key dimension");
  assert.equal(PR.exportOps().ops.find((op) => op.op === "symbol_note").text, "key dimension");
  PR.commit({ op: "symbol_note", key: "d_{k}", text: "", at: "2026-10-01T00:03:00Z" });
  assert.equal(PR.state.reader.symbol_notes["d_{k}"].text, "");
});

test("watching a job outlives a failed request and ends when the job is cancelled or lost", async () => {
  for (const [last, state] of [[[{ id: "j1", state: "cancelled" }], "cancelled"], [[], "error"]]) {
    const events = [], timers = [];
    const replies = [new Error("offline"), { jobs: [{ id: "j1", state: "running" }] }, { jobs: last }];
    const PR = { t: (s) => s, uid: () => "c", emit: (name, data) => events.push([name, data && data.state]), ls: { get: (k, d) => d, set: () => true },
      api: async () => { const r = replies.shift(); if (r instanceof Error) throw r; return r; } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/store.js"), "utf8"), {
      window: { PR, addEventListener() {} }, location: { pathname: "/read/p1" }, document: { hidden: true, getElementById: () => null },
      setTimeout: (fn) => timers.push(fn), clearTimeout() {} });
    PR.watchJob({ id: "j1", state: "queued" });
    for (let n = 0; n < 5 && timers.length; n++) await timers.shift()();
    assert.deepEqual(events, [["job-progress", "running"], ["job-finished", state]]);
    assert.equal(timers.length, 0);
  }
});
