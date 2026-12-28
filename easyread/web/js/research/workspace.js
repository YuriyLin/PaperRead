/* PaperRead: research discovery, candidates, and reading paths. */
(function (PR) {
  "use strict";
  const API = "/api/research/v2";
  const S = { items: [], saved: [], candidates: [], summaries: [], reports: [], statuses: [], categories: [], tab: "board", mode: "topic",
    results: [], authors: [], selectedAuthor: null, resultKind: "works", resultAuthor: "", relationRequest: null, hasMore: false, error: "", errorAction: "", checked: new Set(), page: 1, filters: { category: "", status: "", interested: false, pdf: "" }, sort: "added",
    candidateQuery: "", candidateFilter: "all", candidateSort: "added", candidateSelected: new Set(), pathCandidateKeys: null,
    venueQuery: "", venueOptions: [], venueSelected: [], venueWarning: "", venueBusy: false, resultFilters: null, exploreSort: "relevance_score:desc", yearFrom: "", yearTo: "", onlyOA: false, searchReason: "", filterExpanded: false,
    reportTask: null, reportRecord: null, reportQuery: "", reportSort: "latest", vaultConfigured: false, vaultPath: "",
    boardExpanded: new Set(), pathGoalPreset: "foundations",
    pathResults: [], pathTopic: null, pathGoal: null, pathId: "", pathRevision: 0, pathModel: "", pathGeneratedAt: "", pathStartPaper: null,
    pathConfigOpen: false, pathRetryRequest: null, pathView: typeof window.matchMedia === "function" && window.matchMedia("(max-width: 700px)").matches ? "list" : "map", pathShowSequence: true, pathShowRelations: false,
    pathRelations: [], pathRelationError: "", pathRelationsLoading: false, pathSelectedKey: "", pathMapView: { scale: 1, panX: 0, panY: 0 }, pathSaveError: "", pathLatestLoaded: false, pathIncomingStart: null,
    quickPeekTaskId: "", quickPeekRecords: {} };
  const RESEARCH_API = "/api/research/v1";
  const esc = PR.esc;
  const titleHtml = (value, fallback = "") => PR.titleHtml ? PR.titleHtml(value || fallback) : esc(value || fallback);
  function renderTitleNodes(root = document) {
    root.querySelectorAll(".rw-paper h3, .rw-relation-hero h3, h3.rw-quick-peek-title, .rw-path-card h3").forEach((node) => {
      if (node.querySelector(".katex")) return;
      const source = node.dataset.titleSource || node.textContent || "";
      node.dataset.titleSource = source;
      node.innerHTML = titleHtml(source);
    });
  }
  const $ = (sel, root) => PR.$(sel, root || document);
  const $$ = (sel, root) => PR.$$(sel, root || document);
  let quickPeekTrigger = null;
  const byId = (id) => S.items.find((x) => x.id === id);
  const normalizeItems = (items) => (items || []).map((item) => {
    const interested = Boolean(item.starred ?? item.interested);
    return { ...item, starred: interested, interested, status: item.status === "paused" ? "unread" : item.status };
  });
  const statusLabel = (id) => (S.statuses.find((s) => s.id === id) || S.statuses[0] || { label: "待閱讀" }).label; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
  const workId = (work) => {
    const m = String(work.openalex_id || work.id || "").match(/W\d+/);
    return m ? m[0] : "";
  };
  const normalizedTitle = (w) => String(w?.title || "").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const normalizeDoi = (value) => String(value || "").trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").split(/[?#]/, 1)[0].toLowerCase();
  const normalizeArxiv = (value) => String(value || "").trim().replace(/^https?:\/\/(www\.)?arxiv\.org\/(abs|pdf)\//i, "").replace(/^arxiv:/i, "").replace(/v\d+$/i, "").replace(/\.pdf$/i, "").toLowerCase();
  const canonicalOpenAlex = (value) => (String(value || "").match(/(?:openalex\.org\/)?(W\d+)\/?$/i) || [])[1]?.toUpperCase() || "";
  const paperKey = (w) => (w && (w.paper_key || w.key)) ? (w.paper_key || w.key) : w?.doi ? "doi:" + String(w.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").toLowerCase() : w?.arxiv ? "arxiv:" + String(w.arxiv).replace(/v\d+$/i, "").toLowerCase() : workId(w || {}) ? "openalex:" + workId(w) : "title:" + normalizedTitle(w || {});
  const samePaper = (a, b) => {
    if (!a || !b) return false;
    if (a.doi && b.doi && normalizeDoi(a.doi) === normalizeDoi(b.doi)) return true;
    if (a.arxiv && b.arxiv && normalizeArxiv(a.arxiv) === normalizeArxiv(b.arxiv)) return true;
    const aOa = canonicalOpenAlex(a.openalex_id || a.id), bOa = canonicalOpenAlex(b.openalex_id || b.id);
    if (aOa && bOa && aOa === bOa) return true;
    const aTitle = normalizedTitle(a), bTitle = normalizedTitle(b);
    return paperKey(a) === paperKey(b) || (Boolean(aTitle) && aTitle === bTitle);
  };
  const candidateFor = (work) => S.candidates.find((c) => samePaper(c.paper, work));
  const savedFor = (work) => S.saved.find((item) => samePaper(item.metadata || {}, work));
  const dateText = (v) => v ? new Date(v + "T00:00:00").toLocaleDateString(PR.localeTag ? PR.localeTag() : (PR.lang === "en" ? "en-US" : PR.lang === "pt-BR" ? "pt-BR" : "zh-TW"), { month: "numeric", day: "numeric" }) : "";
  const dayIso = (d) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
  const escAttr = (v) => esc(v).replace(/'/g, "&#39;");
  const btn = (label, action, cls = "line", attrs = "") => '<button class="btn sm ' + cls + '" data-action="' + action + '" ' + attrs + '>' + label + "</button>";
  const pathOrderButton = (key, direction, disabled) => {
    const label = direction < 0 ? PR.t("提前") : PR.t("延後");
    const arrow = direction < 0 ? "m4 10 4-4 4 4" : "m4 6 4 4 4-4";
    return '<button type="button" class="btn sm line icon rw-path-order-btn" data-action="path-move-paper" data-path-key="' + escAttr(key) + '" data-direction="' + direction + '" aria-label="' + escAttr(label) + '" title="' + escAttr(label) + '"' + (disabled ? " disabled" : "") + '><svg viewBox="0 0 16 16" aria-hidden="true"><path d="' + arrow + '"></path></svg><span class="rw-sr-only">' + label + '</span></button>';
  };
  function uniqueQueryTerms(lines) {
    const seen = new Set(), output = [];
    for (const token of lines.join(" ").split(/\s+/).filter(Boolean)) {
      const key = token.normalize("NFKC").toLocaleLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (!key || seen.has(key)) continue;
      seen.add(key); output.push(token);
    }
    return output.join(" ");
  }
  function cleanTopicQuery(title) {
    if (!title) return "";
    let s = (PR.titleText ? PR.titleText(title) : String(title)).trim();
    s = s.replace(/\\[a-zA-Z]+(?:\{([^}]*)\})?/g, (m, inner) => inner || "");
    const colonMatch = s.match(/^([A-Za-z0-9_.-]{2,25})\s*:\s*(.+)$/);
    if (colonMatch) {
      const prefix = colonMatch[1], rest = colonMatch[2];
      if (rest.length >= 10 && !/^(?:a|an|the|on|towards?)\b/i.test(prefix)) {
        s = rest;
      }
    }
    s = s.replace(/^(?:a|an|the)\s+/i, "");
    s = s.replace(/^(?:towards?|on|about)\s+/i, "");
    s = s.replace(/^(?:understanding|exploring|investigating|evaluating|advancing|benchmarking|rethinking|improving)\s+/i, "");
    s = s.replace(/^(?:novel|new|efficient|effective|scalable|robust|unified|comprehensive|empirical|comparative|systematic|exploratory)\s+/i, "");
    s = s.replace(/^(?:approach|framework|study|survey|analysis|method|methodology|investigation|evaluation|perspective|architecture|system|paradigm)\s+(?:for|to|on|of|in)\s+/i, "");
    s = s.replace(/^(?:for|to|on|of|in)\s+/i, "");
    s = s.replace(/^(?:a|an|the)\s+/i, "");
    s = s.replace(/[:\-–—]\s*(?:an?\s+)?(?:novel|empirical|comprehensive|systematic|comparative)?\s*(?:approach|framework|study|survey|analysis|perspective|review|benchmarking?|tutorial)\s*$/i, "");
    s = s.replace(/\s+/g, " ").trim();
    return s || String(title).trim();
  }
  const relationTargetId = (work) => {
    const m = String(work?.openalex_id || work?.id || "").match(/W\d+/);
    if (m) return m[0];
    if (work?.doi) return "doi:" + normalizeDoi(work.doi);
    if (work?.arxiv) return "arxiv:" + normalizeArxiv(work.arxiv);
    return "";
  };
  function renderRelationHero() {
    if (!S.relation || !S.relationRequest) return "";
    const rel = S.relationRequest.relation || "related";
    const title = S.relationRequest.title || PR.t("指定論文");
    const relLabels = [
      { id: "related", label: PR.t("相關研究 (Related)") },
      { id: "cited-by", label: PR.t("被引用 (Citations)") },
      { id: "references", label: PR.t("參考文獻 (References)") },
    ];
    const tabs = relLabels.map((item) =>
      '<button type="button" class="btn sm ' + (rel === item.id ? "accent" : "line") + '" data-action="change-relation" data-relation="' + item.id + '"' + (rel === item.id ? ' aria-current="page"' : '') + '>' + item.label + '</button>'
    ).join(" ");

    const topicList = S.relationRequest.topics || [];
    const kwList = S.relationRequest.keywords || [];
    const aiKwList = S.relationRequest.aiKeywords || [];

    let pillsHtml = "";
    if (topicList.length || kwList.length || aiKwList.length) {
      const kwItems = [];
      if (aiKwList.length) {
        kwItems.push('<span class="rw-relation-kw-label">' + PR.t("AI 提煉：") + '</span>');
        for (const kw of aiKwList) {
          kwItems.push('<button type="button" class="rw-keyword-pill ai" data-action="apply-single-kw" data-kw="' + escAttr(kw) + '" title="' + PR.t("以「{kw}」搜尋相關論文", { kw: esc(kw) }) + '">✨ ' + esc(kw) + '</button>');
        }
      }
      if (topicList.length || kwList.length) {
        kwItems.push('<span class="rw-relation-kw-label">' + PR.t("推薦主題：") + '</span>');
        const standardList = [...topicList.slice(0, 3), ...kwList.slice(0, 5)];
        for (const kw of standardList) {
          kwItems.push('<button type="button" class="rw-keyword-pill" data-action="apply-single-kw" data-kw="' + escAttr(kw) + '" title="' + PR.t("以「{kw}」搜尋相關論文", { kw: esc(kw) }) + '">' + esc(kw) + '</button>');
        }
      }
      pillsHtml = '<div class="rw-relation-keywords">' + kwItems.join(" ") + '</div>';
    }

    const aiBtnLabel = S.aiDistillBusy
      ? '<i class="spin"></i> ' + PR.t("正在提煉…")
      : PR.t("AI 提煉主題關鍵字");
    const aiBtn = '<button type="button" class="btn sm line" data-action="ai-distill-keywords"' + (S.aiDistillBusy ? ' disabled aria-busy="true"' : '') + '>' + aiBtnLabel + '</button>';

    return '<section class="rw-relation-hero"><div class="rw-relation-hero-main"><span class="rw-chip oa">' + PR.t("以文探索研究") + '</span><h3>' + titleHtml(title) + '</h3><div class="rw-relation-tabs">' + tabs + '</div>' + pillsHtml + '</div><div class="rw-relation-hero-actions">' + aiBtn + '<button type="button" class="btn sm line" data-action="switch-to-topic-search">' + PR.t("改用關鍵字搜尋") + '</button></div></section>';
  }
  function pathGoalOptions() {
    return [
      { id: "foundations", label: PR.t("建立基礎概念"), description: PR.t("先補足背景、先備知識與入門論文。"), value: PR.t("建立基礎概念，先補足必要背景與先備知識。") },
      { id: "methods", label: PR.t("理解主流方法"), description: PR.t("掌握代表性架構、技術設計與方法演進。"), value: PR.t("理解主流方法，掌握代表性架構、技術設計與方法演進。") },
      { id: "paper", label: PR.t("深入目前論文"), description: PR.t("先補足這篇論文需要的背景，再延伸相關研究。"), value: PR.t("深入目前論文，先補足必要背景，再延伸閱讀相關研究。") },
      { id: "compare", label: PR.t("比較研究方法"), description: PR.t("安排不同方法、資料集與評估方式可比較的論文。"), value: PR.t("比較研究方法，聚焦方法、資料集與評估條件的差異。") },
      { id: "directions", label: PR.t("探索研究方向"), description: PR.t("關注最新研究、限制、研究缺口與延伸方向。"), value: PR.t("探索研究方向，關注最新成果、研究限制與可能的延伸方向。") }
    ];
  }

  async function init() {
    try {
      const lib = await PR.api("/api/library");
      PR.token = lib.token;
      const data = await PR.api(API);
      Object.assign(S, { items: normalizeItems(data.items), saved: data.saved || [], candidates: data.candidates || [], summaries: data.summaries || [], statuses: (data.statuses || []).filter((x) => x.id !== "paused"), categories: data.categories || [] });
      if (S.tab === "path") {
        await loadLatestPath();
        const retryId = new URLSearchParams(location.search).get("retry_task");
        if (retryId) {
          const current = await PR.api(API + "/reading-path/tasks/current").catch(() => null);
          const request = current?.task?.id === retryId ? current.task.request : null;
          if (request) {
            S.pathRetryRequest = request;
            S.pathTopic = request.topic || ""; S.pathGoal = request.goal || ""; S.pathConfigOpen = true;
            const start = request.start_paper || {};
            const params = new URLSearchParams(location.search);
            if (start.title) params.set("start_title", start.title);
            if (start.doi) params.set("start_doi", start.doi);
            if (start.openalex_id) params.set("start_openalex", start.openalex_id);
            history.replaceState({}, "", "/research?" + params.toString());
          }
        }
      }
      paint();
      if (S.tab === "matrix") {
        Promise.all([refreshReports(), window.PRMatrix ? window.PRMatrix.loadList().then(() => renderMatrixTab()) : Promise.resolve()]).catch((error) => { S.reportError = error.message || String(error); renderMatrixTab(); });
      }
      if (S.tab === "radar" && window.PRRadar) window.PRRadar.load();
      if (S.tab === "explore") {
        if (S.relationTarget) {
          const { id, relation, title, doi } = S.relationTarget;
          await loadRelation(id, relation, title, doi);
        } else if (S.query) {
          await search();
        }
      }
      poll();
    } catch (e) {
      const alerts = $("#rw-alerts");
      if (alerts) alerts.innerHTML = '<div class="rw-error" role="alert">' + PR.t("無法載入研究工作區：{message}", { message: PR.t(e.message) }) + ' <a class="linkish" href="/research">' + PR.t("重試") + '</a></div>';
      const board = $("[data-view='board']");
      if (board) board.innerHTML = '<div class="rw-empty">' + PR.t("研究工作區暫時無法載入。") + '</div>';
    }
  }
  function poll() {
    clearTimeout(S.poll);
    S.poll = setTimeout(async () => {
      try {
        const lib = await PR.api("/api/library");
        const data = await PR.api(API);
        S.items = normalizeItems(lib.items || data.items); S.saved = data.saved || []; S.candidates = data.candidates || S.candidates; S.summaries = data.summaries || S.summaries;
        S.statuses = (data.statuses || S.statuses).filter((x) => x.id !== "paused");
        if ($(".rw-candidate-more[open], .rw-cand-menu[open]") || (document.activeElement?.closest(".rw-view") && document.activeElement.matches("input,select,textarea"))) S.pendingRender = true;
        else renderActive();
      } catch (_) { /* keep last known view while the local service reconnects */ }
      poll();
    }, 7000);
  }
  // 已整理摘要 lives under 候選清單, so that tab stays highlighted there.
  const navTab = (tab) => tab === "summaries" ? "candidates" : tab;
  let shownTab = "";
  function markTabs() {
    $$(".rw-tabs [data-tab]").forEach((b) => {
      const on = b.dataset.tab === navTab(S.tab);
      b.classList.toggle("on", on);
      b.setAttribute?.("aria-selected", String(on));
      if (b.tabIndex !== undefined) b.tabIndex = on ? 0 : -1;
      // The strip scrolls sideways on narrow windows; bring a newly opened tab into view once.
      if (on && shownTab !== S.tab && b.parentElement?.scrollTo) {
        b.parentElement.scrollTo({ left: b.offsetLeft - (b.parentElement.clientWidth - b.offsetWidth) / 2 });
      }
    });
    shownTab = S.tab;
  }
  function onTabKey(e) {
    const tab = e.target?.closest?.(".rw-tabs [data-tab]");
    if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const tabs = [...$$(".rw-tabs [data-tab]")], at = tabs.indexOf(tab);
    const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1
      : (at + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    e.preventDefault();
    switchTab(tabs[next].dataset.tab);
    tabs[next].focus();
  }
  function paint() {
    markTabs();
    $$(".rw-view").forEach((v) => { v.hidden = v.dataset.view !== S.tab; });
    renderActive();
    $("[data-count='active']").textContent = allTasks().filter((i) => i.status !== "done").length || "";
    $("[data-count='candidates']").textContent = S.candidates.length || "";
    $$("[data-count='summaries']").forEach((n) => { n.textContent = S.summaries.length || ""; });
  }
  function renderRadar() {
    if (window.PRRadar) window.PRRadar.render();
  }
  function renderActive() {
    ({ explore: renderExplore, candidates: renderCandidates, summaries: renderSummaries, matrix: renderMatrixTab, radar: renderRadar, board: renderBoard, path: renderPath }[S.tab] || renderExplore)();
    renderTitleNodes();
    $("[data-count='active']").textContent = allTasks().filter((i) => i.status !== "done").length || "";
    $("[data-count='candidates']").textContent = S.candidates.length || "";
    $$("[data-count='summaries']").forEach((n) => { n.textContent = S.summaries.length || ""; });
  }
  function switchTab(tab) {
    if (tab !== "board") closeQuickPeek(false);
    S.tab = tab;
    markTabs();
    $$(".rw-view").forEach((v) => { v.hidden = v.dataset.view !== tab; });
    if (tab === "path" && !S.pathLatestLoaded) loadLatestPath().finally(renderActive);
    else renderActive();
    if (tab === "matrix") {
      refreshReports();
      if (window.PRMatrix && !window.PRMatrix.state.activeMatrix && !window.PRMatrix.state.loading) {
        window.PRMatrix.loadList().then(() => renderMatrixTab());
      }
    }
    if (tab === "radar" && window.PRRadar) window.PRRadar.load();
  }
  function renderExplore() {
    const host = $("[data-view='explore']");
    const relationHero = renderRelationHero();
    const modeButtons = [["topic", "主題探索"], ["conference", "會議／期刊"]] // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
      .map(([id, label]) => '<button data-mode="' + id + '" class="' + (S.mode === id ? "on" : "") + '">' + label + "</button>").join("");
    let extra = "";
    if (S.mode === "conference") extra = '<span class="rw-source">可輸入一個或多個來源，例如 ICCV、ECCV、CVPR。</span>'; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    let html = relationHero + '<div class="rw-panel"><form class="rw-toolbar" id="rw-search"><div class="rw-mode">' + modeButtons + '</div>' +
      '<input class="rw-search" id="rw-query" placeholder="' + (S.mode === "conference" ? "研究主題或關鍵字（可留空）" : "輸入研究概念或問題") + '" value="' + escAttr(S.query || "") + '">' + /* i18n-dom: shared DOM translator localizes rendered UI text. */
      '<input id="rw-year-from" type="number" min="1800" max="2100" aria-label="起始年份" placeholder="起始年" value="' + escAttr(S.yearFrom || "") + '" style="width:94px"><input id="rw-year-to" type="number" min="1800" max="2100" aria-label="結束年份" placeholder="結束年" value="' + escAttr(S.yearTo || "") + '" style="width:94px"><label class="rw-check"><input type="checkbox" id="rw-oa"' + (S.onlyOA ? " checked" : "") + '>有公開 PDF</label><select id="rw-sort"><option value="relevance_score:desc"' + (S.exploreSort === "relevance_score:desc" ? " selected" : "") + '>相關性</option><option value="publication_date:desc"' + (S.exploreSort === "publication_date:desc" ? " selected" : "") + '>最新</option><option value="cited_by_count:desc"' + (S.exploreSort === "cited_by_count:desc" ? " selected" : "") + '>引用數</option></select>' + /* i18n-dom: shared DOM translator localizes rendered UI text. */
       (S.mode === "topic" ? '<button class="btn line" type="button" data-action="ai-query">AI 產生搜尋關鍵字</button>' : '') + '<button class="btn accent" type="submit">搜尋</button></form>' + renderSourceFilter() + (S.mode === "conference" ? extra + '<div class="rw-source">' + PR.t("OpenAlex 書目資料可用於篩選出版來源；需核對正式出版狀態時，卡片會保留可查證的來源與 DOI 資訊。") + '</div>' : '<div class="rw-source">' + PR.t("主題搜尋以 OpenAlex 公開書目資料為基礎；引用關係的涵蓋範圍依資料來源而異。") + '</div>') + '</div>'; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    if (S.error) html += '<div class="rw-error">' + esc(S.error) + ' <button class="linkish" data-action="' + escAttr(S.errorAction || "retry-search") + '">重試</button></div>'; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    if (S.stale) html += '<div class="rw-stale"><span>' + PR.t("目前顯示上次成功取得的結果。") + '</span> ' + esc(S.staleError || "") + "</div>"; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    if (S.warning) html += '<div class="rw-stale">' + esc(S.warning) + "</div>"; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    if (S.loadingSearch) html += '<div class="rw-results" aria-live="polite">' + Array.from({ length: 6 }, () => '<article class="rw-card rw-paper rw-skeleton"><i></i><i></i><i></i></article>').join("") + '</div><p class="rw-source">正在查詢論文來源…</p>'; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    if (S.results.length) html += '<div class="rw-toolbar"><span class="rw-source">' + PR.t("合併後 {n} 篇", { n: S.resultCount == null ? S.results.length : S.resultCount }) + checkedLabel() + '</span><span class="grow"></span>' + Object.entries(S.providerStatus || {}).map(([name, status]) => '<span class="rw-provider ' + escAttr(status) + '">' + esc(name) + ': ' + PR.t(status === "loading" ? "查詢中" : status === "failed" ? "未連線" : "完成") + '</span>').join("") + '</div><div class="rw-results">' + S.results.map(workCard).join("") + "</div>" + (S.hasMore && S.page < 100 ? '<div class="rw-toolbar" style="justify-content:center;margin-top:16px">' + btn("載入更多論文", "next-page") + "</div>" : ""); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    else if (!S.error && !S.loadingSearch) html += '<div class="rw-empty">' + (S.searchReason === "not-found" ? "找不到此 DOI 或論文識別資料；請確認輸入內容，或改用標題關鍵字搜尋。" : "輸入研究概念開始探索論文。") + "</div>"; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    host.innerHTML = html;
  }
  function renderSourceFilter() {
    const selected = new Set(S.venueSelected.map((s) => s.id));
    const types = { conference: "會議", journal: "期刊", "book series": "書籍系列", repository: "典藏庫", "ebook platform": "電子書平臺" }; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    const loc = PR.localeTag ? PR.localeTag() : undefined;
    const choices = S.venueOptions.map((s) => '<label class="rw-source-option"><input type="checkbox" data-source-choice="' + escAttr(s.id) + '"' + (selected.has(s.id) ? " checked" : "") + '><span>' + esc(s.name) + '<small>' + esc((s.matched_queries || []).join(" / ")) + ' · ' + esc(PR.t(types[s.type] || s.type || "來源類型未提供")) + ' · ' + esc(PR.t("OpenAlex 收錄 {n} 篇", { n: s.works_count == null ? PR.t("未提供") : s.works_count.toLocaleString(loc) })) + '</small></span></label>').join(""); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    return '<div class="rw-source-filter"><label for="rw-venue-query">出版來源</label><input id="rw-venue-query" value="' + escAttr(S.venueQuery) + '" placeholder="ICCV、ECCV、CVPR"><button type="button" class="btn sm line" data-action="search-sources"' + (S.venueBusy ? " disabled" : "") + '>' + PR.t(S.venueBusy ? "正在查詢…" : "加入出版來源") + '</button><span class="rw-source">' + PR.t("已選 {n} 個來源", { n: S.venueSelected.length }) + '</span>' + (S.venueSelected.length ? btn("清除選取", "clear-source", "line") : "") + '</div>' + (choices ? '<div class="rw-source-options">' + choices + '</div>' : "") + (S.venueWarning ? '<div class="rw-stale">' + esc(S.venueWarning) + '</div>' : ""); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
  }
  function alreadyInLibrary(w) {
    const saved = savedFor(w || {});
    if (saved?.library_id) {
      const linked = S.items.find((item) => item.id === saved.library_id);
      if (linked) return linked;
    }
    const doi = normalizeDoi(w?.doi), arxiv = normalizeArxiv(w?.arxiv);
    const openalex = canonicalOpenAlex(w?.openalex_id || w?.id);
    const key = paperKey(w || {});
    const exact = S.items.find((item) => {
      const itemDoi = normalizeDoi(item.doi), itemArxiv = normalizeArxiv(item.arxiv);
      const itemOpenAlex = canonicalOpenAlex(item.openalex_id);
      return (doi && itemDoi === doi) || (arxiv && itemArxiv === arxiv) ||
        (openalex && itemOpenAlex === openalex) || (key && item.paper_ref === key);
    });
    if (exact) return exact;

    // Imported metadata can be incomplete or normalized differently across sources.
    // Only fall back to a title match when it is unique and publication years do not conflict.
    const title = normalizedTitle({ title: w?.title || w?.title_en || w?.title_zh });
    if (!title) return undefined;
    const matches = S.items.filter((item) => {
      const itemTitle = normalizedTitle({ title: item.title_en || item.title_zh || item.short_zh });
      if (itemTitle !== title) return false;
      return !w?.year || !item.year || String(w.year) === String(item.year);
    });
    return matches.length === 1 ? matches[0] : undefined;
  }
  function checkedLabel() {
    const time = PR.shortTime(S.checkedAt);
    return time ? " · " + esc(time) : "";
  }
  function workCard(w) {
    const key = paperKey(w), inCandidate = Boolean(candidateFor(w));
    const loc = PR.localeTag ? PR.localeTag() : undefined;
    const citations = w.cited_by_count == null ? PR.t("引用數未提供") : PR.t("引用 {n}", { n: Number(w.cited_by_count).toLocaleString(loc) }); // i18n-ok: Research 工作區依產品規格固定使用繁體中文。
    const metadata = [w.authors, w.year, w.venue, citations].filter(Boolean).map(esc).join(" · ");
    const targetId = relationTargetId(w);
    const relationBtn = targetId ? btn(PR.t("關聯研究"), "explore-relation", "line", 'data-work="' + escAttr(targetId) + '" data-title="' + escAttr(w.title || "") + '" data-doi="' + escAttr(w.doi || "") + '"') : "";
    return '<article class="rw-card rw-paper"><h3>' + titleHtml(w.title) + '</h3><div class="meta">' + metadata + '</div><div>' + (w.pdf_url ? '<span class="rw-chip oa">' + PR.t("有公開 PDF") + '</span>' : w.is_oa ? '<span class="rw-chip">' + PR.t("可公開取用，PDF 未確認") + '</span>' : '<span class="rw-chip">' + PR.t("公開 PDF 未確認") + '</span>') + (w.publication_type ? '<span class="rw-chip">' + PR.t("書目類型：") + esc(w.publication_type) + '</span>' : "") + (inCandidate ? '<span class="rw-chip">' + PR.t("候選論文") + '</span>' : "") + '</div><p class="abstract">' + esc(w.abstract || PR.t("來源未提供摘要。")) + '</p>' + (w.recommendation_reason ? '<div class="rw-source"><span>' + PR.t("推薦依據：") + '</span> ' + esc(w.recommendation_reason) + '</div>' : "") + '<div class="rw-source"><span>' + PR.t("資料來源：") + '</span> ' + esc((w.sources || [w.source || "OpenAlex"]).join((PR.lang === "en" || PR.lang === "pt-BR") ? ", " : "、")) /* i18n-ok */ + checkedLabel() + '</div><div class="actions">' + btn(inCandidate ? PR.t("移出候選") : PR.t("加入候選"), "candidate", inCandidate ? "line" : "accent", 'data-key="' + escAttr(key) + '"') + relationBtn + (w.url ? '<a class="btn sm line" target="_blank" rel="noopener" href="' + escAttr(w.url) + '">' + PR.t("論文來源") + '</a>' : "") + "</div></article>";
  }
  function candidateStateIcon(kind) {
    const body = {
      ok: '<circle cx="8" cy="8" r="6"/><path d="M5.4 8.2l1.8 1.8 3.5-3.8"/>',
      running: '<circle cx="8" cy="8" r="5.5" stroke-opacity=".28"/><path d="M8 2.5A5.5 5.5 0 0 1 13.5 8"/>',
      failed: '<path d="M8 2.4L14 13H2L8 2.4z"/><path d="M8 6.4v3.1M8 11.4h.01"/>',
      pending: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8v3.4l2.3 1.4"/>',
      unlinked: '<circle cx="8" cy="8" r="6"/><path d="M8 5.2v3.3M8 10.9h.01"/>',
      unqueued: '<path d="M4.5 2.5h7a1 1 0 0 1 1 1v10L8 10.8 3.5 13.5v-10a1 1 0 0 1 1-1z"/>',
      summary: '<path d="M8 2l1.4 3.4L13 6.8 9.4 8.2 8 11.6 6.6 8.2 3 6.8l3.6-1.4L8 2z"/>',
      default: '<path d="M4.5 2h5l3 3v9a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z"/><path d="M9.5 2v3h3"/>',
    }[kind] || "";
    return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + "</svg>";
  }
    const MORE_DOTS_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.5" cy="8" r="1.1"/></svg>';
    const VENUE_MAP = [
      [/^arXiv\b/i, "arXiv"],
      [/Conference on Computer Vision and Pattern Recognition|\bCVPR\b/i, "CVPR"],
      [/AAAI Conference on Artificial Intelligence|\bAAAI\b/i, "AAAI"],
      [/Association for Computational Linguistics|\bACL\b/i, "ACL"],
      [/Robotics,\s*Automation and Mechatronics|\bIEEE\s*RAM\b|\(RAM\)/i, "IEEE RAM"],
      [/International Conference on Computer Vision|\bICCV\b/i, "ICCV"],
      [/European Conference on Computer Vision|\bECCV\b/i, "ECCV"],
      [/Neural Information Processing Systems|\bNeurIPS\b|\bNIPS\b/i, "NeurIPS"],
      [/International Conference on Learning Representations|\bICLR\b/i, "ICLR"],
      [/International Conference on Machine Learning|\bICML\b/i, "ICML"],
      [/Empirical Methods in Natural Language Processing|\bEMNLP\b/i, "EMNLP"],
      [/International Journal of Computer Applications/i, "IJCA"],
    ];
  function simplifyVenue(raw) {
    let s = String(raw || "").trim();
    if (!s) return "";
    // Collapse duplicated venue strings joined by " / " or " - " (e.g. OpenAlex CVPR Proceedings duplicate)
    const parts = s.split(/\s+-\s+|\s*\/\s*/).map((x) => x.trim()).filter(Boolean);
    if (parts.length >= 2 && parts[0] && parts[parts.length - 1] && parts[0].toLowerCase() === parts[parts.length - 1].toLowerCase()) {
      s = parts[0];
    }
    for (const [re, label] of VENUE_MAP) {
      if (re.test(s)) return label;
    }
    return s;
  }
  function formatAuthors(raw, maxCount = 3) {
    const parts = String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return "";
    const normalized = [];
    const singleLatinToken = /^[A-Z][a-zA-Z'’-]+$/;
    for (let i = 0; i < parts.length; i++) {
      const cur = parts[i];
      const next = parts[i + 1];
      if (next && singleLatinToken.test(cur) && singleLatinToken.test(next)) {
        normalized.push(next + " " + cur);
        i++;
      } else {
        normalized.push(cur);
      }
    }
    const sep = PR.lang === "en" ? ", " : ", "; // i18n-ok: author separator
    if (normalized.length > maxCount) {
      const hasCjk = normalized.some((n) => /[\u4e00-\u9fff]/.test(n));
      const suffix = hasCjk && !(PR.lang === "en" || PR.lang === "pt-BR") ? " 等" : " et al."; // i18n-ok: standard bibliographic suffix
      return normalized.slice(0, maxCount).join(sep) + suffix;
    }
    return normalized.join(sep);
  }
  function extractCandidateSummaryPreview(record) {
    const md = String(record?.summary_markdown || "").trim();
    // i18n-ok: regex backtick strip does not contain UI prose
    if (md) {
      const lines = md.split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !/^#{1,6}\s+/.test(line))
        .map((line) => line
          .replace(/^[-*•]\s+/, "")
          .replace(/\*\*(.*?)\*\*/g, "$1")
          .replace(/__(.*?)__/g, "$1")
          .replace(new RegExp("`([^`]+)`", "g"), "$1")
          .replace(/\s+/g, " ")
          .trim())
        .filter(Boolean);
      const text = lines.join(" ");
      if (text) return { text, isStructured: true };
    }
    return { text: String(record?.paper?.abstract || "").trim(), isStructured: false };
  }
  function cleanPdfError(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const parts = s
      .replace(/[。．]+[；;，,、]+/g, "；") // i18n-ok: punctuation
      .replace(/[；;，,、]+[。．]+/g, "；") // i18n-ok: punctuation
      .split(/[；;]+/)
      .map((x) => x.replace(/^[\s。．；;，,、]+|[\s。．；;，,、]+$/g, "").trim())
      .filter(Boolean);
    const noPdfRe = /沒有可公開下載的\s*PDF|沒找到能下載的\s*PDF|找不到可下載的公開\s*PDF/;
    const unique = [];
    let sawNoPdf = false;
    for (const part of parts) {
      if (noPdfRe.test(part)) {
        if (sawNoPdf) continue;
        sawNoPdf = true;
      }
      if (!unique.includes(part)) unique.push(part);
    }
    return unique.join("；"); // i18n-ok: separator
  }
  function candidateStatusMeta(record) {
    const w = record?.paper || {};
    const paper = alreadyInLibrary(w);
    const saved = savedFor(w);
    const pdfState = saved?.pdf_state || "";
    if (paper) {
      return {
        icon: "ok", tone: "ok",
        label: PR.t("已在看板"),
        help: PR.t("論文已匯入文獻庫並位於閱讀看板，可直接開啟閱讀。"),
        bucket: "queued", sortRank: 1, inBoard: true, paper, saved, pdfState,
      };
    }
    if (pdfState === "running") {
      return {
        icon: "running", tone: "accent",
        label: PR.t("PDF 處理中"),
        help: PR.t("正在下載並匯入 PDF，完成後即可開啟閱讀或比較。"),
        bucket: "queued", sortRank: 2, inBoard: true, paper, saved, pdfState,
      };
    }
    if (pdfState === "failed") {
      const cleanedErr = saved?.pdf_error ? cleanPdfError(PR.t(saved.pdf_error)) : "";
      return {
        icon: "failed", tone: "danger",
        label: PR.t("無公開 PDF"),
        help: cleanedErr || PR.t("找不到可公開下載的 PDF，可點選卡片上的「上傳」連結手動附加 PDF，或至閱讀看板重試。"),
        bucket: "attention", sortRank: 0, inBoard: true, paper, saved, pdfState,
      };
    }
    if (pdfState === "pending") {
      return {
        icon: "pending", tone: "warn",
        label: PR.t("等待 PDF"),
        help: PR.t("已加入閱讀看板，PDF 尚在等待處理。"),
        bucket: "queued", sortRank: 3, inBoard: true, paper, saved, pdfState,
      };
    }
    if (pdfState === "imported") {
      return {
        icon: "unlinked", tone: "warn",
        label: PR.t("待連結項目"),
        help: PR.t("PDF 已標記匯入，但找不到對應的文獻項目；請重新整理文獻庫確認。"),
        bucket: "attention", sortRank: 0, inBoard: true, paper, saved, pdfState,
      };
    }
    if (!saved) {
      return {
        icon: "unqueued", tone: "muted",
        label: PR.t("待篩選"),
        help: PR.t("尚未加入閱讀看板；加入後會自動尋找公開 PDF 供精讀與全文比較。"),
        bucket: "unqueued", sortRank: 4, inBoard: false, paper, saved, pdfState,
      };
    }
    return {
      icon: "default", tone: "muted",
      label: PR.t("已在看板"),
      help: PR.t("已加入閱讀看板，尚未取得全文 PDF。"),
      bucket: "queued", sortRank: 3, inBoard: true, paper, saved, pdfState,
    };
  }
  function renderCandidates() {
    const host = $("[data-view='candidates']"), records = S.candidates || [];
    const keySet = new Set(records.map((r) => r.paper_key));
    for (const k of Array.from(S.candidateSelected)) {
      if (!keySet.has(k)) S.candidateSelected.delete(k);
    }
    const enriched = records.map((record, addedIndex) => ({
      record,
      addedIndex,
      meta: candidateStatusMeta(record),
      preview: extractCandidateSummaryPreview(record),
    }));
    const counts = {
      all: enriched.length,
      unqueued: enriched.filter((x) => x.meta.bucket === "unqueued").length,
      queued: enriched.filter((x) => x.meta.bucket === "queued").length,
      attention: enriched.filter((x) => x.meta.bucket === "attention").length,
      summarizing: enriched.filter((x) => !x.record.summary_markdown && ["queued", "running"].includes(x.record.summary_status)).length,
    };
    const activeFilter = S.candidateFilter || "all";
    const query = String(S.candidateQuery || "").trim().toLowerCase();
    const visible = enriched.filter(({ record, meta, preview }) => {
      if (activeFilter !== "all" && meta.bucket !== activeFilter) return false;
      if (!query) return true;
      const w = record.paper || {};
      const hay = [w.title, w.authors, w.year, w.venue, preview.text, w.abstract].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(query);
    }).slice().sort((a, b) => {
      if (S.candidateSort === "year_desc") {
        return (Number(b.record.paper?.year || 0) - Number(a.record.paper?.year || 0)) || (a.addedIndex - b.addedIndex);
      }
      if (S.candidateSort === "status") {
        return (a.meta.sortRank - b.meta.sortRank) || (a.addedIndex - b.addedIndex);
      }
      return a.addedIndex - b.addedIndex;
    });

    const progressNotice = counts.summarizing > 0
      ? '<div class="rw-cand-progress" role="status"><i class="spin"></i> ' + esc(PR.t("正在背景整理 {n} 篇來源摘要…", { n: counts.summarizing })) + '</div>'
      : '';

    const filterPills = [
      { id: "all", label: PR.t("全部"), count: counts.all, icon: "", tone: "" },
      { id: "unqueued", label: PR.t("待篩選"), count: counts.unqueued, icon: "unqueued", tone: "muted" },
      { id: "queued", label: PR.t("已在看板"), count: counts.queued, icon: "ok", tone: "ok" },
      { id: "attention", label: PR.t("需留意"), count: counts.attention, icon: "failed", tone: "danger" },
    ].map((f) => '<button type="button" class="rw-cand-filter' + (activeFilter === f.id ? " is-active" : "") + '" data-action="cand-filter" data-filter="' + f.id + '" aria-pressed="' + (activeFilter === f.id) + '">' + (f.icon ? '<span class="rw-cand-legend is-' + f.tone + '" aria-hidden="true">' + candidateStateIcon(f.icon) + '</span>' : '') + esc(f.label) + ' <span class="rw-cand-fcount">' + f.count + '</span></button>').join("");

    const toolbar = records.length
      ? '<div class="rw-cand-bar">' +
        '<input class="rw-search" type="search" data-cand-search value="' + escAttr(S.candidateQuery || "") + '" placeholder="' + escAttr(PR.t("搜尋標題、作者、年份或摘要…")) + '">' +
        '<div class="rw-cand-filters" role="group" aria-label="' + escAttr(PR.t("依狀態篩選")) + '">' + filterPills + '</div>' +
        '<select class="rw-matrix-select rw-cand-sort" data-cand-sort aria-label="' + escAttr(PR.t("候選排序")) + '">' +
        '<option value="added"' + (S.candidateSort === "added" ? " selected" : "") + '>' + PR.t("依加入時間") + '</option>' +
        '<option value="year_desc"' + (S.candidateSort === "year_desc" ? " selected" : "") + '>' + PR.t("依年份新→舊") + '</option>' +
        '<option value="status"' + (S.candidateSort === "status" ? " selected" : "") + '>' + PR.t("依狀態") + '</option>' +
        '</select></div>'
      : '';

    const selCount = S.candidateSelected.size;
    const batchBar = selCount > 0
      ? '<div class="rw-cand-batch" role="region" aria-label="' + escAttr(PR.t("批次操作")) + '">' +
        '<span class="rw-cand-batch-count">' + esc(PR.t("已選取 {n} 篇", { n: selCount })) + '</span>' +
        '<button type="button" class="linkish" data-action="cand-select-all">' + PR.t("全選目前篩選") + '</button>' +
        '<button type="button" class="linkish" data-action="cand-clear-selection">' + PR.t("取消選取") + '</button>' +
        '<span class="grow"></span>' +
        '<button type="button" class="btn sm line" data-action="cand-batch-queue">' + PR.t("批次加入閱讀看板") + '</button>' +
        '<button type="button" class="btn sm accent" data-action="cand-batch-path">' + PR.t("以此 {n} 篇規劃閱讀路徑", { n: selCount }) + '</button>' +
        '<button type="button" class="btn sm line rw-m-danger" data-action="cand-batch-remove">' + PR.t("移除候選") + '</button>' +
        '</div>'
      : '';

    const cardsHtml = visible.map(({ record, meta, preview }) => {
      const w = record.paper || {}, paper = meta.paper, saved = meta.saved, id = paper?.id || "";
      const checked = S.candidateSelected.has(record.paper_key);
      const hasSummary = Boolean(record.summary_markdown);
      const summaryControl = hasSummary
        ? btn(PR.t("檢視摘要"), "view-summary", id ? "line" : "accent", 'data-key="' + escAttr(record.paper_key) + '"')
        : record.summary_status === "failed"
          ? btn(PR.t("重試整理摘要"), "retry-summary", "line", 'data-key="' + escAttr(record.paper_key) + '"')
          : ["queued", "running"].includes(record.summary_status)
            ? "" : btn(PR.t("整理摘要"), "retry-summary", "line", 'data-key="' + escAttr(record.paper_key) + '"');
      const primaryReadAction = id
        ? '<a class="btn sm accent" href="/read/' + escAttr(id) + '">' + PR.t("開啟閱讀") + '</a>'
        : btn(PR.t("加入閱讀看板"), "queue", hasSummary ? "line" : "accent", 'title="' + escAttr(PR.t("加入閱讀看板並取得 PDF")) + '" data-key="' + escAttr(record.paper_key) + '"');

      const uploadKey = saved?.paper_key || record.paper_key;
      const summaryStatus = !hasSummary && ["queued", "running", "failed"].includes(record.summary_status)
        ? '<div class="rw-state" role="status">' + (record.summary_status === "failed"
          ? esc(PR.t("摘要整理失敗：{message}", { message: record.summary_error ? PR.t(record.summary_error) : PR.t("請重試。") }))
          : '<i class="spin"></i> ' + (record.summary_status === "running" ? PR.t("AI 正在整理摘要…") : PR.t("已加入背景摘要佇列…"))) + '</div>'
        : meta.pdfState === "failed"
          ? '<div class="rw-cand-inline-hint"><button type="button" class="linkish rw-cand-upload-link" data-action="attach-pdf" data-key="' + escAttr(uploadKey) + '">' + PR.t("未找到公開 PDF · 點此上傳") + '</button></div>'
          : "";

      const moreActions = (w.url ? '<a class="btn sm line" href="' + escAttr(w.url) + '" target="_blank" rel="noopener">' + PR.t("開啟來源連結") + '</a>' : "")
        + (hasSummary
          ? btn(PR.t("下載"), "download-summary", "line", 'data-key="' + escAttr(record.paper_key) + '"')
            + btn(PR.t("匯入 Obsidian"), "export-summary-vault", "line", 'data-key="' + escAttr(record.paper_key) + '"')
            + btn(PR.t("重新整理摘要"), "candidate-summary", "line", 'data-key="' + escAttr(record.paper_key) + '" data-force-summary="1"')
          : "")
        + '<hr>'
        + btn(PR.t("移出候選"), "remove-candidate", "line rw-m-danger", 'data-key="' + escAttr(record.paper_key) + '"');

      const stateIcon = '<span class="rw-state-icon is-' + meta.tone + '" tabindex="0" role="img" aria-label="' + escAttr(meta.label + ": " + meta.help) + '">' + candidateStateIcon(meta.icon) + '<span class="rw-state-tip" role="tooltip"><strong>' + esc(meta.label) + '</strong><span>' + esc(meta.help) + '</span></span></span>';
      const venueShort = simplifyVenue(w.venue);
      const venueLine = [w.year, venueShort].filter(Boolean).join(" · ");
      const authorsShort = formatAuthors(w.authors, 3);
      const previewText = preview.text || PR.t("來源未提供摘要。");

      return '<article class="rw-card rw-paper rw-candidate-card' + (meta.inBoard ? " is-in-board" : "") + (id ? " is-in-library" : "") + (hasSummary ? " has-summary" : "") + (checked ? " is-selected" : "") + '"' + (hasSummary ? ' data-summary-card="' + escAttr(record.paper_key) + '"' : '') + '>' +
        '<div class="rw-candidate-top">' +
          '<label class="rw-cand-check" title="' + escAttr(PR.t("選取此論文")) + '"><input type="checkbox" data-cand-select value="' + escAttr(record.paper_key) + '"' + (checked ? " checked" : "") + ' aria-label="' + escAttr(PR.t("選取：{title}", { title: w.title || PR.t("未命名論文") })) + '"></label>' +
          '<div class="rw-cand-top-right">' +
            stateIcon +
            '<details class="rw-m-menu rw-cand-menu">' +
              '<summary class="rw-m-iconbtn" title="' + escAttr(PR.t("候選操作")) + '" aria-label="' + escAttr(PR.t("候選操作")) + '">' + MORE_DOTS_SVG + '</summary>' +
              '<div class="menu-list">' + moreActions + '</div>' +
            '</details>' +
          '</div>' +
        '</div>' +
        '<h3>' + titleHtml(w.title || PR.t("未命名論文")) + '</h3>' +
        (venueLine ? '<div class="rw-cand-venue" title="' + escAttr([w.year, w.venue].filter(Boolean).join(" · ")) + '">' + esc(venueLine) + '</div>' : '') +
        (authorsShort ? '<div class="rw-cand-authors" title="' + escAttr(w.authors || "") + '">' + esc(authorsShort) + '</div>' : '') +
        '<p class="abstract' + (preview.isStructured ? ' is-summary-preview' : '') + '">' + esc(previewText) + '</p>' +
        summaryStatus +
        '<div class="actions rw-candidate-actions">' + (id ? primaryReadAction + summaryControl : summaryControl + primaryReadAction) + '</div>' +
      '</article>'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
    }).join("");

    const emptyMsg = !records.length
      ? '<div class="rw-empty">' + PR.t("候選清單目前是空的。先到研究探索搜尋，再按「加入候選」。") + '</div>'
      : (!visible.length
        ? '<div class="rw-empty">' + PR.t("找不到符合篩選條件的候選論文。") + '</div>'
        : '<div class="rw-results rw-cand-grid">' + cardsHtml + '</div>');

    host.innerHTML = '<div class="rw-section-head"><div><h2>' + PR.t("候選論文") + '</h2><p>' + PR.t("背景自動整理來源重點摘要；欲精讀或全文比較，請先加入閱讀看板。") + '</p>' + progressNotice + '</div><div class="actions"><button class="btn accent" data-tab="path">' + PR.t("規劃閱讀路徑") + '</button></div></div>' + toolbar + batchBar + emptyMsg; /* i18n-dom: shared DOM translator localizes rendered UI text. */
  }

  function renderSummaries() {
    const host = $("[data-view='summaries']"), records = S.summaries || [];
    host.innerHTML = '<div class="rw-section-head"><div><h2>已整理摘要</h2><p>整理結果會獨立儲存；論文移出候選清單後，摘要仍會保留。</p></div><button class="btn line" data-tab="candidates">返回候選清單</button></div>' + /* i18n-dom: shared DOM translator localizes rendered UI text. */
      (records.length ? '<div class="rw-results">' + records.map((record) => {
        const metaText = [record.paper.authors, record.paper.year, record.paper.venue].filter(Boolean).join(" · ");
        return '<article class="rw-card rw-paper rw-candidate-card"><h3>' + titleHtml(record.paper.title || PR.t("未命名論文")) + '</h3><div class="meta" title="' + escAttr(metaText) + '">' + esc(metaText) + '</div><div class="rw-candidate-chips"><span class="rw-chip is-summary">' + candidateStateIcon("summary") + PR.t("已整理摘要") + '</span></div><div class="rw-source"><span>' + PR.t("整理模型：") + '</span>' + esc(record.summary_model || PR.t("未提供")) + (record.updated ? ' · ' + esc(record.updated) : '') + '</div><div class="actions rw-candidate-actions">' + btn(PR.t("檢視摘要"), "view-summary", "accent", 'data-key="' + escAttr(record.paper_key) + '"') + '<details class="rw-candidate-more"><summary class="btn sm line">' + PR.t("更多") + '</summary><div class="menu-list">' + btn(PR.t("下載"), "download-summary", "line", 'data-key="' + escAttr(record.paper_key) + '"') + btn(PR.t("匯入 Obsidian"), "export-summary-vault", "line", 'data-key="' + escAttr(record.paper_key) + '"') + btn(PR.t("移到回收桶"), "trash-summary", "line", 'data-key="' + escAttr(record.paper_key) + '"') + '</div></details></div></article>'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
      }).join("") + '</div>' : '<div class="rw-empty">' + PR.t("目前還沒有摘要。加入候選論文後會在背景自動整理摘要。") + '</div>'); /* i18n-dom: shared DOM translator localizes rendered UI text. */
  }
  function formatReportDateTime(value) {
    if (!value) return PR.t("日期未提供");
    const d = typeof value === "number"
      ? new Date(value * 1000)
      : (/^\d+(?:\.\d+)?$/.test(String(value)) ? new Date(Number(value) * 1000) : new Date(value));
    if (Number.isNaN(d.getTime())) return PR.t("日期未提供");
    const pad = (n) => String(n).padStart(2, "0");
    return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("/") + " " + [pad(d.getHours()), pad(d.getMinutes())].join(":");
  }
  function spaceCjkLatin(text) {
    return String(text || "")
      .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, "$1 $2")
      .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, "$1 $2")
      .replace(/\s+/g, " ")
      .trim();
  }
  const REPORT_ACRONYMS = new Set(["VLM", "VLMS", "LLM", "LLMS", "AI", "RL", "SFT", "DPO", "GRPO", "PPO", "3D", "2D", "QA", "PDF", "OCR", "RAG", "MLP", "IOU", "OD", "VQA", "GPT", "R1", "NLP", "CVPR", "ICCV", "ECCV", "ICLR", "ICML", "NEURIPS", "ACL"]);
  const REPORT_SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of", "on", "or", "the", "to", "via", "with"]);
  function smartTitleCase(text) {
    const s = String(text || "").trim();
    return s.replace(/[A-Z][A-Za-z0-9'?-]*(?:\s+[A-Za-z0-9'?-]+){2,}/g, (run) => {
      const letters = run.match(/[A-Za-z]/g) || [];
      if (letters.length < 14) return run;
      const upper = letters.filter((c) => c >= "A" && c <= "Z").length;
      if (upper / letters.length < 0.85) return run;
      return run.replace(/[A-Za-z0-9]+/g, (word, offset) => {
        const up = word.toUpperCase();
        if (REPORT_ACRONYMS.has(up)) return up === "VLMS" ? "VLMs" : up === "LLMS" ? "LLMs" : up;
        const low = word.toLowerCase();
        const prev = run.slice(0, offset);
        const afterPunct = /[?:!—]\s*$/.test(prev);
        if (offset > 0 && !afterPunct && REPORT_SMALL_WORDS.has(low)) return low;
        return low.charAt(0).toUpperCase() + low.slice(1);
      });
    });
  }
  function isReportMatrixStale(record, matrices) {
    if (!record || !record.matrix_id || !Array.isArray(matrices)) return false;
    const mat = matrices.find((m) => m && m.id === record.matrix_id);
    if (!mat || !mat.updated || !record.updated) return false;
    const mTime = Date.parse(mat.updated);
    const rTime = Date.parse(record.updated);
    if (!Number.isNaN(mTime) && !Number.isNaN(rTime)) return mTime > rTime;
    return String(mat.updated) > String(record.updated);
  }
  function reportPaperLine(record) {
    const itemMap = new Map((S.items || []).map((it) => [it.id, it]));
    const titles = [];
    const list = Array.isArray(record.papers) && record.papers.length ? record.papers : (record.paper_ids || []).map((id) => ({ id }));
    for (const p of list) {
      const item = (p && p.id && itemMap.get(p.id)) || {};
      const raw = smartTitleCase(String(p?.title || p?.title_zh || p?.title_en || item.title_zh || item.title_en || item.title || "").trim());
      if (!raw) continue;
      titles.push(raw.length > 26 ? raw.slice(0, 26).trim() + "…" : raw);
      if (titles.length >= 3) break;
    }
    if (!titles.length) return "";
    const sep = (PR.lang === "en" || PR.lang === "pt-BR") ? ", " : "、"; // i18n-ok: punctuation
    const total = list.length;
    return titles.join(sep) + (total > 3 ? " " + PR.t("等 {n} 篇", { n: total }) : "");
  }
  function renderReportList() {
    if (S.reportsLoading) return '<div class="rw-empty"><i class="spin"></i> ' + PR.t("正在載入綜述報告…") + '</div>';
    const error = S.reportError ? '<div class="rw-error" role="alert">' + esc(S.reportError) + ' <button class="btn sm line" data-action="reports-refresh">' + PR.t("重試") + '</button></div>' : '';
    const task = S.reportTask;
    const active = task && ["queued", "running", "cancelling"].includes(task.state);
    const taskMarkup = active
      ? '<div class="rw-task-state" role="status"><i class="spin"></i><div><b>' + PR.t("正在產生綜述報告…") + '</b><p>' + esc(task.message ? PR.t(task.message) : PR.t("正在讀取矩陣與原文證據，請稍候。")) + '</p>' + (task.total ? '<progress max="' + task.total + '" value="' + (task.done || 0) + '"></progress>' : '') + '</div></div>'
      : task?.state === "failed" ? '<div class="rw-error" role="alert">' + esc(task.message ? PR.t(task.message) : PR.t("綜述報告未完成。")) + ' <button class="btn sm line" data-action="' + (task.matrix_id ? "report-retry" : "reports-refresh") + '"' + (task.matrix_id ? ' data-matrix-id="' + escAttr(task.matrix_id) + '"' : "") + '>' + PR.t("重試") + '</button></div>' : '';
    const allReports = S.reports || [];
    const matrices = window.PRMatrix?.state?.matrices || [];
    const query = String(S.reportQuery || "").trim().toLowerCase();
    const filtered = allReports.filter((record) => {
      if (!query) return true;
      const papers = reportPaperLine(record);
      const hay = [record.title, record.preview, papers].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(query);
    }).slice().sort((a, b) => {
      if (S.reportSort === "title") return String(a.title || "").localeCompare(String(b.title || ""), PR.lang === "en" ? "en" : PR.lang === "pt-BR" ? "pt-BR" : "zh-Hant");
      const ta = String(a.updated || a.created || ""), tb = String(b.updated || b.created || "");
      return tb.localeCompare(ta);
    });
    const toolbar = allReports.length
      ? '<div class="rw-report-bar">' +
        '<input class="rw-search" type="search" data-report-search value="' + escAttr(S.reportQuery || "") + '" placeholder="' + escAttr(PR.t("搜尋報告名稱、論文或摘要…")) + '">' +
        '<select class="rw-matrix-select rw-report-sort" data-report-sort aria-label="' + escAttr(PR.t("報告排序")) + '">' +
        '<option value="latest"' + (S.reportSort !== "title" ? " selected" : "") + '>' + PR.t("依最新") + '</option>' +
        '<option value="title"' + (S.reportSort === "title" ? " selected" : "") + '>' + PR.t("依名稱") + '</option>' +
        '</select></div>'
      : '';
    const moreDots = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.5" cy="8" r="1.1"/></svg>';
    const cards = filtered.map((record) => {
      const exported = record.obsidian_path ? ' · ' + PR.t("已匯出至 Obsidian Vault") : '';
      const stale = isReportMatrixStale(record, matrices);
      const paperSummary = reportPaperLine(record);
      const count = (record.paper_ids || record.papers || []).length;
      return '<article class="rw-card rw-paper rw-report-card">' +
        '<div class="rw-report-card-top">' +
        '<h3><button type="button" class="rw-report-titlelink" data-action="view-report" data-id="' + escAttr(record.id) + '">' + titleHtml(spaceCjkLatin(record.title || PR.t("文獻綜述報告"))) + '</button></h3>' +
        '<details class="rw-m-menu rw-report-menu">' +
        '<summary class="rw-m-iconbtn" title="' + escAttr(PR.t("報告操作")) + '" aria-label="' + escAttr(PR.t("報告操作")) + '">' + moreDots + '</summary>' +
        '<div class="menu-list">' +
        '<button type="button" class="btn sm line" data-action="edit-report-title" data-id="' + escAttr(record.id) + '">' + PR.t("編輯名稱") + '</button>' +
        '<button type="button" class="btn sm line" data-action="download-report" data-id="' + escAttr(record.id) + '">' + PR.t("下載") + '</button>' +
        '<button type="button" class="btn sm line" data-action="export-report-obsidian" data-id="' + escAttr(record.id) + '">' + PR.t("匯出至 Obsidian Vault") + '</button>' +
        (record.matrix_id ? '<button type="button" class="btn sm line" data-action="open-source-matrix" data-matrix-id="' + escAttr(record.matrix_id) + '">' + PR.t("跳回來源矩陣") + '</button>' : '') +
        '<hr>' +
        '<button type="button" class="btn sm line rw-m-danger" data-action="delete-report" data-id="' + escAttr(record.id) + '">' + PR.t("刪除") + '</button>' +
        '</div></details></div>' +
        (stale ? '<div class="rw-report-badges"><span class="rw-chip is-stale">' + PR.t("來源矩陣已更新") + '</span></div>' : '') +
        '<div class="meta">' + esc(formatReportDateTime(record.updated || record.created)) + ' · ' + PR.t("{n} 篇論文", { n: count }) + (paperSummary ? ' · ' + esc(paperSummary) : '') + exported + '</div>' +
        (record.preview ? '<p class="rw-report-preview">' + esc(smartTitleCase(record.preview)) + '</p>' : '') +
        '<div class="actions">' + btn(PR.t("檢視報告"), "view-report", "accent", 'data-id="' + escAttr(record.id) + '"') + '</div>' +
        '</article>';
    }).join("");
    const empty = !cards && !active
      ? '<div class="rw-empty">' + (query ? PR.t("找不到符合搜尋條件的綜述報告。") : PR.t("還沒有綜述報告。在矩陣檢視按「產生綜述報告」，完成後會出現在這裡。")) + '</div>'
      : '';
    return error + taskMarkup + toolbar + (cards ? '<div class="rw-results rw-report-grid">' + cards + '</div>' : empty);
  }
  function renderMatrixTab() {
    const host = $("[data-view='matrix']");
    if (!host || !window.PRMatrix) return;
    const vaultBtn = S.vaultConfigured ? btn(PR.t("更換 Vault 路徑"), "vault-settings", "line") : "";
    window.PRMatrix.render(host, renderReportList(), vaultBtn);
  }
  async function refreshReports() {
    S.reportsLoading = true; S.reportError = ""; renderMatrixTabIfActive();
    try {
      const [results, status] = await Promise.all([PR.api(RESEARCH_API + "/reports"), PR.api(RESEARCH_API + "/status")]);
      S.reports = results.reports || [];
      S.vaultConfigured = Boolean(status.configured);
      S.vaultPath = status.vault || "";
      S.reportTask = (status.tasks || []).find((item) => item.kind === "matrix-report") || null;
      if (S.reportTask) PR.researchTaskMonitor?.track(S.reportTask);
    }
    catch (error) { S.reportError = error.message || String(error); }
    finally { S.reportsLoading = false; renderMatrixTabIfActive(); }
  }
  function renderMatrixTabIfActive() { if (S.tab === "matrix") renderMatrixTab(); }
  function applyPathSnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.results)) return;
    S.pathResults = snapshot.results;
    S.pathTopic = snapshot.topic ?? S.pathTopic;
    S.pathGoal = snapshot.goal ?? S.pathGoal;
    S.pathStartPaper = snapshot.start_paper || null;
    S.pathId = snapshot.path_id || "";
    S.pathRevision = Number(snapshot.revision || 0);
    S.pathModel = snapshot.model || "";
    S.pathGeneratedAt = snapshot.updated_at || snapshot.created_at || "";
    S.pathRelations = Array.isArray(snapshot.relations) ? snapshot.relations : [];
    S.pathRelationError = snapshot.relations_error || "";
    S.pathSelectedKey = S.pathResults.some((step) => step.paper_key === S.pathSelectedKey) ? S.pathSelectedKey : (S.pathResults[0]?.paper_key || "");
  }
  async function loadLatestPath() {
    if (S.pathLatestLoaded) return;
    S.pathLatestLoaded = true;
    const query = new URLSearchParams(location.search);
    const incomingTitle = query.get("start_title") || query.get("title") || S.pathStartPaper?.title || "";
    const incomingStart = incomingTitle ? { title: incomingTitle, doi: query.get("start_doi") || "", openalex_id: query.get("start_openalex") || "" } : null;
    const unsavedTopic = S.pathTopic, unsavedGoal = S.pathGoal;
    try {
      const data = await PR.api(API + "/reading-path/latest");
      if (data.path) {
        applyPathSnapshot(data.path);
        if (incomingStart && !samePaper(incomingStart, S.pathStartPaper || {})) {
          S.pathIncomingStart = incomingStart;
          S.pathTopic = unsavedTopic;
          S.pathGoal = unsavedGoal;
          S.pathConfigOpen = true;
        }
      }
    }
    catch (_) { S.pathSaveError = PR.t("無法讀取上次儲存的閱讀路徑。"); }
  }
  function pathConfig(startTitle, topic, goal, isFromPaper) {
    const goals = pathGoalOptions();
    const selectedPreset = goals.find((item) => item.value === goal)?.id || (S.pathGoalPreset === "custom" ? "" : S.pathGoalPreset);
    const goalCards = goals.map((item) => '<button type="button" role="radio" class="rw-path-goal' + (selectedPreset === item.id ? ' is-selected' : '') + '" data-action="select-path-goal" data-goal="' + escAttr(item.id) + '" aria-checked="' + (selectedPreset === item.id) + '"><strong>' + esc(item.label) + '</strong><small>' + esc(item.description) + '</small></button>').join("");
    const placeholder = isFromPaper ? PR.t("例如：Long Video Understanding（選填，直接以起點論文規劃可留空）") : PR.t("例如：Long Video Understanding");
    const scopeCount = Array.isArray(S.pathCandidateKeys) && S.pathCandidateKeys.length
      ? S.candidates.filter((c) => S.pathCandidateKeys.includes(c.paper_key)).length
      : 0;
    const scopeNote = scopeCount
      ? '<div class="rw-path-notice rw-cand-scope-note"><span>' + esc(PR.t("已選定候選清單中的 {n} 篇論文作為規劃範圍。", { n: scopeCount })) + '</span><button type="button" class="linkish" data-action="path-clear-candidate-scope">' + PR.t("改用全部候選") + '</button></div>'
      : '';
    return '<section class="rw-panel rw-path-config"><h2>' + PR.t("規劃論文閱讀路徑") + '</h2><p class="rw-source">' + PR.t("以研究主題或目前論文為起點，AI 只會排序已取得的論文，並說明每篇的閱讀用途。") + '</p>' + scopeNote + '<div class="rw-form-grid"><label class="rw-field wide"><span>' + PR.t("研究主題") + '</span><input id="rw-path-topic" value="' + escAttr(topic) + '" placeholder="' + escAttr(placeholder) + '"></label>' + (startTitle ? '<div class="rw-field wide"><span>' + PR.t("起點論文") + '</span><strong>' + titleHtml(startTitle) + '</strong></div>' : '') + '<div class="rw-field wide"><span>' + PR.t("研究目標") + '</span><div class="rw-path-goal-grid" role="radiogroup" aria-label="' + escAttr(PR.t("選擇研究目標")) + '">' + goalCards + '</div><p class="rw-source">' + PR.t("選擇一個主要目標，AI 會依此安排閱讀順序。") + '</p></div><label class="rw-field wide"><span>' + PR.t("研究目標（可修改）") + '</span><textarea id="rw-path-goal" rows="2" placeholder="' + escAttr(PR.t("也可以直接輸入自訂研究目標")) + '">' + esc(goal) + '</textarea></label></div><button class="btn accent" data-action="generate-path"' + (S.pathLoading ? ' disabled' : '') + '>' + (S.pathLoading ? '<i class="spin"></i> ' + PR.t("AI 正在整理閱讀順序…") : PR.t("產生閱讀路徑")) + '</button></section>';
  }
  // Path roles are fixed ids from the backend (planning_store.PATH_ROLES).
  const PATH_ROLE_LABELS = { start: "起點核心", prerequisite: "先備背景", foundation: "基礎入門", mainstream: "主流方法", representative: "代表性研究", frontier: "前沿突破", extension: "延伸探索" }; // i18n-ok: labels are passed through PR.t
  const pathRoleLabel = (role) => PR.t(PATH_ROLE_LABELS[role] || PATH_ROLE_LABELS.extension);
  function pathDetail(step, index) {
    if (!step) return '<aside class="rw-path-detail rw-empty">' + PR.t("選取一篇論文以檢視完整資訊。") + '</aside>';
    const paper = step.paper || {}, key = step.paper_key || paperKey(paper), candidate = candidateFor(paper), library = alreadyInLibrary(paper);
    const role = pathRoleLabel(step.role);
    return '<aside class="rw-path-detail"><div class="rw-path-detail-kicker">' + PR.t("閱讀順序 {n}", { n: index + 1 }) + '</div><span class="rw-chip">' + esc(role) + '</span><h3>' + titleHtml(paper.title || PR.t("未命名論文")) + '</h3><p class="meta">' + esc([paper.authors, paper.year, paper.venue].filter(Boolean).join(" · ")) + '</p><h4>' + PR.t("推薦理由") + '</h4><p>' + esc(step.reason || PR.t("未提供推薦理由。")) + '</p><h4>' + PR.t("來源摘要") + '</h4><p class="rw-path-abstract">' + esc(paper.abstract || PR.t("來源未提供摘要。")) + '</p><p class="rw-source">' + PR.t("論文來源：{source}", { source: esc(paper.source || "OpenAlex") }) + '</p><div class="rw-path-detail-actions">' + btn(candidate ? PR.t("移出候選") : PR.t("加入候選"), "candidate", candidate ? "line" : "accent", 'data-key="' + escAttr(key) + '" data-paper-index="' + index + '"') + (library ? '<a class="btn sm line" href="/read/' + escAttr(library.id) + '">' + PR.t("開啟閱讀") + '</a>' : btn(PR.t("加入閱讀看板"), "queue", "line", 'data-key="' + escAttr(key) + '"')) + (paper.url ? '<a class="btn sm line" target="_blank" rel="noopener" href="' + escAttr(paper.url) + '">' + PR.t("論文來源") + '</a>' : '') + '</div><div class="rw-path-reorder"><span>' + PR.t("調整閱讀順序") + '</span><div class="rw-path-order-controls">' + pathOrderButton(key, -1, index === 0) + pathOrderButton(key, 1, index === S.pathResults.length - 1) + '</div></div></aside>';
  }
  function pathList() {
    return '<div class="rw-path-list">' + S.pathResults.map((step, index) => {
      const paper = step.paper || {}, key = step.paper_key || paperKey(paper);
      const role = pathRoleLabel(step.role);
      return '<article class="rw-card rw-path-card' + (key === S.pathSelectedKey ? ' is-selected' : '') + '"><button type="button" class="rw-path-index" data-action="path-select-paper" data-path-key="' + escAttr(key) + '">' + (index + 1) + '</button><div class="rw-path-card-content"><span class="rw-chip">' + esc(role) + '</span><h3>' + titleHtml(paper.title || PR.t("未命名論文")) + '</h3><p class="meta">' + esc([paper.year, paper.venue, paper.authors].filter(Boolean).join(" · ")) + '</p><p>' + esc(step.reason || PR.t("未提供推薦理由。")) + '</p><div class="rw-path-card-actions"><div class="actions">' + btn(PR.t("檢視詳情"), "path-select-paper", "line", 'data-path-key="' + escAttr(key) + '"') + '</div><div class="rw-path-order-controls">' + pathOrderButton(key, -1, index === 0) + pathOrderButton(key, 1, index === S.pathResults.length - 1) + '</div></div></div></article>';
    }).join("") + '</div>';
  }
  function renderPath() {
    const host = $("[data-view='path']"), query = new URLSearchParams(location.search);
    const incomingTitle = query.get("start_title") || query.get("title") || S.pathStartPaper?.title || "";
    const isFromPaper = Boolean(incomingTitle);
    if (isFromPaper && !S.pathGoal && S.pathGoalPreset === "foundations") S.pathGoalPreset = "paper";
    const rawQ = query.get("q") || "";
    const cleanQ = cleanTopicQuery(rawQ);
    const cleanIncoming = cleanTopicQuery(incomingTitle);
    const topic = S.pathTopic ?? (isFromPaper && (rawQ === incomingTitle || cleanQ === cleanIncoming || !rawQ) ? "" : (cleanQ || rawQ));
    const fallback = pathGoalOptions().find((item) => item.id === S.pathGoalPreset) || pathGoalOptions()[0];
    const goal = S.pathGoal ?? fallback.value;
    const config = pathConfig(incomingTitle, topic, goal, isFromPaper);
    if (!S.pathResults.length) { host.innerHTML = config + (S.pathError ? '<div class="rw-error">' + esc(S.pathError) + ' ' + btn(PR.t("重試"), "generate-path") + '</div>' : ""); return; }
    const selectedIndex = Math.max(0, S.pathResults.findIndex((step) => step.paper_key === S.pathSelectedKey));
    const selected = S.pathResults[selectedIndex] || S.pathResults[0];
    const toolbar = '<div class="rw-path-toolbar"><div class="rw-path-view-switch" role="group" aria-label="' + escAttr(PR.t("閱讀路徑顯示方式")) + '"><button type="button" class="btn sm ' + (S.pathView === "map" ? "accent" : "line") + '" data-action="path-view" data-path-view="map" aria-pressed="' + (S.pathView === "map") + '">' + PR.t("地圖") + '</button><button type="button" class="btn sm ' + (S.pathView === "list" ? "accent" : "line") + '" data-action="path-view" data-path-view="list" aria-pressed="' + (S.pathView === "list") + '">' + PR.t("清單") + '</button></div><div class="rw-path-toggle-group"><button type="button" class="btn sm line" data-action="path-toggle-sequence" aria-pressed="' + S.pathShowSequence + '">' + PR.t("閱讀順序") + '</button><button type="button" class="btn sm line" data-action="path-toggle-relations" aria-pressed="' + S.pathShowRelations + '"' + (S.pathRelationsLoading ? " disabled" : "") + '>' + (S.pathRelationsLoading ? PR.t("正在更新引用…") : PR.t("引用關係")) + '</button>' + (S.pathShowRelations ? btn(PR.t("更新引用資料"), "path-refresh-relations", "line") : "") + '</div><div class="rw-path-zoom"><button type="button" class="btn sm line" data-action="path-zoom" data-zoom="out" aria-label="' + escAttr(PR.t("縮小")) + '">−</button><button type="button" class="btn sm line" data-action="path-zoom" data-zoom="in" aria-label="' + escAttr(PR.t("放大")) + '">＋</button><button type="button" class="btn sm line" data-action="path-fit">' + PR.t("符合視窗") + '</button></div></div>'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
    const meta = '<section class="rw-path-summary"><div><span>' + PR.t("研究主題") + '</span><strong>' + (topic ? titleHtml(topic) : (S.pathStartPaper?.title ? titleHtml(S.pathStartPaper.title) : (incomingTitle ? titleHtml(incomingTitle) : esc(PR.t("未命名主題"))))) + '</strong></div><div><span>' + PR.t("研究目標") + '</span><strong>' + esc(goal) + '</strong></div><button type="button" class="btn sm line" data-action="path-toggle-settings" aria-expanded="' + S.pathConfigOpen + '">' + PR.t("修改設定") + '</button></section>';
    const map = globalThis.PRPathMap?.render({ steps: S.pathResults, selectedKey: selected.paper_key, showSequence: S.pathShowSequence, showRelations: S.pathShowRelations, relations: S.pathRelations, view: S.pathMapView, esc, titleHtml, translate: pathRoleLabel, libraryFor: (paper) => { const item = alreadyInLibrary(paper); return item ? PR.t(statusLabel(item.status || "unread")) : ""; }, labels: { start: PR.t("起點論文"), paper: PR.t("論文"), mapLabel: PR.t("閱讀路徑地圖"), mapHelp: PR.t("拖曳空白處平移地圖；可使用工具列縮放與符合視窗。") } }) || "";
    const relationNotice = S.pathShowRelations && S.pathRelationError ? '<div class="rw-path-notice">' + esc(S.pathRelationError) + ' ' + btn(PR.t("重試"), "path-refresh-relations", "line") + '</div>' : (S.pathShowRelations && !S.pathRelationsLoading && !S.pathRelations.length ? '<div class="rw-path-notice">' + PR.t("目前資料未找到圖內引用關係。") + '</div>' : "");
    const savedPathNotice = S.pathIncomingStart ? '<div class="rw-path-notice">' + PR.t("正在顯示上次儲存的閱讀路徑；請依目前起點論文修改設定後重新產生。") + '</div>' : "";
    host.innerHTML = (S.pathConfigOpen ? config : meta) + savedPathNotice + (S.pathSaveError ? '<div class="rw-error">' + esc(S.pathSaveError) + '</div>' : "") + (S.pathError ? '<div class="rw-error">' + esc(S.pathError) + ' ' + btn(PR.t("重試"), "generate-path") + '</div>' : "") + toolbar + '<div class="rw-path-legend"><span><i class="rw-path-legend-sequence"></i>' + PR.t("虛線：建議閱讀順序") + '</span><span><i class="rw-path-legend-citation"></i>' + PR.t("實線：引用者指向被引用論文") + '</span></div>' + relationNotice + (S.pathView === "map" ? '<div class="rw-path-layout">' + map + pathDetail(selected, selectedIndex) + '</div>' : '<div class="rw-path-list-layout">' + pathList() + pathDetail(selected, selectedIndex) + '</div>');
    if (S.pathView === "map" && globalThis.PRPathMap) globalThis.PRPathMap.bind(host, S.pathMapView, (view) => { S.pathMapView = view; });
  }
  function savedTask(s) { return { id: "saved:" + s.paper_key, saved_key: s.paper_key, paper_ref: s.paper_key, title: s.metadata.title, authors: s.metadata.authors, year: s.metadata.year, status: s.status, tags: s.categories || (s.category ? [s.category] : []), interested: s.interested, starred: s.interested, archived: Boolean(s.archived), pdf_state: s.pdf_state, pdf_error: s.pdf_error, progress: 0, manual_order: s.manual_order || 0, added: s.created || s.updated || "", saved: true, metadata: s.metadata }; }
  const taskRef = (item) => "paper:" + (item.saved_key || item.paper_ref || item.id);
  const inCat = (item, cat) => (item.tags || []).some((t) => t === cat || String(t).startsWith(cat + "/"));
  function allTasks() { return [...S.items.filter((x) => !x.archived), ...S.saved.filter((x) => x.pdf_state !== "imported" && !x.archived).map(savedTask)]; }
  function renderBoard() {
    const host = $("[data-view='board']"), all = allTasks();
    const category = S.filters.category, status = S.filters.status;
    let list = all.filter((i) => (!category || inCat(i, category)) && (!status || i.status === status) && (!S.filters.interested || i.interested) && (!S.filters.pdf || (S.filters.pdf === "missing" ? i.saved || !(i.pages > 0) : i.pages > 0)));
    if (S.sort === "recent") list.sort((a,b) => String(b.last_opened || b.added || "").localeCompare(String(a.last_opened || a.added || "")));
    else if (S.sort === "manual") list.sort((a,b) => Number(a.manual_order || 0) - Number(b.manual_order || 0) || String(b.added || "").localeCompare(String(a.added || "")));
    else list.sort((a,b) => String(b.added || "").localeCompare(String(a.added || "")));
    S.boardVisible = list;
    const columns = S.statuses.map((s) => {
      const columnItems = list.filter((x) => (x.status || "unread") === s.id);
      const expanded = S.boardExpanded.has(s.id);
      const visibleItems = expanded ? columnItems : columnItems.slice(0, 8);
      const more = columnItems.length > 8 ? '<button type="button" class="rw-column-more" data-action="toggle-column" data-column="' + escAttr(s.id) + '" aria-expanded="' + expanded + '">' + (expanded ? PR.t("收合") : PR.t("顯示全部（{n} 篇）", { n: columnItems.length })) + '</button>' : '';
      return '<section class="rw-column" data-column="' + escAttr(s.id) + '" style="--col:' + escAttr(s.color) + '"><div class="rw-column-head"><i class="dot"></i><span class="rw-column-label">' + esc(s.label) + '</span><span class="n">' + columnItems.length + '</span><button class="linkish" data-action="add-column" title="' + escAttr(PR.t("新增狀態")) + '">+</button></div><div class="rw-column-list">' + (visibleItems.length ? visibleItems.map(taskCard).join("") : '<div class="rw-column-empty">' + PR.t("目前沒有論文") + '</div>') + '</div>' + more + '</section>';
    }).join(""); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    const activeFilter = Boolean(category || status || S.filters.interested || S.filters.pdf);
    const activeLabels = [category && category, status && PR.t(statusLabel(status)), S.filters.pdf && PR.t(S.filters.pdf === "missing" ? "待補 PDF" : "已有 PDF"), S.filters.interested && PR.t("感興趣")].filter(Boolean); /* i18n-dom: shared DOM translator localizes rendered UI text. */
    host.innerHTML = '<div class="rw-board-tools"><details class="rw-filter-details"' + (S.filterExpanded ? " open" : "") + '><summary><span class="rw-filter-title">篩選條件</span>' + (activeLabels.length ? '<span class="rw-filter-count">' + activeLabels.length + ' 項已套用</span><span class="rw-filter-active">' + activeLabels.map(esc).join(" · ") + '</span>' : '<span class="rw-filter-active">依分類、狀態、PDF 或感興趣篩選</span>') + '<span class="rw-filter-chevron" aria-hidden="true">⌄</span></summary><div class="rw-filter-content"><label class="rw-filter-field"><span>分類</span><select data-filter="category" aria-label="依分類篩選"><option value="">所有分類</option>' + S.categories.map((c) => '<option value="' + escAttr(c) + '"' + (category === c ? " selected" : "") + '>' + esc(c) + '</option>').join("") + '</select></label><label class="rw-filter-field"><span>閱讀狀態</span><select data-filter="status" aria-label="依閱讀狀態篩選"><option value="">所有狀態</option>' + S.statuses.map((s) => '<option value="' + escAttr(s.id) + '"' + (status === s.id ? " selected" : "") + '>' + esc(s.label) + '</option>').join("") + '</select></label><label class="rw-filter-field"><span>PDF</span><select data-filter="pdf" aria-label="依 PDF 狀態篩選"><option value="">PDF 狀態不限</option><option value="missing"' + (S.filters.pdf === "missing" ? " selected" : "") + '>待補 PDF</option><option value="ready"' + (S.filters.pdf === "ready" ? " selected" : "") + '>已有 PDF</option></select></label><button type="button" class="rw-filter-chip' + (S.filters.interested ? ' on' : '') + '" data-action="toggle-interested-filter" aria-pressed="' + S.filters.interested + '"><span aria-hidden="true">★</span> ' + PR.t("感興趣") + '</button><label class="rw-filter-field rw-sort-field"><span>排序</span><select data-sort><option value="added"' + (S.sort === "added" ? " selected" : "") + '>最新加入</option><option value="recent"' + (S.sort === "recent" ? " selected" : "") + '>最近閱讀</option><option value="manual"' + (S.sort === "manual" ? " selected" : "") + '>手動優先序</option></select></label>' + (activeFilter ? btn("清除篩選", "clear-filters", "line") : "") + '</div></details>' + btn("管理狀態", "manage-status", "line") + '</div><div class="rw-board">' + (columns || "") + '</div>'; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    host.querySelector(".rw-filter-details").addEventListener("toggle", (event) => { S.filterExpanded = event.currentTarget.open; });
    if (!list.length) host.innerHTML += '<div class="rw-empty">看板目前沒有符合條件的論文。' + btn("從論文探索加入", "go-explore") + '</div>'; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    if (S.quickPeekTaskId && !all.some((item) => item.id === S.quickPeekTaskId)) closeQuickPeek(false);
    else if (S.quickPeekTaskId) renderQuickPeek();
  }
  function taskCard(i) {
    const percent = Math.round(Math.max(0, Math.min(1, Number(i.progress || 0))) * 100);
    const categories = (i.tags || []).join("、"); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    const title = i.saved ? i.title : (i.title_zh || i.title_en || "未命名論文"); /* i18n-dom: shared DOM translator localizes rendered UI text. */
    const accessibleLabel = PR.t("論文：{title}。閱讀狀態：{status}。可拖曳移動；也可按 Alt 加左右方向鍵變更狀態。", { title, status: PR.t(statusLabel(i.status || "unread")) }) + PR.t("按 Enter 開啟快速檢視。");
    return '<article class="rw-task" draggable="true" tabindex="0" aria-keyshortcuts="Enter Alt+ArrowLeft Alt+ArrowRight" aria-expanded="' + (S.quickPeekTaskId === i.id) + '" aria-label="' + escAttr(accessibleLabel) + '" data-task="' + escAttr(i.id) + '" data-saved="' + (i.saved ? "1" : "0") + '"><h3>' + (i.saved ? titleHtml(i.title) : '<a href="/read/' + escAttr(i.id) + '">' + titleHtml(title) + '</a>') + '</h3><div class="muted rw-task-authors" title="' + escAttr(i.authors || "作者未提供") + '">' + esc(i.authors || "作者未提供") + (i.year ? " · " + esc(i.year) : "") + '</div>' + (categories ? '<div class="muted rw-task-category" title="' + escAttr(categories) + '"><span>' + PR.t("分類：") + '</span> ' + esc(categories) + '</div>' : "") + (i.saved ? '<div class="muted rw-task-pdf">' + (i.pdf_state === "failed" ? "待補 PDF" : i.pdf_state === "running" ? "正在下載 PDF" : "等待 PDF") + '</div>' : '<div class="rw-progress" title="' + escAttr(PR.t("閱讀進度 {n}%", { n: percent })) + '"><i style="width:' + percent + '%"></i></div><div class="muted rw-task-progress">' + PR.t("閱讀進度 {n}%", { n: percent }) + '</div>') + '<div class="task-line">' + (i.saved ? '<button class="linkish" data-action="attach-pdf" data-key="' + escAttr(i.saved_key) + '">附加 PDF</button>' : '') + (i.saved && i.pdf_state === "failed" ? '<button class="linkish" data-action="retry-pdf" data-key="' + escAttr(i.saved_key) + '">重試 PDF</button>' : '') + '<button class="linkish interest-star' + (i.interested ? ' is-interested' : '') + '" aria-label="' + escAttr(PR.t(i.interested ? "取消感興趣" : "標記感興趣")) + '" title="' + escAttr(PR.t(i.interested ? "取消感興趣" : "標記感興趣")) + '" data-action="interested" data-task-id="' + escAttr(i.id) + '"' + (i.saved ? ' data-saved-key="' + escAttr(i.saved_key) + '"' : "") + '>' + (i.interested ? "★" : "☆") + '</button><button class="linkish archive-btn" aria-label="' + escAttr(PR.t("封存論文")) + '" title="' + escAttr(PR.t("封存論文")) + '" data-action="archive-task" data-task-id="' + escAttr(i.id) + '"' + (i.saved ? ' data-saved-key="' + escAttr(i.saved_key) + '"' : "") + '>' + PR.icon("archive", "sm") + '</button></div></article>'; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
  }
  function quickPeekPdfState(task) {
    if (!task.saved) return PR.t("PDF 可供閱讀");
    if (task.pdf_state === "failed") return PR.t("PDF 處理失敗");
    if (task.pdf_state === "running") return PR.t("PDF 正在取得");
    return PR.t("PDF 尚待取得");
  }
  function quickPeekSummary(task) {
    const keys = [task.paper_ref, task.saved_key, paperKey(task)].filter(Boolean);
    return S.summaries.find((x) => keys.includes(x.paper_key)) || S.candidates.find((x) => keys.includes(x.paper_key)) || null;
  }
  function quickPeekRecordHref(task, anchor) {
    if (task.saved) return "";
    return "/read/" + encodeURIComponent(task.id) + (anchor && anchor !== "head" ? "#b-" + encodeURIComponent(anchor) : "");
  }
  function quickPeekRecordLink(task, record, text, label) {
    const href = quickPeekRecordHref(task, record.anchor);
    const body = '<span class="rw-quick-peek-record-label">' + esc(label) + '</span><span>' + esc(text || PR.t("未提供內容")) + '</span>';
    return href ? '<a class="rw-quick-peek-record" href="' + escAttr(href) + '">' + body + '</a>' : '<div class="rw-quick-peek-record">' + body + '</div>';
  }
  function quickPeekRecordsHtml(task) {
    const record = S.quickPeekRecords[task.id];
    if (!record) return '<p class="rw-source">' + (task.saved ? PR.t("PDF 尚待取得") : PR.t("正在載入閱讀紀錄…")) + '</p>';
    if (record.error) return '<p class="rw-source">' + esc(PR.t("無法載入閱讀紀錄。")) + '</p>';
    const notes = record.notes || [], highlights = record.highlights || [], questions = record.questions || [];
    const list = (title, empty, values, getText, label) => '<div class="rw-quick-peek-record-group"><h4>' + title + '</h4>' + (values.length ? values.map((item) => quickPeekRecordLink(task, item, getText(item), label)).join("") : '<p class="rw-source">' + empty + '</p>') + '</div>';
    return list(PR.t("最近筆記"), PR.t("沒有最近筆記。"), notes, (n) => n.body, PR.t("我的筆記")) + list(PR.t("最近劃線"), PR.t("沒有最近劃線。"), highlights, (n) => n.quote, PR.t("我的劃線")) + list(PR.t("最近問題"), PR.t("沒有最近問題。"), questions, (n) => n.body, PR.t("我的問題"));
  }
  async function loadQuickPeekRecords(task) {
    if (task.saved || S.quickPeekRecords[task.id]?.loading || S.quickPeekRecords[task.id]?.loaded) return;
    S.quickPeekRecords[task.id] = { loading: true };
    renderQuickPeek();
    try {
      const state = await PR.api("/api/p/" + encodeURIComponent(task.id) + "/state");
      const notes = Object.values(state.reader?.notes || {}).filter((n) => !n.deleted);
      const recent = notes.slice().sort((a, b) => String(b.updated || b.created || "").localeCompare(String(a.updated || a.created || "")));
      S.quickPeekRecords[task.id] = { loaded: true, notes: recent.filter((n) => n.kind !== "highlight" && n.kind !== "question").slice(0, 3), highlights: recent.filter((n) => n.kind === "highlight").slice(0, 3), questions: recent.filter((n) => n.kind === "question").slice(0, 3) };
    } catch (_) { S.quickPeekRecords[task.id] = { loaded: true, error: true }; }
    if (S.quickPeekTaskId === task.id) renderQuickPeek();
  }
  function quickPeekAdjacent(direction) {
    const items = S.boardVisible || allTasks();
    const index = items.findIndex((item) => item.id === S.quickPeekTaskId);
    const next = items[index + direction];
    if (next) openQuickPeek(next.id);
  }
  function quickPeekEditor(task) {
    const categories = S.categories.map((category) => '<button type="button" class="rw-quick-peek-toggle' + ((task.tags || []).includes(category) ? ' on' : '') + '" data-action="quick-peek-category" data-category="' + escAttr(category) + '" aria-pressed="' + ((task.tags || []).includes(category)) + '">' + esc(category) + '</button>').join("");
    const statuses = S.statuses.map((item) => '<button type="button" class="rw-quick-peek-toggle' + (item.id === task.status ? ' on' : '') + '" data-action="quick-peek-status" data-status="' + escAttr(item.id) + '" aria-pressed="' + (item.id === task.status) + '">' + esc(item.label) + '</button>').join("");
    const starLabel = task.interested ? PR.t("取消感興趣") : PR.t("標記感興趣");
    return '<div class="rw-quick-peek-edit"><p class="rw-label">' + PR.t("閱讀狀態") + '</p><div class="rw-quick-peek-toggles">' + statuses + '</div><p class="rw-label">' + PR.t("分類") + '</p><div class="rw-quick-peek-toggles">' + (categories || '<span class="rw-source">' + PR.t("未附加分類") + '</span>') + '</div><button type="button" class="rw-quick-peek-star' + (task.interested ? ' on' : '') + '" data-action="quick-peek-star" aria-pressed="' + Boolean(task.interested) + '">' + (task.interested ? "★" : "☆") + ' ' + starLabel + '</button></div>';
  }
  function renderQuickPeek() {
    const drawer = $("#rw-quick-peek"), scrim = $("#rw-quick-peek-scrim");
    if (!drawer || !scrim) return;
    const task = allTasks().find((item) => item.id === S.quickPeekTaskId);
    if (!task || S.tab !== "board") {
      drawer.classList.remove("is-open"); drawer.setAttribute("aria-hidden", "true"); drawer.innerHTML = "";
      scrim.classList.remove("is-open");
      return;
    }
    const title = task.saved ? task.title : (task.title_zh || task.title_en || PR.t("未命名論文"));
    const authors = task.authors || task.metadata?.authors || PR.t("作者未提供");
    const summaryRecord = quickPeekSummary(task);
    const summary = summaryRecord?.summary_markdown || task.summary_markdown || task.summary || "";
    const abstract = task.abstract_zh || task.abstract || task.metadata?.abstract_zh || task.metadata?.abstract || "";
    const categories = (task.tags || []).join("、") || PR.t("未附加分類"); // i18n-ok: 全形頓號僅作為多重分類分隔符。
    const state = PR.t(statusLabel(task.status || "unread"));
    const readAction = task.saved
      ? btn(PR.t("附加 PDF"), "attach-pdf", "line", 'data-key="' + escAttr(task.saved_key) + '"') + (task.pdf_state === "failed" ? btn(PR.t("重試 PDF"), "retry-pdf", "line", 'data-key="' + escAttr(task.saved_key) + '"') : "")
      : '<a class="btn sm accent" href="/read/' + escAttr(task.id) + '">' + PR.t("繼續閱讀") + '</a>';
    const summaryBody = summary ? '<article class="rw-quick-peek-summary markdown">' + PR.mdBlocks(summary) + '</article><p class="rw-source">' + PR.t("根據來源摘要整理") + '</p>' : '<p class="rw-quick-peek-abstract">' + PR.md(abstract || PR.t("來源未提供摘要。")) + '</p><p class="rw-source">' + PR.t("來源摘要") + '</p>';
    const list = S.boardVisible || allTasks();
    const index = list.findIndex((item) => item.id === task.id);
    const previous = index > 0 ? btn(PR.t("上一篇"), "quick-peek-previous", "line") : "";
    const next = index >= 0 && index < list.length - 1 ? btn(PR.t("下一篇"), "quick-peek-next", "line") : "";
    drawer.innerHTML = '<div class="rw-quick-peek-head"><h2 id="rw-quick-peek-title">' + PR.t("快速檢視") + '</h2><button type="button" class="rw-quick-peek-close" data-action="quick-peek-close" aria-label="' + escAttr(PR.t("關閉快速檢視")) + '" title="' + escAttr(PR.t("關閉快速檢視")) + '">' + PR.icon("x", "sm") + '</button></div><div class="rw-quick-peek-body"><details class="rw-quick-section" open><summary>' + PR.t("概覽") + '</summary><div class="rw-quick-section-body"><span class="rw-chip">' + esc(state) + '</span><h3 class="rw-quick-peek-title">' + titleHtml(title) + '</h3><p class="rw-quick-peek-meta">' + esc([authors, task.year || task.metadata?.year, task.venue].filter(Boolean).join(" · ")) + '</p><dl class="rw-quick-peek-status"><dt>' + PR.t("分類") + '</dt><dd>' + esc(categories) + '</dd><dt>' + PR.t("閱讀狀態") + '</dt><dd>' + esc(state) + '</dd><dt>' + PR.t("閱讀進度") + '</dt><dd>' + (task.saved ? "—" : PR.t("閱讀進度 {n}%", { n: Math.round(Number(task.progress || 0) * 100) })) + '</dd><dt>PDF</dt><dd>' + esc(quickPeekPdfState(task)) + '</dd></dl>' + quickPeekEditor(task) + '</div></details><details class="rw-quick-section" open><summary>' + PR.t("摘要") + '</summary><div class="rw-quick-section-body">' + summaryBody + '</div></details><details class="rw-quick-section" open><summary>' + PR.t("閱讀紀錄") + '</summary><div class="rw-quick-section-body rw-quick-peek-records">' + quickPeekRecordsHtml(task) + '</div></details></div><div class="rw-quick-peek-footer"><div class="rw-quick-peek-nav">' + previous + next + '</div><div class="rw-quick-peek-actions">' + readAction + '</div></div>';
    renderTitleNodes(drawer);
    drawer.classList.add("is-open"); drawer.setAttribute("aria-hidden", "false"); scrim.classList.add("is-open");
    loadQuickPeekRecords(task);
  }
  function openQuickPeek(taskId, trigger) {
    if (!allTasks().some((task) => task.id === taskId)) return;
    if (S.quickPeekTaskId && S.quickPeekTaskId !== taskId) {
      document.querySelector(`.rw-task[data-task="${CSS.escape(S.quickPeekTaskId)}"]`)?.setAttribute("aria-expanded", "false");
    }
    S.quickPeekTaskId = taskId; quickPeekTrigger = trigger || document.querySelector('.rw-task[data-task="' + CSS.escape(taskId) + '"]');
    renderQuickPeek(); requestAnimationFrame(() => $("[data-action='quick-peek-close']")?.focus());
    document.querySelector(`.rw-task[data-task="${CSS.escape(taskId)}"]`)?.setAttribute("aria-expanded", "true");
  }
  function closeQuickPeek(restoreFocus = true) {
    if (!S.quickPeekTaskId) return false;
    const trigger = quickPeekTrigger;
    document.querySelector(`.rw-task[data-task="${CSS.escape(S.quickPeekTaskId)}"]`)?.setAttribute("aria-expanded", "false");
    S.quickPeekTaskId = ""; quickPeekTrigger = null; renderQuickPeek();
    if (restoreFocus && trigger?.isConnected) requestAnimationFrame(() => trigger.focus());
    return true;
  }
  function rememberExploreInputs() {
    const fields = { "rw-query": "query", "rw-venue-query": "venueQuery", "rw-year-from": "yearFrom", "rw-year-to": "yearTo", "rw-sort": "exploreSort" };
    for (const [id, key] of Object.entries(fields)) if ($("#" + id)) S[key] = $("#" + id).value;
    if ($("#rw-oa")) S.onlyOA = $("#rw-oa").checked;
  }
  async function searchSources() {
    if (S.venueBusy) return;
    rememberExploreInputs();
    const query = $("#rw-venue-query")?.value?.trim() || "";
    S.venueQuery = query;
    S.errorAction = "retry-source";
    if (!query) { S.error = "請輸入期刊或會議名稱。"; return renderExplore(); } // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    S.venueBusy = true; renderExplore();
    try {
      const r = await PR.api(API + "/search?kind=sources&q=" + encodeURIComponent(query));
      S.venueOptions = r.results || []; S.venueWarning = r.warning || "";
      const selected = new Map(S.venueSelected.filter((s) => S.venueOptions.some((candidate) => candidate.id === s.id)).map((s) => [s.id, s]));
      S.venueOptions.filter((s) => s.suggested).forEach((s) => selected.set(s.id, s));
      S.venueSelected = Array.from(selected.values());
      if (r.stale) S.venueWarning = [S.venueWarning, r.error, "目前顯示上次成功取得的來源清單。"].filter(Boolean).join(" "); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
      S.error = S.venueOptions.length ? "" : "找不到相符的出版來源。"; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
      S.errorAction = "retry-search";
    } catch (e) { S.error = e.message; if (S.venueOptions.length) S.venueWarning = "出版來源查詢未完成，保留先前結果。"; } // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    finally { S.venueBusy = false; rememberExploreInputs(); }
    renderExplore();
  }
  async function search() {
    rememberExploreInputs();
    const requestId = S.searchRequestId = (S.searchRequestId || 0) + 1;
    const previous = { results: S.results, authors: S.authors, resultCount: S.resultCount, authorCount: S.authorCount,
      checkedAt: S.checkedAt, lastQuery: S.lastQuery, resultKind: S.resultKind, resultAuthor: S.resultAuthor,
      relationRequest: S.relationRequest, relation: S.relation, stale: S.stale, staleError: S.staleError, warning: S.warning, page: S.page, authorPage: S.authorPage, searchReason: S.searchReason, resultFilters: S.resultFilters, hasMore: S.hasMore, providerHasMore: S.providerHasMore };
    S.error = ""; S.errorAction = ""; S.stale = false; S.warning = ""; S.searchReason = ""; S.relation = false; S.relationRequest = null; S.results = []; S.authors = []; S.page = 1; S.loadingSearch = true;
    const query = String(S.query || "").trim();
    renderExplore();
    try {
        S.resultKind = "works"; S.resultAuthor = "";
        if (!query && S.venueSelected.length && S.exploreSort === "relevance_score:desc") S.exploreSort = "publication_date:desc";
        const realSourceIds = S.venueSelected.map((source) => String(source.id || "").match(/S\d+$/)?.[0]).filter(Boolean);
        const hasManualVenue = S.mode === "conference" && S.venueSelected.some((source) => String(source.id || "").startsWith("venue:"));
        const venueTerms = Array.from(new Set(S.venueSelected.flatMap((source) => source.matched_queries?.length ? source.matched_queries : [source.name]).filter(Boolean)));
        const p = new URLSearchParams({ kind: "works", q: query, page: "1", sort: S.exploreSort, year_from: S.yearFrom, year_to: S.yearTo, open_access: S.onlyOA ? "1" : "0" });
        if (realSourceIds.length) p.set("source_ids", realSourceIds.join("|"));
        S.resultFilters = Object.fromEntries(p); S.lastQuery = query;
        const providers = [];
        if (S.mode !== "conference" || !S.venueSelected.length || realSourceIds.length) providers.push({ name: "OpenAlex", url: API + "/search?" + p });
        if (S.mode === "conference" && S.venueSelected.length) {
          const venueParams = { q: query, venues: venueTerms.join("|"), year_from: S.yearFrom, year_to: S.yearTo, page: "1" };
          providers.push({ name: "DBLP", url: API + "/search?" + new URLSearchParams({ kind: "dblp", ...venueParams }) });
          providers.push({ name: "Crossref", url: API + "/search?" + new URLSearchParams({ kind: "crossref", ...venueParams }) });
        }
        if (!providers.length) throw new Error("請先輸入研究主題，或選擇至少一個出版來源。"); /* i18n-dom: shared DOM translator localizes rendered UI text. */
        S.providerStatus = Object.fromEntries(providers.map((provider) => [provider.name, "loading"]));
        S.providerErrors = [];
        S.providerHasMore = {};
        const settled = await Promise.all(providers.map(async (provider) => {
          try {
            const result = await PR.api(provider.url);
            if (requestId !== S.searchRequestId) return { ok: false };
            S.providerStatus[provider.name] = "done";
            S.providerHasMore[provider.name] = Boolean(result.has_more);
            mergeResults(result.results || [], provider.name);
            S.resultCount = S.results.length;
            S.checkedAt = result.checked_at || S.checkedAt;
            if (result.warning) S.providerErrors.push(provider.name + "：" + result.warning); /* i18n-dom: shared DOM translator localizes rendered UI text. */ // i18n-ok: punctuation separator.
            renderExplore();
            return { ok: true, result };
          } catch (error) {
            if (requestId !== S.searchRequestId) return { ok: false };
            S.providerStatus[provider.name] = "failed";
            S.providerHasMore[provider.name] = false;
            S.providerErrors.push(provider.name + "：" + error.message); /* i18n-dom: shared DOM translator localizes rendered UI text. */ // i18n-ok: punctuation separator.
            renderExplore();
            return { ok: false, error };
          }
        }));
        if (requestId !== S.searchRequestId) return;
        if (!settled.some((x) => x.ok)) throw new Error(S.providerErrors.join("；") || "所有論文來源目前都無法連線。"); /* i18n-dom: shared DOM translator localizes rendered UI text. */
        S.resultCount = S.results.length;
        S.hasMore = settled.some((x) => x.result?.has_more);
        S.page = 1;
        if (S.providerErrors.length) S.warning = "部分來源未能回應，已先顯示成功取得的結果：" + S.providerErrors.join("；"); /* i18n-dom: shared DOM translator localizes rendered UI text. */
    } catch (e) {
      if (requestId !== S.searchRequestId) return;
      S.error = e.message;
      S.results = previous.results; S.authors = previous.authors; S.resultCount = previous.resultCount; S.authorCount = previous.authorCount;
      S.checkedAt = previous.checkedAt; S.lastQuery = previous.lastQuery; S.resultKind = previous.resultKind; S.resultAuthor = previous.resultAuthor;
      S.relationRequest = previous.relationRequest; S.relation = previous.relation; S.warning = previous.warning; S.page = previous.page; S.authorPage = previous.authorPage; S.searchReason = previous.searchReason;
      S.resultFilters = previous.resultFilters;
      S.hasMore = previous.hasMore;
      S.providerHasMore = previous.providerHasMore;
      if (S.results.length || S.authors.length) {
        S.stale = true;
        S.staleError = "本次搜尋未完成，保留先前結果" + (previous.lastQuery && previous.lastQuery !== query ? "（先前查詢：「" + previous.lastQuery + "」）" : "") + "。"; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
      } else { S.stale = previous.stale; S.staleError = previous.staleError; }
    }
    if (requestId === S.searchRequestId) { S.loadingSearch = false; renderExplore(); }
  }
  function mergeResults(incoming, provider) {
    const identity = (work) => {
      const doi = String(work.doi || "").replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").toLowerCase();
      const arxiv = String(work.arxiv || "").replace(/v\d+$/i, "").toLowerCase();
      const id = workId(work);
      const title = String(work.title || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      return doi ? "doi:" + doi : arxiv ? "arxiv:" + arxiv : id ? "openalex:" + id : "title:" + title;
    };
    const byId = new Map(S.results.map((work, index) => [identity(work), index]));
    for (const raw of incoming) {
      const work = { ...raw, source: raw.source || provider };
      const key = identity(work), index = byId.get(key);
      if (index == null) { byId.set(key, S.results.length); S.results.push({ ...work, sources: [provider] }); }
      else {
        const old = S.results[index];
        S.results[index] = { ...old, ...Object.fromEntries(Object.entries(work).filter(([, value]) => value != null && value !== "")),
          venue: old.venue || work.venue, abstract: old.abstract || work.abstract, pdf_url: old.pdf_url || work.pdf_url,
          sources: Array.from(new Set([...(old.sources || []), provider])) };
      }
    }
  }
  function setResults(r) { S.results = r.results || []; S.resultCount = r.count; S.hasMore = r.has_more ?? ((r.page || 1) * 20 < r.count); S.checkedAt = r.checked_at; S.stale = Boolean(r.stale); S.staleError = r.error || ""; S.warning = r.warning || ""; S.searchReason = r.reason || ""; S.relation = Boolean(r.relation); }
  async function loadRelation(id, relation = "related", title = "", doi = "") {
    if (S.relationBusy) return;
    rememberExploreInputs();
    S.relationBusy = true;
    S.mode = "topic";
    S.tab = "explore";
    switchTab("explore");
    S.error = "";
    S.stale = false;
    S.warning = "";
    S.results = [];
    S.page = 1;
    S.loadingSearch = true;
    const prevKeywords = S.relationRequest?.keywords;
    const prevTopics = S.relationRequest?.topics;
    const prevAiKeywords = S.relationRequest?.aiKeywords;
    S.relation = true;
    S.relationRequest = { id, relation, title, doi, keywords: prevKeywords, topics: prevTopics, aiKeywords: prevAiKeywords };
    renderExplore();
    try {
      const qs = new URLSearchParams({ relation, page: "1" });
      if (title) qs.set("start_title", title);
      if (doi) qs.set("start_doi", doi);
      const r = await PR.api(API + "/work/" + encodeURIComponent(id) + "?" + qs.toString());
      S.page = 1;
      setResults(r);
      if (r.seed_title) S.relationRequest.title = r.seed_title;
      if (r.seed_id) S.relationRequest.id = r.seed_id;
      if (r.seed_doi) S.relationRequest.doi = r.seed_doi;
      if (r.seed_keywords) S.relationRequest.keywords = r.seed_keywords;
      if (r.seed_topics) S.relationRequest.topics = r.seed_topics;
      S.error = "";
    } catch (e) {
      S.error = e.message;
      if (S.results.length) {
        S.stale = true;
        S.staleError = "本次論文關聯查詢未完成，保留先前結果。"; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
      }
    } finally {
      S.relationBusy = false;
      S.loadingSearch = false;
      renderExplore();
    }
  }
  async function relations(button) {
    if (S.relationBusy) return;
    const id = button.dataset.work || S.relationRequest?.id;
    const relation = button.dataset.relation || "related";
    const title = button.dataset.title || S.relationRequest?.title || "";
    const doi = button.dataset.doi || S.relationRequest?.doi || "";
    return loadRelation(id, relation, title, doi);
  }
  async function loadMore(button) {
    if (S.pageBusy) return;
    const requestId = S.searchRequestId, page = Number(S.page || 1) + 1;
    S.pageBusy = true; button.disabled = true; button.innerHTML = '<i class="spin"></i> 正在載入…'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
    try {
      let providers;
      if (S.relationRequest) {
        const qs = new URLSearchParams({ relation: S.relationRequest.relation, page: String(page) });
        if (S.relationRequest.title) qs.set("start_title", S.relationRequest.title);
        if (S.relationRequest.doi) qs.set("start_doi", S.relationRequest.doi);
        providers = [{ name: "OpenAlex", url: API + "/work/" + encodeURIComponent(S.relationRequest.id) + "?" + qs.toString() }];
      } else {
        const oa = new URLSearchParams(S.resultFilters || { kind: "works", q: S.lastQuery || "", sort: S.exploreSort }); oa.set("page", String(page));
        providers = [];
        if (S.mode !== "conference" || !S.venueSelected.length || S.venueSelected.some((source) => /S\d+$/.test(source.id || ""))) providers.push({ name: "OpenAlex", url: API + "/search?" + oa });
        if (S.mode === "conference" && S.venueSelected.length) {
          const venueParams = { q: S.lastQuery || "", venues: S.venueSelected.flatMap((x) => x.matched_queries?.length ? x.matched_queries : [x.name]).join("|"), year_from: S.yearFrom, year_to: S.yearTo, page: String(page) };
          providers.push({ name: "DBLP", url: API + "/search?" + new URLSearchParams({ kind: "dblp", ...venueParams }) });
          providers.push({ name: "Crossref", url: API + "/search?" + new URLSearchParams({ kind: "crossref", ...venueParams }) });
        }
      }
      if (S.providerHasMore) {
        providers = providers.filter((p) => S.providerHasMore[p.name] !== false);
      }
      if (!providers.length) {
        S.hasMore = false;
        renderExplore();
        return;
      }
      const settled = await Promise.allSettled(providers.map((source) => PR.api(source.url)));
      if (requestId !== S.searchRequestId) return;
      let success = 0; const errors = [];
      if (!S.providerHasMore) S.providerHasMore = {};
      settled.forEach((result, index) => {
        const source = providers[index];
        if (result.status === "fulfilled") {
          success++;
          mergeResults(result.value.results || [], source.name);
          S.providerHasMore[source.name] = Boolean(result.value.has_more);
        } else {
          S.providerHasMore[source.name] = false;
          errors.push(PR.t("{source}：{message}", { source: source.name, message: PR.t(result.reason.message) }));
        }
      });
      if (!success) throw new Error(errors.join("；") || "目前無法載入更多論文。"); /* i18n-dom: shared DOM translator localizes rendered UI text. */
      S.page = page;
      S.hasMore = Object.values(S.providerHasMore).some(Boolean);
      S.warning = errors.length ? PR.t("部分來源的下一頁未能載入，已保留成功取得的結果：{errors}", { errors: errors.join("; ") }) : "";
      S.resultCount = S.results.length; renderExplore();
    } catch (error) { PR.toast(PR.t(error.message)); }
    finally { S.pageBusy = false; if (button.isConnected) { button.disabled = false; button.textContent = "載入更多論文"; } } /* i18n-dom: shared DOM translator localizes rendered UI text. */
  }
  function openModal(title, bodyHtml, onSave, saveLabel = "儲存", options = {}) { // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    const modal = $("#rw-modal");
    const saveVisible = typeof onSave === "function" && saveLabel && saveLabel !== PR.t("關閉") && saveLabel !== "\u95dc\u9589"; // i18n-ok
    const dlgCls = "rw-dialog" + (options.headerClose ? " has-header-close" : "") + (options.dialogClass ? " " + options.dialogClass : "");
    modal.innerHTML = '<div class="' + dlgCls + '" role="dialog" aria-modal="true" aria-labelledby="rw-dialog-title" tabindex="-1"><div class="rw-dialog-head"><h2 id="rw-dialog-title">' + titleHtml(title) + '</h2>' + (options.headerExtra || "") + (options.headerClose ? '<button type="button" class="rw-dialog-close" data-modal-close aria-label="關閉" title="關閉">×</button>' : '') + '</div><div class="rw-dialog-body">' + bodyHtml + '</div><div class="rw-dialog-foot"><button class="btn line" data-modal-close>' + PR.t("關閉") + '</button>' + (saveVisible ? '<button class="btn accent" data-modal-save>' + esc(saveLabel) + '</button>' : '') + '</div></div>'; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    const opener = modal.hidden && document.activeElement !== document.body ? document.activeElement : modal._opener;
    modal._opener = opener;
    modal.hidden = false;
    const close = () => {
      if (modal.hidden) return;
      modal.hidden = true;
      modal.onkeydown = null;
      if (opener?.isConnected) opener.focus?.({ preventScroll: true });
    };
    $$("[data-modal-close]", modal).forEach((button) => { button.onclick = close; });
    const save = $("[data-modal-save]", modal);
    if (save) save.onclick = async () => {
      if (save.disabled) return;
      save.disabled = true;
      save.setAttribute("aria-busy", "true");
      try { await onSave(modal); close(); }
      catch (e) { PR.toast(esc(PR.t(e.message))); }
      finally { save.disabled = false; save.removeAttribute("aria-busy"); }
    };
    let pressedBackdrop = false; // a drag that starts inside a field and ends outside is not a dismissal
    modal.onmousedown = (e) => { pressedBackdrop = e.target === modal; };
    modal.onclick = (e) => { if (options.dismissOnBackdrop !== false && e.target === modal && pressedBackdrop) close(); };
    modal.onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === "Enter" && save && e.target.matches("input:not([type=checkbox]):not([type=radio]):not([type=color])")) { e.preventDefault(); save.click(); return; }
      if (e.key !== "Tab") return;
      const nodes = $$("a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex='0']", modal).filter((node) => node.offsetParent !== null);
      if (!nodes.length) return;
      const edge = e.shiftKey ? nodes[0] : nodes[nodes.length - 1];
      if (document.activeElement === edge || !modal.contains(document.activeElement)) { e.preventDefault(); (e.shiftKey ? nodes[nodes.length - 1] : nodes[0]).focus(); }
    };
    const first = $(".rw-dialog-body input:not([type=checkbox]):not([type=radio]):not([type=hidden]), .rw-dialog-body textarea", modal) || $(".rw-dialog", modal);
    first?.focus?.({ preventScroll: true });
    return modal;
  }
  function queueModal(work) {
    const cats = S.categories.map((c) => '<label class="rw-category-option"><input type="checkbox" name="q-category" value="' + escAttr(c) + '"><span>' + esc(c) + '</span></label>').join("");
    if (!work) return PR.toast(PR.t("找不到論文資料，請重新搜尋。")); /* i18n-dom: shared DOM translator localizes rendered UI text. */
    const categoryPicker = cats ? '<div id="q-categories" class="rw-category-picker" role="group" aria-label="分類（可複選）">' + cats + '</div>' : '<p class="rw-source rw-category-empty">目前尚未建立分類，可直接加入閱讀看板。</p>'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
    const body = '<div class="rw-form-grid"><div class="rw-field wide"><label>分類（可複選）</label>' + categoryPicker + '<small>加入閱讀看板會開始尋找公開 PDF；這與候選清單分開管理。</small></div><div class="rw-field wide"><label class="rw-check"><input id="q-interested" type="checkbox">標記為感興趣</label></div></div>'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
    openModal("加入閱讀看板", body, async (modal) => { /* i18n-dom: shared DOM translator localizes rendered UI text. */
      const category = Array.from($$("input[name=\"q-category\"]:checked", modal)).map((input) => input.value);
      await PR.api(API + "/save-paper", { method: "POST", body: { paper: work, categories: category, interested: $("#q-interested", modal).checked } });
      PR.toast(PR.t("已加入待閱讀看板並開始尋找可用 PDF；不會自動整理摘要。")); /* i18n-dom: shared DOM translator localizes rendered UI text. */
      const data = await PR.api(API); S.saved = data.saved || S.saved; S.items = data.items || S.items; renderExplore();
    }, "加入並尋找 PDF"); /* i18n-dom: shared DOM translator localizes rendered UI text. */
  }
  async function patchTask(task, fields) {
    await saveTaskFields(task, fields);
    const data = await PR.api(API); S.items = normalizeItems(data.items || S.items); S.saved = data.saved || S.saved; renderActive();
  }
  function saveTaskFields(task, fields) {
    return PR.api(API + "/item", { method: "POST", body: task.saved ? { saved_key: task.saved_key || task.id.slice(6), ...fields } : { id: task.id, ...fields } });
  }
  function attachPdf(key) {
    const input = document.createElement("input"); input.type = "file"; input.accept = "application/pdf,.pdf"; input.hidden = true;
    document.body.appendChild(input);
    input.onchange = async () => {
      const file = input.files && input.files[0]; input.remove(); if (!file) return;
      try {
        PR.toast(PR.t("正在加入 PDF 並連結閱讀計畫…"), null, 30000); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
        const qs = new URLSearchParams({ paper_key: key, name: file.name });
        const result = await PR.api(API + "/attach-pdf?" + qs, { method: "POST", body: file });
        const data = await PR.api(API); S.items = data.items || []; S.saved = data.saved || []; PR.toast(result.queued ? PR.t("PDF 已加入文獻庫，正在準備原頁與文字。") : PR.t("PDF 已加入文獻庫，閱讀計畫已保留。"), null, 6000); renderActive(); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
      } catch (e) { PR.toast(PR.t("附加 PDF 失敗：{message}", { message: PR.t(e.message) })); }
    };
    input.click();
  }
  function statusManager() {
    let values = S.statuses.map((x) => ({ ...x }));
    const draw = () => '<p class="rw-source">拖曳左側把手調整順序。內建狀態可改名稱與顏色；刪除自訂狀態時，該欄論文會移至指定狀態。</p><div class="rw-list">' + values.map((s) => '<div class="rw-follow rw-status-row" data-status-row="' + escAttr(s.id) + '"><span class="rw-status-grip" draggable="true" data-status-drag="' + escAttr(s.id) + '" title="拖曳調整順序" aria-label="拖曳調整狀態順序">⠿</span><span class="rw-chip" style="border-color:' + escAttr(s.color) + '">●</span><input data-status-label="' + escAttr(s.id) + '" value="' + escAttr(s.label) + '" maxlength="32"><input type="color" data-status-color="' + escAttr(s.id) + '" value="' + (/^#[0-9a-f]{6}$/i.test(s.color) ? s.color : "#8b8b8b") + '">' + (!s.builtin ? '<select data-status-move="' + escAttr(s.id) + '">' + values.filter((x) => x.id !== s.id).map((x) => '<option value="' + escAttr(x.id) + '">刪除後移至 ' + esc(x.label) + '</option>').join("") + '</select><button class="btn sm" data-status-remove="' + escAttr(s.id) + '">刪除</button>' : '<span class="rw-source">內建</span>') + '</div>').join("") + '</div><button class="btn sm line" data-status-add>＋ 新增自訂狀態</button>'; // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    const moves = {};
    let draggedId = null;
    const modal = $("#rw-modal");
    const captureDraft = () => {
      values = values.map((s) => ({
        ...s,
        label: $('[data-status-label="' + CSS.escape(s.id) + '"]', modal)?.value ?? s.label,
        color: $('[data-status-color="' + CSS.escape(s.id) + '"]', modal)?.value ?? s.color,
      }));
    };
    openModal("管理閱讀狀態", draw(), async (dialog) => { // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
      captureDraft();
      values = values.map((s, position) => ({ ...s, label: s.label.trim(), position }));
      const r = await PR.api(API + "/statuses", { method: "POST", body: { statuses: values, moves } }); S.statuses = r.statuses; paint();
    });
    modal.onclick = (e) => {
      if (e.target === modal) { modal.hidden = true; return; }
      const remove = e.target.closest("[data-status-remove]"), add = e.target.closest("[data-status-add]");
      if (add) { captureDraft(); values.push({ id: "custom-" + Math.random().toString(36).slice(2, 10), label: "新狀態", color: "#8b8b8b", builtin: false }); $(".rw-dialog-body", modal).innerHTML = draw(); return; } // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
      if (remove) {
        const id = remove.dataset.statusRemove, move = $('[data-status-move="' + CSS.escape(id) + '"]', modal)?.value;
        captureDraft(); moves[id] = move; values = values.filter((x) => x.id !== id); $(".rw-dialog-body", modal).innerHTML = draw();
      }
    };
    modal.ondragstart = (e) => {
      const handle = e.target.closest("[data-status-drag]");
      if (!handle) return;
      draggedId = handle.dataset.statusDrag;
      e.dataTransfer.setData("text/plain", draggedId);
      e.dataTransfer.effectAllowed = "move";
      handle.closest("[data-status-row]")?.classList.add("dragging");
    };
    modal.ondragend = () => { draggedId = null; $$(".rw-status-row", modal).forEach((row) => row.classList.remove("dragging", "drop-target")); };
    modal.ondragover = (e) => {
      const row = e.target.closest("[data-status-row]");
      if (!row || !draggedId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      $$(".rw-status-row.drop-target", modal).forEach((item) => item !== row && item.classList.remove("drop-target"));
      row.classList.add("drop-target");
    };
    modal.ondragleave = (e) => {
      const row = e.target.closest("[data-status-row]");
      if (row && !row.contains(e.relatedTarget)) row.classList.remove("drop-target");
    };
    modal.ondrop = (e) => {
      const target = e.target.closest("[data-status-row]");
      const sourceId = draggedId || e.dataTransfer.getData("text/plain");
      if (!target || !sourceId || target.dataset.statusRow === sourceId) return;
      e.preventDefault();
      captureDraft();
      const sourceIndex = values.findIndex((s) => s.id === sourceId);
      if (sourceIndex < 0 || !values.some((s) => s.id === target.dataset.statusRow)) return;
      const before = e.clientY < target.getBoundingClientRect().top + target.offsetHeight / 2;
      const [source] = values.splice(sourceIndex, 1);
      let insertAt = values.findIndex((s) => s.id === target.dataset.statusRow);
      if (!before) insertAt += 1;
      values.splice(insertAt, 0, source);
      $(".rw-dialog-body", modal).innerHTML = draw();
      draggedId = null;
    };
  }
  async function aiSummary() {
    const record = S.candidates.find((c) => c.paper_key === S.summaryKey);
    const chosen = record ? [record.paper] : [];
    if (!chosen.length) return PR.toast(PR.t("請先從候選清單選擇一篇論文。")); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    const button = $("[data-action='candidate-summary'][data-key='" + CSS.escape(S.summaryKey) + "']");
    if (S.summaryBusy) return;
    if (record.summary_markdown && !S.forceSummary) return showSummary(record);
    S.forceSummary = false;
    S.summaryBusy = true;
    if (button) { button.disabled = true; button.textContent = "正在整理摘要…"; } /* i18n-dom: shared DOM translator localizes rendered UI text. */
    try {
      const r = await PR.api(API + "/ai-summary", { method: "POST", body: { papers: chosen } });
      S.summaryText = r.text || "";
      await PR.api(API + "/candidate", { method: "POST", body: { action: "save-summary", paper: chosen[0], summary_markdown: S.summaryText, model: r.model || "" } });
      const current = await PR.api(API); S.candidates = current.candidates || S.candidates; S.summaries = current.summaries || S.summaries;
      return showSummary(S.candidates.find((c) => c.paper_key === S.summaryKey) || { ...record, summary_markdown: S.summaryText, summary_model: r.model });
    } catch (e) { PR.toast(PR.t("摘要整理未完成：{message}", { message: PR.t(e.message) })); }
    finally { S.summaryBusy = false; if (button) { button.disabled = false; button.textContent = "整理摘要"; } } /* i18n-dom: shared DOM translator localizes rendered UI text. */
  }
  function showSummary(record) {
    const content = '<div class="rw-source">' + PR.t("根據候選論文的來源摘要整理") + (record.summary_model ? ' · ' + esc(record.summary_model) : '') + (record.updated || record.summary_updated ? ' · ' + esc(record.updated || record.summary_updated) : '') + '</div><article class="markdown rw-summary">' + PR.mdBlocks(record.summary_markdown || "") + '</article><div class="rw-dialog-foot"><button class="btn line" data-download-summary>下載</button><button class="btn line" data-export-summary-vault>' + PR.t("匯入 Obsidian") + '</button></div>'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
    S.summaryText = record.summary_markdown || "";
    openModal(PR.t("論文摘要整理"), content, async () => {}, "關閉"); /* i18n-dom: shared DOM translator localizes rendered UI text. */
    const download = $("[data-download-summary]", $("#rw-modal"));
    if (download) download.onclick = () => exportMarkdown(paperExportStem(record) + "-summary.md", S.summaryText);
    const vault = $("[data-export-summary-vault]", $("#rw-modal"));
    if (vault) vault.onclick = async () => { vault.disabled = true; try { await exportSummaryToVault(record); } finally { vault.disabled = false; } };
  }
  async function exportMarkdown(filename, text) {
    const safeName = filename.replace(/[\\/:*?"<>|]/g, "_");
    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: safeName, types: [{ description: "Markdown", accept: { "text/markdown": [".md"] } }] });
        const stream = await handle.createWritable(); await stream.write(text); await stream.close();
        PR.toast(PR.t("Markdown 已匯出。")); return; /* i18n-dom: shared DOM translator localizes rendered UI text. */
      } catch (error) { if (error.name === "AbortError") return; throw error; }
    }
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = safeName; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function shortExportStem(value, fallback) {
    let name = String(value || "").replace(/[\r\n\t]+/g, " ").replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").replace(/\s+/g, " ").trim();
    if (name.length > 80) name = (name.slice(0, 80).replace(/\s+\S*$/, "").trim() || name.slice(0, 80)).trim();
    return name.replace(/[ .-]+$/, "") || fallback;
  }

  function paperExportStem(record) {
    const paper = record?.paper || {};
    return shortExportStem(paper.title_en || paper.title || paper.title_zh, "PaperRead");
  }
  function resolvePaperIdBySha(sha, sourceList) {
    const target = String(sha || "").toLowerCase();
    if (!target) return "";
    const candidates = (sourceList || []).concat(S.items || []);
    const found = candidates.find((p) => String(p?.sha256 || p?.source_sha256 || "").toLowerCase() === target);
    return found?.id || "";
  }
  function scanBalancedCitations(text, onMatch) {
    let out = "";
    let i = 0;
    while (i < text.length) {
      if (text[i] === "[" && /^\[P\d+\s*[|·•]/.test(text.slice(i))) {
        let depth = 0;
        let j = i;
        while (j < text.length) {
          if (text[j] === "[") depth++;
          else if (text[j] === "]") {
            depth--;
            if (depth === 0) { j++; break; }
          } else if (text[j] === "\n") break;
          j++;
        }
        if (depth > 0) {
          const lineEnd = text.indexOf("\n", i);
          const slice = lineEnd < 0 ? text.slice(i) : text.slice(i, lineEnd);
          const lastClose = slice.lastIndexOf("]");
          if (lastClose > 0) {
            j = i + lastClose + 1;
            depth = 0;
          }
        }
        if (depth === 0) {
          const raw = text.slice(i, j);
          const replaced = onMatch(raw);
          out += replaced;
          i = j;
          continue;
        }
      }
      out += text[i];
      i++;
    }
    return out;
  }
  function formatReportMarkdown(rawContent, sources) {
    if (!rawContent) return "";
    const sourceList = Array.isArray(sources) ? sources : [];
    const links = [];
    // Convert easyread:// deep links to in-app /read/{id} links so sha256 never leaks in modal UI
    let prepared = String(rawContent).replace(/\[([^\]]+)\]\s*\(easyread:\/\/open\?sha256=([0-9a-f]{64})\)/gi, (match, label, sha) => {
      const pid = resolvePaperIdBySha(sha, sourceList);
      if (pid) {
        links.push('<a class="rw-paper-open-link" href="/read/' + escAttr(pid) + '" target="_blank" rel="noopener">' + PR.t("在 PaperRead 開啟") + ' ↗</a>');
      } else {
        links.push('<span class="rw-paper-open-muted">' + PR.t("已收錄論文") + '</span>');
      }
      return "RWCITE" + (links.length - 1) + "X";
    });
    // Support both legacy pipe format (with nested [70] brackets) and concise dot/hash format
    prepared = scanBalancedCitations(prepared, (match) => {
      const inner = match.slice(1, -1).trim();
      let pNum = "", page = "", primaryBlock = "", quote = "";
      if (inner.includes("|")) {
        const parts = inner.split("|").map((s) => s.trim());
        const pm = parts[0].match(/^P(\d+)$/i);
        if (!pm) return match;
        pNum = pm[1];
        const p2 = parts[1] || "";
        const pgMatch = p2.match(/(?:第\s*)?(\d+)(?:\s*[–\-~、,]\s*\d+)*\s*頁|頁\s*(\d+)(?:\s*[–\-~、,]\s*\d+)*/);
        if (pgMatch) {
          page = pgMatch[1] || pgMatch[2] || "";
          const rawBlocks = String(parts[2] || "").split(/\s*[、,]\s*/).map((s) => s.replace(/^#/, "").trim()).filter(Boolean);
          primaryBlock = rawBlocks[0] || "";
          quote = parts.slice(3).join(" | ").trim();
        } else {
          const rawBlocks = p2.split(/\s*[、,]\s*/).map((s) => s.replace(/^#/, "").trim()).filter(Boolean);
          primaryBlock = rawBlocks[0] || "";
          quote = parts.slice(2).join(" | ").trim();
        }
      } else {
        const dm = inner.match(/^P(\d+)\s*[·•]\s*(?:(?:第\s*)?(\d+)(?:\s*[–\-~、,]\s*\d+)*\s*頁\s*)?#?([a-zA-Z0-9_\-]+)?(?:\s+(.*))?$/i);
        if (!dm) return match;
        pNum = dm[1];
        page = dm[2] || "";
        primaryBlock = dm[3] || "";
        quote = (dm[4] || "").trim();
      }
      const idx = parseInt(pNum, 10) - 1;
      const paper = sourceList[idx] || {};
      const paperId = paper.id || "";
      const pageLabel = page ? PR.t("第 {page} 頁", { page }) : "";
      const locLabel = [pageLabel, primaryBlock ? "#" + primaryBlock : ""].filter(Boolean).join(" ");
      const quoteAttr = quote ? escAttr(quote) : "";
      if (paperId && primaryBlock) {
        links.push('<a class="rw-evidence-jump" href="/read/' + escAttr(paperId) + '#b-' + escAttr(primaryBlock) + '" target="_blank" rel="noopener" title="' + quoteAttr + '">[P' + esc(pNum) + ' · ' + esc(locLabel || primaryBlock) + ' ↗]</a>');
        return "RWCITE" + (links.length - 1) + "X";
      }
      return match;
    });
    // Strip stray unmatched closing bracket directly after a replaced citation token
    prepared = prepared.replace(/(RWCITE\d+X)\s*\]/g, "$1");
    prepared = prepared.replace(/\[(AI\s*推論|待驗證)\]/g, (_, tag) => {
      links.push('<span class="rw-inline-tag">' + esc(tag.replace(/\s+/g, " ")) + '</span>');
      return "RWCITE" + (links.length - 1) + "X";
    });
    let html = PR.mdBlocks ? PR.mdBlocks(prepared) : esc(prepared);
    html = html.replace(/RWCITE(\d+)X/g, (m, i) => links[Number(i)] || m);
    // Wrap tables in an independent horizontal scroll container for 3+ paper comparisons
    html = html.replace(/<table\b[^>]*>[\s\S]*?<\/table>/g, (tbl) => '<div class="rw-table-wrap">' + tbl + '</div>');
    // Fold pure-citation index lists uniformly (match innermost <ul> so nested sub-lists fold too)
    html = html.replace(/<ul>((?:(?!<ul\b)[\s\S])*?)<\/ul>/g, (full, inner) => {
      const items = inner.match(/<li>[\s\S]*?<\/li>/g) || [];
      if (items.length < 1) return full;
      const citeItems = items.filter((li) => li.includes('class="rw-evidence-jump"')).length;
      if (citeItems / items.length < 0.75) return full;
      const avgProse = items.reduce((sum, li) => {
        const plain = li.replace(/<a\b[^>]*class="rw-evidence-jump"[^>]*>[\s\S]*?<\/a>/g, "").replace(/<[^>]+>/g, "").trim();
        return sum + plain.length;
      }, 0) / items.length;
      if (avgProse > 28) return full;
      let bodyHtml = "";
      if (items.length >= 6) {
        const byPaper = new Map();
        for (const li of items) {
          const pm = li.match(/\[P(\d+)\s*[·•|]/);
          const groupKey = pm ? "P" + pm[1] : "";
          if (!byPaper.has(groupKey)) byPaper.set(groupKey, []);
          byPaper.get(groupKey).push(li);
        }
        const namedGroups = Array.from(byPaper.entries()).filter(([k]) => Boolean(k));
        if (namedGroups.length >= 2) {
          bodyHtml = '<div class="rw-cite-cols">' + Array.from(byPaper.entries()).map(([k, list]) => {
            const pObj = k ? sourceList[parseInt(k.slice(1), 10) - 1] : null;
            const pShort = pObj?.title ? " · " + smartTitleCase(String(pObj.title)).slice(0, 22) + (String(pObj.title).length > 22 ? "…" : "") : "";
            return '<div class="rw-cite-col">' + (k ? '<div class="rw-cite-col-head">' + esc(k + pShort) + '</div>' : '') + '<ul>' + list.join("") + '</ul></div>';
          }).join("") + '</div>';
        } else {
          bodyHtml = '<ul class="is-multi-col">' + inner + '</ul>';
        }
      } else {
        bodyHtml = '<ul>' + inner + '</ul>';
      }
      return '<details class="rw-cite-fold"><summary>' + esc(PR.t("展開 {n} 處原文出處索引", { n: items.length })) + '</summary>' + bodyHtml + '</details>';
    });
    return html;
  }
  function buildReportToc(html) {
    const toc = [];
    const annotated = String(html || "").replace(/<h2\b([^>]*)>([\s\S]*?)<\/h2>/g, (_, attrs, inner) => {
      const idx = toc.length;
      const label = inner.replace(/<[^>]+>/g, "").trim();
      const id = "rw-sec-" + idx;
      if (label) toc.push({ id, label });
      const cleanAttrs = String(attrs || "").replace(/\s+id=(?:"[^"]*"|'[^']*')/i, "");
      return '<h2' + cleanAttrs + ' id="' + id + '">' + inner + '</h2>';
    });
    return { html: annotated, toc };
  }
  function cleanExportMarkdown(rawContent, title) {
    const body = String(rawContent || "")
      .replace(/^\s*#\s+.*(?:\r?\n|$)/, "")
      .replace(/\]\s+\(easyread:\/\//g, "](easyread://")
      .trimStart();
    return "# " + spaceCjkLatin(title) + "\n\n" + body;
  }
  function showReport(record) {
    S.reportRecord = record || null;
    if (!record) return PR.toast(PR.t("找不到這份綜述報告。"));
    const displayTitle = spaceCjkLatin(record.title || PR.t("文獻綜述報告"));
    const paperList = record.papers || [];
    const rendered = buildReportToc(formatReportMarkdown(record.content || "", paperList));
    const moreDots = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.5" cy="8" r="1.1"/></svg>';
    const headerMenu = '<details class="rw-m-menu rw-report-modal-menu">' +
      '<summary class="rw-m-iconbtn" title="' + escAttr(PR.t("報告操作")) + '" aria-label="' + escAttr(PR.t("報告操作")) + '">' + moreDots + '</summary>' +
      '<div class="menu-list">' +
      '<button type="button" class="btn sm line" data-action="edit-report-title" data-id="' + escAttr(record.id) + '">' + PR.t("編輯名稱") + '</button>' +
      '<hr>' +
      '<button type="button" class="btn sm line rw-m-danger" data-action="delete-report" data-id="' + escAttr(record.id) + '">' + PR.t("刪除報告") + '</button>' +
      '</div></details>';

    const paperPills = paperList.map((p, idx) => {
      let pid = p?.id || resolvePaperIdBySha(p?.sha256 || p?.source_sha256, S.items);
      if (!pid && p?.title) {
        const norm = normalizedTitle({ title: p.title });
        const matched = (S.items || []).find((it) => normalizedTitle({ title: it.title_en || it.title_zh || it.title }) === norm);
        if (matched) pid = matched.id || "";
      }
      const rawTitle = smartTitleCase(String(p?.title || p?.id || PR.t("論文")).trim());
      const short = rawTitle.length > 34 ? rawTitle.slice(0, 34).trim() + "…" : rawTitle;
      const tagText = "[P" + (idx + 1) + "] " + short;
      return pid
        ? '<a class="rw-chip is-paper" href="/read/' + escAttr(pid) + '" target="_blank" rel="noopener" title="' + escAttr(PR.t("在 PaperRead 開啟") + PR.t("：") + rawTitle) + '">' + esc(tagText) + ' ↗</a>'
        : '<span class="rw-chip is-paper-static" title="' + escAttr(rawTitle) + '">' + esc(tagText) + '</span>';
    }).join("");

    const tocHtml = rendered.toc.length >= 2
      ? '<nav class="rw-report-toc" aria-label="' + escAttr(PR.t("章節導覽")) + '">' +
        rendered.toc.map((s, idx) => '<button type="button" class="rw-toc-pill' + (idx === 0 ? " is-active" : "") + '" data-report-sec="' + escAttr(s.id) + '"' + (idx === 0 ? ' aria-current="location"' : '') + '>' + esc(s.label) + '</button>').join("") +
        '</nav>'
      : '';

    const exportInfo = record.obsidian_path ? ' · ' + esc(record.obsidian_path) : '';
    const metaRow = '<div class="rw-report-modal-meta"><span>' + esc(formatReportDateTime(record.updated || record.created)) + exportInfo + '</span>' +
      (paperPills ? '<div class="rw-report-modal-papers">' + paperPills + '</div>' : '') +
      '</div>';

    const actions = '<div class="rw-dialog-actions">' +
      btn(PR.t("匯出至 Obsidian Vault"), "export-report-obsidian", "line", 'data-id="' + escAttr(record.id) + '"') +
      btn(PR.t("複製 Markdown"), "copy-report-md", "line", 'data-id="' + escAttr(record.id) + '"') +
      btn(PR.t("匯出 Markdown"), "download-report", "accent", 'data-id="' + escAttr(record.id) + '"') +
      '</div>';

    const body = metaRow + tocHtml +
      '<div class="rw-report-scroll"><article class="markdown rw-summary">' + rendered.html + '</article></div>' +
      actions;
    const modal = openModal(displayTitle, body, async () => {}, "關閉", { headerClose: true, headerExtra: headerMenu, dialogClass: "rw-report-dialog" }); // i18n-ok: openModal uses this control sentinel.
    const scrollBox = $(".rw-report-scroll", modal);
    const tocPills = Array.from($$(".rw-toc-pill[data-report-sec]", modal) || []);
    if (scrollBox && tocPills.length) {
      const headings = Array.from($$("h2[id^='rw-sec-']", scrollBox) || []);
      const syncTocActive = () => {
        let activeId = headings[0]?.id || tocPills[0]?.dataset?.reportSec || "";
        const scrollRect = scrollBox.getBoundingClientRect ? scrollBox.getBoundingClientRect() : { top: 0 };
        const nearBottom = (scrollBox.scrollHeight > scrollBox.clientHeight)
          && (scrollBox.scrollTop + scrollBox.clientHeight >= scrollBox.scrollHeight - 16);
        if (nearBottom && headings.length) {
          activeId = headings[headings.length - 1].id;
        } else {
          for (const h of headings) {
            const top = h.getBoundingClientRect ? (h.getBoundingClientRect().top - scrollRect.top) : (h.offsetTop - scrollBox.scrollTop);
            if (top <= 48) activeId = h.id;
          }
        }
        tocPills.forEach((pill) => {
          const on = pill.dataset.reportSec === activeId;
          pill.classList.toggle("is-active", on);
          if (on) pill.setAttribute("aria-current", "location");
          else pill.removeAttribute("aria-current");
        });
      };
      scrollBox.addEventListener("scroll", syncTocActive, { passive: true });
      syncTocActive();
    }
  }
  async function downloadReport(record) {
    if (!record?.content) return;
    const title = record.title || PR.t("文獻綜述報告");
    await exportMarkdown(shortExportStem(title, "literature-review") + ".md", cleanExportMarkdown(record.content, title));
  }
  const reportById = async (id) => S.reports.find((item) => item.id === id && item.content) || (S.reportRecord?.id === id ? S.reportRecord : await PR.api(RESEARCH_API + "/reports/" + encodeURIComponent(id)));

  async function chooseVault() {
    if (window.easyreadDesktop && typeof window.easyreadDesktop.pickFolder === "function") {
      return window.easyreadDesktop.pickFolder();
    }
    const result = await PR.api("/api/library/pick-folder", { method: "POST", body: {} });
    return result.path || "";
  }

  async function ensureVault() {
    const status = await PR.api(RESEARCH_API + "/status");
    S.vaultConfigured = Boolean(status.configured);
    S.vaultPath = status.vault || "";
    if (status.configured) return true;
    const path = await chooseVault();
    if (!path) return false;
    const saved = await PR.api(RESEARCH_API + "/setup", { method: "POST", body: { vault: path } });
    S.vaultConfigured = Boolean(saved.configured);
    S.vaultPath = saved.vault || path;
    PR.toast(PR.t("已連結 Obsidian Vault。"));
    return true;
  }

  async function openVaultSettings(options = {}) {
    const status = await PR.api(RESEARCH_API + "/status");
    S.vaultConfigured = Boolean(status.configured);
    S.vaultPath = status.vault || "";
    const bodyHtml = '<label class="rw-field"><span>' + PR.t("Obsidian Vault 資料夾") + '</span>' +
      '<div style="display:flex;gap:8px;align-items:center">' +
        '<input id="rw-vault-path" value="' + escAttr(status.vault || "") + '" placeholder="' + escAttr(PR.t("請輸入資料夾的完整路徑。")) + '">' +
        '<button type="button" class="btn sm line" data-vault-pick>' + PR.t("選擇資料夾…") + '</button>' +
      '</div>' +
      '<small class="rw-source">' + (status.configured && status.vault ? esc(status.vault) : PR.t("未設定")) + '</small>' +
      '</label>' +
      (status.configured && status.vault
        ? '<div class="rw-dialog-actions"><button type="button" class="btn sm line danger" data-vault-clear>' + PR.t("中斷連結 Vault") + '</button></div>'
        : '');
    const modal = openModal(status.configured ? PR.t("更換 Vault 路徑") : PR.t("連結 Vault"), bodyHtml, async (dialog) => {
      const nextPath = ($("#rw-vault-path", dialog)?.value || "").trim();
      if (!nextPath) throw new Error(PR.t("請輸入完整的資料夾路徑"));
      const saved = await PR.api(RESEARCH_API + "/setup", { method: "POST", body: { vault: nextPath } });
      S.vaultConfigured = Boolean(saved.configured);
      S.vaultPath = saved.vault || nextPath;
      PR.toast(PR.t("已連結 Obsidian Vault。"));
      renderMatrixTabIfActive();
      if (typeof options.onSaved === "function") setTimeout(() => options.onSaved(saved), 0);
    }, PR.t("儲存"), { headerClose: true });
    const pickBtn = $("[data-vault-pick]", modal);
    if (pickBtn) pickBtn.onclick = async () => {
      pickBtn.disabled = true;
      try {
        const picked = await chooseVault();
        if (picked) {
          const input = $("#rw-vault-path", modal);
          if (input) input.value = picked;
        }
      } catch (err) { PR.toast(esc(err.message)); }
      finally { if (pickBtn.isConnected) pickBtn.disabled = false; }
    };
    const clearBtn = $("[data-vault-clear]", modal);
    if (clearBtn) clearBtn.onclick = async () => {
      if (!(await PR.confirm({ title: PR.t("中斷連結 Obsidian Vault？"), body: PR.t("Vault 裡的檔案不會被刪除；之後匯出時需要重新選擇資料夾。"), ok: PR.t("中斷連結"), danger: true, at: clearBtn }))) return;
      clearBtn.disabled = true;
      try {
        const cleared = await PR.api(RESEARCH_API + "/vault/clear", { method: "POST", body: {} });
        S.vaultConfigured = Boolean(cleared.configured);
        S.vaultPath = cleared.vault || "";
        modal.hidden = true;
        renderMatrixTabIfActive();
        PR.toast(PR.t("已中斷連結 Obsidian Vault。"));
      } catch (err) { PR.toast(esc(err.message)); }
      finally { if (clearBtn.isConnected) clearBtn.disabled = false; }
    };
  }

  async function exportReportToObsidian(reportId, button) {
    if (!reportId) return;
    if (button) button.disabled = true;
    try {
      const result = await PR.api(RESEARCH_API + "/reports/" + encodeURIComponent(reportId) + "/export-obsidian", { method: "POST", body: {} });
      if (result.report) {
        if (S.reportRecord?.id === result.report.id) S.reportRecord = result.report;
        S.reports = S.reports.map((item) => item.id === result.report.id ? { ...item, ...result.report } : item);
      }
      if (result.conflicts?.length) {
        const conflictPaths = result.conflicts.map((item) => (typeof item === "string" ? item : (item.path || item.id || ""))).filter(Boolean).join("、"); // i18n-ok
        PR.toast(esc(PR.t("有檔案未能安全更新，請先檢查衝突。") + (conflictPaths ? " " + conflictPaths : "")), null, 8000);
        return;
      }
      renderMatrixTabIfActive();
      const modal = $("#rw-modal");
      if (modal && !modal.hidden && S.reportRecord?.id === reportId && result.report) showReport(result.report);
      PR.toast(PR.t("已匯出至 Obsidian Vault。"));
    } catch (err) {
      const msg = String(err?.message || "");
      const status = await PR.api(RESEARCH_API + "/status").catch(() => null);
      if ((status && !status.configured) || /Obsidian Vault|尚未設定|請先設定/i.test(msg)) { // i18n-ok
        S.vaultConfigured = false;
        S.vaultPath = "";
        await openVaultSettings({ onSaved: () => exportReportToObsidian(reportId) });
        return;
      }
      PR.toast(esc(PR.t("匯出失敗：{msg}", { msg: PR.t(msg) })));
    } finally {
      if (button?.isConnected) button.disabled = false;
    }
  }

  async function exportSummaryToVault(record) {
    if (!record?.paper_key || !record.summary_markdown) return;
    if (!(await ensureVault())) return;
    const result = await PR.api(API + "/export/summary", { method: "POST", body: { paper_key: record.paper_key } });
    if (result.conflicts?.length) throw new Error(PR.t("有檔案未能安全更新，請先檢查衝突。"));
    PR.toast(PR.t("摘要已匯入 Obsidian Vault。"));
  }

  async function aiQuery() {
    const query = $("#rw-query")?.value?.trim() || "";
    if (!query) return PR.toast(PR.t("請先輸入研究主題。")); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    const button = $("[data-action='ai-query']"); if (button?.disabled) return;
    if (button) { button.disabled = true; button.innerHTML = '<i class="spin"></i> 正在產生搜尋關鍵字…'; } /* i18n-dom: shared DOM translator localizes rendered UI text. */
    try {
      const r = await PR.api(API + "/ai-query", { method: "POST", body: { query } });
      const suggestions = (r.suggestions || []).map((x) => String(x || "").trim()).filter(Boolean);
      const chips = suggestions.length
        ? '<div class="rw-ai-chips"><span class="rw-source">' + PR.t("點選直接以此關鍵字搜尋：") + '</span><div class="rw-keyword-pills">' +
          suggestions.map((kw) => '<button type="button" class="btn sm line" data-action="apply-single-kw" data-kw="' + escAttr(kw) + '">' + esc(kw) + '</button>').join("") +
          '</div></div>'
        : '';
      const bodyHtml = chips +
        '<p class="rw-source">' + PR.t("可編輯關鍵字草稿；點選「套用關鍵字」將以第一行關鍵字進行搜尋，或直接點選上方按鈕。選取草稿中的文字可再按「AI 改寫」。") + '</p>' +
        '<div class="rw-field"><label>' + PR.t("關鍵字草稿（每行一組）") + '</label><textarea id="rw-ai-query" rows="6">' + esc(suggestions.join("\n")) + '</textarea></div>' +
        '<button type="button" class="btn line" data-action="rewrite-selected">' + PR.t("AI 改寫選取文字") + '</button><div id="rw-rewrite-results"></div>';
      openModal(PR.t("AI 建議的英文關鍵字"), bodyHtml, async (modal) => {
        const edited = $("#rw-ai-query", modal).value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        if (!edited.length) throw new Error(PR.t("請保留至少一組關鍵字。"));
        const chosen = edited[0];
        S.mode = "topic"; S.query = chosen; S.results = []; renderExplore(); await search();
      }, PR.t("套用關鍵字"), { dismissOnBackdrop: false, headerClose: true });
    } catch (e) { PR.toast(PR.t("AI 關鍵字產生失敗：{message}", { message: PR.t(e.message) })); }
    finally { if (button?.isConnected) { button.disabled = false; button.textContent = "AI 產生搜尋關鍵字"; } } /* i18n-dom: shared DOM translator localizes rendered UI text. */
  }
  async function rewriteSelected() {
    const modal = $("#rw-modal"), draft = $("#rw-ai-query", modal);
    const start = draft?.selectionStart ?? 0, end = draft?.selectionEnd ?? 0;
    const selected = draft?.value.slice(start, end).trim() || "";
    if (!selected) return PR.toast(PR.t("請先在關鍵字草稿中選取要改寫的文字。")); /* i18n-dom: shared DOM translator localizes rendered UI text. */
    const button = $("[data-action='rewrite-selected']", modal); if (button.disabled) return;
    button.disabled = true; button.textContent = "AI 正在改寫…"; /* i18n-dom: shared DOM translator localizes rendered UI text. */
    $("#rw-rewrite-results", modal).innerHTML = '<div class="rw-source" role="status">正在依選取文字產生建議…</div>'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
    try {
      const result = await PR.api(API + "/ai-rewrite", { method: "POST", body: { selected_text: selected, context: draft.value } });
      S.rewriteRange = { start, end };
      $("#rw-rewrite-results", modal).innerHTML = '<div class="rw-list">' + result.suggestions.map((value, index) => '<div class="rw-rewrite-option"><span>' + esc(value) + '</span><button class="btn sm line" data-rewrite-accept="' + index + '">套用</button></div>').join("") + '</div>'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
      S.rewriteSuggestions = result.suggestions;
    } catch (e) { $("#rw-rewrite-results", modal).innerHTML = '<div class="rw-error">' + esc(PR.t("{message} 請確認模型設定後重試。", { message: PR.t(e.message) })) + '</div>'; }
    finally { button.disabled = false; button.textContent = "AI 改寫選取文字"; } /* i18n-dom: shared DOM translator localizes rendered UI text. */
  }
  async function generatePath() {
    if (S.pathLoading) return;
    const topicField = $("#rw-path-topic"), goalField = $("#rw-path-goal");
    S.pathTopic = topicField?.value.trim() || ""; S.pathGoal = goalField?.value.trim() || "";
    const params = new URLSearchParams(location.search), retryRequest = S.pathRetryRequest;
    const startPaper = retryRequest?.start_paper || (S.pathStartPaper && S.pathStartPaper.title ? S.pathStartPaper : null) || { title: params.get("start_title") || params.get("title") || "", doi: params.get("start_doi") || "", openalex_id: params.get("start_openalex") || "" };
    if (!S.pathTopic && !startPaper.title) { S.pathError = "請輸入研究主題，或從閱讀器以目前論文作為起點。"; renderPath(); return; } /* i18n-dom: shared DOM translator localizes rendered UI text. */
    S.pathLoading = true; S.pathError = ""; renderPath();
    try {
      const scopedCandidates = Array.isArray(S.pathCandidateKeys) && S.pathCandidateKeys.length
        ? S.candidates.filter((c) => S.pathCandidateKeys.includes(c.paper_key))
        : S.candidates;
      const effectiveCandidates = scopedCandidates.length ? scopedCandidates : S.candidates;
      const candidatePapers = (retryRequest?.candidate_papers || retryRequest?.papers || effectiveCandidates.map((c) => c.paper).filter(Boolean)).slice(0, 30);
      const searchResults = (retryRequest?.search_results || S.results || []).slice(0, 30);
      const body = {
        topic: S.pathTopic, goal: S.pathGoal, start_paper: startPaper,
        candidate_papers: candidatePapers, search_results: searchResults,
      };
      if (retryRequest?.model) body.model = retryRequest.model;
      const result = await PR.api(API + "/reading-path/tasks", { method: "POST", body });
      S.pathRetryRequest = null;
      PR.researchTaskMonitor?.track(result.task, true);
    } catch (e) { S.pathError = e.message; }
    finally { S.pathLoading = false; renderPath(); }
  }
  async function updatePathRelations() {
    if (S.pathRelationsLoading || !S.pathId) return;
    S.pathRelationsLoading = true; S.pathRelationError = ""; renderPath();
    try {
      const result = await PR.api(API + "/reading-path/relations", { method: "POST", body: { path_id: S.pathId, revision: S.pathRevision, force: true } });
      if (result.path) applyPathSnapshot(result.path);
      if (result.partial) S.pathRelationError = result.path?.relations_error || PR.t("部分引用資料暫時無法取得。");
    } catch (error) { S.pathRelationError = error.message || String(error); }
    finally { S.pathRelationsLoading = false; renderPath(); }
  }
  async function movePathPaper(key, direction) {
    const from = S.pathResults.findIndex((step) => step.paper_key === key), to = from + Number(direction || 0);
    if (from < 0 || to < 0 || to >= S.pathResults.length || !S.pathId) return;
    const order = S.pathResults.map((step) => step.paper_key);
    [order[from], order[to]] = [order[to], order[from]];
    try {
      const result = await PR.api(API + "/reading-path/reorder", { method: "POST", body: { path_id: S.pathId, revision: S.pathRevision, paper_keys: order } });
      if (result.path) { applyPathSnapshot(result.path); PR.toast(PR.t("閱讀順序已更新。")); }
      renderPath();
    } catch (error) { PR.toast(PR.t(error.message)); }
  }
  let lastReportRefresh = "";
  if (typeof PR.on === "function") PR.on("research-task-update", (status) => {
    const task = status?.comparison;
    if (!task) return;
    const wasActive = S.reportTask && ["queued", "running", "cancelling"].includes(S.reportTask.state);
    S.reportTask = task;
    renderMatrixTabIfActive();
    if (task.state === "completed" && wasActive && lastReportRefresh !== task.id) {
      lastReportRefresh = task.id;
      refreshReports();
    }
  });
  document.addEventListener("keydown", (e) => {
    onTabKey(e);
    if (e.key !== "Escape") return;
    if (closeQuickPeek()) return;
    $$(".rw-candidate-more[open], .rw-cand-menu[open]").forEach((menu) => { menu.open = false; $("summary", menu)?.focus(); });
  });
  document.addEventListener("click", async (e) => {
    $$(".rw-candidate-more[open], .rw-cand-menu[open]").forEach((menu) => {
      if (!menu.contains(e.target) || e.target.closest("[data-action], a[href]")) {
        menu.open = false;
        if (menu.contains(e.target)) $("summary", menu)?.focus();
      }
    });
    if (e.target.id === "rw-quick-peek-scrim") { closeQuickPeek(); return; }
    const tab = e.target.closest("[data-tab]"); if (tab) return switchTab(tab.dataset.tab);
    const mode = e.target.closest(".rw-mode [data-mode]"); if (mode) { rememberExploreInputs(); S.mode = mode.dataset.mode; S.error = ""; S.stale = false; S.warning = ""; S.results = []; S.authors = []; return renderExplore(); }
    const rewrite = e.target.closest("[data-rewrite-accept]"); if (rewrite) {
      const value = S.rewriteSuggestions?.[Number(rewrite.dataset.rewriteAccept)];
      if (typeof value === "string" && value.trim()) {
        S.mode = "topic"; S.query = value; S.results = []; S.error = ""; S.stale = false;
        $("#rw-modal").hidden = true; renderExplore(); await search();
      }
      return;
    }
    const card = e.target.closest(".rw-task[data-task]");
    if (card && S.tab === "board" && Date.now() >= suppressQuickPeekUntil && !e.target.closest("a,button,input,select,textarea,label,summary")) {
      openQuickPeek(card.dataset.task, card); return;
    }
    const candCard = e.target.closest(".rw-candidate-card[data-summary-card]");
    if (candCard && S.tab === "candidates" && !e.target.closest("a,button,input,select,textarea,label,summary,details,.rw-state-icon")) {
      const rec = S.candidates.find((c) => c.paper_key === candCard.dataset.summaryCard);
      if (rec?.summary_markdown) { showSummary(rec); return; }
    }
    const tocBtn = e.target.closest("[data-report-sec]");
    if (tocBtn) {
      const modal = $("#rw-modal");
      const target = modal && $("#" + CSS.escape(tocBtn.dataset.reportSec), modal);
      if (target) target.scrollIntoView({ block: "start", behavior: "smooth" });
      if (modal) {
        $$(".rw-toc-pill[data-report-sec]", modal).forEach((p) => {
          const on = p === tocBtn;
          p.classList.toggle("is-active", on);
          if (on) p.setAttribute("aria-current", "location");
          else p.removeAttribute("aria-current");
        });
      }
      return;
    }
    const b = e.target.closest("[data-action]"); if (!b) return;
    const openMenu = b.closest?.(".rw-m-menu[open]");
    if (openMenu) openMenu.open = false;
    try {
      if (window.PRMatrix && await window.PRMatrix.handleAction(b)) return;
      if (window.PRRadar && await window.PRRadar.handleAction(b)) return;
      switch (b.dataset.action) {
        case "quick-peek-close": closeQuickPeek(); return;
        case "quick-peek-previous": return quickPeekAdjacent(-1);
        case "quick-peek-next": return quickPeekAdjacent(1);
        case "quick-peek-status": {
          const task = allTasks().find((x) => x.id === S.quickPeekTaskId);
          if (!task || !S.statuses.some((item) => item.id === b.dataset.status)) return;
          await patchTask(task, { status: b.dataset.status });
          PR.toast(PR.t("閱讀狀態已更新。"));
          return;
        }
        case "quick-peek-category": {
          const task = allTasks().find((x) => x.id === S.quickPeekTaskId);
          if (!task || !S.categories.includes(b.dataset.category)) return;
          const tags = new Set(task.tags || []);
          tags.has(b.dataset.category) ? tags.delete(b.dataset.category) : tags.add(b.dataset.category);
          await patchTask(task, { tags: Array.from(tags) });
          PR.toast(PR.t("分類已更新。"));
          return;
        }
        case "quick-peek-star": {
          const task = allTasks().find((x) => x.id === S.quickPeekTaskId);
          if (!task) return;
          const interested = !task.interested;
          await patchTask(task, { interested, starred: interested });
          PR.toast(PR.t("星標已更新。"));
          return;
        }
        case "reports-refresh": return refreshReports();
        case "report-retry": {
          const replaced = (S.reports || []).find((item) => item.matrix_id === b.dataset.matrixId);
          b.disabled = true;
          try { await window.PRMatrix.submitReport(b.dataset.matrixId, replaced?.id || ""); }
          finally { b.disabled = false; }
          return;
        }
        case "open-source-matrix": {
          const mid = b.dataset.matrixId;
          if (window.PRMatrix) {
            window.PRMatrix.state.viewMode = "matrix";
            if (mid) await window.PRMatrix.loadList(mid);
            renderMatrixTab();
          }
          return;
        }
        case "vault-settings": return openVaultSettings();
        case "view-report": return showReport(await reportById(b.dataset.id));
        case "download-report": return downloadReport(await reportById(b.dataset.id));
        case "copy-report-md": {
          const rec = await reportById(b.dataset.id);
          if (!rec?.content) return;
          const md = cleanExportMarkdown(rec.content, rec.title || PR.t("文獻綜述報告"));
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(md);
          PR.toast(PR.t("已複製 Markdown 報告"));
          return;
        }
        case "export-report-obsidian": return exportReportToObsidian(b.dataset.id, b);
        case "export-summary-vault": {
          const record = S.summaries.find((x) => x.paper_key === b.dataset.key) || S.candidates.find((x) => x.paper_key === b.dataset.key);
          await exportSummaryToVault(record);
          return;
        }
        case "edit-report-title": {
          const id = b.dataset.id;
          const record = await reportById(id);
          const current = record?.title || PR.t("文獻綜述報告");
          return openModal(PR.t("編輯報告名稱"), '<label class="rw-field"><span>' + PR.t("報告名稱") + '</span><input id="rw-report-title" maxlength="80" value="' + escAttr(current) + '"></label>', async (modal) => {
            const next = $("#rw-report-title", modal)?.value.trim();
            if (!next || next === current) return;
            const updated = await PR.api(RESEARCH_API + "/reports/" + encodeURIComponent(id) + "/title", { method: "POST", body: { title: next } });
            if (S.reportRecord?.id === updated.id) S.reportRecord = updated;
            S.reports = S.reports.map((item) => item.id === updated.id ? { ...item, ...updated } : item);
            renderMatrixTabIfActive();
          }, PR.t("儲存"));
        }
        case "delete-report": {
          const id = b.dataset.id;
          const record = S.reports.find((item) => item.id === id) || (S.reportRecord?.id === id ? S.reportRecord : null);
          const name = record?.title || PR.t("文獻綜述報告");
          if (!(await PR.confirm({ title: PR.t("刪除「{name}」？", { name }), body: PR.t("刪除後無法復原。"), ok: PR.t("刪除"), danger: true, at: b }))) return;
          await PR.api(RESEARCH_API + "/reports/" + encodeURIComponent(id) + "/delete", { method: "POST", body: {} });
          if (S.reportRecord?.id === id) {
            S.reportRecord = null;
            const modal = $("#rw-modal");
            if (modal) modal.hidden = true;
          }
          S.reports = S.reports.filter((item) => item.id !== id);
          renderMatrixTabIfActive();
          PR.toast(PR.t("已刪除綜述報告。"));
          return;
        }
        case "manage-status": return statusManager();
        case "add-column": return statusManager();
        case "toggle-column":
          if (S.boardExpanded.has(b.dataset.column)) S.boardExpanded.delete(b.dataset.column);
          else S.boardExpanded.add(b.dataset.column);
          return renderBoard();
        case "go-explore": return switchTab("explore");
        case "clear-filters": S.filters = { category: "", status: "", interested: false, pdf: "" }; return renderBoard();
        case "toggle-interested-filter": S.filters.interested = !S.filters.interested; return renderBoard();
        case "retry-search": return search();
        case "retry-source": return searchSources();
        case "search-sources": return searchSources();
        case "clear-source": rememberExploreInputs(); S.venueSelected = []; return renderExplore();
        case "queue": { const key = b.dataset.key; const work = S.results.find((w) => paperKey(w) === key) || S.candidates.find((c) => c.paper_key === key)?.paper || S.pathResults.find((step) => step.paper_key === key)?.paper; return queueModal(work); }
        case "candidate": {
          const key = b.dataset.key;
          let work = S.results.find((w) => paperKey(w) === key);
          const pathIndex = Number(b.dataset.paperIndex); if (!work && Number.isInteger(pathIndex)) work = S.pathResults?.[pathIndex]?.paper;
          const record = S.candidates.find((c) => c.paper_key === key) || candidateFor(work);
          work ||= record?.paper;
          if (!work) throw new Error("找不到這篇論文資料，請重新搜尋後操作。"); /* i18n-dom: shared DOM translator localizes rendered UI text. */
          if (b.disabled) return;
          b.disabled = true; b.textContent = record ? "正在移出…" : "正在加入…"; /* i18n-dom: shared DOM translator localizes rendered UI text. */
          try {
            await PR.api(API + "/candidate", { method: "POST", body: { action: record ? "remove" : "add", paper: work } });
            S.candidates = (await PR.api(API)).candidates || [];
          } catch (error) { b.disabled = false; b.textContent = record ? "移出候選" : "加入候選"; throw error; } /* i18n-dom: shared DOM translator localizes rendered UI text. */
          PR.toast(record ? PR.t("已從候選清單移除。") : PR.t("已加入候選清單，摘要會在背景自動整理。")); /* i18n-dom: shared DOM translator localizes rendered UI text. */
          return renderActive();
        }
        case "remove-candidate": {
          const record = S.candidates.find((c) => c.paper_key === b.dataset.key); if (!record) return;
          const title = record.paper?.title || PR.t("未命名論文");
          if (!(await PR.confirm({ title: PR.t("移出候選清單？"), body: PR.t("將從候選清單移除「{title}」，不會刪除已整理摘要。", { title }), ok: PR.t("移出候選"), danger: true, at: b }))) return;
          await PR.api(API + "/candidate", { method: "POST", body: { action: "remove", paper: record.paper } });
          S.candidateSelected.delete(record.paper_key);
          S.candidates = (await PR.api(API)).candidates || []; return renderCandidates();
        }
        case "cand-filter": {
          S.candidateFilter = b.dataset.filter || "all";
          return renderCandidates();
        }
        case "cand-select-all": {
          const visibleBoxes = Array.from($$("[data-view='candidates'] [data-cand-select]") || []);
          visibleBoxes.forEach((box) => { if (box.value) S.candidateSelected.add(box.value); });
          return renderCandidates();
        }
        case "cand-clear-selection": {
          S.candidateSelected.clear();
          return renderCandidates();
        }
        case "cand-batch-queue": {
          const keys = Array.from(S.candidateSelected);
          if (!keys.length) return;
          const chosen = keys.map((k) => S.candidates.find((c) => c.paper_key === k)).filter(Boolean);
          const toQueue = chosen.filter((c) => !alreadyInLibrary(c.paper) && !savedFor(c.paper));
          if (!toQueue.length) {
            PR.toast(PR.t("所選論文均已在閱讀看板或文獻庫中。"));
            return;
          }
          b.disabled = true;
          try {
            const results = await Promise.allSettled(toQueue.map((c) =>
              PR.api(API + "/save-paper", { method: "POST", body: { paper: c.paper, categories: [], interested: false } })
            ));
            const ok = results.filter((r) => r.status === "fulfilled").length, failed = results.length - ok;
            if (!ok) throw results[0].reason;
            const data = await PR.api(API);
            S.saved = data.saved || S.saved;
            S.items = normalizeItems(data.items || S.items);
            // Keep what failed selected, so trying again needs one click.
            S.candidateSelected = new Set(toQueue.filter((_, i) => results[i].status === "rejected").map((c) => c.paper_key));
            PR.toast(failed
              ? PR.t("已加入 {n} 篇到待閱讀看板，{failed} 篇未能加入，已保留選取可再試一次。", { n: ok, failed })
              : PR.t("已將 {n} 篇論文加入待閱讀看板並開始尋找可用 PDF。", { n: ok }));
            renderActive();
          } finally { b.disabled = false; }
          return;
        }
        case "cand-batch-path": {
          const keys = Array.from(S.candidateSelected);
          if (!keys.length) return;
          S.pathCandidateKeys = keys;
          S.pathConfigOpen = true;
          switchTab("path");
          PR.toast(PR.t("已選定 {n} 篇候選論文，請設定主題與目標後產生閱讀路徑。", { n: keys.length }));
          return;
        }
        case "path-clear-candidate-scope": {
          S.pathCandidateKeys = null;
          return renderPath();
        }
        case "cand-batch-remove": {
          const keys = Array.from(S.candidateSelected);
          if (!keys.length) return;
          if (!(await PR.confirm({ title: PR.t("移出所選 {n} 篇候選論文？", { n: keys.length }), body: PR.t("將從候選清單移除所選論文，已整理的摘要仍會保留。"), ok: PR.t("移出候選"), danger: true, at: b }))) return;
          b.disabled = true;
          try {
            const targets = keys.map((k) => S.candidates.find((c) => c.paper_key === k)).filter(Boolean);
            const results = await Promise.allSettled(targets.map((rec) =>
              PR.api(API + "/candidate", { method: "POST", body: { action: "remove", paper: rec.paper } })
            ));
            const kept = targets.filter((_, i) => results[i].status === "rejected");
            S.candidateSelected = new Set(kept.map((c) => c.paper_key));
            S.candidates = (await PR.api(API)).candidates || [];
            PR.toast(kept.length ? PR.t("有 {n} 篇未能移除，已保留選取可再試一次。", { n: kept.length }) : PR.t("已移除所選候選論文。"));
            renderActive();
          } finally { b.disabled = false; }
          return;
        }
        case "candidate-summary": S.summaryKey = b.dataset.key; S.forceSummary = b.dataset.forceSummary === "1"; return aiSummary();
        case "retry-summary": {
          const record = S.candidates.find((c) => c.paper_key === b.dataset.key); if (!record) return;
          b.disabled = true; b.innerHTML = '<i class="spin"></i> 已重新排入…'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
          await PR.api(API + "/candidate", { method: "POST", body: { action: "retry-summary", paper: record.paper } });
          S.candidates = (await PR.api(API)).candidates || S.candidates; return renderCandidates();
        }
        case "view-summary": { const record = S.summaries.find((x) => x.paper_key === b.dataset.key) || S.candidates.find((c) => c.paper_key === b.dataset.key); if (record?.summary_markdown) showSummary(record); return; }
        case "download-summary": { const record = S.summaries.find((x) => x.paper_key === b.dataset.key) || S.candidates.find((c) => c.paper_key === b.dataset.key); if (record?.summary_markdown) await exportMarkdown(paperExportStem(record) + "-summary.md", record.summary_markdown); return; }
        case "trash-summary": {
          const record = S.summaries.find((x) => x.paper_key === b.dataset.key); if (!record) return;
          if (!(await PR.confirm({ title: "將摘要移到回收桶？", body: "摘要會從「已整理摘要」移除，可在文獻庫的回收桶還原。論文與閱讀資料不會受到影響。", ok: "移到回收桶", danger: true, at: b }))) return; /* i18n-dom: shared DOM translator localizes rendered UI text. */
          b.disabled = true;
          try { await PR.api("/api/trash", { method: "POST", body: { action: "move-summary", type: "summary", name: record.paper_key } }); }
          catch (error) { b.disabled = false; throw error; }
          S.summaries = S.summaries.filter((x) => x.paper_key !== record.paper_key);
          renderSummaries(); PR.toast(PR.t("摘要已移到回收桶。")); /* i18n-dom: shared DOM translator localizes rendered UI text. */
          try { const updated = await PR.api(API); S.candidates = updated.candidates || S.candidates; }
          catch (_) { /* The completed move remains reflected in the current view. */ }
          return;
        }
        case "select-path-goal": {
          const selected = pathGoalOptions().find((item) => item.id === b.dataset.goal);
          if (!selected) return;
          S.pathGoalPreset = selected.id;
          S.pathGoal = selected.value;
          return renderPath();
        }
        case "path-toggle-settings": S.pathConfigOpen = !S.pathConfigOpen; return renderPath();
        case "path-view": S.pathView = b.dataset.pathView === "list" ? "list" : "map"; return renderPath();
        case "path-toggle-sequence": S.pathShowSequence = !S.pathShowSequence; return renderPath();
        case "path-toggle-relations": {
          S.pathShowRelations = !S.pathShowRelations;
          if (S.pathShowRelations && !S.pathRelations.length && !S.pathRelationError) return updatePathRelations();
          return renderPath();
        }
        case "path-refresh-relations": return updatePathRelations();
        case "path-select-paper": S.pathSelectedKey = b.dataset.pathKey || ""; return renderPath();
        case "path-move-paper": return movePathPaper(b.dataset.pathKey || "", Number(b.dataset.direction || 0));
        case "path-zoom": {
          const current = Number(S.pathMapView.scale || 1), factor = b.dataset.zoom === "in" ? 1.18 : 1 / 1.18;
          S.pathMapView = { ...S.pathMapView, scale: Math.max(.55, Math.min(1.8, current * factor)) }; return renderPath();
        }
        case "path-fit": S.pathMapView = { scale: 1, panX: 0, panY: 0 }; return renderPath();
        case "generate-path": return generatePath();
        case "rewrite-selected": return rewriteSelected();
        case "publication-check": {
          b.disabled = true; b.textContent = "正在核對 DOI…"; /* i18n-dom: shared DOM translator localizes rendered UI text. */
          try {
            const record = await PR.api(API + "/publication-check?doi=" + encodeURIComponent(b.dataset.doi));
            const body = '<dl class="rw-publication-data"><dt>Crossref 登錄標題</dt><dd>' + titleHtml(record.title || "未提供") + '</dd><dt>出版來源</dt><dd>' + esc(record.container_title || "未提供") + '</dd><dt>資料類型</dt><dd>' + esc(record.type || "未提供") + '</dd><dt>出版年份</dt><dd>' + esc(record.year || "未提供") + '</dd><dt>DOI</dt><dd>' + esc(record.doi) + '</dd></dl><p class="rw-source">Crossref 書目紀錄可協助核對 DOI、刊名與資料類型；仍需依會議官方紀錄確認正式發表狀態。</p>'; /* i18n-dom: shared DOM translator localizes rendered UI text. */
            openModal("DOI／出版資料核對", body, async () => {}, "關閉"); /* i18n-dom: shared DOM translator localizes rendered UI text. */
          } catch (error) { PR.toast(PR.t("Crossref 核對失敗：{message}", { message: PR.t(error.message) })); }
          finally { b.disabled = false; b.textContent = "核對 DOI 出版資料"; } /* i18n-dom: shared DOM translator localizes rendered UI text. */
          return;
        }
        case "relation": return relations(b);
        case "explore-relation": {
          const wid = b.dataset.work, title = b.dataset.title || "", doi = b.dataset.doi || "";
          return loadRelation(wid, "related", title, doi);
        }
        case "change-relation": {
          const rel = b.dataset.relation;
          if (!S.relationRequest) return;
          return loadRelation(S.relationRequest.id, rel, S.relationRequest.title, S.relationRequest.doi);
        }
        case "ai-distill-keywords": {
          if (S.aiDistillBusy || !S.relationRequest?.title) return;
          S.aiDistillBusy = true;
          renderExplore();
          try {
            const res = await PR.api(API + "/ai-query", {
              method: "POST",
              body: { title: S.relationRequest.title }
            });
            const suggestions = (res.suggestions || []).map((x) => String(x || "").trim()).filter(Boolean);
            if (suggestions.length) {
              S.relationRequest.aiKeywords = suggestions;
              PR.toast(PR.t("已提煉 {count} 組主題關鍵字。", { count: suggestions.length }));
            } else {
              PR.toast(PR.t("未能提煉出更多關鍵字，建議直接使用現有標題搜尋。"));
            }
          } catch (err) {
            PR.toast(PR.t("AI 關鍵字提煉失敗：{message}", { message: PR.t(err.message) }));
          } finally {
            S.aiDistillBusy = false;
            renderExplore();
          }
          return;
        }
        case "switch-to-topic-search": {
          const title = S.relationRequest?.title || S.query || "";
          S.relation = false;
          S.relationRequest = null;
          S.mode = "topic";
          S.query = cleanTopicQuery(title);
          renderExplore();
          return search();
        }
        case "skip": await PR.api(API + "/skip", { method: "POST", body: { paper_key: b.dataset.key } }); S.results = S.results.filter((w) => paperKey(w) !== b.dataset.key); return renderExplore();
        case "attach-pdf": return attachPdf(b.dataset.key);
        case "retry-pdf": await PR.api(API + "/retry-pdf", { method: "POST", body: { paper_key: b.dataset.key } }); PR.toast(PR.t("已重新排入 PDF 下載。")); return init(); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
        case "interested": { const task = allTasks().find((x) => x.id === b.dataset.taskId); if (task) { const interested = !task.interested; return patchTask(task, { interested, starred: interested }); } break; }
        case "archive-task": {
          const task = allTasks().find((x) => x.id === b.dataset.taskId);
          if (task) {
            await patchTask(task, { archived: true });
            PR.toast(PR.t("已移至封存區"));
          }
          break;
        }
        case "ai-summary": return aiSummary();
        case "ai-query": return aiQuery();
        case "apply-single-kw": {
          const kw = b.dataset.kw;
          if (!kw) return;
          const modal = $("#rw-modal");
          if (modal) modal.hidden = true;
          S.relation = false;
          S.relationRequest = null;
          S.mode = "topic"; S.query = kw; S.results = []; renderExplore(); return search();
        }
        case "next-page": {
          return loadMore(b);
        }
      }
    } catch (err) { PR.toast(esc(err.message)); }
  });
  document.addEventListener("submit", async (e) => {
    if (e.target.id === "rw-search") { e.preventDefault(); search(); }
  });
  // These boxes re-render their list on every keystroke. Doing that while an IME is composing would
  // drop the half-typed characters, so wait for the composition to finish.
  const LIVE_FILTERS = "[data-matrix-picker-q],[data-report-search],[data-cand-search],[data-radar-q],[data-radar-seed-query]";
  document.addEventListener("compositionend", (e) => { if (e.target.matches?.(LIVE_FILTERS)) onInput(e); });
  document.addEventListener("input", (e) => { if (!(e.isComposing && e.target.matches?.(LIVE_FILTERS))) onInput(e); });
  function onInput(e) {
    if (window.PRMatrix && window.PRMatrix.handleInput(e.target)) return;
    if (window.PRRadar && window.PRRadar.handleInput(e.target)) return;
    if (e.target.matches("[data-report-search]")) {
      S.reportQuery = e.target.value;
      renderMatrixTabIfActive(); // the matrix view keeps focus and caret across renders
      return;
    }
    if (e.target.matches("[data-cand-search]")) {
      S.candidateQuery = e.target.value;
      renderCandidates();
      const input = $("[data-cand-search]");
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
      return;
    }
    const fields = { "rw-query": "query", "rw-venue-query": "venueQuery", "rw-year-from": "yearFrom", "rw-year-to": "yearTo", "rw-sort": "exploreSort" };
    const key = fields[e.target.id];
    if (key) S[key] = e.target.value;
    if (e.target.id === "rw-oa") S.onlyOA = e.target.checked;
  }
  // Leaving a field runs the refresh that was held back while typing. When the field lost focus to a
  // click, wait until that click has landed: rebuilding the page under the pointer would swallow it.
  let pointerDown = false;
  const flushPendingRender = () => setTimeout(() => {
    if (!S.pendingRender || pointerDown || $(".rw-modal:not([hidden])")) return;
    if (document.activeElement?.closest?.(".rw-view") && document.activeElement.matches("input,select,textarea")) return;
    S.pendingRender = false;
    renderActive();
  }, 0);
  document.addEventListener("pointerdown", () => { pointerDown = true; }, true);
  ["pointerup", "pointercancel"].forEach((type) => document.addEventListener(type, () => { pointerDown = false; flushPendingRender(); }, true));
  document.addEventListener("focusout", (e) => { if (S.pendingRender && e.target.closest?.(".rw-view")) flushPendingRender(); });
  document.addEventListener("change", async (e) => {
    const c = e.target;
    if (window.PRMatrix && window.PRMatrix.handleChange(c)) return;
    if (window.PRRadar && window.PRRadar.handleChange(c)) return;
    if (c.matches("[data-report-sort]")) { S.reportSort = c.value || "latest"; renderMatrixTabIfActive(); return; }
    if (c.matches("[data-cand-sort]")) { S.candidateSort = c.value || "added"; renderCandidates(); return; }
    if (c.matches("[data-cand-select]")) {
      if (c.value) c.checked ? S.candidateSelected.add(c.value) : S.candidateSelected.delete(c.value);
      renderCandidates();
      return;
    }
    if (["rw-query", "rw-venue-query", "rw-year-from", "rw-year-to", "rw-sort"].includes(c.id)) rememberExploreInputs();
    if (c.id === "rw-oa") S.onlyOA = c.checked;
    if (c.matches("[data-select-work]")) { c.checked ? S.checked.add(c.dataset.selectWork) : S.checked.delete(c.dataset.selectWork); return; }
    if (c.matches("[data-source-choice]")) {
      const id = c.dataset.sourceChoice, source = S.venueOptions.find((s) => s.id === id);
      rememberExploreInputs();
      S.venueSelected = S.venueSelected.filter((s) => s.id !== id);
      if (c.checked && source) S.venueSelected.push(source);
      return renderExplore();
    }
    if (c.matches("[data-filter]")) { const k = c.dataset.filter; S.filters[k] = c.type === "checkbox" ? c.checked : c.value; renderBoard(); return; }
    if (c.matches("[data-sort]")) { S.sort = c.value; renderBoard(); return; }
  });
  document.addEventListener("keydown", async (e) => {
    if (!e.altKey || !["ArrowLeft", "ArrowRight"].includes(e.key) || e.target.closest("a,button,input,select,textarea")) return;
    const card = e.target.closest(".rw-task[data-task]"); if (!card) return;
    const columns = Array.from(document.querySelectorAll(".rw-column")), current = card.closest(".rw-column");
    const index = columns.indexOf(current), next = columns[index + (e.key === "ArrowRight" ? 1 : -1)];
    if (!next) return;
    const task = allTasks().find((item) => item.id === card.dataset.task); if (!task) return;
    e.preventDefault();
    const destination = next.dataset.column;
    const order = allTasks().filter((item) => (item.status || "unread") === destination).length * 100 + 100;
    try { await patchTask(task, { status: destination, manual_order: order }); PR.toast(PR.t("閱讀狀態已移至「{status}」。", { status: PR.t(statusLabel(destination)) })); }
    catch (error) { PR.toast(PR.t(error.message)); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.altKey || !["Enter", " "].includes(e.key) || e.target.closest("a,button,input,select,textarea,label")) return;
    const card = e.target.closest(".rw-task[data-task]");
    if (!card || S.tab !== "board") return;
    e.preventDefault(); openQuickPeek(card.dataset.task, card);
  });
  document.addEventListener("input", (e) => {
    if (e.target?.id === "rw-path-topic") S.pathTopic = e.target.value;
    if (e.target?.id === "rw-path-goal") {
      S.pathGoal = e.target.value;
      S.pathGoalPreset = pathGoalOptions().find((item) => item.value === e.target.value)?.id || "custom";
    }
  });
  let dragged = null, suppressQuickPeekUntil = 0;
  document.addEventListener("dragstart", (e) => { const task = e.target.closest("[data-task]"); if (!task) return; suppressQuickPeekUntil = Date.now() + 350; dragged = task.dataset.task; e.dataTransfer.setData("text/plain", dragged); e.dataTransfer.effectAllowed = "move"; });
  document.addEventListener("dragover", (e) => { const col = e.target.closest("[data-column]"); if (!col || !dragged) return; e.preventDefault(); col.classList.add("drop-target"); });
  document.addEventListener("dragleave", (e) => { const col = e.target.closest("[data-column]"); if (col && !col.contains(e.relatedTarget)) col.classList.remove("drop-target"); });
  document.addEventListener("drop", async (e) => {
    const col = e.target.closest("[data-column]"); if (!col || !dragged) return; e.preventDefault(); col.classList.remove("drop-target");
    const task = allTasks().find((x) => x.id === dragged); const targetCard = e.target.closest("[data-task]"); if (!task) return;
    const destination = col.dataset.column; let rollback = [{ item: task, status: task.status || "unread", manual_order: task.manual_order || 0 }];
    try {
      if (targetCard && targetCard.dataset.task !== dragged) {
        const group = allTasks().filter((x) => (x.status || "unread") === destination && x.id !== dragged).sort((a, b) => Number(a.manual_order || 0) - Number(b.manual_order || 0));
        rollback = [task, ...group].map((item) => ({ item, status: item.status || "unread", manual_order: item.manual_order || 0 }));
        const at = group.findIndex((x) => x.id === targetCard.dataset.task);
        group.splice(at < 0 ? group.length : at, 0, task);
        await Promise.all(group.map((x, index) => saveTaskFields(x, { status: destination, manual_order: (index + 1) * 100 })));
        S.sort = "manual";
        const data = await PR.api(API); S.items = data.items || S.items; S.saved = data.saved || S.saved; renderBoard();
      } else {
        const group = allTasks().filter((x) => (x.status || "unread") === destination && x.id !== dragged).sort((a, b) => Number(a.manual_order || 0) - Number(b.manual_order || 0));
        rollback = [task, ...group].map((item) => ({ item, status: item.status || "unread", manual_order: item.manual_order || 0 }));
        await saveTaskFields(task, { status: destination, manual_order: (group.length + 1) * 100 });
        S.sort = "manual";
        const data = await PR.api(API); S.items = data.items || S.items; S.saved = data.saved || S.saved; renderBoard();
      }
    } catch (err) {
      const restored = await Promise.allSettled(rollback.map((x) => saveTaskFields(x.item, { status: x.status, manual_order: x.manual_order })));
      try { const data = await PR.api(API); S.items = data.items || S.items; S.saved = data.saved || S.saved; renderBoard(); } catch (_) { /* retain the last rendered board while the service reconnects */ }
      const fullyRestored = restored.every((x) => x.status === "fulfilled");
      PR.toast(fullyRestored ? PR.t("拖曳未能儲存，已還原原排序。") : PR.t("拖曳未能儲存；連線恢復後請確認排序。") ); // i18n-ok: 研究工作區依產品規格固定使用繁體中文。
    }
    dragged = null;
  });
  document.addEventListener("keydown", (e) => {
    if (window.PRMatrix && window.PRMatrix.handleKeydown(e)) return;
  });
  if (window.PRMatrix) {
    window.PRMatrix.init({
      apiBase: API,
      getItems: () => S.items || [],
      getCategories: () => S.categories || [],
      getReports: () => S.reports || [],
      openModal,
      openVaultSettings,
      esc,
      escAttr,
      titleHtml,
      renderMatrixView: renderMatrixTab,
      refreshReports,
    });
  }
  if (window.PRRadar) {
    window.PRRadar.init({
      apiBase: API,
      esc,
      escAttr,
      titleHtml,
      getItems: () => S.items || [],
      getCategories: () => S.categories || [],
      isCandidate: (work) => Boolean(candidateFor(work)),
      addCandidate: async (work) => {
        const res = await PR.api(API + "/candidate", { method: "POST", body: { paper: work } });
        if (res.candidate) S.candidates = [res.candidate].concat(S.candidates.filter((c) => c.paper_key !== res.candidate.paper_key));
        $("[data-count='candidates']").textContent = S.candidates.length || "";
        return res.candidate;
      },
      refreshLibrary: async () => {
        const data = await PR.api(API);
        S.items = normalizeItems(data.items);
        S.categories = data.categories || S.categories;
      },
    });
  }
  PR.canSleepTab = function () {
    if (window.PRMatrix?.hasActiveEditor?.()) return false;
    if ($(".rw-modal:not([hidden])")) return false;
    return true;
  };
  const searchParams = new URLSearchParams(location.search);
  if (searchParams.get("mode") === "conference") S.mode = "conference";
  if (searchParams.get("mode") === "path") S.tab = "path";
  if (searchParams.get("mode") === "candidates") S.tab = "candidates";
  if (["matrix", "comparisons"].includes(searchParams.get("mode"))) S.tab = "matrix";
  if (searchParams.get("mode") === "summaries") S.tab = "summaries";
  if (["radar", "graph"].includes(searchParams.get("mode"))) S.tab = "radar";
  if (searchParams.get("mode") === "relation") {
    S.tab = "explore";
    const work = searchParams.get("work") || searchParams.get("id") || "";
    const rel = searchParams.get("relation") || "related";
    const startTitle = searchParams.get("start_title") || searchParams.get("title") || "";
    const startDoi = searchParams.get("start_doi") || searchParams.get("doi") || "";
    if (work || startDoi || startTitle) {
      S.relationTarget = { id: work || (startDoi ? "doi:" + startDoi : startTitle), relation: rel, title: startTitle, doi: startDoi };
    }
  } else if (searchParams.has("q") && !["path", "candidates", "summaries", "matrix", "comparisons", "radar", "graph"].includes(searchParams.get("mode"))) {
    S.tab = "explore";
  }
  if (searchParams.get("q")) S.query = cleanTopicQuery(searchParams.get("q"));
  if (S.tab === "matrix" && searchParams.get("papers")) {
    const pids = searchParams.get("papers").split(",").map((id) => id.trim()).filter(Boolean);
    if (window.PRMatrix && pids.length) window.PRMatrix.openCreateFromPapers(pids, "");
  }
  init();
})(window.PR);
