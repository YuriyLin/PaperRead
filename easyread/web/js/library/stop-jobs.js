/* 一鍵停止翻譯：表頭的「停止翻譯」按鈕（有論文在用模型時才出現），批次操作裡的「停止翻譯」也走這裡。
   只停用模型的部分（翻譯、整理原文、等確認頁數的），已譯的保留；原頁還沒渲染的照常渲染。 */
(function (PR) {
  "use strict";
  const L = PR.lib;
  const btn = PR.$("#stopAllBtn");

  // 正在或等著用模型的論文；只渲染原頁的（type 為 prepare）不算
  L.modelBusy = (i) => !!(i.job && ["queued", "running", "confirm"].includes(i.job.state) && i.job.type !== "prepare");

  PR.stopJobs = async function (items, at) {
    const its = items.filter(L.modelBusy);
    if (!its.length) return PR.toast(PR.t("所選的論文沒有在翻譯中"));
    if (!(await PR.confirm({ title: PR.t("停止 {n} 篇的翻譯？", { n: its.length }), body: PR.t("已翻譯的部分會保留，之後可繼續翻譯；尚未產生的原頁影像仍會繼續產生。"), ok: PR.t("停止"), danger: true, at }))) return;
    try {
      const r = await PR.api("/api/jobs/stop", { method: "POST", body: { ids: its.map((i) => i.id) } });
      PR.toast(PR.t("已停止 {n} 篇", { n: r.stopped }));
    } catch (e) { PR.toast(PR.t("停止失敗：{msg}", { msg: PR.esc(e.message) })); }
    L.load();
  };

  PR.renderStopAll = function () {
    const n = L.items.filter(L.modelBusy).length;
    btn.hidden = !n || L.picking;
    btn.innerHTML = PR.icon("stop", "sm") + PR.t("停止翻譯（{n}）", { n });
  };
  btn.title = PR.t("停止所有論文的翻譯與原文整理，已翻譯的部分保留");
  btn.onclick = () => PR.stopJobs(L.items, btn);
})(window.PR);
