/* 自建分類的資料操作：新建、改名 / 移動、刪除、排序、放進 / 拿出論文，以及側欄設定（順序、隱藏、置頂、摺疊）。
   摺疊：expanded 裡的分類是展開的，其餘預設收起；collapsed 是舊版記下的“收起”，一起維護，舊版開啟也對得上。
   分類可以有層級：名字就是路徑“父/子”（見 cat-tree.js）。改名或移動父分類時，子分類和論文上的路徑一起改。
   側欄設定存在 prefs.json 的 library 裡，本機再存一份，開啟時先用本機的不閃。 */
(function (PR) {
  "use strict";
  const L = PR.lib, T = PR.catTree;

  L.side = Object.assign({ cats: [], hidden: [], pinned: [], collapsed: [], expanded: [] }, PR.ls.get("easyread-lib-side", {}));
  const fixLists = () => ["collapsed", "expanded"].forEach((k) => { if (!Array.isArray(L.side[k])) L.side[k] = []; });
  fixLists();
  L.saveSide = function () {
    PR.ls.set("easyread-lib-side", L.side);
    PR.savePrefs("library", { cats: L.side.cats, hidden: L.side.hidden, pinned: L.side.pinned, collapsed: L.side.collapsed, expanded: L.side.expanded });
  };
  L.useServerSide = (p) => { if (p && p.library) { Object.assign(L.side, p.library); fixLists(); PR.ls.set("easyread-lib-side", L.side); L.render(); } };

  /* 全部自建分類，按樹的順序：設定裡記下的順序 + 論文上已有但沒記下的（舊版的標籤、匯入帶來的），祖先自動補上 */
  L.cats = function () {
    const out = L.side.cats.slice();
    L.items.forEach((i) => (i.tags || []).forEach((t) => { if (!out.includes(t)) out.push(t); }));
    return T.ordered(out);
  };
  L.inCat = (i, c) => (i.tags || []).some((t) => T.under(t, c));  // 在 c 或它的子分類裡
  L.isPinned = (key) => L.side.pinned.includes(key);
  L.togglePin = (key) => {
    L.side.pinned = L.isPinned(key) ? L.side.pinned.filter((k) => k !== key) : [key].concat(L.side.pinned);
    L.saveSide(); L.render();
  };

  async function patchMany(changes) {  // [[id, {欄位}]]：先改介面，再逐個存（批次操作 batch.js 也用）
    changes.forEach(([id, f]) => Object.assign(L.byId(id) || {}, f));
    L.render();
    for (const [id, f] of changes) await PR.api("/api/p/" + id + "/item", { method: "POST", body: f }).catch((e) => PR.toast(PR.t("儲存失敗：{msg}", { msg: PR.esc(e.message) })));
    L.load();
  }
  L.patchMany = patchMany;

  /* parent：建成哪個分類的子分類；name 裡自己帶“/”也會建成多級 */
  L.addCat = function (name, paperId, parent) {
    name = T.clean((parent ? parent + T.SEP : "") + (name || ""));
    if (!name || name === parent) return L.render();
    if (!L.cats().includes(name)) L.side.cats = L.cats().concat(name);
    if (parent) L.openTo(parent);  // 展開到能看見新分類
    L.saveSide();
    const add = [].concat(paperId || []).map(L.byId).filter((it) => it && !(it.tags || []).includes(name));  // 一篇的 id，或多選拖過來的一組
    if (add.length) return patchMany(add.map((it) => [it.id, { tags: (it.tags || []).concat(name) }]));
    L.render();
  };

  /* 改名和移動是一回事：from 這棵子樹整體換成 to（完整路徑） */
  L.renameCat = function (from, to) {
    to = T.clean(to);
    if (!to || to === from) return L.render();
    if (T.under(to, from)) { PR.toast(PR.t("不能把分類放進它自己的子分類裡")); return L.render(); }
    if (L.cats().includes(to)) { PR.toast(PR.t("已經有叫“{name}”的分類", { name: PR.esc(T.label(to)) })); return L.render(); }
    const mv = (c) => T.move(c, from, to);
    const mvKey = (k) => (k.startsWith("c:") ? "c:" + mv(k.slice(2)) : k);
    L.side.cats = L.cats().map(mv);
    L.side.pinned = L.side.pinned.map(mvKey);
    L.side.hidden = L.side.hidden.map(mvKey);
    L.side.collapsed = L.side.collapsed.map(mv);
    L.side.expanded = L.side.expanded.map(mv);
    if (L.tag && T.under(L.tag, from)) L.tag = mv(L.tag);
    L.saveSide();
    patchMany(L.items.filter((i) => L.inCat(i, from)).map((i) => [i.id, { tags: Array.from(new Set(i.tags.map(mv))) }]));
  };
  L.moveCatTo = (c, parent) => L.renameCat(c, (parent ? parent + T.SEP : "") + T.leaf(c));

  L.deleteCat = async function (name, at) {
    const n = L.items.filter((i) => !i.archived && L.inCat(i, name)).length;
    const subs = L.cats().filter((c) => c !== name && T.under(c, name)).length;
    const body = (subs ? PR.t("它下面的 {n} 個子分類也會一起刪掉。", { n: subs }) : "") + (n ? PR.t("裡面的 {n} 篇論文不會刪，只是不再屬於這個分類。", { n }) : "");
    if (!(await PR.confirm({ title: PR.t("刪除分類“{name}”？", { name: T.label(name) }), body, ok: PR.t("刪除"), danger: true, at }))) return;
    const gone = (c) => T.under(c, name);
    const goneKey = (k) => k.startsWith("c:") && gone(k.slice(2));
    L.side.cats = L.cats().filter((c) => !gone(c));
    L.side.pinned = L.side.pinned.filter((k) => !goneKey(k));
    L.side.hidden = L.side.hidden.filter((k) => !goneKey(k));
    L.side.collapsed = L.side.collapsed.filter((c) => !gone(c));
    L.side.expanded = L.side.expanded.filter((c) => !gone(c));
    if (L.tag && gone(L.tag)) L.tag = null;
    L.saveSide();
    patchMany(L.items.filter((i) => L.inCat(i, name)).map((i) => [i.id, { tags: i.tags.filter((t) => !gone(t)) }]));
  };
  L.toggleInCat = function (id, name) {
    const it = L.byId(id);
    if (!it) return;
    const has = (it.tags || []).includes(name);
    patchMany([[id, { tags: has ? it.tags.filter((t) => t !== name) : (it.tags || []).concat(name) }]]);
  };
  L.setHidden = function (view, hide) {
    L.side.hidden = hide ? Array.from(new Set(L.side.hidden.concat(view))) : L.side.hidden.filter((v) => v !== view);
    if (hide && L.view === view) L.view = "all";
    L.saveSide(); L.render();
  };
  L.moveCat = function (name, d) {  // 在同級裡上移 / 下移，子分類跟著走
    L.side.cats = T.shift(L.cats(), name, d);
    L.saveSide(); L.render();
  };
  L.isOpen = (c) => L.side.expanded.includes(c);
  const setOpen = (c, open) => {
    L.side.expanded = L.side.expanded.filter((x) => x !== c).concat(open ? c : []);
    L.side.collapsed = L.side.collapsed.filter((x) => x !== c).concat(open ? [] : c);
  };
  L.toggleFold = function (c) {
    setOpen(c, !L.isOpen(c));
    L.saveSide(); L.render();
  };
  /* 展開 c 和它的祖先（不存，呼叫的地方自己存） */
  L.openTo = (c) => T.parts(c).forEach((_, k, p) => setOpen(p.slice(0, k + 1).join(T.SEP), true));
})(window.PR);
