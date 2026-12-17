const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function loadSelectionText() {
  const PR = {};
  const Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/selection-text.js"), "utf8"), {
    window: { PR },
    Node,
  });
  return { PR, Node };
}

function el(tag, children = [], opts = {}) {
  const classes = new Set(opts.classes || []);
  const attrs = opts.attrs || {};
  const node = {
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    childNodes: children,
    textContent: opts.textContent != null ? opts.textContent : children.map((c) => c.textContent || "").join(""),
    matches(sel) {
      return sel.split(",").some((part) => {
        const s = part.trim();
        if (s.startsWith(".")) return classes.has(s.slice(1));
        return this.nodeName === s.toUpperCase();
      });
    },
    closest(sel) {
      if (this.matches(sel)) return this;
      return this.parentElement ? this.parentElement.closest(sel) : null;
    },
    querySelector(sel) {
      if (sel.includes("annotation") && attrs.encoding === "application/x-tex") return this;
      for (const c of children) {
        if (c.nodeType === 1) {
          const hit = c.querySelector(sel);
          if (hit) return hit;
        }
      }
      return null;
    },
  };
  for (const c of children) c.parentElement = node;
  return node;
}

const txt = (s) => ({ nodeType: 3, textContent: s, parentElement: null });

test("selectionMarkdown restores inline and display TeX formulas and ignores KaTeX mathml/buttons", () => {
  const { PR } = loadSelectionText();
  const inlineKatex = el("span", [
    el("annotation", [], { attrs: { encoding: "application/x-tex" }, textContent: "\\alpha + \\beta" }),
    el("span", [txt("α+β")], { classes: ["katex-mathml"] }),
  ], { classes: ["katex"] });
  const displayKatex = el("span", [
    el("span", [
      el("annotation", [], { attrs: { encoding: "application/x-tex" }, textContent: "E = mc^2" }),
    ], { classes: ["katex"] }),
  ], { classes: ["katex-display"] });
  const root = el("p", [
    txt("Consider "),
    inlineKatex,
    el("button", [txt("skip")]),
    displayKatex,
    txt("end."),
  ]);

  let startBefore, endAfter;
  const fakeRange = {
    startContainer: inlineKatex.childNodes[1].childNodes[0],
    endContainer: displayKatex.childNodes[0],
    cloneRange() { return this; },
    setStartBefore(n) { startBefore = n; },
    setEndAfter(n) { endAfter = n; },
    cloneContents() { return root; },
  };
  PR.mathSelectionRange(fakeRange);
  assert.equal(startBefore, inlineKatex);
  assert.equal(endAfter, displayKatex);

  const md = PR.selectionMarkdown(fakeRange);
  assert.equal(md, "Consider $\\alpha + \\beta$\n$$E = mc^2$$\nend.");
});
