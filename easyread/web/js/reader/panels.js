/* 頂欄、閱讀設定（字級/內文寬度/行距用滑桿，= - 鍵也能調）、左側抽屜（目錄/術語/說明）、懸浮卡。 */
(function (PR) {
  "use strict";
  const S = PR.state;
  const body = document.body;

  /* ---------- 偏好 ---------- */
  const DEF = Object.assign({ theme: "auto", mode: "zh", lead: "translation", biOrder: "translation", biLayout: "stacked" }, PR.TYPE_DEFAULTS);
  /* 1.3.1 測試版存過 readingLanguage（zh / en），換成 lead；傳進來的是存下的原樣，還沒合預設值 */
  PR.migratePrefs = function (p) {
    if (p.lead == null && p.readingLanguage != null) p.lead = p.readingLanguage === "en" ? "original" : "translation";
    if (p.biOrder == null && p.readingLanguage != null) p.biOrder = p.lead;
    delete p.readingLanguage;
    return p;
  };
  PR.prefs = Object.assign({}, DEF, PR.migratePrefs(PR.ls.get("easyread-prefs", {})));
  PR.prefs.dockSide = PR.savedDockSide ? PR.savedDockSide(PR.prefs) : (PR.prefs.dockSide || "right");
  PR.applyPrefs = function () {
    const p = PR.prefs, root = document.documentElement;
    root.style.setProperty("--fs", p.fs + "px");
    root.style.setProperty("--lh", p.lh);
    root.style.setProperty("--measure", p.measure + "em");
    PR.applyTheme(p.theme);
    body.classList.toggle("font-sans", p.font === "sans");
    body.classList.toggle("mode-bi", p.mode === "bi");
    body.classList.toggle("no-margin", !p.margin);
    body.classList.toggle("dock-left", p.dockSide === "left");
    if (PR.applyReadingLanguage) PR.applyReadingLanguage();
    PR.ls.set("easyread-prefs", Object.assign(PR.migratePrefs(PR.ls.get("easyread-prefs", {})), p));
    if (PR.store.mode === "server") PR.savePrefs("reader", p);
  };
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => PR.applyPrefs());
  const relayout = PR.debounce(() => { PR.fitWide(); PR.renderMargin(); PR.syncPage && PR.syncPage(true); }, 60);
  PR.restoreReadingAnchor = function (node, before, wasColumns) {
    if (!node) return;
    if (wasColumns !== body.classList.contains("bi-columns") && PR.centerOn) PR.centerOn(node, true, before);
    else window.scrollBy(0, node.getBoundingClientRect().top - before);
  };
  PR.setPref = function (k, v, quiet) {
    const wasColumns = body.classList.contains("bi-columns");
    const anchor = PR.readingBlock && PR.readingBlock();
    const node = anchor && document.getElementById("b-" + anchor);
    const before = node ? node.getBoundingClientRect().top : 0;
    PR.prefs[k] = v;
    PR.applyPrefs();
    PR.restoreReadingAnchor(node, before, wasColumns);
    if (!quiet) PR.renderSettings();
    else syncSettings();
    relayout();
  };
  PR.bumpFont = (d) => { PR.setPref("fs", Math.min(28, Math.max(13, PR.prefs.fs + d)), true); PR.toast(PR.t("字級 {n} px", { n: PR.prefs.fs }), null, 900); };

  function segHtml(key, opts) {
    return '<div class="seg">' + opts.map(([v, label]) => '<button data-p="' + key + '" data-v="' + v + '" class="' + (String(PR.prefs[key]) === String(v) ? "on" : "") + '">' + label + "</button>").join("") + "</div>";
  }
  function slider(key, label, unit) {
    return PR.typeSlider(key, label, unit, PR.prefs[key], PR.typeRanges[key]);
  }
  PR.renderSettings = function () {
    PR.$("#settings").innerHTML =
      '<div class="row view-row-narrow">' + PR.viewSegHtml(true) + "</div>" +
      slider("fs", PR.t("字級"), " px") + slider("measure", PR.t("內文寬度"), PR.t(" 字")) + slider("lh", PR.t("行距"), "") +
      '<div class="row"><span>' + PR.t("字型") + "</span>" + segHtml("font", [["serif", PR.t("明體")], ["sans", PR.t("黑體")]]) + "</div>" +
      '<div class="row"><span>' + PR.t("邊註") + "</span>" + segHtml("margin", [[true, PR.t("顯示")], [false, PR.t("收合")]]) + "</div>" +
      '<div class="row dock-position"><span>' + PR.t("側欄位置") + "</span>" + segHtml("dockSide", [["left", PR.t("左側")], ["right", PR.t("右側")]]) + "</div>" +
      '<div class="row hintrow"><button class="linkish" data-reset-type>' + PR.t("還原預設") + '</button><span class="grow"></span>' +
      (PR.store.mode === "server" ? '<button class="linkish" data-open-settings="reading">' + PR.t("更多設定…") + "</button>" : "") + "</div>";
  };
  function syncSettings() {
    for (const s of PR.$$("#settings [data-r]")) {
      const row = s.parentElement;
      s.value = PR.prefs[s.dataset.r];
      const val = row.querySelector("[data-rv]");
      if (val) val.value = s.value;
      const dec = row.querySelector('[data-step="-1"]');
      const inc = row.querySelector('[data-step="1"]');
      if (dec) dec.disabled = s.valueAsNumber <= Number(s.min);
      if (inc) inc.disabled = s.valueAsNumber >= Number(s.max);
    }
  }
  PR.$("#settings").addEventListener("input", (e) => {
    if (e.target.matches("[data-r]")) {
      const val = e.target.parentElement.querySelector("[data-rv]");
      if (val) val.value = e.target.value;
      PR.setPref(e.target.dataset.r, +e.target.value, true);
    }
  });
  PR.$("#settings").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.target.matches("[data-rv]")) {
      e.preventDefault(); e.target.blur();
    }
  });
  PR.$("#settings").addEventListener("change", (e) => {
    if (e.target.matches("[data-r], [data-rv]")) {
      const s = e.target.closest(".type-slider").querySelector("[data-r]");
      if (!Number.isFinite(e.target.valueAsNumber)) return syncSettings();
      const clamped = Math.min(Number(s.max), Math.max(Number(s.min), e.target.valueAsNumber));
      s.value = clamped;
      return PR.setPref(s.dataset.r, s.valueAsNumber, true);
    }
  });
  PR.$("#settings").addEventListener("click", (e) => {
    const step = e.target.closest("[data-step]");
    if (step) {
      const s = step.parentElement.querySelector("[data-r]");
      if (typeof s.stepUp === "function") s.stepUp(Number(step.dataset.step));
      else {
        const st = Number(s.step) || 1;
        s.value = Math.min(Number(s.max), Math.max(Number(s.min), +(Number(s.value) + Number(step.dataset.step) * st).toFixed(2)));
      }
      return PR.setPref(s.dataset.r, Number(s.value), true);
    }
    const os = e.target.closest("[data-open-settings]");
    if (os) { PR.$("#settings").classList.remove("open"); return PR.openSettings(os.dataset.openSettings); }
    if (e.target.closest("[data-reset-type]")) return PR.resetAllType();
    const view = e.target.closest("[data-view]");
    if (view) return PR.setView(view.dataset.view);
    const order = e.target.closest("[data-order]");
    if (order) return PR.setBiOrder(order.dataset.order);
    const b = e.target.closest("[data-p]");
    if (!b) return;
    let v = b.dataset.v;
    if (b.dataset.p === "margin") v = v === "true";
    PR.setPref(b.dataset.p, v);
  });
  /* 排版全部回到預設（主題不動）；opts 傳進來就用它（設定裡改過的預設值） */
  PR.resetAllType = function (vals) {
    Object.assign(PR.prefs, vals || PR.TYPE_DEFAULTS);
    PR.setPref("fs", PR.prefs.fs);
    if (!vals) PR.toast(PR.t("排版已還原預設"), null, 1200);
  };
  PR.resetType = () => { ["fs", "measure", "lh"].forEach((k) => (PR.prefs[k] = DEF[k])); PR.setPref("fs", DEF.fs, true); PR.toast(PR.t("已還原預設字級與內文寬度"), null, 1200); };

  /* ---------- 頂欄 ---------- */
  PR.$("#backBtn").innerHTML = PR.icon("back", "sm") + PR.logo();
  /* 線上演示：左上角回演示主頁，頂欄多一個「線上演示」標記 */
  PR.setupDemo = function () {
    if (!S.demo) return;
    const back = PR.$("#backBtn");
    back.href = S.demo.home || "../"; back.title = PR.t("PaperRead 主頁"); back.style.display = "";
    const pill = PR.el("a", { class: "demo-pill", href: S.demo.repo, target: "_blank", rel: "noopener", title: PR.t("這是線上示範；在 GitHub 上免費下載，裝到自己電腦") }, PR.t("線上示範<span> · 免費下載</span>"));
    PR.$("#bar .save-state").before(pill);
  };
  PR.$('[data-act="drawer"]').innerHTML = PR.icon("menu");
  PR.$('[data-act="pages"]').innerHTML = PR.icon("page", "sm") + "<span>PDF</span>";
  PR.$('[data-act="pages"]').addEventListener("mouseenter", () => PR.preloadPage && PR.preloadPage());  // 滑鼠移過去就開始載入
  PR.$('[data-act="notes"]').innerHTML = PR.icon("note", "sm") + "<span>" + PR.t("筆記") + "</span>";
  PR.$('[data-act="chat"]').innerHTML = PR.icon("sparkle", "sm") + "<span>" + PR.t("問 AI") + "</span>";
  PR.$('[data-act="research"]').innerHTML = PR.icon("book", "sm") + "<span>" + PR.t("研究") + "</span>";
  const inkSpan = PR.$("#inkToggle span");
  if (inkSpan) inkSpan.textContent = PR.t("手寫");
  const stickerSpan = PR.$("#stickerToggle span");
  if (stickerSpan) stickerSpan.textContent = PR.t("貼紙");
  /* 設定裡關掉的功能：頂欄按鈕也藏起來 */
  PR.updateKeyTitles = function () {
    const isLatin = PR.lang === "en" || PR.lang === "pt-BR";
    const fmt = (base, k) => (k ? (isLatin ? base + " (" + k + ")" : base + "（" + k + "）") : base); // i18n-ok
    const set = (sel, base, k) => {
      const el = PR.$(sel);
      if (el) el.title = fmt(base, k);
    };

    set('[data-act="drawer"]', PR.t("目錄"), PR.keyOf("toc"));
    set('[data-act="pages"]', PR.t("PDF 原頁，跟隨閱讀位置"), PR.keyOf("pages"));
    set("#inkToggle", PR.t("手寫註記"), PR.keyOf("inkToggle"));
    set("#stickerToggle", PR.t("貼紙素材庫"), "");
    set("[data-ink-erase]", PR.t("橡皮擦"), PR.keyOf("inkEraser"));
    set('[data-act="notes"]', PR.t("筆記面板"), PR.keyOf("notes"));
    set('[data-act="chat"]', PR.t("邊讀邊問 AI"), PR.keyOf("chat"));
    set('[data-act="research"]', PR.t("研究"), PR.keyOf("research"));

    const ku = PR.keyOf("fontUp"), kd = PR.keyOf("fontDown");
    const fontK = [ku, kd].filter(Boolean).join(isLatin ? " / " : "、"); // i18n-ok
    const fontAdj = fontK ? fontK + " " + PR.t("調字級") : "";
    const elSettings = PR.$('[data-act="settings"]');
    if (elSettings) {
      elSettings.title = fontAdj ? (isLatin ? PR.t("字級、內文寬度、字型") + " (" + fontAdj + ")" : PR.t("字級、內文寬度、字型") + "（" + fontAdj + "）") : PR.t("字級、內文寬度、字型"); // i18n-ok
    }

    set('[data-pv="prev"]', PR.t("上一頁"), PR.keyOf("pagePrev"));
    set('[data-pv="next"]', PR.t("下一頁"), PR.keyOf("pageNext"));
    set('[data-pv="close"]', PR.t("關閉"), PR.keyOf("pages"));
  };
  PR.updateKeyTitles();

  PR.applyFeatures = function () {
    const set = (sel, on) => { const el = PR.$(sel); if (el) el.style.display = on ? "" : "none"; };
    set('[data-act="pages"]', PR.feature("pages"));
    set('[data-act="chat"]', PR.feature("chat") && PR.chatView());
    set('[data-act="research"]', PR.store.mode === "server");
    PR.syncDockFeatures?.();
  };
  PR.on("ui-changed", () => { PR.applyFeatures(); PR.updateKeyTitles && PR.updateKeyTitles(); PR.hideBlockbar && PR.hideBlockbar(); PR.renderMargin && PR.renderMargin(); });
  // chat.js is initialized later; main.js applies visibility after all modules load.
  PR.$("#bar").addEventListener("click", (e) => {
    if (!e.target.closest("#stickerToggle, #stickerPanel")) PR.closeStickerPanel?.();
    const v = e.target.closest("[data-view]");
    if (v) return PR.setView(v.dataset.view);
    if (e.target.closest("[data-order-menu]")) return PR.toggleOrderMenu();
    const a = e.target.closest("[data-act]");
    if (!a) return;
    const act = a.dataset.act;
    if (act === "drawer") PR.toggleDrawer();
    if (act === "dock") PR.toggleDock();
    if (act === "pages") PR.togglePages();
    if (act === "notes") PR.toggleNotesPanel();
    if (act === "chat") PR.toggleChat();
    if (act === "research") PR.toggleResearch();
    if (act === "settings") { PR.renderSettings(); PR.$("#settings").classList.toggle("open"); }
    if (act === "about") PR.toggleDrawer(true, "about");
  });
  document.addEventListener("mousedown", (e) => {
    if (!e.target.closest("#settings, [data-act=settings]")) PR.$("#settings").classList.remove("open");
    if (!e.target.closest("#popover, a.cite, a.xref, mark.hl, .stale-tag, #blockbar, .tbl-reparse-btn")) PR.hidePopover();
  });
  PR.on("status", ({ s, text }) => {
    const el = PR.$(".save-state");
    el.dataset.s = s;
    el.querySelector("span").textContent = text;
    el.title = s === "saved" ? PR.t("修改已寫入 reader.json") : text;
  });
  PR.renderJobState = function () {
    const j = S.job || {};
    const el = PR.$("#jobState");
    if (j.state === "confirm") { el.textContent = PR.t("等你確認"); return; }
    if (["queued", "running"].includes(j.state)) {
      const msg = PR.formatJobMessage ? PR.formatJobMessage(j) : (j.message || PR.t("翻譯中"));
      el.innerHTML = '<span class="spin"></span> ' + PR.esc(msg) + (j.total ? " " + j.done + "/" + j.total : "");
    }
    else if (j.state === "error") el.innerHTML = '<span class="err" title="' + PR.esc(j.error || "") + '">' + (j.read ? PR.t("整理原文出錯") : PR.t("翻譯出錯")) + "</span>";
    else if (j.state === "partial") el.innerHTML = '<span class="err" title="' + PR.esc(j.error || "") + '">' + (j.read ? PR.t("{n} 頁整理失敗", { n: Object.keys(j.failed || {}).length }) : PR.t("{n} 頁翻譯失敗", { n: Object.keys(j.failed || {}).length })) + "</span>";
    else el.innerHTML = "";
  };

  /* ---------- 抽屜 ---------- */
  let tab = "toc";
  PR.toggleDrawer = function (force, which) {
    if (which) tab = which;
    const open = force != null ? force : !body.classList.contains("drawer-open");
    body.classList.toggle("drawer-open", open);
    if (open) PR.closeStickerPanel?.();
    if (open) PR.renderDrawer();
  };
  PR.$("#scrim").onclick = () => PR.toggleDrawer(false);
  if (PR.store.mode !== "server") {
    PR.$('[data-tab="recent"]').hidden = true;  // 離線單檔案版沒有文獻庫
    const citeTab = PR.$('[data-tab="citations"]');
    if (citeTab) citeTab.hidden = true;
  }
  PR.$(".drawer-tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) { tab = b.dataset.tab; PR.renderDrawer(true); } });

  PR.renderDrawer = function (reopened = false) {
    if (PR.$('.drawer-tabs [data-tab="' + tab + '"]')?.hidden) tab = "toc";  // the feature behind the tab was switched off
    PR.$$(".drawer-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    const box = PR.$(".drawer-body");
    if (tab === "citations") PR.citationsDrawer(box, reopened);
    else box.innerHTML = ({ toc: tocHtml, terms: termsHtml, symbols: PR.symbolsDrawer, about: aboutHtml, recent: recentHtml })[tab]();
    box.className = "drawer-body " + tab;
  };
  /* 最近讀過的論文：不用回文獻庫就能換一篇 */
  let recent = null;
  function recentHtml() {
    if (!recent) {
      PR.api("/api/library").then((d) => { recent = d.items.filter((i) => i.last_opened).sort((a, b) => String(b.last_opened).localeCompare(String(a.last_opened))).slice(0, 15); if (tab === "recent") PR.renderDrawer(); })
        .catch(() => { recent = []; });
      return '<p class="hint">' + PR.t("載入中…") + "</p>";
    }
    return '<nav class="toc recent-list">' + recent.map((i) => '<a href="/read/' + i.id + '" class="l1' + (i.id === PR.pid ? " on" : "") + '"><span class="cnt">' + (i.progress > 0.02 ? Math.round(i.progress * 100) + "%" : "") + "</span>" +
      PR.titleHtml(i.title_zh || i.title_en || PR.t("（未命名）")) + "</a>").join("") + '</nav><a class="btn sm line" href="/" style="margin-top:12px">' + PR.t("開啟文獻庫") + "</a>";
  }
  function countByHeading() {
    const counts = {};
    let cur = "head";
    for (const b of S.paper.blocks || []) {
      if (b.type === "heading" || b.type === "references") cur = b.id;
      const n = ((PR.noteGroups || {})[b.id] || []).length;
      if (n) counts[cur] = (counts[cur] || 0) + n;
    }
    return counts;
  }
  function tocHtml() {
    const counts = countByHeading();
    const cur = PR.currentHeading && PR.currentHeading();
    let html = '<nav class="toc">', app = false;
    for (const h of PR.headings) {
      if (h.appendix && !app) { html += '<div class="group">' + PR.t("附錄") + "</div>"; app = true; }
      html += '<a href="#b-' + h.id + '" data-go="' + h.id + '" class="' + "l" + h.level + (cur === h.id ? " on" : "") + '">' +
        (counts[h.id] ? '<span class="cnt">' + counts[h.id] + "</span>" : "") + '<span class="n">' + PR.esc(h.num || "") + "</span>" + PR.titleHtml(PR.headingText(h.num, PR.textFor(h.id) || h.zh).replace(/\*\*/g, "")) + "</a>";
    }
    const done = new Set((S.paper.translation || {}).done_pages || []);
    const miss = ((S.paper.meta || {}).pages || []).filter((p) => !done.has(p.n));
    if (miss.length) html += '<div class="group">' + ((S.job || {}).read || (S.paper.translation || {}).en_pages?.length ? PR.t("還沒整理的頁") : PR.t("未譯的頁")) + '</div>' + miss.map((p) => '<a href="#orig-' + p.n + '" data-go-orig="' + p.n + '" class="l1"><span class="n"></span>' + PR.t("原文第 {n} 頁", { n: p.n }) + "</a>").join("");
    return html + "</nav>";
  }
  function termsHtml() {
    const g = S.paper.glossary || [];
    const hint = '<p class="hint" style="margin:0 0 10px">' + PR.t("譯法不合心意？改右邊的譯法，按 Enter 即可自動替換正文中的舊譯法（記為你的修改，公式不動，隨時可在段落右鍵「還原譯者稿」）。") + "</p>";
    const freeReplace = '<div class="term-free" style="margin:0 0 12px;padding:10px;background:var(--surface-2);border-radius:8px;border:1px solid var(--rule)"><div class="hint" style="margin:0 0 6px;font-weight:600">' + PR.t("任意替換") + '</div><div style="display:flex;gap:6px"><input class="input" id="tFrom" placeholder="' + PR.t("原譯法") + '"><input class="input" id="tTo" placeholder="' + PR.t("新譯法") + '"><button class="btn sm line" data-term="free">' + PR.t("替換") + "</button></div></div>";
    const table = g.length ? '<table class="terms-t">' + g.map((t, i) =>
      "<tr>" +
        '<td class="term-en">' + PR.esc(t.en) + "</td>" +
        '<td class="term-zh-cell">' +
          '<input class="input term-in" data-i="' + i + '" value="' + PR.esc(t.zh) + '" title="' + PR.esc(PR.t("按 Enter 直接替換正文")) + '">' +
          '<span class="term-replaced-badge" data-term-badge="' + i + '" hidden>' + PR.icon("check", "sm") + ' ' + PR.t("已替換") + "</span>" +
        "</td>" +
      "</tr>"
    ).join("") + "</table>" : '<p class="hint">' + PR.t("這篇論文還沒有術語表。") + "</p>";
    return hint + freeReplace + table;
  }
  function aboutHtml() {
    const tr = S.paper.translation || {};
    const m = S.paper.meta || {};
    const pdf = PR.pdfUrl(1);
    const status = S.demo ? PR.t("這是 PaperRead 的線上示範。你在這裡做的劃線和筆記只存在這個瀏覽器裡，別人看不到。裝到自己電腦上，就能匯入任意論文、背景翻譯、邊讀邊問 AI。")
      : PR.store.mode === "server"
      ? PR.t("你改的譯文、筆記、劃線寫進論文目錄的 reader.json（每次儲存都有記錄，每 10 分鐘留快照）。翻譯方只寫 paper.json 和 discussion.json，不會覆蓋你的內容。")
      : PR.t("這是離線單檔案版：修改只存在目前瀏覽器裡。要把修改帶回文獻庫，點「匯出我的修改」得到一個 JSON，再執行 easyread merge。");
    const en = (tr.en_pages || []).length, done = (tr.done_pages || []).length;
    return '<div class="about"><h3>' + (en ? PR.t("英文原文") : PR.t("譯文")) + "</h3><p>" + (en ? PR.t("{done} / {n} 頁，其中 {en} 頁沒有翻譯。", { done, n: (m.pages || []).length, en }) : PR.t("{done} / {n} 頁。", { done, n: (m.pages || []).length })) + PR.esc(tr.note || "") + "</p>" +
      "<h3>" + PR.t("儲存") + "</h3><p>" + status + "</p>" + (PR.store.pending ? "<p>" + PR.t("還有 {n} 筆修改等待寫入。", { n: PR.store.pending }) + "</p>" : "") +
      '<div class="row">' + (pdf ? '<a class="btn sm line" href="' + pdf + '" target="_blank" rel="noopener">' + PR.t("開啟原 PDF") + "</a>" : "") +
      (PR.store.mode === "server" && PR.canAsk() && (m.pages || []).length ? '<button class="btn sm line" data-x="retranslate-pages">' + PR.t("重譯指定頁…") + "</button>" : "") +
      (PR.store.mode === "server" ? '<a class="btn sm line" href="/api/p/' + PR.pid + '/export?format=epub">' + PR.t("匯出 EPUB") + "</a>" : "") +
      '<button class="btn sm line" data-x="md">' + PR.t("匯出筆記…") + "</button>" + (PR.store.mode === "static" && !S.demo ? '<button class="btn sm line" data-x="ops">' + PR.t("匯出我的修改") + "</button>" : "") + "</div>" +
      "<h3>" + PR.t("怎麼用") + "</h3><p>" + PR.t("點一下段落，上方會出現操作列：筆記、提問、問 AI、原文、改譯文、原頁。在段落上按右鍵有完整選單。選取文字可以用四種顏色劃線、寫筆記、提問；開啟問 AI 時，選取的文字可以直接拖進輸入框，一次引用多段。在段落上按兩下可直接改譯文。") + "</p>" +
      "<h3>" + PR.t("快捷鍵") + "</h3>" + (PR.keysOn
        ? '<div class="keyrows">' + PR.KEY_ACTIONS.filter(([id, , , , need]) => PR.keymap[id] && (!need || PR.feature(need))).map(([id, label]) => "<kbd>" + PR.esc(PR.keyOf(id)) + "</kbd><span>" + label + "</span>").join("") +
          "<kbd>1–4</kbd><span>" + PR.t("選取文字後：四色劃線") + "</span><kbd>Esc</kbd><span>" + PR.t("關閉面板、取消選取") + "</span></div>"
        : (PR.keymap.palette ? '<div class="keyrows"><kbd>' + PR.esc(PR.keyName(PR.keymap.palette)) + '</kbd><span>' + PR.t("全域搜尋與指令面板") + "</span></div>" : "") + '<p class="hint" style="margin-top:8px">' + PR.t("單鍵快捷鍵已關閉。") + "</p>") +
      '<button class="btn sm line" data-x="keys">' + PR.t("設定快捷鍵和功能") + "</button></div>";
  }
  PR.$("#drawer").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.classList.contains("term-in")) {
      e.preventDefault();
      const input = e.target;
      const idx = +input.dataset.i;
      const g = (S.paper.glossary || [])[idx];
      if (!g) return;
      const from = g.zh;
      const to = input.value.trim();
      if (!to || from === to) return;
      const n = PR.replaceTerm(from, to, true);
      if (!n) {
        PR.toast(PR.t("正文裡找不到「{s}」", { s: from }));
        return;
      }
      PR.replaceTerm(from, to);
      g.zh = to;
      const badge = PR.$('[data-term-badge="' + idx + '"]', PR.$("#drawer"));
      if (badge) {
        badge.hidden = false;
        badge.classList.remove("pop");
        void badge.offsetWidth;
        badge.classList.add("pop");
        setTimeout(() => { badge.hidden = true; }, 2400);
      }
      PR.toast(PR.t("已替換 {n} 處", { n }));
    }
  });
  PR.$("#drawer").addEventListener("click", (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { e.preventDefault(); PR.toggleDrawer(false); PR.jumpTo("b-" + go.dataset.go); return; }
    const og = e.target.closest("[data-go-orig]");
    if (og) { e.preventDefault(); PR.toggleDrawer(false); PR.jumpTo("orig-" + og.dataset.goOrig); return; }
    const t = e.target.closest("[data-term]");
    if (t) {
      let from, to;
      if (t.dataset.term === "free") { from = PR.$("#tFrom").value.trim(); to = PR.$("#tTo").value.trim(); }
      else { const g = S.paper.glossary[+t.dataset.term]; from = g.zh; to = PR.$('.term-in[data-i="' + t.dataset.term + '"]').value.trim(); }
      const n = PR.replaceTerm(from, to, true);
      if (!n) return PR.toast(PR.t("正文裡找不到「{s}」", { s: PR.esc(from) }));
      PR.confirm({ title: PR.t("替換 {n} 處？", { n }), body: PR.t("把正文裡的「{from}」換成「{to}」。", { from, to }), ok: PR.t("替換"), at: t })
        .then((ok) => { if (ok) { PR.replaceTerm(from, to); PR.toast(PR.t("已替換 {n} 處", { n })); } });
      return;
    }
    const x = e.target.closest("[data-x]");
    if (x) {
      if (x.dataset.x === "retranslate-pages") {
        const curBlock = PR.readingBlock && PR.readingBlock();
        const curPage = (curBlock && PR.blockById && PR.blockById[curBlock] && PR.blockById[curBlock].page) || 1;
        const totalPages = ((S.paper.meta || {}).pages || []).length;
        PR.toggleDrawer(false);
        if (PR.retranslatePages) {
          PR.retranslatePages({ id: PR.pid, pages: totalPages, defaultRange: String(curPage), onDone: () => PR.poll && PR.poll() }, PR.$('[data-act="drawer"]'));
        }
        return;
      }
      x.dataset.x === "keys" ? PR.openSettings("keys") : x.dataset.x === "md" ? PR.openExport() : PR.download(x.dataset.x);
    }
  });

  PR.download = function (kind) {
    const stem = ((S.paper.meta || {}).short_zh || (S.paper.meta || {}).title_zh || PR.t("論文")).replace(/[\\/:*?"<>|]/g, "");
    const text = kind === "ops" ? JSON.stringify(PR.exportOps(), null, 1) : PR.notesMarkdown();
    const a = PR.el("a", { href: URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" })), download: stem + (kind === "ops" ? PR.t("-我的修改.json") : PR.t("-筆記.md")) });
    document.body.appendChild(a); a.click(); a.remove();
  };

  /* ---------- 懸浮卡 ---------- */
  let popHideT = null, popSticky = false;
  PR.popover = function (anchor, html, opts) {
    if (!html) return;
    const pop = PR.$("#popover"), sticky = !!(opts && opts.sticky);
    if (popSticky && !sticky && pop.classList.contains("open")) return;  // hovering a link must not wipe a form being filled in
    clearTimeout(popHideT);
    pop.onclick = pop.onkeydown = null;
    if (pop.classList.contains("open")) PR.emit("popover-closed");
    popSticky = sticky;
    pop.classList.toggle("wide", !!(opts && opts.wide));
    pop.innerHTML = html;
    pop.classList.add("open");
    const r = anchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    const x = Math.min(innerWidth - w - 10, Math.max(10, r.left + r.width / 2 - w / 2));
    let y = r.bottom + 8;
    if (y + h > innerHeight - 10) y = r.top - h - 8;
    pop.style.left = x + "px"; pop.style.top = Math.max(58, y) + "px";
  };
  PR.hidePopover = () => {
    clearTimeout(popHideT);
    popSticky = false;
    PR.$("#popover").classList.remove("open");
    PR.emit("popover-closed");
  };
  PR.hidePopoverSoon = () => { if (popSticky) return; clearTimeout(popHideT); popHideT = setTimeout(PR.hidePopover, 220); };
  PR.$("#popover").addEventListener("mouseenter", () => clearTimeout(popHideT));
  PR.$("#popover").addEventListener("mouseleave", () => PR.hidePopoverSoon());
})(window.PR);
