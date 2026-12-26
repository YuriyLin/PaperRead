/* 新版本提示：開啟文獻庫時問一次服務（服務一天最多問一次 GitHub），有新版本就在頂欄放一個「新版本 x.y.z」，
   第一次看到這個版本時再彈一條提示。Windows 安裝版和 Linux AppImage 可直接更新，macOS 前往發布頁下載 DMG。
   頂欄問號裡有「檢查更新」和「自動檢查新版本」開關。 */
(function (PR) {
  "use strict";
  const SEEN = "easyread-seen-update";
  const desktop = /Electron/i.test(navigator.userAgent);
  const bridge = window.easyreadDesktop;
  let nativeUpdate = { supported: false, phase: "idle" };
  let readyNotified = "";
  /* 更新對話框是否開著（#textDlg 別的對話框也用，所以還要看裡面是不是更新的內容） */
  function dialogOpen() {
    const dlg = PR.$("#textDlg");
    return !!(dlg && dlg.classList.contains("open") && dlg.querySelector("#upFoot"));
  }
  /* 支援應用內更新時，按鈕顯示下載進度；關閉對話框後繼續下載。其他安裝方式使用發布頁連結。 */
  function renderNativeUpdate() {
    const status = document.querySelector("#upStatus"), foot = document.querySelector("#upFoot");
    if (!status || !foot) return;
    const u = PR.update, n = nativeUpdate, phase = n.phase;
    const pct = Math.floor(n.percent || 0);
    status.hidden = !n.supported || phase !== "downloading";
    if (!status.firstChild) status.innerHTML = '<div class="up-bar"><i></i></div>';
    status.querySelector("i").style.width = pct + "%";
    if (!n.supported) {
      foot.innerHTML = '<p class="hint up-how">' + howTo() + '</p><button class="btn" data-close>' + PR.t("關閉") + '</button><a class="btn accent" href="' + PR.esc(u.url) + '" target="_blank" rel="noopener">' + PR.t("前往下載") + "</a>";
      return;
    }
    const labels = { checking: PR.t("正在檢查…"), downloading: PR.t("正在下載 {p}%", { p: pct }), downloaded: PR.t("更新並重新啟動"), installing: PR.t("正在重新啟動…"), error: PR.t("重試"), current: PR.t("已經是最新版") };
    const off = ["checking", "downloading", "installing", "current"].includes(phase);
    const label = labels[phase] || PR.t("更新");
    // 下載進度一秒來好幾次：只改按鈕上的字。整排重畫的話按下和鬆開落在兩個不同的按鈕上，「關閉」就點不動
    const key = phase + "|" + (n.error || "");
    if (foot.dataset.key === key) { foot.querySelector("[data-native-update]").textContent = label; return; }
    foot.dataset.key = key;
    foot.innerHTML = (n.error ? '<p class="hint up-err">' + PR.esc(n.error) + "</p>" : "") +
      '<button class="btn" data-close>' + PR.t("關閉") + '</button><button class="btn accent" data-native-update' + (off ? " disabled" : "") + ">" + label + "</button>";
  }
  /* 頂欄新版本按鈕跟著下載走：下載中顯示百分比，下好了顯示「更新並重啟」 */
  function renderChip() {
    const u = PR.update, phase = nativeUpdate.phase;
    if (!u || !u.newer || !nativeUpdate.supported) return;
    const text = phase === "downloading" ? PR.t("正在下載 {p}%", { p: Math.floor(nativeUpdate.percent || 0) })
      : phase === "downloaded" ? PR.t("更新並重新啟動") : PR.t("新版本 {v}", { v: PR.esc(u.latest) });
    // 只換字，不重畫整個按鈕：下載時一秒更新好幾次，重畫會讓點選落空
    const label = chip.querySelector(".chip-text");
    if (label) label.innerHTML = text;
    else chip.innerHTML = '<span class="dot"></span><span class="chip-text">' + text + "</span>";
  }
  /* 對話框關著時下好了：不擅自重啟，提示一下，點了再裝 */
  function notifyReady() {
    const v = nativeUpdate.version || (PR.update && PR.update.latest) || "";
    if (readyNotified === v || dialogOpen()) return;
    readyNotified = v;
    PR.toast(PR.t("PaperRead {v} 已經下載完成", { v: PR.esc(v) }), { label: PR.t("更新並重新啟動"), fn: () => { PR.openUpdate(); runUpdate(); } }, 15000);
  }
  function acceptNativeUpdate(state) {
    const was = nativeUpdate.phase;
    nativeUpdate = state;
    renderNativeUpdate();
    renderChip();
    if (state.phase === "downloaded" && was !== "downloaded") notifyReady();
  }
  /* 點一次「更新」：對話框開著就下載完直接重啟安裝（等下載那次呼叫返回再裝，主行程那時才空出來）；
     中途點了「關閉」就只下載，下好了提示再裝。背景正在翻譯等原因裝不了，會帶著原因停在「更新並重啟」 */
  async function runUpdate() {
    try {
      if (nativeUpdate.phase !== "downloaded") acceptNativeUpdate(await bridge.downloadUpdate());
      if (nativeUpdate.phase !== "downloaded") return;
      if (dialogOpen()) acceptNativeUpdate(await bridge.installUpdate());
      else notifyReady();
    } catch (error) { acceptNativeUpdate({ ...nativeUpdate, phase: "error", error: error.message }); }
  }
  document.addEventListener("click", async event => {
    if (!event.target.closest("[data-native-update]")) return;
    runUpdate();
  });
  PR.update = null;

  const chip = PR.el("button", { class: "engine-chip update-chip", id: "updateChip", hidden: "" });
  PR.$("#engineChip").before(chip);
  chip.onclick = () => PR.openUpdate();
  if (bridge && bridge.updateState) {
    bridge.onUpdateState(acceptNativeUpdate);
    bridge.updateState().then(acceptNativeUpdate).catch(() => {});
  }

  /* Release 說明是 Markdown：只認段落、「- 」清單、**粗體**、[連結](位址)、`程式碼`，夠用了 */
  function inline(s) {
    return PR.esc(s)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s（(])(https?:\/\/[^\s<）)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  }
  function notesHtml(md) {
    let h = "", list = false;
    for (const raw of (md || "").split(/\r?\n/)) {
      const line = raw.trim();
      const li = line.match(/^[-*] (.*)/);
      if (li) { if (!list) { h += "<ul>"; list = true; } h += "<li>" + inline(li[1]) + "</li>"; continue; }
      if (list) { h += "</ul>"; list = false; }
      if (!line) continue;
      const head = line.match(/^#{1,4} (.*)/);
      h += head ? "<h4>" + inline(head[1]) + "</h4>" : "<p>" + inline(line) + "</p>";
    }
    return h + (list ? "</ul>" : "");
  }

  function howTo() {
    return desktop ? PR.t("下載對應系統的安裝包，裝上就會覆蓋舊版本，論文和設定都還在。")
      : PR.t("從原始碼執行的：下載新版 zip 解壓後按兩下 start.cmd（macOS / Linux 執行 ./start.sh），或者在專案目錄裡 git pull；用 pip 裝的：pip install -U easyread。論文和設定在資料目錄裡，不受影響。");
  }

  function show(u) {
    PR.update = u;
    const on = !!(u && u.newer);
    chip.hidden = !on;
    const help = PR.$("#helpBtn");
    if (help) help.classList.toggle("has-update", on);  // 問號上也亮個小點
    if (!on) return;
    chip.innerHTML = '<span class="dot"></span><span class="chip-text">' + PR.t("新版本 {v}", { v: PR.esc(u.latest) }) + "</span>";
    renderChip();
    chip.title = PR.t("PaperRead {v} 已發布，點選查看更新內容", { v: u.latest });
    if (PR.ls.get(SEEN, "") !== u.latest) {  // 每個新版本只彈一次
      PR.ls.set(SEEN, u.latest);
      PR.toast(PR.t("PaperRead {v} 已發布", { v: PR.esc(u.latest) }), { label: PR.t("查看更新內容"), fn: PR.openUpdate }, 9000);
    }
  }

  PR.openUpdate = function () {
    const u = PR.update;
    if (!u || !u.latest) return;
    const dlg = PR.$("#textDlg");
    dlg.querySelector(".dialog").innerHTML =
      '<div class="help-head">' + PR.logo("hero sm") + "<div><h2>PaperRead " + PR.esc(u.latest) + (u.newer ? PR.t(" 可以更新了") : "") + '</h2><div class="hint">' + PR.t("你現在用的是 {v}", { v: PR.esc(u.current) }) +
      (u.published ? PR.t(" · {date} 發布", { date: PR.esc(u.published.slice(0, 10)) }) : "") + "</div></div></div>" +
      '<div class="update-notes">' + (notesHtml(u.notes) || '<p class="hint">' + PR.t("這次沒寫更新說明。") + "</p>") + "</div>" +
      (u.newer ? '<div class="up-status" id="upStatus" hidden></div><div class="actions up-foot" id="upFoot"></div>'
        : '<div class="actions"><button class="btn" data-close>' + PR.t("關閉") + '</button><a class="btn accent" href="' + PR.esc(u.url) + '" target="_blank" rel="noopener">' + PR.t("在 GitHub 上看") + "</a></div>");
    dlg.classList.add("open");
    renderNativeUpdate();
  };

  /* 問號面板裡用：force 為真時馬上問 GitHub */
  PR.checkUpdate = async function (force) {
    const u = await PR.api("/api/update" + (force ? "?force=1" : ""));
    show(u);
    return u;
  };
  PR.setAutoUpdate = async function (on) {
    show(await PR.api("/api/update", { method: "POST", body: { enabled: on } }));
  };

  /* 問號面板最上面（help.js）：版本、檢查更新、自動檢查開關。有新版本時主按鈕換成「看看更新了什麼」 */
  // bad：這次沒查成（沒連上 GitHub 或介面報錯），圓點和小字都標紅，不能看著像「已經是最新版」
  function panelInner(msg, bad) {
    const u = PR.update, newer = !!(u && u.newer);
    bad = bad || (!msg && !newer && !!(u && u.failed));
    const line = msg || (bad ? PR.t("無法連線至 GitHub，請稍後再試") : newer ? PR.t("新版本 {v} 可以更新", { v: PR.esc(u.latest) }) : u && u.latest ? PR.t("已經是最新版") : "");
    return '<div class="hu-row"><span class="hu-dot' + (bad ? " fail" : newer ? " new" : "") + '"></span><div class="hu-text"><b>' + PR.t("版本 {v}", { v: PR.esc(PR.lib.version || "") }) +
      '</b><span class="hint' + (bad ? " hu-fail" : "") + '" id="helpUpdateMsg">' + line + "</span></div>" +
      (newer ? '<button class="btn sm accent" data-help="open">' + PR.t("查看更新內容") + "</button>"
        : '<button class="btn sm line" data-help="check">' + PR.t("檢查更新") + "</button>") + "</div>" +
      '<label class="check"><input type="checkbox" data-help="auto"' + (!u || u.enabled !== false ? " checked" : "") + ">" + PR.t("自動檢查新版本（一天一次）") + "</label>";
  }
  PR.updatePanel = () => '<div class="help-update" id="helpUpdate">' + panelInner() + "</div>";
  document.addEventListener("click", async (e) => {
    const b = e.target.closest('[data-help="check"], [data-help="open"]');
    if (!b) return;
    e.preventDefault();
    if (b.dataset.help === "open") return PR.openUpdate();
    const box = PR.$("#helpUpdate");
    if (!box) return;
    b.disabled = true; PR.$("#helpUpdateMsg").textContent = PR.t("正在檢查…");
    PR.$("#helpUpdateMsg").classList.remove("hu-fail"); box.querySelector(".hu-dot").className = "hu-dot busy";
    let msg = "";
    try {
      const u = await PR.checkUpdate(true);
      if (!u.latest || u.failed) msg = PR.t("無法連線至 GitHub，請稍後再試");  // failed 時 latest 是舊快取，不能說「已經是最新版」
    } catch (err) { msg = PR.t("檢查失敗：") + PR.esc(err.message); }
    if (box.isConnected) box.innerHTML = panelInner(msg, !!msg);
  });
  document.addEventListener("change", (e) => {
    if (e.target.dataset.help === "auto") PR.setAutoUpdate(e.target.checked).catch((err) => PR.toast(PR.t("儲存失敗：") + PR.esc(err.message)));
  });

  setTimeout(() => PR.checkUpdate(false).catch(() => {}), 1500);  // 等文獻庫先顯示出來
})(window.PR);
