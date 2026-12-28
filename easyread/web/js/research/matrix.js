/* 文獻矩陣: per-paper evidence table plus the review reports generated from it. */
(function (PR) {
  "use strict";

  const MAX_CELL_CHARS = 4000, MAX_NAME = 80, MAX_HINT = 300; // same limits as the backend
  const POLL_MS = 1400, POLL_MAX_MS = 20000;
  const DEFAULT_DIMS = ["研究問題", "核心方法", "資料集", "評估指標", "限制"]; // i18n-ok: backend matrix dimension keys

  const MS = {
    viewMode: "matrix", // "matrix" | "report"
    matrices: [],
    activeId: "",
    activeMatrix: null,
    fillTask: null,
    loading: false,
    loaded: false,
    error: "",
    pickerOpen: false,
    pickerAddingToId: "",
    pickerCategory: "",
    pickerQuery: "",
    pickerSelected: new Set(),
    setupOpen: false,
    setupTitle: "",
    setupFocus: "",
    setupDims: new Set(DEFAULT_DIMS),
    setupCustom: [], // dimensions the user typed in; stay listed while unticked
    setupCustomDim: "",
    editingCell: null, // { matrixId, paperId, columnId, original, draft }
    pollTimer: null,
  };
  const busy = new Set(); // actions waiting for the server, so a double click is not sent twice
  let revision = 0; // bumped whenever the shown matrix changes; an older poll response must not win
  let listRequest = 0;
  let pollFailures = 0;
  let composing = false; // an IME is composing; re-rendering now would drop the characters
  let lastRender = { host: null, html: "" };

  let ctx = null;

  function apiBase() {
    return (ctx && ctx.apiBase) || "/api/research/v2";
  }

  function esc(v) {
    return ctx && ctx.esc ? ctx.esc(v) : String(v == null ? "" : v).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m]));
  }

  function escAttr(v) {
    return ctx && ctx.escAttr ? ctx.escAttr(v) : esc(v);
  }

  function titleHtml(v) {
    return ctx && ctx.titleHtml ? ctx.titleHtml(v) : esc(v);
  }

  function itemsList() {
    return (ctx && ctx.getItems ? ctx.getItems() : []) || [];
  }

  function paperById(pid) {
    return itemsList().find((item) => item.id === pid) || null;
  }

  function displayTitle(item) {
    return item.title_zh || item.title_en || item.title || item.id;
  }

  // Before the library has loaded every paper looks unknown; that is not the same as "removed".
  function isPaperMissing(pid) {
    return itemsList().length > 0 && !paperById(pid);
  }

  // Model output often arrives as one run-on line; give enumerations their own lines,
  // then render Markdown with KaTeX so $...$ math and paragraphs read properly.
  function cellText(value) {
    let text = String(value || "").replace(/\r/g, "").trim();
    if (!text.includes("\n")) {
      const marks = text.match(/(?:^|[\s；;。])(?:\(?\d{1,2}[).、]|[（(]\d{1,2}[）)]|[①-⑳]|[•·▪])\s*/g);
      if (marks && marks.length >= 2) text = text.replace(/([；;。])\s*(?=\(?\d{1,2}[).、]|[（(]\d{1,2}[）)]|[①-⑳]|[•·▪])/g, "$1\n").replace(/\s+(?=[①-⑳•▪])/g, "\n");
      else if ((text.match(/；/g) || []).length >= 2) text = text.replace(/；\s*/g, "；\n");  // i18n-ok: punctuation, not UI text
    }
    return text;
  }
  function cleanDisplayPunctuation(value) {
    const s = String(value || "").replace(/\r/g, "").trim();
    if (!s) return "";
    return s
      .replace(/[。．]+[；;，,、。．]+/g, "。") // i18n-ok: punctuation
      .replace(/[；;，,、]+[。．]+/g, "。") // i18n-ok: punctuation
      .replace(/[；;]{2,}/g, "；") // i18n-ok: punctuation
      .split("\n")
      .map((line) => line.replace(/\s*[；;，,、]+\s*$/, "").trim())
      .filter(Boolean)
      .join("\n");
  }
  function inlineMd(value, cleanPunct = false) {
    const raw = cleanPunct ? cleanDisplayPunctuation(value) : String(value || "").replace(/\r/g, "").trim();
    if (!raw) return "";
    return PR.md ? PR.md(raw, { cite: false, xref: false }) : esc(raw);
  }
  function cellHtml(value, cleanPunct = false) {
    const text = cellText(cleanPunct ? cleanDisplayPunctuation(value) : value);
    return PR.mdBlocks ? PR.mdBlocks(text, { cite: false, xref: false }) : esc(text);
  }

  function mxIcon(kind) {
    const paths = {
      check: '<polyline points="3.5 8.5 6.5 11.5 12.5 4.8"/>',
      lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
      edit: '<path d="M11.2 2.6l2.2 2.2-7.5 7.5-2.9.7.7-2.9 7.5-7.5z"/>',
      refresh: '<path d="M13 8a5 5 0 1 1-1.3-3.4"/><polyline points="13 2.5 13 5.5 10 5.5"/>',
      more: '<circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none"/>',
      plus: '<path d="M8 3.2v9.6M3.2 8h9.6"/>',
      trash: '<path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
      left: '<polyline points="9.8 3.5 5.3 8 9.8 12.5"/>',
      right: '<polyline points="6.2 3.5 10.7 8 6.2 12.5"/>',
      download: '<path d="M8 2.5v7.5M5.2 7.2L8 10l2.8-2.8M3 12.5h10"/>',
      "chevron-down": '<polyline points="4 6 8 10 12 6"/>',
      warn: '<path d="M8 2.6l6 10.6H2z"/><path d="M8 6.6v3M8 11.4v.1"/>',
      stop: '<rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.4"/>',
      close: '<path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/>',
    };
    return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[kind] || "") + "</svg>";
  }

  const PAPER_STRIPES = ["#3b6e7f", "#5b7c62", "#966f3e", "#6d5f83", "#8c5752"];
  function paperStripeColor(tags) {
    const first = Array.isArray(tags) && tags.length ? String(tags[0] || "").trim() : "";
    if (!first) return "var(--rule-2)";
    let hash = 0;
    for (let i = 0; i < first.length; i++) hash = ((hash << 5) - hash + first.charCodeAt(i)) | 0;
    return PAPER_STRIPES[Math.abs(hash) % PAPER_STRIPES.length];
  }

  function pageSortKey(g) {
    const m = String(g.page || "").match(/^\s*(\d+)/);
    if (m) return { num: Number(m[1]), str: "" };
    const text = String(g.page || g.firstBid || "").toLowerCase();
    return { num: Number.MAX_SAFE_INTEGER, str: text };
  }

  // The server looks every quote up in the paper; a quote it could not find must not look confirmed.
  const unchecked = (ev) => ev?.check === "missing" || ev?.check === "none";
  const uncheckedTip = (list) => (list.some((ev) => ev?.check === "missing")
    ? PR.t("這句引文在論文原文中找不到，可能被改寫過，請前往原文確認。")
    : PR.t("這處證據沒有附上引句，請前往原文確認。"));

  function renderInlineCites(pid, refs) {
    const list = Array.isArray(refs) ? refs : [];
    if (!list.length) return "";
    const byPage = [];
    const pageMap = new Map();
    for (const ev of list) {
      if (!ev || !ev.block_id) continue;
      const pg = ev.page != null && ev.page !== "" ? String(ev.page).trim() : "";
      const key = pg ? "p:" + pg : "b:" + ev.block_id;
      let group = pageMap.get(key);
      if (!group) {
        group = { page: pg, firstBid: ev.block_id, bids: [], quotes: [], unchecked: [] };
        pageMap.set(key, group);
        byPage.push(group);
      }
      if (!group.bids.includes(ev.block_id)) group.bids.push(ev.block_id);
      const qt = String(ev.quote || "").replace(/\s+/g, " ").trim();
      if (qt && !group.quotes.includes(qt)) group.quotes.push(qt);
      if (unchecked(ev)) group.unchecked.push(ev);
    }
    if (!byPage.length) return "";
    byPage.sort((a, b) => {
      const ka = pageSortKey(a), kb = pageSortKey(b);
      if (ka.num !== kb.num) return ka.num - kb.num;
      return ka.str.localeCompare(kb.str);
    });
    return '<span class="rw-m-cites">' + byPage.map((g) => {
      const label = g.page
        ? "[p." + g.page + (g.bids.length > 1 ? " (" + g.bids.length + ")" : "") + (g.unchecked.length ? " ?" : "") + "]"
        : "[#" + g.firstBid + (g.unchecked.length ? " ?" : "") + "]";
      const href = "/read/" + encodeURIComponent(pid) + "#b-" + encodeURIComponent(g.unchecked[0]?.block_id || g.firstBid);
      const head = (g.page ? "p." + g.page + " · " : "") + g.bids.join(", ");
      const quoteText = g.quotes.slice(0, 2).join(" / ") || PR.t("點選前往原文段落");
      return '<a class="rw-m-cite' + (g.unchecked.length ? " is-unchecked" : "") + '" href="' + escAttr(href) + '">' + esc(label) +
        '<span class="rw-m-cite-tip" role="tooltip"><strong>' + esc(head) + "</strong><span>" + esc(quoteText) + "</span>" +
        (g.unchecked.length ? '<em>' + esc(uncheckedTip(g.unchecked)) + "</em>" : "") + "</span></a>";
    }).join("") + "</span>";
  }

  function isCellEmpty(cell) {
    const status = cell?.status || "empty";
    return status === "empty" || (!String(cell?.value || "").trim() && !cell?.structured && status !== "running" && status !== "error" && status !== "not_reported");
  }

  function computeMatrixStats(mat) {
    const cols = mat.columns || [];
    const pids = mat.paper_ids || [];
    const cells = mat.cells || {};
    let emptyCount = 0;
    let fillableCount = 0;
    let filledEditable = 0;
    let verifiedEditable = 0;
    let uncheckedCells = 0;
    for (const pid of pids) {
      const pCells = cells[pid] || {};
      const missing = isPaperMissing(pid);
      for (const col of cols) {
        const c = pCells[col.id] || {};
        if (isCellEmpty(c) || c.status === "error") {
          emptyCount++;
          if (!missing) fillableCount++;
        }
        if (c.status === "filled" && !c.edited_by_user) {
          filledEditable++;
          if ((c.evidence || []).length > 0) verifiedEditable++;
          if (!missing && (c.evidence || []).some(unchecked)) uncheckedCells++;
        }
      }
    }
    return {
      paperCount: pids.length,
      colCount: cols.length,
      totalCells: pids.length * cols.length,
      emptyCount,
      fillableCount,
      filledEditable,
      verifiedEditable,
      unverifiedCount: Math.max(0, filledEditable - verifiedEditable),
      uncheckedCells,
    };
  }

  function rerender() {
    if (ctx && ctx.renderMatrixView) ctx.renderMatrixView();
  }

  function toast(message, action, ms) {
    PR.toast(esc(message), action, ms);
  }

  function matrixUrl(id, tail) {
    return apiBase() + "/matrices/" + encodeURIComponent(id) + (tail || "");
  }

  function post(url, body) {
    return PR.api(url, { method: "POST", body: body || {} });
  }

  // Runs one server action at a time per key and keeps its button disabled meanwhile.
  async function once(key, button, fn) {
    if (busy.has(key)) return;
    busy.add(key);
    if (button) { button.disabled = true; button.setAttribute?.("aria-busy", "true"); }
    try {
      await fn();
    } finally {
      busy.delete(key);
      if (button && button.isConnected !== false) { button.disabled = false; button.removeAttribute?.("aria-busy"); }
    }
  }

  function applyMatrix(matrix) {
    if (!matrix) return;
    revision++;
    MS.activeMatrix = matrix;
    const entry = MS.matrices.find((m) => m.id === matrix.id);
    if (entry) {
      entry.title = matrix.title;
      entry.updated = matrix.updated || entry.updated;
      entry.paper_count = (matrix.paper_ids || []).length;
    }
  }

  function adoptFillTask(task) {
    if (!task) return;
    revision++;
    MS.fillTask = task;
    // The strip above the table shows the progress; a dialog here would only cover the cells being filled.
    PR.researchTaskMonitor?.track(task);
    pollFailures = 0;
    schedulePoll();
  }

  // An edit is saved even when the fill after it could not start (no model set up yet, for example).
  function adoptEdit(res, okMessage) {
    applyMatrix(res.matrix);
    adoptFillTask(res.fill_task);
    rerender();
    if (res.fill_error) toast(PR.t("變更已儲存，但背景補格未能啟動：{message}", { message: PR.t(res.fill_error) }), null, 8000);
    else if (okMessage) toast(okMessage);
  }

  function stopPolling() {
    if (MS.pollTimer) {
      clearTimeout(MS.pollTimer);
      MS.pollTimer = null;
    }
  }

  function isTaskActive(task) {
    return Boolean(task && ["queued", "running", "cancelling"].includes(task.state));
  }

  function hasActiveEditor() {
    return Boolean(MS.editingCell || MS.setupOpen || MS.pickerOpen);
  }

  function schedulePoll() {
    stopPolling();
    if (!MS.activeId || !isTaskActive(MS.fillTask)) return;
    MS.pollTimer = setTimeout(pollMatrix, Math.min(POLL_MS * 2 ** pollFailures, POLL_MAX_MS));
  }

  async function pollMatrix() {
    MS.pollTimer = null;
    const id = MS.activeId, seen = revision;
    if (!id) return;
    try {
      const res = await PR.api(matrixUrl(id));
      if (id !== MS.activeId) return;
      pollFailures = 0;
      if (seen === revision) {
        applyMatrix(res.matrix);
        MS.fillTask = res.fill_task || null;
        if (MS.fillTask) PR.researchTaskMonitor?.track(MS.fillTask);
        reportFillResult(MS.fillTask);
        if (!hasActiveEditor() && !composing) rerender();
      }
    } catch (_) {
      if (id !== MS.activeId) return;
      pollFailures++; // keep the current view and try again, slower each time
    }
    schedulePoll();
  }

  function reportFillResult(task) {
    if (task?.state === "cancelled") toast(PR.t("補格已停止，已完成的內容會保留。"));
    if (task?.state !== "completed") return;
    const failed = Number(task.result?.papers_failed || 0);
    if (failed) toast(PR.t("補格完成，但有 {n} 篇論文未能抽取，可在標示的資料格重試。", { n: failed }), null, 7000);
    else toast(PR.t("文獻矩陣補格已完成"));
  }

  // The shared task monitor stays quiet about a fill whose table is already on screen.
  PR.taskShownInline = (task) => Boolean(task && task.matrix_id && task.matrix_id === MS.activeId &&
    task.kind === "matrix-fill" && !document.hidden && PR.$(".rw-m-body")?.offsetParent);

  async function loadList(preferredId) {
    const seen = ++listRequest;
    MS.loading = true;
    MS.error = "";
    if (!MS.activeMatrix) rerender();
    try {
      const res = await PR.api(apiBase() + "/matrices");
      if (seen !== listRequest) return;
      MS.matrices = res.matrices || [];
      MS.loaded = true;
      const wanted = preferredId || MS.activeId;
      const id = wanted && MS.matrices.some((m) => m.id === wanted) ? wanted : MS.matrices[0]?.id || "";
      if (id) {
        await loadMatrix(id, true);
      } else {
        MS.activeId = "";
        MS.activeMatrix = null;
        MS.fillTask = null;
      }
    } catch (err) {
      MS.error = PR.t(err.message) || PR.t("載入文獻矩陣失敗");
    } finally {
      MS.loading = false;
    }
  }

  async function loadMatrix(id, silent) {
    stopPolling();
    if (!id) {
      MS.activeMatrix = null;
      MS.fillTask = null;
      return;
    }
    const seen = ++revision;
    MS.error = "";
    if (!silent) {
      MS.loading = true;
      rerender();
    }
    try {
      const res = await PR.api(matrixUrl(id));
      if (seen !== revision) return;
      MS.activeId = id;
      applyMatrix(res.matrix || null);
      MS.fillTask = res.fill_task || null;
      pollFailures = 0;
      if (MS.fillTask) PR.researchTaskMonitor?.track(MS.fillTask);
    } catch (err) {
      if (seen === revision) MS.error = PR.t(err.message) || PR.t("無法讀取矩陣資料");
    } finally {
      if (!silent) MS.loading = false;
      schedulePoll();
      rerender();
    }
  }

  function resetSetup(title) {
    MS.setupTitle = title || "";
    MS.setupFocus = "";
    MS.setupDims = new Set(DEFAULT_DIMS);
    MS.setupCustom = [];
    MS.setupCustomDim = "";
  }

  function closePicker() {
    MS.pickerOpen = false;
    MS.setupOpen = false;
    MS.pickerAddingToId = "";
    MS.pickerSelected = new Set();
  }

  function pickerExisting() {
    return MS.pickerAddingToId && MS.activeMatrix?.id === MS.pickerAddingToId
      ? new Set(MS.activeMatrix.paper_ids || [])
      : new Set();
  }

  // Only what the user added on top of the papers the matrix already has.
  function pickedPapers() {
    const existing = pickerExisting();
    return [...MS.pickerSelected].filter((id) => !existing.has(id) && !isPaperMissing(id));
  }

  function openPicker(addingToMatrixId) {
    MS.viewMode = "matrix";
    MS.pickerOpen = true;
    MS.setupOpen = false;
    MS.pickerAddingToId = addingToMatrixId || "";
    MS.pickerCategory = "";
    MS.pickerQuery = "";
    MS.pickerSelected = new Set();
    if (!addingToMatrixId) resetSetup("");
    rerender();
    document.querySelector("[data-matrix-picker-q]")?.focus?.();
  }

  function openCreateFromPapers(paperIds, suggestedTitle) {
    // A link from the library opens this before the library itself has loaded; keep the ids until it has.
    const valid = (paperIds || []).filter((id) => !isPaperMissing(id));
    MS.viewMode = "matrix";
    MS.pickerSelected = new Set(valid);
    MS.pickerOpen = valid.length === 0;
    MS.pickerAddingToId = "";
    MS.setupOpen = valid.length > 0;
    resetSetup(suggestedTitle);
    rerender();
  }

  function pickerPapers() {
    const query = MS.pickerQuery.trim().toLowerCase();
    const category = MS.pickerCategory;
    return itemsList().filter((item) => {
      const tags = item.tags || [];
      if (category === "__uncategorized__" && tags.length) return false;
      if (category && category !== "__uncategorized__" && !tags.some((tag) => tag === category || String(tag).startsWith(category + "/"))) return false;
      if (!query) return true;
      return [item.title, item.title_zh, item.title_en, item.authors, item.year].filter(Boolean).join(" ").toLowerCase().includes(query);
    });
  }

  function pickerNextLabel(count) {
    if (!MS.pickerAddingToId) return PR.t("下一步：設定矩陣維度");
    return count ? PR.t("加入 {n} 篇論文", { n: count }) : PR.t("加入論文");
  }

  function renderPicker() {
    const adding = Boolean(MS.pickerAddingToId);
    const existing = pickerExisting();
    const categories = [...new Set(((ctx && ctx.getCategories ? ctx.getCategories() : []) || []).map((c) => String(c || "").trim()).filter(Boolean))];
    const catOptions = ['<option value="">' + PR.t("全部分類") + "</option>"]
      .concat(categories.map((c) => '<option value="' + escAttr(c) + '"' + (MS.pickerCategory === c ? " selected" : "") + ">" + esc(c) + "</option>"))
      .concat('<option value="__uncategorized__"' + (MS.pickerCategory === "__uncategorized__" ? " selected" : "") + ">" + PR.t("未分類") + "</option>")
      .join("");

    const rows = pickerPapers().map((item) => {
      const inMatrix = existing.has(item.id);
      const checked = inMatrix || MS.pickerSelected.has(item.id);
      const ready = Number(item.parsed_blocks || 0) > 0;
      const meta = [item.year, item.authors].filter(Boolean).join(" · ");
      return '<label class="rw-compare-choice' + (checked ? " on" : "") + (inMatrix ? " is-disabled" : "") + '">' +
        '<input type="checkbox" data-matrix-paper="' + escAttr(item.id) + '"' + (checked ? " checked" : "") + (inMatrix ? " disabled" : "") + ">" +
        '<span><b>' + titleHtml(displayTitle(item)) + "</b>" +
        '<small title="' + escAttr(meta) + '">' + esc(meta || PR.t("尚無作者／年份資訊")) + "</small>" +
        (inMatrix ? "<small>" + PR.t("已在矩陣中") + "</small>" : (!ready ? '<small class="rw-m-warn">' + PR.t("尚未完成全文解析") + "</small>" : "")) +
        "</span>" +
        "</label>";
    }).join("") || (itemsList().length
      ? '<p class="rw-empty">' + PR.t("找不到符合條件的文獻庫論文。") + "</p>"
      : '<p class="rw-empty">' + PR.t("文獻庫還沒有論文。先匯入論文，再回來建立矩陣。") + ' <a class="linkish" href="/">' + PR.t("前往文獻庫") + "</a></p>");

    const count = pickedPapers().length;
    return '<section class="rw-panel rw-compare-picker">' +
      '<div class="rw-section-head"><div>' +
      "<h3>" + (adding ? PR.t("加入更多論文至文獻矩陣") : PR.t("選擇論文建立文獻矩陣")) + "</h3>" +
      "<p>" + PR.t("支援選擇任意篇數的文獻庫論文（無 5 篇上限），系統將背景補齊並驗證原文段落證據。") + "</p>" +
      '</div><span class="rw-chip" data-matrix-picked-count role="status">' + PR.t("已選 {n} 篇", { n: count }) + "</span></div>" +
      '<div class="rw-matrix-bar-group">' +
      '<select class="rw-matrix-select" data-matrix-picker-cat aria-label="' + escAttr(PR.t("篩選分類")) + '">' + catOptions + "</select>" +
      '<input class="input rw-m-grow" type="search" data-matrix-picker-q value="' + escAttr(MS.pickerQuery) + '" placeholder="' + escAttr(PR.t("搜尋論文標題或作者…")) + '" aria-label="' + escAttr(PR.t("搜尋論文標題或作者…")) + '">' +
      '<button type="button" class="btn sm line" data-action="matrix-select-ready" title="' + escAttr(PR.t("選取目前清單中已完成全文解析的論文")) + '">' + PR.t("選取已解析論文") + "</button>" +
      '<button type="button" class="btn sm ghost" data-action="matrix-clear-picked" data-matrix-picker-clear' + (count ? "" : " disabled") + ">" + PR.t("清除選取") + "</button>" +
      "</div>" +
      '<div class="rw-compare-paper-list is-scroll">' + rows + "</div>" +
      '<div class="actions">' +
      '<button type="button" class="btn accent" data-matrix-picker-next data-action="' + (adding ? "matrix-confirm-add-papers" : "matrix-open-setup") + '"' + (count ? "" : " disabled") + ">" + pickerNextLabel(count) + "</button>" +
      '<button type="button" class="btn line" data-action="matrix-picker-cancel">' + PR.t("取消") + "</button>" +
      "</div>" +
      "</section>";
  }

  // Ticking a paper changes one row and the counters; no need to rebuild a list of hundreds.
  function syncPicker(checkbox) {
    const root = checkbox.closest?.(".rw-compare-picker");
    const chip = root?.querySelector("[data-matrix-picked-count]");
    const next = root?.querySelector("[data-matrix-picker-next]");
    const clear = root?.querySelector("[data-matrix-picker-clear]");
    if (!chip || !next || !clear) { rerender(); return; }
    const count = pickedPapers().length;
    checkbox.closest(".rw-compare-choice")?.classList.toggle("on", checkbox.checked);
    chip.textContent = PR.t("已選 {n} 篇", { n: count });
    next.textContent = pickerNextLabel(count);
    next.disabled = clear.disabled = !count;
  }

  function setupDimensions() {
    return [...DEFAULT_DIMS, ...MS.setupCustom];
  }

  function renderSetup() {
    const picked = pickedPapers();
    const unparsed = picked.filter((id) => { const p = paperById(id); return p && !(Number(p.parsed_blocks || 0) > 0); }).length;
    const chosen = setupDimensions().filter((d) => MS.setupDims.has(d)).length;
    const dimChips = setupDimensions().map((d) => {
      const on = MS.setupDims.has(d);
      return '<label class="rw-check"><input type="checkbox" data-matrix-dim="' + escAttr(d) + '"' + (on ? " checked" : "") + "><span>" + esc(PR.t(d)) + "</span></label>";
    }).join("");

    return '<section class="rw-panel rw-compare-setup">' +
      '<div class="rw-section-head"><div>' +
      "<h3>" + PR.t("設定文獻矩陣維度") + "</h3>" +
      "<p>" + PR.t("已選 {n} 篇論文，建立後將立即於背景抽取實證資料格。", { n: picked.length }) + "</p>" +
      "</div></div>" +
      (unparsed ? '<p class="rw-m-note">' + PR.t("其中 {n} 篇尚未完成全文解析，暫時無法抽取；解析完成後可再補齊。", { n: unparsed }) + "</p>" : "") +
      '<div class="rw-form-grid">' +
      '<div class="rw-field"><label for="rw-matrix-title">' + PR.t("矩陣名稱") + '</label><input class="input" id="rw-matrix-title" maxlength="' + MAX_NAME + '" value="' + escAttr(MS.setupTitle) + '" placeholder="' + escAttr(PR.t("例如：RAG 檢索增強比較矩陣")) + '"></div>' +
      '<div class="rw-field"><label for="rw-matrix-focus">' + PR.t("研究焦點（選填）") + '</label><input class="input" id="rw-matrix-focus" maxlength="' + MAX_HINT + '" value="' + escAttr(MS.setupFocus) + '" placeholder="' + escAttr(PR.t("例如：著重資料集規模與延遲開銷")) + '"></div>' +
      "</div>" +
      '<div class="rw-field rw-m-setup-dims" role="group" aria-labelledby="rw-matrix-dims-label"><label id="rw-matrix-dims-label">' + PR.t("比較維度") + '</label><div class="rw-compare-dims">' + dimChips + "</div></div>" +
      '<div class="rw-matrix-bar-group">' +
      '<input class="input rw-m-grow" id="rw-matrix-custom-dim" maxlength="' + MAX_NAME + '" value="' + escAttr(MS.setupCustomDim) + '" placeholder="' + escAttr(PR.t("新增自訂維度（例如：資料前處理、模型參數量）")) + '" aria-label="' + escAttr(PR.t("新增自訂維度（例如：資料前處理、模型參數量）")) + '">' +
      '<button type="button" class="btn sm line" data-action="matrix-add-setup-dim">' + PR.t("加入維度") + "</button>" +
      "</div>" +
      '<div class="actions rw-m-setup-acts">' +
      '<button type="button" class="btn accent" data-action="matrix-create-submit"' + (chosen && picked.length ? "" : " disabled") + ">" + PR.t("建立並開始補格") + "</button>" +
      '<button type="button" class="btn line" data-action="matrix-setup-back">' + PR.t("返回選論文") + "</button>" +
      '<button type="button" class="btn line" data-action="matrix-picker-cancel">' + PR.t("取消") + "</button>" +
      (chosen ? "" : '<span class="rw-m-warn" role="status">' + PR.t("請至少保留 1 個比較維度") + "</span>") +
      "</div>" +
      "</section>";
  }

  function addSetupDimension() {
    const name = MS.setupCustomDim.trim().replace(/\s+/g, " ").slice(0, MAX_NAME);
    if (!name) { document.getElementById?.("rw-matrix-custom-dim")?.focus(); return; }
    const same = setupDimensions().find((d) => [d, PR.t(d)].some((label) => label.toLowerCase() === name.toLowerCase()));
    if (same) toast(PR.t("已有名為「{name}」的維度。", { name: PR.t(same) }));
    else MS.setupCustom.push(name);
    MS.setupDims.add(same || name);
    MS.setupCustomDim = "";
    rerender();
    document.getElementById?.("rw-matrix-custom-dim")?.focus();
  }

  function renderSkeleton() {
    const row = '<div class="rw-m-skel-row"><i></i><i></i><i></i></div>';
    return '<div class="rw-m-skel" aria-hidden="true">' + row.repeat(4) + '</div><p class="rw-sr-only" role="status">' + PR.t("正在載入文獻矩陣…") + "</p>";
  }

  function renderMatrixTable(mat) {
    const cols = mat.columns || [];
    const pids = mat.paper_ids || [];
    const cells = mat.cells || {};

    const headCols = cols.map((col, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === cols.length - 1;
      return '<th scope="col">' +
        '<div class="rw-m-colhead">' +
        '<div class="rw-m-colhead-main"><span>' + esc(PR.t(col.name)) + "</span>" +
        (col.prompt_hint ? '<div class="rw-m-colhint">' + esc(col.prompt_hint) + "</div>" : "") +
        "</div>" +
        '<details class="rw-m-menu rw-m-colmenu" data-menu="col-' + escAttr(col.id) + '">' +
        '<summary class="rw-m-iconbtn" title="' + escAttr(PR.t("維度操作")) + '" aria-label="' + escAttr(PR.t("維度操作")) + '">' + mxIcon("more") + "</summary>" +
        '<div class="menu-list">' +
        '<button type="button" class="btn sm line" data-action="matrix-fill-col" data-force="1" data-col-id="' + escAttr(col.id) + '">' + mxIcon("refresh") + "<span>" + PR.t("重新抽取此欄") + "</span></button>" +
        '<button type="button" class="btn sm line" data-action="matrix-rename-col" data-col-id="' + escAttr(col.id) + '">' + mxIcon("edit") + "<span>" + PR.t("編輯維度與提示") + "</span></button>" +
        '<button type="button" class="btn sm line" data-action="matrix-move-col" data-col-id="' + escAttr(col.id) + '" data-dir="-1"' + (isFirst ? " disabled" : "") + ">" + mxIcon("left") + "<span>" + PR.t("向左移動") + "</span></button>" +
        '<button type="button" class="btn sm line" data-action="matrix-move-col" data-col-id="' + escAttr(col.id) + '" data-dir="1"' + (isLast ? " disabled" : "") + ">" + mxIcon("right") + "<span>" + PR.t("向右移動") + "</span></button>" +
        "<hr>" +
        '<button type="button" class="btn sm line rw-m-danger" data-action="matrix-del-col" data-col-id="' + escAttr(col.id) + '">' + mxIcon("trash") + "<span>" + PR.t("刪除此欄") + "</span></button>" +
        "</div></details>" +
        "</div>" +
        "</th>";
    }).join("");

    const addColTh = '<th class="rw-m-addcol-th"><button type="button" class="rw-m-addcol-btn" data-action="matrix-add-column" title="' + escAttr(PR.t("新增比較維度")) + '">' + mxIcon("plus") + "<span>" + PR.t("新增維度") + "</span></button></th>";

    const bodyRows = pids.map((pid) => {
      const missing = isPaperMissing(pid);
      const p = paperById(pid) || {};
      const title = missing ? PR.t("已不在文獻庫的論文") : displayTitle({ ...p, id: pid });
      const meta = [p.year, p.venue].filter(Boolean).join(" · ");
      const tags = Array.isArray(p.tags) ? p.tags.slice(0, 2) : [];
      const stripe = paperStripeColor(p.tags);
      const pCells = cells[pid] || {};

      const tds = cols.map((col) => {
        const cid = col.id;
        const cell = pCells[cid] || { status: "empty", value: "", evidence: [], structured: null, edited_by_user: false, error: "" };
        const isEditing = MS.editingCell && MS.editingCell.matrixId === mat.id && MS.editingCell.paperId === pid && MS.editingCell.columnId === cid;
        if (isEditing) {
          return '<td class="rw-m-cell is-editing" data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '">' +
            '<div class="rw-m-editor">' +
            '<textarea data-matrix-cell-input maxlength="' + MAX_CELL_CHARS + '" aria-label="' + escAttr(PR.t("編輯「{paper}」的「{dim}」", { paper: title, dim: PR.t(col.name) })) + '" aria-describedby="rw-m-editor-hint">' + esc(MS.editingCell.draft) + "</textarea>" +
            '<p class="rw-m-editor-hint" id="rw-m-editor-hint">' + PR.t("Ctrl/⌘ + Enter 儲存，Esc 取消；清空後儲存會還原成空白格。") + "</p>" +
            '<div class="rw-m-editor-acts">' +
            (cell.edited_by_user ? '<button type="button" class="btn sm line" data-action="matrix-cell-unlock" data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '">' + PR.t("解除鎖定") + "</button>" : "") +
            '<button type="button" class="btn sm line" data-action="matrix-cell-cancel">' + PR.t("取消") + "</button>" +
            '<button type="button" class="btn sm accent" data-action="matrix-cell-save" data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '">' + PR.t("儲存定稿") + "</button>" +
            "</div></div></td>";
        }
        const status = cell.status || "empty";
        const cls = [
          "rw-m-cell",
          status === "not_reported" ? "is-not-reported" : "",
          status === "running" ? "is-running" : "",
          status === "error" ? "is-error" : "",
          isCellEmpty(cell) ? "is-empty" : "",
          cell.edited_by_user ? "is-locked" : "",
        ].filter(Boolean).join(" ");

        const evList = Array.isArray(cell.evidence) ? cell.evidence : [];
        const struct = cell.structured && !cell.edited_by_user ? cell.structured : null;
        let bodyHtml = "";
        if (status === "running") {
          bodyHtml = '<div class="rw-m-running"><i class="spin"></i><span>' + PR.t("正在抽取原文證據…") + "</span></div>";
        } else if (status === "error") {
          bodyHtml = '<div class="rw-m-errbox"><span>' + esc(cell.error ? PR.t(cell.error) : PR.t("抽取失敗，可重試或手動輸入")) + "</span>" +
            (missing ? "" : '<button type="button" class="rw-m-inline-btn" data-action="matrix-fill-cell" data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '" data-force="1">' + PR.t("重試") + "</button>") + "</div>";
        } else if (status === "not_reported" && !cell.edited_by_user) {
          bodyHtml = '<div class="rw-m-notrep">' + esc(cell.value ? PR.t(cell.value) : PR.t("論文未報告")) + "</div>";
        } else if (struct && (struct.summary || (Array.isArray(struct.points) && struct.points.length))) {
          const summaryLine = struct.summary ? '<div class="rw-m-summary">' + inlineMd(struct.summary, true) + "</div>" : "";
          const pointsList = Array.isArray(struct.points) && struct.points.length
            ? '<ul class="rw-m-points">' + struct.points.slice(0, 3).map((pt) => {
                const ptLabel = pt?.label ? '<strong class="rw-m-pt-label">' + esc(cleanDisplayPunctuation(pt.label)) + "</strong>" + (PR.lang === "en" ? ": " : "：") : ""; // i18n-ok: punctuation
                const cites = renderInlineCites(pid, pt?.evidence_refs || []);
                return "<li>" + ptLabel + inlineMd(pt?.text || "", true) + (cites ? " " + cites : "") + "</li>";
              }).join("") + "</ul>"
            : "";
          const fallbackCites = !pointsList && evList.length ? '<div class="rw-m-inline-cites">' + renderInlineCites(pid, evList) + "</div>" : "";
          bodyHtml = '<div class="rw-m-struct">' + summaryLine + pointsList + fallbackCites + "</div>";
        } else if (String(cell.value || "").trim()) {
          const inlineCites = !cell.edited_by_user && evList.length ? '<div class="rw-m-inline-cites">' + renderInlineCites(pid, evList) + "</div>" : "";
          bodyHtml = '<div class="rw-m-val markdown">' + cellHtml(cell.value, !cell.edited_by_user) + "</div>" + inlineCites;
        } else {
          bodyHtml = '<div class="rw-m-empty-box">' +
            (missing ? "" : '<button type="button" class="rw-m-empty-act" data-action="matrix-fill-cell" data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '">' + PR.t("補齊此格") + "</button>" +
            '<span class="rw-m-empty-sep" aria-hidden="true">·</span>') +
            '<button type="button" class="rw-m-empty-act is-muted" data-action="matrix-edit-cell" data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '">' + PR.t("手動輸入") + "</button>" +
            "</div>";
        }

        let footStatus = '<span class="rw-m-foot-st"></span>';
        if (cell.edited_by_user) {
          footStatus = '<span class="rw-m-foot-st is-locked" title="' + escAttr(PR.t("已手動編輯鎖定，背景補格不會覆寫")) + '">' + mxIcon("lock") + "<span>" + PR.t("手動編修 · 已鎖定") + "</span></span>";
        } else if (status === "filled" && evList.some(unchecked)) {
          footStatus = '<span class="rw-m-foot-st is-warn" title="' + escAttr(uncheckedTip(evList.filter(unchecked))) + '">' + mxIcon("warn") + "<span>" + PR.t("{n} 處引句待核對", { n: evList.filter(unchecked).length }) + "</span></span>";
        } else if (status === "filled" && !missing && evList.some((ev) => ev?.check === "confirmed")) {
          footStatus = '<span class="rw-m-foot-st is-verified">' + mxIcon("check") + "<span>" + PR.t("{n} 處證據 · 已由你確認", { n: evList.length }) + "</span></span>";
        } else if (status === "filled" && evList.length > 0) {
          const uniquePages = new Set(evList.map((e) => (e && e.page != null && e.page !== "" ? String(e.page).trim() : "")).filter(Boolean));
          const evLabel = uniquePages.size > 0 && uniquePages.size !== evList.length
            ? PR.t("{n} 處段落 · {pages} 頁", { n: evList.length, pages: uniquePages.size })
            : PR.t("{n} 處證據已核對", { n: evList.length });
          // A paper that left the library cannot be compared any more, so it gets no check mark
          footStatus = '<span class="rw-m-foot-st' + (missing ? "" : " is-verified") + '">' + (missing ? "" : mxIcon("check")) + "<span>" + evLabel + "</span></span>";
        } else if (status === "filled") {
          footStatus = '<span class="rw-m-foot-st">' + PR.t("尚未附證據") + "</span>";
        } else if (status === "not_reported") {
          footStatus = '<span class="rw-m-foot-st">' + PR.t("無報告記錄") + "</span>";
        }
        // A failed re-extraction keeps the previous content; say so instead of looking up to date.
        if (cell.error && status !== "error" && status !== "running") {
          footStatus = '<span class="rw-m-foot-st is-warn" title="' + escAttr(PR.t(cell.error)) + '">' + mxIcon("warn") + "<span>" + PR.t("重新抽取失敗，保留原內容") + "</span></span>";
        }

        const reExtractTip = PR.t("重新抽取此格");
        const editTip = PR.t("編輯此格（手動編輯後將鎖定）");
        const reExtractBtn = !missing && !cell.edited_by_user && status !== "running" && !isCellEmpty(cell)
          ? '<button type="button" class="rw-m-cellbtn" data-action="matrix-fill-cell" data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '" data-force="1" data-tip="' + escAttr(reExtractTip) + '" aria-label="' + escAttr(reExtractTip) + '">' + mxIcon("refresh") + "</button>"
          : "";
        const pending = status === "filled" && !cell.edited_by_user && !missing && evList.some(unchecked);
        const confirmBtn = pending
          ? '<button type="button" class="rw-m-inline-btn" data-action="matrix-confirm-quotes" data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '" title="' + escAttr(PR.t("我已看過原文，標為已確認")) + '">' + PR.t("標為已確認") + "</button>"
          : "";
        const editBtn = '<button type="button" class="rw-m-cellbtn" data-action="matrix-edit-cell" data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '" data-tip="' + escAttr(editTip) + '" aria-label="' + escAttr(editTip) + '">' + mxIcon("edit") + "</button>";

        return '<td class="' + cls + '"' + (pending ? " data-unchecked" : "") + ' data-paper-id="' + escAttr(pid) + '" data-col-id="' + escAttr(cid) + '">' +
          '<div class="rw-m-cell-inner">' +
          '<div class="rw-m-cell-body">' + bodyHtml + "</div>" +
          '<div class="rw-m-foot">' + footStatus + '<span class="rw-m-foot-acts">' + confirmBtn + reExtractBtn + editBtn + "</span></div>" +
          "</div></td>";
      }).join("");

      const tagsHtml = tags.length
        ? '<div class="rw-m-paper-tags">' + tags.map((t) => '<span class="rw-m-tag">' + esc(t) + "</span>").join("") + "</div>"
        : "";

      return "<tr>" +
        '<td class="rw-m-sticky' + (missing ? " is-missing" : "") + '" style="--rw-paper-stripe:' + escAttr(stripe) + '">' +
        '<div class="rw-m-paper-card">' +
        '<div class="rw-m-paper-top">' + (missing
          ? '<span class="rw-m-paper-title">' + esc(title) + "</span>"
          : '<a class="rw-m-paper-title" href="/read/' + encodeURIComponent(pid) + '" title="' + escAttr(PR.t("點選以在閱讀器開啟：{title}", { title })) + '">' + titleHtml(title) + "</a>") +
        '<button type="button" class="rw-m-paper-rm" data-action="matrix-remove-paper" data-paper-id="' + escAttr(pid) + '" title="' + escAttr(PR.t("從矩陣移除這篇論文")) + '" aria-label="' + escAttr(PR.t("從矩陣移除這篇論文")) + '">' + mxIcon("close") + "</button>" +
        "</div>" +
        (missing ? '<div class="rw-m-paper-meta">' + PR.t("已填內容仍保留，可移除此列。") + "</div>" : "") +
        (meta ? '<div class="rw-m-paper-meta">' + esc(meta) + "</div>" : "") +
        tagsHtml +
        "</div></td>" +
        tds +
        '<td class="rw-m-addcol-td"></td>' +
        "</tr>";
    }).join("");

    const addRowFoot = '<tfoot><tr class="rw-m-addrow">' +
      '<td class="rw-m-sticky">' +
      '<button type="button" class="rw-m-addrow-btn" data-action="matrix-add-papers">' +
      mxIcon("plus") + "<span>" + PR.t("加入論文") + "</span></button>" +
      "</td>" +
      '<td colspan="' + (cols.length + 1) + '"></td>' +
      "</tr></tfoot>";

    return '<div class="rw-matrix-scroll" tabindex="0" role="region" aria-label="' + escAttr(PR.t("文獻矩陣表格")) + '">' +
      '<table class="rw-matrix-tbl">' +
      "<thead><tr>" +
      '<th scope="col" class="rw-m-sticky">' + PR.t("論文 ({n} 篇)", { n: pids.length }) + "</th>" +
      headCols +
      addColTh +
      "</tr></thead>" +
      "<tbody>" + bodyRows + "</tbody>" +
      addRowFoot +
      "</table></div>";
  }

  function renderMatrixBody() {
    if (MS.setupOpen) return renderSetup();
    if (MS.pickerOpen) return renderPicker();
    if (!MS.activeMatrix) {
      if (MS.loading) return renderSkeleton();
      if (MS.error) return ""; // the banner above explains and offers a retry
      return '<div class="rw-empty rw-m-blank">' +
        "<p>" + PR.t("尚未建立文獻矩陣。支援任意篇數論文對照、即時抽取原文證據與手動編輯鎖定。") + "</p>" +
        '<p><button type="button" class="btn accent" data-action="matrix-open-picker">' + PR.t("建立第一個文獻矩陣") + "</button></p>" +
        "</div>";
    }
    const mat = MS.activeMatrix;
    const stats = computeMatrixStats(mat);
    const switcherItems = MS.matrices.map((m) =>
      '<button type="button" class="btn sm line' + (m.id === mat.id ? " is-current" : "") + '"' + (m.id === mat.id ? ' aria-current="true"' : "") + ' data-action="matrix-switch" data-matrix-id="' + escAttr(m.id) + '">' +
      '<span class="rw-m-sw-title">' + esc(m.title) + "</span>" +
      '<span class="rw-m-sw-count">' + PR.t("{n} 篇", { n: m.paper_count || 0 }) + "</span>" +
      "</button>"
    ).join("");
    const switcherHtml = '<details class="rw-m-menu rw-m-switcher" data-menu="switcher">' +
      '<summary class="btn sm line" aria-label="' + escAttr(PR.t("切換文獻矩陣")) + '"><span class="rw-m-sw-current">' + esc(mat.title) + "</span>" + mxIcon("chevron-down") + "</summary>" +
      '<div class="menu-list">' +
      '<div class="rw-m-switcher-head">' + PR.t("共 {n} 份矩陣", { n: MS.matrices.length }) + "</div>" +
      switcherItems +
      "</div></details>";

    const task = MS.fillTask;
    const taskRunning = isTaskActive(task);
    const stopping = task?.state === "cancelling";
    let taskStrip = "";
    if (taskRunning) {
      taskStrip = '<div class="rw-task-state rw-m-task" role="status"><i class="spin"></i><div><b>' + (stopping ? PR.t("正在停止補格…") : PR.t("正在背景抽取矩陣實證資料…")) + "</b><p>" + esc(task.message ? PR.t(task.message) : PR.t("請稍候")) + "</p>" +
        (task.total ? '<progress max="' + Number(task.total) + '" value="' + Number(task.done || 0) + '" aria-label="' + escAttr(PR.t("補格進度")) + '"></progress>' : "") + "</div>" +
        '<button type="button" class="btn sm line" data-action="matrix-fill-cancel"' + (stopping ? " disabled" : "") + ">" + mxIcon("stop") + "<span>" + PR.t("停止") + "</span></button></div>";
    } else if (task?.state === "failed" && stats.fillableCount) {
      taskStrip = '<div class="rw-error rw-m-task" role="alert"><span>' + esc(PR.t("上次補格未完成：{message}", { message: PR.t(task.message || "") || PR.t("請重試。") })) + "</span>" +
        '<button type="button" class="btn sm line" data-action="matrix-fill-missing">' + PR.t("重試") + "</button></div>";
    }

    const fillBtn = taskRunning
      ? '<button type="button" class="btn sm line" disabled><i class="spin"></i> ' + PR.t("補格進行中…") + "</button>"
      : stats.fillableCount > 0
        ? '<button type="button" class="btn sm accent" data-action="matrix-fill-missing">' + PR.t("補齊 {n} 個空白格", { n: stats.fillableCount }) + "</button>"
        : "";

    const verifiedLabel = stats.filledEditable === 0 && stats.emptyCount === stats.totalCells
      ? PR.t("尚未開始抽取")
      : stats.uncheckedCells > 0
        ? PR.t("引句待核對 {n} 格", { n: stats.uncheckedCells })
        : stats.unverifiedCount === 0
          ? PR.t("證據均已核對")
          : PR.t("待補充證據 {n} 格", { n: stats.unverifiedCount });

    const summaryStrip = '<div class="rw-matrix-summary">' +
      esc(PR.t("{papers} 篇論文 · {dims} 個維度 · 尚有 {empty} 個空白格 · {verified}", {
        papers: stats.paperCount,
        dims: stats.colCount,
        empty: stats.emptyCount,
        verified: stats.uncheckedCells > 0 ? "\u0001" : verifiedLabel,
      })).replace("\u0001", () => '<button type="button" class="rw-m-inline-btn is-warn" data-action="matrix-next-unchecked" title="' + escAttr(PR.t("前往下一個待核對的格子")) + '">' + mxIcon("warn") + "<span>" + esc(verifiedLabel) + "</span></button>") +
      "</div>";

    return '<div class="rw-matrix-bar">' +
      '<div class="rw-matrix-bar-group">' +
      switcherHtml +
      fillBtn +
      '<button type="button" class="btn sm line" data-action="matrix-add-papers">' + PR.t("加入論文") + "</button>" +
      '<button type="button" class="btn sm line" data-action="matrix-add-column">' + PR.t("新增維度") + "</button>" +
      '<button type="button" class="btn sm line" data-action="matrix-generate-report">' + PR.t("產生綜述報告") + "</button>" +
      "</div>" +
      '<div class="rw-matrix-bar-group">' +
      '<details class="rw-m-menu rw-m-export-menu" data-menu="export">' +
      '<summary class="btn sm line">' + mxIcon("download") + "<span>" + PR.t("匯出") + "</span>" + mxIcon("chevron-down") + "</summary>" +
      '<div class="menu-list">' +
      '<button type="button" class="btn sm line" data-action="matrix-export" data-format="csv">CSV</button>' +
      '<button type="button" class="btn sm line" data-action="matrix-export" data-format="markdown">Markdown</button>' +
      '<button type="button" class="btn sm line" data-action="matrix-export-obsidian">' + PR.t("匯出至 Obsidian Vault") + "</button>" +
      "</div></details>" +
      "</div></div>" +
      summaryStrip +
      taskStrip +
      renderMatrixTable(mat);
  }

  // What the user would lose when the view is rebuilt: scroll offsets, open menus, focus and caret.
  const FOCUS_ATTRS = ["data-action", "data-paper-id", "data-col-id", "data-matrix-id", "data-id", "data-mode", "data-format", "data-dir",
    "data-matrix-cell-input", "data-matrix-picker-q", "data-matrix-picker-cat", "data-matrix-paper", "data-matrix-dim", "data-report-search", "data-report-sort"];
  const SCROLLERS = [".rw-matrix-scroll", ".rw-compare-paper-list"];

  function cssString(value) {
    return '"' + String(value).replace(/["\\]/g, "\\$&") + '"';
  }

  function focusSelector(node) {
    if (node.id) return "[id=" + cssString(node.id) + "]";
    const attrs = FOCUS_ATTRS.filter((name) => node.hasAttribute?.(name));
    if (attrs.length) return attrs.map((name) => "[" + name + "=" + cssString(node.getAttribute(name)) + "]").join("");
    const menu = node.tagName === "SUMMARY" && node.parentElement?.dataset?.menu;
    return menu ? "[data-menu=" + cssString(menu) + "] > summary" : "";
  }

  function captureView(host) {
    const active = document.activeElement;
    const focused = active && active !== host && host.contains?.(active) ? active : null;
    return {
      scroll: SCROLLERS.map((sel) => { const el = host.querySelector?.(sel); return el ? [sel, el.scrollTop, el.scrollLeft] : null; }).filter(Boolean),
      menus: [...(host.querySelectorAll?.("details[data-menu][open]") || [])].map((el) => el.dataset.menu),
      focus: focused ? focusSelector(focused) : "",
      caret: focused && typeof focused.selectionStart === "number" ? [focused.selectionStart, focused.selectionEnd] : null,
    };
  }

  function restoreView(host, view) {
    for (const [sel, top, left] of view.scroll) {
      const el = host.querySelector(sel);
      if (el) { el.scrollTop = top; el.scrollLeft = left; }
    }
    for (const name of view.menus) {
      const el = host.querySelector("details[data-menu=" + cssString(name) + "]");
      if (el) { el.open = true; PR.detailMenus?.place(el); }
    }
    if (!view.focus) return;
    const node = host.querySelector(view.focus);
    if (!node) return;
    node.focus({ preventScroll: true });
    if (view.caret && typeof node.value === "string") {
      try { node.setSelectionRange(Math.min(view.caret[0], node.value.length), Math.min(view.caret[1], node.value.length)); } catch (_) { /* this input type has no caret */ }
    }
  }

  function viewTab(mode, label) {
    const on = MS.viewMode === mode;
    return '<button type="button" role="tab" aria-selected="' + on + '" tabindex="' + (on ? "0" : "-1") + '" class="' + (on ? "on" : "") + '" data-action="cmp-view-mode" data-mode="' + mode + '">' + label + "</button>";
  }

  function render(host, reportContentHtml, vaultBtnHtml) {
    if (!host) return;
    const isMatrix = MS.viewMode === "matrix";
    const switchHtml = '<div class="rw-cmp-switch" role="tablist" aria-label="' + escAttr(PR.t("檢視模式")) + '">' +
      viewTab("matrix", PR.t("矩陣檢視")) + viewTab("report", PR.t("報告檢視")) +
      "</div>";

    const menuItem = (action, icon, label, attrs) => '<button type="button" class="btn sm line' + (action === "matrix-delete" ? " rw-m-danger" : "") + '" data-action="' + action + '"' + (attrs || "") + ">" + mxIcon(icon) + "<span>" + label + "</span></button>";
    const moreMenuLabel = isMatrix ? PR.t("矩陣管理選項") : PR.t("報告管理選項");
    const moreMenu = '<details class="rw-m-menu rw-m-more-menu" data-menu="more">' +
      '<summary class="btn line icon" title="' + escAttr(moreMenuLabel) + '" aria-label="' + escAttr(moreMenuLabel) + '">' + mxIcon("more") + "</summary>" +
      '<div class="menu-list">' +
      (isMatrix
        ? menuItem("matrix-open-picker", "plus", PR.t("新增矩陣")) +
          (MS.activeMatrix ? menuItem("matrix-edit-info", "edit", PR.t("編輯名稱與研究焦點")) : "") +
          menuItem("matrix-refresh", "refresh", PR.t("重新整理")) +
          (MS.activeMatrix ? "<hr>" + menuItem("matrix-delete", "trash", PR.t("刪除矩陣")) : "")
        : menuItem("cmp-view-mode", "plus", PR.t("回到矩陣產生報告"), ' data-mode="matrix"') +
          menuItem("reports-refresh", "refresh", PR.t("重新整理"))) +
      "</div></details>";

    const head = '<div class="rw-section-head"><div><h2>' + PR.t("文獻矩陣") + "</h2><p>" +
      (isMatrix
        ? PR.t("逐篇抽取原文證據填入矩陣，可手動編輯並鎖定，再產生綜述報告。")
        : PR.t("檢視並匯出由文獻矩陣產生的綜述報告。")) +
      '</p></div><div class="actions">' + switchHtml + (vaultBtnHtml || "") + moreMenu + "</div></div>";

    const errBanner = isMatrix && MS.error
      ? '<div class="rw-error rw-m-task" role="alert"><span>' + esc(MS.error) + '</span><button type="button" class="btn sm line" data-action="matrix-refresh">' + PR.t("重試") + "</button></div>"
      : "";
    const html = head + errBanner + (isMatrix ? '<div class="rw-m-body" aria-busy="' + MS.loading + '">' + renderMatrixBody() + "</div>" : reportContentHtml);
    // The workspace refreshes on a timer; leave the page alone when nothing changed.
    if (lastRender.host === host && lastRender.html === html && host.childElementCount) return;
    lastRender = { host, html };
    const view = captureView(host);
    host.innerHTML = html;
    restoreView(host, view);
  }

  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function showEvidenceModal(pid, cid, evIdx) {
    const mat = MS.activeMatrix;
    if (!mat) return;
    const cell = (mat.cells?.[pid] || {})[cid];
    const col = (mat.columns || []).find((c) => c.id === cid);
    const paper = paperById(pid) || {};
    const evList = cell?.evidence || [];
    const ev = evList[Number(evIdx)] || evList[0];
    if (!ev) return;
    const bid = ev.block_id || "";
    const jumpUrl = "/read/" + encodeURIComponent(pid) + (bid ? "#b-" + encodeURIComponent(bid) : "");
    const html = '<div class="rw-m-form">' +
      '<div class="meta"><b>' + esc(paper.title_zh || paper.title_en || paper.title || pid) + "</b> · " + esc(PR.t(col?.name || "")) + "</div>" +
      '<div class="rw-chip-line">' +
      (ev.page ? '<span class="rw-chip">' + PR.t("第 {page} 頁", { page: ev.page }) + "</span>" : "") +
      (bid ? '<span class="rw-chip">' + esc(bid) + "</span>" : "") +
      "</div>" +
      '<blockquote class="rw-ev-quote">' + esc(ev.quote || PR.t("（無節錄引文）")) + "</blockquote>" +
      '<div class="actions"><a class="btn accent" href="' + escAttr(jumpUrl) + '">' + PR.t("前往閱讀頁定位原文 ↗") + "</a></div>" +
      "</div>";
    if (ctx && ctx.openModal) {
      ctx.openModal(PR.t("原文證據來源預覽"), html, null, "", { headerClose: true, dismissOnBackdrop: true });
    }
  }

  function dimName(cid) {
    const col = (MS.activeMatrix?.columns || []).find((c) => c.id === cid);
    return col ? PR.t(col.name) : "";
  }

  function ask(options) {
    return PR.confirm ? PR.confirm(options) : Promise.resolve(true);
  }

  function hasUnsavedDraft() {
    return Boolean(MS.editingCell && MS.editingCell.draft !== MS.editingCell.original);
  }

  async function canLeaveEditor(at) {
    if (!hasUnsavedDraft()) return true;
    return ask({ title: PR.t("放棄尚未儲存的修改？"), body: PR.t("這一格的編輯內容還沒有儲存。"), ok: PR.t("放棄修改"), danger: true, at });
  }

  function focusCell(pid, cid) {
    document.querySelector('td[data-paper-id=' + cssString(pid) + "][data-col-id=" + cssString(cid) + '] [data-action="matrix-edit-cell"]')?.focus?.();
  }

  async function closeEditor(at) {
    if (!MS.editingCell || !(await canLeaveEditor(at))) { focusEditor(); return; }
    const { paperId, columnId } = MS.editingCell;
    MS.editingCell = null;
    rerender();
    focusCell(paperId, columnId);
  }

  function focusEditor() {
    const ta = document.querySelector("[data-matrix-cell-input]");
    if (ta) ta.focus();
    return ta;
  }

  async function startFill(button, body, nothingMessage) {
    const id = MS.activeId;
    if (!id) return;
    await once("fill:" + id + JSON.stringify(body), button, async () => {
      const res = await post(matrixUrl(id, "/fill"), body);
      if (id !== MS.activeId) return;
      if (!res.queued_cells) { toast(nothingMessage); return; }
      adoptFillTask(res.task);
      rerender();
    });
  }

  async function submitReport(matrixId, replaceReportId) {
    const res = await post(matrixUrl(matrixId, "/report"), replaceReportId ? { replace_report_id: replaceReportId } : {});
    if (res.task) PR.researchTaskMonitor?.track(res.task, true);
    toast(PR.t("已排入背景產生綜述報告，完成後可至「報告檢視」查看"));
    if (ctx && ctx.refreshReports) ctx.refreshReports();
  }

  async function generateReport(button) {
    const id = MS.activeId, mat = MS.activeMatrix;
    if (!id || !mat) return;
    const stats = computeMatrixStats(mat);
    if ((mat.paper_ids || []).filter((pid) => !isPaperMissing(pid)).length < 2) { toast(PR.t("至少需要 2 篇仍在文獻庫的論文，才能產生跨論文綜述。")); return; }
    if (!stats.colCount || stats.emptyCount >= stats.totalCells) { toast(PR.t("矩陣還沒有內容，請先補齊資料格再產生綜述報告。")); return; }
    const blank = stats.emptyCount ? PR.t("還有 {n} 個空白格，報告會略過這些內容。", { n: stats.emptyCount }) : "";
    const latest = (ctx?.getReports ? ctx.getReports() : []).find((r) => r && r.matrix_id === id);
    if (latest && ctx?.openModal) {
      const option = (value, label, checked) => '<label class="rw-check"><input type="radio" name="rw-m-rep-mode" value="' + value + '"' + (checked ? " checked" : "") + "><span>" + esc(label) + "</span></label>";
      ctx.openModal(PR.t("產生綜述報告"), '<div class="rw-m-form">' +
        (blank ? '<p class="rw-m-note">' + esc(blank) + "</p>" : "") +
        "<p>" + esc(PR.t("此矩陣已有對應的綜述報告，請選擇建立方式：")) + "</p>" +
        option("replace", PR.t("覆蓋更新現有報告：「{title}」", { title: latest.title || PR.t("文獻綜述報告") }), true) +
        option("new", PR.t("另存為新報告（自動加上時間區分）")) + "</div>", async (modal) => {
        const mode = modal.querySelector('input[name="rw-m-rep-mode"]:checked')?.value || "replace";
        await submitReport(id, mode === "replace" ? latest.id : "");
      }, PR.t("開始產生"), { headerClose: true });
      return;
    }
    if (blank && !(await ask({ title: PR.t("仍要產生綜述報告？"), body: blank, ok: PR.t("仍要產生"), at: button }))) return;
    await once("report:" + id, button, () => submitReport(id, ""));
  }

  async function removePaper(button, pid) {
    const id = MS.activeId, before = MS.activeMatrix?.paper_ids || [];
    if (!id || !pid || !before.includes(pid)) return;
    if (before.length < 2) { toast(PR.t("矩陣至少需保留 1 篇論文")); return; }
    await once("papers:" + id, button, async () => {
      const res = await post(matrixUrl(id, "/update"), { paper_ids: before.filter((x) => x !== pid) });
      if (MS.editingCell?.paperId === pid) MS.editingCell = null;
      applyMatrix(res.matrix);
      rerender();
      toast(PR.t("已從矩陣移除這篇論文。"), { label: PR.t("復原"), fn: () => restorePaper(id, pid, before.indexOf(pid)) }, 8000);
    });
  }

  async function restorePaper(id, pid, index) {
    try {
      const current = await PR.api(matrixUrl(id));
      const ids = (current.matrix?.paper_ids || []).filter((x) => x !== pid);
      ids.splice(index, 0, pid);
      const res = await post(matrixUrl(id, "/update"), { paper_ids: ids });
      if (MS.activeId === id) { applyMatrix(res.matrix); rerender(); }
      toast(PR.t("已復原，原有內容仍保留。"));
    } catch (err) {
      toast(PR.t("無法復原：{message}", { message: PR.t(err.message) }));
    }
  }

  function field(id, label, value, placeholder, max) {
    return '<div class="rw-field"><label for="' + id + '">' + label + '</label><input class="input" id="' + id + '" maxlength="' + max + '" value="' + escAttr(value) + '" placeholder="' + escAttr(placeholder) + '"></div>';
  }

  // One form for adding and editing a dimension.
  function openColumnForm(col) {
    if (!MS.activeId || !ctx?.openModal) return;
    const id = MS.activeId;
    const body = '<div class="rw-m-form">' +
      field("rw-m-col-name", PR.t("維度名稱"), col ? col.name : "", PR.t("例如：訓練資源需求、失敗案例"), MAX_NAME) +
      field("rw-m-col-hint", PR.t("抽取提示（選填）"), col ? col.prompt_hint || "" : "", PR.t("例如：GPU 卡數與訓練時長"), MAX_HINT) +
      (col
        ? '<p class="rw-source">' + PR.t("修改後，已抽取的內容不會變動；需要時可從欄位選單重新抽取。") + "</p>"
        : '<label class="rw-check"><input type="checkbox" id="rw-m-col-fill" checked><span>' + PR.t("新增後立即背景補齊此欄位") + "</span></label>") +
      "</div>";
    ctx.openModal(col ? PR.t("編輯比較維度") : PR.t("新增比較維度"), body, async (modal) => {
      const name = (modal.querySelector("#rw-m-col-name")?.value || "").trim();
      const hint = (modal.querySelector("#rw-m-col-hint")?.value || "").trim();
      if (!name) throw new Error(PR.t("請輸入維度名稱"));
      const same = (MS.activeMatrix?.columns || []).find((c) => c.id !== col?.id && [c.name, PR.t(c.name)].some((label) => label.toLowerCase() === name.toLowerCase()));
      if (same) throw new Error(PR.t("已有名為「{name}」的維度。", { name: PR.t(same.name) }));
      const res = await post(matrixUrl(id, "/columns" + (col ? "/" + encodeURIComponent(col.id) + "/update" : "")),
        col ? { name, prompt_hint: hint } : { name, prompt_hint: hint, auto_fill: Boolean(modal.querySelector("#rw-m-col-fill")?.checked) });
      if (id === MS.activeId) adoptEdit(res);
    }, col ? PR.t("儲存") : PR.t("新增維度"), { headerClose: true });
  }

  function openInfoForm() {
    const mat = MS.activeMatrix;
    if (!mat || !ctx?.openModal) return;
    const body = '<div class="rw-m-form">' +
      field("rw-m-info-title", PR.t("矩陣名稱"), mat.title || "", PR.t("例如：RAG 檢索增強比較矩陣"), MAX_NAME) +
      field("rw-m-info-focus", PR.t("研究焦點（選填）"), mat.focus || "", PR.t("例如：著重資料集規模與延遲開銷"), MAX_HINT) +
      '<p class="rw-source">' + PR.t("研究焦點會影響之後的抽取與綜述報告，已抽取的內容不會變動。") + "</p></div>";
    ctx.openModal(PR.t("編輯名稱與研究焦點"), body, async (modal) => {
      const title = (modal.querySelector("#rw-m-info-title")?.value || "").trim();
      if (!title) throw new Error(PR.t("請輸入矩陣名稱"));
      const res = await post(matrixUrl(mat.id, "/update"), { title, focus: (modal.querySelector("#rw-m-info-focus")?.value || "").trim() });
      if (MS.activeId === mat.id) { applyMatrix(res.matrix); rerender(); }
      toast(PR.t("已更新矩陣資訊。"));
    }, PR.t("儲存"), { headerClose: true });
  }

  async function createMatrix(button) {
    const pids = pickedPapers();
    const dims = setupDimensions().filter((d) => MS.setupDims.has(d));
    if (!pids.length) { toast(PR.t("請至少選擇 1 篇論文")); return; }
    if (!dims.length) { toast(PR.t("請至少保留 1 個比較維度")); return; }
    await once("create", button, async () => {
      const res = await post(apiBase() + "/matrices", {
        title: MS.setupTitle.trim() || PR.t("文獻矩陣"), focus: MS.setupFocus.trim(), paper_ids: pids, columns: dims, auto_fill: true,
      });
      closePicker();
      resetSetup("");
      MS.activeId = res.matrix?.id || "";
      MS.activeMatrix = null;
      adoptEdit(res);
      await loadList(MS.activeId);
      rerender();
    });
  }

  async function saveCell(button) {
    const edit = MS.editingCell;
    if (!edit) return;
    const input = document.querySelector("[data-matrix-cell-input]");
    const value = input ? input.value : edit.draft;
    await once("cell", button, async () => {
      const res = await post(matrixUrl(edit.matrixId, "/cells"), { paper_id: edit.paperId, column_id: edit.columnId, value, edited_by_user: true });
      MS.editingCell = null;
      if (MS.activeId === edit.matrixId || !MS.activeId) applyMatrix(res.matrix);
      rerender();
      focusCell(edit.paperId, edit.columnId);
      toast(value.trim() ? PR.t("已儲存並鎖定此格內容") : PR.t("已清空此格，之後補格會重新抽取。"));
    });
  }

  let lastUnchecked = "";
  function nextUnchecked() {
    const list = [...document.querySelectorAll(".rw-m-cell[data-unchecked]")];
    if (!list.length) return;
    const key = (td) => td.dataset.paperId + "/" + td.dataset.colId;
    const td = list[(list.findIndex((el) => key(el) === lastUnchecked) + 1) % list.length];
    lastUnchecked = key(td);
    document.querySelector(".rw-m-cell.is-target")?.classList.remove("is-target");
    td.classList.add("is-target");
    td.scrollIntoView({ block: "center", inline: "nearest" });
    td.querySelector(".rw-m-cite.is-unchecked")?.focus({ preventScroll: true });
  }

  async function confirmQuotes(paperId, columnId, on, button) {
    const mid = MS.activeId;
    await once("confirm:" + paperId + ":" + columnId, button, async () => {
      const res = await post(matrixUrl(mid, "/cells"), { paper_id: paperId, column_id: columnId, confirm_quotes: on });
      if (MS.activeId === mid) applyMatrix(res.matrix);
      rerender();
      focusCell(paperId, columnId);
      if (on) toast(PR.t("已標為由你確認；重新抽取後會再核對一次。"), { label: PR.t("復原"), fn: () => confirmQuotes(paperId, columnId, false).catch((err) => toast(err.message)) }, 6000);
    });
  }

  async function unlockCell(button) {
    const edit = MS.editingCell;
    if (!edit) return;
    if (!(await canLeaveEditor(button))) return;
    await once("cell", button, async () => {
      const res = await post(matrixUrl(edit.matrixId, "/cells"), { paper_id: edit.paperId, column_id: edit.columnId, unlock: true });
      MS.editingCell = null;
      applyMatrix(res.matrix);
      rerender();
      focusCell(edit.paperId, edit.columnId);
      toast(PR.t("已解除手動編輯鎖定"));
    });
  }

  async function exportToVault(id) {
    try {
      const res = await post(matrixUrl(id, "/export-obsidian"));
      toast(res.conflicts?.length ? PR.t("有檔案未能安全更新，請先檢查衝突。") : PR.t("文獻矩陣已匯出至 Obsidian Vault。"));
    } catch (err) {
      const message = String(err?.message || "");
      if (ctx?.openVaultSettings && /Obsidian Vault|尚未設定|請先設定/i.test(message)) {
        await ctx.openVaultSettings({ onSaved: () => exportToVault(id) });
        return;
      }
      toast(PR.t(message));
    }
  }

  async function handleAction(b) {
    const action = b?.dataset?.action;
    if (!action || !(action.startsWith("matrix-") || action === "cmp-view-mode")) return false;
    const openMenu = b.closest?.(".rw-m-menu[open]");
    if (openMenu) openMenu.open = false;
    const id = MS.activeId, pid = b.dataset.paperId, cid = b.dataset.colId;
    switch (action) {
      case "cmp-view-mode":
        MS.viewMode = b.dataset.mode === "report" ? "report" : "matrix";
        rerender();
        return true;
      case "matrix-switch": {
        const nextId = b.dataset.matrixId;
        if (nextId && nextId !== id && await canLeaveEditor()) {
          MS.editingCell = null;
          await loadMatrix(nextId, false);
        }
        return true;
      }
      case "matrix-refresh":
        await once("refresh", b, () => loadList(id));
        rerender();
        return true;
      case "matrix-open-picker":
        openPicker("");
        return true;
      case "matrix-add-papers":
        if (id) openPicker(id);
        return true;
      case "matrix-picker-cancel":
        closePicker();
        rerender();
        return true;
      case "matrix-select-ready": {
        const ready = pickerPapers().filter((item) => Number(item.parsed_blocks || 0) > 0);
        if (!ready.length) toast(PR.t("目前清單中沒有已完成全文解析的論文。"));
        ready.forEach((item) => MS.pickerSelected.add(item.id));
        rerender();
        return true;
      }
      case "matrix-clear-picked":
        MS.pickerSelected = new Set();
        rerender();
        return true;
      case "matrix-open-setup":
      case "matrix-setup-back":
        if (action === "matrix-open-setup" && !pickedPapers().length) return true;
        MS.setupOpen = action === "matrix-open-setup";
        MS.pickerOpen = !MS.setupOpen;
        rerender();
        if (MS.setupOpen) document.getElementById?.("rw-matrix-title")?.focus();
        return true;
      case "matrix-add-setup-dim":
        addSetupDimension();
        return true;
      case "matrix-create-submit":
        await createMatrix(b);
        return true;
      case "matrix-confirm-add-papers": {
        const target = MS.pickerAddingToId, added = pickedPapers();
        if (!target || !added.length) return true;
        await once("papers:" + target, b, async () => {
          const res = await post(matrixUrl(target, "/update"), { add_paper_ids: added, auto_fill: true });
          closePicker();
          adoptEdit(res, PR.t("已加入論文並啟動增量補格"));
        });
        return true;
      }
      case "matrix-fill-missing":
        await startFill(b, {}, PR.t("目前所有未鎖定資料格都已有結果"));
        return true;
      case "matrix-fill-cell":
        // The cell itself shows the progress; no need to open the task window for a single cell.
        if (pid && cid) await startFill(b, { paper_ids: [pid], column_ids: [cid], force: Boolean(b.dataset.force) }, PR.t("此格目前無法重新抽取"));
        return true;
      case "matrix-fill-col": {
        if (!id || !cid) return true;
        const cells = MS.activeMatrix?.cells || {};
        const replaced = (MS.activeMatrix?.paper_ids || []).filter((p) => { const c = cells[p]?.[cid]; return c && !isCellEmpty(c) && c.status !== "error" && !c.edited_by_user; }).length;
        if (replaced && !(await ask({
          title: PR.t("重新抽取「{dim}」？", { dim: dimName(cid) }),
          body: PR.t("會重新抽取並取代 {n} 格現有內容；手動編修過的格子不受影響。", { n: replaced }),
          ok: PR.t("重新抽取"),
        }))) return true;
        await startFill(b, { column_ids: [cid], force: Boolean(b.dataset.force) }, PR.t("此維度沒有可補齊的未鎖定空白格"));
        return true;
      }
      case "matrix-fill-cancel": {
        const task = MS.fillTask;
        if (!isTaskActive(task)) return true;
        await once("cancel:" + task.id, b, async () => {
          const res = await post("/api/research/v1/tasks/" + encodeURIComponent(task.id) + "/cancel");
          adoptFillTask(res.task || { ...task, state: "cancelling" });
          rerender();
        });
        return true;
      }
      case "matrix-move-col": {
        const order = (MS.activeMatrix?.columns || []).map((c) => c.id);
        const from = order.indexOf(cid), to = from + Number(b.dataset.dir || 0);
        if (!id || from < 0 || to < 0 || to >= order.length) return true;
        order.splice(to, 0, order.splice(from, 1)[0]);
        await once("columns:" + id, b, async () => {
          const res = await post(matrixUrl(id, "/columns/reorder"), { column_ids: order });
          if (id === MS.activeId) applyMatrix(res.matrix);
          rerender();
        });
        return true;
      }
      case "matrix-add-column":
        openColumnForm(null);
        return true;
      case "matrix-rename-col": {
        const col = (MS.activeMatrix?.columns || []).find((c) => c.id === cid);
        if (col) openColumnForm(col);
        return true;
      }
      case "matrix-del-col": {
        if (!id || !cid) return true;
        if ((MS.activeMatrix?.columns || []).length < 2) { toast(PR.t("矩陣至少需保留 1 個比較維度")); return true; }
        if (!(await ask({ title: PR.t("刪除維度「{dim}」？", { dim: dimName(cid) }), body: PR.t("這一欄的所有資料格（含手動編修）會一併刪除，無法復原。"), ok: PR.t("刪除"), danger: true }))) return true;
        await once("columns:" + id, b, async () => {
          const res = await post(matrixUrl(id, "/columns/" + encodeURIComponent(cid) + "/delete"));
          if (MS.editingCell?.columnId === cid) MS.editingCell = null;
          if (id === MS.activeId) applyMatrix(res.matrix);
          rerender();
        });
        return true;
      }
      case "matrix-remove-paper":
        await removePaper(b, pid);
        return true;
      case "matrix-view-evidence":
        showEvidenceModal(pid, cid, b.dataset.evIndex);
        return true;
      case "matrix-edit-cell": {
        if (!MS.activeMatrix || !pid || !cid) return true;
        if (!(await canLeaveEditor(b))) return true;
        const value = String((MS.activeMatrix.cells?.[pid] || {})[cid]?.value || "");
        MS.editingCell = { matrixId: MS.activeMatrix.id, paperId: pid, columnId: cid, original: value, draft: value };
        rerender();
        const input = focusEditor();
        if (input) input.setSelectionRange(input.value.length, input.value.length);
        return true;
      }
      case "matrix-cell-cancel":
        await closeEditor(b);
        return true;
      case "matrix-cell-save":
        await saveCell(b);
        return true;
      case "matrix-next-unchecked":
        nextUnchecked();
        return true;
      case "matrix-confirm-quotes":
        await confirmQuotes(b.dataset.paperId, b.dataset.colId, true, b);
        return true;
      case "matrix-cell-unlock":
        await unlockCell(b);
        return true;
      case "matrix-generate-report":
        await generateReport(b);
        return true;
      case "matrix-export": {
        if (!id) return true;
        const format = b.dataset.format || "markdown";
        await once("export:" + format, b, async () => {
          const res = await PR.api(matrixUrl(id, "/export?format=" + encodeURIComponent(format)));
          downloadBlob(res.filename || ("matrix." + format), res.content || "", res.mime);
          toast(PR.t("已匯出 {name}", { name: res.filename || format }));
        });
        return true;
      }
      case "matrix-export-obsidian":
        if (id) await once("export:vault", b, () => exportToVault(id));
        return true;
      case "matrix-edit-info":
        openInfoForm();
        return true;
      case "matrix-delete": {
        if (!id) return true;
        const name = MS.activeMatrix?.title || PR.t("文獻矩陣");
        if (!(await ask({ title: PR.t("刪除矩陣「{title}」？", { title: name }), body: PR.t("矩陣與所有資料格會永久刪除；已產生的綜述報告會保留。"), ok: PR.t("刪除"), danger: true }))) return true;
        await once("delete:" + id, b, async () => {
          await post(matrixUrl(id, "/delete"));
          stopPolling();
          MS.activeId = "";
          MS.activeMatrix = null;
          MS.fillTask = null;
          MS.editingCell = null;
          await loadList("");
          rerender();
          toast(PR.t("矩陣已刪除"));
        });
        return true;
      }
      default:
        return false;
    }
  }

  function handleChange(target) {
    if (!target) return false;
    if (target.matches("[data-matrix-picker-cat]")) {
      MS.pickerCategory = target.value;
      rerender();
      return true;
    }
    if (target.matches("[data-matrix-paper]")) {
      const pid = target.dataset.matrixPaper;
      if (target.checked) MS.pickerSelected.add(pid);
      else MS.pickerSelected.delete(pid);
      syncPicker(target);
      return true;
    }
    if (target.matches("[data-matrix-dim]")) {
      const dim = target.dataset.matrixDim;
      if (target.checked) MS.setupDims.add(dim);
      else MS.setupDims.delete(dim);
      rerender();
      return true;
    }
    return false;
  }

  function handleInput(target) {
    if (!target) return false;
    if (target.matches("[data-matrix-picker-q]")) {
      MS.pickerQuery = target.value;
      rerender();
      return true;
    }
    if (target.id === "rw-matrix-title") { MS.setupTitle = target.value; return true; }
    if (target.id === "rw-matrix-focus") { MS.setupFocus = target.value; return true; }
    if (target.id === "rw-matrix-custom-dim") { MS.setupCustomDim = target.value; return true; }
    if (target.matches("[data-matrix-cell-input]") && MS.editingCell) {
      MS.editingCell.draft = target.value;
      return true;
    }
    return false;
  }

  function handleKeydown(e) {
    const target = e.target;
    if (e.isComposing || e.keyCode === 229 || !target?.matches) return false; // the IME owns this key
    if (target.matches("[data-matrix-cell-input]") && MS.editingCell) {
      if (e.key === "Escape") {
        e.preventDefault();
        void closeEditor(target);
        return true;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        document.querySelector("[data-action='matrix-cell-save']")?.click();
        return true;
      }
      return false;
    }
    if (target.id === "rw-matrix-custom-dim" && e.key === "Enter") {
      e.preventDefault();
      addSetupDimension();
      return true;
    }
    const tab = target.closest?.(".rw-cmp-switch [role=tab]");
    if (tab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      MS.viewMode = MS.viewMode === "matrix" ? "report" : "matrix";
      if (e.key === "Home") MS.viewMode = "matrix";
      if (e.key === "End") MS.viewMode = "report";
      rerender();
      document.querySelector(".rw-cmp-switch [aria-selected=true]")?.focus();
      return true;
    }
    return false;
  }

  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("compositionstart", () => { composing = true; });
    document.addEventListener("compositionend", () => { composing = false; });
  }

  window.PRMatrix = {
    init(context) {
      ctx = context;
    },
    state: MS,
    loadList,
    render,
    openCreateFromPapers,
    submitReport,
    hasActiveEditor,
    handleAction,
    handleChange,
    handleInput,
    handleKeydown,
  };
})(window.PR = window.PR || {});
