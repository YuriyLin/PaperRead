const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function setup() {
  const listeners = new Map(), copied = [], downloads = [], toasts = [];
  const PR = {
    t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s),
    esc: (s) => String(s || ""),
    toast: (s) => toasts.push(s),
    tableParts: (b) => ({ head: b.head || [], rows: b.rows || [] }),
    blockById: {},
    menu(where, items) { this.lastMenu = { where, items }; },
    el(tag, attrs) {
      return {
        tag, ...attrs,
        clicked: false,
        click() { this.clicked = true; downloads.push(attrs.download); },
        remove() {},
      };
    },
  };
  const sandbox = {
    window: { PR },
    Blob: class { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; downloads.push({ blob: parts.join(""), type: opts?.type }); } },
    URL: { createObjectURL: () => "blob:1", revokeObjectURL() {} },
    navigator: {
      clipboard: {
        async writeText(text) { copied.push(text); },
        async write(items) { copied.push(items); },
      },
    },
    ClipboardItem: class { constructor(data) { this.data = data; } },
    document: {
      body: { appendChild() {} },
      addEventListener(name, fn) { listeners.set(name, fn); },
      createElement() {
        return {
          width: 0, height: 0,
          getContext: () => ({ drawImage() {} }),
          toBlob(cb) { cb(new Blob(["png"], { type: "image/png" })); },
        };
      },
    },
    setTimeout() { return 1; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/media-export.js"), "utf8"), sandbox);
  return { PR, listeners, copied, downloads, toasts };
}

test("table export quotes formula cells against spreadsheet injection while keeping signed numbers", async () => {
  const { PR, copied, downloads } = setup();
  const block = {
    id: "t1", type: "table", num: "1",
    head: [["Method", "Score", "Delta"]],
    rows: [["A, B", "-3.5%", "=CMD()"]],
  };
  const items = PR.mediaExportItems(block, { querySelectorAll: () => [] });
  assert.deepEqual(Array.from(items.map((x) => x.label)), ["複製表格", "儲存表格"]);
  await items[0].fn();
  assert.equal(copied[0], "Method\tScore\tDelta\r\nA, B\t-3.5%\t'=CMD()");
  await items[1].fn();
  assert.equal(downloads[0].type, "text/csv;charset=utf-8");
  assert.equal(downloads[0].blob, "\ufeffMethod,Score,Delta\r\n\"A, B\",-3.5%,'=CMD()");
  assert.equal(downloads[1], "table-1.csv");
});

test("figure export copies and saves rendered PNG image", async () => {
  const { PR, copied, downloads } = setup();
  const img = { naturalWidth: 120, naturalHeight: 80, hidden: false, getClientRects: () => [1], async decode() {} };
  const host = { querySelectorAll: () => [img] };
  const items = PR.mediaExportItems({ id: "f1", type: "figure", num: "2" }, host, null);
  assert.deepEqual(Array.from(items.map((x) => x.label)), ["複製圖片", "儲存圖片"]);
  await items[0].fn();
  assert.equal(copied.length, 1);
  await items[1].fn();
  assert.deepEqual(downloads, ["figure-2.png"]);
});
