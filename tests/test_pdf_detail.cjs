const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const script = fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/pdf-detail.js"), "utf8");

function setup(mode = "server") {
  const PR = { store: { mode } };
  const tasks = [], events = {}, canvases = new Set();
  let observe, tick, opens = 0;
  const view = { width: 800, height: 600, scale: 1, addEventListener(k, fn) { events[k] = fn; } };
  const window = { PR, visualViewport: view, devicePixelRatio: 2, addEventListener: view.addEventListener };
  const document = { createElement(tag) {
    assert.equal(tag, "canvas");
    return { style: {}, setAttribute() {}, remove() { canvases.delete(this); } };
  }};
  class IntersectionObserver {
    constructor(callback) { observe = callback; }
    observe(target) { observe([{ target, isIntersecting: true }]); }
    unobserve() {}
  }
  class ResizeObserver { observe() {} unobserve() {} }
  vm.runInNewContext(script, {
    window, document, ResizeObserver, IntersectionObserver, console: { warn() {} },
    setTimeout(fn) { tick = fn; }, clearTimeout() { tick = null; },
  });
  PR.openSourcePdf = async () => {
    opens++;
    return { getPage: async number => ({
      getViewport: () => ({ width: 600, height: 800 }),
      cleanup() {},
      render(options) {
        const task = { number, ...options, cancel() { this.cancelled = true; } };
        task.promise = new Promise(resolve => { task.finish = resolve; });
        tasks.push(task);
        return task;
      },
    }) };
  };
  const box = { left: 0, top: 0, width: 600, height: 800, right: 600, bottom: 800 };
  const image = {
    isConnected: true, naturalWidth: 1440, closest: () => null,
    getBoundingClientRect: () => box, after: canvas => canvases.add(canvas),
    addEventListener() {}, removeEventListener() {},
  };
  async function flush() {
    const callback = tick;
    tick = null;
    callback?.();
    await new Promise(resolve => setImmediate(resolve));
  }
  return { PR, tasks, image, box, view, canvases, events, observe, flush, opens: () => opens };
}

test("use the preview until zoom exceeds its pixels, then reuse a document across panes", async () => {
  const r = setup();
  r.PR.watchPdfPage(r.image, 3);
  await r.flush();
  assert.equal(r.opens(), 0);
  r.view.scale = 1.5;
  r.events.resize();
  r.PR.watchPdfPage({ ...r.image }, 4);
  await r.flush();
  assert.equal(r.opens(), 1);
  assert.deepEqual(r.tasks.map(task => task.number), [3, 4]);
  assert.equal(r.tasks[0].canvas.width, 1800);
  assert.equal(r.canvases.size, 0);
  r.tasks.forEach(task => task.finish());
  await r.flush();
  assert.equal(r.canvases.size, 2);
  r.view.scale = 1;
  r.events.resize();
  await r.flush();
  assert.equal(r.canvases.size, 0);
});

test("clip to the scroller, reuse overscan, discard stale renders and release offscreen tiles", async () => {
  const r = setup();
  Object.assign(r.box, { left: -800, top: -600, width: 6000, height: 8000, right: 5200, bottom: 7400 });
  r.image.closest = () => ({ getBoundingClientRect: () => ({ left: 100, top: 60, right: 700, bottom: 560 }) });
  r.PR.watchPdfPage(r.image, 1);
  await r.flush();
  const first = r.tasks[0];
  assert.equal(first.canvas.width, (600 + 256) * 2);
  assert.equal(first.canvas.height, (500 + 256) * 2);
  assert.deepEqual([...first.transform], [20, 0, 0, 20, -1544, -1064]);
  r.box.left -= 40;
  r.events.scroll();
  await r.flush();
  assert.equal(r.tasks.length, 1);
  r.box.left -= 400;
  r.events.scroll();
  await r.flush();
  assert.ok(first.cancelled);
  const latest = r.tasks[1];
  latest.finish();
  await r.flush();
  first.finish();
  await r.flush();
  assert.deepEqual([...r.canvases], [latest.canvas]);
  r.observe([{ target: r.image, isIntersecting: false }]);
  assert.equal(r.canvases.size, 0);
});

test("closing a viewer cancels its work even at extreme magnification", async () => {
  const r = setup();
  r.view.scale = 20;
  const stop = r.PR.watchPdfPage(r.image, 2);
  await r.flush();
  const task = r.tasks[0];
  assert.ok(task.canvas.width * task.canvas.height < 10010000);
  stop();
  assert.ok(task.cancelled);
  task.finish();
  await r.flush();
  assert.equal(r.canvases.size, 0);
});

test("static exports and failed document loads keep the original image", async () => {
  for (const mode of ["static", "server"]) {
    const r = setup(mode);
    let attempts = 0;
    r.PR.openSourcePdf = async () => { attempts++; throw Error("missing source"); };
    r.view.scale = 2;
    r.PR.watchPdfPage(r.image, 1);
    await r.flush();
    r.events.scroll();
    await r.flush();
    assert.equal(attempts, mode === "static" ? 0 : 1);
    assert.equal(r.canvases.size, 0);
  }
});
