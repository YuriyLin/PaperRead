/* 成批匯入：從 Zotero 遷移、匯入整個資料夾。選來源 → 看一眼有多少 → 開始 → 看進度 → 結果。
   後端在背景一條條匯入（easyread/bulk/），這裡每秒問一次進度；關掉對話方塊照樣進行，再開啟接著看進度。
   入口：匯入對話方塊裡的「從 Zotero 遷移整個文獻庫」「匯入整個資料夾」。 */
(function (PR) {
  "use strict";
  const L = PR.lib;
  const dlg = PR.$("#bulkDlg"), box = dlg.querySelector(".dialog");
  const s = { source: "zotero", step: "pick", candidates: [], path: "", base: "", scan: null, status: null, tags: true, fetch: false, link: false, quick: false, busy: false, sync: false };
  const ASK_ABOVE = 20;  // a sync that would write more quick looks than this shows the number first
  let pollT = null;

  const esc = PR.esc;
  const icon = (name, cls) => (PR.icon ? PR.icon(name, cls) : "");
  const titleHtml = (t) => (PR.titleHtml ? PR.titleHtml(t) : esc(t));
  const zotero = () => s.source === "zotero";
  const close = () => { dlg.classList.remove("open"); clearTimeout(pollT); };
  const list = (rows) => '<ul class="zt-list">' + rows.map((r) => "<li><b>" + titleHtml(r.title) + "</b>" + (r.why ? "<small>" + esc(r.why) + "</small>" : "") + "</li>").join("") + "</ul>";
  const more = (label, rows) => (rows && rows.length ? '<details class="zt-more"><summary>' + label + "</summary>" + list(rows) + "</details>" : "");
  const stat = (n, label) => '<div class="zt-stat"><b>' + n + "</b><span>" + label + "</span></div>";
  const title = () => '<h2 class="zt-title">' + (s.sync ? icon("sync", "sm") + PR.t("同步 Zotero") : zotero() ? icon("upload", "sm") + PR.t("從 Zotero 遷移") : icon("folder", "sm") + PR.t("匯入整個資料夾")) + "</h2>";

  /* Off until chosen: a Zotero library can hold hundreds of papers, and every quick look uses the model */
  const quickOpt = () => (L.engine === "none" ? "" : '<label class="zt-opt"><input type="checkbox" data-zo="quick"' + (s.quick ? " checked" : "") + ">" + PR.t("為新匯入的論文產生速覽") + "</label>" +
    '<p class="hint">' + PR.t("每篇只讀前 2 頁，會使用少量模型額度。已在庫裡的論文不會處理，可到「批次操作」產生。") + "</p>");

  function pickHtml() {
    const lead = s.sync
      ? PR.t("只匯入尚未存在的 PDF，不會修改 Zotero；已刪除的論文會先詢問。")
      : PR.t("將 Zotero 裡的論文 PDF、分類、標籤與詮釋資料（標題、作者、年份、期刊、DOI、摘要）匯入 PaperRead。僅讀取 Zotero 資料，不會改動原內容。");
    return '<p class="zt-lead">' + lead + "</p>" +
      (s.candidates.length ? '<div class="zt-paths">' + s.candidates.map((c) => '<label class="zt-path"><input type="radio" name="ztPath" value="' + esc(c.path) + '"' + (c.path === s.path ? " checked" : "") + "><span>" + esc(c.path) + "</span></label>").join("") + "</div>"
        : '<p class="hint">' + PR.t("找不到 Zotero 的資料夾。在 Zotero 的 設定 → 進階 → 檔案與資料夾 裡能看見「資料儲存位置」，請選擇該資料夾。") + "</p>") +
      '<button class="linkish zt-pick-link" data-z="other">' + icon("folder", "sm") + PR.t("選擇其他資料夾…") + "</button>" +
      (s.sync ? '<div class="zt-sync-box"><label class="field"><span>' + PR.t("連結附件根目錄（選填）") + '</span><div class="inline"><input class="input" id="zoteroBase" value="' + esc(s.base) + '"><button class="btn zt-icon-btn" type="button" data-z="base" title="' + esc(PR.t("選擇附件目錄")) + '" aria-label="' + esc(PR.t("選擇附件目錄")) + '">' + icon("folder", "sm") + "</button></div></label></div>" + quickOpt() : "") +
      '<div class="actions"><button class="btn" data-z="close">' + PR.t("取消") + '</button><button class="btn accent" data-z="scan"' + (s.path && !s.busy ? "" : " disabled") + ">" + (s.busy ? '<span class="spin"></span> ' + PR.t("正在讀取") : (s.sync ? icon("sync", "sm") + PR.t("下一步") : PR.t("下一步"))) + "</button></div>";
  }
  function scanHtml() {
    const c = s.scan;
    let h = '<p class="zt-src">' + esc(c.path) + "</p>";
    if (zotero()) {
      h += (c.from_backup ? '<p class="zt-warn">' + PR.t("Zotero 正在使用資料庫，本次讀取的是 Zotero 的自動備份，最近幾天的變更可能未包含在內。若需最新資料，請先關閉 Zotero 再按「上一步」重新讀取。") + "</p>" : "") +
        '<div class="zt-stats">' + stat(c.with_pdf, PR.t("篇有 PDF，將會匯入")) + stat(c.collections, PR.t("個分類")) + stat(c.tags, PR.t("個標籤")) + "</div>" +
        (c.no_pdf ? '<p class="hint">' + PR.t("另有 {n} 筆無 PDF（僅有書目或找不到檔案），預設略過。", { n: c.no_pdf }) + "</p>" + more(PR.t("檢視明細"), c.missing) : "") +
        '<label class="zt-opt"><input type="checkbox" data-zo="tags"' + (s.tags ? " checked" : "") + ">" + PR.t("將 Zotero 的標籤也建立為分類（置於「Zotero 標籤」下方）") + "</label>" +
        (c.fetchable ? '<label class="zt-opt"><input type="checkbox" data-zo="fetch"' + (s.fetch ? " checked" : "") + (s.link ? " disabled" : "") + ">" + PR.t("沒有 PDF 的 {n} 筆具備 DOI 或 arXiv 編號，由網路下載 PDF（速度較慢，部分可能無法下載）", { n: c.fetchable }) + "</label>" : "") +
        '<p class="hint">' + PR.t("匯入後不會自動翻譯，僅準備原頁面；想閱讀時再進行翻譯。遷移可重複執行，已匯入者僅補充分類，不會重複建立。") + "</p>";
    } else {
      h += '<div class="zt-stats">' + stat(c.with_pdf, PR.t("個 PDF，將會匯入")) + stat(c.collections, PR.t("個資料夾，將轉為分類")) + "</div>" +
        '<p class="hint">' + PR.t("資料夾層級即為分類層級：所選資料夾為最外層，其子資料夾轉為子分類。同一個 PDF 若存在於多個資料夾，僅匯入一篇，各分類皆會納入。") + "</p>" +
        '<p class="hint">' + PR.t("匯入後不會自動翻譯，僅準備原頁面；想閱讀時再進行翻譯。可重複匯入同一資料夾，已匯入者僅補充分類，不會重複建立。") + "</p>";
    }
    h += '<label class="zt-opt"><input type="checkbox" data-zo="link"' + (s.link ? " checked" : "") + ">" + PR.t("連結本機 PDF，不複製原檔案") + "</label>" +
      '<p class="hint">' + PR.t("連結僅在能存取原路徑的電腦上使用。請保留原 PDF；既有論文保留原有的儲存方式、筆記與進度。") + "</p>";
    h += quickOpt();
    const can = c.with_pdf || (!s.link && s.fetch && c.fetchable);
    return h + '<div class="actions"><button class="btn" data-z="back">' + (zotero() ? PR.t("上一步") : PR.t("更換資料夾")) + '</button><button class="btn accent" data-z="start"' + (s.busy || !can ? " disabled" : "") + ">" + (zotero() ? PR.t("開始遷移") : PR.t("開始匯入")) + "</button></div>";
  }
  function runHtml() {
    const st = s.status || {};
    const running = st.state === "running";
    const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
    return (st.sync && st.from_backup ? '<p class="zt-warn">' + PR.t("目前使用 Zotero 備份，資料可能不是最新。") + '</p>' : '') + (running ? '<div class="zt-bar"><i style="width:' + pct + '%"></i></div><p class="zt-now">' + PR.t("{done}/{total}：{title}", { done: st.done, total: st.total, title: esc(st.message || "") }) + "</p>"
      : '<p class="zt-done">' + esc(st.state === "error" ? PR.t("遷移失敗：{msg}", { msg: st.message }) : st.state === "stopped" ? PR.t("已停止，已匯入的論文保留。") : st.sync ? PR.t("同步完成。") : zotero() ? PR.t("遷移完成。") : PR.t("匯入完成。")) + "</p>") +
      '<div class="zt-stats">' + stat(st.imported || 0, PR.t("篇新匯入")) + stat(st.existing || 0, st.sync ? PR.t("篇已存在，略過") : PR.t("篇原本已在庫中，已補充分類")) +
      (zotero() ? stat((st.skipped || []).length, st.sync ? PR.t("篇已略過") : PR.t("筆沒有 PDF，已略過")) : "") + stat((st.failed || []).length, PR.t("筆未匯入")) + "</div>" +
      (st.overview && st.imported ? '<p class="hint">' + PR.t("新匯入的論文會依序產生速覽，可在文獻庫清單查看進度。") + "</p>" : "") +
      more(PR.t("未匯入的項目"), st.failed) + more(PR.t("已略過的項目"), st.skipped) +
      (running ? '<p class="hint">' + PR.t("可關閉此視窗，遷移會在背景繼續執行。") + "</p>" : "") +
      '<div class="actions">' + (running ? '<button class="btn" data-z="stop">' + PR.t("停止") + '</button><button class="btn accent" data-z="close">' + PR.t("背景繼續") + "</button>"
        : (st.sync ? '<button class="btn" data-z="change-path">' + PR.t("更換資料夾") + '</button>' : '') + '<button class="btn accent" data-z="finish">' + PR.t("完成") + "</button>") + "</div>";
  }
  function render() {
    const deleted = (s.scan && s.scan.deleted) || [];
    const review = () => '<p class="zt-src">' + esc(s.path) + '</p>' +
      (s.scan.from_backup ? '<p class="zt-warn">' + PR.t("目前使用 Zotero 備份，資料可能不是最新。") + '</p>' : '') +
      (deleted.length ? '<p>' + PR.t("以下論文曾從 PaperRead 刪除。勾選要重新匯入的項目，其餘會略過。") + '</p>' +
      '<div class="zt-list">' + deleted.map(x => '<label class="zt-path"><input type="checkbox" data-sync-id="' + esc(x.sha256) + '"> <span>' + titleHtml(x.title) + '</span></label>').join('') + '</div>' : '') +
      (s.scan.new ? '<p>' + PR.t("這次有 {n} 篇新論文會匯入。", { n: s.scan.new }) + '</p>' : '') + quickOpt() +
      '<div class="actions"><button class="btn" data-z="change-path">' + PR.t("更換資料夾") + '</button><button class="btn" data-z="close">' + PR.t("取消") + '</button><button class="btn accent" data-z="sync-start">' + icon("sync", "sm") + PR.t("開始同步") + "</button></div>";
    box.innerHTML = title() + (s.step === "pick" ? pickHtml() : s.step === "scan" ? scanHtml() : s.step === "review" ? review() : runHtml());
  }

  async function poll() {
    clearTimeout(pollT);
    try { s.status = await PR.api("/api/migrate/status"); } catch (e) { return; }
    if (s.status.source) s.source = s.status.source;
    s.sync = !!s.status.sync;
    if (dlg.classList.contains("open")) render();
    if (s.status.state === "running") { pollT = setTimeout(poll, 1000); if (s.status.done % 5 === 0) L.load(); }
    else afterRun();
  }
  /* 做完：分類順序在後端寫進了 prefs，重新拿一次；清單也重新整理 */
  async function afterRun() {
    try { L.useServerSide(await PR.loadPrefs()); } catch (e) { /* 拿不到就用論文上的分類 */ }
    L.load();
  }
  /* 已經有一批在跑：不管從哪個入口開啟，都先看它的進度 */
  async function resume() {
    try { s.status = await PR.api("/api/migrate/status"); } catch (e) { s.status = null; }
    if (!s.status || s.status.state !== "running") return false;
    s.sync = !!s.status.sync;
    s.step = "run"; dlg.classList.add("open"); poll();
    return true;
  }

  PR.openZotero = async function (sync = false) {
    if (await resume()) return;
    Object.assign(s, { source: "zotero", step: "pick", scan: null, busy: false, path: "", base: "", quick: false, sync });
    dlg.classList.add("open");
    render();
    if (sync) try { s.quick = (await PR.api("/api/zotero/sync-config")).config?.overview === true; } catch (e) { /* keep it off */ }
    try { s.candidates = (await PR.api("/api/zotero/detect")).candidates || []; } catch (e) { s.candidates = []; }
    if (s.candidates.length) { s.path = s.candidates[0].path; s.base = s.candidates[0].base || ""; }
    render();
  };
  PR.openZoteroSync = async function () {
    if (await resume()) return;
    try {
      const config = (await PR.api("/api/zotero/sync-config")).config || {};
      if (!config.path) return PR.openZotero(true);
      Object.assign(s, { source: "zotero", step: "pick", path: config.path, base: config.base || "", tags: config.tags !== false, quick: config.overview === true, sync: true, busy: false });
      dlg.classList.add("open");
      await syncPreview();
    } catch (e) { PR.toast(PR.t("無法讀取：{msg}", { msg: e.message })); }
  };
  PR.openFolderImport = async function () {
    if (await resume()) return;
    const p = await PR.pickFolder({ title: PR.t("選擇要匯入的資料夾") });
    if (!p) return;
    Object.assign(s, { source: "folder", path: p, scan: null, busy: false, fetch: false, quick: false, sync: false });
    scan();
  };

  async function scan() {
    if (s.sync) {
      return syncPreview();
    }
    s.busy = true; render();
    try {
      s.scan = await PR.api("/api/migrate/scan", { method: "POST", body: { source: s.source, path: s.path } });
      s.step = "scan"; dlg.classList.add("open");
    } catch (e) { PR.toast(PR.t("無法讀取：{msg}", { msg: esc(e.message) }), null, 8000); }
    s.busy = false; render();
  }
  async function syncPreview() {
    s.busy = true; render();
    try {
      s.scan = await PR.api("/api/zotero/sync-preview", { method: "POST", body: { path: s.path, base: s.base, tags: s.tags, overview: s.quick } });
      if ((s.scan.deleted || []).length || (s.quick && L.engine !== "none" && s.scan.new > ASK_ABOVE)) { s.step = "review"; render(); }
      else await syncStart([]);
    } catch (e) { PR.toast(PR.t("無法讀取：{msg}", { msg: e.message }), null, 8000); }
    finally { s.busy = false; if (s.step === "pick") render(); }
  }
  async function syncStart(selected) {
    try {
      s.status = await PR.api("/api/zotero/sync", { method: "POST", body: { path: s.path, base: s.base, tags: s.tags, overview: s.quick, selected, library_token: s.scan.library_token } });
      s.step = "run"; poll();
    } catch (e) { PR.toast(PR.t("無法啟動：{msg}", { msg: e.message }), null, 8000); }
  }
  async function start() {
    s.busy = true; render();
    try {
      s.status = await PR.api("/api/migrate/start", { method: "POST", body: { source: s.source, path: s.path, tags: s.tags, fetch: s.fetch, link: s.link, overview: s.quick } });
      s.step = "run"; poll();
    } catch (e) { PR.toast(PR.t("無法啟動：{msg}", { msg: esc(e.message) }), null, 8000); }
    s.busy = false; render();
  }

  dlg.addEventListener("click", async (e) => {
    if (e.target === dlg) return close();
    const b = e.target.closest("[data-z]");
    if (!b || b.disabled) return;
    const act = b.dataset.z;
    if (act === "close") close();
    if (act === "finish") { close(); s.step = "pick"; }
    if (act === "back") { if (zotero()) { s.step = "pick"; render(); } else { close(); PR.openFolderImport(); } }
    if (act === "change-path") PR.openZotero(true);
    if (act === "scan") scan();
    if (act === "start") start();
    if (act === "sync-start") { b.disabled = true; await syncStart([...box.querySelectorAll('[data-sync-id]:checked')].map(el => el.dataset.syncId)); b.disabled = false; }
    if (act === "stop") { await PR.api("/api/migrate/stop", { method: "POST", body: {} }).catch(() => {}); poll(); }
    if (act === "other" || act === "base") {
      if (b.disabled) return;
      const prev = b.innerHTML;
      b.disabled = true;
      b.innerHTML = act === "other" ? '<span class="spin"></span> ' + prev : '<span class="spin"></span>';
      try {
        if (act === "other") {
          const p = await PR.pickFolder({ title: PR.t("選擇 Zotero 的資料夾"), body: PR.t("Zotero 的 設定 → 進階 → 檔案與資料夾 標示「資料儲存位置」，即存放 zotero.sqlite 的資料夾。") });
          if (p) { if (!s.candidates.some((c) => c.path === p)) s.candidates.push({ path: p }); s.path = p; s.base = s.candidates.find(c => c.path === p)?.base || ""; render(); }
        } else {
          const p = await PR.pickFolder({ title: PR.t("選擇附件目錄") });
          if (p) { s.base = p; render(); }
        }
      } finally { if (b.isConnected) { b.disabled = false; b.innerHTML = prev; } }
    }
  });
  dlg.addEventListener("change", (e) => {
    if (e.target.name === "ztPath") { s.path = e.target.value; s.base = s.candidates.find(c => c.path === s.path)?.base || ""; render(); }
    if (e.target.dataset.zo) { s[e.target.dataset.zo] = e.target.checked; if (s.link) s.fetch = false; const checked = [...box.querySelectorAll("[data-sync-id]:checked")].map((el) => el.dataset.syncId); render(); box.querySelectorAll("[data-sync-id]").forEach((el) => { el.checked = checked.includes(el.dataset.syncId); }); box.querySelector('[data-zo="' + e.target.dataset.zo + '"]')?.focus(); }
  });
  dlg.addEventListener("input", (e) => { if (e.target.id === "zoteroBase") s.base = e.target.value; });
  dlg.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
})(window.PR);
