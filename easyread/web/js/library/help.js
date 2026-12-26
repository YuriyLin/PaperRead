/* 幫助：快捷鍵、怎麼用。按 ? 開啟。 */
(function (PR) {
  "use strict";
  const dlg = PR.$("#textDlg");
  const K = (keys, what) => "<tr><td>" + (keys ? keys.split(" ").map((k) => "<kbd>" + PR.esc(k) + "</kbd>").join(" ") : '<small class="hint">' + PR.t("未設定") + "</small>") + "</td><td>" + what + "</td></tr>";

  PR.openHelp = function () {
    const k = (id, def) => (PR.keysOn ? (PR.keyOf(id) || def || "") : "");
    const pair = (id1, id2, def1, def2) => {
      const k1 = k(id1, def1), k2 = k(id2, def2);
      return [k1, k2].filter(Boolean).join(" ");
    };
    const trio = (id1, id2, id3, def1, def2, def3) => {
      const k1 = k(id1, def1), k2 = k(id2, def2), k3 = k(id3, def3);
      return [k1, k2, k3].filter(Boolean).join(" ");
    };

    const readerKeys = PR.keysOn ? (
      K(pair("next", "prev", "J", "K"), PR.t("下一段 / 上一段")) +
      K(pair("note", "question", "N", "Q"), PR.t("給目前段寫筆記 / 提問")) +
      K(k("chat", "A"), PR.t("問 AI（帶目前段）")) +
      K(k("edit", "E"), PR.t("改譯文")) +
      (PR.keyOf("redo") ? K(PR.keyOf("redo"), PR.t("讓模型重譯這段")) : "") +
      (PR.keyOf("inkToggle") ? K(PR.keyOf("inkToggle"), PR.t("切換手寫")) : "") +
      (PR.keyOf("inkEraser") ? K(PR.keyOf("inkEraser"), PR.t("切換橡皮擦")) : "") +
      K(k("mode", "B"), PR.t("單語 / 雙語")) +
      K(k("pages", "O"), PR.t("原文頁面板")) +
      K(k("notes", "M"), PR.t("筆記面板")) +
      K(k("research", "R"), PR.t("研究")) +
      K(k("toc", "T"), PR.t("目錄")) +
      K(trio("fontUp", "fontDown", "fontReset", "=", "-", "0"), PR.t("字級大 / 小 / 預設")) +
      K("1 2 3 4", PR.t("選取文字後四色劃線"))
    ) : '<tr><td colspan="2"><span class="hint">' + PR.t("快捷鍵已關閉。") + "</span></td></tr>";

    dlg.querySelector(".dialog").innerHTML =
      '<div class="help-head">' + PR.logo("hero sm") + "<div><h2>PaperRead</h2><div class=\"hint\">" + PR.t("版本 {v} · 本機執行，論文和筆記只存在你的電腦上", { v: PR.esc(PR.lib.version || "") }) + "</div></div></div>" +
      (PR.updatePanel ? PR.updatePanel() : "") +
      '<div class="help-cols"><div><h4>' + PR.t("文獻庫") + '</h4><table class="keys">' +
      K("/", PR.t("搜尋")) + (PR.keymap && PR.keymap.palette ? K(PR.keyName(PR.keymap.palette), PR.t("全域搜尋與指令面板")) : "") + K("J K", PR.t("上下移動")) + K("Enter", PR.t("開啟閱讀")) + K("S", PR.t("星標")) + K("Ctrl+V", PR.t("貼上連結直接匯入")) + K("?", PR.t("這份說明")) +
      "</table><h4>" + PR.t("匯入") + "</h4><p class=\"hint\">" + PR.t("將 PDF 拖進視窗；或輸入 arXiv 編號、DOI、論文標題、論文網頁（arXiv、OpenReview、ACL、NeurIPS、bioRxiv、PMC、期刊頁面）或 PDF 直接連結。找不到公開 PDF 時，請下載後再拖進來。長論文可以只譯正文。") + "</p>" +
      "<h4>" + PR.t("翻譯引擎") + "</h4><p class=\"hint\">" + PR.t("本機裝了 Claude Code 或 Codex 就能直接用，不用 Key；也可以用 OpenAI、Gemini、DeepSeek 等 API，或本機 Ollama。在設定裡換。") + "</p></div>" +
      '<div><h4>' + PR.t("閱讀頁") + '</h4><table class="keys">' +
      readerKeys +
      "</table></div></div>" +
      '<div class="actions"><button class="btn" data-close>' + PR.t("關閉") + "</button></div>";
    dlg.classList.add("open");
  };

  PR.on && PR.on("ui-changed", () => {
    if (dlg.classList.contains("open") && dlg.querySelector(".help-head")) PR.openHelp();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "?" || e.target.closest("input, textarea, select, [contenteditable]") || PR.$(".dialog-backdrop.open")) return;
    e.preventDefault();
    PR.openHelp();
  });
})(window.PR);
