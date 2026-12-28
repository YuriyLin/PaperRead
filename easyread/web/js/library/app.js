/* 文獻庫：清單、篩選、排序、鍵盤操作、狀態輪詢。 */
(function (PR) {
  "use strict";
  const L = (PR.lib = { items: [], loadStatus: "loading", loadError: "", view: "all", tag: null, q: "", sort: PR.ls.get("easyread-sort", "opened"), selected: null, engine: "claude", picked: new Set(), picking: false });
  const prefs = PR.ls.get("easyread-prefs", {});
  PR.applyTheme(prefs.theme);

  PR.$("#importBtn").innerHTML = PR.icon("plus", "sm") + "<span>" + PR.t("匯入論文") + "</span>";
  PR.$("#importBtn").title = PR.t("匯入論文");  // the only name left once a narrow screen hides the text
  const helpBtn = PR.$("#helpBtn");
  if (helpBtn) {
    helpBtn.innerHTML = PR.icon("question");
    helpBtn.title = PR.t("說明與快捷鍵（?）");
    helpBtn.onclick = () => PR.openHelp();
  }
  PR.$("#settingsBtn").innerHTML = PR.icon("settings");
  PR.$(".search .si").outerHTML = PR.icon("search");
  PR.$("#sort").value = L.sort;

  L.byId = (id) => L.items.find((i) => i.id === id);
  function readerUrl(id) {
    const main = PR.$(".main"), row = PR.$$(".row").find((r) => r.dataset.id === id);
    const bounds = main.getBoundingClientRect(), rect = row && row.getBoundingClientRect();
    const view = L.VIEWS.find((v) => v[0] === L.view) || L.VIEWS[0];
    return PR.libraryNav.readerUrl(id, {
      view: L.view, tag: L.tag, q: L.q, sort: L.sort, label: view[1],
      scroll: main.scrollTop,
      offset: rect && rect.top >= bounds.top && rect.bottom <= bounds.bottom ? rect.top - bounds.top : null,
    });
  }
  L.openReader = (id) => { location.href = readerUrl(id); };
  function prepareReaderLink(e) {
    const link = e.target.closest("a[href]");
    if (!link || !link.closest("#detail, #side")) return;
    const match = (link.getAttribute("href") || "").match(/^\/read\/([a-zA-Z0-9_-]+)(?:\?|$)/);
    if (match) link.href = readerUrl(match[1]);
  }
  ["click", "auxclick", "contextmenu"].forEach((name) => document.addEventListener(name, prepareReaderLink, true));
  L.patch = async function (id, fields) {
    const it = L.byId(id);
    if (it) {
      if (fields.meta_override) {
        it.meta_override = Object.assign({}, it.meta_override || {}, fields.meta_override);
        if (fields.meta_override.title_zh) it.title_zh = fields.meta_override.title_zh;
        if (fields.meta_override.short_zh) it.short_zh = fields.meta_override.short_zh;
        if (fields.meta_override.title_en) it.title_en = fields.meta_override.title_en;
      } else {
        Object.assign(it, fields);
      }
      L.render();
    }  // 先改介面，再存檔
    try { await PR.api("/api/p/" + id + "/item", { method: "POST", body: fields }); }
    catch (e) { PR.toast(PR.t("儲存失敗：{msg}", { msg: PR.esc(e.message) })); }
    await L.load();
  };

  let pollT, loadSeq = 0, loadController, retryMs = 1500, restorePending = true, restoreView = null;
  const viewKey = () => JSON.stringify([L.view, L.tag, L.q, L.sort, L.selected]);
  const validData = (d) => d && Array.isArray(d.items) && d.items.every((i) => i && typeof i.id === "string" && Array.isArray(i.tags));
  // Only this read request has a deadline; never retry an import or another write.
  L.load = async function () {
    const seq = ++loadSeq;
    clearTimeout(pollT);
    if (loadController) loadController.abort();
    const controller = (loadController = new AbortController());
    let timer, responded = false, timedOut = false;
    if (restorePending && restoreView === null) restoreView = viewKey();
    if (L.loadStatus !== "ready") { L.loadStatus = "loading"; L.loadError = ""; L.render(); }
    try {
      const deadline = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(PR.t("文獻庫載入逾時，請重試")));
          controller.abort();
        }, 10000);
      });
      const request = Promise.resolve().then(() => fetch("/api/library", { cache: "no-store", signal: controller.signal })).then(async (r) => {
        responded = true;
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || PR.t("請求失敗（HTTP {status}）。", { status: r.status }));
        if (!validData(d)) throw new Error(PR.t("文獻庫資料不完整，請重試"));
        return d;
      });
      const d = await Promise.race([request, deadline]);
      if (seq !== loadSeq) return false;
      apply(d);
      retryMs = 1500;
      if (restorePending) {
        restorePending = false;
        if (restoreView === viewKey()) restoreReturn();
      }
      schedule();
      return true;
    } catch (e) {
      if (seq !== loadSeq) return false;
      L.loadErrorTitle = responded || timedOut ? PR.t("文獻庫載入失敗") : PR.t("無法連線至 PaperRead 本機服務");
      L.loadStatus = "error"; L.loadError = e.message || String(e); L.render();
      pollT = setTimeout(() => L.load(), retryMs);
      retryMs = Math.min(retryMs * 2, 15000);
      return false;
    } finally {
      clearTimeout(timer);
      if (seq === loadSeq) loadController = null;
    }
  };
  function apply(d, cached = false) {
    // Newest first; only the latest quick look of a paper counts
    const looks = {};
    if (!cached) for (const j of d.jobs || []) if (j.kind === "overview" && !looks[j.pid]) looks[j.pid] = { id: j.id, state: j.state, message: j.message, cancelling: !!j.cancelling };
    const looksChanged = JSON.stringify(looks) !== JSON.stringify(L.overviewJobs || {});
    L.overviewJobs = looks;
    const changed = cached || looksChanged || L.loadStatus !== "ready" ||
      JSON.stringify([L.items, L.engine, L.engineLabel, L.firstRun, L.version, L.trashCount, L.statuses]) !==
      JSON.stringify([d.items, d.engine, d.engine_label, d.first_run, d.version, d.trash || 0, d.research_statuses || []]);
    L.lastData = d;
    L.statuses = d.research_statuses || L.statuses || [];
    if (L.updateStatusViews) L.updateStatusViews(L.statuses);
    L.loadStatus = cached ? "loading" : "ready"; L.loadError = "";
    if (!cached) PR.token = d.token;
    L.engine = d.engine;
    L.engineLabel = d.engine_label;
    L.mineruCloud = !!d.mineru_cloud;
    L.firstRun = d.first_run;
    L.version = d.version;
    L.trashCount = d.trash || 0;
    L.items = d.items;
    if (!cached) {
      if (PR.libraryLocationNotice) PR.libraryLocationNotice(d);
      if (PR.libraryNav && PR.libraryNav.rememberList) PR.libraryNav.rememberList(d);
      if (changed) engineChip();
    }
    if (changed) L.render();
  }

  function schedule() {
    clearTimeout(pollT);
    const busy = L.items.some((i) => i.job && ["queued", "running"].includes(i.job.state)) ||
      Object.values(L.overviewJobs || {}).some((j) => ["queued", "running"].includes(j.state));
    pollT = setTimeout(() => L.load(), busy ? 2500 : 15000);
  }

  function filtered() {
    const view = L.VIEWS.find((v) => v[0] === L.view) || L.VIEWS[0];
    const q = L.q.trim().toLowerCase();
    let list = L.items.filter(view[3]);
    if (L.tag) list = list.filter((i) => !i.archived && (L.inCat ? L.inCat(i, L.tag) : (i.tags || []).includes(L.tag)));
    if (q) list = list.filter((i) => [i.title_zh, i.title_en, i.authors, i.venue, i.arxiv, i.abstract, (i.tags || []).join(" "), i.year]
      .join(" ").toLowerCase().includes(q));
    const key = { opened: (i) => i.last_opened || i.added, added: (i) => i.added, year: (i) => String(i.year || ""), title: (i) => PR.titles(i).main };
    const k = key[L.sort] || key.opened;
    list.sort((a, b) => (L.sort === "title" ? String(k(a)).localeCompare(String(k(b)), "zh") : String(k(b)).localeCompare(String(k(a)))));
    return list;
  }
  L.filtered = filtered;

  function statusPill(i) {
    const status = (L.statuses || []).find((s) => s.id === (i.status || "unread"));
    const state = i.status === "paused" ? "unread" : (i.status || "unread");
    const m = { unread: PR.t("待閱讀"), reading: PR.t("閱讀中"), organizing: PR.t("待整理"), done: PR.t("已完成") };
    const basePill = '<span class="pill ' + state + '">' + PR.esc(status && status.id !== "paused" ? PR.t(status.label) : PR.t(m[state] || m.unread)) + "</span>";
    if (i.archived) return '<span class="pill archived">' + PR.t("已封存") + "</span>" + basePill;
    return basePill;
  }
  L.look = (i) => (L.overviewJobs || {})[i.id] || {};
  L.looking = (i) => ["queued", "running"].includes(L.look(i).state);
  L.jobLine = function (i) {
    if (i.load_error) return '<span class="stat err">' + PR.t("資料檔案無法讀取") + "</span>";
    const j = i.job;
    if (j && j.state === "confirm") return '<span class="stat">' + PR.t("等你確認") + "</span>";
    if (j && ["queued", "running"].includes(j.state)) {
      const pct = j.total ? " " + PR.t("{done}/{total} 頁", { done: j.done, total: j.total }) : "";
      const msg = PR.formatJobMessage ? PR.formatJobMessage(j) : (j.state === "queued" ? PR.t("排隊中") : (j.message || PR.t("處理中")));
      return '<span class="stat job"><span class="spin"></span>' + PR.esc(msg) + pct + "</span>";
    }
    const look = L.look(i);
    if (look.state === "queued") return '<span class="stat">' + PR.t("速覽排隊中…") + "</span>";
    if (look.state === "running") return '<span class="stat job"><span class="spin"></span>' + (look.cancelling ? PR.t("正在取消") : PR.t("正在產生速覽")) + "</span>";
    if (look.state === "error" && !i.overview && !i.done_pages) return '<span class="stat err" title="' + PR.esc(look.message) + '">' + PR.t("速覽沒有完成") + "</span>";
    if (j && j.state === "error") return '<span class="stat err">' + (j.read ? PR.t("整理原文出錯") : PR.t("翻譯出錯")) + "</span>";
    if (j && j.state === "partial") return '<span class="stat err">' + (j.boundary_failed?.length ? PR.esc(j.message || "") : j.read ? PR.t("{n} 頁整理失敗", { n: Object.keys(j.failed || {}).length }) : PR.t("{n} 頁翻譯失敗", { n: Object.keys(j.failed || {}).length })) + "</span>";
    const tr = i.done_pages - (i.en_pages || 0);
    if (i.en_pages && !tr) return '<span class="stat">' + PR.t("英文原文") + "</span>";
    if (i.pages && tr < i.pages) return '<span class="stat">' + PR.t("已譯 {done}/{total} 頁", { done: tr, total: i.pages }) + "</span>";
    return "";
  };

  function rowHtml(i) {
    const tt = PR.titles(i), title = tt.main;
    const sub = tt.sub ? '<div class="t2" lang="' + tt.subLang + '">' + (PR.titleHtml ? PR.titleHtml(tt.sub) : PR.esc(tt.sub)) + "</div>" : "";
    const bits = [i.authors && PR.esc(i.authors.split(",").slice(0, 3).join(",") + (i.authors.split(",").length > 3 ? PR.t(" 等") : "")), i.year, i.venue || i.arxiv].filter(Boolean);
    const tags = (i.tags || []).map((t) => '<span class="chip cat" title="' + PR.esc(PR.catTree ? PR.catTree.label(t) : t) + '">' + PR.icon("folder", "sm") + PR.esc(PR.catTree ? PR.catTree.leaf(t) : t) + "</span>").join("");
    const thumb = i.thumb ? '<div class="thumb" style="background-image:url(' + i.thumb + ')"></div>' : '<div class="thumb blank">' + PR.icon("pdf") + "</div>";
    const notes = i.notes + i.highlights ? '<span class="stat">' + PR.icon("note", "sm") + (i.notes + i.highlights) + (i.open_questions ? " · " + PR.t("{n} 問待答", { n: i.open_questions }) : "") + "</span>" : "";
    const prog = i.progress ? '<div class="meter" title="' + PR.t("閱讀進度 {p}%", { p: Math.round(i.progress * 100) }) + '"><i style="width:' + Math.round(i.progress * 100) + '%"></i></div>' : "";
    const picked = L.picked.has(i.id);
    // Not translated yet: one line on what it is about, so a batch can be sorted without opening each paper
    const look = !i.done_pages && i.overview ? '<div class="t-look">' + (PR.md ? PR.md(i.overview.about) : PR.esc(i.overview.about)) + "</div>" : "";
    return '<div class="row' + (L.selected === i.id ? " on" : "") + (picked ? " picked" : "") + '" data-id="' + i.id + '" role="option" draggable="true"' + (L.picking ? ' aria-selected="' + picked + '"' : "") + ">" +
      '<span class="pick" data-pick title="' + PR.t("勾選（批次操作）") + '">' + PR.icon("check", "sm") + "</span>" + thumb +
      '<div><div class="t1">' + (i.starred ? '<span class="star">' + PR.icon("star") + "</span>" : "") + "<span>" + (PR.titleHtml ? PR.titleHtml(title) : PR.esc(title)) + "</span></div>" + sub + look +
      '<div class="t3">' + bits.map((b) => "<span>" + PR.esc(String(b)) + "</span>").join("<span>·</span>") + tags + "</div></div>" +
      '<div class="side-info">' + statusPill(i) + prog + L.jobLine(i) + notes + "</div></div>";
  }

  // 必讀雷達 badge for the selected category. Counted lazily, cached for a minute.
  const radarCounts = new Map();
  function renderRadarBadge() {
    const slot = PR.$("#radarBadge");
    if (!slot) return;
    const tag = L.tag;
    const cached = tag ? radarCounts.get(tag) : null;
    if (tag && (!cached || Date.now() - cached.at > 60000) && !(cached && cached.pending)) {
      radarCounts.set(tag, { count: cached ? cached.count : 0, at: Date.now(), pending: true });
      PR.api("/api/research/v2/radar/summary?category=" + encodeURIComponent(tag))
        .then((r) => radarCounts.set(tag, { count: Number(r.count) || 0, at: Date.now() }))
        .catch(() => radarCounts.set(tag, { count: 0, at: Date.now() }))
        .finally(() => { if (L.tag === tag) renderRadarBadge(); });
    }
    const n = tag && radarCounts.get(tag) ? radarCounts.get(tag).count : 0;
    slot.hidden = !n;
    if (!n) return;
    slot.href = "/research?mode=radar&category=" + encodeURIComponent(tag);
    slot.textContent = PR.t("發現 {n} 篇共引缺口 →", { n });
    slot.title = PR.t("在必讀雷達查看這個分類常被引用、但還沒收藏的論文");
  }

  L.render = function () {
    PR.renderSide();
    const list = filtered();
    const view = L.VIEWS.find((v) => v[0] === L.view) || L.VIEWS[0];
    PR.$("#viewTitle").textContent = L.tag ? (PR.catTree ? PR.catTree.label(L.tag) : L.tag) : L.view === "all" ? PR.t("全部論文") : view[1];
    PR.$("#count").textContent = PR.t("{n} 篇", { n: list.length });
    renderRadarBadge();
    PR.renderBatch && PR.renderBatch(list);
    PR.renderStopAll && PR.renderStopAll();
    const status = L.loadStatus !== "ready" && L.items.length ? '<div class="up-status" role="status">' + loadHtml() + "</div>" : "";
    PR.$("#list").innerHTML = status + (list.length ? list.map(rowHtml).join("") : emptyHtml());
    if (L.selected && !L.byId(L.selected)) L.select(null);
    else PR.renderDetail && PR.renderDetail();
  };
  function loadHtml() {
    if (L.loadStatus === "error") return (L.loadErrorTitle || PR.t("文獻庫載入失敗")) + " · " + PR.esc(L.loadError) +
      ' <button class="btn sm line" data-library-retry>' + PR.t("重試") + "</button>";
    return '<span class="spin"></span> ' + (L.items.length ? PR.t("正在更新文獻庫…") : PR.t("正在載入文獻庫…"));
  }
  function emptyHtml() {
    if (L.view === "archived") return '<div class="empty-state"><div class="big">' + PR.t("封存區是空的") + "</div>" + PR.t("可以將已看完或暫不需要的論文拖曳到左側「已封存」，或在選單中封存。") + "</div>";
    if (!L.items.length && L.loadStatus !== "ready") return '<div class="empty-state" role="status">' + loadHtml() + "</div>";
    if (L.items.length) return '<div class="empty-state"><div class="big">' + PR.t("沒有符合條件的論文") + "</div>" + PR.t("換個關鍵字或篩選試試。") + "</div>";
    const ok = L.engineReady;
    return '<div class="welcome">' + PR.logo("hero") + "<h2>" + PR.t("把英文論文，讀成舒服的中文") + "</h2>" +
      '<p class="sub">' + PR.t("匯入 PDF，背景逐頁翻譯；公式、表格照原文排好，隨時對照原文，邊讀邊劃線、記筆記、提問。") + "</p>" +
      '<ol class="steps">' +
      '<li class="' + (ok ? "done" : "") + '"><b>' + PR.t("選一個翻譯引擎") + "</b><span>" + (ok === undefined ? '<span class="spin"></span> ' + PR.t("正在偵測本機…") : ok ? PR.t("已就緒：{name}", { name: PR.esc(L.engineLabel) }) : PR.t("目前的引擎還不能用，{hint}", { hint: L.engineHint || PR.t("到設定中選擇") })) + '</span><button class="btn sm ' + (ok ? "line" : "accent") + '" onclick="PR.openSettings()">' + (ok ? PR.t("換一個") : PR.t("前往設定")) + "</button></li>" +
      "<li><b>" + PR.t("匯入論文") + "</b><span>" + PR.t("拖進 PDF、貼上 arXiv 連結，或者直接在這個頁面按 Ctrl+V") + "</span>" +
      '<button class="btn sm accent" onclick="PR.openImport()">' + PR.icon("plus", "sm") + PR.t("匯入") + "</button></li>" +
      '<li><b>' + PR.t("開始讀") + "</b><span>" + PR.t("點段落出操作列，選取文字能劃線、寫筆記、提問；按 <kbd>?</kbd> 看快捷鍵") + "</span></li></ol>" +
      '<p class="try">' + PR.t("沒有現成的論文？試試") + ' <button class="linkish" onclick="PR.importRef(&quot;1706.03762&quot;)">Attention Is All You Need</button></p></div>';
  }

  /* 頂欄上的引擎狀態：一眼看出現在用什麼翻譯、能不能用 */
  async function engineChip() {
    const chip = PR.$("#engineChip");
    chip.innerHTML = '<span class="dot"></span><span>' + PR.esc(L.engineLabel || "") + "</span>";
    if (L.engineReady === undefined && !engineChip.pending) {
      engineChip.pending = true;
      const r = await PR.api("/api/engines").catch(() => null);
      engineChip.pending = false;
      L.engineReady = r ? r.ready : true;
      const f = r && r.found && r.found[L.engine];
      L.engineHint = f && !f.found ? PR.t("本機找不到 {name}", { name: L.engineLabel }) : L.engine === "openai" ? PR.t("尚未填寫 API Key") : "";
      L.render();
    }
    chip.classList.toggle("bad", L.engineReady === false);
    chip.title = L.engineReady === false ? PR.t("翻譯引擎還不能用：{hint}（點這裡設定）", { hint: L.engineHint || "" }) : PR.t("翻譯引擎（點這裡設定）");
  }
  PR.$("#engineChip").onclick = () => PR.openSettings();

  L.select = function (id) {
    L.selected = id;
    PR.$(".lib").classList.toggle("has-detail", !!id);
    PR.$$(".row").forEach((r) => r.classList.toggle("on", r.dataset.id === id));
    PR.markSideLeaf && PR.markSideLeaf(id);
    PR.renderDetail && PR.renderDetail();
  };

  function restoreReturn() {
    const state = PR.libraryNav.restore();
    if (!state) return;
    L.view = L.VIEWS.some((v) => v[0] === state.view) ? state.view : "all";
    L.tag = state.tag && L.cats().includes(state.tag) ? state.tag : null;
    L.q = state.q;
    L.sort = ["opened", "added", "year", "title"].includes(state.sort) ? state.sort : "opened";
    PR.$("#q").value = L.q;
    PR.$("#sort").value = L.sort;
    L.selected = filtered().some((i) => i.id === state.paper) ? state.paper : null;
    PR.$(".lib").classList.toggle("has-detail", !!L.selected);
    L.render();
    requestAnimationFrame(() => {
      const main = PR.$(".main"), row = PR.$$(".row").find((r) => r.dataset.id === state.paper);
      main.scrollTop = state.scroll;
      if (!row) return;
      if (state.offset !== null) main.scrollTop += row.getBoundingClientRect().top - main.getBoundingClientRect().top - state.offset;
      const rect = row.getBoundingClientRect(), bounds = main.getBoundingClientRect(), head = PR.$(".list-head");
      if (rect.top < bounds.top + head.offsetHeight || rect.bottom > bounds.bottom) row.scrollIntoView({ block: "center" });
      PR.$("#list").focus({ preventScroll: true });
    });
  }

  /* ---------- 事件 ---------- */
  PR.$("#list").addEventListener("click", (e) => {
    if (e.target.closest("[data-library-retry]")) { L.load(); return; }
    const r = e.target.closest(".row");
    if (r) L.select(r.dataset.id);
  });
  /* 點清單空白處、側欄空白：收起右側詳情（排除工具列、排序選單與標題列） */
  document.addEventListener("click", (e) => {
    if (!L.selected || e.target.closest(".row, .srow[data-leaf], #detail, .dialog-backdrop, .menu, #toast, .topbar, .list-head, select, label, button, input")) return;
    if (e.target.closest("#list, .side")) L.select(null);
  });
  PR.$("#list").addEventListener("dblclick", (e) => { const r = e.target.closest(".row"); if (r) L.openReader(r.dataset.id); });
  PR.$("#list").addEventListener("contextmenu", (e) => {
    const r = e.target.closest(".row");
    if (!r) return;
    e.preventDefault();
    L.select(r.dataset.id);
    PR.rowMenu && PR.rowMenu(r.dataset.id, { x: e.clientX, y: e.clientY });
  });
  PR.$("#q").addEventListener("input", PR.debounce((e) => { L.q = e.target.value; L.render(); }, 120));
  PR.$("#sort").addEventListener("change", (e) => { L.sort = e.target.value; PR.ls.set("easyread-sort", L.sort); L.render(); });

  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input, textarea, select, [contenteditable]")) {
      if (e.key === "Escape") e.target.blur();
      return;
    }
    if (PR.$(".dialog-backdrop.open")) return;
    const rows = PR.$$(".row");
    const idx = rows.findIndex((r) => r.dataset.id === L.selected);
    if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); PR.$("#q").focus(); }
    else if (e.ctrlKey || e.metaKey || e.altKey) return;
    else if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); const r = rows[Math.min(rows.length - 1, idx + 1)]; if (r) { L.select(r.dataset.id); r.scrollIntoView({ block: "nearest" }); } }
    else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); const r = rows[Math.max(0, idx - 1)]; if (r) { L.select(r.dataset.id); r.scrollIntoView({ block: "nearest" }); } }
    else if (e.key === "Enter" && L.selected && !e.target.closest("button, a, summary")) L.openReader(L.selected);
    else if (e.key === "Escape") L.select(null);
    else if (e.key === "s" && L.selected) { const it = L.byId(L.selected); L.patch(it.id, { starred: !it.starred }); }
  });

  PR.onSettingsSaved = () => L.load();
  // 從閱讀頁按「返回」回來時瀏覽器可能直接用快取的舊頁面：重新取一次，在讀狀態、進度馬上更新
  window.addEventListener("pageshow", (e) => { if (e.persisted) { restorePending = true; restoreView = null; L.load(); } });
  // 等側欄、詳情這些指令碼都載入完再取資料：資料先到、指令碼還沒到時會出錯
  document.addEventListener("DOMContentLoaded", () => {
    PR.loadPrefs().then((p) => { if (p.reader && p.reader.theme) PR.applyTheme(p.reader.theme); PR.useServerUi(p); L.useServerSide(p); }).catch(() => {});
    const cached = PR.libraryNav && PR.libraryNav.cachedList ? PR.libraryNav.cachedList() : null;
    if (cached) { apply(cached, true); restoreReturn(); }
    try {
      const snap = JSON.parse(sessionStorage.getItem("easyread-lib-snap") || "null");
      sessionStorage.removeItem("easyread-lib-snap");
      if (!cached && snap && Date.now() - snap.t < 15000 && validData(snap.d)) apply(snap.d, true);
    } catch (e) { /* 沒有就等下面取 */ }
    L.load();
  });
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const bus = new BroadcastChannel("paperread-tabs-bus");
      bus.addEventListener("message", (e) => {
        if (e.data?.type === "pr:paper-updated" && e.data.pid) {
          const it = L.byId(e.data.pid);
          if (it) {
            if (e.data.title_zh) it.title_zh = e.data.title_zh;
            if (e.data.short_zh) it.short_zh = e.data.short_zh;
            if (e.data.title_en) it.title_en = e.data.title_en;
            if (e.data.meta_override) it.meta_override = e.data.meta_override;
            L.render();
            if (L.selected === e.data.pid && PR.renderDetail) PR.renderDetail();
          }
        }
      });
    } catch (_) {}
  }
})(window.PR);
