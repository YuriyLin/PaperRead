/* 文獻庫右側詳情：後設資料編輯、分類、狀態、翻譯任務、引用、刪除。 */
(function (PR) {
  "use strict";
  const L = PR.lib;

  async function copy(text, what) {
    try { await navigator.clipboard.writeText(text); PR.toast(PR.t("已複製{what}", { what })); }
    catch (e) { PR.toast(PR.t("無法複製，請手動選取文字。")); }
  }


  /* 標題可以直接改；哪個在上面看 PR.titles（英文介面看中文譯文時英文原標題在上） */
  function titleFields(i) {
    const field = (cls, key, value, lang) => '<div class="' + cls + '" contenteditable="plaintext-only" data-meta="' + key + '" data-title-source="' + PR.esc(value || "") + '" lang="' + lang + '" spellcheck="false">' + (PR.titleHtml ? PR.titleHtml(value || "") : PR.esc(value || "")) + "</div>";
    const tr = field("%c", "title_zh", i.title_zh, i.target || "zh");
    const en = field("%c", "title_en", i.title_en, "en");
    return PR.titles(i).main === i.title_zh && i.title_zh ? tr.replace("%c", "title-main") + en.replace("%c", "title-sub") : en.replace("%c", "title-main") + tr.replace("%c", "title-sub");
  }

  function jobHtml(i) {
    const j = i.job || {};
    if (j.state === "confirm") return PR.pageCapHtml(j);
    const running = ["queued", "running"].includes(j.state);
    const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
    let h = '<div class="jobbox">';
    if (running) {
      const msg = PR.formatJobMessage ? PR.formatJobMessage(j) : (j.message || PR.t("處理中"));
      h += '<div><span class="spin"></span> ' + PR.esc(msg) + (j.total ? PR.t("（{done}/{total} 頁）", { done: j.done, total: j.total }) : "") + "</div>" +
        (PR.usageShort(j.usage) ? '<div class="hint">' + PR.esc(PR.usageShort(j.usage)) + "</div>" : "") +
        '<div class="bar"><i style="width:' + pct + '%"></i></div><div class="row2"><button class="btn sm line" data-d="cancel">' + PR.t("取消") + "</button>" +
        '<button class="btn sm" data-d="read">' + PR.t("邊譯邊讀") + "</button></div>";
    } else {
      const full = i.pages && i.done_pages >= i.pages;
      const en = i.en_pages || 0, read = en > 0 || j.read;  // 只讀原文：整理成英文塊，沒翻譯
      h += read ? "<div>" + PR.t("英文原文：{done} / {total} 頁", { done: i.done_pages, total: i.pages }) + (full ? PR.t(" · 全文") : "") + (i.done_pages - en ? PR.t(" · 其中 {n} 頁已譯", { n: i.done_pages - en }) : "") + "</div>"
        : "<div>" + PR.t("譯文：{s}", { s: i.pages ? PR.t("{done} / {total} 頁", { done: i.done_pages, total: i.pages }) : PR.t("尚未處理") }) + (full ? PR.t(" · 全文") : "") + "</div>";
      const failed = Object.keys(j.failed || {}).map(Number).sort((a, b) => a - b);
      const boundary = new Set(j.boundary_failed || []);
      const errMsg = j.error || (j.message ? (PR.formatJobMessage ? PR.formatJobMessage(j.message) : j.message) : "");
      if (j.state === "error") h += '<div class="err">' + (j.read ? PR.t("上次整理原文出錯：") : PR.t("上次翻譯出錯：")) + PR.esc(errMsg) + "</div>";
      if (j.read && j.state === "error") h += '<p class="hint">' + PR.t("整理原文需要可用模型。請檢查模型設定後重試；重試使用目前翻譯模型，已整理的內容會保留。") + '</p><button class="btn sm line" data-d="model-settings">' + PR.t("模型設定") + "</button>";
      h += PR.usageCard(j.usage, j.usage_total);
      if (j.state === "partial" && failed.length) {
        const byReason = new Map();
        const fallback = failed.every((n) => !j.failed[n]) ? j.error : "";
        for (const n of failed) {
          const reason = j.failed[n] || fallback || "";
          if (boundary.has(n)) {
            h += '<div class="err">' + PR.t("第 {n} 頁正文已儲存，跨頁句待補", { n }) + " · " + PR.esc(reason) + "</div>";
            continue;
          }
          if (!byReason.has(reason)) byReason.set(reason, []);
          byReason.get(reason).push(n);
        }
        for (const [reason, ns] of byReason) {
          h += '<div class="err">' + (j.read ? PR.t("第 {pages} 頁整理失敗：", { pages: PR.esc(pageList(ns)) }) : PR.t("第 {pages} 頁翻譯失敗：", { pages: PR.esc(pageList(ns)) })) + PR.esc(reason) + "</div>";
        }
      }
      h += '<div class="row2" style="margin-top:8px">' +
        (i.pending_boundaries && j.state !== "partial" ? '<button class="btn sm accent" data-d="retry-boundaries">' + PR.t("只補跨頁句") + "</button>" : "") +
        (j.state === "partial" && failed.length ? '<button class="btn sm accent" data-d="retry-failed">' + (boundary.size === failed.length ? PR.t("只補跨頁句") : boundary.size ? PR.t("重試未完成的部分") : PR.t("重試這 {n} 頁", { n: failed.length })) + "</button>" : "") +
        (en ? '<button class="btn sm accent" data-d="translate-en">' + PR.t("翻譯成{lang}", { lang: PR.targetName(PR.target) }) + "</button>" : "") +
        (!full && !(j.state === "partial" && failed.length) ? '<button class="btn sm ' + (en ? "line" : "accent") + '" data-d="' + (read ? "read-rest" : "translate") + '">' + (read ? (j.state === "error" ? PR.t("重試整理原文") : PR.t("繼續整理剩下的頁")) : i.done_pages ? PR.t("繼續翻譯剩下的頁") : PR.t("開始翻譯")) + "</button>" : "") +
        (!full && j.state === "partial" && failed.length && i.pages - i.done_pages > failed.length ? '<button class="btn sm line" data-d="' + (read ? "read-rest" : "translate") + '">' + (read ? PR.t("繼續整理剩下的頁") : PR.t("繼續翻譯剩下的頁")) + "</button>" : "") +
        (!full && i.todo ? '<button class="btn sm line" data-d="pick-pages">' + PR.t("選頁翻譯…") + "</button>" : "") +
        (i.done_pages > 0 && i.pages > 0 ? '<button class="btn sm line" data-d="retranslate-pages">' + PR.t("重譯指定頁…") + "</button>" : "") +
        (j.state ? '<button class="btn sm" data-d="log">' + PR.icon("log", "sm") + PR.t("翻譯記錄") + "</button>" : "") + "</div>" +
        (L.engine === "none" ? '<div class="hint" style="margin-top:6px">' + PR.t("目前未啟用翻譯模型，請至「設定」選擇一個模型。") + "</div>" : "");
    }
    return h + "</div>";
  }

  /* 速覽：只讀前幾頁，幫忙決定要不要翻譯全文。還沒翻譯時才提議，產生過的一直留著 */
  const LOOK = [["problem", PR.t("想解決的問題")], ["approach", PR.t("怎麼做")], ["finding", PR.t("主要結果")], ["audience", PR.t("適合誰讀")]];
  function overviewHtml(i) {
    const o = i.overview, j = (L.overviewJobs || {})[i.id] || {};
    const running = ["queued", "running"].includes(j.state);
    const preparing = !i.pages && i.job && ["queued", "running"].includes(i.job.state);
    if (!o && !running && (i.done_pages || !i.pages || preparing || L.engine === "none")) return "";
    const line = (text) => (PR.md ? PR.md(text) : PR.esc(text));
    const undecided = o && !running && !i.done_pages && i.pages && !["queued", "running", "confirm"].includes((i.job || {}).state);
    let h = "<h4>" + PR.t("速覽") + '</h4><div class="overview">';
    if (running) h += '<div class="overview-run" role="status"><span class="spin"></span> ' + (j.cancelling ? PR.t("正在取消") : j.state === "queued" ? PR.t("速覽排隊中…") : PR.t("正在讀前幾頁…")) + '<button class="btn sm line" data-d="overview-cancel"' + (j.cancelling ? ' aria-disabled="true"' : "") + ">" + PR.t("取消") + "</button></div>";
    else if (j.state === "error") h += '<div class="err" role="alert">' + PR.t("速覽沒有完成：{msg}", { msg: PR.esc(j.message) }) + "</div>";
    if (o) h += '<p class="overview-lead">' + line(o.about) + "</p><dl>" + LOOK.filter(([k]) => o[k]).map(([k, label]) => "<dt>" + label + "</dt><dd>" + line(o[k]) + "</dd>").join("") + "</dl>" +
      '<p class="hint">' + (o.pages ? PR.t("只依前 {n} 頁整理，細節請以原文為準。", { n: o.pages }) : PR.t("只依摘要整理，細節請以原文為準。")) + (running || L.engine === "none" ? "" : ' <button class="linkish" data-d="overview">' + PR.t("重新產生") + "</button>") + "</p>" +
      (undecided ? '<div class="row2">' + (L.engine === "none" ? "" : '<button class="btn sm accent" data-d="translate">' + PR.t("開始翻譯") + "</button>") +
        (i.archived ? "" : '<button class="btn sm line" data-d="archive" title="' + PR.t("封存論文（移出看板）") + '">' + PR.t("不讀了，封存") + "</button>") + "</div>" : "");
    else if (!running) h += '<p class="hint">' + PR.t("只讀前 2 頁，用少量額度說明這篇在談什麼、適合誰讀，再決定要不要翻譯。") + '</p><button class="btn sm line" data-d="overview">' + (j.state === "error" ? PR.t("重試") : PR.t("產生速覽")) + "</button>";
    return h + "</div>";
  }

  function pageList(ns) { // [3,4,5,9] → "3–5、9"
    const out = [];
    ns.forEach((n) => { const r = out[out.length - 1]; if (r && n === r[1] + 1) r[1] = n; else out.push([n, n]); });
    return out.map(([a, b]) => (a === b ? a : a + "–" + b)).join(PR.t("、"));
  }

  PR.renderDetail = function () {
    const box = PR.$("#detail");
    const i = L.byId(L.selected);
    if (!i) { box.innerHTML = ""; return; }
    if (i.load_error) {
      box.innerHTML = '<div class="detail-head"><span>' + PR.t("論文詳情") +
        '</span><button class="detail-close" data-d="close" title="' + PR.t("收合（Esc）") + '">' + PR.icon("x", "sm") +
        '</button></div><div class="detail-inner"><p class="err">' + PR.esc(i.load_error) +
        '</p><a class="btn line" href="/p/' + i.id + '/source.pdf" target="_blank" rel="noopener">' +
        PR.icon("pdf", "sm") + PR.t("開啟原 PDF") + '</a></div>';
      return;
    }
    if (box.contains(document.activeElement) && document.activeElement.matches("[contenteditable], input")) return; // 正在編輯，不打斷
    const onLook = box.contains(document.activeElement) && !!document.activeElement.closest('.overview [data-d^="overview"]');
    const thumb = i.thumb ? '<div class="thumb" style="background-image:url(' + i.thumb + ')"></div>' : '<div class="thumb blank">' + PR.icon("pdf") + "</div>";
    const readLabel = i.progress > 0.02 ? PR.t("繼續閱讀 · {pct}%", { pct: Math.round(i.progress * 100) }) : PR.t("開始閱讀");
    const status = (L.statuses || [{ id: "unread", label: PR.t("待閱讀") }, { id: "reading", label: PR.t("閱讀中") }, { id: "organizing", label: PR.t("待整理") }, { id: "done", label: PR.t("已完成") }]).filter((s) => s.id !== "paused").map(({ id: k, label: l }) =>
      '<button data-status="' + k + '" class="' + ((i.status || "unread") === k ? "on" : "") + '">' + PR.esc(PR.t(l)) + "</button>").join("");
    // 分類：全部分類都列出來，點一下放進 / 拿出
    const allCats = typeof L.cats === "function" ? L.cats() : (L.side && L.side.cats ? L.side.cats : []);
    const catLabel = (c) => PR.catTree ? PR.catTree.label(c) : c;
    const cats = allCats.map((c) => '<button class="catchip' + ((i.tags || []).includes(c) ? " on" : "") + '" data-cattoggle="' + PR.esc(c) + '">' + PR.icon((i.tags || []).includes(c) ? "check" : "folder", "sm") + PR.esc(catLabel(c)) + "</button>").join("");
    box.innerHTML = '<div class="detail-head"><span>' + PR.t("論文詳情") + '</span><button class="detail-close" data-d="close" title="' + PR.t("收合（Esc）") + '">' + PR.icon("x", "sm") + "</button></div>" +
      '<div class="detail-inner">' +
      (i.archived ? '<div class="archived-banner">' + PR.icon("archive", "sm") + '<span>' + PR.t("此論文目前已封存，不會出現在閱讀看板中。") + '</span><button class="btn sm accent" data-d="unarchive">' + PR.t("還原論文") + '</button></div>' : "") +
      '<div class="cover">' + thumb + '<div class="actions">' +
      '<a class="btn accent" href="/read/' + i.id + '">' + PR.icon("book", "sm") + readLabel + "</a>" +
      '<a class="btn line" href="/p/' + i.id + '/source.pdf" target="_blank" rel="noopener">' + PR.icon("pdf", "sm") + PR.t("開啟原 PDF") + "</a>" +
      '<div class="act-row"><button class="btn line" data-d="cite" title="' + PR.t("複製參考文獻格式：GB/T 7714、APA、BibTeX") + '">' + PR.icon("copy", "sm") + PR.t("複製引用") + "</button>" +
      '<button class="btn icon line" data-d="star" title="' + PR.t("星標（S）") + '" style="color:' + (i.starred ? "#c9a24a" : "") + '">' + PR.icon("star", "sm").replace('class="i sm"', 'class="i sm"' + (i.starred ? ' style="fill:currentColor"' : "")) + "</button>" +
      '<button class="btn icon line' + (i.archived ? " on" : "") + '" data-d="archive" title="' + (i.archived ? PR.t("移出封存（還原）") : PR.t("封存論文（移出看板）")) + '">' + PR.icon("archive", "sm") + "</button>" +
      '<button class="btn icon line" data-d="more" title="' + PR.t("更多：匯出、開啟資料夾、回收桶") + '">' + PR.icon("more", "sm") + "</button></div></div></div>" +
      titleFields(i) +
      '<div class="cats">' + cats + '<button class="catchip add" data-d="newcat">' + PR.icon("plus", "sm") + PR.t("新分類") + "</button>" +
      '<input id="catInput" class="catchip" placeholder="' + PR.t("分類名稱，按 Enter 確定") + '" maxlength="' + (PR.catTree ? PR.catTree.MAX_PATH : 120) + '" hidden></div>' +
      '<div class="seg">' + status + "</div>" +
      overviewHtml(i) +
      '<div class="kv"><span>' + PR.t("作者") + '</span><span contenteditable="plaintext-only" data-meta="authors">' + PR.esc(i.authors) + "</span>" +
      '<span>' + PR.t("年份") + '</span><span contenteditable="plaintext-only" data-meta="year">' + PR.esc(i.year) + "</span>" +
      '<span>' + PR.t("出處") + '</span><span contenteditable="plaintext-only" data-meta="venue">' + PR.esc(i.venue || i.arxiv) + "</span>" +
      '<span>' + PR.t("連結") + '</span><span contenteditable="plaintext-only" data-meta="url">' + PR.esc(i.url) + "</span>" +
      '<span>DOI</span><span contenteditable="plaintext-only" data-meta="doi" aria-label="DOI" title="' + PR.t("可貼上 DOI 編號或 doi.org 連結") + '">' + PR.esc(i.doi) + "</span>" +
      "<span>" + PR.t("新增於") + "</span><span>" + PR.esc(PR.relTime(i.added)) + (i.last_opened ? PR.t("　·　上次開啟 {t}", { t: PR.esc(PR.relTime(i.last_opened)) }) : "") + "</span></div>" +
      "<h4>" + PR.t("翻譯") + "</h4>" + jobHtml(i) +
      (i.notes + i.highlights + i.open_questions ? '<p class="mine-line">' + [i.notes && PR.t("{n} 則筆記", { n: i.notes }), i.highlights && PR.t("{n} 處劃線", { n: i.highlights }), i.open_questions && PR.t("{n} 個問題待回答", { n: i.open_questions })].filter(Boolean).join(" · ") + "</p>" : "") +
      (i.abstract ? "<h4>" + PR.t("摘要") + '</h4><div class="abstract" id="abs">' + PR.esc(i.abstract.replace(/\$([^$]+)\$/g, "$1")) + '</div><button class="linkish" data-d="abs">' + PR.t("展開全文") + "</button>" : "") +
      "</div>";
    if (onLook) PR.$('#detail .overview [data-d^="overview"]')?.focus();  // keep the keyboard where it was when the quick look redraws
  };

  async function saveMeta(el) {
    const i = L.byId(L.selected);
    const key = el.dataset.meta;
    const val = key === "doi" ? PR.normalizeDoi(el.textContent) : el.textContent.trim();
    if (key === "doi" && val && !/^10\.\d{4,9}\/[^\s{}]+$/.test(val)) {
      PR.toast(PR.t("DOI 格式不正確，請填寫 10. 開頭的編號或 doi.org 連結"));
      el.textContent = i.doi || "";
      return;
    }
    if (key === "doi") el.textContent = val;
    if ((i[key] || "") === val) return;
    const override = Object.assign({}, { [key]: val });
    if (key === "title_zh") {
      override.short_zh = PR.deriveShortTitle ? PR.deriveShortTitle(val, true) : val;
    }
    const fullOv = Object.assign({}, i.meta_override || {}, override);
    await L.patch(i.id, { meta_override: fullOv });
    try {
      const bus = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("paperread-tabs-bus") : null;
      bus?.postMessage({
        type: "pr:paper-updated",
        pid: i.id,
        title_zh: fullOv.title_zh || i.title_zh,
        short_zh: fullOv.short_zh || i.short_zh,
        title_en: fullOv.title_en || i.title_en,
        meta_override: fullOv
      });
      bus?.close();
    } catch (_) {}
  }

  const box = PR.$("#detail");
  box.addEventListener("focusin", (e) => {
    if (e.target.matches("[data-title-source]")) e.target.textContent = e.target.dataset.titleSource || "";
  });
  box.addEventListener("focusout", (e) => { if (e.target.matches("[data-meta]")) saveMeta(e.target); });
  box.addEventListener("keydown", (e) => {
    if (e.target.matches("[data-meta]") && e.key === "Enter") { e.preventDefault(); e.target.blur(); }
    if (e.target.id === "catInput" && e.key === "Enter" && e.target.value.trim()) { L.addCat(e.target.value, L.selected); e.target.value = ""; }
    if (e.target.id === "catInput" && e.key === "Escape") { e.stopPropagation(); e.target.value = ""; e.target.blur(); }
  });
  /* 新分類：平時是個按鈕，點了才變成輸入框；沒輸入就離開，變回按鈕 */
  box.addEventListener("focusout", (e) => {
    if (e.target.id !== "catInput" || e.target.value.trim()) return;
    e.target.hidden = true;
    const btn = box.querySelector('[data-d="newcat"]');
    if (btn) btn.hidden = false;
  });
  box.addEventListener("click", async (e) => {
    const i = L.byId(L.selected);
    if (!i) return;
    const cap = e.target.closest("[data-page-cap]");
    if (cap) return PR.handlePageCap(cap, i.id, i.job, () => L.load());
    const st = e.target.closest("[data-status]");
    if (st) return L.patch(i.id, { status: st.dataset.status });
    const ct = e.target.closest("[data-cattoggle]");
    if (ct) return L.toggleInCat(i.id, ct.dataset.cattoggle);
    const d = e.target.closest("[data-d]");
    if (!d) return;
    const act = d.dataset.d;
    if (act === "newcat") { d.hidden = true; const inp = PR.$("#catInput"); inp.hidden = false; inp.focus(); return; }
    if (act === "close") L.select(null);
    else if (act === "star") L.patch(i.id, { starred: !i.starred });
    else if (act === "archive") {
      const willArchive = !i.archived;
      L.patch(i.id, { archived: willArchive });
      PR.toast(willArchive ? PR.t("已移至封存區") : PR.t("已解除封存，還原當時狀態"));
    }
    else if (act === "unarchive") { L.patch(i.id, { archived: false }); PR.toast(PR.t("已解除封存，還原當時狀態")); }
    else if (act === "read") L.openReader(i.id);
    else if (act === "model-settings") PR.openSettings("chat");
    else if (act === "abs") { PR.$("#abs").classList.toggle("open"); d.textContent = PR.$("#abs").classList.contains("open") ? PR.t("收合") : PR.t("展開全文"); }
    else if (act === "cite") PR.menu(d, [
      { label: PR.t("GB/T 7714 · 中文論文、學位論文"), icon: "copy", fn: () => copy(PR.cite(i, "gb"), PR.t(" GB/T 7714 引用")) },
      { label: PR.t("APA · 英文論文常用"), icon: "copy", fn: () => copy(PR.cite(i, "apa"), PR.t(" APA 引用")) },
      { label: "BibTeX · LaTeX / Overleaf", icon: "copy", fn: () => copy(PR.cite(i, "bibtex"), " BibTeX") },
      { label: PR.t("Zotero RDF · 保留預印本類型"), icon: "download", fn: () => PR.openCiteExport([i], i.title_en || i.title_zh, "zotero") },
      "-",
      { label: PR.t("標題 + 連結 · 發給別人"), icon: "link", fn: () => copy((i.title_zh ? PR.t("{a}（{b}）", { a: i.title_zh, b: i.title_en }) : i.title_en) + "\n" + (i.url || ""), PR.t("標題和連結")) },
    ]);
    else if (act === "more") PR.rowMenu(i.id, d);
    else if (act === "cancel") { await PR.api("/api/p/" + i.id + "/cancel", { method: "POST", body: {} }); L.load(); }
    else if (act === "retry-failed") { if (PR.confirmMineruCloudUpload && !(await PR.confirmMineruCloudUpload())) return; await PR.api("/api/p/" + i.id + "/translate", { method: "POST", body: { failed: true } }); PR.toast(PR.t("正在重試")); L.load(); }
    else if (act === "retry-boundaries") { if (PR.confirmMineruCloudUpload && !(await PR.confirmMineruCloudUpload())) return; await PR.api("/api/p/" + i.id + "/translate", { method: "POST", body: { boundaries: true } }); PR.toast(PR.t("正在重試")); L.load(); }
    else if (act === "log") { const r = await PR.api("/api/p/" + i.id + "/log"); PR.showText(PR.t("翻譯記錄"), r.text); }
    else if (act === "overview" || act === "overview-cancel") {
      if (d.getAttribute("aria-disabled") === "true") return;
      d.disabled = true;
      try {
        await PR.api("/api/p/" + i.id + "/" + act, { method: "POST", body: act === "overview" ? {} : { job: ((L.overviewJobs || {})[i.id] || {}).id } });
      } catch (error) { d.disabled = false; PR.toast(PR.esc(error.message)); }
      await L.load();
      if (document.activeElement === document.body) PR.$('#detail [data-d^="overview"]')?.focus();  // the button pressed was drawn again
    }
    else if (act === "pick-pages") PR.pickPages(i, d);
    else if (act === "retranslate-pages") PR.retranslatePages({ id: i.id, pages: i.pages, onDone: () => L.load() }, d);
    else if (act === "translate") { if (PR.confirmMineruCloudUpload && !(await PR.confirmMineruCloudUpload())) return; await PR.api("/api/p/" + i.id + "/translate", { method: "POST", body: {} }); PR.toast(PR.t("已開始翻譯")); L.load(); }
    else if (act === "translate-en") { if (PR.confirmMineruCloudUpload && !(await PR.confirmMineruCloudUpload())) return; await PR.api("/api/p/" + i.id + "/translate", { method: "POST", body: { en: true } }); PR.toast(PR.t("已開始翻譯，筆記和劃線都保留")); L.load(); }
    else if (act === "read-rest") {
      try {
        if (PR.confirmMineruCloudUpload && !(await PR.confirmMineruCloudUpload())) return;
        await PR.api("/api/p/" + i.id + "/translate", { method: "POST", body: { read: true, ...((i.job || {}).state === "error" ? { scope: i.job.scope || "all" } : {}) } });
        PR.toast(PR.t("已開始整理原文")); L.load();
      } catch (error) { PR.toast(PR.esc(error.message)); }
    }
  });
  async function retranslateAll(i) {
    if (PR.confirmMineruCloudUpload && !(await PR.confirmMineruCloudUpload())) return;
    if (!(await PR.confirm({ title: PR.t("全部重新翻譯？"), body: PR.t("會消耗模型額度。你改過的譯文、筆記都保留。"), ok: PR.t("重新翻譯") }))) return;
    await PR.api("/api/p/" + i.id + "/translate", { method: "POST", body: { pages: "1-" + i.pages } });
    PR.toast(PR.t("已開始重新翻譯")); L.load();
  }

  PR.rowMenu = function (id, where) {
    const i = L.byId(id);
    const setStatus = (s) => () => L.patch(id, { status: s });
    PR.menu(where, [
      { label: PR.t("開啟閱讀"), icon: "book", kbd: "Enter", fn: () => L.openReader(id) },
      { label: PR.t("開啟原 PDF"), icon: "pdf", fn: () => window.open("/p/" + id + "/source.pdf") },
      "-",
      { label: i.starred ? PR.t("取消星標") : PR.t("加星標"), icon: "star", kbd: "S", fn: () => L.patch(id, { starred: !i.starred }) },
      { label: i.archived ? PR.t("移出封存（還原）") : PR.t("封存論文"), icon: "archive", fn: () => {
        const willArchive = !i.archived;
        L.patch(id, { archived: willArchive });
        PR.toast(willArchive ? PR.t("已移至封存區") : PR.t("已解除封存，還原當時狀態"));
      } },
      { label: L.side.pinned.includes("p:" + id) ? PR.t("取消置頂") : PR.t("置頂到側欄"), icon: "pin", fn: () => L.togglePin("p:" + id) },
      "-",
      ...L.catMenuItems(id),
      ...(L.statuses || [{ id: "unread", label: PR.t("待閱讀") }, { id: "reading", label: PR.t("閱讀中") }, { id: "organizing", label: PR.t("待整理") }, { id: "done", label: PR.t("已完成") }]).filter((s) => s.id !== "paused").map((s) => ({ label: PR.t("標為{status}", { status: PR.t(s.label) }), fn: setStatus(s.id) })),
      "-",
      { label: PR.t("複製 BibTeX"), icon: "copy", fn: () => copy(PR.cite(i, "bibtex"), " BibTeX") },
      { label: PR.t("匯出離線 HTML（可傳給別人）"), icon: "download", fn: () => { PR.toast(PR.t("正在打包…")); location.href = "/api/p/" + id + "/export?lang=" + encodeURIComponent(PR.lang || ""); } },
      { label: PR.t("匯出手機版（唯讀，體積小）"), icon: "download", fn: () => { PR.toast(PR.t("正在打包…")); location.href = "/api/p/" + id + "/export?mobile=1&lang=" + encodeURIComponent(PR.lang || ""); } },
      { label: PR.t("匯出電子書（EPUB）"), icon: "download", fn: () => { PR.toast(PR.t("正在打包…")); location.href = "/api/p/" + id + "/export?format=epub"; } },
      { label: PR.t("開啟所在資料夾"), icon: "folder", fn: () => PR.api("/api/p/" + id + "/reveal", { method: "POST", body: {} }).catch((e) => PR.toast(PR.esc(e.message))) },
      ...(i.pages > 0 ? [{ label: PR.t("指定頁碼重新翻譯…"), icon: "redo", fn: () => PR.retranslatePages({ id: i.id, pages: i.pages, onDone: () => L.load() }, where) }] : []),
      { label: PR.t("全部重新翻譯"), icon: "redo", fn: () => retranslateAll(i) },
      { label: PR.t("翻譯記錄"), icon: "log", fn: async () => { const r = await PR.api("/api/p/" + id + "/log"); PR.showText(PR.t("翻譯記錄"), r.text); } },
      { label: PR.t("移到回收桶"), icon: "trash", fn: async () => {
        if (!(await PR.confirm({ title: PR.t("移到回收桶？"), body: PR.t("《{title}》會放進回收桶，隨時可以在左側「回收桶」裡還原。", { title: i.title_zh || i.title_en }), ok: PR.t("移到回收桶"), danger: true }))) return;
        const r = await PR.api("/api/p/" + id + "/delete", { method: "POST", body: {} }).catch((e) => { PR.toast(PR.t("無法刪除：") + PR.esc(e.message)); return null; });
        if (!r) return;
        L.select(null); await L.load();
        const name = r && r.trash ? r.trash.split(/[\\/]/).pop() : "";
        PR.toast(PR.t("已移到回收桶"), name ? { label: PR.t("復原"), fn: () => PR.restoreTrash(name) } : null);
      } },
    ]);
  };
})(window.PR);
