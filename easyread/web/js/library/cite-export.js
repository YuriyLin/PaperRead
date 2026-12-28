/* 匯出引用：匯出哪些論文由批次操作（batch.js）或側欄分類決定；這裡選格式、選順序（作者 / 年份 / 自己拖）、預覽、複製。 */
(function (PR) {
  "use strict";
  const L = PR.lib, dlg = PR.$("#citeExportDlg");
  const styles = [["gb", "GB/T 7714"], ["apa", "APA"], ["abnt", "ABNT"], ["bibtex", "BibTeX"], ["zotero", "Zotero RDF"]];
  const defaultStyle = () => (PR.lang === "pt-BR" ? "abnt" : "gb");
  // 學位論文多用順序編碼制：按正文裡第一次引用的先後編號，所以要能自己排
  const ORDERS = [["author", PR.t("按作者")], ["year", PR.t("按年份")], ["custom", PR.t("自己排（拖曳）")]];
  let items = [], style = "gb", order = "author", title = "", previousFocus = null, dragging = -1;
  const $ = (selector) => PR.$(selector, dlg);
  const close = () => { dlg.classList.remove("open"); if (previousFocus && previousFocus.isConnected) previousFocus.focus(); };

  function sortItems() {
    if (order === "author") items = PR.citeSort(items, style === "bibtex" ? "apa" : style);
    if (order === "year") items = items.slice().sort((a, b) => String(a.year || "9999").localeCompare(String(b.year || "9999")) || PR.citeSort([a, b], "apa").indexOf(a) * 2 - 1);
  }

  function preview() {
    $("textarea").value = PR.citeBatch(items, style, "keep");
    $("[data-copy]").disabled = $("[data-save]").disabled = !items.length;
    $(".cite-note").textContent = style === "zotero"
      ? PR.t("儲存為 .rdf 檔案，再到 Zotero 的「檔案 → 匯入」中選擇它，保留預印本類型、倉庫編號和 DOI。")
      : style === "bibtex" ? PR.t("BibTeX 可用於 LaTeX / Overleaf；匯入 Zotero 並保留預印本類型時，請選 Zotero RDF。")
      : PR.t("引用由論文資訊按格式規則產生，不經過 AI。提交前請核對作者、年份和出處。");
  }

  function renderRows() {
    $(".cite-items").innerHTML = items.map((i, index) => {
      const missing = PR.citeMissing(i, style);
      return '<div class="cite-row" draggable="true" data-row="' + index + '"><span class="cite-grip" title="' + PR.t("拖曳調整順序") + '">⋮⋮</span>' +
        '<span class="cite-t">' + PR.esc(i.title_en || i.title_zh || PR.t("（未命名）")) + "</span>" +
        (missing.length ? '<span class="hint">' + PR.esc(PR.t("缺{fields}", { fields: missing.join(PR.t("、")) })) + '</span><button class="linkish" data-edit="' + index + '">' + PR.t("前往補齊") + "</button>" : "") + "</div>";
    }).join("") || '<p class="hint">' + PR.t("沒有符合條件的論文") + "</p>";
    preview();
  }

  const select = (attr, list, cur) => '<select class="input" ' + attr + ">" + list.map(([k, name]) => '<option value="' + PR.esc(k) + '"' + (k === cur ? " selected" : "") + ">" + PR.esc(name) + "</option>").join("") + "</select>";

  PR.openCiteExport = function (papers, fromTitle, preferredStyle) {
    items = papers.slice(); title = fromTitle;
    const fallback = defaultStyle();
    const saved = preferredStyle || PR.ls.get("easyread-cite-style", fallback);
    style = styles.some(([key]) => key === saved) ? saved : fallback;
    const savedOrder = PR.ls.get("easyread-cite-order", "author");
    order = ORDERS.some(([key]) => key === savedOrder) ? savedOrder : "author";
    sortItems();
    previousFocus = document.activeElement;
    $(".dialog").innerHTML = '<h2 id="citeExportTitle">' + PR.esc(PR.t("匯出引用 · {title}（{n} 篇）", { title, n: items.length })) + "</h2>" +
      '<div class="cite-bar"><div class="seg">' + styles.map(([key, name]) => '<button data-style="' + key + '" class="' + (key === style ? "on" : "") + '" aria-pressed="' + (key === style) + '">' + name + "</button>").join("") + "</div>" +
      '<label class="cite-pick"><span>' + PR.t("順序") + "</span>" + select("data-order", ORDERS, order) + "</label></div>" +
      '<div class="cite-items"></div>' +
      '<label class="field"><span>' + PR.t("預覽") + '</span><textarea class="input cite-preview" rows="9" readonly spellcheck="false"></textarea></label>' +
      '<div class="actions"><button class="btn accent" data-copy>' + PR.t("複製") + '</button><button class="btn line" data-save>' + PR.t("儲存為檔案") + '</button><button class="btn" data-close>' + PR.t("關閉") + '</button></div><p class="hint cite-note">' +
      PR.t("引用由論文資訊按格式規則產生，不經過 AI。提交前請核對作者、年份和出處。") + "</p>";
    renderRows(); dlg.classList.add("open"); $("[data-style='" + style + "']").focus();
  };

  function saveFile() {
    const date = new Date(), pad = (n) => String(n).padStart(2, "0");
    const day = date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
    const name = String(title || "references").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 80).replace(/[. ]+$/, "") || "references";
    const url = URL.createObjectURL(new Blob([$("textarea").value], { type: style === "zotero" ? "application/rdf+xml;charset=utf-8" : "text/plain;charset=utf-8" }));
    const link = PR.el("a", { href: url, download: name + "-" + day + (style === "zotero" ? ".rdf" : style === "bibtex" ? ".bib" : ".txt") });
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function setOrder(next) {
    order = next; PR.ls.set("easyread-cite-order", order);
    const sel = $("[data-order]");
    if (sel && sel.value !== order) sel.value = order;
  }

  /* 拖一行到另一行的位置：順序自動切到「自己排」 */
  PR.citeMove = function (from, to) {
    if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return;
    const [moved] = items.splice(from, 1);
    items.splice(to, 0, moved);
    setOrder("custom"); renderRows();
  };
  dlg.addEventListener("dragstart", (e) => { const row = e.target.closest && e.target.closest("[data-row]"); if (row) { dragging = Number(row.dataset.row); row.classList.add("dragging"); } });
  dlg.addEventListener("dragover", (e) => { if (dragging >= 0 && e.target.closest && e.target.closest("[data-row]")) e.preventDefault(); });
  dlg.addEventListener("drop", (e) => {
    const row = e.target.closest && e.target.closest("[data-row]");
    if (dragging < 0 || !row) return;
    e.preventDefault(); PR.citeMove(dragging, Number(row.dataset.row)); dragging = -1;
  });
  dlg.addEventListener("dragend", () => { dragging = -1; PR.$$(".cite-row.dragging", dlg).forEach((r) => r.classList.remove("dragging")); });

  dlg.addEventListener("change", (e) => {
    if ((e.target.dataset || {}).order === undefined) return;
    setOrder(e.target.value); sortItems(); renderRows();
  });
  dlg.addEventListener("click", async (e) => {
    if (e.target === dlg || e.target.closest("[data-close]")) return close();
    const format = e.target.closest("[data-style]"), edit = e.target.closest("[data-edit]");
    if (format) {
      style = format.dataset.style; PR.ls.set("easyread-cite-style", style);
      PR.$$("[data-style]", dlg).forEach((b) => { b.classList.toggle("on", b === format); b.setAttribute("aria-pressed", String(b === format)); });
      sortItems(); renderRows();
    }
    if (edit) { close(); if (L.endPick) L.endPick(); L.select(items[Number(edit.dataset.edit)].id); }
    if (e.target.closest("[data-save]") && items.length) saveFile();
    if (e.target.closest("[data-copy]") && items.length) {
      try { await navigator.clipboard.writeText($("textarea").value); PR.toast(PR.t("已複製引用")); }
      catch (error) { $("textarea").focus(); $("textarea").select(); PR.toast(PR.t("無法複製，請手動選取文字。")); }
    }
  });
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key !== "Tab") return;
    const buttons = PR.$$("button:not(:disabled), textarea, select", dlg), first = buttons[0], last = buttons[buttons.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
})(window.PR);
