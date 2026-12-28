/* 匯入：對話方塊（選檔案 / 連結）+ 把 PDF 拖進視窗任何地方 + 在頁面上直接貼上連結。 */
(function (PR) {
  "use strict";
  const L = PR.lib;
  const dlg = PR.$("#importDlg");
  const SCOPES = [["all", PR.t("全文")], ["body", PR.t("正文（到參考文獻為止）")], ["range", PR.t("指定頁")]];
  // 匯入後做什麼：翻譯成中文 / 只讀英文原文（模型把版面排好，不翻譯）/ 只放原頁圖
  const AFTER = [["translate", PR.t("翻譯"), PR.t("背景逐頁翻譯，隨時對照原文；譯成哪種語言在右邊選")],
    ["read", PR.t("讀英文原文"), PR.t("不翻譯：模型只把公式、表格、段落排好，正文就是英文，比翻譯省用量；想看譯文了隨時點「翻譯成{lang}」", { lang: PR.targetName(PR.target) })],
    ["quick", PR.t("先看速覽"), PR.t("只讀前 2 頁，在論文詳情寫出這篇在談什麼、主要結果與適合誰讀；看完再決定要不要翻譯全文。")],
    ["none", PR.t("先不處理"), PR.t("不用模型，閱讀頁先放原頁圖片")]];
  const BULK = 5;  // 一次超過這麼多篇，先問要不要翻譯

  const pref = () => {
    const saved = PR.ls.get("easyread-import", null);
    // 英文介面第一次匯入預設讀原文：母語是英文的人多半不需要譯文，要翻譯時再選
    const p = Object.assign({ auto: true, scope: "all", from: 1, to: 10 }, saved || (PR.lang === "en" ? { after: "read" } : {}));
    if (p.scope === "first") Object.assign(p, { scope: "range", from: 1, to: p.first || 10 });  // 舊的「前幾頁」
    if (!p.after) p.after = p.auto ? "translate" : "none";  // 舊的「匯入後翻譯」勾選框
    return p;
  };
  const savePref = (p) => PR.ls.set("easyread-import", Object.assign(pref(), p));

  PR.openImport = function (ref) {
    const p = pref();
    const off = L.engine === "none";
    const after = off ? "none" : p.after;
    dlg.querySelector(".dialog").innerHTML =
      "<h2>" + PR.t("匯入論文") + "</h2>" +
      '<div class="dropzone" id="pick">' + PR.icon("upload") + '<div class="big">' + PR.t("選擇 PDF，或拖到這裡") + '</div><div class="hint">' + PR.t("可以一次選多個；同一個檔案不會重複匯入") + "</div></div>" +
      '<div class="or">' + PR.t("或者") + "</div>" +
      '<label class="field"><span>' + PR.t("連結、arXiv 編號、DOI 或論文標題") + '</span><div class="inline"><input class="input" id="arxivRef" placeholder="' + PR.t("2411.00640 · 10.18653/v1/N19-1423 · 論文網頁連結 · 論文標題") + '">' +
      '<button class="btn accent" id="arxivGo">' + PR.t("匯入") + "</button></div></label>" +
      '<div class="imp-bulk"><button class="linkish" id="folderGo">' + PR.icon("folder", "sm") + PR.t("匯入整個資料夾") + "</button>" +
      '<button class="linkish" id="zoteroGo">' + PR.icon("upload", "sm") + PR.t("從 Zotero 遷移整個文獻庫") + "</button>" +
      '<span class="imp-sync-grp"><button class="linkish" id="zoteroSync" title="' + PR.esc(PR.t("同步 Zotero")) + '">' + PR.icon("sync", "sm") + PR.t("同步 Zotero") + '</button>' +
      '<button class="imp-icon-btn" id="zoteroSyncSettings" title="' + PR.esc(PR.t("設定 Zotero 同步")) + '" aria-label="' + PR.esc(PR.t("設定 Zotero 同步")) + '">' + PR.icon("gear", "sm") + "</button></span></div>" +
      '<div class="imp-opts"><span class="imp-lbl">' + PR.t("匯入後") + '</span><div class="seg" id="afterSeg">' + AFTER.map(([k, l, tip]) => '<button data-after="' + k + '" title="' + PR.esc(tip) + '" class="' + (after === k ? "on" : "") + '"' + (off && k !== "none" ? " disabled" : "") + ">" + l + "</button>").join("") + "</div>" +
        '<select class="input imp-target" id="impTarget" title="' + PR.t("譯成哪種語言") + '"' + (after === "translate" ? "" : " hidden") + ">" + PR.opt(PR.TARGETS, PR.target) + "</select></div>" +
      '<p class="hint" id="enTargetHint"' + (after === "translate" && PR.target === "en" ? "" : " hidden") + '>' + PR.t("原文若為英文，選擇「讀英文原文」即可，無需翻譯，更節省額度。") + "</p>" +
      '<p class="hint" id="originalModelHint"' + (after === "read" ? "" : " hidden") + '>' + PR.t("讀英文原文仍需可用模型整理段落、公式和表格，會消耗模型額度；只看 PDF 可選「先不處理」。") + "</p>" +
      '<p class="hint" id="quickHint"' + (after === "quick" ? "" : " hidden") + '>' + PR.t("只讀前 2 頁，在論文詳情寫出這篇在談什麼、主要結果與適合誰讀；看完再決定要不要翻譯全文。") + "</p>" +
      '<div class="imp-opts' + (["none", "quick"].includes(after) ? " dim" : "") + '" id="scopeRow"><span class="imp-lbl">' + PR.t("範圍") + '</span><div class="seg" id="scopeSeg">' + SCOPES.map(([k, l]) => '<button data-scope="' + k + '" class="' + (p.scope === k ? "on" : "") + '">' + l + "</button>").join("") + "</div>" +
      '<span class="first-n"' + (p.scope === "range" ? "" : " hidden") + '>' + PR.t("第 {from} 到 {to} 頁", { from: '<input class="input" id="pgFrom" type="number" min="1" value="' + p.from + '">', to: '<input class="input" id="pgTo" type="number" min="1" value="' + p.to + '">' }) + "</span></div>" +
      '<div class="imp-opts' + (after === "none" ? " dim" : "") + '" id="modelRow"><span class="imp-lbl">' + PR.t("模型") + '</span><select class="input" id="impModel">' +
      '<option value="">' + PR.esc(L.engineLabel || PR.t("未設定")) + "</option></select>" +
      '<button class="linkish" id="impEngine" title="' + PR.t("可在「設定 → 模型」新增或移除模型") + '">' + PR.t("管理模型") + "</button></div>" +
      '<div class="actions"><button class="btn" id="impClose">' + PR.t("關閉") + "</button></div>";
    dlg.classList.add("open");
    setTimeout(() => { const i = PR.$("#arxivRef"); if (ref) i.value = ref; i.focus(); }, 50);
    fillModels(p.model);
  };

  /* 模型：預設是設定裡的翻譯引擎，也可以直接選「問 AI」名單裡配好的模型 */
  async function fillModels(want) {
    let r;
    try { r = await PR.api("/api/chat/models"); } catch (e) { return; }
    const sel = PR.$("#impModel");
    if (!sel) return;
    // 標著「翻譯」的那張卡片就是空值（用設定裡的翻譯設定，包括「能看圖」）；對不上時才留第一項翻譯引擎
    if (r.translate) sel.innerHTML = "";
    sel.insertAdjacentHTML("beforeend", (r.models || []).map((m) =>
      '<option value="' + (m.id === r.translate ? "" : PR.esc(m.id)) + '"' + (m.ready ? "" : " disabled") + ">" + PR.esc(m.label + " · " + m.source) + "</option>").join(""));
    const ok = (r.models || []).some((m) => m.id === want && m.id !== r.translate && m.ready);
    sel.value = ok ? want : "";
  }
  const close = () => dlg.classList.remove("open");
  function opts() {
    const p = pref();
    const after = L.engine === "none" ? "none" : p.after;
    const from = Math.max(1, +p.from || 1), to = Math.max(1, +p.to || from);
    const scope = p.scope === "range" ? "range:" + Math.min(from, to) + "-" + Math.max(from, to) : p.scope;
    const sel = PR.$("#impModel"), tgt = PR.$("#impTarget");  // 拖進來匯入時對話方塊沒開，用設定裡的譯文語言
    return { translate: !["none", "quick"].includes(after), overview: after === "quick", read: after === "read", scope, model: after === "none" ? "" : sel ? sel.value : "",
      target: after === "translate" ? (tgt ? tgt.value : PR.target) : "" };
  }

  dlg.addEventListener("click", (e) => {
    if (e.target === dlg || e.target.closest("#impClose")) close();
    if (e.target.closest("#pick")) PR.$("#fileInput").click();
    if (e.target.closest("#arxivGo")) importRef(PR.$("#arxivRef").value);
    if (e.target.closest("#impEngine")) { close(); PR.openSettings(); }
    if (e.target.closest("#zoteroGo")) { close(); PR.openZotero(); }
    if (e.target.closest("#zoteroSync")) { close(); PR.openZoteroSync(); }
    if (e.target.closest("#zoteroSyncSettings")) { close(); PR.openZotero(true); }
    if (e.target.closest("#folderGo")) { close(); PR.openFolderImport(); }
    const a = e.target.closest("[data-after]");
    if (a && !a.disabled) {
      savePref({ after: a.dataset.after });
      PR.$$("[data-after]", dlg).forEach((b) => b.classList.toggle("on", b === a));
      PR.$("#scopeRow").classList.toggle("dim", ["none", "quick"].includes(a.dataset.after));
      PR.$("#modelRow").classList.toggle("dim", a.dataset.after === "none");
      PR.$("#impTarget").hidden = a.dataset.after !== "translate";
      PR.$("#originalModelHint").hidden = a.dataset.after !== "read";
      PR.$("#quickHint").hidden = a.dataset.after !== "quick";
      enHint();
    }
    const s = e.target.closest("[data-scope]");
    if (s) {
      savePref({ scope: s.dataset.scope });
      PR.$$("[data-scope]", dlg).forEach((b) => b.classList.toggle("on", b === s));
      PR.$(".first-n", dlg).hidden = s.dataset.scope !== "range";
    }
  });
  // 譯成英語（#48）：原文字來就是英文時不用翻譯，提示改選「讀英文原文」
  const enHint = () => { const t = PR.$("#impTarget"); PR.$("#enTargetHint").hidden = t.hidden || t.value !== "en"; };
  dlg.addEventListener("change", (e) => { if (e.target.id === "impModel") savePref({ model: e.target.value }); if (e.target.id === "impTarget") enHint(); });
  dlg.addEventListener("input", (e) => {  // 邊輸邊存：輸完直接點「匯入」也用新的頁碼
    if (e.target.id === "pgFrom") savePref({ from: +e.target.value || 1 });
    if (e.target.id === "pgTo") savePref({ to: +e.target.value || 1 });
  });
  dlg.addEventListener("keydown", (e) => { if (e.target.id === "arxivRef" && e.key === "Enter") importRef(e.target.value); if (e.key === "Escape") close(); });
  PR.$("#importBtn").onclick = () => PR.openImport();
  PR.$("#fileInput").addEventListener("change", (e) => { importFiles(Array.from(e.target.files)); e.target.value = ""; });

  PR.confirmMineruCloudUpload = async function () {
    if (!(L && L.mineruCloud) || PR.ls.get("easyread-mineru-cloud-ack", false) === true) return true;
    const ok = await PR.confirm({
      title: PR.t("雲端解析模式提醒"),
      body: PR.t("你目前使用的是雲端解析模式，檔案將傳送至外部伺服器處理，請確認檔案不包含機密或敏感個資。"),
      ok: PR.t("我已確認，繼續上傳"),
      center: true,
    });
    if (!ok) return false;
    PR.ls.set("easyread-mineru-cloud-ack", true);
    return true;
  };

  async function importFiles(files) {
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
    if (!pdfs.length) return PR.toast(PR.t("僅支援 PDF 檔案"));
    close();
    let o = opts();
    if (o.translate && !(await PR.confirmMineruCloudUpload())) return;
    // 一次拖進來很多篇：預設先只匯入，免得按上次的設定把額度一下子用光
    if (pdfs.length > BULK && o.translate) {
      const pick = await PR.confirm({
        title: PR.t("一次匯入 {n} 篇，先不翻譯？", { n: pdfs.length }),
        body: (o.read ? PR.t("依上次設定，匯入後會整理全部 {n} 篇的原文，消耗較多模型額度。", { n: pdfs.length }) : PR.t("依上次設定，匯入後會翻譯全部 {n} 篇，消耗較多模型額度。", { n: pdfs.length })) +
          PR.t("若先僅匯入，之後可在想閱讀的論文上點選翻譯，或勾選多篇批次翻譯。"),
        ok: PR.t("只匯入"), alt: o.read ? PR.t("照樣整理全部") : PR.t("照樣翻譯全部"), center: true });
      if (!pick) return;
      if (pick === true) o = Object.assign(o, { translate: false, read: false, model: "", target: "" });
    }
    let last = null, started = 0, added = 0;
    for (const [k, f] of pdfs.entries()) {
      PR.toast(PR.t("正在匯入 {i}/{n}：{name}", { i: k + 1, n: pdfs.length, name: PR.esc(f.name) }), null, 60000);
      try {
        const r = await PR.api("/api/import?translate=" + (o.translate ? 1 : 0) + "&read=" + (o.read ? 1 : 0) + "&overview=" + (o.overview ? 1 : 0) + "&model=" + encodeURIComponent(o.model) + "&target=" + encodeURIComponent(o.target) + "&scope=" + encodeURIComponent(o.scope) + "&name=" + encodeURIComponent(f.name), { method: "POST", body: f });
        last = r.id;
        if (r.new || r.queued || r.overview) started++;
        if (!r.overview) added++;
        if (!r.new && !r.overview) PR.toast(r.queued ? PR.t("《{name}》已重新加入準備佇列", { name: PR.esc(f.name) }) : PR.t("《{name}》已經在庫裡了", { name: PR.esc(f.name) }));
      } catch (e) { PR.toast(PR.t("匯入失敗：{msg}", { msg: PR.esc(e.message) })); }
    }
    await L.load();
    if (last) L.select(last);
    if (started) { PR.toast((o.read ? PR.t("已匯入 {n} 篇，背景開始整理原文", { n: started }) : o.translate ? PR.t("已匯入 {n} 篇，背景開始翻譯", { n: started }) : o.overview ? (added ? PR.t("已匯入 {n} 篇，正在產生速覽", { n: started }) : PR.t("{n} 篇已在庫裡，正在產生速覽", { n: started })) : PR.t("已匯入 {n} 篇", { n: started })), { label: PR.t("開啟"), fn: () => L.openReader(last) }, 6000); }
  }

  async function importRef(ref) {
    ref = (ref || "").trim();
    if (!ref) return;
    const o = opts();
    if (o.translate && !(await PR.confirmMineruCloudUpload())) return;
    const btn = PR.$("#arxivGo");
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> ' + PR.t("查詢中"); }
    else PR.toast('<span class="spin"></span> ' + PR.t("正在查詢並下載 {ref}", { ref: PR.esc(ref) }), null, 60000);
    try {
      const r = await PR.api("/api/import-url", { method: "POST", body: { ref, translate: o.translate, read: o.read, overview: o.overview, model: o.model, scope: o.scope, target: o.target } });
      close();
      await L.load();
      L.select(r.id);
      PR.toast(r.new ? (o.read ? PR.t("已匯入，背景開始整理原文") : o.translate ? PR.t("已匯入，背景開始翻譯") : o.overview ? PR.t("已匯入，正在產生速覽") : PR.t("已匯入")) : r.queued ? PR.t("已重新加入準備佇列") : r.overview ? PR.t("這篇已經在庫裡了，正在產生速覽") : PR.t("這篇已經在庫裡了"), { label: PR.t("開啟"), fn: () => L.openReader(r.id) }, 6000);
    } catch (e) {
      PR.toast(PR.t("匯入失敗：{msg}", { msg: PR.esc(e.message) }), null, 8000);
      if (btn) { btn.disabled = false; btn.textContent = PR.t("匯入"); }
    }
  }
  PR.importRef = importRef;

  /* 在文獻庫頁面直接 Ctrl+V 一個連結或 arXiv 編號 */
  document.addEventListener("paste", (e) => {
    if (e.target.closest("input, textarea, [contenteditable]") || PR.$(".dialog-backdrop.open")) return;
    const files = Array.from(e.clipboardData.files || []);
    if (files.length) { e.preventDefault(); return importFiles(files); }
    const t = (e.clipboardData.getData("text") || "").trim();
    if (/^(https?:\/\/\S+|(arxiv:)?\d{4}\.\d{4,5}(v\d+)?|(doi:\s*)?10\.\d{4,9}\/\S+)$/i.test(t)) { e.preventDefault(); PR.openImport(t); }
  });

  /* 拖進視窗任何地方都能匯入 */
  let depth = 0;
  const overlay = PR.$("#dropOverlay");
  const hasFiles = (e) => Array.from(e.dataTransfer && e.dataTransfer.types || []).includes("Files");
  window.addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; depth++; overlay.classList.add("on"); });
  window.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) overlay.classList.remove("on"); });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; overlay.classList.remove("on");
    importFiles(Array.from(e.dataTransfer.files));
  });
})(window.PR);
