/* 改譯文：按兩下一段或按 E，原地變成編輯框。草稿隨手存在瀏覽器裡，誤關頁面也能找回。 */
(function (PR) {
  "use strict";
  PR.editingKey = null;
  const draftKey = (key) => "pr-draft-" + PR.paperKey + "-" + key;

  PR.editZh = function (zh) {
    if (PR.editingKey) return;
    PR.hideBlockbar && PR.hideBlockbar();
    const key = zh.dataset.key;
    const blockId = zh.closest(".blk").dataset.id;
    const current = PR.textFor(key);
    const draft = PR.ls.get(draftKey(key), null);
    const edited = !!PR.editOf(key);
    PR.editingKey = key;
    const wrapEl = PR.el("div", { class: "editor-wrap" });
    const ta = PR.el("textarea", { class: "editor", spellcheck: "false", "aria-label": PR.t("編輯譯文") });
    ta.value = draft != null && draft !== current ? draft : current;
    const bar = PR.el("div", { class: "editor-bar" },
      "<span>" + (draft != null && draft !== current ? PR.t("已還原上次沒儲存的草稿 · ") : "") + PR.t("Ctrl+Enter 儲存 · Esc 取消 · 支援 $公式$、**粗體**") + "</span>" +
      '<span class="grow"></span>' + (edited ? '<button data-e="revert">' + PR.t("還原譯者稿") + "</button>" : "") +
      '<button data-e="cancel">' + PR.t("取消") + '</button><button data-e="save" class="primary">' + PR.t("儲存") + "</button>");
    wrapEl.append(ta, bar);
    zh.replaceChildren(wrapEl);
    PR.autosize(ta);
    ta.focus();
    const saveDraft = PR.debounce(() => PR.ls.set(draftKey(key), ta.value), 400);
    ta.addEventListener("input", () => { PR.autosize(ta); saveDraft(); PR.layoutMargin(); });

    const finish = (action) => {
      saveDraft.cancel();
      PR.editingKey = null;
      PR.ls.del(draftKey(key));
      const agent = PR.agentText(key);
      if (action === "save") {
        const text = ta.value.replace(/\s+$/, "");
        if (text === agent) { if (edited) PR.commit({ op: "edit", block: key, zh: null }); }
        else if (text !== current || PR.isStale(key)) PR.commit({ op: "edit", block: key, zh: text, base: PR.hashText(agent) });
      } else if (action === "revert") PR.commit({ op: "edit", block: key, zh: null });
      PR.renderBlock(blockId);
      PR.applyMarks(blockId);
      PR.renderMargin();
    };
    bar.addEventListener("click", (e) => { const b = e.target.closest("[data-e]"); if (b) finish(b.dataset.e); });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); finish("cancel"); }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish("save"); }
    });
  };

  PR.saveMetaTitle = async function (key, text) {
    const S = PR.state;
    if (!S.paper || !S.paper.meta) return;
    S.paper.meta[key] = text;
    if (key === "title_zh") {
      S.paper.meta.short_zh = PR.deriveShortTitle ? PR.deriveShortTitle(text, true) : text;
    }
    PR.updateTitle && PR.updateTitle();

    const ov = Object.assign({}, (S.item || {}).meta_override || {});
    ov[key] = text;
    if (key === "title_zh") ov.short_zh = S.paper.meta.short_zh;

    if (PR.store.mode === "server") {
      try {
        await PR.api("/api/p/" + PR.pid + "/item", { method: "POST", body: { meta_override: ov } });
        if (S.item) S.item.meta_override = ov;
        PR.toast(PR.t("標題已更新"));
      } catch (e) {
        PR.toast(PR.t("儲存標題失敗：{err}", { err: e.message }));
      }
    }
    try {
      const bus = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("paperread-tabs-bus") : null;
      bus?.postMessage({
        type: "pr:paper-updated",
        pid: PR.pid,
        title_zh: S.paper.meta.title_zh,
        short_zh: S.paper.meta.short_zh,
        title_en: S.paper.meta.title_en,
        meta_override: ov
      });
      bus?.close();
    } catch (_) {}
  };

  PR.editTitle = function (el, key) {
    if (PR.editingKey) return;
    key = key || el.dataset.titleKey || (el.tagName === "H1" ? "title_zh" : "title_en");
    PR.hideBlockbar && PR.hideBlockbar();
    const S = PR.state;
    const m = S.paper?.meta || {};
    const current = m[key] || (el.querySelector?.(".title-text")?.textContent || el.textContent).trim();
    PR.editingKey = "title:" + key;

    const wrapEl = PR.el("div", { class: "editor-wrap title-editor-wrap" });
    const ta = PR.el("textarea", { class: "editor title-editor", spellcheck: "false", "aria-label": PR.t("編輯標題") });
    ta.value = current;
    const bar = PR.el("div", { class: "editor-bar" },
      "<span>" + PR.t("Enter 儲存 · Shift+Enter 換行 · Esc 取消") + "</span>" +
      '<span class="grow"></span>' +
      '<button data-e="cancel">' + PR.t("取消") + '</button><button data-e="save" class="primary">' + PR.t("儲存") + "</button>");
    wrapEl.append(ta, bar);
    el.replaceChildren(wrapEl);
    PR.autosize(ta);
    ta.focus();
    ta.select();

    const finish = async (action) => {
      PR.editingKey = null;
      if (action === "save") {
        const text = ta.value.replace(/\s+$/, "").trim();
        if (text && text !== current) {
          await PR.saveMetaTitle(key, text);
        }
      }
      if (PR.renderPaperHead) PR.renderPaperHead();
    };

    bar.addEventListener("click", (e) => { const b = e.target.closest("[data-e]"); if (b) finish(b.dataset.e); });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); finish("cancel"); }
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish("save"); }
    });
  };

  document.addEventListener("dblclick", (e) => {
    const titleEl = e.target.closest("#paper .paper-head [data-title-key], #paper .paper-head h1");
    if (titleEl && !e.target.closest("a, button, textarea")) {
      getSelection().removeAllRanges();
      PR.$("#selbar").classList.remove("open");
      PR.editTitle(titleEl);
      return;
    }
    const zh = e.target.closest("#paper .zh[data-key]");
    if (!zh || e.target.closest("a, button, textarea") || zh.closest(".blk-references")) return;
    getSelection().removeAllRanges();
    PR.$("#selbar").classList.remove("open");
    PR.editZh(zh);
  });

  document.addEventListener("click", (e) => {
    const btn = e.target.closest("#paper .paper-head [data-t='edit-title'], #paper .title-edit-btn");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const head = btn.closest(".paper-head");
    const h1 = head ? head.querySelector("h1") : null;
    if (h1) PR.editTitle(h1);
  });

  /* 我改過、譯者稿後來又變了 */
  PR.showStale = function (zh) {
    const key = zh.dataset.key;
    const agent = PR.agentText(key);
    PR.popover(zh, '<div class="hd">' + PR.t("譯者稿（更新後）") + '</div><div class="cap">' + PR.md(agent) + "</div>" +
      '<div class="hd" style="margin-top:10px">' + PR.t("你的版本") + '</div><div class="cap">' + PR.md(PR.textFor(key)) + "</div>" +
      '<div style="display:flex;gap:8px;margin-top:10px"><button class="btn sm line" data-st="agent">' + PR.t("換成譯者稿") + '</button><button class="btn sm line" data-st="mine">' + PR.t("保留我的") + "</button></div>", { sticky: true, wide: true });
    PR.$("#popover").onclick = (ev) => {
      const b = ev.target.closest("[data-st]");
      if (!b) return;
      PR.hidePopover();
      if (b.dataset.st === "agent") PR.commit({ op: "edit", block: key, zh: null });
      else PR.commit({ op: "edit", block: key, zh: PR.textFor(key), base: PR.hashText(agent) });
      const id = key.split("#")[0];
      PR.renderBlock(id); PR.applyMarks(id);
    };
  };

  /* 術語一鍵替換：在我的版本里把舊譯法換成新譯法（寫成我的修改，不動譯者稿） */
  PR.replaceTerm = function (from, to, dryRun) {
    if (!from || from === to) return 0;
    const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const guard = to.startsWith(from) ? "(?!" + to.slice(from.length).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")" : "";
    const re = new RegExp(esc + guard, "g");
    let n = 0;
    for (const b of PR.state.paper.blocks || []) {
      for (const key of PR.blockKeys(b)) {
        const cur = PR.textFor(key);
        const parts = cur.split(/(\$[^$]*\$)/);  // 公式裡不替換
        let hits = 0;
        const next = parts.map((p, i) => (i % 2 ? p : p.replace(re, () => { hits++; return to; }))).join("");
        if (!hits) continue;
        n += hits;
        if (!dryRun) PR.commit({ op: "edit", block: key, zh: next, base: PR.hashText(PR.agentText(key)) });
      }
    }
    if (!dryRun && n) PR.rerenderKeepingPlace();
    return n;
  };
})(window.PR);
