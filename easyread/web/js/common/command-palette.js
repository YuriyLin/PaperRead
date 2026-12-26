/* 跨頁 Ctrl+K / Cmd+K 指令面板：搜尋論文/段落/筆記、快捷指令、語意模型設定。 */
(function (global) {
  "use strict";
  const PR = (global.PR = global.PR || {});

  const EDITOR_SELECTOR = ".ProseMirror, .tiptap, .cm-editor, [data-note-editor]";
  const SEARCH_DEBOUNCE_MS = 150;
  const DEFAULT_HF_MIRROR = "https://hf-mirror.com";

  const t = (zh, vars) => {
    if (typeof PR.t === "function") return PR.t(zh, vars);
    return vars ? String(zh).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : String(zh);
  };
  const esc = (s) => {
    if (typeof PR.esc === "function") return PR.esc(s);
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  };
  const iconHtml = (name, cls) => {
    if (typeof PR.icon === "function") return PR.icon(name, cls);
    const paths = {
      search: "M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM13.5 13.5L17 17",
      book: "M3.5 4.5c2.5-.8 4.8-.5 6.5.8 1.7-1.3 4-1.6 6.5-.8v11c-2.5-.8-4.8-.5-6.5.8-1.7-1.3-4-1.6-6.5-.8zM10 5.3v11",
      page: "M5 2.5h6.5L15 6v11.5H5zM11 2.5V6h4",
      note: "M4 4.5h12v8.5H9l-3.5 3v-3H4z",
      sparkle: "M10 3v4M10 13v4M3 10h4M13 10h4M5.5 5.5l2 2M12.5 12.5l2 2M14.5 5.5l-2 2M7.5 12.5l-2 2",
      sun: "M10 13.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM10 2v1.6M10 16.4V18M2 10h1.6M16.4 10H18M4.3 4.3l1.2 1.2M14.5 14.5l1.2 1.2M15.7 4.3l-1.2 1.2M5.5 14.5l-1.2 1.2",
      settings: "M10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z",
      download: "M10 4v9M6.5 9.5L10 13l3.5-3.5M4 16h12",
      menu: "M3 5.5h14M3 10h14M3 14.5h9",
      panel: "M3.5 4h13v12h-13zM12 4v12",
    };
    return '<svg class="i' + (cls ? " " + cls : "") + '" viewBox="0 0 20 20" aria-hidden="true"><path d="' + (paths[name] || paths.sparkle) + '"/></svg>';
  };

  async function requestApi(url, opts, _retried) {
    if (typeof PR.api === "function") return PR.api(url, opts);
    const o = opts || {};
    const headers = Object.assign({}, o.headers || {});
    let body = o.body;
    if (body != null && typeof body !== "string") {
      body = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
    const token = PR.token || activeContextWindow()?.PR?.token || "";
    if (o.method && o.method !== "GET" && token) {
      headers["X-Token"] = token;
    }
    const res = await fetch(url, {
      method: o.method || "GET",
      headers,
      body,
      signal: o.signal,
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && data.error === "bad token" && !_retried) {
        try {
          const libRes = await fetch("/api/library", { cache: "no-store" });
          const libData = await libRes.json().catch(() => ({}));
          if (libData && libData.token) {
            PR.token = libData.token;
            return requestApi(url, opts, true);
          }
        } catch (_) {}
      }
      throw new Error(data.error || t("請求失敗 {status}", { status: res.status }));
    }
    return data;
  }

  function isInNoteEditor(e) {
    const rawTarget = e && e.target;
    const targetEl = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    if (targetEl && typeof targetEl.closest === "function" && targetEl.closest(EDITOR_SELECTOR)) {
      return true;
    }
    const doc = (targetEl && targetEl.ownerDocument) || (typeof document !== "undefined" ? document : null);
    const activeEl = doc && doc.activeElement;
    return !!(activeEl && typeof activeEl.closest === "function" && activeEl.closest(EDITOR_SELECTOR));
  }

  function isIframeChild() {
    try {
      return typeof window !== "undefined" && window.parent && window.parent !== window;
    } catch (_) {
      return false;
    }
  }

  function activeContextWindow() {
    try {
      const tabsApi = global.easyreadTabs;
      if (tabsApi && typeof tabsApi.getActiveTab === "function") {
        const tab = tabsApi.getActiveTab();
        if (tab && tab.frame && tab.frame.contentWindow) return tab.frame.contentWindow;
      }
    } catch (_) {}
    return typeof window !== "undefined" ? window : global;
  }

  function getReaderTargetPR() {
    const win = activeContextWindow();
    const targetPR = win && win.PR;
    if (targetPR && (targetPR.state?.paper || targetPR.openExport || targetPR.setView || targetPR.openSide || targetPR.toggleView)) {
      return { win, pr: targetPR };
    }
    return null;
  }

  function runReaderAction(action, payload) {
    const target = getReaderTargetPR();
    if (!target) {
      if (typeof PR.toast === "function") PR.toast(t("請先開啟一篇論文"));
      return false;
    }
    const { pr } = target;
    try {
      if (typeof pr.emit === "function") {
        pr.emit("command-palette:action", { action, payload });
      }
    } catch (_) {}
    try {
      if (action === "toggleView") {
        if (typeof pr.toggleView === "function") {
          pr.toggleView(payload);
        } else if (typeof pr.readingView === "function" && typeof pr.setView === "function") {
          const order = ["translation", "both", "original"];
          const cur = pr.readingView();
          const next = (payload && payload.view) || order[(order.indexOf(cur) + 1) % order.length];
          pr.setView(next);
        } else if (typeof pr.runAction === "function") {
          pr.runAction("mode");
        }
        return true;
      }
      if (action === "openSide") {
        const panel = payload && payload.panel;
        if (panel === "close") {
          pr.openSide?.(null);
        } else if (panel === "chat") {
          pr.toggleChat ? pr.toggleChat(true) : pr.openSide?.("chat");
        } else if (panel === "notes") {
          pr.toggleNotesPanel ? pr.toggleNotesPanel(true) : pr.openSide?.("notes");
        } else if (panel === "pages") {
          pr.togglePages ? pr.togglePages(true) : pr.openSide?.("pages");
        } else if (panel) {
          pr.openSide?.(panel);
        }
        return true;
      }
      if (action === "openExport") {
        pr.openExport?.();
        return true;
      }
      if (action === "toggleToc") {
        pr.toggleDrawer?.(null, "toc");
        return true;
      }
      if (typeof pr.runAction === "function") {
        return !!pr.runAction(action);
      }
    } catch (_) {}
    return false;
  }

  function toggleThemeSafe() {
    const win = activeContextWindow();
    const targetPR = win && win.PR;
    if (targetPR && typeof targetPR.toggleTheme === "function") {
      targetPR.toggleTheme();
      return;
    }
    if (typeof PR.toggleTheme === "function") {
      PR.toggleTheme();
      return;
    }
    try {
      const root = document.documentElement;
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      const raw = JSON.parse(localStorage.getItem("easyread-prefs") || "{}");
      raw.theme = next;
      localStorage.setItem("easyread-prefs", JSON.stringify(raw));
    } catch (_) {}
  }

  function openSettingsSafe() {
    const win = activeContextWindow();
    const targetPR = win && win.PR;
    if (targetPR && typeof targetPR.openSettings === "function") {
      targetPR.openSettings();
      return;
    }
    if (typeof PR.openSettings === "function") {
      PR.openSettings();
      return;
    }
    const tabsApi = global.easyreadTabs;
    if (tabsApi && typeof tabsApi.goLibrary === "function") {
      tabsApi.goLibrary();
      setTimeout(() => {
        const libWin = activeContextWindow();
        libWin?.PR?.openSettings?.();
      }, 60);
    }
  }

  function openUrl(url) {
    if (!url) return;
    const tabsApi = global.easyreadTabs;
    if (tabsApi && typeof tabsApi.open === "function") {
      void tabsApi.open(url);
      return;
    }
    if (typeof location !== "undefined") {
      location.href = url;
    }
  }

  const customCommands = [];
  function builtInCommands() {
    const cmds = [
      {
        id: "cmd:toggle-theme",
        kind: "command",
        title: t("切換深淺色主題"),
        subtitle: t("在淺色與深色閱讀主題之間切換"),
        keywords: "theme dark light 深色 淺色 主題", // i18n-ok
        icon: "sun",
        badge: t("外觀"),
        run: () => toggleThemeSafe(),
      },
      {
        id: "cmd:go-library",
        kind: "command",
        title: t("前往文獻庫"),
        subtitle: t("回到論文清單首頁"),
        keywords: "library home 文獻庫 首頁", // i18n-ok
        icon: "book",
        badge: t("導覽"),
        run: () => {
          if (global.easyreadTabs?.goLibrary) global.easyreadTabs.goLibrary();
          else if (typeof location !== "undefined") location.href = "/";
        },
      },
      {
        id: "cmd:go-research",
        kind: "command",
        title: t("前往研究探索"),
        subtitle: t("開啟研究看板、比較與閱讀路徑"),
        keywords: "research explore workspace 研究 探索", // i18n-ok
        icon: "sparkle",
        badge: t("導覽"),
        run: () => {
          if (global.easyreadTabs?.goResearch) global.easyreadTabs.goResearch();
          else if (typeof location !== "undefined") location.href = "/research";
        },
      },
      {
        id: "cmd:open-settings",
        kind: "command",
        title: t("打開設定"),
        subtitle: t("模型、翻譯引擎、閱讀與快捷鍵設定"),
        keywords: "settings config preferences 設定 模型", // i18n-ok
        icon: "settings",
        badge: t("設定"),
        run: () => openSettingsSafe(),
      },
    ];

    if (getReaderTargetPR()) {
      cmds.push(
        {
          id: "cmd:reader-toggle-view",
          kind: "command",
          title: t("切換正文顯示（原文 / 譯文 / 雙語）"),
          subtitle: t("閱讀頁動作：輪流切換閱讀檢視模式"),
          keywords: "toggleView view bilingual translation original 原文 譯文 雙語", // i18n-ok
          icon: "book",
          badge: t("閱讀頁"),
          run: () => runReaderAction("toggleView"),
        },
        {
          id: "cmd:reader-dock-pages",
          kind: "command",
          title: t("側欄：PDF 原頁"),
          subtitle: t("閱讀頁動作：在側欄開啟 PDF 原頁對照"),
          keywords: "dock pdf pages 原頁", // i18n-ok
          icon: "panel",
          badge: t("閱讀頁"),
          run: () => runReaderAction("openSide", { panel: "pages" }),
        },
        {
          id: "cmd:reader-dock-notes",
          kind: "command",
          title: t("側欄：筆記工作區"),
          subtitle: t("閱讀頁動作：在側欄開啟論文筆記與導圖"),
          keywords: "dock notes 筆記", // i18n-ok
          icon: "note",
          badge: t("閱讀頁"),
          run: () => runReaderAction("openSide", { panel: "notes" }),
        },
        {
          id: "cmd:reader-dock-chat",
          kind: "command",
          title: t("側欄：邊讀邊問 AI"),
          subtitle: t("閱讀頁動作：在側欄開啟單篇問 AI"),
          keywords: "dock chat ai 問", // i18n-ok
          icon: "sparkle",
          badge: t("閱讀頁"),
          run: () => runReaderAction("openSide", { panel: "chat" }),
        },
        {
          id: "cmd:reader-dock-close",
          kind: "command",
          title: t("收起閱讀側欄"),
          subtitle: t("閱讀頁動作：關閉右側 Dock 面板"),
          keywords: "dock close hide 收起 關閉 側欄", // i18n-ok
          icon: "panel",
          badge: t("閱讀頁"),
          run: () => runReaderAction("openSide", { panel: "close" }),
        },
        {
          id: "cmd:reader-toc",
          kind: "command",
          title: t("切換目錄抽屜"),
          subtitle: t("閱讀頁動作：開啟或關閉論文目錄"),
          keywords: "toc drawer 目錄", // i18n-ok
          icon: "menu",
          badge: t("閱讀頁"),
          run: () => runReaderAction("toggleToc"),
        },
        {
          id: "cmd:reader-export",
          kind: "command",
          title: t("匯出論文筆記"),
          subtitle: t("閱讀頁動作：開啟 Markdown / Obsidian 匯出"),
          keywords: "openExport export markdown obsidian 匯出", // i18n-ok
          icon: "download",
          badge: t("閱讀頁"),
          run: () => runReaderAction("openExport"),
        }
      );
    }
    return cmds.concat(customCommands);
  }

  const FILTERS = [
    { id: "all", label: () => t("全部") },
    { id: "paper", label: () => t("論文") },
    { id: "passage", label: () => t("正文段落") },
    { id: "mark", label: () => t("劃線與筆記") },
    { id: "command", label: () => t("指令（>）") },
  ];

  const state = {
    open: false,
    query: "",
    filter: "all",
    prevFilterBeforeCmd: null,
    category: "",
    activeIndex: 0,
    loading: false,
    error: "",
    itemsQuery: "", // the search the listed results answer; "" when only commands are listed
    pendingEnter: false, // Enter pressed while a search was running: open its first result when it lands
    items: [],
    searchRes: { papers: [], hits: [] },
    status: {
      indexed_papers: 0,
      total_papers: 0,
      fts_ready: true,
      semantic_enabled: false,
      model_cached: false,
      hf_endpoint: "",
      mode: "fts",
    },
    semanticPopOpen: false,
    semanticBusy: false,
    previousFocus: null,
    debounceTimer: null,
    statusTimer: null,
    abortCtrl: null,
  };

  const RECENT_KEY = "easyread-palette-recent", RECENT_MAX = 5, STATUS_POLL_MS = 2000;
  function recentSearches() {
    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
      return Array.isArray(saved) ? saved.filter((q) => typeof q === "string" && q.trim()).slice(0, RECENT_MAX) : [];
    } catch (_) { return []; }
  }
  function saveRecent(list) {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch (_) { /* a convenience only */ }
  }
  // While an IME is composing, Enter/arrows/Esc belong to its candidate window.
  const isComposing = (e) => Boolean(e && (e.isComposing || e.keyCode === 229));
  const isCommandQuery = () => state.filter === "command" || state.query.trimStart().startsWith(">");

  let rootEl = null;

  function ensureDom() {
    if (rootEl) return rootEl;
    if (typeof document === "undefined" || !document.body) return null;
    const existing = document.getElementById("prCmdPalette");
    if (existing) {
      rootEl = existing;
      return rootEl;
    }

    const wrap = document.createElement("div");
    wrap.id = "prCmdPalette";
    wrap.className = "cp-backdrop";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", t("全域搜尋與指令面板"));
    wrap.hidden = true;

    wrap.innerHTML =
      '<div class="cp-dialog">' +
        '<div class="cp-head">' +
          '<span class="cp-head-icon">' + iconHtml("search") + "</span>" +
          '<input class="cp-input" id="cpInput" type="search" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="cpResults" aria-label="' + esc(t("搜尋論文、段落、筆記，或輸入 > 執行指令…")) + '" placeholder="' + esc(t("搜尋論文、段落、筆記，或輸入 > 執行指令…")) + '">' +
          '<button class="cp-esc" id="cpClose" type="button" aria-label="' + esc(t("關閉")) + '">ESC</button>' +
        "</div>" +
        '<div class="cp-filters" id="cpFilters" role="group" aria-label="' + esc(t("篩選類型")) + '"></div>' +
        '<div class="cp-body" id="cpResults" role="listbox" aria-label="' + esc(t("搜尋結果")) + '"></div>' +
        '<div class="cp-live" id="cpLive" role="status" aria-live="polite"></div>' +
        '<div class="cp-semantic-pop" id="cpSemanticPop" hidden>' +
          '<div class="cp-semantic-title">' + esc(t("啟用語意檢索模型（約 250MB）")) + "</div>" +
          '<div class="cp-semantic-desc">' + esc(t("下載 multilingual-e5-small 並在背景補算本機向量，與 FTS5 混合排序。可選填 Hugging Face 鏡像：")) + "</div>" +
          '<div class="cp-semantic-row">' +
            '<input class="input" id="cpHfMirror" type="url" aria-label="' + esc(t("Hugging Face 鏡像網址（選填）")) + '" placeholder="' + esc(DEFAULT_HF_MIRROR) + '">' +
            '<button class="btn sm" id="cpSemCancel" type="button">' + esc(t("取消")) + "</button>" +
            '<button class="btn sm accent" id="cpSemConfirm" type="button">' + esc(t("啟用")) + "</button>" +
          "</div>" +
        "</div>" +
        '<div class="cp-foot">' +
          '<div class="cp-status" id="cpStatus"></div>' +
          '<div class="cp-keys" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> ' + esc(t("選擇")) + '</span><span><kbd>Enter</kbd> ' + esc(t("開啟")) + "</span><span><kbd>&gt;</kbd> " + esc(t("指令")) + "</span></div>" +
        "</div>" +
      "</div>";

    document.body.appendChild(wrap);
    rootEl = wrap;
    bindDomEvents(wrap);
    return rootEl;
  }

  function bindDomEvents(wrap) {
    const input = wrap.querySelector("#cpInput");
    const filters = wrap.querySelector("#cpFilters");
    const results = wrap.querySelector("#cpResults");
    const statusEl = wrap.querySelector("#cpStatus");
    const semCancel = wrap.querySelector("#cpSemCancel");
    const semConfirm = wrap.querySelector("#cpSemConfirm");
    const hfInput = wrap.querySelector("#cpHfMirror");

    wrap.addEventListener("mousedown", (e) => {
      if (e.target === wrap) close(true);
    });
    wrap.querySelector("#cpClose")?.addEventListener("click", () => close(true));
    wrap.addEventListener("keydown", trapFocus);

    input.addEventListener("input", () => {
      state.query = input.value;
      state.activeIndex = 0;
      state.pendingEnter = false;
      const trimmedStart = state.query.trimStart();
      if (trimmedStart.startsWith(">")) {
        if (state.filter !== "command") {
          state.prevFilterBeforeCmd = state.filter;
          state.filter = "command";
          renderFilters();
        }
      } else if (state.prevFilterBeforeCmd && state.filter === "command") {
        state.filter = state.prevFilterBeforeCmd;
        state.prevFilterBeforeCmd = null;
        renderFilters();
      }
      scheduleSearch();
    });

    input.addEventListener("keydown", (e) => {
      if (isComposing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (state.semanticPopOpen) {
          state.semanticPopOpen = false;
          renderSemanticPop();
          input.focus();
        } else {
          close(true);
        }
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveActive(1);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        moveActive(-1);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        if (state.loading) state.pendingEnter = true; // the list still answers the previous query
        else executeActive();
      }
    });

    filters.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-filter]");
      if (!btn) return;
      state.filter = btn.dataset.filter;
      state.prevFilterBeforeCmd = null;
      state.activeIndex = 0;
      renderFilters();
      if (state.filter === "command") {
        cancelSearch();
        state.loading = false;
        buildItems();
        renderResults();
      } else {
        scheduleSearch(true);
      }
      input.focus();
    });

    results.addEventListener("click", (e) => {
      if (e.target.closest("[data-cp-retry]")) { scheduleSearch(true); input.focus(); return; }
      if (e.target.closest("[data-cp-recent-clear]")) { saveRecent([]); buildItems(); renderResults(); input.focus(); return; }
      const row = e.target.closest("[data-cp-idx]");
      if (!row) return;
      const idx = Number(row.dataset.cpIdx);
      if (Number.isFinite(idx)) {
        state.activeIndex = idx;
        executeActive();
      }
    });

    results.addEventListener("mousemove", (e) => {
      const row = e.target.closest("[data-cp-idx]");
      if (!row) return;
      const idx = Number(row.dataset.cpIdx);
      if (Number.isFinite(idx) && idx !== state.activeIndex) {
        state.activeIndex = idx;
        updateActiveClass(false); // the pointer is already on it; scrolling would move the list away
      }
    });

    statusEl.addEventListener("click", (e) => {
      if (e.target.closest("[data-cp-sem-open]")) {
        state.semanticPopOpen = !state.semanticPopOpen;
        renderSemanticPop();
        if (state.semanticPopOpen) {
          hfInput.value = state.status.hf_endpoint || "";
          hfInput.focus();
        }
      } else if (e.target.closest("[data-cp-sem-retry]")) {
        void enableSemantic(state.status.hf_endpoint || "");
      } else if (e.target.closest("[data-cp-sem-disable]")) {
        void disableSemantic();
      }
    });

    semCancel.addEventListener("click", () => {
      state.semanticPopOpen = false;
      renderSemanticPop();
      input.focus();
    });

    semConfirm.addEventListener("click", () => {
      void enableSemantic(hfInput.value);
    });

    hfInput.addEventListener("keydown", (e) => {
      if (isComposing(e)) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void enableSemantic(hfInput.value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        state.semanticPopOpen = false;
        renderSemanticPop();
        input.focus();
      }
    });
  }

  function trapFocus(e) {
    if (e.key !== "Tab" || !rootEl) return;
    const nodes = Array.from(rootEl.querySelectorAll("input, button")).filter((n) => !n.disabled && n.tabIndex !== -1 && n.offsetParent !== null);
    if (!nodes.length) return;
    const first = nodes[0], last = nodes[nodes.length - 1];
    if (document.activeElement === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  }

  function cancelSearch() {
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
    if (state.abortCtrl) {
      try { state.abortCtrl.abort(); } catch (_) {}
      state.abortCtrl = null;
    }
  }

  function scheduleSearch(immediate = false) {
    cancelSearch();
    const raw = state.query.trim();
    if (state.filter === "command" || raw.startsWith(">")) {
      state.loading = false;
      state.error = "";
      buildItems();
      renderResults();
      return;
    }
    if (!raw) {
      state.loading = false;
      state.error = "";
      state.itemsQuery = "";
      state.searchRes = { papers: [], hits: [] };
      buildItems();
      renderResults();
      return;
    }
    state.loading = true;
    state.error = "";
    renderResults();
    const run = () => { void fetchSearch(raw); };
    if (immediate) run();
    else state.debounceTimer = setTimeout(run, SEARCH_DEBOUNCE_MS);
  }

  function currentCategory() {
    return state.category || "";
  }

  async function fetchOneSearch(q, kind, signal) {
    const params = new URLSearchParams({ q, kind, limit: "30" });
    const cat = currentCategory();
    if (cat) params.set("category", cat);
    return requestApi("/api/search?" + params.toString(), { signal });
  }

  function mergeHits(a, b) {
    const out = [];
    const seen = new Set();
    for (const h of [...(a || []), ...(b || [])]) {
      if (!h) continue;
      const pid = h.paper_id || h.source_id || "";
      const bid = h.block_id || h.block || "";
      const txt = h.content || h.snippet || h.text || "";
      const key = h.id || `${pid}:${bid}:${h.kind || ""}:${txt}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(h);
    }
    return out;
  }

  async function fetchSearch(q) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    state.abortCtrl = ctrl;
    const signal = ctrl ? ctrl.signal : undefined;
    try {
      let res;
      if (state.filter === "paper") {
        res = await fetchOneSearch(q, "paper", signal);
      } else if (state.filter === "mark") {
        const [notesRes, hlRes] = await Promise.allSettled([
          fetchOneSearch(q, "note", signal),
          fetchOneSearch(q, "highlight", signal),
        ]);
        const notesVal = notesRes.status === "fulfilled" ? notesRes.value : null;
        const hlVal = hlRes.status === "fulfilled" ? hlRes.value : null;
        if (!notesVal && !hlVal) {
          const err = (notesRes.reason && notesRes.reason.name === "AbortError")
            ? notesRes.reason
            : (hlRes.reason || notesRes.reason);
          throw err;
        }
        res = Object.assign({}, notesVal || {}, hlVal || {}, {
          papers: [],
          hits: mergeHits(notesVal?.hits, hlVal?.hits),
        });
      } else {
        res = await fetchOneSearch(q, "all", signal);
      }
      if (state.abortCtrl !== ctrl) return;
      state.loading = false;
      state.error = "";
      state.searchRes = {
        papers: Array.isArray(res.papers) ? res.papers : [],
        hits: Array.isArray(res.hits) ? res.hits : [],
      };
      state.itemsQuery = q;
      if (res.mode || typeof res.semantic_enabled === "boolean") {
        state.status = Object.assign({}, state.status, {
          mode: res.mode || state.status.mode,
          semantic_enabled: typeof res.semantic_enabled === "boolean" ? res.semantic_enabled : state.status.semantic_enabled,
          model_cached: typeof res.model_cached === "boolean" ? res.model_cached : state.status.model_cached,
        });
        renderStatus();
      }
      buildItems();
      renderResults();
      if (state.pendingEnter) { state.pendingEnter = false; executeActive(); }
    } catch (err) {
      if (err && err.name === "AbortError") return;
      if (state.abortCtrl !== ctrl) return;
      state.loading = false;
      state.pendingEnter = false;
      state.itemsQuery = "";
      state.searchRes = { papers: [], hits: [] };
      state.error = t(err?.message || "") || t("搜尋失敗");
      buildItems();
      renderResults();
    }
  }

  /* lexical: 只有全文索引；preparing: 正在下載模型或補算向量；failed: 上次準備沒完成；hybrid: 可用 */
  function semanticState() {
    const s = state.status, task = s.task || {};
    const enabled = !!(s.semantic_enabled || s.mode === "hybrid");
    if (!enabled) return "lexical";
    const missing = Number(s.chunks || 0) > Number(s.embedded || 0) || s.model_cached === false && Number(s.chunks || 0) > 0;
    if (!missing) return "hybrid";
    if (["queued", "running", "cancelling"].includes(task.state) || s.indexing) return "preparing";
    return task.state === "failed" || !Number(s.embedded || 0) ? "failed" : "hybrid";
  }

  async function refreshStatus() {
    clearTimeout(state.statusTimer);
    const before = semanticState();
    try {
      const s = await requestApi("/api/search/status");
      if (s && typeof s === "object") {
        state.status = Object.assign({}, state.status, s);
        renderStatus();
      }
    } catch (_) { /* the search itself reports connection problems */ }
    if (!state.open) return;
    if (before === "preparing" && semanticState() === "hybrid" && state.query.trim() && !isCommandQuery() && !state.loading) scheduleSearch(true);
    if (state.status.indexing || semanticState() === "preparing") state.statusTimer = setTimeout(refreshStatus, STATUS_POLL_MS);
  }

  function toastSafe(msg) {
    if (typeof PR.toast === "function") { PR.toast(msg); return; }
    const childToast = activeContextWindow()?.PR?.toast;
    if (typeof childToast === "function") childToast(msg);
  }

  async function enableSemantic(mirrorUrl) {
    if (state.semanticBusy) return;
    state.semanticBusy = true;
    renderSemanticPop();
    try {
      const ep = String(mirrorUrl || "").trim();
      const body = ep ? { hf_endpoint: ep } : {};
      const res = await requestApi("/api/search/semantic/enable", { method: "POST", body });
      state.semanticPopOpen = false;
      if (res && typeof res === "object") {
        state.status = Object.assign({}, state.status, { semantic_enabled: true }, res);
      } else {
        state.status.semantic_enabled = true;
      }
      renderSemanticPop();
      renderStatus();
      toastSafe(t("已啟動語意模型下載與背景索引"));
      await refreshStatus();
      if (state.query.trim() && !isCommandQuery()) scheduleSearch(true);
    } catch (err) {
      toastSafe(esc(t(err?.message || "") || t("啟用語意檢索失敗")));
    } finally {
      state.semanticBusy = false;
      renderSemanticPop();
    }
  }

  async function disableSemantic() {
    if (state.semanticBusy) return;
    state.semanticBusy = true;
    try {
      await requestApi("/api/search/semantic/disable", { method: "POST", body: {} });
      state.status.semantic_enabled = false;
      state.status.mode = "fts";
      renderStatus();
      toastSafe(t("已停用語意檢索"));
    } catch (err) {
      toastSafe(esc(t(err?.message || "") || t("停用語意檢索失敗")));
    } finally {
      state.semanticBusy = false;
    }
  }

  function paperDisplayTitle(p) {
    if (typeof PR.titles === "function") return PR.titles(p).main || p.title || p.title_zh || p.title_en || p.id;
    return p.title || p.title_zh || p.title_en || p.id || "";
  }

  function hitUrl(h) {
    const rawPid = h.paper_id || h.source_id || "";
    if (!rawPid) {
      if (h.kind === "vault") return "/research";
      return "";
    }
    const pid = encodeURIComponent(rawPid);
    const rawBlock = h.block_id || h.block || "";
    if (rawBlock) {
      const cleanBlock = String(rawBlock).replace(/^b-/, "");
      return "/read/" + pid + "#b-" + encodeURIComponent(cleanBlock);
    }
    if (h.page != null && h.page !== "" && Number(h.page) > 0) {
      return "/read/" + pid + "#p-" + encodeURIComponent(h.page);
    }
    return "/read/" + pid;
  }

  function buildItems() {
    const raw = state.query.trim();
    const isCmdPrefix = raw.startsWith(">");
    const cmdNeedle = raw.replace(/^>\s*/, "").toLowerCase();
    const items = [];

    const allCmds = builtInCommands();
    const matchedCmds = allCmds.filter((c) => {
      if (!cmdNeedle) return true;
      return (c.title + " " + (c.subtitle || "") + " " + (c.keywords || "")).toLowerCase().includes(cmdNeedle);
    });

    if (state.filter === "command" || isCmdPrefix) {
      for (const c of matchedCmds) items.push(Object.assign({ group: t("指令") }, c));
      state.items = items;
      state.activeIndex = Math.min(state.activeIndex, Math.max(0, items.length - 1));
      return;
    }

    if (!raw) {
      for (const q of recentSearches()) {
        items.push({ id: "recent:" + q, kind: "recent", group: t("最近搜尋"), title: q, icon: "search", keepOpen: true, run: () => searchFor(q) });
      }
      if (state.filter === "all") {
        for (const c of allCmds) items.push(Object.assign({ group: t("常用指令") }, c));
      }
      state.items = items;
      state.activeIndex = Math.min(state.activeIndex, Math.max(0, items.length - 1));
      return;
    }

    if (state.filter === "all" || state.filter === "paper") {
      for (const p of state.searchRes.papers || []) {
        const sub = [p.authors, p.year, Array.isArray(p.tags) ? p.tags.join(" · ") : ""].filter(Boolean).join(" · ");
        items.push({
          id: "paper:" + p.id,
          kind: "paper",
          group: t("論文"),
          title: paperDisplayTitle(p),
          subtitle: sub,
          singleLineSub: true,
          icon: "book",
          badge: "",
          run: () => openUrl("/read/" + encodeURIComponent(p.id)),
        });
      }
    }

    const hits = state.searchRes.hits || [];
    for (const h of hits) {
      const kind = h.kind || "paper";
      const isNote = kind === "note" || kind === "paper_note";
      const isMark = isNote || kind === "highlight";
      if (state.filter === "passage" && isMark) continue;
      if (state.filter === "mark" && !isMark) continue;
      if (state.filter === "paper") continue;
      const pid = h.paper_id || h.source_id || "";
      const bid = h.block_id || h.block || "";
      const pageLabel = (h.page != null && h.page !== "" && Number(h.page) > 0) ? t("第 {p} 頁", { p: h.page }) : "";
      const meta = [h.title || pid, h.section, pageLabel].filter(Boolean).join(" · ");
      const snippetText = h.content || h.snippet || h.text || "";
      const targetUrl = hitUrl(h);
      items.push({
        id: "hit:" + (h.id || `${pid}-${bid}`),
        kind: isMark ? kind : "passage",
        group: isMark ? t("劃線與筆記") : t("正文段落"),
        title: meta || pid || "",
        subtitle: snippetText,
        icon: isMark ? "note" : "page",
        badge: isNote ? t("筆記") : kind === "highlight" ? t("劃線") : kind === "vault" ? t("知識庫") : "",
        run: () => {
          if (targetUrl === "/research" && global.easyreadTabs?.goResearch) global.easyreadTabs.goResearch();
          else if (targetUrl) openUrl(targetUrl);
        },
      });
    }

    if (state.filter === "all" && matchedCmds.length) {
      for (const c of matchedCmds) items.push(Object.assign({ group: t("指令") }, c));
    }

    state.items = items;
    if (state.activeIndex >= items.length) state.activeIndex = 0;
  }

  function renderFilters() {
    if (!rootEl) return;
    const box = rootEl.querySelector("#cpFilters");
    if (!box) return;
    box.innerHTML = FILTERS.map((f) =>
      '<button class="cp-pill' + (state.filter === f.id ? " on" : "") + '" type="button" aria-pressed="' + (state.filter === f.id) + '" data-filter="' + f.id + '">' + esc(f.label()) + "</button>"
    ).join("");
  }

  function highlightMatch(text, rawQuery, windowLong) {
    const str = String(text == null ? "" : text);
    if (!str) return "";
    const q = String(rawQuery || "").trim().replace(/^>\s*/, "").trim();
    if (!q) return esc(str);
    const tokens = Array.from(new Set([q, ...q.split(/\s+/)].map((s) => s.trim()).filter((s) => s.length > 0)))
      .sort((a, b) => b.length - a.length);
    if (!tokens.length) return esc(str);
    const re = new RegExp("(" + tokens.map((tok) => tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "gi");
    let display = str;
    if (windowLong && str.length > 180) {
      const m = re.exec(str);
      re.lastIndex = 0;
      if (m && m.index > 70) {
        const formulas = typeof PR.mathOf === "function" ? PR.mathOf(str) : [];
        let start = m.index - 45, end = m.index + (formulas.length ? 400 : 150); // TeX is longer than what it draws
        for (const f of formulas) {
          const stop = f.at + f.raw.length;
          if (f.at < start && start < stop) start = f.at;
          if (f.at < end && end < stop) end = stop;
        }
        display = (start ? "…" : "") + str.slice(start, end);
      }
    }
    if (typeof PR.highlightSnippet === "function") return PR.highlightSnippet(display, tokens, "cp-mark");
    const parts = display.split(re);
    return parts.map((part, idx) => (idx % 2 === 1 ? '<mark class="cp-mark">' + esc(part) + "</mark>" : esc(part))).join("");
  }

  function renderResults() {
    if (!rootEl) return;
    const box = rootEl.querySelector("#cpResults");
    if (!box) return;
    const input = rootEl.querySelector("#cpInput");
    box.setAttribute?.("aria-busy", String(state.loading));
    // Typing on keeps the previous results in place instead of flashing a spinner at every letter.
    const stale = state.loading && !!state.itemsQuery && state.items.length > 0;
    box.classList?.toggle("is-stale", stale);
    if (stale) return;
    input?.removeAttribute?.("aria-activedescendant");
    if (state.loading) {
      box.innerHTML = '<div class="cp-loading"><span class="spin"></span><span>' + esc(t("搜尋中…")) + "</span></div>";
      return;
    }
    if (state.error) {
      box.innerHTML = '<div class="cp-empty" role="alert"><p>' + esc(state.error) + '</p><button class="btn sm line" type="button" data-cp-retry>' + esc(t("重試")) + "</button></div>";
      announce("");
      return;
    }
    if (!state.items.length) {
      const msg = state.query.trim()
        ? t("沒有找到符合條件的結果")
        : t("輸入關鍵詞搜尋論文、段落或筆記，或輸入 > 查看指令");
      const hint = !state.query.trim() || isCommandQuery() ? ""
        : state.status.indexing ? t("索引仍在更新，稍候再搜尋可能會有更多結果。")
          : state.filter !== "all" ? t("目前只搜尋「{type}」，可切換到「全部」再試。", { type: FILTERS.find((f) => f.id === state.filter)?.label() || "" })
            : t("試試較短的關鍵詞，或改用論文裡的英文術語。");
      box.innerHTML = '<div class="cp-empty"><p>' + esc(msg) + "</p>" + (hint ? "<small>" + esc(hint) + "</small>" : "") + "</div>";
      announce(msg);
      return;
    }

    let lastGroup = "";
    const parts = [];
    const activeQuery = state.query.trim();
    state.items.forEach((it, idx) => {
      if (it.group && it.group !== lastGroup) {
        lastGroup = it.group;
        parts.push('<div class="cp-group-label" role="presentation"><span>' + esc(it.group) + "</span>" +
          (it.kind === "recent" ? '<button type="button" class="cp-group-act" data-cp-recent-clear>' + esc(t("清除")) + "</button>" : "") + "</div>");
      }
      const subCls = "cp-item-sub" + (it.singleLineSub ? " is-single" : "");
      parts.push(
        '<button class="cp-item' + (it.kind === "paper" ? " is-paper" : "") + (idx === state.activeIndex ? " active" : "") + '" type="button" role="option" id="cp-opt-' + idx + '" tabindex="-1" aria-selected="' + (idx === state.activeIndex) + '" data-cp-idx="' + idx + '">' +
          '<span class="cp-item-icon">' + iconHtml(it.icon || "sparkle", "sm") + "</span>" +
          '<span class="cp-item-main">' +
            '<span class="cp-item-title">' + highlightMatch(it.title, activeQuery, false) + "</span>" +
            (it.subtitle ? '<span class="' + subCls + '">' + highlightMatch(it.subtitle, activeQuery, !it.singleLineSub) + "</span>" : "") +
          "</span>" +
          (it.badge ? '<span class="cp-item-badge">' + esc(it.badge) + "</span>" : "") +
        "</button>"
      );
    });
    box.innerHTML = parts.join("");
    box.scrollTop = 0;
    input?.setAttribute?.("aria-activedescendant", "cp-opt-" + state.activeIndex);
    announce(state.itemsQuery ? t("找到 {n} 項結果", { n: state.items.length }) : "");
  }

  function announce(message) {
    const live = rootEl?.querySelector("#cpLive");
    if (live && live.textContent !== message) live.textContent = message;
  }

  function updateActiveClass(scroll = true) {
    if (!rootEl) return;
    rootEl.querySelector("#cpInput")?.setAttribute?.("aria-activedescendant", "cp-opt-" + state.activeIndex);
    const rows = rootEl.querySelectorAll("[data-cp-idx]");
    rows.forEach((el) => {
      const on = Number(el.dataset.cpIdx) === state.activeIndex;
      el.classList.toggle("active", on);
      el.setAttribute("aria-selected", String(on));
      if (on && scroll && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function moveActive(delta) {
    if (!state.items.length) return;
    state.activeIndex = (state.activeIndex + delta + state.items.length) % state.items.length;
    updateActiveClass();
  }

  function executeActive() {
    const it = state.items[state.activeIndex];
    if (!it || typeof it.run !== "function") return;
    if (it.keepOpen) { it.run(); return; }
    if (it.kind !== "command" && state.itemsQuery) saveRecent([state.itemsQuery, ...recentSearches().filter((q) => q !== state.itemsQuery)]);
    const restore = it.id === "cmd:toggle-theme";
    close(restore);
    it.run();
  }

  function searchFor(q) {
    const input = rootEl?.querySelector("#cpInput");
    state.query = q;
    state.activeIndex = 0;
    if (input) { input.value = q; input.focus(); }
    scheduleSearch(true);
  }

  function renderSemanticPop() {
    if (!rootEl) return;
    const pop = rootEl.querySelector("#cpSemanticPop");
    if (!pop) return;
    pop.hidden = !state.semanticPopOpen;
    const confirmBtn = rootEl.querySelector("#cpSemConfirm");
    if (confirmBtn) {
      confirmBtn.disabled = !!state.semanticBusy;
      confirmBtn.textContent = state.semanticBusy ? t("啟用中…") : t("啟用");
    }
  }

  function renderStatus() {
    if (!rootEl) return;
    const el = rootEl.querySelector("#cpStatus");
    if (!el) return;
    const mode = semanticState(), s = state.status;
    const disableBtn = '<button class="cp-link-btn" type="button" data-cp-sem-disable>' + esc(t("停用語意")) + "</button>";
    let modeLabel = t("本機全文（FTS5）");
    if (mode === "hybrid") modeLabel = t("混合語意（FTS5 + E5）");
    else if (mode === "failed") modeLabel = t("語意索引未完成，目前使用全文搜尋");
    else if (mode === "preparing") {
      modeLabel = s.task?.phase === "loading-model" ? t("正在準備語意模型，先以全文搜尋…")
        : t("正在建立語意索引 {done}/{total}", { done: Number(s.embedded || 0), total: Number(s.chunks || 0) });
    }
    const actionBtn = mode === "failed"
      ? '<button class="cp-link-btn" type="button" data-cp-sem-retry title="' + esc(t(s.task?.message || "")) + '">' + esc(t("重試")) + "</button>" + disableBtn
      : mode !== "lexical" ? disableBtn
      : '<button class="cp-link-btn" type="button" data-cp-sem-open title="' + esc(t("支援跨語種概念搜尋")) + '">' + esc(t("啟用語意搜尋 (250MB) ↗")) + "</button>";
    el.innerHTML =
      (mode === "preparing" ? '<span class="spin" aria-hidden="true"></span>' : '<span class="cp-status-dot ' + mode + '"></span>') +
      "<span>" + esc(modeLabel) + "</span>" +
      actionBtn;
  }

  function open(initialQuery, opts) {
    const el = ensureDom();
    if (!el) return;
    if (!state.open && typeof document !== "undefined") {
      state.previousFocus = document.activeElement || null;
    }
    state.open = true;
    state.semanticPopOpen = false;
    state.activeIndex = 0;
    state.pendingEnter = false;
    state.category = opts && typeof opts.category === "string" ? opts.category : "";
    if (typeof initialQuery === "string") {
      if (initialQuery.trim() !== state.itemsQuery) { // never show another query's results under this one
        state.itemsQuery = "";
        state.searchRes = { papers: [], hits: [] };
      }
      state.query = initialQuery;
      if (initialQuery.trimStart().startsWith(">")) {
        state.filter = "command";
      } else if (state.filter === "command") {
        state.filter = "all";
        state.prevFilterBeforeCmd = null;
      }
    }
    el.hidden = false;
    el.classList.add("open");
    const input = el.querySelector("#cpInput");
    if (input) {
      input.value = state.query;
      try {
        input.focus({ preventScroll: true });
        input.select?.();
      } catch (_) {}
      setTimeout(() => {
        if (!state.open) return;
        try {
          input.focus({ preventScroll: true });
          input.select?.();
        } catch (_) {}
      }, 0);
    }
    renderFilters();
    renderSemanticPop();
    renderStatus();
    buildItems();
    renderResults();
    if (state.query.trim() && state.filter !== "command" && !state.query.trim().startsWith(">")) {
      scheduleSearch(true);
    }
    void refreshStatus();
  }

  function close(restoreFocus = true) {
    if (!state.open && (!rootEl || rootEl.hidden)) return;
    cancelSearch();
    state.open = false;
    state.loading = false;
    state.pendingEnter = false;
    state.semanticPopOpen = false;
    clearTimeout(state.statusTimer);
    if (rootEl) {
      rootEl.classList.remove("open");
      rootEl.hidden = true;
    }
    const prev = state.previousFocus;
    state.previousFocus = null;
    if (restoreFocus && prev && typeof prev.focus === "function") {
      try { prev.focus({ preventScroll: true }); } catch (_) {}
      try {
        if (prev.tagName === "IFRAME" && prev.contentWindow && typeof prev.contentWindow.focus === "function") {
          prev.contentWindow.focus();
        }
      } catch (_) {}
    }
  }

  function toggle(initialQuery) {
    if (state.open) close(true);
    else open(initialQuery);
  }

  /* 鍵位在 設定 → 快捷鍵 可改；分頁殼層沒有載入 features.js，直接讀同一份本機快取。 */
  function paletteCombo() {
    if (PR.keymap && Object.prototype.hasOwnProperty.call(PR.keymap, "palette")) return PR.keymap.palette || "";
    try {
      const saved = JSON.parse(localStorage.getItem("easyread-keys") || "{}");
      if (saved && Object.prototype.hasOwnProperty.call(saved, "palette")) return saved.palette || "";
    } catch (_) {}
    return "mod+k";
  }
  function eventCombo(e) {
    if (typeof PR.keyCombo === "function") return PR.keyCombo(e);
    if (!(e.ctrlKey || e.metaKey) || ["Shift", "Control", "Alt", "Meta"].includes(e.key)) return "";
    return ["mod", e.altKey && "alt", e.shiftKey && "shift", String(e.key || "").toLowerCase()].filter(Boolean).join("+");
  }
  function matchesPaletteKey(e) {
    // 設定頁正在錄製快捷鍵時，把按鍵留給錄製
    const doc = e.target?.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (doc?.querySelector?.(".kcap.rec")) return false;
    const combo = paletteCombo();
    return Boolean(combo) && eventCombo(e) === combo;
  }

  function onGlobalKeydown(e) {
    if (!e || e.defaultPrevented || isComposing(e)) return;
    if (e.key === "Escape" && state.open) {
      e.preventDefault();
      e.stopPropagation();
      if (state.semanticPopOpen) {
        state.semanticPopOpen = false;
        renderSemanticPop();
      } else {
        close(true);
      }
      return;
    }
    if (matchesPaletteKey(e)) {
      if (isInNoteEditor(e)) return;
      e.preventDefault();
      if (typeof e.stopPropagation === "function") e.stopPropagation();
      if (isIframeChild()) {
        window.parent.postMessage({ type: "paperread:open-command-palette" }, location.origin);
        return;
      }
      toggle();
    }
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("keydown", onGlobalKeydown, true);
  }

  PR.openCommandPalette = open;
  PR.closeCommandPalette = close;
  PR.toggleCommandPalette = toggle;
  PR.isCommandPaletteOpen = () => state.open;
  PR.commandPalette = {
    open,
    close,
    toggle,
    isOpen: () => state.open,
    isInNoteEditor,
    matchesKey: matchesPaletteKey,
    runReaderAction,
    registerCommands(list) {
      if (Array.isArray(list)) customCommands.push(...list);
    },
    getState: () => state,
  };
})(typeof window !== "undefined" ? window : globalThis);
