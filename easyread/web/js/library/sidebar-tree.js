/* 側欄的分類樹，像編輯器的資源管理器：展開一個分類，先列子分類，再列直接放在裡面的論文（葉子行）。
   - 每行左邊一個固定寬度的箭頭槽，沒有子項的行也留空槽，同級的圖示、文字左邊對齊；每深一級縮排一格（categories.css）。
   - 論文行：單擊在主列表裡選中並顯示詳情，雙擊開啟閱讀，右鍵和“⋯”用主列表同一套選單（PR.rowMenu），也能拖到別的分類上。
   - 一個分類裡論文很多時先顯示 LIMIT 篇，最後一行“還有 N 篇”，點了顯示全部。
   - 雙擊分類行切換摺疊（單擊還是篩選主列表，點箭頭只摺疊），在 sidebar.js 的單擊裡認第二下。
   要畫哪些行由 cat-tree.js 的 T.rows 定；分類行本身（改名、置頂、徽標）還是 sidebar.js 的 catRow 畫。 */
(function (PR) {
  "use strict";
  const L = PR.lib, T = PR.catTree;
  const LIMIT = 50;
  const full = new Set();  // 點過“還有 N 篇”的分類，這次開啟頁面裡一直顯示全部

  /* 箭頭槽：有子項時放箭頭，沒有時空著佔位 */
  PR.foldSlot = (kids, open) => '<span class="tw' + (kids ? " fold" + (open ? " open" : "") + '" data-fold title="' + PR.t("展開 / 收起") + '">' + PR.icon("chevron", "sm") : '">') + "</span>";
  const lvl = (d) => ' style="--lvl:' + d + '"';
  const more = '<span class="more" data-more title="' + PR.t("更多") + '">' + PR.icon("more", "sm") + "</span>";

  function leafRow(i, d) {
    const t = PR.titles(i);
    const tip = PR.titleText ? PR.titleText(t.main) : t.main;
    return '<div class="srow tree leaf' + (L.selected === i.id ? " sel" : "") + '" data-leaf="' + i.id + '" draggable="true"' + lvl(d) + ' title="' + PR.esc(tip) + '">' + PR.foldSlot(false) + PR.icon("page", "sm") +
      '<span class="t">' + (PR.titleHtml ? PR.titleHtml(t.short) : PR.esc(t.short)) + "</span>" + more + "</div>";
  }
  const moreRow = (c, n, d) => '<div class="srow tree show-all" data-all-in="' + PR.esc(c) + '"' + lvl(d) + ">" + PR.foldSlot(false) + '<span class="t">' + PR.t("還有 {n} 篇", { n }) + "</span></div>";

  /* o.catRow(c, kids, open)、o.addRow(depth)：sidebar.js 給；o.skip(c)：隱藏、置頂的分類不畫；o.addUnder：正在它下面新建子分類，先展開 */
  PR.sideTreeHtml = function (cats, o) {
    const byTitle = (a, b) => PR.titles(a).short.localeCompare(PR.titles(b).short, PR.lang);
    const items = L.items.filter((i) => !i.archived && (i.tags || []).length).sort(byTitle);
    const rows = T.rows(cats, items, { open: (c) => L.isOpen(c) || o.addUnder === c, skip: o.skip, limit: LIMIT, full: (c) => full.has(c) });
    return rows.map((r) => {
      if (r.type === "paper") return leafRow(r.item, r.depth);
      if (r.type === "more") return moreRow(r.cat, r.n, r.depth);
      return o.catRow(r.c, r.kids, r.open) + (o.addUnder === r.c ? o.addRow(r.depth + 1) : "");
    }).join("");
  };

  /* L.select 不重畫側欄，這裡跟著改論文行的選中樣子 */
  PR.markSideLeaf = (id) => PR.$$("#side .srow[data-leaf]").forEach((r) => r.classList.toggle("sel", r.dataset.leaf === id));

  const side = PR.$("#side");
  side.addEventListener("click", (e) => {
    const all = e.target.closest("[data-all-in]");
    if (all) { full.add(all.dataset.allIn); return L.render(); }
    const leaf = e.target.closest(".srow[data-leaf]");
    if (!leaf) return;
    const id = leaf.dataset.leaf;
    L.select(id);
    if (e.target.closest("[data-more]")) PR.rowMenu(id, e.target.closest("[data-more]"));
  });
  side.addEventListener("dblclick", (e) => {
    const leaf = e.target.closest(".srow[data-leaf]");
    if (leaf) L.openReader(leaf.dataset.leaf);
  });
  side.addEventListener("contextmenu", (e) => {
    const leaf = e.target.closest(".srow[data-leaf]");
    if (!leaf) return;
    e.preventDefault();
    L.select(leaf.dataset.leaf);
    PR.rowMenu(leaf.dataset.leaf, { x: e.clientX, y: e.clientY });
  });
})(window.PR);
