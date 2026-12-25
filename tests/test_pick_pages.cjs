const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function createPopoverHarness(apiCalls, toasts) {
  function mkEl(tag, attrs = {}, html = "") {
    const classes = new Set((attrs.class || "").split(/\s+/).filter(Boolean));
    const listeners = {};
    const el = {
      tagName: tag.toUpperCase(),
      attrs: { ...attrs },
      dataset: {},
      style: {},
      value: "",
      disabled: false,
      hidden: false,
      textContent: "",
      offsetWidth: 320,
      offsetHeight: 260,
      children: [],
      _listeners: listeners,
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
        contains: (c) => classes.has(c),
      },
      addEventListener(ev, fn) {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
      },
      dispatch(ev, payload = {}) {
        for (const fn of listeners[ev] || []) fn({ target: el, preventDefault() {}, stopPropagation() {}, ...payload });
      },
      focus() {},
      remove() { el.removed = true; },
      contains() { return true; },
      set innerHTML(v) {
        el._html = v;
      },
      get innerHTML() {
        return el._html || "";
      },
      querySelector(sel) {
        if (sel === ".pp-range") return el._range;
        if (sel === ".pp-err") return el._err;
        if (sel === "[data-pp-go]") return el._go;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === "[data-pp]") return el._gridBtns;
        return [];
      },
    };
    if (html && html.includes("pp-range")) {
      const mVal = /value="([^"]*)"/.exec(html);
      el._range = mkEl("input", { class: "pp-range" });
      el._range.value = mVal ? mVal[1] : "";
      el._err = mkEl("div", { class: "pp-err" });
      el._go = mkEl("button");
      const btns = [];
      for (const m of html.matchAll(/data-pp="(\d+)"/g)) {
        const b = mkEl("button", { class: "pp-page" });
        b.dataset.pp = m[1];
        btns.push(b);
      }
      el._gridBtns = btns;
    }
    return el;
  }

  const bodyChildren = [];
  const PR = {
    t: (s, vars) => {
      let out = String(s);
      if (vars) for (const [k, v] of Object.entries(vars)) out = out.replace("{" + k + "}", String(v));
      return out;
    },
    esc: (s) => String(s ?? ""),
    el: (tag, attrs, html) => mkEl(tag, attrs, html),
    api: async (url, opts) => { apiCalls.push({ url, opts }); return { ok: true }; },
    toast: (msg) => toasts.push(msg),
    lib: { load() {} },
  };
  const ctx = {
    window: { PR },
    document: {
      body: { appendChild(c) { bodyChildren.push(c); return c; } },
      addEventListener() {},
      removeEventListener() {},
    },
    innerWidth: 1280,
    innerHeight: 800,
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/library/pick-pages.js"), "utf8"), ctx);
  return { PR, bodyChildren };
}

test("retranslatePages parses range input, supports Shift+Click range selection, and posts /translate", async () => {
  const apiCalls = [];
  const toasts = [];
  let doneSpec = null;
  const { PR, bodyChildren } = createPopoverHarness(apiCalls, toasts);

  assert.deepEqual(JSON.parse(JSON.stringify(PR._parsePageRangeInput("12–14，3", 20))), { ok: true, pages: [3, 12, 13, 14] });
  assert.equal(PR._parsePageRangeInput("15-12", 20).ok, false);
  assert.equal(PR._parsePageRangeInput("1-25", 20).ok, false);
  assert.equal(PR._formatPageRange([3, 12, 13, 14]), "3,12-14");

  PR.retranslatePages({ id: "paper-1", pages: 20, defaultRange: "12-14", onDone: (s) => { doneSpec = s; } });
  const box = bodyChildren[0];
  assert.equal(box._range.value, "12-14");
  assert.equal(box._go.disabled, false);

  // Shift+Click page 16 extends from anchor 14 to 16 => 12-16
  const btn16 = box._gridBtns.find((b) => b.dataset.pp === "16");
  box.dispatch("click", {
    shiftKey: true,
    target: { closest: (sel) => (sel === "[data-pp]" ? btn16 : null) },
  });
  assert.equal(box._range.value, "12-16");

  // Invalid input disables submit and shows error
  box._range.value = "18-10";
  box._range.dispatch("input");
  assert.equal(box._go.disabled, true);
  assert.equal(box._err.hidden, false);

  // Valid input re-enables and submits
  box._range.value = "12-14";
  box._range.dispatch("input");
  assert.equal(box._go.disabled, false);
  box.dispatch("click", {
    target: { closest: (sel) => (sel === "[data-pp-go]" ? box._go : null) },
  });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(apiCalls.length, 1);
  assert.equal(apiCalls[0].url, "/api/p/paper-1/translate");
  assert.deepEqual(JSON.parse(JSON.stringify(apiCalls[0].opts)), { method: "POST", body: { pages: "12-14" } });
  assert.equal(doneSpec, "12-14");
  assert.ok(toasts.some((t) => t.includes("12-14")));
});
