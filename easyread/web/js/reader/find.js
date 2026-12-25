/* Search rendered original and translated text without rewriting note/Math DOM. */
(function (PR) {
  "use strict";
  const panel = PR.el("section", { class: "reader-nav find-panel", hidden: true, "aria-label": PR.t("搜尋") });
  panel.innerHTML = '<input class="input" type="search" aria-label="' + PR.t("搜尋原文與譯文") + '" placeholder="' + PR.t("搜尋原文與譯文") + '"><span class="find-count" role="status"></span><button class="btn" data-prev aria-label="' + PR.t("上一個結果") + '">↑</button><button class="btn" data-next aria-label="' + PR.t("下一個結果") + '">↓</button><button class="btn" data-close aria-label="' + PR.t("關閉") + '">×</button>';
  document.body.append(panel);
  const input = panel.querySelector("input"), count = panel.querySelector(".find-count");
  let hits = [], active = -1, returnFocus = null, remembered = false;
  function paint() {
    count.textContent = hits.length ? (active + 1) + " / " + hits.length : "0 / 0";
    panel.querySelector("[data-prev]").disabled = panel.querySelector("[data-next]").disabled = !hits.length;
    if (window.CSS && CSS.highlights && window.Highlight) {
      CSS.highlights.set("reader-find", new Highlight(...hits.map((h) => h.range)));
      CSS.highlights.set("reader-find-active", new Highlight(...(hits[active] ? [hits[active].range] : [])));
    }
  }
  /* keep: the page was redrawn under the same query, so stay on the current result */
  function search(keep) {
    const was = active;
    hits = []; active = -1;
    const query = input.value.trim().toLowerCase();
    if (query) {
      // Each block is searched as one stream, so queries can span inline formatting.
      for (const block of PR.$$("#paper > .blk, #paper > .paper-head")) {
        const nodes = [], walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
          acceptNode: (n) => n.parentElement.closest("button, .katex-mathml, .stale-tag, .inline-notes, .lens-panel, script, style") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        });
        let text = "";
        for (let node; (node = walker.nextNode());) { nodes.push({ node, start: text.length }); text += node.data; }
        const lower = text.toLowerCase();
        for (let pos = lower.indexOf(query); pos >= 0; pos = lower.indexOf(query, pos + query.length)) {
          const first = nodes.find((n) => n.start + n.node.length > pos);
          const last = nodes.find((n) => n.start + n.node.length >= pos + query.length);
          if (!first || !last) continue;
          const range = document.createRange();
          range.setStart(first.node, pos - first.start); range.setEnd(last.node, pos + query.length - last.start);
          hits.push({ range, block });
        }
      }
    }
    if (keep) active = Math.min(was, hits.length - 1);
    paint();
  }
  function move(step) {
    if (!hits.length) return;
    active = active < 0 ? (step < 0 ? hits.length - 1 : 0) : (active + step + hits.length) % hits.length;
    const hit = hits[active];
    if (!hit.range.getClientRects().length && PR.readingView() !== "both") PR.setView("both");
    PR.$$("#paper .flash").forEach((el) => el.classList.remove("flash"));
    // Stepping through results is one trip: "back" returns to where the search started
    if (PR.jumpTo(hit.block.id, { noFlash: true, instant: true, noBack: remembered })) remembered = true;
    // The match can be off screen in a long paragraph, or be pushed away while blocks near the view get their real height, so watch a few frames
    const settle = (left) => requestAnimationFrame(() => {
      if (hits[active] !== hit || panel.hidden) return;
      const box = hit.range.getBoundingClientRect(), bar = (PR.$("#bar") || {}).offsetHeight || 0;
      if (box.height && (box.top < bar + 8 || box.bottom > innerHeight - 60)) PR.centerOn(hit.range, true);
      if (left > 1) settle(left - 1);
    });
    settle(10);
    paint();
  }
  function close() {
    panel.hidden = true;
    if (window.CSS && CSS.highlights) { CSS.highlights.delete("reader-find"); CSS.highlights.delete("reader-find-active"); }
    if (returnFocus?.isConnected) returnFocus.focus();
    else input.blur();
  }
  function open() {
    if (panel.hidden) { returnFocus = document.activeElement; remembered = false; }
    panel.hidden = false; search(); input.focus(); input.select();
  }
  const typed = () => { search(); move(1); };
  input.oninput = (e) => { if (!e.isComposing) typed(); };
  input.oncompositionend = typed;
  panel.querySelector("[data-prev]").onclick = () => move(-1);
  panel.querySelector("[data-next]").onclick = () => move(1);
  panel.querySelector("[data-close]").onclick = close;
  document.addEventListener("keydown", (e) => {
    if (e.isComposing) return;  // Enter and Escape belong to the input method
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && !document.querySelector(".dialog-backdrop.open")) { e.preventDefault(); open(); }
    else if (!panel.hidden && (e.key === "Escape" || (e.key === "Enter" && panel.contains(e.target)))) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.key === "Escape") close(); else move(e.shiftKey ? -1 : 1);
    }
  }, true);
  PR.on("rendered", () => { if (!panel.hidden) search(true); });
  PR.on("block-rendered", () => { if (!panel.hidden) search(true); });
})(window.PR);
