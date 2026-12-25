const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const web = path.join(__dirname, "../easyread/web");
const read = (file) => fs.readFileSync(path.join(web, file), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));  // values from another vm realm fail deepEqual otherwise

function symbols() {
  const PR = {}, katex = require("../easyread/web/vendor/katex/katex.min.js");
  vm.runInNewContext(read("js/reader/formula-symbols.js"), { window: { PR }, katex });
  return PR.formulaSymbols;
}
const keys = (tex) => plain(symbols().scan(tex).map((s) => s.key));

function lens(blocks, extra = {}) {
  const node = { addEventListener() {}, classList: { contains: () => false }, hidden: false };
  const PR = {
    state: { paper: { blocks }, reader: {}, symbols: {} }, on() {}, emit() {}, feature: () => true, canAsk: () => true, originalFirst: () => false,
    t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s), esc: String,
    $: () => node, $$: () => [], blockById: Object.fromEntries(blocks.map((b) => [b.id, b])),
    hasZh: (b) => !!(b.zh || b.caption_zh), blockKeys: (b) => (b.type === "math" ? [] : [b.id]), textFor: (id) => PR.blockById[id].zh || PR.blockById[id].en || "", ...extra,
  };
  const context = { window: { PR }, URL, document: { addEventListener() {}, body: node }, setTimeout() {}, clearTimeout() {}, katex: require("../easyread/web/vendor/katex/katex.min.js") };
  for (const file of ["vendor/markdown-it.js", "js/common/markup.js", "js/reader/formula-symbols.js"]) vm.runInNewContext(read(file), context);
  const handlers = {};
  PR.on = (name, fn) => (handlers[name] = handlers[name] || []).push(fn);
  vm.runInNewContext(read("js/reader/formula-lens.js"), context);
  handlers.rendered.forEach((fn) => fn());
  return PR;
}

test("a symbol is a letter with the scripts that name it, not its powers or computed indices", () => {
  assert.deepEqual(keys("x_i^2 + y^{n-1}"), ["x_{i}", "y", "n"]);
  assert.deepEqual(keys(String.raw`\mathcal {L} _ {\text{CE}} = \mathcal{L}_{\mathrm{CE}}`), [String.raw`\mathcal{L}_{CE}`, String.raw`\mathcal{L}_{CE}`]);
  assert.deepEqual(keys(String.raw`W_i^{Q} \hat{y} F'_t`), ["W_{i}^{Q}", String.raw`\hat{y}`, "F'_{t}"]);
  assert.deepEqual(keys(String.raw`Q K^T (AB)^\top`), ["Q", "K", "A", "B"]);
  assert.deepEqual(keys("a_{i+1}"), ["a", "i"]);
});

test("ordinary functions, prose and layout commands are not symbols", () => {
  assert.deepEqual(keys(String.raw`\begin{array}{cc} \log x & \text{if } y \\[4pt] \max(z) \end{array} \tag{A}`), ["x", "y", "z"]);
  assert.deepEqual(keys(String.raw`\sum_{i=1}^{N} \operatorname{sin}(\theta)`), ["i", "N", String.raw`\theta`]);
});

test("different spellings of one symbol share a key", () => {
  assert.equal(keys(String.raw`\bm{x}`)[0], keys(String.raw`\boldsymbol { x }`)[0]);
  assert.equal(keys("d _ {k}")[0], keys("d_k")[0]);
  assert.equal(keys("l r a t e")[0], keys("lrate")[0]);
});

test("glyphs of the printed formula line up with their symbols", () => {
  const F = symbols();
  const formulas = [
    [String.raw`\mathrm{Attention}(Q,K,V)=\mathrm{softmax}(\frac{QK^T}{\sqrt{d_k}})V`, true],
    [String.raw`\hat{y}_{\text{syc}} = \arg\max_{y} P_{\bar{\Theta}}(y \mid \mathcal{C}_{\text{syc}})`, true],
    [String.raw`\begin{cases} -\log(\sigma(h_l \cdot W_l)) & \text{if } y<1 \\ e_{l,i} \end{cases}`, true],
    ["PE_{pos + k}", false], ["x_i", false],
  ];
  for (const [tex, display] of formulas) {
    const { symbols: found, glyphs } = F.analyze(tex, display);
    assert.ok(glyphs, tex);
    assert.ok(found.length, tex);
  }
  const { symbols: found, glyphs } = F.analyze("x_i + y^2", false);
  const text = (n) => glyphs.filter((g) => g.symbol === n).map((g) => g.text).join("");
  assert.equal(text(0), "xi");
  assert.equal(text(1), "y");  // the exponent stays outside
  assert.equal(found.length, 2);
});

test("a formula KaTeX cannot parse is left alone", () => {
  const F = symbols();
  assert.equal(F.analyze(String.raw`x_i \frac{`, true).glyphs, null);
  assert.deepEqual(plain(F.scan("")), []);
  assert.doesNotThrow(() => F.scan("x_{ \\hat"));
});

