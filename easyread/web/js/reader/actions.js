/* 段落操作：點一下段落出現操作條（在段落右上方），右鍵出完整選單，鍵盤 J/K 移動當前段。
   還有：重譯一段、展開原文、引用和交叉引用的懸停預覽、跳轉。 */
(function (PR) {
  "use strict";
  const S = PR.state;
  let current = null;
  const bar = () => PR.$("#blockbar");

  PR.currentBlock = () => current;
  PR.toggleEn = function (id, force) {
    const host = document.getElementById("b-" + id);
    if (!host) return;
    host.classList.toggle("show-en", force);
    PR.layoutMargin();
    placeBar();
  };

  function actionsFor(id) {
    const b = PR.blockById[id];
    if (!b) return [];
    const keys = PR.blockKeys(b);
    const hasEn = PR.hasZh(b) && (b.en || b.caption_en || (b.items || []).some((i) => i.en));  // 只讀原文、沒譯的塊正文就是英文
    const list = [
      { k: "note", label: PR.t("筆記"), icon: "note", fn: () => PR.startNote({ anchor: id }) },
      { k: "question", label: PR.t("提問"), icon: "question", fn: () => PR.startNote({ anchor: id, kind: "question" }) },
    ];
    if (PR.canChat() && PR.feature("chat")) list.push({ k: "chat", label: PR.chatOpen && PR.chatOpen() ? PR.t("引用到對話") : PR.t("問 AI"), icon: "sparkle", fn: () => PR.chatAsk({ anchor: id }) });
    if (hasEn && PR.feature("en")) list.push({ k: "en", label: (PR.originalFirst() && PR.prefs.mode !== "bi" ? PR.t("譯文") : PR.t("原文")), icon: "en", fn: () => PR.toggleEn(id) });
    if (keys.length && PR.feature("edit")) list.push({ k: "edit", label: PR.t("改譯文"), icon: "edit", fn: () => { if (PR.originalFirst()) PR.toggleEn(id, true); const zh = PR.$("#b-" + CSS.escape(id) + " .zh[data-key]"); zh && PR.editZh(zh); } });
    if (b.page && PR.feature("pages")) list.push({ k: "page", label: PR.t("PDF p.{page}", { page: b.page }), icon: "page", fn: () => PR.openPage(b.page, id) });
    if (b.type === "figure" && PR.store && PR.store.mode === "server" && PR.cropFigure) list.push({ k: "crop", label: PR.t("重新擷取圖片"), icon: "edit", fn: () => PR.cropFigure(id) });
    if (PR.formulaLens && PR.formulaLens.available(b)) list.push({ k: "lens", label: PR.formulaLens.isOpen(id) ? PR.t("收起拆解") : PR.t("拆解公式"), icon: "lens", fn: () => PR.formulaLens.toggle(id) });
    if (b.type === "table" && PR.canAsk && PR.canAsk()) list.push({ k: "retab", label: PR.t("重新解析表格"), icon: "table", fn: () => retranslateTable(id) });
    if (b.type === "figure" && PR.pinDockFigure) list.push({ k: "pinfig", label: PR.t("在側欄開啟"), icon: "page", menuOnly: true, fn: () => PR.pinDockFigure(id) });
    // 重譯花 token、容易誤點：預設關，開了也只放在“⋯”選單裡
    if (keys.length && PR.canAsk() && PR.feature("retranslate")) list.push({ k: "redo", label: PR.t("讓模型重譯這段…"), icon: "redo", menuOnly: true, fn: () => retranslate(id) });
    list.forEach((a) => { a.kbd = PR.keyOf ? PR.keyOf(a.k) : ""; });
    return list;
  }

  PR.setCurrent = function (id, opts) {
    PR.$$("#paper .blk.current").forEach((x) => x.classList.remove("current"));
    current = id && PR.blockById[id] ? id : null;
    if (!current) { PR.hideBlockbar(); return; }
    const el = document.getElementById("b-" + current);
    el.classList.add("current");
    if (opts && opts.scroll) PR.centerOn(el);  // J/K：放到螢幕中間
    if (!opts || opts.bar !== false) showBar();
    if (PR.syncPage && PR.$(".pv-follow input").checked) PR.syncPage(true, current);
  };

  function showBar() {
    const acts = actionsFor(current).filter((a) => !a.menuOnly);
    bar().innerHTML = acts.map((a, i) => '<button data-i="' + i + '" title="' + PR.esc(a.label) + (a.kbd ? PR.t("（{k}）", { k: a.kbd }) : "") + '">' + PR.icon(a.icon, "sm") + "<span>" + PR.esc(a.label) + "</span></button>").join("") +
      '<button data-i="more" title="' + PR.t("更多（右鍵段落也可以）") + '">⋯</button>';
    bar().onclick = (e) => {
      const b = e.target.closest("[data-i]");
      if (!b) return;
      if (b.dataset.i === "more") return blockMenu(current, b);
      PR.hideBlockbar();
      acts[+b.dataset.i].fn();
    };
    bar().classList.add("open");
    placeBar();
  }
  function placeBar() {
    if (!current || !bar().classList.contains("open")) return;
    const el = document.getElementById("b-" + current);
    if (!el) return PR.hideBlockbar();
    const r = el.getBoundingClientRect(), w = bar().offsetWidth;
    const top = r.top - bar().offsetHeight - 6;
    if (r.bottom < 60 || r.top > innerHeight) { bar().classList.remove("open"); return; }
    bar().style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w + 8)) + "px";
    bar().style.top = Math.max(58, top) + "px";
  }
  PR.hideBlockbar = () => bar().classList.remove("open");
  window.addEventListener("scroll", PR.throttle(placeBar, 30), { passive: true });
  window.addEventListener("resize", placeBar);

  function blockMenu(id, where) {
    const b = PR.blockById[id];
    const items = actionsFor(id).map((a) => ({ label: a.label, icon: a.icon, kbd: a.kbd, fn: a.fn }));
    const media = PR.mediaExportItems ? PR.mediaExportItems(b, document.getElementById("b-" + id), where && where.target) : [];
    items.push("-",
      { label: PR.t("複製譯文"), icon: "copy", kbd: PR.keyOf("copy"), fn: () => copyBlock(id, "zh") },
      { label: PR.t("複製英文原文"), icon: "copy", fn: () => copyBlock(id, "en") },
      ...media,
      // 貼進 Obsidian / Notion 是一條 Markdown 連結，點開（PaperRead 開著時）直接回到這一段
      { label: PR.t("複製段落連結（貼進筆記軟體）"), icon: "link", fn: () => {
        const sec = PR.sectionOf ? PR.sectionOf(id) : "";  // 用“論文 · 章節 · 頁碼”當連結文字，正文裡可能有公式，不好截
        const title = [(S.paper.meta || {}).short_zh || (S.paper.meta || {}).title_zh || PR.t("論文"), sec, b && b.page ? "p." + b.page : ""].filter(Boolean).join(" · ");
        navigator.clipboard.writeText("[" + title.replace(/[[\]]/g, "") + "](" + location.origin + location.pathname + "#b-" + id + ")").then(() => PR.toast(PR.t("已複製 Markdown 連結，貼進筆記裡點開就回到這一段")));
      } });
    if (b && PR.blockKeys(b).some((k) => PR.editOf(k))) items.push("-", { label: PR.t("恢復譯者稿"), icon: "redo", fn: () => { PR.blockKeys(b).forEach((k) => PR.editOf(k) && PR.commit({ op: "edit", block: k, zh: null })); PR.renderBlock(id); PR.applyMarks(id); } });
    PR.menu(where, items);
  }
  function copyBlock(id, lang) {
    const b = PR.blockById[id];
    const t = lang === "en" ? ([b.en, b.caption_en, ...(b.items || []).map((i) => i.en)].filter(Boolean).join("\n")) : PR.blockKeys(b).map(PR.textFor).join("\n");
    const raw = (PR.unlink ? PR.unlink(t) : t) || (b.tex ? "$$" + b.tex + "$$" : "");
    navigator.clipboard.writeText(PR.plain(raw)).then(() => PR.toast(PR.t("已複製")));
  }

  /* 點選段落 = 設為當前段並出操作條；再點一次收起 */
  document.addEventListener("click", (e) => {
    if (e.target.closest("#blockbar, #selbar, #popover, .menu")) return;
    const blk = e.target.closest("#paper .blk");
    if (!blk || e.target.closest("a, button, textarea, mark, .editor-wrap, input") || getSelection().toString()) {
      if (!blk && !e.target.closest("#margin, #notespanel, #pageview, .topbar")) PR.setCurrent(null);
      return;
    }
    if (current === blk.dataset.id && bar().classList.contains("open")) PR.hideBlockbar();
    else PR.setCurrent(blk.dataset.id);
  });
  document.addEventListener("contextmenu", (e) => {
    const blk = e.target.closest("#paper .blk");
    if (!blk || getSelection().toString() || e.target.closest("textarea")) return;
    e.preventDefault();
    PR.setCurrent(blk.dataset.id, { bar: false });
    blockMenu(blk.dataset.id, { x: e.clientX, y: e.clientY, target: e.target });
  });

  /* 段落裡的按鈕：頁碼、角標、過期提示 */
  document.addEventListener("click", (e) => {
    const cap = e.target.closest("#paper [data-page-cap]");
    if (cap) return PR.handlePageCap(cap, PR.pid, S.job, () => PR.poll());
    const t = e.target.closest("[data-t]");
    if (!t || !t.closest("#paper")) return;
    const host = t.closest(".blk");
    const id = host && host.dataset.id;
    const b = PR.blockById[id];
    if (t.dataset.t === "page" && b) {
      if (!PR.hasPageImage || PR.hasPageImage(b.page)) PR.openPage(b.page, id);
      else PR.toast(PR.t("此版本未收錄原頁圖"));
    }
    if (t.dataset.t === "reparse-table" && b && b.type === "table") retranslateTable(id, t);
    if (t.dataset.t === "pin") host.classList.toggle("notes-open");
    if (t.dataset.t === "stale") PR.showStale(t.closest(".zh"));
    if (t.dataset.t === "retry-failed") PR.api("/api/p/" + PR.pid + "/translate", { method: "POST", body: { failed: true } }).then(() => { PR.toast(PR.t("正在重試，譯好後自動替換")); PR.poll(); });
    if (t.dataset.t === "translate-en") PR.api("/api/p/" + PR.pid + "/translate", { method: "POST", body: { en: true } }).then(() => { PR.toast(PR.t("已開始翻譯，譯好的頁就地換成{lang}，筆記和劃線都保留", { lang: PR.targetName((PR.state.paper.meta || {}).target || PR.target) })); PR.poll(); });
    if (t.dataset.t === "model-settings") PR.openSettings("chat");
    if (t.dataset.t === "read-rest") PR.api("/api/p/" + PR.pid + "/translate", { method: "POST", body: { read: true, ...((S.job || {}).state === "error" ? { scope: S.job.scope || "all" } : {}) } }).then(() => { PR.toast(PR.t("已開始整理，整理好的頁會自動出現")); PR.poll(); }).catch(error => PR.toast(PR.esc(error.message)));
    if (t.dataset.t === "translate-rest") PR.api("/api/p/" + PR.pid + "/translate", { method: "POST", body: {} }).then(() => { PR.toast(PR.t("已開始翻譯，譯好的頁會自動出現")); PR.poll(); });
  });

  /* ---------- 重譯 ---------- */
  function retranslate(id) {
    const el = document.getElementById("b-" + id);
    PR.popover(el.querySelector(".zh") || el, '<div class="hd">' + PR.t("讓模型重譯這段") + '</div>' +
      '<textarea class="input" id="rtHint" rows="3" placeholder="' + PR.esc(PR.t("哪裡譯得不好？比如“standard error 應譯標準誤差”“太生硬”（可留空）")) + '"></textarea>' +
      '<div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px"><button class="btn sm" data-rt="cancel">' + PR.t("取消") + '</button><button class="btn sm accent" data-rt="go">' + PR.t("重譯") + '</button></div>', { sticky: true, wide: true });
    setTimeout(() => PR.$("#rtHint").focus(), 30);
    PR.$("#popover").onclick = async (ev) => {
      const b = ev.target.closest("[data-rt]");
      if (!b) return;
      const hint = PR.$("#rtHint").value.trim();
      PR.hidePopover();
      if (b.dataset.rt !== "go") return;
      el.classList.add("busy");
      try {
        for (const key of PR.blockKeys(PR.blockById[id])) await PR.ask("retranslate", { key, hint });
        PR.toast(PR.t("正在重譯，好了會自動替換（你改過的段落會提示對比）"));
      } catch (err) { el.classList.remove("busy"); PR.toast(PR.t("沒能提交：{msg}", { msg: PR.esc(err.message) })); }
    };
  }
  function retranslateTable(id, anchorEl) {
    const el = document.getElementById("b-" + id);
    if (!el) return;
    const anchor = anchorEl || el.querySelector(".tbl-reparse-btn") || el.querySelector(".tbl-wrap") || el;
    PR.popover(anchor, '<div class="hd">' + PR.t("讓模型重新解析這個表格") + "</div>" +
      '<textarea class="input" id="rtTableHint" rows="3" placeholder="' + PR.esc(PR.t("可輸入調整要求（選填），例如：修正雙層表頭順序、將 Training Steps 置於上方、上下標改用 $TeX$、或將表頭翻成中文")) + '"></textarea>' +
      '<div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px"><button class="btn sm" data-rt="cancel">' + PR.t("取消") + '</button><button class="btn sm accent" data-rt="go">' + PR.t("送出重新解析") + "</button></div>", { sticky: true, wide: true });
    setTimeout(() => { const inp = PR.$("#rtTableHint"); inp && inp.focus(); }, 30);
    const submit = async () => {
      const inp = PR.$("#rtTableHint");
      const hint = inp ? inp.value.trim() : "";
      PR.hidePopover();
      el.classList.add("busy");
      try {
        await PR.ask("retranslate-table", { key: id, hint });
        PR.toast(PR.t("正在重新解析表格，完成後會自動更新"));
      } catch (err) {
        el.classList.remove("busy");
        PR.toast(PR.t("沒能提交：{msg}", { msg: PR.esc(err.message) }));
      }
    };
    PR.$("#popover").onclick = (ev) => {
      const b = ev.target.closest("[data-rt]");
      if (!b) return;
      if (b.dataset.rt === "go") submit();
      else PR.hidePopover();
    };
    PR.$("#popover").onkeydown = (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") { ev.preventDefault(); submit(); }
    };
  }
  PR.on("job-finished", (j) => {
    if (j.kind !== "retranslate" && j.kind !== "retranslate-table") return;
    const id = (j.key || "").split("#")[0];
    const el = document.getElementById("b-" + id);
    el && el.classList.remove("busy");
    if (j.kind === "retranslate-table") {
      if (j.state === "error") PR.toast(PR.t("表格重新解析失敗：{msg}", { msg: PR.esc(j.message) }));
      else {
        PR.renderBlock && PR.renderBlock(id);
        PR.applyMarks && PR.applyMarks(id);
        PR.toast(PR.t("表格已重新解析"));
        setTimeout(() => { const n = document.getElementById("b-" + id); n && n.classList.add("flash"); }, 300);
      }
      return;
    }
    if (j.state === "error") PR.toast(PR.t("重譯失敗：{msg}", { msg: PR.esc(j.message) }));
    else { PR.toast(PR.t("這段已重譯")); setTimeout(() => { const n = document.getElementById("b-" + id); n && n.classList.add("flash"); }, 300); }
  });

  /* ---------- 引用、交叉引用懸停 ---------- */
  let hoverT = null;
  document.addEventListener("mouseover", (e) => {
    const a = e.target.closest && e.target.closest("a.cite, a.xref");
    if (!a) return;
    clearTimeout(hoverT);
    hoverT = setTimeout(() => {
      if (a.classList.contains("xref") && PR.media) {
        const b = PR.blockById[(PR.xindex[a.dataset.kind] || {})[a.dataset.key]];
        if (PR.media.isMedia(b)) { PR.media.hover(a, b); return; }
      }
      PR.popover(a, refCard(a));
    }, 180);
  });
  document.addEventListener("mouseout", (e) => { if (e.target.closest && e.target.closest("a.cite, a.xref")) { clearTimeout(hoverT); PR.hidePopoverSoon(); } });
  document.addEventListener("click", (e) => {
    const footnote = e.target.closest("a.footnote-ref");
    if (footnote) { e.preventDefault(); PR.jumpTo(footnote.dataset.footnote); return; }
    const a = e.target.closest("a.cite, a.xref");
    if (!a) return;
    e.preventDefault();
    PR.hidePopover();
    PR.jumpTo(a.classList.contains("cite") ? "ref-" + a.dataset.ref : "b-" + PR.xindex[a.dataset.kind][a.dataset.key], { origin: a });
  });
  function refCard(a) {
    if (a.classList.contains("cite")) {
      const r = PR.refById[a.dataset.ref];
      return r ? '<div class="ref"><span class="n">[' + PR.esc(r.id) + "]</span>" + PR.esc(r.text) + "</div>" : "";
    }
    const b = PR.blockById[PR.xindex[a.dataset.kind][a.dataset.key]];
    if (!b) return "";
    if (b.type === "math") return '<div class="hd">' + PR.t("公式 ({tag}) · 第 {page} 頁", { tag: PR.esc(b.tag), page: b.page }) + '</div><div class="eq">' + PR.tex(b.tex, true) + "</div>";
    if (b.type === "table" || b.type === "figure") return '<div class="hd">' + PR.t("第 {page} 頁", { page: b.page }) + '</div><div class="cap">' + PR.md(PR.textFor(b.id + "#caption"), { xref: false }) + "</div>";
    return '<div class="hd">' + PR.t("跳到") + '</div><div class="cap">' + (b.num ? '<span class="n">' + PR.esc(b.num) + "　</span>" : "") + PR.titleHtml(PR.headingText(b.num, PR.textFor(b.id))) + "</div>";
  }

  /* 所有跳轉都用這個：目標放在螢幕正中（比一屏還高的才頂到上面），不被頂欄擋住 */
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  PR.jumpBehavior = (instant) => (instant || reducedMotion?.matches ? "instant" : "smooth");
  /* Blocks outside the view have only an estimated height, so the page can shift under a scroll and leave
     the target thousands of pixels away. Once the scroll rests, check and correct it, unless the reader took over. */
  let trip = 0;
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) window.addEventListener(type, () => { trip++; }, { capture: true, passive: true });
  function land(el, goal) {
    if (typeof requestAnimationFrame !== "function") return;
    const id = ++trip;
    let last = null, rest = 0, fixes = 0;
    const check = () => {
      if (id !== trip || el.isConnected === false) return;
      const y = scrollY;
      rest = y === last ? rest + 1 : 0;
      last = y;
      if (rest < 8) return requestAnimationFrame(check);
      const top = goal();
      if (Math.abs(top - y) < innerHeight * 0.2 || ++fixes > 3) return;
      window.scrollTo({ top, behavior: "instant" });
      rest = 0;
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }
  function restingTop(el, savedTop) {
    const r = el.getBoundingClientRect(), bar = (PR.$("#bar") || {}).offsetHeight || 0;
    const room = innerHeight - bar;
    const delta = savedTop != null ? r.top - savedTop
      : r.height > room * 0.85 ? r.top - bar - 16 : r.top - bar - (room - r.height) / 2;
    const maxY = Math.max(0, (document.documentElement?.scrollHeight || 0) - innerHeight);
    return Math.max(0, maxY ? Math.min(maxY, scrollY + delta) : scrollY + delta);
  }
  PR.centerOn = function (el, instant, savedTop) {
    const goal = () => restingTop(el, savedTop);
    window.scrollTo({ top: goal(), behavior: PR.jumpBehavior(instant) });
    land(el, goal);
  };

  /* opts：noBack 不記返回點；instant 不要動畫；noFlash 不閃；origin 觸發跳轉的原元件 */
  PR.jumpTo = function (domId, opts) {
    const el = document.getElementById(domId);
    if (!el) return;
    opts = opts || {};
    const saved = !opts.noBack && PR.rememberSpot ? PR.rememberSpot(el, opts.origin) : false;  // 跳得遠就記下原處，好回去
    PR.centerOn(el, opts.instant);
    if (!opts.noFlash) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
    history.replaceState(history.state, "", "#" + domId);
    return saved;
  };

  /* 當前段的鍵盤操作 */
  PR.blockAction = function (name) {
    const ids = PR.$$("#paper > .blk").map((x) => x.dataset.id);
    if (name === "next" || name === "prev") {
      const d = name === "next" ? 1 : -1;
      let i = ids.indexOf(current);
      if (i < 0) i = ids.indexOf(PR.readingBlock()) - (d > 0 ? 1 : 0);
      const next = ids[Math.max(0, Math.min(ids.length - 1, i + d))];
      PR.setCurrent(next, { scroll: true });
      return true;
    }
    const id = current || PR.readingBlock();
    const act = actionsFor(id).find((a) => a.k === name);
    if (act) { PR.setCurrent(id, { bar: false }); act.fn(); return true; }
    if (name === "copy" && PR.blockById[id]) { copyBlock(id, "zh"); return true; }
    return false;
  };
})(window.PR);
