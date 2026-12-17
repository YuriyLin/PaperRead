/* 超頁數確認：文獻庫和閱讀頁共用，確認只對這一篇、這一次任務有效。 */
(function (PR) {
  "use strict";
  const pending = new Set();
  const hasFirstPages = (job) => !Array.isArray(job.pages) || job.pages.some((n) => n <= (job.page_cap || 60));
  PR.pageCapHtml = function (job) {
    if (!job || job.state !== "confirm") return "";
    const cap = job.page_cap || 60;
    const message = job.read ? PR.t("這篇要整理 {n} 頁，超過了你設的 {cap} 頁，確認後再開始", { n: job.total, cap })
      : PR.t("這篇要譯 {n} 頁，超過了你設的 {cap} 頁，確認後再開始", { n: job.total, cap });
    return '<div class="pending page-cap" role="status"><b>' + PR.t("等你確認") + '</b><p>' + PR.esc(message) + '</p><div class="page-cap-actions">' +
      '<button class="btn sm accent" data-page-cap="all">' + (job.read ? PR.t("全部整理") : PR.t("全部翻譯")) + '</button>' +
      (hasFirstPages(job) ? '<button class="btn sm line" data-page-cap="first">' + (job.read ? PR.t("只整理前 {cap} 頁", { cap }) : PR.t("只譯前 {cap} 頁", { cap })) + '</button>' : '') +
      '<button class="btn sm" data-page-cap="skip">' + (job.read ? PR.t("先不整理") : PR.t("先不譯")) + '</button></div></div>';
  };
  PR.handlePageCap = async function (button, id, job, refresh) {
    if (!job || job.state !== "confirm" || pending.has(id)) return;
    const action = button.dataset.pageCap;
    if (!["all", "first", "skip"].includes(action)) return;
    if (action === "first" && !hasFirstPages(job)) return;
    pending.add(id);
    const buttons = button.closest(".page-cap").querySelectorAll("button");
    buttons.forEach((b) => { b.disabled = true; });
    try {
      const body = action === "skip" ? {} : { scope: action === "first" ? "range:1-" + (job.page_cap || 60) : job.scope || "all",
        read: !!job.read, model: job.model || null, target: job.target || PR.target };
      if (action === "all") body.confirmed = true;
      await PR.api("/api/p/" + id + (action === "skip" ? "/cancel" : "/translate"), { method: "POST", body });
      await refresh();
    } catch (error) { PR.toast(PR.esc(error.message)); }
    finally { pending.delete(id); buttons.forEach((b) => { b.disabled = false; }); }
  };
})(window.PR);
