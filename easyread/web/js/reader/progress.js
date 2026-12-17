/* 閱讀位置：記住讀到哪兒，下次開啟回到那兒。
   - 記視口上部那條線穿過的塊 + 線在塊裡的位置；塊不在了退回用全文比例。
   - 滾動中每兩秒記一次，離開頁面、退出軟體前再補記一次。
   - 開啟就直接回到那兒（落位期間先不顯示正文，見 anchor）。 */
(function (PR) {
  "use strict";
  const S = PR.state;
  const EVERY = 2000;  // 滾動中最多兩秒記一次
  const REVEAL = 1200;  // 字型沒排好時最多藏這麼久
  const SETTLE = [900, 2200, 4000];  // 字型、圖片、圖注陸續排進來，各對一次

  const maxScroll = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);

  /* 現在讀到哪兒，寫成一條 progress 操作 */
  PR.progressOp = function () {
    const block = PR.readingBlock();
    const el = document.getElementById("b-" + block);
    const box = el ? el.getBoundingClientRect() : null;
    const off = box && box.height > 0 ? (PR.readingLine() - box.top) / box.height : 0;
    const max = maxScroll();
    return {
      op: "progress", block,
      off: Math.round(Math.min(1, Math.max(0, off)) * 100) / 100,
      ratio: max > 0 ? Math.round((scrollY / max) * 100) / 100 : 0,
    };
  };

  function save() {
    if (!watching || landing) return;  // 位置沒對準之前不記
    const op = PR.progressOp(), was = S.reader.progress || {};
    if (op.block === was.block && Math.abs((was.ratio || 0) - op.ratio) <= 0.02 && Math.abs((was.off || 0) - op.off) <= 0.05) return;
    PR.commit(op);
  }

  let watching = false, landing = false;
  /* 位置定了才開始記（main.js 啟動流程末尾調它） */
  PR.watchProgress = () => { watching = true; };

  PR.saveProgress = PR.throttle(save, EVERY);
  PR.captureProgress = save;
  /* 離開頁面、退出軟體前補記一次並立刻發出去 */
  PR.flushProgress = function (opts) {
    save();
    return PR.flushPending ? PR.flushPending(opts) : Promise.resolve();
  };
  window.addEventListener("pagehide", () => PR.flushProgress({ leaving: true }));

  /* 記下的位置換算成 scrollTop：以塊為準，沒有 off 就按塊頂對線 */
  function target(p) {
    const el = p.block && document.getElementById("b-" + p.block);
    if (el) {
      const box = el.getBoundingClientRect();
      if (box.height > 0) return Math.max(0, Math.round(scrollY + box.top + box.height * (p.off ?? 0) - PR.readingLine()));
    }
    return p.ratio != null ? Math.round(maxScroll() * p.ratio) : null;
  }

  /* 上次讀到哪兒；back：已經回來了，還是隻問一句要不要去 */
  function lastRead(p, back) {
    let h = null;
    for (const x of S.paper.blocks || []) { if (x.type === "heading") h = x; if (x.id === p.block) break; }
    const b = PR.blockById[p.block];
    if (h) {
      const sec = (h.num ? h.num + " " : "") + PR.plain(PR.textFor(h.id));
      return back ? PR.t("已回到上次讀到「{sec}」", { sec }) : PR.t("上次讀到「{sec}」", { sec });
    }
    if (b) return back ? PR.t("已回到上次讀到第 {page} 頁", { page: b.page }) : PR.t("上次讀到第 {page} 頁", { page: b.page });
    return PR.t("已回到上次讀到的地方");
  }

  PR.restoreProgress = function () {
    const p = S.reader.progress || {};
    if (scrollY > 50) return false;  // 瀏覽器恢復過滾動位置，或者使用者已經動了
    const at = target(p);
    if (at == null) return false;
    /* 單檔案版沒有服務，位置只在本機瀏覽器裡：照舊問一句 */
    if (PR.store.mode !== "server") {
      if (!PR.blockById[p.block]) return false;
      PR.toast(lastRead(p, false), { label: PR.t("接著讀"), fn: () => window.scrollTo({ top: at, behavior: "smooth" }) }, 8000);
      return true;
    }
    if (at <= 0) return false;  // 上次就停在最上面，不用回，也不用說
    anchor(p, at);
    PR.toast(lastRead(p, true), { label: PR.t("回到頂部"), fn: () => window.scrollTo({ top: 0, behavior: "smooth" }) }, 8000);
    return true;
  };

  // A citation return uses the exact spot captured by that particular visit,
  // even if this paper's ordinary reading progress changed in another tab.
  PR.restoreCitationProgress = function (p) {
    const at = target(p);
    if (at == null) return false;
    anchor(p, at);
    return true;
  };

  /* 落位，並在版面排好前跟住它；沒對準之前先不顯示正文（露出來又被擠走） */
  function anchor(p, at) {
    const paper = PR.$("#paper");
    const userInput = ["wheel", "touchstart", "keydown", "mousedown"];
    let stopped = false, shown = false;
    landing = true;
    const show = () => {
      if (shown) return;
      shown = true;
      landing = false;  // 對準了，從這裡才開始記
      if (paper) paper.classList.remove("landing");
      if (PR.layoutMargin) PR.layoutMargin({ instant: true });
    };
    const stop = () => { stopped = true; show(); };  // 使用者自己動了：別跟了，也別藏著
    const land = () => {
      if (stopped) return;
      const to = target(p);
      if (to != null && to > 0 && Math.abs(to - scrollY) > 2) window.scrollTo({ top: to, behavior: "auto" });
    };
    if (paper) paper.classList.add("landing");
    window.scrollTo({ top: at, behavior: "auto" });
    userInput.forEach((n) => window.addEventListener(n, stop, { passive: true }));
    Promise.race([document.fonts ? document.fonts.ready : null, new Promise((r) => setTimeout(r, REVEAL))])
      .then(() => { land(); show(); });
    SETTLE.forEach((ms, i) => setTimeout(() => {
      land();
      if (i === SETTLE.length - 1) userInput.forEach((n) => window.removeEventListener(n, stop));
    }, ms));
  }
})(window.PR);
