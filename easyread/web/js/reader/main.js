/* 閱讀頁啟動與全域性事件：捲動、快捷鍵、遠端更新（agent 追加討論、背景翻譯進度）。 */
(function (PR) {
  "use strict";
  const S = PR.state;
  const body = document.body;

  /* 目前閱讀的塊：視口上部 30% 那條線穿過的塊 */
  PR.readingLine = () => innerHeight * 0.3;
  PR.readingBlock = function (line = PR.readingLine()) {
    let best = null;
    for (const el of PR.$$("#paper > .blk, #paper > .paper-head")) {
      if (el.getBoundingClientRect().top <= line) best = el; else break;
    }
    return best ? best.dataset.id : "head";
  };
  PR.currentHeading = function () {
    const id = PR.readingBlock();
    if (!PR.blockById[id]) return null;
    let cur = null;
    for (const b of S.paper.blocks || []) {
      if (b.type === "heading" || b.type === "references") cur = b.id;
      if (b.id === id) break;
    }
    return cur;
  };

  let lastBlock = null;
  const onScroll = PR.throttle(() => {
    const max = document.documentElement.scrollHeight - innerHeight;
    PR.$("#progress i").style.width = (max > 0 ? (scrollY / max) * 100 : 0) + "%";
    const id = PR.readingBlock();
    if (id !== lastBlock) {
      lastBlock = id;
      const h = PR.blockById[PR.currentHeading()];
      PR.$(".bar-section").innerHTML = h ? PR.esc(h.num ? h.num + " " : "") + PR.titleHtml(PR.headingText(h.num, PR.textFor(h.id) || h.zh)) : "";
    }
    PR.syncPage(false);
    PR.saveProgress && PR.saveProgress();
  }, 120);

  /* ---------- 快捷鍵 ---------- */
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.target.closest("textarea, input, select, [contenteditable], #chatStyleHelp") || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (PR.hasPendingSelection() && PR.keysOn) {
      // An active IME can report "Process" outside editors. Resolve physical
      // keys only here; keep the selected pen and existing modifier behavior.
      const digit = !e.shiftKey && { Digit1: "1", Digit2: "2", Digit3: "3", Digit4: "4" }[e.code];
      const selectionKey = digit || { KeyN: "n", KeyQ: "q" }[e.code] || k;
      const m = { 1: "yellow", 2: "green", 3: "blue", 4: "pink" }[selectionKey];
      if (m) { e.preventDefault(); return PR.selectionAction("highlight", m); }
      if (selectionKey === "n" || selectionKey === "q") { e.preventDefault(); return PR.selectionAction(selectionKey === "n" ? "note" : "question"); }
    }
    if (k === "escape") {
      const deepDlg = document.getElementById("deepReportDlg");
      if (deepDlg && deepDlg.classList.contains("open")) { deepDlg.classList.remove("open"); return; }
      const mmDlg = document.getElementById("mindmapDlg");
      if (mmDlg && mmDlg.classList.contains("open")) { mmDlg.classList.remove("open"); return; }
      const sp = document.getElementById("stickerPanel");
      if (sp && !sp.hidden) { PR.closeStickerPanel?.(); return; }
      if (PR.paperNoteEditor?.isExpanded?.()) { PR.paperNoteEditor.collapse(); return; }
      if (PR.$("#settings").classList.contains("open") || PR.$("#popover").classList.contains("open") || body.classList.contains("drawer-open")) {
        PR.toggleDrawer(false); PR.hidePopover(); PR.$("#settings").classList.remove("open");
      } else if (PR.currentBlock()) PR.setCurrent(null);
      else if (PR.side) PR.openSide(null);
      PR.$("#selbar").classList.remove("open");
      return;
    }
    const act = PR.keyAction(k);  // 鍵位可在「說明 → 快捷鍵」裡改
    if (act && PR.runAction(act)) e.preventDefault();
  });

  /* ---------- 資料變化 ---------- */
  const busy = () => PR.editingKey || PR.editingNote;
  const refreshNotes = PR.debounce(() => {
    if (busy()) return refreshNotes();
    PR.applyMarks(); PR.renderMargin();
    if (PR.notesPanelOpen()) PR.renderNotesPanel();
    if (body.classList.contains("drawer-open")) PR.renderDrawer();
  }, 80);
  PR.on("reader", (op) => { if (op && op.op === "progress") return; if (!busy()) refreshNotes(); });

  const seen = new Set();
  PR.updateTitle = function () {
    const m = (S.paper && S.paper.meta) || {};
    const titleVal = m.short_zh || m.title_zh || m.title_en || PR.t("論文");
    document.title = (PR.titleText ? PR.titleText(titleVal) : titleVal) + " · PaperRead";
    const bar = PR.$(".bar-title");
    if (bar) bar.innerHTML = PR.titleHtml(titleVal || "");
  };

  PR.on("remote", (changed) => {
    if (changed.includes("job")) PR.renderJobState();
    const after = () => {
      const needPaper = changed.includes("paper") || (changed.includes("reader") && S.readerEditsChanged);
      if (needPaper) {
        PR.rerenderKeepingPlace();
        PR.updateTitle();
        PR.updateKeyTitles && PR.updateKeyTitles();
        if (changed.includes("item") && PR.renderPaperHead) PR.renderPaperHead();
      } else {
        if (changed.includes("item")) {
          PR.updateTitle();
          PR.renderPaperHead && PR.renderPaperHead();
        }
        if (changed.includes("job")) {
          if (PR.renderPendingState) PR.renderPendingState();
          else {
            const pend = PR.$(".pending-pages .pending, .page-cap");
            if (pend || (S.job || {}).state === "confirm") PR.rerenderKeepingPlace();
          }
        }
      }
      PR.applyMarks(); PR.renderMargin();
      if (PR.notesPanelOpen()) PR.renderNotesPanel();
      if (body.classList.contains("drawer-open")) PR.renderDrawer();
      if (changed.includes("discussion")) announceNew();
    };
    if (busy()) { const t = setInterval(() => { if (!busy()) { clearInterval(t); after(); } }, 800); } else after();
  });

  function announceNew() {
    const fresh = (S.discussion.entries || []).filter((e) => !seen.has(e.id));
    fresh.forEach((e) => seen.add(e.id));
    PR.ls.set("pr-seen-" + PR.paperKey, Array.from(seen));
    if (!fresh.length) return;
    const first = fresh[0];
    fresh.forEach((e) => PR.flashCard(e.id));
    const what = PR.plain(first.title || first.q || first.body || "").slice(0, 28);
    PR.toast(PR.t("新增 {n} 筆：{what}", { n: fresh.length, what: PR.esc(what) + (what.length >= 28 ? "…" : "") }), {
      label: PR.t("前往查看"), fn: () => { PR.jumpTo("b-" + PR.anchorOfEntry(first)); setTimeout(() => PR.flashCard(first.id), 400); },
    }, 7000);
  }

  /* ---------- 啟動 ---------- */
  async function boot() {
    PR.applyPrefs();
    try { await PR.load(); } catch (e) {
      PR.$("#paper").innerHTML = '<div class="pending">' + PR.t("無法讀取論文：{msg}。", { msg: PR.esc(e.message) }) + '<a href="/">' + PR.t("回文獻庫") + "</a></div>";
      return;
    }
    if (PR.store.mode === "server") {  // 以本機 prefs.json 為準
      const p = await PR.loadPrefs();
      if (p.reader) { Object.assign(PR.prefs, PR.migratePrefs(Object.assign({}, p.reader))); PR.applyPrefs(); }
      PR.useServerUi(p);
    }
    if (PR.store.mode === "static") PR.$("#backBtn").style.display = "none";
    else PR.libraryNav.readerBack(PR.pid);
    PR.applyFeatures();
    const dockToggle = PR.$('[data-act="dock"]');
    if (dockToggle) dockToggle.disabled = false;
    PR.updateTitle();
    PR.updateKeyTitles && PR.updateKeyTitles();
    PR.ls.get("pr-seen-" + PR.paperKey, (S.discussion.entries || []).map((e) => e.id)).forEach((id) => seen.add(id));
    PR.ls.set("pr-seen-" + PR.paperKey, Array.from(seen));
    PR.renderPaper();
    PR.resumeFormulaJobs && PR.resumeFormulaJobs();
    if (PR.citationNav) PR.citationNav.setup();
    PR.renderInk && PR.renderInk();
    PR.setupDemo();  // 署名要放在論文標題下面，得等正文渲染出來
    PR.applyMarks();
    PR.renderMargin();
    PR.renderJobState();
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", PR.debounce(() => {
      if (!PR.$("#paper")?.clientWidth) return;
      PR.fitWide();
      PR.renderMargin();
    }, 150));
    if (document.fonts) document.fonts.ready.then(() => { PR.fitWide(null, true); PR.layoutMargin({ instant: true }); });
    // 正文變寬變窄（最大化、貼邊分屏只來一次 resize，那時版面可能還沒變完）就重新縮放寬公式
    let paperW = 0;
    new ResizeObserver(PR.debounce(() => {
      const w = PR.$("#paper").clientWidth;
      if (!w) return;
      if (w !== paperW) { paperW = w; PR.fitWide(); }
      PR.layoutMargin({ instant: true });
    }, 80)).observe(PR.$("#paper"));
    PR.startPolling();

    const returned = PR.citationNav && PR.citationNav.restore();
    if (returned) {
      // 返回上一論文的原始閱讀位置優先於預設進度。
    } else if (location.hash && document.getElementById(location.hash.slice(1))) {
      // 開啟帶 #段落 的連結：先跳過去，等字型、公式排好後再對一次中，免得排版變動把它擠偏
      const id = location.hash.slice(1);
      setTimeout(() => PR.jumpTo(id, { noBack: true, instant: true }), 200);
      Promise.all([document.fonts ? document.fonts.ready : null, new Promise((r) => setTimeout(r, 900))])
        .then(() => PR.jumpTo(id, { noBack: true, instant: true, noFlash: true }));
    } else if (!(PR.restoreProgress && PR.restoreProgress())) {
      if (!PR.ls.get("easyread-hint-seen", false)) {
        PR.ls.set("easyread-hint-seen", true);
        const touch = matchMedia("(pointer: coarse)").matches;  // 手機上沒有右鍵和鍵盤
        const tip = S.demo ? PR.t("線上示範：點段落、選取文字試試劃線和筆記；頂欄「問 AI」裡有一段真實的 AI 對話。")
          : touch ? PR.t("點一下段落出現操作列；長按選取文字，可以劃線、寫筆記。")
          : PR.t("點一下段落出現操作列，右鍵有完整選單；選取文字可以劃線、寫筆記。") + (PR.keysOn ? PR.t("<kbd>=</kbd> <kbd>-</kbd> 調字級") : "");
        setTimeout(() => PR.toast(tip, null, 9000), 800);
      }
    }
    PR.watchProgress && PR.watchProgress();
  }

  if (typeof BroadcastChannel !== "undefined") {
    try {
      const bus = new BroadcastChannel("paperread-tabs-bus");
      bus.addEventListener("message", (e) => {
        if (e.data?.type === "pr:paper-updated" && e.data.pid === PR.pid) {
          if (S.paper && S.paper.meta) {
            if (e.data.title_zh) S.paper.meta.title_zh = e.data.title_zh;
            if (e.data.short_zh) S.paper.meta.short_zh = e.data.short_zh;
            if (e.data.title_en) S.paper.meta.title_en = e.data.title_en;
            if (e.data.meta_override && S.item) S.item.meta_override = e.data.meta_override;
            PR.updateTitle();
            if (PR.renderPaperHead) PR.renderPaperHead();
          }
        }
      });
    } catch (_) {}
  }

  boot();
})(window.PR);