const BLOCKS = [
  { id: "p1", type: "para", page: 1, en: "We scale by $d_k$. Then more text follows.", zh: "我們以 $d_k$ 縮放。" },
  { id: "eq1", type: "math", page: 1, tag: "1", tex: String.raw`A = \frac{W_Q x_i}{\sqrt{d_k}} + x_j` },
  { id: "p2", type: "para", page: 2, en: "Here $W_Q$, $W_K$ and $W_V$ are learnable projections, and $d_k$ is the key dimension.", zh: "其中 $W_Q$、$W_K$ 與 $W_V$ 是投影矩陣，而 $d_k$ 是鍵的維度。" },
  { id: "p3", type: "para", page: 2, en: "The matrix Q is given.", zh: "矩陣 $Q$ 已知。" },
];

test("the sentence that defines a symbol is preferred over its first mention", () => {
  const PR = lens(BLOCKS);
  const said = PR.formulaLens.mention("d_{k}", true);
  assert.equal(said.id, "p2");
  assert.equal(said.score, 3);
  assert.ok(PR.formulaLens.mention("W_{Q}", true).score >= 2);  // first of a list that is explained at its end
});

test("a request names each symbol once with the passages that explain it", () => {
  const PR = lens(BLOCKS);
  const body = PR.formulaLens.requestFor();
  const sent = Object.fromEntries(body.symbols.map((s) => [s.key, plain(s.anchors)]));
  assert.deepEqual(sent["d_{k}"], ["p1", "eq1", "p2"]);
  assert.ok(!("x_{j}" in sent) && "x_{i}" in sent);  // x_i and x_j are one notation
  assert.ok("Q" in sent);  // a formula only in the translation
  assert.deepEqual(plain(body.equations), ["eq1"]);
  assert.equal(body.scope, "paper");
  const one = PR.formulaLens.requestFor("eq1");
  assert.equal(one.scope, "equation");
  assert.ok(!one.symbols.some((s) => s.key === "Q"));
});

test("only missing symbols are asked for, unless everything is wanted again", () => {
  const PR = lens(BLOCKS);
  PR.state.symbols = { at: "x", asked: ["d_{k}", "A"], symbols: [{ key: "d_{k}", tex: "d_k", meaning: "key dimension" }], equations: { eq1: { tex: BLOCKS[1].tex, summary: "s", steps: [] } } };
  const rest = PR.formulaLens.requestFor();
  assert.ok(!rest.symbols.some((s) => ["d_{k}", "A"].includes(s.key)));
  assert.equal(rest.equations.length, 0);
  assert.ok(PR.formulaLens.requestFor("", true).symbols.some((s) => s.key === "d_{k}"));
});

test("the reader's own wording wins and a running index borrows its family's meaning", () => {
  const PR = lens(BLOCKS);
  PR.state.symbols = { symbols: [{ key: "x_{i}", tex: "x_i", meaning: "input token", inferred: true }] };
  assert.equal(PR.formulaLens.lookup("x_{j}").meaning, "input token");
  assert.equal(PR.formulaLens.lookup("x_{j}").sibling, "x_i");
  assert.equal(PR.formulaLens.lookup("d_{v}"), null);
  PR.state.reader.symbol_notes = { "x_{i}": { text: "my words", at: "1" } };
  assert.equal(PR.formulaLens.lookup("x_{i}").meaning, "my words");
  assert.equal(PR.formulaLens.family("d_{v}"), "d_{v}");
});

test("a heading shows its number once", () => {
  const PR = lens(BLOCKS);
  for (const [num, text, want] of [
    ["6", "6. 結論", "結論"], ["4.1", "4.1 幾何感知", "幾何感知"], ["B", "B. 任務", "任務"], ["6", "**6. Conclusion**", "**Conclusion**"],
    ["3", "3D Reconstruction", "3D Reconstruction"], ["3", "3.1 Data", "3.1 Data"], ["A", "A Study of Tokens", "A Study of Tokens"], ["", "Abstract", "Abstract"],
  ]) assert.equal(PR.headingText(num, text), want);
});

test("long formulas in a row do not slow the page down", () => {
  const long = "$" + "x_1 + ".repeat(40) + "y$";
  const text = (long + ",  ").repeat(30) + "without an explanation.";
  const start = Date.now();
  lens([{ id: "p1", type: "para", page: 1, en: text, zh: text }]);
  assert.ok(Date.now() - start < 2000);
});

