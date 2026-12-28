/* 必讀雷達: bibliography entries the library keeps citing but does not yet contain. */
(function (PR) {
  "use strict";

  const PREF_KEY = "easyread-radar-filters";
  const saved = PR.ls ? PR.ls.get(PREF_KEY, {}) || {} : {};
  const R = {
    scope: ["all", "category", "seeds"].includes(saved.scope) ? saved.scope : "all",
    category: saved.category || "",
    seeds: Array.isArray(saved.seeds) ? saved.seeds.slice(0, 5) : [],
    min: Number(saved.min) >= 1 ? Number(saved.min) : 2,
    yearFrom: saved.yearFrom || "",
    yearTo: saved.yearTo || "",
    sort: saved.sort === "year" ? "year" : "count",
    importMode: saved.importMode === "translate" ? "translate" : "pdf",
    q: "",
    showIgnored: false,
    loading: false,
    loaded: false,
    error: "",
    data: null,
    seedPickerOpen: false,
    seedQuery: "",
    open: new Set(),        // hub ids with the citing-papers accordion open
    previews: {},           // hub id -> { loading, error, data, open }
    selected: new Set(),
    busy: {},               // hub id -> "import" | "candidate" | "ignore"
    imported: new Set(),    // hub ids imported during this session before reload
    candidated: new Set(),  // hub ids added to candidates in this session
    choices: {},            // hub id -> { message, candidates, noPdf }
    menuFor: "",
    batchBusy: "",
    batchDone: 0,
    batchTotal: 0,
  };
  let ctx = null;
  let requestSeq = 0, lastHtml = "";
  let qTimer = 0;

  const esc = (v) => (ctx && ctx.esc ? ctx.esc(v) : PR.esc(v));
  const escAttr = (v) => (ctx && ctx.escAttr ? ctx.escAttr(v) : PR.esc(v));
  const titleHtml = (v) => (ctx && ctx.titleHtml ? ctx.titleHtml(v) : esc(v));
  const host = () => document.querySelector("[data-view='radar']");
  const hubs = () => (R.data && R.data.hubs) || [];
  const hubById = (id) => hubs().find((h) => h.id === id);
  const items = () => (ctx && ctx.getItems ? ctx.getItems() : []) || [];
  const paperTitle = (p) => p.title_zh || p.title_en || p.short_zh || p.id;

  function persist() {
    if (!PR.ls) return;
    PR.ls.set(PREF_KEY, { scope: R.scope, category: R.category, seeds: R.seeds, min: R.min, yearFrom: R.yearFrom, yearTo: R.yearTo, sort: R.sort, importMode: R.importMode });
  }
  function availableCategories() {
    const raw = (ctx && ctx.getCategories ? ctx.getCategories() : []) || [];
    return [...new Set(raw.flatMap((c) => {
      const parts = String(c || "").split("/").filter(Boolean);
      return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
    }))].sort((a, b) => a.localeCompare(b));
  }
  function validateScope() {
    if (R.scope !== "category") return;
    const cats = availableCategories();
    if (R.category && (cats.length > 0 || items().length > 0) && !cats.includes(R.category)) {
      R.scope = "all";
      R.category = "";
      persist();
    }
  }
  function scopeReady() {
    validateScope();
    if (R.scope === "category") return Boolean(R.category);
    if (R.scope === "seeds") return R.seeds.length >= 3 && R.seeds.length <= 5;
    return true;
  }
  function query() {
    const p = new URLSearchParams({ scope: R.scope, min: String(R.min), sort: R.sort });
    if (R.scope === "category") p.set("category", R.category);
    if (R.scope === "seeds") p.set("seeds", R.seeds.join(","));
    if (R.yearFrom) p.set("year_from", R.yearFrom);
    if (R.yearTo) p.set("year_to", R.yearTo);
    if (R.q.trim()) p.set("q", R.q.trim());
    if (R.showIgnored) p.set("show_ignored", "1");
    return p.toString();
  }

  async function load() {
    if (!scopeReady()) { R.data = null; R.error = ""; R.loading = false; render(); return; }
    const seq = ++requestSeq;
    R.loading = true; R.error = ""; render();
    try {
      const data = await PR.api(ctx.apiBase + "/radar?" + query());
      if (seq !== requestSeq) return;
      R.data = data; R.loaded = true;
      const ids = new Set((data.hubs || []).map((h) => h.id));
      R.selected = new Set([...R.selected].filter((id) => ids.has(id)));
    } catch (err) {
      if (seq !== requestSeq) return;
      R.error = err.message || String(err);
    } finally {
      if (seq === requestSeq) { R.loading = false; render(); }
    }
  }

  /* ---------- filter bar ---------- */
  function scopeSeg() {
    const opts = [["all", PR.t("全部文獻庫")], ["category", PR.t("單一分類")], ["seeds", PR.t("種子論文")]];
    return '<div class="seg rw-radar-scope" role="radiogroup" aria-label="' + escAttr(PR.t("雷達範圍")) + '">' +
      opts.map(([id, label]) => '<button type="button" role="radio" data-radar-scope="' + id + '" aria-checked="' + (R.scope === id) + '" tabindex="' + (R.scope === id ? "0" : "-1") + '" class="' + (R.scope === id ? "on" : "") + '">' + esc(label) + "</button>").join("") +
      "</div>";
  }
  function categoryLabel(c) { return String(c).split("/").join(" › "); }
  function scopeDetail() {
    if (R.scope === "category") {
      // Tags store leaf paths ("NLP/RAG"); parents ("NLP") are categories too.
      const cats = availableCategories();
      if (R.category && !cats.includes(R.category)) cats.unshift(R.category);
      const options = ['<option value="">' + esc(PR.t("選擇分類…")) + "</option>"].concat(cats.map((c) => '<option value="' + escAttr(c) + '"' + (c === R.category ? " selected" : "") + ">" + esc(categoryLabel(c)) + "</option>"));
      return '<label class="rw-radar-field"><span class="rw-sr-only">' + esc(PR.t("分類")) + '</span><select data-radar-category>' + options.join("") + "</select></label>";
    }
    if (R.scope === "seeds") {
      const chips = R.seeds.map((id) => {
        const p = items().find((x) => x.id === id);
        return '<span class="rw-radar-seed">' + titleHtml(p ? paperTitle(p) : id) + '<button type="button" class="rw-radar-seed-x" data-action="radar-seed-remove" data-id="' + escAttr(id) + '" aria-label="' + escAttr(PR.t("移除種子論文")) + '">' + PR.icon("x", "sm") + "</button></span>";
      }).join("");
      return '<div class="rw-radar-seeds">' + chips +
        '<button type="button" class="btn sm line" data-action="radar-seed-picker" aria-expanded="' + R.seedPickerOpen + '" aria-controls="rw-radar-seed-picker">' + esc(R.seeds.length ? PR.t("調整種子論文") : PR.t("挑選 3–5 篇種子論文")) + "</button></div>";
    }
    return "";
  }
  function seedPicker() {
    if (R.scope !== "seeds" || !R.seedPickerOpen) return "";
    const needle = R.seedQuery.trim().toLocaleLowerCase();
    const list = items().filter((p) => !p.archived && (!needle || [p.title_zh, p.title_en, p.authors, p.year].join(" ").toLocaleLowerCase().includes(needle))).slice(0, 40);
    const full = R.seeds.length >= 5;
    const rows = list.map((p) => {
      const on = R.seeds.includes(p.id);
      return '<label class="rw-radar-seed-row' + (!on && full ? " is-disabled" : "") + '"><input type="checkbox" data-radar-seed="' + escAttr(p.id) + '"' + (on ? " checked" : "") + (!on && full ? " disabled" : "") + '><span>' + titleHtml(paperTitle(p)) + '<small>' + esc([p.year, p.venue].filter(Boolean).join(" · ")) + "</small></span></label>";
    }).join("") || '<p class="rw-source">' + esc(PR.t("沒有符合的文獻庫論文。")) + "</p>";
    return '<div class="rw-radar-seed-picker" id="rw-radar-seed-picker"><div class="rw-radar-seed-head"><input type="search" data-radar-seed-query value="' + escAttr(R.seedQuery) + '" placeholder="' + escAttr(PR.t("搜尋文獻庫論文")) + '" aria-label="' + escAttr(PR.t("搜尋文獻庫論文")) + '"><span class="rw-source">' + esc(PR.t("已選 {n} / 5 篇", { n: R.seeds.length })) + '</span><button type="button" class="btn sm accent" data-action="radar-seed-done">' + esc(PR.t("完成")) + "</button></div><div class=\"rw-radar-seed-list\">" + rows + "</div></div>";
  }
  function yearSummary() {
    if (R.yearFrom && R.yearTo) return R.yearFrom + "–" + R.yearTo;
    if (R.yearFrom) return PR.t("{y} 以後", { y: R.yearFrom });
    if (R.yearTo) return PR.t("{y} 以前", { y: R.yearTo });
    return PR.t("全部年份");
  }
  function yearFilter() {
    const panel = R.yearOpen
      ? '<div class="rw-radar-pop" id="rw-radar-year-pop" role="group" aria-label="' + escAttr(PR.t("年份範圍")) + '">' +
        '<input type="number" min="1900" max="2100" data-radar-year="from" value="' + escAttr(R.yearFrom) + '" placeholder="' + escAttr(PR.t("起始年")) + '" aria-label="' + escAttr(PR.t("起始年份")) + '"><span aria-hidden="true">–</span>' +
        '<input type="number" min="1900" max="2100" data-radar-year="to" value="' + escAttr(R.yearTo) + '" placeholder="' + escAttr(PR.t("結束年")) + '" aria-label="' + escAttr(PR.t("結束年份")) + '">' +
        ((R.yearFrom || R.yearTo) ? '<button type="button" class="btn sm ghost" data-action="radar-year-clear">' + esc(PR.t("清除")) + "</button>" : "") +
        "</div>"
      : "";
    return '<div class="rw-radar-field rw-radar-year"><span>' + esc(PR.t("年份")) + '</span><button type="button" class="rw-radar-pop-btn" data-action="radar-year-toggle" aria-expanded="' + (R.yearOpen ? "true" : "false") + '" aria-controls="rw-radar-year-pop">' + esc(yearSummary()) + PR.icon("chevron") + "</button>" + panel + "</div>";
  }
  function filterBar() {
    const minOpts = [1, 2, 3, 4, 5].map((n) => '<option value="' + n + '"' + (n === R.min ? " selected" : "") + ">≥ " + n + "</option>").join("");
    const ignored = R.data ? R.data.ignored_count || 0 : 0;
    return '<div class="rw-panel rw-radar-bar">' +
      '<div class="rw-radar-row">' + scopeSeg() + scopeDetail() + "</div>" + seedPicker() +
      '<div class="rw-radar-row rw-radar-filters">' +
      '<label class="rw-radar-field"><span>' + esc(PR.t("共引門檻")) + '</span><select data-radar-min>' + minOpts + "</select></label>" +
      yearFilter() +
      '<label class="rw-radar-field"><span>' + esc(PR.t("排序")) + '</span><select data-radar-sort><option value="count"' + (R.sort === "count" ? " selected" : "") + ">" + esc(PR.t("被引用次數")) + '</option><option value="year"' + (R.sort === "year" ? " selected" : "") + ">" + esc(PR.t("年份（新到舊）")) + "</option></select></label>" +
      '<input type="search" class="rw-radar-search" data-radar-q value="' + escAttr(R.q) + '" placeholder="' + escAttr(PR.t("篩選標題、作者或出處")) + '" aria-label="' + escAttr(PR.t("關鍵字篩選")) + '">' +
      '<label class="rw-check"><input type="checkbox" data-radar-show-ignored' + (R.showIgnored ? " checked" : "") + ">" + esc(PR.t("顯示已忽略項目")) + (ignored ? ' <span class="rw-count">' + ignored + "</span>" : "") + "</label>" +
      "</div></div>";
  }

  /* ---------- cards ---------- */
  function formatRadarAuthors(raw, maxCount = 3) {
    let str = String(raw || "").trim();
    if (!str) return "";
    const hadEtAl = /\bet\s+al\.?\s*$/i.test(str);
    str = str.replace(/,?\s*\bet\s+al\.?\s*$/i, "").trim();
    const parts = str.split(/\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return "";
    const singleLatin = /^[A-Z][a-zA-Z'’-]+$/;
    const normalized = [];
    for (let i = 0; i < parts.length; i++) {
      const cur = parts[i], next = parts[i + 1];
      if (next && singleLatin.test(cur) && singleLatin.test(next)) {
        normalized.push(next + " " + cur);
        i++;
      } else {
        normalized.push(cur);
      }
    }
    const truncated = normalized.length > maxCount;
    const head = (truncated ? normalized.slice(0, maxCount) : normalized).join(", "); // i18n-ok: author separator
    return head + (truncated || hadEtAl ? " et al." : ""); // i18n-ok: bibliographic suffix
  }
  function idHtml(h) {
    if (h.arxiv) {
      const href = "https://arxiv.org/abs/" + encodeURIComponent(h.arxiv);
      return '<a class="rw-radar-idlink" href="' + escAttr(href) + '" target="_blank" rel="noopener">arXiv:' + esc(h.arxiv) + ' ↗</a>';
    }
    if (h.doi) {
      const href = "https://doi.org/" + encodeURIComponent(h.doi).replace(/%2F/gi, "/");
      return '<a class="rw-radar-idlink" href="' + escAttr(href) + '" target="_blank" rel="noopener">DOI ' + esc(h.doi) + ' ↗</a>';
    }
    return "";
  }
  function contextToggleLabel(h) {
    const list = Array.isArray(h.cited_by) ? h.cited_by : [];
    const shorts = [];
    for (const c of list) {
      const rawTitle = String(c?.title || "").split(/[：:]/, 1)[0].trim();
      if (!rawTitle) continue;
      shorts.push(rawTitle.length > 18 ? rawTitle.slice(0, 18).trim() + "…" : rawTitle);
      if (shorts.length >= 2) break;
    }
    if (!shorts.length) return PR.t("檢視引用脈絡");
    const sep = (PR.lang === "en" || PR.lang === "pt-BR") ? ", " : "、"; // i18n-ok: separator
    const joined = shorts.join(sep) + (list.length > 2 ? PR.t(" 等") : "");
    return PR.t("引用自 {titles}", { titles: joined });
  }
  function contextList(h) {
    const rows = (h.cited_by || []).map((c) => {
      const where = (c.passages || [])[0];
      const href = "/read/" + encodeURIComponent(c.id) + (where && where.block ? "#b-" + encodeURIComponent(where.block) : "#ref-" + encodeURIComponent(c.ref_id || ""));
      const label = /^\d+[a-z]?$/.test(String(c.ref_label || "")) ? "[" + c.ref_label + "]" : (c.ref_label || "");
      const loc = where ? [where.section, where.page ? PR.t("第 {page} 頁", { page: where.page }) : ""].filter(Boolean).join(" · ") : PR.t("正文中找不到標號，連到參考文獻條目");
      return '<li><a href="' + escAttr(href) + '" target="_blank" rel="noopener" class="rw-radar-cite-title">' + titleHtml(c.title) + '</a>' +
        '<div class="rw-radar-cite-loc">' + (label ? '<span class="rw-chip">' + esc(label) + "</span>" : "") + "<span>" + esc(loc) + "</span></div>" +
        (where && where.excerpt ? '<blockquote class="rw-radar-excerpt">' + esc(where.excerpt) + "</blockquote>" : "") + "</li>";
    }).join("");
    return '<ul class="rw-radar-cites" id="rw-radar-cites-' + escAttr(h.id) + '">' + rows + "</ul>";
  }
  function pdfFallback(h) {
    const scholar = "https://scholar.google.com/scholar?q=" + encodeURIComponent(h.title || "");
    return '<div class="rw-radar-fallback"><span>' + esc(PR.t("沒有找到公開 PDF。")) + '</span>' +
      '<a class="btn sm line" href="' + escAttr(scholar) + '" target="_blank" rel="noopener">' + PR.icon("search", "sm") + esc(PR.t("在 Google Scholar 搜尋")) + "</a>" +
      '<label class="btn sm line rw-radar-upload">' + PR.icon("upload", "sm") + esc(PR.t("手動上傳 PDF 綁定此書目")) + '<input type="file" accept="application/pdf,.pdf" data-radar-upload="' + escAttr(h.id) + '" hidden></label></div>';
  }
  function previewBlock(h) {
    const pv = R.previews[h.id];
    if (!pv || !pv.open) return "";
    if (pv.loading) return '<div class="rw-radar-preview" role="status"><i class="spin"></i> ' + esc(PR.t("正在查詢摘要與公開 PDF…")) + "</div>";
    if (pv.error) return '<div class="rw-radar-preview rw-error" role="alert">' + esc(PR.t(pv.error)) + ' <button type="button" class="linkish" data-action="radar-preview" data-id="' + escAttr(h.id) + '" data-force="1">' + esc(PR.t("重試")) + "</button></div>";
    const d = pv.data || {};
    const pdf = d.pdf_kind === "arxiv" ? '<span class="rw-chip oa">' + esc(PR.t("arXiv 可下載")) + "</span>"
      : d.pdf_kind === "oa" ? '<span class="rw-chip oa">' + esc(PR.t("有公開 PDF")) + "</span>"
        : '<span class="rw-chip">' + esc(PR.t("沒有公開 PDF")) + "</span>";
    const meta = [d.authors, d.year, d.venue].filter(Boolean).join(" · ");
    return '<div class="rw-radar-preview">' +
      '<div class="rw-radar-preview-head">' + pdf + (meta ? '<span class="meta">' + esc(meta) + "</span>" : "") + (d.page_url ? '<a class="linkish" href="' + escAttr(d.page_url) + '" target="_blank" rel="noopener">' + esc(PR.t("論文來源")) + "</a>" : "") + "</div>" +
      '<p class="abstract">' + esc(d.abstract || (d.found ? PR.t("來源未提供摘要。") : PR.t("線上書目資料庫沒有找到相符的條目。"))) + "</p>" +
      (d.found ? "" : '<div><button type="button" class="linkish" data-action="radar-preview" data-force="1" data-id="' + escAttr(h.id) + '">' + esc(PR.t("重新查詢")) + "</button></div>") +
      (d.pdf_kind === "none" ? pdfFallback(h) : "") + "</div>";
  }
  function choiceBlock(h) {
    const ch = R.choices[h.id];
    if (!ch) return "";
    const withPdf = (ch.candidates || []).filter((c) => c.has_pdf && c.pdf_ref);
    const list = withPdf.slice(0, 4).map((c) => '<li><span>' + titleHtml(c.title) + '<small>' + esc([c.authors, c.year, c.venue].filter(Boolean).join(" · ")) + '</small></span><button type="button" class="btn sm accent" data-action="radar-import-choice" data-id="' + escAttr(h.id) + '" data-ref="' + escAttr(c.pdf_ref) + '">' + esc(PR.t("匯入此版本")) + "</button></li>").join("");
    return '<div class="rw-radar-choice" role="status"><p>' + esc(PR.t(ch.message || "")) + "</p>" + (list ? '<ul>' + list + "</ul>" : pdfFallback(h)) + "</div>";
  }
  function importButton(h) {
    const busy = R.busy[h.id] === "import";
    const done = R.imported.has(h.id);
    const menuOpen = R.menuFor === h.id;
    const isTranslateDefault = R.importMode === "translate";
    const mainLabel = done ? PR.t("已在文獻庫") : busy ? PR.t("入庫中…") : (isTranslateDefault ? PR.t("入庫並翻譯") : PR.t("一鍵入庫"));
    const mainTip = isTranslateDefault
      ? PR.t("目前預設：下載 PDF 入庫並自動排入翻譯")
      : PR.t("預設：僅下載 PDF 入庫（不自動翻譯）");
    return '<div class="rw-radar-split">' +
      '<span class="rw-radar-tipwrap">' +
        '<button type="button" class="btn sm accent" data-action="radar-import" data-translate="' + (isTranslateDefault ? "1" : "0") + '" data-id="' + escAttr(h.id) + '" aria-describedby="rw-radar-imp-tip-' + escAttr(h.id) + '"' + (busy || done ? " disabled" : "") + ">" + (busy ? '<i class="spin"></i> ' : "") + esc(mainLabel) + "</button>" +
        '<span class="rw-radar-tip" id="rw-radar-imp-tip-' + escAttr(h.id) + '" role="tooltip">' + esc(mainTip) + "</span>" +
      "</span>" +
      '<button type="button" class="btn sm accent rw-radar-split-toggle" data-action="radar-import-menu" data-id="' + escAttr(h.id) + '" aria-haspopup="menu" aria-expanded="' + menuOpen + '" aria-label="' + escAttr(PR.t("更多入庫方式")) + '"' + (busy || done ? " disabled" : "") + ">" + PR.icon("chevron", "sm") + "</button>" +
      (menuOpen ? '<div class="rw-radar-menu" role="menu">' +
        '<button type="button" role="menuitem" data-action="radar-import" data-translate="0" data-id="' + escAttr(h.id) + '">' + esc(PR.t("僅下載 PDF 入庫")) + (!isTranslateDefault ? " ✓" : "") + "</button>" +
        '<button type="button" role="menuitem" data-action="radar-import" data-translate="1" data-id="' + escAttr(h.id) + '">' + esc(PR.t("入庫並翻譯")) + (isTranslateDefault ? " ✓" : "") + "</button>" +
        "</div>" : "") +
      "</div>";
  }
  function card(h) {
    const inCandidate = R.candidated.has(h.id) || (ctx.isCandidate ? ctx.isCandidate(work(h)) : false);
    const busy = R.busy[h.id];
    const rawAuthors = h.authors || h.first_author || "";
    const shortAuthors = formatRadarAuthors(rawAuthors, 3);
    const metaParts = [
      shortAuthors ? '<span title="' + escAttr(rawAuthors) + '">' + esc(shortAuthors) + "</span>" : "",
      h.venue ? "<span>" + esc(h.venue) + "</span>" : "",
      idHtml(h),
    ].filter(Boolean);
    const pv = R.previews[h.id];
    const open = R.open.has(h.id);
    const count = h.co_citation_count;
    const ignoreLabel = h.ignored ? PR.t("取消忽略") : PR.t("忽略");
    const ignoreTip = h.ignored
      ? PR.t("取消忽略，重新顯示於必讀雷達")
      : PR.t("忽略此論文，可於右上角「顯示已忽略項目」還原");
    return '<article class="rw-card rw-radar-card' + (h.ignored ? " is-ignored" : "") + (R.selected.has(h.id) ? " is-selected" : "") + '">' +
      '<label class="rw-radar-pick"><input type="checkbox" data-radar-select="' + escAttr(h.id) + '"' + (R.selected.has(h.id) ? " checked" : "") + '><span class="rw-sr-only">' + esc(PR.t("選取「{title}」", { title: h.title })) + "</span></label>" +
      '<div class="rw-radar-weight" aria-label="' + escAttr(PR.t("被 {n} 篇引用", { n: count })) + '"><b>' + count + '</b><span>' + esc(PR.t("篇引用")) + '</span>' + (h.year ? "<small>" + esc(h.year) + "</small>" : "") + "</div>" +
      '<div class="rw-radar-main">' +
      '<h3><button type="button" class="rw-radar-titlebtn" data-action="radar-preview" data-id="' + escAttr(h.id) + '">' + titleHtml(h.title) + "</button></h3>" +
      (metaParts.length ? '<div class="meta">' + metaParts.join(" · ") + "</div>" : "") +
      (h.ignored ? '<div><span class="rw-chip">' + esc(PR.t("已忽略")) + "</span></div>" : "") +
      '<div class="rw-radar-toggles">' +
      '<button type="button" class="linkish" data-action="radar-preview" data-id="' + escAttr(h.id) + '" aria-expanded="' + Boolean(pv && pv.open) + '">' + esc(pv && pv.open ? PR.t("收合詳情") : PR.t("預覽詳情")) + "</button>" +
      '<button type="button" class="linkish rw-radar-ctx-btn" data-action="radar-context" data-id="' + escAttr(h.id) + '" aria-expanded="' + open + '" aria-controls="rw-radar-cites-' + escAttr(h.id) + '">' + esc(contextToggleLabel(h)) + ' <span class="rw-radar-caret' + (open ? " open" : "") + '" aria-hidden="true">▾</span></button>' +
      "</div>" +
      previewBlock(h) + choiceBlock(h) + (open ? contextList(h) : "") +
      "</div>" +
      '<div class="rw-radar-actions">' + importButton(h) +
      '<button type="button" class="btn sm line" data-action="radar-candidate" data-id="' + escAttr(h.id) + '"' + (inCandidate || busy === "candidate" ? " disabled" : "") + ">" + esc(busy === "candidate" ? PR.t("加入中…") : inCandidate ? PR.t("已在候選") : PR.t("加入候選")) + "</button>" +
      '<span class="rw-radar-tipwrap rw-radar-ignore-wrap">' +
        '<button type="button" class="btn sm line icon" data-action="radar-ignore" data-id="' + escAttr(h.id) + '" aria-label="' + escAttr(ignoreLabel + "：" + ignoreTip) + '"' + (busy === "ignore" ? " disabled" : "") + ">" + PR.icon(h.ignored ? "eye" : "eyeOff", "sm") + "</button>" + // i18n-ok: separator
        '<span class="rw-radar-tip is-right" role="tooltip">' + esc(ignoreTip) + "</span>" +
      "</span>" +
      "</div></article>";
  }
  function skeleton() {
    return '<div class="rw-radar-list" aria-hidden="true">' + Array.from({ length: 4 }, () => '<article class="rw-card rw-radar-card rw-skeleton"><i></i><i></i><i></i></article>').join("") + "</div>";
  }
  function body() {
    if (!scopeReady()) {
      const msg = R.scope === "category" ? PR.t("選擇一個分類，雷達只看這個分類（含子分類）裡的論文引用了什麼。") : PR.t("挑 3 到 5 篇種子論文，找出它們共同引用、但你還沒收藏的論文。");
      return '<div class="rw-empty">' + esc(msg) + "</div>";
    }
    if (R.loading && !R.data) return skeleton() + '<p class="rw-source" role="status">' + esc(PR.t("正在分析文獻庫的參考文獻…")) + "</p>";
    if (R.error) return '<div class="rw-error" role="alert">' + esc(PR.t("無法載入必讀雷達：{message}", { message: PR.t(R.error) })) + ' <button type="button" class="btn sm line" data-action="radar-reload">' + esc(PR.t("重試")) + "</button></div>";
    const data = R.data || { hubs: [], total: 0, scope_count: 0 };
    if (!data.scope_count) return '<div class="rw-empty">' + esc(PR.t("這個範圍裡還沒有論文。先匯入論文，雷達才有參考文獻可以分析。")) + "</div>";
    if (!data.hubs.length) {
      const filtered = Boolean(R.q.trim() || R.yearFrom || R.yearTo);
      const hint = R.min > 1 ? PR.t("沒有符合條件的共引缺口。可以把共引門檻調低，或清除年份與關鍵字篩選。") : PR.t("沒有符合條件的共引缺口。");
      return '<div class="rw-empty">' + esc(hint) + (filtered ? ' <button type="button" class="btn sm line" data-action="radar-clear-filters">' + esc(PR.t("清除篩選")) + "</button>" : "") + (R.min > 1 ? ' <button type="button" class="btn sm line" data-action="radar-min" data-value="' + (R.min - 1) + '">' + esc(PR.t("門檻改為 ≥ {n}", { n: R.min - 1 })) + "</button>" : "") + "</div>";
    }
    const overflow = data.total > data.hubs.length ? '<p class="rw-source">' + esc(PR.t("只列出前 {n} 篇；提高門檻或加上篩選可以縮小範圍。", { n: data.hubs.length })) + "</p>" : "";
    return '<div class="rw-radar-summary"><span role="status">' + esc(PR.t("找到 {n} 篇共引缺口", { n: data.total })) + ' · ' + esc(PR.t("分析了 {n} 篇論文", { n: data.scope_count })) + (R.loading ? ' <i class="spin" aria-label="' + escAttr(PR.t("更新中")) + '"></i>' : "") + "</span>" +
      '<label class="rw-check"><input type="checkbox" data-radar-select-all' + (R.selected.size && R.selected.size === data.hubs.length ? " checked" : "") + ">" + esc(PR.t("全選")) + "</label></div>" +
      (data.incomplete ? '<p class="rw-stale">' + esc(PR.t("有部分論文資料讀取失敗，結果可能不完整。")) + "</p>" : "") +
      '<div class="rw-radar-list">' + data.hubs.map(card).join("") + "</div>" + overflow;
  }
  function batchBar() {
    if (!R.selected.size) return "";
    const busy = R.batchBusy, progress = R.batchTotal > 1 ? " " + R.batchDone + "/" + R.batchTotal : "";
    return '<div class="rw-radar-batch" role="region" aria-label="' + escAttr(PR.t("批次操作")) + '"><span>' + esc(PR.t("已選 {n} 篇", { n: R.selected.size })) + "</span>" +
      '<button type="button" class="btn sm line" data-action="radar-batch-candidate"' + (busy ? " disabled" : "") + ">" + (busy === "candidate" ? '<i class="spin"></i> ' : "") + esc(PR.t("批次加入候選") + (busy === "candidate" ? progress : "")) + "</button>" +
      '<button type="button" class="btn sm accent" data-action="radar-batch-import"' + (busy ? " disabled" : "") + ">" + (busy === "import" ? '<i class="spin"></i> ' : "") + esc(PR.t("批次入庫") + (busy === "import" ? progress : "")) + "</button>" +
      '<button type="button" class="btn sm line icon" data-action="radar-batch-clear"' + (busy ? " disabled" : "") + ' aria-label="' + escAttr(PR.t("取消選取")) + '" title="' + escAttr(PR.t("取消選取")) + '">' + PR.icon("x", "sm") + "</button></div>";
  }
  function render() {
    const el = host();
    if (!el || !ctx) return;
    const focusKey = document.activeElement && el.contains(document.activeElement) ? focusSignature(document.activeElement) : "";
    const html = '<div class="rw-section-head"><div><h2>' + esc(PR.t("必讀雷達")) + "</h2><p>" + esc(PR.t("從文獻庫的參考文獻找出被多篇論文共同引用、但你還沒收藏的論文。")) + "</p></div></div>" +
      filterBar() + body() + batchBar();
    // The workspace refreshes on a timer; leave the page alone when nothing changed.
    if (html === lastHtml && el.childElementCount) return;
    lastHtml = html;
    const seedScroll = el.querySelector?.(".rw-radar-seed-list")?.scrollTop || 0;
    el.innerHTML = html;
    if (seedScroll) { const list = el.querySelector(".rw-radar-seed-list"); if (list) list.scrollTop = seedScroll; }
    if (focusKey) restoreFocus(el, focusKey);
  }
  // Re-rendering replaces the DOM; keep keyboard focus on the equivalent control.
  function focusSignature(node) {
    for (const attr of ["data-radar-q", "data-radar-seed-query", "data-radar-min", "data-radar-sort", "data-radar-category", "data-radar-year", "data-radar-scope", "data-radar-select", "data-radar-seed", "data-radar-show-ignored", "data-radar-select-all"]) {
      if (node.hasAttribute && node.hasAttribute(attr)) return "[" + attr + '="' + (node.getAttribute(attr) || "").replace(/"/g, '\\"') + '"]';
    }
    if (node.dataset && node.dataset.action) return '[data-action="' + node.dataset.action + '"]' + (node.dataset.id ? '[data-id="' + node.dataset.id.replace(/"/g, '\\"') + '"]' : "");
    return "";
  }
  function restoreFocus(el, selector) {
    let node = null;
    try { node = el.querySelector(selector); } catch (_) { node = null; }
    if (!node) return;
    node.focus({ preventScroll: true });
    if (node.tagName === "INPUT" && (node.type === "search" || node.type === "text")) {
      const end = node.value.length;
      try { node.setSelectionRange(end, end); } catch (_) { /* number inputs have no selection */ }
    }
  }

  /* ---------- actions ---------- */
  function work(h) {
    return { title: h.title, authors: h.authors || h.first_author || "", year: h.year || "", venue: h.venue || "", doi: h.doi || "", arxiv: h.arxiv || "", url: h.url || "", source: PR.t("必讀雷達") };
  }
  function citer(h) {
    return (h.cited_by || []).find((c) => c.ref_id && c.fingerprint) || null;
  }
  async function importHub(h, opts) {
    const c = citer(h);
    if (!c) throw new Error(PR.t("找不到可對應的參考文獻條目。"));
    const base = "/api/p/" + encodeURIComponent(c.id) + "/";
    const translate = Boolean(opts.translate);
    if (opts.file) {
      return PR.api(base + "citation-import-pdf?name=" + encodeURIComponent(opts.file.name) + "&translate=" + (translate ? "1" : "0") +
        "&ref_id=" + encodeURIComponent(c.ref_id) + "&fingerprint=" + encodeURIComponent(c.fingerprint), { method: "POST", body: opts.file });
    }
    return PR.api(base + "citation-import", { method: "POST", body: { ref_id: c.ref_id, fingerprint: c.fingerprint, translate, ...(opts.ref ? { ref: opts.ref } : { citation_text: h.citation_text }) } });
  }
  function importMessage(res, translate) {
    if (res.citation_error) return PR.t("論文已加入文獻庫，但未能關聯此引用：{msg}", { msg: res.citation_error });
    if (translate && (res.translation === "queued" || res.translation === "active")) return PR.t("論文已入庫，翻譯任務已加入佇列。");
    return res.new ? PR.t("已加入文獻庫，原頁正在準備。") : PR.t("論文已在文獻庫中，已關聯此引用。");
  }
  async function afterImport() {
    if (ctx.refreshLibrary) await ctx.refreshLibrary().catch(() => {});
    await load();
  }
  async function runImport(h, opts) {
    R.busy[h.id] = "import"; R.menuFor = ""; delete R.choices[h.id]; render();
    try {
      const res = await importHub(h, opts);
      if (res && res.needs_choice) {
        R.choices[h.id] = { message: res.message, candidates: res.candidates || [] };
        return false;
      }
      PR.toast(esc(importMessage(res, opts.translate)), { label: PR.t("開啟論文"), fn: () => window.open("/read/" + encodeURIComponent(res.id), "_blank", "noopener") }, 8000);
      R.imported.add(h.id);
      R.selected.delete(h.id);
      await afterImport();
      return true;
    } finally {
      delete R.busy[h.id]; render();
    }
  }
  async function togglePreview(h, force) {
    const pv = R.previews[h.id];
    if (pv && pv.open && !force) { pv.open = false; render(); return; }
    if (pv && pv.data && !force) { pv.open = true; render(); return; }
    R.previews[h.id] = { open: true, loading: true };
    render();
    try {
      const res = await PR.api(ctx.apiBase + "/radar/preview", { method: "POST", body: { hub: { id: h.id, title: h.title, doi: h.doi, arxiv: h.arxiv, citation_text: h.citation_text, url: h.url } } });
      R.previews[h.id] = { open: true, data: res.preview };
    } catch (err) {
      R.previews[h.id] = { open: true, error: err.message || String(err) };
    }
    render();
  }
  async function setIgnored(h, ignored) {
    R.busy[h.id] = "ignore"; render();
    try {
      await PR.api(ctx.apiBase + "/radar/ignore", { method: "POST", body: { hub: { id: h.id, title: h.title, aliases: h.aliases }, ignored } });
      R.selected.delete(h.id);
      PR.toast(esc(ignored ? PR.t("已忽略「{title}」。", { title: h.title }) : PR.t("已取消忽略。")), ignored ? { label: PR.t("復原"), fn: () => setIgnored(h, false).catch((err) => PR.toast(esc(PR.t(err.message)))) } : null);
      await load();
    } finally { delete R.busy[h.id]; render(); }
  }
  async function batch(kind) {
    const list = [...R.selected].map(hubById).filter(Boolean);
    if (!list.length || R.batchBusy) return;
    R.batchBusy = kind; R.batchDone = 0; R.batchTotal = list.length; render();
    let done = 0, skipped = 0, failure = "";
    try {
      for (const h of list) {
        try {
          if (kind === "candidate") {
            if (!(ctx.isCandidate && ctx.isCandidate(work(h)))) await ctx.addCandidate(work(h));
            done += 1;
          } else {
            const res = await importHub(h, {});
            if (res && res.needs_choice) { R.choices[h.id] = { message: res.message, candidates: res.candidates || [] }; skipped += 1; }
            else { done += 1; R.selected.delete(h.id); }
          }
        } catch (err) {
          skipped += 1;
          if (kind === "import") R.choices[h.id] = { message: err.message || String(err), candidates: [] };
          else failure = err.message || String(err);
        }
        R.batchDone += 1; render();
      }
    } finally {
      R.batchBusy = "";
      if (kind === "candidate" && !skipped) R.selected.clear(); // keep the selection so the rest can be retried
    }
    PR.toast(esc(kind === "candidate"
      ? skipped ? PR.t("已加入 {done} 篇，{skipped} 篇失敗：{message}", { done, skipped, message: PR.t(failure) }) : PR.t("已加入 {n} 篇到候選清單。", { n: done })
      : skipped ? PR.t("已入庫 {done} 篇；{skipped} 篇需要你選版本或手動提供 PDF。", { done, skipped }) : PR.t("已入庫 {n} 篇。", { n: done })));
    if (kind === "import" && done) await afterImport(); else render();
  }

  async function handleAction(b) {
    const action = b && b.dataset ? b.dataset.action : "";
    if (!action || !action.startsWith("radar-")) return false;
    const h = b.dataset.id ? hubById(b.dataset.id) : null;
    switch (action) {
      case "radar-reload": await load(); return true;
      case "radar-year-toggle":
        R.yearOpen = !R.yearOpen; render();
        if (R.yearOpen) host()?.querySelector('[data-radar-year="from"]')?.focus();
        return true;
      case "radar-year-clear":
        R.yearFrom = ""; R.yearTo = ""; R.yearOpen = false; persist(); await load();
        host()?.querySelector('[data-action="radar-year-toggle"]')?.focus();
        return true;
      case "radar-clear-filters":
        R.q = ""; R.yearFrom = ""; R.yearTo = ""; persist(); await load();
        host()?.querySelector("[data-radar-q]")?.focus();
        return true;
      case "radar-min": R.min = Number(b.dataset.value) || 1; persist(); await load(); return true;
      case "radar-seed-picker": R.seedPickerOpen = !R.seedPickerOpen; render(); return true;
      case "radar-seed-done": R.seedPickerOpen = false; render(); if (scopeReady()) await load(); return true;
      case "radar-seed-remove": R.seeds = R.seeds.filter((id) => id !== b.dataset.id); persist(); if (scopeReady()) await load(); else render(); return true;
      case "radar-preview": if (h) await togglePreview(h, b.dataset.force === "1"); return true;
      case "radar-context": if (h) { R.open.has(h.id) ? R.open.delete(h.id) : R.open.add(h.id); render(); } return true;
      case "radar-import-menu": R.menuFor = R.menuFor === b.dataset.id ? "" : b.dataset.id; render();
        if (R.menuFor) host()?.querySelector(".rw-radar-menu [role=menuitem]")?.focus();
        return true;
      case "radar-import":
        if (h) {
          if (b.dataset.translate === "0" || b.dataset.translate === "1") {
            const nextMode = b.dataset.translate === "1" ? "translate" : "pdf";
            if (R.importMode !== nextMode) { R.importMode = nextMode; persist(); }
          }
          await runImport(h, { translate: b.dataset.translate === "1" });
        }
        return true;
      case "radar-import-choice": if (h) await runImport(h, { ref: b.dataset.ref }); return true;
      case "radar-candidate":
        if (!h) return true;
        R.busy[h.id] = "candidate"; render();
        try { await ctx.addCandidate(work(h)); R.candidated.add(h.id); PR.toast(esc(PR.t("已加入候選清單。"))); }
        finally { delete R.busy[h.id]; render(); }
        return true;
      case "radar-ignore": if (h) await setIgnored(h, !h.ignored); return true;
      case "radar-batch-candidate": await batch("candidate"); return true;
      case "radar-batch-import": await batch("import"); return true;
      case "radar-batch-clear": R.selected.clear(); render(); return true;
      default: return false;
    }
  }
  function handleInput(t) {
    if (t.matches("[data-radar-q]")) {
      R.q = t.value;
      clearTimeout(qTimer);
      qTimer = setTimeout(load, 300);
      return true;
    }
    if (t.matches("[data-radar-seed-query]")) { R.seedQuery = t.value; render(); return true; }
    return false;
  }
  function handleChange(t) {
    if (t.matches("[data-radar-category]")) { R.category = t.value; persist(); load(); return true; }
    if (t.matches("[data-radar-min]")) { R.min = Number(t.value) || 2; persist(); load(); return true; }
    if (t.matches("[data-radar-sort]")) { R.sort = t.value === "year" ? "year" : "count"; persist(); load(); return true; }
    if (t.matches("[data-radar-year]")) {
      const v = /^\d{4}$/.test(t.value) ? t.value : "";
      if (t.dataset.radarYear === "from") R.yearFrom = v; else R.yearTo = v;
      persist(); load(); return true;
    }
    if (t.matches("[data-radar-show-ignored]")) { R.showIgnored = t.checked; load(); return true; }
    if (t.matches("[data-radar-select]")) { t.checked ? R.selected.add(t.dataset.radarSelect) : R.selected.delete(t.dataset.radarSelect); render(); return true; }
    if (t.matches("[data-radar-select-all]")) { R.selected = t.checked ? new Set(hubs().map((h) => h.id)) : new Set(); render(); return true; }
    if (t.matches("[data-radar-seed]")) {
      const id = t.dataset.radarSeed;
      if (t.checked && R.seeds.length < 5 && !R.seeds.includes(id)) R.seeds.push(id);
      if (!t.checked) R.seeds = R.seeds.filter((x) => x !== id);
      persist(); render(); return true;
    }
    if (t.matches("[data-radar-upload]")) {
      const h = hubById(t.dataset.radarUpload), file = t.files && t.files[0];
      if (h && file) runImport(h, { file }).catch((err) => PR.toast(esc(err.message)));
      return true;
    }
    return false;
  }
  function setScope(scope) {
    if (scope === R.scope) return;
    R.scope = scope; R.seedPickerOpen = scope === "seeds" && R.seeds.length < 3; R.data = null; R.selected.clear();
    persist(); load();
  }
  document.addEventListener("click", (e) => {
    const scope = e.target.closest && e.target.closest("[data-radar-scope]");
    if (scope) { setScope(scope.dataset.radarScope); return; }
    if (R.menuFor && !(e.target.closest && e.target.closest(".rw-radar-split"))) { R.menuFor = ""; render(); }
    if (R.yearOpen && !(e.target.closest && e.target.closest(".rw-radar-year"))) { R.yearOpen = false; render(); }
  });
  document.addEventListener("keydown", (e) => {
    const radio = e.target.closest && e.target.closest("[data-radar-scope]");
    if (radio && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      const order = ["all", "category", "seeds"];
      let i = order.indexOf(R.scope);
      if (e.key === "Home") i = 0; else if (e.key === "End") i = order.length - 1;
      else i = (i + (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1) + order.length) % order.length;
      setScope(order[i]);
      host()?.querySelector('[data-radar-scope="' + order[i] + '"]')?.focus();
      return;
    }
    const item = e.target.closest && e.target.closest(".rw-radar-menu [role=menuitem]");
    if (item && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      const all = [...item.parentElement.querySelectorAll("[role=menuitem]")];
      const at = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : (all.indexOf(item) + (e.key === "ArrowUp" ? -1 : 1) + all.length) % all.length;
      all[at].focus();
      return;
    }
    if (e.key === "Escape" && R.yearOpen) {
      R.yearOpen = false; render();
      host()?.querySelector('[data-action="radar-year-toggle"]')?.focus();
      return;
    }
    if (e.key === "Escape" && R.menuFor) {
      const id = R.menuFor; R.menuFor = ""; render();
      host()?.querySelector('[data-action="radar-import-menu"][data-id="' + CSS.escape(id) + '"]')?.focus();
    }
  });

  function init(options) {
    ctx = options;
    const params = new URLSearchParams(location.search);
    if (params.get("category")) { R.scope = "category"; R.category = params.get("category"); persist(); }
  }
  window.PRRadar = { init, load, render, handleAction, handleInput, handleChange, state: R };
})(window.PR);
