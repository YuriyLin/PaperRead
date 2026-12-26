/* 文獻庫左側欄，學 Claude / ChatGPT 的側欄：
   - 置頂：單篇論文和分類都能置頂，放最上面。
   - 分類：「全部」固定；在讀 / 未讀 / 已讀 / 星標是內建分類，可以隱藏；自己建的分類可以改名、刪除，可以建子分類、移到別的分類下、摺疊。
     分類的增刪改在 categories.js，層級的規則在 cat-tree.js；分類樹（展開後列出裡面的論文）在 sidebar-tree.js。
     點「＋」新增；右鍵或「⋯」開啟選單；把論文拖到分類上就放進去（拖到在讀 / 未讀 / 已讀是改狀態，拖到星標是加星標）。一篇論文可以在好幾個分類裡（存在論文的 tags 裡）。
   - 最近閱讀：預設 5 篇，展開最多 10 篇；顯示短標題。置頂了的論文、分類只出現在「置頂」裡，不在下面重複。
   - 側欄右邊緣可以拖曳調寬度。
   側欄的設定（自建分類的順序、隱藏、置頂）存在 prefs.json 的 library 裡。 */
(function (PR) {
  "use strict";
  const L = PR.lib;
  const ALL = ["all", PR.t("全部"), "book", (i) => !i.archived];
  const STARRED = ["starred", PR.t("星標"), "star", (i) => !i.archived && i.starred];
  const DEFAULT_STATUS = [
    { id: "unread", label: PR.t("待閱讀") }, { id: "reading", label: PR.t("閱讀中") }, { id: "organizing", label: PR.t("待整理") },
    { id: "done", label: PR.t("已完成") },
  ];
  let BUILTIN = [ALL].concat(DEFAULT_STATUS.map((s) => [s.id, s.label, s.id === "done" ? "check" : "book", (i) => !i.archived && (i.status || "unread") === s.id]), [STARRED]);
  const AUTO = [  // 有內容時才出現，不用管理
    ["questions", PR.t("有待回答的問題"), "question", (i) => !i.archived && i.open_questions > 0],
    ["translating", PR.t("翻譯中"), "sparkle", (i) => !i.archived && i.job && ["queued", "running"].includes(i.job.state) && i.job.type !== "prepare"],  // 只准備原頁（匯入不翻譯、Zotero 遷移）不算
  ];
  const ARCHIVED = ["archived", PR.t("已封存"), "archive", (i) => Boolean(i.archived)];
  L.VIEWS = BUILTIN.concat(AUTO, [ARCHIVED]);
  L.updateStatusViews = function (statuses) {
    const states = (statuses && statuses.length ? statuses : DEFAULT_STATUS).filter((s) => s.id !== "paused");
    BUILTIN = [ALL].concat(states.map((s) => [s.id, PR.t(s.label), s.id === "done" ? "check" : "book", (i) => !i.archived && (i.status || "unread") === s.id]), [STARRED]);
    L.VIEWS = BUILTIN.concat(AUTO, [ARCHIVED]);
  };
  const statusMap = () => Object.fromEntries((L.statuses && L.statuses.length ? L.statuses : DEFAULT_STATUS).map((s) => [s.id, PR.t(s.label)]));
  const RECENT_SHORT = 5, RECENT_MAX = 10;
  const ui = { adding: false, addUnder: "", renaming: null, recentOpen: false };
  const T = PR.catTree || {
    depth: () => 0,
    leaf: (c) => c,
    label: (c) => c,
    under: () => false,
    parent: () => "",
    children: () => [],
    MAX_NAME: 30,
    MAX_PATH: 120,
  };
  const isPinned = L.isPinned || ((key) => (L.side && L.side.pinned ? L.side.pinned : []).includes(key));
  const foldSlot = (kids, open) => (PR.foldSlot ? PR.foldSlot(kids, open) : '<span class="fold-slot"></span>');

  /* ---------- 畫面 ---------- */
  const count = (fn) => L.items.filter(fn).length;
  const more = '<span class="more" data-more title="' + PR.t("更多") + '">' + PR.icon("more", "sm") + "</span>";
  /* 「分類」這一組的行（內建分類和自建分類樹）左邊都留箭頭槽，圖示對齊；置頂、最近閱讀不留 */
  function viewRow(v, pinnedRow) {
    const [k, label, icon, fn] = v;
    const statusAttr = (L.statuses || []).some((s) => s.id === k) ? " data-status-view" : "";
    return '<div class="srow' + (pinnedRow ? "" : " tree") + (L.view === k && !L.tag ? " on" : "") + '" data-view="' + k + '"' + statusAttr + (pinnedRow ? " data-pinrow" : "") + ">" + (pinnedRow ? "" : foldSlot(false)) + PR.icon(icon, "sm") + "<span class=\"t\">" + label +
      '</span><span class="n">' + count(fn) + "</span>" + (k === "all" && !pinnedRow ? "" : more) + "</div>";
  }
  const lvl = (d) => (d ? ' style="--lvl:' + d + '"' : "");
  function catRow(c, pinnedRow, kids, open) {
    const d = pinnedRow ? 0 : T.depth(c);
    const slot = pinnedRow ? "" : foldSlot(kids, open), tree = pinnedRow ? "" : " tree";
    if (ui.renaming === c && !pinnedRow) return '<div class="srow tree editing"' + lvl(d) + ">" + slot + PR.icon("folder", "sm") + '<input class="side-input" data-rename="' + PR.esc(c) + '" value="' + PR.esc(T.leaf(c)) + '" maxlength="' + T.MAX_NAME + '"></div>';
    return '<div class="srow' + tree + (L.tag === c ? " on" : "") + '" data-cat="' + PR.esc(c) + '"' + (pinnedRow ? " data-pinrow" : "") + lvl(d) + ' title="' + PR.esc(T.label(c)) + '">' + slot + PR.icon("folder", "sm") +
      '<span class="t">' + PR.esc(pinnedRow ? T.label(c) : T.leaf(c)) + '</span><span class="n">' + count((i) => !i.archived && L.inCat(i, c)) + "</span>" + more + "</div>";
  }
  const addRow = (d) => '<div class="srow tree editing"' + lvl(d) + ">" + foldSlot(false) + PR.icon("folder", "sm") + '<input class="side-input" data-new placeholder="' + (ui.addUnder ? PR.t("子分類名稱，按 Enter") : PR.t("分類名稱，按 Enter")) + '" maxlength="' + T.MAX_PATH + '"></div>';
  /* 自建分類的樹（sidebar-tree.js）：隱藏的分類連同子分類都不畫；置頂的只出現在「置頂」裡 */
  const catTree = (cats) => PR.sideTreeHtml ? PR.sideTreeHtml(cats, {
    catRow: (c, kids, open) => catRow(c, false, kids, open), addRow,
    skip: (c) => isPinned("c:" + c) || ((L.side && L.side.hidden) ? L.side.hidden : []).includes("c:" + c),
    addUnder: ui.adding ? ui.addUnder : null,
  }) : cats.map((c) => catRow(c)).join("");
  /* 側欄放短標題（PR.titles 裡定：翻譯時起的短標題，或主標題冒號前那半句） */
  const shortTitle = (i) => PR.titles(i).short;
  function paperRow(i, pinnedRow) {
    const title = PR.titles(i).main;
    const short = shortTitle(i);
    const tip = PR.titleText ? PR.titleText(title) : title;
    return '<a class="srow paper" href="/read/' + i.id + '" data-paper="' + i.id + '"' + (pinnedRow ? " data-pinrow" : "") + ' title="' + PR.esc(tip) + (i.last_opened ? PR.t("（{time}開啟）", { time: PR.esc(PR.relTime(i.last_opened)) }) : "") + '">' +
      (pinnedRow ? PR.icon("pin", "sm") : "") + '<span class="t">' + (PR.titleHtml ? PR.titleHtml(short) : PR.esc(short)) + "</span>" + (i.progress > 0.02 ? "<em>" + Math.round(i.progress * 100) + "%</em>" : "") + more + "</a>";
  }

  PR.renderSide = function () {
    const box = PR.$("#side");
    if (box.contains(document.activeElement) && document.activeElement.matches(".side-input")) return;  // 正在輸入分類名稱
    const cats = typeof L.cats === "function" ? L.cats() : (L.side && L.side.cats ? L.side.cats : []);
    const pinnedList = (L.side && L.side.pinned) ? L.side.pinned : [];
    const pinned = pinnedList.map((key) => {
      const [t, v] = [key.slice(0, 1), key.slice(2)];
      if (t === "p") { const it = L.byId(v); return it ? paperRow(it, true) : ""; }
      if (t === "c") return cats.includes(v) ? catRow(v, true) : "";
      const view = L.VIEWS.find((x) => x[0] === v);
      return view ? viewRow(view, true) : "";
    }).join("");
    const hiddenList = (L.side && L.side.hidden) ? L.side.hidden : [];
    let h = pinned ? '<h3>' + PR.t("置頂") + '</h3><div class="sgroup">' + pinned + "</div>" : "";
    h += '<h3>' + PR.t("分類") + '<button class="h-add" data-add title="' + PR.t("新增分類") + '">' + PR.icon("plus", "sm") + "</button></h3><div class=\"sgroup\" data-drop-zone>" +
      BUILTIN.filter(([k]) => k === "all" || (!hiddenList.includes(k) && !isPinned("v:" + k))).map((v) => viewRow(v)).join("") +
      AUTO.filter(([k, , , fn]) => count(fn) && !hiddenList.includes(k)).map((v) => viewRow(v)).join("") +
      catTree(cats) +
      (ui.adding && !ui.addUnder ? addRow(0) : "") +
      (!ui.adding ? '<button class="srow tree hint-row" data-add>' + foldSlot(false) + PR.icon("plus", "sm") + '<span class="t">' + (cats.length ? PR.t("新增分類") : PR.t("新增分類，把論文拖進來")) + "</span></button>" : "") + "</div>";
    const recent = L.items.filter((i) => !i.archived && i.last_opened && !isPinned("p:" + i.id)).sort((a, b) => String(b.last_opened).localeCompare(String(a.last_opened)));
    if (recent.length) {
      const shown = recent.slice(0, ui.recentOpen ? RECENT_MAX : RECENT_SHORT);
      h += '<h3>' + PR.t("最近閱讀") + '</h3><div class="sgroup">' + shown.map((i) => paperRow(i)).join("") +
        (recent.length > RECENT_SHORT ? '<button class="srow toggle-more" data-recent>' + (ui.recentOpen ? PR.t("收合") : PR.t("展開更多（{n}）", { n: Math.min(recent.length, RECENT_MAX) - RECENT_SHORT })) + "</button>" : "") + "</div>";
    }
    h += '<div class="sgroup side-archive"><div class="srow' + (L.view === "archived" && !L.tag ? " on" : "") + '" data-view="archived">' + PR.icon("archive", "sm") +
      '<span class="t">' + PR.t("已封存") + '</span><span class="n">' + count((i) => i.archived) + "</span>" + more + "</div></div>";
    if (L.trashCount) h += '<div class="sgroup side-trash"><button class="srow" data-trash>' + PR.icon("trash", "sm") + '<span class="t">' + PR.t("回收桶") + '</span><span class="n">' + L.trashCount + "</span></button></div>";
    box.innerHTML = h;
    const inp = PR.$(".side-input", box);
    if (inp) { inp.focus(); inp.select(); }
  };

  /* ---------- 選單 ---------- */
  const startAdd = (under, paper) => { ui.adding = paper || true; ui.addUnder = under || ""; L.render(); };
  /* 移到…：放到哪個分類下面（不能是自己或自己的子分類，也不用是現在的父分類），或者移到最外層 */
  const moveTargets = (c) => (typeof L.cats === "function" ? L.cats() : (L.side && L.side.cats ? L.side.cats : [])).filter((x) => !T.under(x, c) && x !== T.parent(c));
  function moveMenu(c, where) {
    PR.menu(where, (T.parent(c) ? [{ label: PR.t("移至最外層"), icon: "folder", fn: () => L.moveCatTo(c, "") }, "-"] : [])
      .concat(moveTargets(c).map((x) => ({ label: "　".repeat(T.depth(x)) + T.leaf(x), icon: "folder", fn: () => L.moveCatTo(c, x) }))));
  }
  function rowMenu(row, where) {
    if (row.dataset.view) {
      const k = row.dataset.view, key = "v:" + k;
      const items = [{ label: isPinned(key) ? PR.t("取消置頂") : PR.t("置頂"), icon: "pin", fn: () => L.togglePin(key) }];
      if (k !== "all" && k !== "archived") items.push({ label: PR.t("在側欄隱藏"), icon: "x", fn: () => { L.setHidden(k, true); PR.toast(PR.t("已隱藏「{name}」，可以在 設定 → 側欄 裡再開啟", { name: row.textContent.trim().replace(/\d+$/, "") })); } });
      return PR.menu(where, items);
    }
    if (row.dataset.cat) {
      const c = row.dataset.cat, key = "c:" + c;
      const sibs = T.children(L.cats(), T.parent(c)), i = sibs.indexOf(c);
      return PR.menu(where, [
        { label: isPinned(key) ? PR.t("取消置頂") : PR.t("置頂"), icon: "pin", fn: () => L.togglePin(key) },
        { label: PR.t("新增子分類"), icon: "plus", fn: () => startAdd(c) },
        { label: PR.t("改名"), icon: "edit", fn: () => { ui.renaming = c; L.render(); } },
        { label: PR.t("移至…"), icon: "folder", disabled: !T.parent(c) && !moveTargets(c).length, fn: () => moveMenu(c, where) },
        { label: PR.t("上移"), disabled: i <= 0, fn: () => L.moveCat(c, -1) },
        { label: PR.t("下移"), disabled: i < 0 || i >= sibs.length - 1, fn: () => L.moveCat(c, 1) },
        { label: PR.t("在側欄隱藏"), icon: "x", fn: () => { L.setHidden("c:" + c, true); PR.toast(PR.t("已隱藏「{name}」，可以在 設定 → 側欄 裡再開啟", { name: PR.esc(T.label(c)) })); } },
        "-",
        { label: PR.t("批次操作這個分類的論文"), icon: "check", fn: () => { L.tag = c; L.view = "all"; L.startPick(L.filtered().map((paper) => paper.id)); } },
        { label: PR.t("匯出這個分類的引用"), icon: "copy", fn: () => PR.openCiteExport(L.items.filter((paper) => !paper.archived && L.inCat(paper, c)), T.leaf(c)) },
        { label: PR.t("刪除分類"), icon: "trash", fn: () => L.deleteCat(c) },
      ]);
    }
    if (row.dataset.paper) {
      const id = row.dataset.paper, key = "p:" + id;
      return PR.menu(where, [
        { label: PR.t("開啟閱讀"), icon: "book", fn: () => L.openReader(id) },
        { label: isPinned(key) ? PR.t("取消置頂") : PR.t("置頂"), icon: "pin", fn: () => L.togglePin(key) },
        { label: PR.t("檢視詳情"), icon: "note", fn: () => L.select(id) },
      ]);
    }
  }
  /* 論文行（清單裡、詳情裡）用的「放進分類」選單項：子分類縮排 */
  L.catMenuItems = function (id) {
    const it = L.byId(id);
    return L.cats().map((c) => ({ label: ((it.tags || []).includes(c) ? "✓ " : "　 ") + "　".repeat(T.depth(c)) + T.leaf(c), icon: "folder", fn: () => L.toggleInCat(id, c) }))
      .concat({ label: PR.t("新增分類並放進去…"), icon: "plus", fn: () => startAdd("", id) });
  };

  /* ---------- 事件 ---------- */
  const side = PR.$("#side");
  side.addEventListener("click", (e) => {
    if (e.target.closest(".side-input")) return;
    const m = e.target.closest("[data-more]");
    const row = e.target.closest(".srow");
    if (row && (row.dataset.leaf || row.dataset.allIn)) return;  // 樹裡的論文行、「還有 N 篇」歸 sidebar-tree.js
    if (m && row) { e.preventDefault(); e.stopPropagation(); return rowMenu(row, m); }
    if (e.target.closest("[data-fold]") && row) return L.toggleFold(row.dataset.cat);
    if (e.target.closest("[data-add]")) return startAdd("");
    if (e.target.closest("[data-recent]")) { ui.recentOpen = !ui.recentOpen; return L.render(); }
    if (!row) return;
    if (row.dataset.view) { L.view = row.dataset.view; L.tag = null; L.render(); }
    else if (row.dataset.cat) {
      L.tag = L.tag === row.dataset.cat ? null : row.dataset.cat; L.view = "all";
      // 按兩下（第二下）：篩選回到按兩下前，切換摺疊。第一下已經重畫了側欄，dblclick 落不到原來的行上，所以按 click 的 detail 認
      if (e.detail === 2 && row.querySelector("[data-fold]")) return L.toggleFold(row.dataset.cat);
      L.render();
    }
    // 論文行是連結，直接開啟
  });
  side.addEventListener("contextmenu", (e) => {
    const row = e.target.closest(".srow[data-view], .srow[data-cat], .srow[data-paper]");
    if (!row) return;
    e.preventDefault();
    rowMenu(row, { x: e.clientX, y: e.clientY });
  });
  function commitInput(inp, cancel) {
    if (inp.dataset.done) return;
    inp.dataset.done = "1";
    inp.blur();  // 輸入框還有焦點時側欄不重畫（見 renderSide），先讓它失焦，按 Enter 後新分類才會馬上出現
    const val = inp.value;
    const forPaper = ui.adding === true ? null : ui.adding, under = ui.addUnder;
    if (inp.dataset.new !== undefined) { ui.adding = false; ui.addUnder = ""; if (!cancel) L.addCat(val, forPaper, under); else L.render(); }
    else {  // 改名只改這一級的名字，父分類不變
      const from = inp.dataset.rename, parent = T.parent(from);
      ui.renaming = null;
      if (!cancel && val.trim()) L.renameCat(from, (parent ? parent + T.SEP : "") + val.replace(/\//g, " ")); else L.render();
    }
  }
  side.addEventListener("keydown", (e) => {
    const inp = e.target.closest(".side-input");
    if (!inp) return;
    if (e.key === "Enter") { e.preventDefault(); commitInput(inp); }
    if (e.key === "Escape") { e.preventDefault(); commitInput(inp, true); }
    e.stopPropagation();
  });
  side.addEventListener("focusout", (e) => { const inp = e.target.closest(".side-input"); if (inp && inp.isConnected) setTimeout(() => inp.isConnected && commitInput(inp), 0); });

  /* 側欄寬度：右邊緣拖曳，記在本機 */
  const lib = PR.$(".lib");
  const setW = (w) => lib.style.setProperty("--side-w", Math.max(180, Math.min(420, w)) + "px");
  setW(PR.ls.get("easyread-side-w", 248));
  const grip = PR.el("div", { class: "side-grip", title: PR.t("拖曳調整側欄寬度（按兩下還原）") });
  lib.appendChild(grip);
  grip.addEventListener("mousedown", (e) => {
    e.preventDefault();
    document.body.classList.add("resizing");
    const move = (ev) => setW(ev.clientX);
    const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); document.body.classList.remove("resizing"); PR.ls.set("easyread-side-w", parseInt(lib.style.getPropertyValue("--side-w"), 10)); };
    document.addEventListener("mousemove", move); document.addEventListener("mouseup", up);
  });
  grip.addEventListener("dblclick", () => { setW(248); PR.ls.set("easyread-side-w", 248); });

  /* 把論文從清單拖到側欄的分類上 */
  let dragId = null;
  document.addEventListener("dragstart", (e) => { const r = e.target.closest && e.target.closest(".row[data-id], .srow[data-leaf]"); if (r) { dragId = r.dataset.id || r.dataset.leaf; e.dataTransfer.setData("text/plain", dragId); e.dataTransfer.effectAllowed = "copy"; side.classList.add("dragging"); } });
  document.addEventListener("dragend", () => { dragId = null; side.classList.remove("dragging"); PR.$$(".srow.drop", side).forEach((x) => x.classList.remove("drop")); });
  /* 能放的地方：自建分類、在讀 / 未讀 / 已讀（改狀態）、星標、已封存、「新增分類」 */
  const STATUS = statusMap;
  const dropTarget = (e) => dragId && e.target.closest(".srow[data-cat], .srow[data-view='starred'], .srow[data-status-view], .srow[data-view='archived'], .srow[data-add]");
  side.addEventListener("dragover", (e) => {
    const row = dropTarget(e);
    PR.$$(".srow.drop", side).forEach((x) => x !== row && x.classList.remove("drop"));
    if (!row) return;
    e.preventDefault(); row.classList.add("drop");
  });
  side.addEventListener("drop", (e) => {
    const row = dropTarget(e);
    if (!row) return;
    e.preventDefault();
    if (row.dataset.add !== undefined) { side.classList.remove("dragging"); return startAdd("", L.picking && L.picked.has(dragId) ? Array.from(L.picked) : dragId); }  // 拖到「新增分類」：建一個，把這篇放進去
    side.classList.remove("dragging"); row.classList.remove("drop");
    // 多選時拖的是勾著的一篇，就把勾著的全部一起放過去
    const its = (L.picking && L.picked.has(dragId) ? Array.from(L.picked) : [dragId]).map(L.byId).filter(Boolean);
    const v = row.dataset.view, c = row.dataset.cat, n = its.length;
    if (v === "archived") {
      const toArchive = its.filter((i) => !i.archived);
      if (toArchive.length) {
        L.patchMany(toArchive.map((i) => [i.id, { archived: true }]));
        PR.toast(n > 1 ? PR.t("{n} 篇已封存", { n }) : PR.t("已封存"));
      } else {
        PR.toast(PR.t("已經在封存區了"));
      }
    }
    else if (v === "starred") { L.patchMany(its.filter((i) => !i.starred).map((i) => [i.id, { starred: true }])); PR.toast(n > 1 ? PR.t("{n} 篇已加星標", { n }) : PR.t("已加星標")); }
    else if (STATUS()[v]) { L.patchMany(its.map((i) => [i.id, { status: v, archived: false }])); PR.toast(n > 1 ? PR.t("{n} 篇已標為{status}", { n, status: STATUS()[v] }) : PR.t("已標為{status}", { status: STATUS()[v] })); }
    else {
      const add = its.filter((i) => !(i.tags || []).includes(c));
      const name = PR.esc(T.label(c));
      if (add.length) { L.patchMany(add.map((i) => [i.id, { tags: (i.tags || []).concat(c), archived: false }])); PR.toast(n > 1 ? PR.t("已把 {n} 篇放進「{name}」", { n, name }) : PR.t("已放進「{name}」", { name })); }
      else PR.toast(PR.t("已經在「{name}」裡了", { name }));
    }
  });
})(window.PR);