test("the d of a derivative is not a symbol, a d that stands for something is", () => {
  for (const [tex, want] of [
    [String.raw`J=\int_0^\infty (x^TQx+u^TRu)\,dt`, ["J", "x", "Q", "u", "R", "t"]],
    [String.raw`K_d\frac{de(t)}{dt}`, ["K_{d}", "e", "t"]], [String.raw`\frac{d^2x}{dt^2}`, ["x", "t"]], ["dV/dt", ["V", "t"]],
    ["dx = (Ax+Bu)dt + G dW", ["x", "A", "B", "u", "t", "G", "W"]], [String.raw`\int_0^T udt`, ["u", "t"]], [String.raw`\int xdx`, ["x"]],
    [String.raw`\dot x=Ax+Bu+d`, [String.raw`\dot{x}`, "A", "x", "B", "u", "d"]], ["d(f_i)", ["d", "f_{i}"]], [String.raw`\int d^T d\,dt`, ["d", "t"]],
    [String.raw`\frac{d_1}{d_2}`, ["d_{1}", "d_{2}"]], [String.raw`\frac{d}{d+1}`, ["d"]],
  ]) assert.deepEqual([...new Set(keys(tex))], want, tex);
});

test("neighbouring matrices are a product, not a name", () => {
  assert.deepEqual([...new Set(keys("A^TP+PA-PBR^{-1}B^TP+Q"))], ["A", "P", "B", "R", "Q"]);
  assert.deepEqual([...new Set(keys("P B K x + A P"))], ["P", "B", "K", "x", "A"]);
  assert.deepEqual([...new Set(keys("FFN(x)=MLP(x)"))], [String.raw`\mathrm{FFN}`, "x", String.raw`\mathrm{MLP}`]);
});

const CONTROL = [
  { id: "h1", type: "heading", en: "Model" },
  { id: "p1", type: "para", page: 1, en: "Here $s$ is the Laplace variable." },
  { id: "e1", type: "math", page: 1, tex: "G(s) = 1/s" },
  { id: "h2", type: "heading", en: "Controller" },
  { id: "p2", type: "para", page: 2, en: "The surface is chosen next." },
  { id: "e2", type: "math", page: 2, tex: String.raw`s = \dot{e} + \lambda e` },
  { id: "p3", type: "para", page: 2, en: "where $s$ is the sliding surface." },
  { id: "p4", type: "para", page: 2, en: "The control drives $s$ to zero." },
];
const TWO = [{ key: "s", tex: "s", meaning: "sliding surface", anchor: "p3", quote: "q" }, { key: "s", tex: "s", meaning: "Laplace variable", anchor: "p1", quote: "q" }];

test("a symbol means what the nearest earlier definition says", () => {
  const PR = lens(CONTROL), L = PR.formulaLens;
  PR.state.symbols = { symbols: TWO };
  assert.equal(L.lookup("s", "e1").meaning, "Laplace variable");
  assert.equal(L.lookup("s", "h1").meaning, "Laplace variable");  // also before its definition
  assert.equal(L.lookup("s", "e2").meaning, "sliding surface");  // "where s is …" speaks of the formula above it
  assert.equal(L.lookup("s", "p4").meaning, "sliding surface");
  assert.equal(L.lookup("s").meaning, "Laplace variable");
  assert.deepEqual(plain(L.sameSense("s", "p1")), ["p1", "e1"]);
  assert.deepEqual(plain(L.sameSense("s", "p4")), ["e2", "p3", "p4"]);
});

test("without generated data the definition in the same section is quoted", () => {
  const L = lens(CONTROL).formulaLens;
  assert.equal(L.mention("s", true, "e1").id, "p1");
  assert.equal(L.mention("s", true, "p4").id, "p3");
});

test("every section that defines a symbol again is sent along", () => {
  const blocks = Array.from({ length: 8 }, (_, n) => [{ id: "h" + n, type: "heading", en: "S" }, { id: "p" + n, type: "para", en: "Here $P$ is matrix number " + n + "." }]).flat();
  assert.equal(lens(blocks).formulaLens.requestFor().symbols[0].anchors.length, 6);
  const sent = lens(CONTROL).formulaLens.requestFor().symbols.find((s) => s.key === "s").anchors;
  assert.ok(sent.length === 4 && sent.includes("p1") && sent.includes("p3"));
});

test("own wording belongs to one meaning and outlives a new lookup", () => {
  const PR = lens(CONTROL), L = PR.formulaLens;
  PR.state.symbols = { symbols: TWO };
  assert.equal(L.lookup("s", "e1").note, "s");
  assert.equal(L.lookup("s", "p4").note, "s@p3");
  PR.state.reader.symbol_notes = { "s@p3": { text: "my surface" } };
  assert.equal(L.lookup("s", "p4").meaning, "my surface");
  assert.equal(L.lookup("s", "e1").meaning, "Laplace variable");
  PR.state.symbols = { symbols: [TWO[1]] };  // the new lookup found only one meaning
  assert.equal(L.lookup("s", "p4").meaning, "my surface");
  assert.equal(L.lookup("s", "e1").meaning, "Laplace variable");
  PR.state.reader.symbol_notes = { s: { text: "mine" } };
  assert.equal(L.lookup("s", "p4").meaning, "mine");
});
