/* 頂欄語言捷徑：在目前中文介面與英文介面之間切換。
   “跟隨系統”在設定 → 閱讀 → 介面語言裡選。離線單一文件版沒有服務儲存設定，不顯示。 */
(function (PR) {
  "use strict";
  const btn = PR.$("#langBtn");
  if (!btn) return;
  if (location.protocol === "file:") { btn.hidden = true; return; }
  btn.textContent = PR.lang === "en" ? "繁中" : "EN";  // i18n-ok 按鈕上顯示切換後的介面語言
  btn.title = PR.t("切換到英文介面");
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await PR.api("/api/prefs", { method: "POST", body: { ui: { lang: PR.lang === "en" ? "zh-TW" : "en" } } });
      try { if (PR.lib && PR.lib.lastData) sessionStorage.setItem("easyread-lib-snap", JSON.stringify({ t: Date.now(), d: PR.lib.lastData })); } catch (e) { /* 存不下就普通刷新 */ }
      const topWin = (window.parent && window.parent !== window && window.parent.easyreadTabs) ? window.parent : window;
      topWin.location.replace(topWin.location.href.split("#")[0]);  // 不用 reload：普通跳轉才有淡入淡出（library.css 的 @view-transition）
    } catch (e) {
      btn.disabled = false;
      PR.toast(PR.t("儲存失敗：{msg}", { msg: PR.esc(e.message) }));
    }
  };
})(window.PR);
