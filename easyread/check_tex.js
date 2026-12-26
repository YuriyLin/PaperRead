// 用頁面同一份 KaTeX 檢查 paper.json / discussion.json 裡的全部 TeX。
// 輸入（stdin）：[[位置, tex, 是否行間], ...]；每個出錯的公式輸出一行。
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const katex = require(process.argv[2]);

// The reading page repairs \text{…_…} before drawing (PR.fixTex in markup.js). Use the same rule here.
const markup = { window: { PR: {} } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "web/js/common/markup.js"), "utf8"), markup);
const fixTex = markup.window.PR.fixTex;

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  let bad = 0;
  for (const [where, tex, display] of JSON.parse(input)) {
    const draw = (source) => katex.renderToString(source, { displayMode: display, throwOnError: true, strict: "ignore" });
    try {
      draw(tex);
    } catch (e) {
      try { draw(fixTex(tex)); continue; } catch (e2) { /* report the original error */ }
      bad++;
      console.log(`${where}：TeX 渲染失敗 ${JSON.stringify(tex).slice(0, 80)} —— ${String(e.message).replace(/\s+/g, ' ').slice(0, 120)}`);
    }
  }
  process.exit(bad ? 1 : 0);
});
