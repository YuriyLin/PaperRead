/* 文獻庫批次操作：勾幾篇論文，一次放進分類、移出目前分類、切換在讀 / 未讀 / 已讀、產生速覽、翻譯、匯出引用、移到回收桶。
   進入：點表頭「批次操作」，或點縮圖左上角的小方框，或 Ctrl/⌘ + 點論文，或 Ctrl/⌘ + A 全選。
   多選時：點論文 = 勾上 / 取消；Shift + 點 = 連選一段；Esc 或「完成」退出；勾著的論文可以一起拖到側欄分類上。
   換分類、搜尋時已勾的都留著；表頭的全選框只管目前清單裡看得見的。 */
(function (PR) {
  "use strict";
  const L = PR.lib;
  let anchor = null;  // Shift 連選的起點

  const pickedItems = () => L.items.filter((i) => L.picked.has(i.id));
  const busy = (i) => i.job && ["queued", "running"].includes(i.job.state);

  L.startPick = function (ids) {
    L.picking = true;
    (ids || []).forEach((id) => L.picked.add(id));
    L.select(null); L.render();
  };
  L.endPick = function () {
    L.picking = false; L.picked.clear(); anchor = null;
    L.render();
  };
  function toggle(id, shift) {
    const ids = L.filtered().map((i) => i.id);
    const a = ids.indexOf(anchor), b = ids.indexOf(id);
    if (shift && a >= 0 && b >= 0) ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((x) => L.picked.add(x));
    else if (L.picked.has(id)) L.picked.delete(id);
    else L.picked.add(id);
    anchor = id;
  }

  /* ---------- 表頭 ---------- */
  const head = PR.$(".list-head"), bar = PR.$("#batchBar"), pickBtn = PR.$("#pickBtn");
  pickBtn.innerHTML = PR.icon("check", "sm") + PR.t("批次操作");
  pickBtn.title = PR.t("勾選幾篇論文，一起放進分類、翻譯、匯出引用（Ctrl/⌘ + 點論文也行）");
  const tool = (act, label, icon, title) => '<button class="btn sm line" data-b="' + act + '"' + (title ? ' title="' + PR.esc(title) + '"' : "") + ">" + (icon ? PR.icon(icon, "sm") : "") + label + "</button>";

  PR.renderBatch = function (list) {
    L.picked.forEach((id) => { if (!L.byId(id)) L.picked.delete(id); });  // 刪掉了的不再算
    head.classList.toggle("picking", L.picking);
    PR.$("#list").classList.toggle("picking", L.picking);
    pickBtn.disabled = !list.length;
    if (!L.picking) { bar.innerHTML = ""; return; }
    const n = L.picked.size, shown = list.filter((i) => L.picked.has(i.id)).length, hiddenN = n - shown;
    bar.innerHTML = '<label class="pick-all" title="' + PR.t("全選 / 取消全選目前清單（Ctrl/⌘ + A）") + '"><input type="checkbox" data-b="all"' + (list.length && shown === list.length ? " checked" : "") + ">" +
      "<span>" + (n ? PR.t("已選 {n} 篇", { n }) : PR.t("全選")) + "</span></label>" +
      (hiddenN ? '<span class="pick-hidden" title="' + PR.t("在別的分類或搜尋結果裡勾的，也會一起處理") + '">' + PR.t("（{n} 篇不在目前清單）", { n: hiddenN }) + "</span>" : "") +
      '<span class="grow"></span><div class="batch-tools"' + (n ? "" : " data-empty") + ">" +
      tool("cat", PR.t("加入分類"), "folder") +
      (L.tag || L.view === "starred" ? tool("uncat", PR.t("移出「{name}」", { name: L.tag ? PR.catTree.leaf(L.tag) : PR.t("星標") }), "x") : "") +
      (L.view === "archived" ? tool("unarchive", PR.t("移出封存"), "archive") : tool("archive", PR.t("封存"), "archive")) +
      tool("status", PR.t("切換狀態"), "book") +
      (pickedItems().some(L.looking) ? tool("look-stop", PR.t("停止速覽"), "stop") : tool("look", PR.t("產生速覽"), "eye", PR.t("只讀前 2 頁，先了解每篇在談什麼，再決定要不要翻譯"))) +
      tool("translate", PR.t("翻譯"), "sparkle") +
      (pickedItems().some(L.modelBusy) ? tool("stop", PR.t("停止翻譯"), "stop") : "") +
      tool("compare", PR.t("建立文獻矩陣"), "table", PR.t("用選取的論文建立文獻矩陣，逐篇抽取原文證據")) +
      tool("cite", PR.t("匯出引用"), "copy") +
      tool("trash", "", "trash", PR.t("移到回收桶")) + "</div>" +
      '<button class="btn sm accent" data-b="done">' + PR.t("完成") + "</button>";
    PR.$$(".batch-tools button", bar).forEach((b) => (b.disabled = !n));
    const all = PR.$('[data-b="all"]', bar);
    all.indeterminate = shown > 0 && shown < list.length;
  };

  /* ---------- 批次操作 ---------- */
  function setTags(fn) {
    const changes = pickedItems().map((i) => [i, fn(i.tags || [])]).filter(([i, tags]) => tags.join("\n") !== (i.tags || []).join("\n"));
    if (changes.length) L.patchMany(changes.map(([i, tags]) => [i.id, { tags }]));
    return changes.length;
  }
  function addTo(name) {
    const n = setTags((tags) => (tags.includes(name) ? tags : tags.concat(name)));
    const label = PR.esc(PR.catTree.label(name));
    PR.toast(n ? PR.t("已把 {n} 篇放進「{name}」", { n, name: label }) : PR.t("都已經在「{name}」裡了", { name: label }));
  }
  function removeFrom(name) {
    const n = setTags((tags) => tags.filter((t) => !PR.catTree.under(t, name)));  // 連同它的子分類
    PR.toast(PR.t("已把 {n} 篇移出「{name}」", { n, name: PR.esc(PR.catTree.label(name)) }));
    if (name === L.tag) L.endPick();  // 勾著的都不在目前清單了，留著勾選只會讓人找不著
  }
  async function newCat(then) {
    const name = ((await PR.promptText({ title: PR.t("新增分類"), placeholder: PR.t("分類名稱"), ok: PR.t("建好放進去"), max: 30 })) || "").trim().slice(0, 30);
    if (!name) return;
    L.addCat(name);
    then(name);
  }

  const setFields = (fields, msg) => () => {
    L.patchMany(pickedItems().filter((i) => Object.keys(fields).some((k) => (k === "status" ? i.status || "unread" : !!i[k]) !== fields[k])).map((i) => [i.id, fields]));
    PR.toast(msg);
  };
  /* 加入分類：星標 + 自建分類，只往裡放；已經全在裡面的右邊打 ✓。
     移出只在開啟某個分類（或星標）時出現在表頭，「全部」裡沒有移出。 */
  function catMenu(at) {
    const its = pickedItems(), total = its.length;
    const entry = (label, icon, has, add) => ({ label, icon, kbd: its.every(has) ? "✓" : "", fn: add });
    PR.menu(at, [
      entry(PR.t("星標"), "star", (i) => i.starred, setFields({ starred: true }, PR.t("{n} 篇已加星標", { n: total }))),
      "-",
      ...L.cats().map((c) => entry("　".repeat(PR.catTree.depth(c)) + PR.catTree.leaf(c), "folder", (i) => (i.tags || []).includes(c), () => addTo(c))),
      { label: PR.t("新增分類並放進去…"), icon: "plus", fn: () => newCat(addTo) },
    ]);
  }
  function removeCurrent() {
    if (L.tag) return removeFrom(L.tag);
    setFields({ starred: false }, PR.t("{n} 篇已取消星標", { n: L.picked.size }))();
    L.endPick();
  }
  /* 切換狀態：在讀 / 未讀 / 已讀三選一，全都是這個狀態的打 ✓ */
  function statusMenu(at) {
    const its = pickedItems(), total = its.length;
    const status = (s, label, icon) => ({ label, icon, kbd: its.every((i) => (i.status || "unread") === s) ? "✓" : "", fn: setFields({ status: s }, PR.t("{n} 篇已標為{status}", { n: total, status: label })) });
    PR.menu(at, (L.statuses || [{ id: "unread", label: PR.t("待閱讀") }, { id: "reading", label: PR.t("閱讀中") }, { id: "organizing", label: PR.t("待整理") }, { id: "done", label: PR.t("已完成") }]).filter((s) => s.id !== "paused").map((s) => status(s.id, PR.t(s.label), s.id === "done" ? "check" : "book")));
  }
  async function translateAll(at) {
    if (L.engine === "none") return PR.toast(PR.t("目前未啟用翻譯模型，請至「設定」選擇一個模型。"));
    const its = pickedItems();
    const todo = its.filter((i) => !busy(i) && (i.en_pages || !(i.pages && i.done_pages >= i.pages)));
    const skip = its.length - todo.length;
    if (!todo.length) return PR.toast(PR.t("所選的論文都已譯完或正在翻譯"));
    if (!(await PR.confirm({ title: PR.t("翻譯這 {n} 篇？", { n: todo.length }), body: PR.t("會按順序排隊，只譯還沒譯的頁，消耗模型額度。") + (skip ? PR.t("另有 {n} 篇已譯完或正在翻譯，略過。", { n: skip }) : ""), ok: PR.t("開始翻譯"), at }))) return;
    let failed = 0;
    for (const i of todo) {
      await PR.api("/api/p/" + i.id + "/translate", { method: "POST", body: i.en_pages ? { en: true } : {} }).catch(() => failed++);
    }
    PR.toast(failed ? PR.t("{ok} 篇已排隊，{n} 篇未能排入（可能已有任務）", { ok: todo.length - failed, n: failed }) : PR.t("{n} 篇已排隊翻譯", { n: todo.length }));
    L.load();
  }

  /* Quick looks for papers that are ready but not translated yet: the same ones the details panel offers it for. */
  async function lookAll(at) {
    if (L.engine === "none") return PR.toast(PR.t("目前未啟用翻譯模型，請至「設定」選擇一個模型。"));
    const its = pickedItems();
    const todo = its.filter((i) => i.pages && !i.done_pages && !i.overview && !i.load_error && !busy(i) && !L.looking(i));
    const skip = its.length - todo.length;
    if (!todo.length) return PR.toast(PR.t("所選的論文都已有速覽、已翻譯，或還在準備"));
    if (!(await PR.confirm({ title: PR.t("為這 {n} 篇產生速覽？", { n: todo.length }), body: PR.t("每篇只讀前 2 頁，依序產生，會使用少量模型額度。") + (skip ? PR.t("另有 {n} 篇已有速覽、已翻譯或還在準備，略過。", { n: skip }) : ""), ok: PR.t("產生速覽"), at }))) return;
    let failed = 0;
    for (const i of todo) await PR.api("/api/p/" + i.id + "/overview", { method: "POST", body: {} }).catch(() => failed++);
    PR.toast(failed ? PR.t("{ok} 篇已排隊，{n} 篇未能排入（可能已有任務）", { ok: todo.length - failed, n: failed }) : PR.t("{n} 篇已排隊產生速覽", { n: todo.length }));
    L.load();
  }
  async function stopLooks() {
    let stopped = 0;
    for (const i of pickedItems().filter(L.looking)) {
      const r = await PR.api("/api/p/" + i.id + "/overview-cancel", { method: "POST", body: { job: L.look(i).id } }).catch(() => null);
      if (r && r.cancelled) stopped++;
    }
    PR.toast(PR.t("已停止 {n} 篇速覽，已完成的會保留", { n: stopped }));
    L.load();
  }

  async function trashAll(at) {
    const its = pickedItems();
    if (!(await PR.confirm({ title: PR.t("把 {n} 篇移到回收桶？", { n: its.length }), body: PR.t("隨時可以在左側「回收桶」裡還原。"), ok: PR.t("移到回收桶"), danger: true, at }))) return;
    const names = [];
    let failed = 0;
    for (const i of its) {
      const r = await PR.api("/api/p/" + i.id + "/delete", { method: "POST", body: {} }).catch(() => null);
      if (r && r.trash) names.push(r.trash.split(/[\\/]/).pop()); else if (!r) failed++;
    }
    L.endPick(); await L.load();
    const undo = async () => {
      for (const name of names) await PR.api("/api/trash", { method: "POST", body: { action: "restore", name } }).catch(() => {});
      await L.load(); PR.toast(PR.t("已還原 {n} 篇", { n: names.length }));
    };
    PR.toast(PR.t("已把 {n} 篇移到回收桶", { n: its.length - failed }) + (failed ? PR.t("，{n} 篇無法刪除", { n: failed }) : ""), names.length ? { label: PR.t("復原"), fn: undo } : null);
  }

  async function compareAll(at) {
    const its = pickedItems();
    if (!its.length) return PR.toast(PR.t("請先選擇論文。"));
    L.endPick();
    const ids = encodeURIComponent(its.map((item) => item.id).join(","));
    window.location.href = "/research?mode=matrix&papers=" + ids;
  }

  function archiveAll() {
    const its = pickedItems();
    const toArchive = its.filter((i) => !i.archived);
    if (!toArchive.length) return PR.toast(PR.t("所選論文都已經在封存區了"));
    L.patchMany(toArchive.map((i) => [i.id, { archived: true }]));
    PR.toast(PR.t("已封存 {n} 篇", { n: toArchive.length }));
    L.endPick();
  }

  function unarchiveAll() {
    const its = pickedItems();
    const toRestore = its.filter((i) => i.archived);
    if (!toRestore.length) return PR.toast(PR.t("所選論文未在封存區"));
    L.patchMany(toRestore.map((i) => [i.id, { archived: false }]));
    PR.toast(PR.t("已解除封存 {n} 篇，還原當時狀態", { n: toRestore.length }));
    L.endPick();
  }

  function run(act, at) {
    if (act === "cat") catMenu(at);
    else if (act === "uncat") removeCurrent();
    else if (act === "archive") archiveAll();
    else if (act === "unarchive") unarchiveAll();
    else if (act === "status") statusMenu(at);
    else if (act === "look") lookAll(at);
    else if (act === "look-stop") stopLooks();
    else if (act === "translate") translateAll(at);
    else if (act === "stop") PR.stopJobs(pickedItems(), at);
    else if (act === "compare") compareAll(at).catch((error) => { const message = error.message || PR.t("無法建立文獻矩陣。"); PR.toast(PR.t(message)); });
    else if (act === "cite") PR.openCiteExport(pickedItems(), L.tag ? PR.catTree.leaf(L.tag) : PR.$("#viewTitle").textContent);
    else if (act === "trash") trashAll(at);
  }

  /* ---------- 事件 ---------- */
  pickBtn.onclick = () => L.startPick();
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-b]");
    if (!b || b.disabled) return;
    const act = b.dataset.b;
    if (act === "done") return L.endPick();
    if (act === "all") {
      const ids = L.filtered().map((i) => i.id);
      if (b.checked) ids.forEach((id) => L.picked.add(id)); else ids.forEach((id) => L.picked.delete(id));
      return L.render();
    }
    run(act, b);
  });

  /* 搶在 app.js 之前處理：多選時點論文是勾選，不是開啟詳情 */
  const list = PR.$("#list");
  list.addEventListener("click", (e) => {
    const r = e.target.closest(".row");
    if (!r) return;
    const box = e.target.closest("[data-pick]"), mod = e.ctrlKey || e.metaKey;
    if (!L.picking && !box && !mod) return;
    e.stopPropagation(); e.preventDefault();
    if (!L.picking) { L.picking = true; L.select(null); }
    toggle(r.dataset.id, e.shiftKey);
    L.render();
  }, true);
  list.addEventListener("dblclick", (e) => { if (L.picking) e.stopPropagation(); }, true);
  list.addEventListener("contextmenu", (e) => {
    const r = e.target.closest(".row");
    if (!L.picking || !r) return;
    e.stopPropagation(); e.preventDefault();
    if (!L.picked.has(r.dataset.id)) { L.picked.add(r.dataset.id); L.render(); }
    const at = { x: e.clientX, y: e.clientY };
    PR.menu(at, [
      { label: PR.t("加入分類…"), icon: "folder", fn: () => catMenu(at) },
      ...(L.tag || L.view === "starred" ? [{ label: PR.t("移出「{name}」", { name: L.tag ? PR.catTree.leaf(L.tag) : PR.t("星標") }), icon: "x", fn: removeCurrent }] : []),
      ...(L.view === "archived" ? [{ label: PR.t("移出封存（還原）"), icon: "archive", fn: unarchiveAll }] : [{ label: PR.t("封存論文"), icon: "archive", fn: archiveAll }]),
      { label: PR.t("切換狀態…"), icon: "book", fn: () => statusMenu(at) },
      pickedItems().some(L.looking) ? { label: PR.t("停止速覽"), icon: "stop", fn: stopLooks } : { label: PR.t("產生速覽"), icon: "eye", fn: () => lookAll(at) },
      { label: PR.t("翻譯"), icon: "sparkle", fn: () => translateAll(at) },
      ...(pickedItems().some(L.modelBusy) ? [{ label: PR.t("停止翻譯"), icon: "stop", fn: () => PR.stopJobs(pickedItems(), at) }] : []),
      { label: PR.t("匯出引用"), icon: "copy", fn: () => run("cite") },
      "-",
      { label: PR.t("移到回收桶"), icon: "trash", fn: () => trashAll(at) },
    ]);
  }, true);

  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input, textarea, select, [contenteditable]") || PR.$(".dialog-backdrop.open, .popover.confirm, #ctxmenu.open")) return;
    if ((e.key || "").toLowerCase() === "a" && (e.ctrlKey || e.metaKey) && L.filtered().length) {
      e.preventDefault(); e.stopPropagation();
      return L.startPick(L.filtered().map((i) => i.id));
    }
    if (!L.picking) return;
    if (e.key === "Escape") { e.stopPropagation(); return L.endPick(); }
    // 多選時上下鍵、Enter、S 不去開詳情
    if (["ArrowDown", "ArrowUp", "j", "k", "Enter", "s"].includes(e.key)) e.stopPropagation();
  }, true);
})(window.PR);
