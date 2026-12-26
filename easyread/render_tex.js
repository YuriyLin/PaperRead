// 用與閱讀頁同一份 KaTeX 批次預渲染 LaTeX 公式為靜態 HTML
// 命令列引數：process.argv[2] 為 katex.min.js 的絕對路徑
// 輸入（stdin）：JSON 陣列，格式為 [{"key": "D0", "tex": "...", "display": true}, ...]
// 輸出（stdout）：JSON 物件，格式為 {"D0": "<span class=\"katex-display\">...</span>", ...}
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const katex = require(path.resolve(process.argv[2]));

// The reading page repairs \text{…_…} before drawing (PR.fixTex in markup.js). Use the same rule here.
const markup = { window: { PR: {} } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "web/js/common/markup.js"), "utf8"), markup);
const fixTex = markup.window.PR.fixTex;

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
});
process.stdin.on("end", () => {
  let items = [];
  try {
    items = JSON.parse(input || "[]");
  } catch (e) {
    process.stderr.write("Invalid JSON input: " + e.message + "\n");
    process.exit(1);
  }

  const result = {};
  for (const item of items) {
    if (!item || typeof item.tex !== "string") continue;
    const key = item.key || ((item.display ? "D" : "I") + item.tex);
    try {
      const draw = (source, throwOnError) => katex.renderToString(source, {
        displayMode: !!item.display,
        throwOnError,
        strict: "ignore",
        trust: false,
      });
      try {
        result[key] = draw(item.tex, true);
      } catch (e) {
        try { result[key] = draw(fixTex(item.tex), true); } catch (e2) { result[key] = draw(item.tex, false); }
      }
    } catch (e) {
      const esc = item.tex
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
      result[key] = '<code class="tex-fallback">' + esc + "</code>";
    }
  }

  process.stdout.write(JSON.stringify(result));
});
