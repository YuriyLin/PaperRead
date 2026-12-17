/* 手機版（匯出時選“手機版”才打進去）：只讀這一篇論文。
   介面只留 Aa 裡的原文 / 譯文 / 雙語和字號；筆記、AI 的解釋能看不能改，不帶 PDF 原頁。 */
(function (PR) {
  "use strict";
  document.body.classList.add("mobile-read");
  Object.assign(PR.features, { chat: false, edit: false, en: false, pages: false, retranslate: false });
  PR.prefs.margin = false;
  PR.ls.set("easyread-hint-seen", true);  // 首次開啟的“點段落出操作條”提示，手機版用不上

  PR.setCurrent = () => PR.hideBlockbar && PR.hideBlockbar();  // 點段落不出操作條
  /* 只讀：寫筆記、改筆記、改譯文、點劃線改色都關掉；能存下來的只有讀到哪兒 */
  const noop = () => {};
  Object.assign(PR, { startNote: noop, openNoteEditor: noop, editZh: noop, noteMarkClick: noop });
  const commit = PR.commit;
  PR.commit = (op) => { if (op.op === "progress") commit(op); };

  /* 筆記卡片只讀：只放行“展開全文” */
  document.addEventListener("click", (e) => {
    const t = e.target.closest && e.target.closest(".card [data-a], .card [data-k], .card [data-color]");
    if (t && t.dataset.a !== "more") { e.stopPropagation(); e.preventDefault(); }
  }, true);

  /* 字號：手機上滑桿難拖，用 − 數字 + */
  const FS_MIN = 13, FS_MAX = 28;
  const setFs = (v) => { v = Math.round(+v); if (v >= FS_MIN && v <= FS_MAX) PR.setPref("fs", v, true); PR.$("#settings [data-fs-input]").value = PR.prefs.fs; };
  PR.renderSettings = function () {
    PR.$("#settings").innerHTML =
      '<div class="row view-row-narrow">' + PR.viewSegHtml(false) + "</div>" +
      '<div class="row fs-row"><span>' + PR.t("字號") + '</span><button class="btn" data-fs="-1" aria-label="' + PR.t("字號變小") + '">−</button>' +
      '<input type="number" inputmode="numeric" min="' + FS_MIN + '" max="' + FS_MAX + '" value="' + PR.prefs.fs + '" data-fs-input aria-label="' + PR.t("字號") + '">' +
      '<button class="btn" data-fs="1" aria-label="' + PR.t("字號變大") + '">+</button></div>';
  };
  PR.$("#settings").addEventListener("click", (e) => {
    const b = e.target.closest("[data-fs]");
    if (b) setFs(Math.min(FS_MAX, Math.max(FS_MIN, PR.prefs.fs + +b.dataset.fs)));
  });
  PR.$("#settings").addEventListener("change", (e) => { if (e.target.matches("[data-fs-input]")) setFs(e.target.value); });

  /* 頂欄：往下讀時收起，往上劃時出來 */
  let lastY = scrollY;
  window.addEventListener("scroll", () => {
    const y = scrollY, bar = PR.$("#bar");
    if (Math.abs(y - lastY) < 8) return;
    const hide = y > lastY && y > 80 && !PR.$("#settings").classList.contains("open");
    bar.classList.toggle("bar-hidden", hide);
    lastY = y;
  }, { passive: true });
})(window.PR);
