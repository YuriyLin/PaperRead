/* 邊注：共讀討論（discussion.json）和我的筆記（reader.json）。
   寬屏分置正文兩側；窄屏或開著側面板時收成段尾角標，點開在段落下方。 */
(function (PR) {
  "use strict";
  const S = PR.state;
  const KIND_LABEL = { explain: PR.t("AI · 解釋"), qa: PR.t("AI · 問答"), insight: PR.t("AI · 補充"), reply: PR.t("AI · 回答你的問題"), check: PR.t("原文核對提示") };
  const expanded = new Set();
  PR.editingNote = null;
  PR.asking = new Set();   // 正在等模型回答的問題

  PR.myNotes = () => Object.values(S.reader.notes || {}).filter((n) => !n.deleted);
  PR.repliesTo = (nid) => (S.discussion.entries || []).filter((e) => e.reply_to === nid);
  const anchorOf = (a) => (a && (a === "head" || PR.blockById[a]) ? a : "head");
  const noteTargetSelector = (id) => 'mark[data-note="' + id + '"], [data-mirror="' + id + '"], .math-body[data-note="' + id + '"]';
  PR.anchorOfEntry = (e) => anchorOf(e.anchor || (((S.reader.notes || {})[e.reply_to] || {}).anchor));

  /* 按錨點分組：組內按時間，agent 的回覆緊跟在被回覆的筆記後面 */
  function collect() {
    const groups = {};
    const push = (anchor, item) => { item.anchor = anchor; (groups[anchor] = groups[anchor] || []).push(item); };
    const noteById = {};
    const notes = PR.myNotes();
    notes.forEach((n) => (noteById[n.id] = n));
    for (const n of notes) {
      if (n.kind === "highlight" && !(n.body || "").trim() && PR.editingNote !== n.id) continue;
      // 接受後的智慧標註仍是「我的劃線／筆記」，與手動批註一樣放在右欄。
      push(anchorOf(n.anchor), { src: "mine", side: "right", t: n.created || n.updated || "", data: n });
    }
    for (const e of S.discussion.entries || []) {
      const host = e.reply_to && noteById[e.reply_to];
      // 手動筆記與問題固定在右側；AI 點評、回答與核對提示固定在左側。
      const side = "left";
      push(PR.anchorOfEntry(e), { src: "agent", side, t: host ? (host.created || "") + "~" + (e.at || "") : e.at || "", data: e });
    }
    for (const list of Object.values(groups)) list.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
    return groups;
  }

  function cardHtml(item, editingId) {
    const d = item.data;
    const sideClass = item.side === "left" ? " side-left" : " side-right";
    // AI 智慧標註已直接套用在正文位置；筆記卡只顯示解釋，避免再次附加原文引用。
    // 手動批註仍保留原有引用。
    const showQuote = !!d.quote && !d.ai_generated;
    const quoteHtml = d.target === "formula" ? '<div class="quote formula-quote">' + PR.tex(d.quote, true) + "</div>" :
      (showQuote ? '<div class="quote' + (d.quote && PR.quoteLost && PR.quoteLost(d.id) ? " lost" : "") + '"' + (d.side === "en" ? ' lang="en"' : "") + ">" + (d.side === "en" ? '<span class="side-tag">' + PR.t("原文") + "</span>" : "") +
        PR.t("「{q}」", { q: PR.md(d.quote, { cite: false, xref: false }) }) + "</div>" : "");
    if (item.src === "agent") {
      return '<div class="card agent' + sideClass + (d.kind === "check" ? " check" : "") + '" data-card="' + PR.esc(d.id) + '" data-anchor="' + PR.esc(item.anchor) + '">' +
        '<div class="lbl"><span>' + (KIND_LABEL[d.kind] || "AI") + '</span><span class="meta">' + PR.shortTime(d.updated || d.at) + "</span></div>" +
        (showQuote ? '<div class="quote">' + PR.t("「{q}」", { q: PR.md(d.quote, { cite: false, xref: false }) }) + "</div>" : "") +
        (d.title ? '<div class="ttl">' + PR.md(d.title, { xref: false }) + "</div>" : "") +
        (d.q ? '<div class="q">' + PR.md(d.q) + "</div>" : "") +
        '<div class="body">' + PR.mdBlocks(d.body) + "</div>" +
        (PR.store.mode !== "server" ? "" : '<div class="acts">' + (d.reply_to && (S.reader.notes || {})[d.reply_to] && PR.canChat && PR.canChat() ? '<button data-a="regen">' + PR.t("重新回答") + "</button>" : "") +
        '<button data-a="adel">' + PR.t("刪除") + "</button></div>") + "</div>";
    }
    const answered = PR.repliesTo(d.id).length > 0;
    const asking = PR.asking.has(d.id);
    const lbl = d.kind === "question" ? PR.t("我的問題") + " · " + (answered ? PR.t("已回覆") : asking ? PR.t("模型思考中") : PR.t("待回答")) : d.kind === "highlight" ? PR.t("我的劃線") : PR.t("我的筆記");
    const editing = (editingId !== undefined ? editingId : PR.editingNote) === d.id;
    const askLabel = d.kind === "question" ? (answered ? PR.t("追問 AI") : PR.t("讓 AI 回答")) : PR.t("讓 AI 點評");
    const ask = d.kind !== "highlight" && d.body && PR.canChat && PR.canChat() && PR.feature("chat")
      ? '<button data-a="ask" class="ask"' + (asking ? " disabled" : "") + ">" + (asking ? '<span class="spin"></span> ' + PR.t("正在回答") : PR.icon("sparkle", "sm") + askLabel) + "</button>" : "";
    const body = editing
      ? '<textarea placeholder="' + (d.kind === "question" ? PR.t("想問什麼？可以點「讓模型回答」，也可以留給下次和 agent 討論") : PR.t("寫下你的理解、疑問或聯想…（支援 $公式$、**粗體**）")) + '">' + PR.esc(d.body || "") + "</textarea>" +
        '<div class="kinds"><button data-k="note" class="' + (d.kind !== "question" ? "on" : "") + '">' + PR.t("筆記") + '</button><button data-k="question" class="' + (d.kind === "question" ? "on" : "") + '">' + PR.t("問題") + "</button>" +
        colorDots(d) + '<span class="hint">' + PR.t("自動儲存 · Esc 收合") + "</span></div>"
      : '<div class="body">' + PR.mdBlocks(d.body) + "</div>" + (ask ? '<div class="ask-row">' + ask + "</div>" : "") +
        '<div class="acts"><button data-a="edit">' + PR.t("編輯") + '</button><button data-a="kind">' + (d.kind === "question" ? PR.t("改成筆記") : PR.t("改成問題")) + '</button><button data-a="del">' + PR.t("刪除") + "</button></div>";
    return '<div class="card mine' + sideClass + (d.ai_generated ? " ai-generated" : "") + (editing ? " editing" : "") + (d.color ? " c-" + d.color : "") + '" data-note="' + PR.esc(d.id) + '" data-anchor="' + PR.esc(item.anchor) + '">' +
      '<div class="lbl"><span>' + lbl + '</span><span class="meta">' + PR.shortTime(d.updated || d.created) + "</span></div>" +
      quoteHtml + body + "</div>";
  }
  PR.cardHtml = cardHtml;
  PR.collectNotes = collect;
  function colorDots(d) {
    if (!d.quote) return "";
    return '<span class="dots">' + ["yellow", "green", "blue", "pink"].map((c) =>
      '<button data-color="' + c + '" class="dot-' + c + ((d.color || "yellow") === c ? " on" : "") + '" title="' + PR.t("換顏色") + '"></button>').join("") + "</span>";
  }

  PR.marginWide = () => window.matchMedia("(min-width: 1240px)").matches &&
    !document.body.classList.contains("side-open") && !document.body.classList.contains("no-margin") &&
    !document.body.classList.contains("bi-columns");
  PR.dualMarginWide = () => {
    const root = getComputedStyle(document.documentElement);
    const needed = parseFloat(root.getPropertyValue("--fs")) * parseFloat(root.getPropertyValue("--measure")) +
      2 * parseFloat(root.getPropertyValue("--margin-w")) + 2 * parseFloat(root.getPropertyValue("--gap")) +
      parseFloat(root.getPropertyValue("--gutter")) + 40;
    return PR.marginWide() && window.innerWidth >= Math.max(1440, needed);
  };

  PR.renderMargin = function () {
    const groups = collect();
    PR.noteGroups = groups;
    const left = PR.$("#margin-left");
    const margin = PR.$("#margin");
    PR.$$(".note-pin, .inline-notes").forEach((n) => n.remove());
    const wide = PR.marginWide();
    const dual = PR.dualMarginWide();
    document.body.classList.toggle("dual-margin", dual);
    left.innerHTML = "";
    margin.innerHTML = "";
    for (const [anchor, items] of Object.entries(groups)) {
      const host = document.getElementById("b-" + anchor);
      if (!host) continue;
      if (wide) {
        for (const it of items) (dual && it.side === "left" ? left : margin).insertAdjacentHTML("beforeend", cardHtml(it));
      }
      else {
        const html = items.map((it) => cardHtml(it)).join("");
        const mine = items.every((i) => i.src === "mine");
        host.appendChild(PR.el("button", { class: "note-pin" + (mine ? " mine" : ""), title: PR.t("討論與筆記"), "data-t": "pin", text: String(items.length) }));
        host.appendChild(PR.el("div", { class: "inline-notes" }, html));
      }
    }
    PR.$$(".card").forEach(prepCard);
    if (wide) PR.layoutMargin({ instant: true });
    PR.emit("margin-rendered");
  };

  function prepCard(card) {
    const body = card.querySelector(".body");
    const id = card.dataset.card || card.dataset.note;
    if (body && body.scrollHeight > 220) {  // 長的先收起；展開過的也留一個「收起全文」（#31）
      const open = expanded.has(id);
      card.classList.toggle("clamp", !open);
      card.insertAdjacentHTML("beforeend", '<button class="more" data-a="more">' + (open ? PR.t("收合全文") : PR.t("展開全文")) + "</button>");
    }
    const ta = card.querySelector("textarea");
    if (ta) PR.autosize(ta);
  }

  /* 寬屏：卡片貼著錨點，放不下就往下順延 */
  PR.layoutMargin = function (opts) {
    if (!PR.marginWide()) return;
    const instant = !!(opts && opts.instant);
    const dual = PR.dualMarginWide();
    const margins = dual ? [PR.$("#margin-left"), PR.$("#margin")] : [PR.$("#margin")];
    for (const margin of margins) {
      if (!margin) continue;
      const mRect = margin.getBoundingClientRect();
      const rawCards = PR.$$(".card", margin);
      if (!rawCards.length) {
        margin.style.minHeight = "0px";
        continue;
      }
      const hasBox = margin.offsetWidth > 0 || margin.offsetHeight > 0 || mRect.width > 0 || mRect.height > 0 ||
        rawCards.some((c) => {
          const h = document.getElementById("b-" + c.dataset.anchor);
          return c.offsetHeight > 0 || (h && (h.offsetHeight > 0 || h.getBoundingClientRect().top !== mRect.top));
        });
      if (!hasBox) continue;
      const mTop = mRect.top;
      const cards = rawCards.map((c) => {
        const host = document.getElementById("b-" + c.dataset.anchor);
        let y = host ? host.getBoundingClientRect().top - mTop : 0;
        const sel = c.dataset.note ? noteTargetSelector(c.dataset.note) : 'mark[data-card="' + c.dataset.card + '"]';
        const mark = PR.$$(sel).find((m) => m.getClientRects().length);
        if (mark) y = Math.max(y, mark.getBoundingClientRect().top - mTop - 4);
        return { c, y };
      });
      cards.sort((a, b) => a.y - b.y);
      let bottom = -Infinity;
      for (const { c, y } of cards) {
        const top = Math.max(y, bottom + 16);
        const noAnim = instant || !c.style.top;
        if (noAnim) c.style.transition = "none";
        c.style.top = Math.round(top) + "px";
        bottom = top + c.offsetHeight;
        if (noAnim) c.style.transition = "";
      }
      margin.style.minHeight = Math.max(0, bottom) + "px";
    }
  };

  /* ---------- 筆記的增刪改 ---------- */
  const noteById = (id) => (S.reader.notes || {})[id];
  PR.saveNote = function (note) { note.updated = PR.nowIso(); PR.commit({ op: "note", note }); };

  PR.startNote = function (opts) {
    const note = Object.assign({ id: PR.uid("n"), kind: "note", body: "", created: PR.nowIso() }, opts);
    PR.saveNote(note);
    if (PR.notesPanelOpen && PR.notesPanelOpen()) PR.renderNotesPanel(note.id);
    else PR.openNoteEditor(note.id);
    return note;
  };

  PR.openNoteEditor = function (id) {
    if (PR.notesPanelOpen && PR.notesPanelOpen()) { PR.renderNotesPanel(id); return; }
    PR.editingNote = id;
    const n = noteById(id);
    PR.renderMargin();
    PR.applyMarks && PR.applyMarks();
    if (!PR.marginWide() && n) { const host = document.getElementById("b-" + anchorOf(n.anchor)); host && host.classList.add("notes-open"); }
    const ta = PR.$('#margin .card[data-note="' + id + '"] textarea, #margin-left .card[data-note="' + id + '"] textarea, .inline-notes .card[data-note="' + id + '"] textarea');
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      const r = ta.getBoundingClientRect();
      if (r.bottom > innerHeight - 40 || r.top < 70) ta.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  };

  PR.closeNoteEditor = function () {
    const id = PR.editingNote;
    if (!id) return;
    const ta = PR.$('.card[data-note="' + id + '"] textarea');
    const n = noteById(id);
    PR.editingNote = null;
    if (n && ta) PR.finishNote(n, ta.value);
    PR.renderMargin();
    PR.applyMarks && PR.applyMarks();
  };
  /* 結束編輯：空筆記有原話就退回成劃線，沒有就刪掉 */
  PR.finishNote = function (n, value) {
    const body = value.trim();
    if (!body && n.kind !== "highlight") {
      if (n.quote) PR.saveNote(Object.assign({}, n, { kind: "highlight", body: "" }));
      else PR.commit({ op: "note_del", id: n.id });
    } else if (body !== (n.body || "")) PR.saveNote(Object.assign({}, n, { body, kind: n.kind === "highlight" ? "note" : n.kind }));
  };

  PR.autosaveNote = PR.debounce(() => {
    const id = PR.editingNote;
    const ta = id && PR.$('.card[data-note="' + id + '"] textarea');
    const n = id && noteById(id);
    if (ta && n && ta.value.trim() !== (n.body || "")) {
      const copy = Object.assign({}, n, { body: ta.value.trim() });
      if (copy.kind === "highlight" && copy.body) copy.kind = "note";
      PR.saveNote(copy);
    }
  }, 600);

  /* 筆記卡片上的「讓 AI 回答 / 點評 / 追問」：在右側「問 AI」面板裡實時回答，答案同時成為這條筆記的回覆 */
  PR.askModel = function (nid) {
    const n = noteById(nid);
    if (!n) return;
    const answered = PR.repliesTo(nid).length > 0;
    if (n.kind === "question" && answered) return PR.chatAsk({ anchor: n.anchor, quote: n.quote, draft: "" });
    const notePrompt = PR.lang === "pt-BR"
      ? "Estas são as anotações que fiz ao ler este trecho. Avalie-as: minha compreensão está correta? Há omissões ou equívocos? Que outros aspectos vale a pena considerar?\n\nMinha anotação: "
      : (PR.lang === "en"
        ? "Here are my notes on this passage. Please review them: is my understanding accurate, did I miss or misread anything, and what else is worth considering?\n\nMy note: "
        : "這是我閱讀這段內容時寫的筆記，請點評：我的理解是否正確、是否遺漏或誤解，還可以從哪些方向思考。\n\n我的筆記：");  // i18n-ok 發給模型的提示詞
    const text = n.kind === "question" ? n.body : notePrompt + n.body;
    PR.chatAsk({ anchor: n.anchor, quote: n.quote, text, note: nid });
  };
  PR.on("job-finished", (j) => {
    if (j.kind !== "answer") return;
    PR.asking.delete(j.note);
    if (j.state === "error") PR.toast(PR.t("模型回覆失敗：{msg}", { msg: PR.esc(j.message) }));
    PR.renderMargin(); PR.notesPanelOpen && PR.notesPanelOpen() && PR.renderNotesPanel();
  });

  /* ---------- 卡片上的互動（邊注和筆記面板共用） ---------- */
  document.addEventListener("input", (e) => {
    if (e.target.matches("#margin .card textarea, #margin-left .card textarea, .inline-notes .card textarea")) { PR.autosize(e.target); PR.autosaveNote(); PR.layoutMargin(); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("#margin .card textarea, #margin-left .card textarea, .inline-notes .card textarea") && (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey)))) {
      e.preventDefault(); PR.autosaveNote.flush(); PR.closeNoteEditor();
    }
  });
  document.addEventListener("focusout", (e) => {
    if (!e.target.matches("#margin .card textarea, #margin-left .card textarea, .inline-notes .card textarea")) return;
    setTimeout(() => {
      const card = e.target.closest(".card");
      if (!card || !card.isConnected) return;   // 卡片被重排替換掉了，新卡片已接手編輯
      if (card.contains(document.activeElement)) return;
      if (PR.editingNote === card.dataset.note) { PR.autosaveNote.flush(); PR.closeNoteEditor(); }
    }, 150);
  });

  PR.cardClick = function (e, inPanel) {
    const card = e.target.closest(".card");
    if (!card) return false;
    const a = e.target.closest("[data-a]"), k = e.target.closest("[data-k]"), col = e.target.closest("[data-color]");
    const nid = card.dataset.note;
    const rerender = () => (inPanel ? PR.renderNotesPanel(nid) : PR.openNoteEditor(nid));
    if (a && a.dataset.a === "more") {
      const id = card.dataset.card || nid, open = !expanded.has(id);
      open ? expanded.add(id) : expanded.delete(id);
      card.classList.toggle("clamp", !open);
      a.textContent = open ? PR.t("收合全文") : PR.t("展開全文");
      PR.layoutMargin();
      if (!open && card.getBoundingClientRect().top < 0) card.scrollIntoView({ block: "nearest" });  // 收起後卡片頂端跑到螢幕上方了，拉回來
      return true;
    }
    if (card.dataset.card && a && (a.dataset.a === "adel" || a.dataset.a === "regen")) { delAgent(card.dataset.card, a.dataset.a === "regen", a); return true; }
    if (nid && a) {
      const n = noteById(nid);
      if (a.dataset.a === "edit") inPanel ? PR.renderNotesPanel(nid) : PR.openNoteEditor(nid);
      else if (a.dataset.a === "ask") PR.askModel(nid);
      else if (a.dataset.a === "kind") { PR.saveNote(Object.assign({}, n, { kind: n.kind === "question" ? "note" : "question" })); inPanel ? PR.renderNotesPanel() : PR.renderMargin(); }
      else if (a.dataset.a === "del") {
        PR.commit({ op: "note_del", id: nid });
        PR.renderMargin(); PR.applyMarks(); inPanel && PR.renderNotesPanel();
        PR.toast(PR.t("已刪除這則筆記"), { label: PR.t("復原"), fn: () => { PR.saveNote(Object.assign({}, n, { deleted: false })); PR.renderMargin(); PR.applyMarks(); inPanel && PR.renderNotesPanel(); } });
      }
      return true;
    }
    if (nid && (k || col)) {
      const n = noteById(nid);
      const ta = card.querySelector("textarea");
      const patch = k ? { kind: k.dataset.k } : { color: col.dataset.color };
      PR.saveNote(Object.assign({}, n, { body: ta ? ta.value.trim() : n.body }, patch));
      PR.applyMarks();
      rerender();
      return true;
    }
    if (nid && e.target.closest(".body") && !e.target.closest("a")) { rerender(); return true; }
    if (card.dataset.anchor && inPanel) { PR.jumpTo("b-" + card.dataset.anchor); return true; }
    return false;
  };
  document.addEventListener("click", (e) => { if (e.target.closest("#margin, #margin-left, .inline-notes")) PR.cardClick(e, false); });

  /* AI 寫的卡片：刪除；回答類的還能重新回答（刪掉舊的，再問一次） */
  async function delAgent(id, regen, btn) {
    const e = (S.discussion.entries || []).find((x) => x.id === id);
    if (!e) return;
    if (!regen && !(await PR.confirm({ title: PR.t("刪除這則 AI 內容？"), body: PR.t("刪除後無法復原。"), ok: PR.t("刪除"), danger: true, at: btn }))) return;
    try {
      await PR.api("/api/p/" + PR.pid + "/discussion_del", { method: "POST", body: { id } });
    } catch (err) { return PR.toast(PR.t("刪除失敗：{msg}", { msg: PR.esc(err.message) })); }
    S.discussion.entries = S.discussion.entries.filter((x) => x.id !== id);
    PR.renderMargin(); PR.applyMarks();
    if (PR.notesPanelOpen && PR.notesPanelOpen()) PR.renderNotesPanel();
    if (regen) PR.askModel(e.reply_to);
  }

  /* 卡片和段落互相醒目提示 */
  function link(card, on) {
    const host = document.getElementById("b-" + card.dataset.anchor);
    host && host.classList.toggle("linked", on);
    card.classList.toggle("linked", on);
    const sel = card.dataset.note ? noteTargetSelector(card.dataset.note) : 'mark[data-card="' + card.dataset.card + '"]';
    PR.$$(sel).forEach((m) => m.classList.toggle("active", on));
  }
  document.addEventListener("mouseover", (e) => {
    const card = e.target.closest && e.target.closest("#margin .card, #margin-left .card, #notespanel .card");
    if (card && !card.classList.contains("linked")) { PR.$$(".card.linked").forEach((c) => link(c, false)); link(card, true); }
    if (!card && e.target.closest && !e.target.closest("#margin, #margin-left, #notespanel")) PR.$$(".card.linked").forEach((c) => link(c, false));
  });

  PR.flashCard = function (id) {
    const card = PR.$('.card[data-card="' + id + '"], .card[data-note="' + id + '"]');
    if (!card) return;
    if (!PR.marginWide()) { const host = card.closest(".blk"); host && host.classList.add("notes-open"); }
    card.classList.remove("new"); void card.offsetWidth; card.classList.add("new");
  };
})(window.PR);
