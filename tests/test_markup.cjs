const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function markup(realKatex = false) {
  const PR = {
    t: (s, v) => v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s, esc: text => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") };
  const ctx = {
    window: { PR }, URL, katex: realKatex ? require("../easyread/web/vendor/katex/katex.min.js") : { renderToString: tex => '<math>' + PR.esc(tex) + '</math>' },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/vendor/markdown-it.js"), "utf8"), ctx);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/common/markup.js"), "utf8"), ctx);
  return PR;
}

test("title formulas render with real KaTeX while citations and HTML stay inert", () => {
  const PR = markup(true);
  PR.refById = { 13: { text: "Reference thirteen" } };
  const html = PR.titleHtml(String.raw`$\mathrm{Harness}^{2}$ [13] <img src=x onerror=alert(1)>`);
  assert.ok(html.includes('class="katex"'));
  assert.ok(!html.includes('class="cite"'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img'));
  const body = PR.md("Text $^{13}$ and reference [13].");
  assert.equal((body.match(/data-ref="13"/g) || []).length, 1);
  assert.ok(body.includes('class="katex"'));
});

test("footnotes and same-number references have separate destinations", () => {
  const PR = markup();
  const blocks = [{id:"p2", page:2}, {id:"p3", page:3},
    {id:"note2", type:"para", role:"footnote", num:"13", page:2},
    {id:"note3", type:"para", role:"footnote", num:"13", page:3}];
  PR.blockById = Object.fromEntries(blocks.map(b => [b.id, b]));
  PR.buildFootnoteIndex(blocks);
  PR.refById = {13: {}, 2: {}};
  const html = PR.md("Footnote[^13], bibliography [13] and [2].", PR.footnoteOptions("p2"));
  assert.ok(html.includes('href="#b-note2"'));
  assert.ok(html.includes('data-ref="13"'));
  assert.ok(html.includes('data-ref="2"'));
  assert.ok(PR.md("[^13]", PR.footnoteOptions("p3")).includes('href="#b-note3"'));
  assert.equal(PR.md("[^13]"), "<sup>13</sup>"); // ambiguous without a page
  assert.equal(PR.md("[^99]"), "<sup>99</sup>"); // missing target never links to references
  assert.equal(PR.md("`[^13]`"), "<code>[^13]</code>");
  PR.buildFootnoteIndex([blocks[2]]);
  assert.ok(PR.md("[^13]").includes('href="#b-note2"')); // unique note across pages
  PR.buildFootnoteIndex([blocks[2], {...blocks[2],id:"duplicate"}]);
  assert.equal(PR.md("[^13]", PR.footnoteOptions("p2")), "<sup>13</sup>");
});

test("titles preserve literal punctuation, links and code while rendering only math", () => {
  const PR = markup(true);
  const literal = 'A * B * C **D** [Benchmark](https://example.com) `$x$`';
  assert.equal(PR.titleHtml(literal), literal);
  for (const formula of ["$x$", "$$x$$", String.raw`\(x\)`, String.raw`\[x\]`]) {
    const html = PR.titleHtml(literal + " " + formula);
    assert.ok(html.startsWith(literal + " "));
    assert.ok(html.includes('class="katex"'));
    assert.ok(!html.includes('class="katex-display"'));
    assert.ok(!html.includes("<a "));
  }
});

test("inline external links preserve labels and URLs without linking code or unsafe schemes", () => {
  const PR = markup();
  const html = PR.md("Read [here](https://example.com/docs?q=1&lang=en), [此處](https://example.com/other), and `[here](https://example.com/code)`.");
  assert.equal((html.match(/class=\"external-link\"/g) || []).length, 2);
  assert.ok(html.includes('href="https://example.com/docs?q=1&amp;lang=en"'));
  assert.ok(html.includes('rel="noopener noreferrer">here</a>'));
  assert.ok(html.includes('<code>[here](https://example.com/code)</code>'));
  assert.equal(PR.plain("Read [here](https://example.com/)"), "Read here");
  for (const url of ["javascript:alert(1)", "data:text/html,evil", "file:///etc/passwd", "//example.com"]) {
    assert.ok(!PR.md("[here](" + url + ")").includes("<a "));
  }
  assert.ok(PR.md('[<img src=x>](https://example.com/)').includes('&lt;img src=x&gt;'));
});

test("bilingual headings render without requiring blank lines before the answer", () => {
  const html = markup().mdBlocks("## English (ASD-STE100)\nThe device calculates $y=Wx$.\n## 中文解釋\n器件計算 $y=Wx$。");
  assert.equal((html.match(/class="md-h"/g) || []).length, 2);
  assert.ok(!html.includes("##"));
  assert.ok(html.indexOf("English") < html.indexOf("中文解釋"));
  assert.equal((html.match(/<math>y=Wx<\/math>/g) || []).length, 2);
});

test("both inline math delimiter styles render inside Chinese text and bold text", () => {
  const html = markup().md(String.raw`衰減常數 **\(\alpha\)**，相位常數 $\beta$，因子 \(\left|\frac{\sinh q}{q}\right|\)。`);
  assert.ok(html.includes(String.raw`<strong><math>\alpha</math></strong>`));
  assert.ok(html.includes(String.raw`<math>\beta</math>`));
  assert.ok(html.includes(String.raw`<math>\left|\frac{\sinh q}{q}\right|</math>`));
  assert.ok(!html.includes(String.raw`\(`));
});

test("display math is extracted before paragraph splitting, including blank lines within TeX", () => {
  const tex = String.raw`\frac{1}{L}\int_0^L e^{-(a+j\beta)z}\,dz`;
  for (const [left, right] of [["$$", "$$"], ["\\[", "\\]"]]) {
    const html = markup().mdBlocks("積分：\n" + left + "\n" + tex + "\n\n= I\n" + right + "\n\n取模後。\n" + left + String.raw`\left|\frac{\sinh q}{q}\right|` + right);
    assert.equal((html.match(/class="eq"/g) || []).length, 2);
    assert.ok(html.includes('<div class="eq"><math>' + tex + '\n\n= I</math></div>'));
    assert.ok(html.includes("<p>取模後。</p>"));
    assert.ok(!html.includes(left));
  }
});

test("table pipes inside parenthesized math or code do not create extra cells", () => {
  const html = markup().mdBlocks(String.raw`| 變數 | 定義 |
| --- | --- |
| \(q\) | \(\left|\frac{\sinh q}{q}\right|\) |
| 程式碼 | \`a|b\` |
| 文字 | a\|b |`.replace(/\\`/g, "`"));
  assert.equal((html.match(/<td/g) || []).length, 6);
  assert.ok(html.includes(String.raw`<math>\left|\frac{\sinh q}{q}\right|</math>`));
  assert.ok(html.includes("<code>a|b</code>"));
  assert.ok(html.includes("<td>a|b</td>"));
});

test("math delimiter examples inside code remain literal and HTML stays escaped", () => {
  const html = markup().mdBlocks("格式 `\\(x\\)` 或 `$x$`。\n\n```tex\n\\[x\\]\n\n$$<script>$$\n```\n\n正文 \\(y\\)。");
  assert.ok(html.includes("<code>\\(x\\)</code>"));
  assert.ok(html.includes("<code>$x$</code>"));
  assert.ok(html.includes("<pre><code>\\[x\\]\n\n$$&lt;script&gt;$$\n</code></pre>"));
  assert.equal((html.match(/<math>/g) || []).length, 1);
  assert.ok(!html.includes("<script>"));
});

test("unfinished streamed delimiters stay readable until the matching close arrives", () => {
  const PR = markup();
  const answer = "積分：\n\\[\n\\frac{1}{L}\\int_0^L e^{-(a+j\\beta)z}\\,dz\n\\]";
  for (let i = 0; i < answer.length; i++) {
    const html = PR.mdBlocks(answer.slice(0, i));
    assert.ok(!html.includes("<math>"));
  }
  assert.equal((PR.mdBlocks(answer).match(/<math>/g) || []).length, 1);
  assert.ok(!PR.md(String.raw`價格 \$5；未閉合 \(x；轉義 \\(y\\)`).includes("<math>"));
});

test("the integral, logarithm and hyperbolic expressions use the bundled KaTeX renderer", () => {
  const html = markup(true).mdBlocks(String.raw`\(\alpha\) 與 $\beta$。
\[
20\lg\left\{e^{-\alpha L/4}R^{1/2}\right\}.
\]
\[
\frac{1}{L}\int_0^L e^{-(a+j\beta)z}\,dz
\]
$$\left|\frac{\sinh q}{q}\right|$$`);
  assert.equal((html.match(/class="katex"/g) || []).length, 5);
  assert.equal((html.match(/class="katex-display"/g) || []).length, 3);
  assert.ok(!html.includes("katex-error"));
});

test("headings can precede tables and lists; their text still escapes HTML", () => {
  const html = markup().mdBlocks("## <script>unsafe</script>\n| Metric | Value |\n| --- | --- |\n| Error | 2% |\n## 中文解釋\n- 誤差為 **2%**。\n- 保留原值。");
  assert.ok(html.includes('&lt;script&gt;unsafe&lt;/script&gt;'));
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes('<table class="tbl">'));
  assert.ok(html.includes("<ul>"));
  assert.ok(html.includes("<strong>2%</strong>"));
  assert.equal((html.match(/class="md-h"/g) || []).length, 2);
});

test("blank lines between numbered steps do not reset each displayed number to one", () => {
  const html = markup().mdBlocks("1. 準備器件。\n\n2. 輸入 $x$。\n\n3. 讀取結果。");
  assert.equal((html.match(/<ol>/g) || []).length, 1);
  assert.equal((html.match(/<li>/g) || []).length, 3);
  assert.ok(html.includes("輸入 <math>x</math>。"));
  assert.ok(html.includes("讀取結果。"));
});

test("highlightSnippet renders KaTeX math formulas in excerpts while highlighting keywords", () => {
  const PR = markup(true);
  const snippet = 'Resolution $384 \\times 384$ and scaled to $\\sim 2$ times with <script>alert(1)</script> for bounding box.';
  const html = PR.highlightSnippet(snippet, ['bounding box', 'resolution']);
  assert.ok(html.includes('class="katex"'), 'KaTeX formulas must render');
  assert.ok(html.includes('384 \\times 384'));
  assert.ok(html.includes('\\sim 2'));
  assert.ok(html.includes('<mark class="rw-kw-mark">Resolution</mark>'));
  assert.ok(html.includes('<mark class="rw-kw-mark">bounding box</mark>'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test("search excerpts draw formulas in one line without links, broken placeholders or red error text", () => {
  const PR = markup(true);
  const show = (text, ...terms) => PR.highlightSnippet(text, terms, "cp-mark");
  const vlm = show("這段在定義 $X^2$-VLM 的統一資料格式", "VLM");
  assert.ok(vlm.includes('class="katex"') && !vlm.includes("$"));
  assert.ok(vlm.includes('-<mark class="cp-mark">VLM</mark>'));
  // the number inside a placeholder is not text of the paper
  for (const term of ["0", "1", "I"]) {
    const html = show("$a$ 與 $b$", term);
    assert.equal((html.match(/class="katex"/g) || []).length, 2, term);
    assert.ok(!/[\uE000\uE001]/.test(html), term);
  }
  assert.ok(/^<mark class="cp-mark"><span class="katex">/.test(show("$x_{obs}$ 為觀測值", "obs")));
  const display = show(String.raw`$$\begin{align} a &= b \tag{3} \end{align}$$`);
  assert.ok(display.includes('class="katex"') && !display.includes("katex-error") && !display.includes("katex-display"));
  assert.equal(show(String.raw`$\frac{a$`, "z"), String.raw`\frac{a`);
  assert.equal(show("見 [表 3](#tab:3) 與 [網站](https://example.com)"), "見 表 3 與 網站");
  assert.equal(show("m<sup>2</sup> <img src=x>", "2"), 'm<sup><mark class="cp-mark">2</mark></sup> &lt;img src=x&gt;');
});

test("margin cards contain wide display math and lists without overflowing into paper text", () => {
  const PR = markup(true);
  const body = [
    "第 $i$ 個 Re-CORE 的流程可概念化為：",
    "",
    "$$",
    "\\text{融合}\\bigl(\\text{第 } i-1 \\text{ 層},\\ \\text{第 } i \\text{ 層},\\ \\text{第 } i+1 \\text{ 層}\\bigr) + \\text{上取樣後的跳接特徵} \\rightarrow \\text{卷積區塊} \\rightarrow \\text{第 } i \\text{ 個輸出}",
    "$$",
    "",
    "- 由底層取得較精確的定位資訊；",
    "- 由深層與更深層取得較豐富的語義與上下文資訊；",
  ].join("\n");
  const html = PR.mdBlocks(body);
  assert.ok(html.includes('<div class="eq"><span class="katex-display">'), "Display math must be wrapped in .eq and .katex-display");
  assert.ok(html.includes("<ul>") && html.includes("<li>"), "Bullet list must render inside <ul><li>");

  const readerCss = fs.readFileSync(path.join(__dirname, "../easyread/web/css/reader.css"), "utf8");
  assert.match(readerCss, /\.card\s+\.body\s*\{[^}]*overflow-x:\s*auto/, ".card .body must constrain horizontal overflow");
  assert.match(readerCss, /\.card\s+\.body\s+\.eq[^{]*\{[^}]*overflow-x:\s*auto/, ".card .body .eq must scroll horizontally if needed");
  assert.match(readerCss, /\.card\s+\.katex-display\s*>\s*\.katex[^{]*\{[^}]*white-space:\s*normal/, ".card .katex-display > .katex must allow wrapping between top-level .base chunks");
});

test("links chapter-numbered equations in prose including grouped references", () => {
  const PR = markup();
  PR.xindex = { sec: {}, fig: {}, tab: {}, eq: { "5.23": "eq523", "5.24": "eq524" }, alg: {}, lst: {} };
  const html = PR.md("由公式 (5.23) 和 (5.24) 以及 Eq. (5.23) 可知。");
  assert.ok(html.includes('data-kind="eq" data-key="5.23"'));
  assert.ok(html.includes('data-kind="eq" data-key="5.24"'));
  assert.equal((html.match(/data-kind="eq"/g) || []).length, 3);
});

test("AI chat renders nested lists, horizontal rules, task lists, strikethrough and CJK bold cleanly", () => {
  const PR = markup();
  PR.xindex = { sec: { "1": "s1" }, fig: { "1": "fig1" }, tab: { "1": "tab1" }, eq: {}, alg: {}, lst: {} };
  const sample = String.raw`2. **源任務刷高分不代表真正學會推理（第 [1](#sec:1) 節、[圖 1](#fig:1)）**
   論文用 Qwen3-8B 在 MuSiQue 上訓練的對比把這個問題具體化了：
   - **僅答案監督**：從 $34.2\%$ 升到 **56.2%**，但這是**「重要」**的對比。
   - **原始學生軌跡監督**：見**（第 1 節）**，~~舊假設~~不再成立。
   - **公式推導**：$$a = b$$ 收尾。

---

- [x] 已驗證項
- [ ] 待補充項

> 多段引用第一段
>
> - 引用中的列表項
>
> ` + "```python\n> y = 2\n> ```";
  const html = PR.mdBlocks(sample);
  assert.ok(html.includes('<ol start="2">'));
  assert.ok(html.includes("<ul>"));
  assert.ok(html.includes("<strong>「重要」</strong>"));
  assert.ok(html.includes('<strong>（<a class="xref" data-kind="sec" data-key="1">第 1 節</a>）</strong>'));
  assert.ok(html.includes("<s>舊假設</s>"));
  assert.ok(html.includes("<hr>"));
  assert.ok(html.includes('<div class="eq"><math>a = b</math></div>'));
  assert.ok(html.includes("<pre><code>y = 2\n</code></pre>"));
  assert.ok(html.includes('class="task-list-item"'));
  assert.ok(html.includes('disabled checked'));
  assert.ok(html.includes('data-kind="sec" data-key="1"'));
  assert.ok(html.includes('data-kind="fig" data-key="1"'));
  assert.ok(html.includes("<blockquote>"));
});

test("markdown-it integration preserves HTML/URL XSS protection and fenced code inside lists", () => {
  const PR = markup();
  const unsafe = "Text <script>alert(1)</script> and <img src=x onerror=alert(1)> and [bad](<javascript:alert(1)>) and [bad2](javascript:alert(1)).\n\n1. 示例：\n   ```python\n   x = 1\n   ```";
  const html = PR.mdBlocks(unsafe);
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(!html.includes("<a "));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("<ol>"));
  assert.ok(html.includes("<pre><code>x = 1\n</code></pre>"));
});

test("words, units and chemistry with subscripts inside \\text render instead of turning red", () => {
  const PR = markup(true);
  for (const tex of [String.raw`0.5\text{ M H_2SO_4}`, String.raw`2.16\text{ A mg_{Pt}}^{-1}`, String.raw`10\text{ mA cm^{-2}}`]) {
    const html = PR.tex(tex, false);
    assert.ok(!html.includes("katex-error"), tex);
    assert.ok(html.includes("msup") || html.includes("msub"), tex);
  }
  assert.equal(PR.fixTex(String.raw`2.16\text{ A mg_{Pt}}^{-1}`), String.raw`2.16\mathrm{\ A\ mg_{Pt}^{-1}}`);
  // Working formulas are drawn as written; a broken one still shows its own source
  for (const tex of [String.raw`x \text{ if } y`, String.raw`\text{where $x_i$ is}`, String.raw`\text{a\_b}`]) assert.equal(PR.fixTex(tex), tex);
  assert.ok(PR.tex(String.raw`\frac{a_1`, false).includes("katex-error"));
});

const starCases = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/significance_stars.json"), "utf8"));
test("significance stars are told apart from bold and italic marks", () => {
  const PR = markup();
  for (const [text, expected] of starCases) {
    let out = "", from = 0;
    for (const [at, n] of PR.significanceStars(text, (s) => s, false)) {
      out += text.slice(from, at) + "⟦" + text.slice(at, at + n) + "⟧";
      from = at + n;
    }
    assert.equal(out + text.slice(from), expected);
  }
});

test("significance stars show as superscripts in prose, blocks, tables and next to formulas", () => {
  const PR = markup(true);
  const sig = (stars) => '<sup class="sig">' + stars + "</sup>";
  assert.equal(PR.md("0.25*** 與 0.31***"), "0.25" + sig("***") + " 與 0.31" + sig("***"));
  assert.equal(PR.md("*p < .05, **p < .01"), sig("*") + "p &lt; .05, " + sig("**") + "p &lt; .01");
  assert.equal(PR.md("**最佳 0.25*****"), "<strong>最佳 0.25" + sig("***") + "</strong>");
  assert.equal(PR.md("***p* < .01"), sig("**") + "<em>p</em> &lt; .01");
  const math = PR.md("$\\beta = 0.25$*** 且 $0.18$**，*$p < .05$");
  assert.ok(math.includes("</span>" + sig("***")) && math.includes("</span>" + sig("**") + "，" + sig("*") + '<span class="katex">'));
  assert.ok(PR.mdBlocks("|A|B|\n|-|-|\n|0.25***|0.31***|").includes("<td>0.31" + sig("***") + "</td>"));
  assert.ok(PR.mdBlocks("* p < .05 的結果\n* 其他").includes("<li>p &lt; .05 的結果</li>"));
  assert.equal(PR.md("`0.25*** 0.3***`"), "<code>0.25*** 0.3***</code>");
  assert.equal(PR.plain("**係數** 0.25***"), "係數 0.25***");
});
