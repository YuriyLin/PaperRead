/* 功能開關和快捷鍵（文獻庫頁、閱讀頁、設定共用）。
   存在本機 prefs.json：ui.features（哪些功能開著）、ui.keys_on（快捷鍵總開關）、keys（改過的鍵位）。
   瀏覽器 localStorage 裡留一份快取，開啟頁面時先用快取，服務端的到了再以服務端為準。 */
(function (PR) {
  "use strict";

  /* 閱讀頁排版的預設值（Aa 面板和設定 → 閱讀共用；主題單獨存） */
  PR.TYPE_DEFAULTS = { fs: 21, measure: 35, lh: 1.9, font: "serif", margin: true };  // 只管排版；顯示方式（mode / lead）不在這裡，恢復預設不碰它
  PR.savedDockSide = (prefs) => (prefs && prefs.dockSide) ?? (PR.ls.get("easyread-dock-left", false) ? "left" : "right");
  PR.typeRanges = {
    fs: { min: 13, max: 28, step: 1 },
    measure: { min: 26, max: 50, step: 1 },
    lh: { min: 1.5, max: 2.4, step: 0.05 },
  };
  PR.typeSlider = function (key, label, unit, value, { min, max, step }) {
    const limits = ' min="' + min + '" max="' + max + '" step="' + step + '" value="' + value + '"';
    const button = (direction, name, disabled) => '<button type="button" data-step="' + direction +
      '" aria-label="' + PR.esc(name) + '"' + (disabled ? " disabled" : "") + ">" + (direction < 0 ? "−" : "+") + "</button>";
    return '<div class="type-slider"><label for="range-' + key + '">' + label + "</label>" +
      button(-1, PR.t("減小{setting}", { setting: label }), value <= min) +
      '<input type="range" id="range-' + key + '" data-r="' + key + '"' + limits + ">" +
      button(1, PR.t("增大{setting}", { setting: label }), value >= max) +
      '<label class="type-value"><input type="number" inputmode="' + (step < 1 ? "decimal" : "numeric") +
      '" data-rv="' + key + '" aria-label="' + PR.esc(label + unit) + '"' + limits + "></label></div>";
  };

  /* [id, 名字, 預設開關, 說明] */
  PR.FEATURES = [
    ["chat", PR.t("問 AI"), true, PR.t("閱讀頁右側邊讀邊問；段落操作條、選中文字、筆記卡片上的“問 AI”")],
    ["edit", PR.t("改譯文"), true, PR.t("段落操作條裡的“改譯文”（也可以雙擊段落）")],
    ["en", PR.t("展開英文原文"), true, PR.t("段落操作條裡的“原文”")],
    ["pages", PR.t("原頁面板"), true, PR.t("右上角“原頁”，對照 PDF 原頁")],
    ["formulaLens", PR.t("公式透視"), true, PR.t("指著公式裡的符號看它的意思、在全文標出同一個符號；公式旁的按鈕把整條公式拆開說明")],
    ["retranslate", PR.t("讓模型重譯一段"), false, PR.t("會花 token，容易誤點，預設關；開了之後在段落的“⋯”選單裡")],
    ["autohide_tabs", PR.t("自動隱藏多標籤頁"), false, PR.t("移出標籤列時自動收合，滑鼠移至頂部邊緣時滑出，提供更開闊的閱讀視野")],
  ];
  /* [id, 名字, 預設鍵, 分組, 依賴的功能] */
  PR.KEY_ACTIONS = [
    ["palette", PR.t("全域搜尋與指令面板"), "mod+k", PR.t("全域")],
    ["research", PR.t("研究"), "r", PR.t("面板")],
    ["inkToggle", PR.t("切換手寫"), "w", PR.t("手寫工具")], ["inkEraser", PR.t("切換橡皮擦"), "x", PR.t("手寫工具")],
    ["next", PR.t("下一段"), "j", PR.t("閱讀")], ["prev", PR.t("上一段"), "k", PR.t("閱讀")],
    ["mode", PR.t("單語 / 雙語"), "b", PR.t("閱讀")], ["toc", PR.t("目錄"), "t", PR.t("閱讀")],
    ["fontUp", PR.t("字號變大"), "=", PR.t("閱讀")], ["fontDown", PR.t("字號變小"), "-", PR.t("閱讀")], ["fontReset", PR.t("恢復預設字號"), "0", PR.t("閱讀")],
    ["notes", PR.t("筆記面板"), "m", PR.t("面板")], ["chat", PR.t("問 AI（帶當前段）"), "a", PR.t("面板"), "chat"],
    ["pages", PR.t("原頁面板"), "o", PR.t("面板"), "pages"], ["pagePrev", PR.t("原頁上一頁"), "[", PR.t("面板"), "pages"], ["pageNext", PR.t("原頁下一頁"), "]", PR.t("面板"), "pages"],
    ["note", PR.t("給當前段寫筆記"), "n", PR.t("當前段")], ["question", PR.t("給當前段提問"), "q", PR.t("當前段")],
    ["en", PR.t("展開這段英文"), "y", PR.t("當前段"), "en"], ["edit", PR.t("改譯文"), "e", PR.t("當前段"), "edit"],
    ["redo", PR.t("讓模型重譯這段"), "", PR.t("當前段"), "retranslate"],
    ["page", PR.t("看這段的原頁"), "p", PR.t("當前段"), "pages"], ["copy", PR.t("複製這段譯文"), "c", PR.t("當前段")],
  ];
  const DEF_KEYS = Object.fromEntries(PR.KEY_ACTIONS.map(([id, , k]) => [id, k]));
  const DEF_FEATURES = Object.fromEntries(PR.FEATURES.map(([id, , on]) => [id, on]));
  const avoidInkKeyConflicts = keys => {
    for (const id of ["inkToggle", "inkEraser"]) {
      if (keys[id] && Object.entries(keys).some(([other, key]) => other !== id && key === keys[id])) keys[id] = "";
    }
    return keys;
  };

  const ui = PR.ls.get("easyread-ui", {});
  PR.features = Object.assign({}, DEF_FEATURES, ui.features || {});
  PR.keysOn = ui.keys_on !== false;
  PR.keymap = avoidInkKeyConflicts(Object.assign({}, DEF_KEYS, PR.ls.get("easyread-keys", {})));

  PR.feature = (id) => (PR.features[id] != null ? Boolean(PR.features[id]) : Boolean(DEF_FEATURES[id]));
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
  /* 組合鍵（目前只用於全域搜尋）："mod+k"、"mod+shift+p"；mod 在 macOS 是 ⌘，其他平台是 Ctrl */
  PR.keyCombo = (e) => {
    if (!e || !(e.ctrlKey || e.metaKey) || ["Shift", "Control", "Alt", "Meta"].includes(e.key)) return "";
    const base = e.key === " " ? "space" : String(e.key || "").toLowerCase();
    return ["mod", e.altKey && "alt", e.shiftKey && "shift", base].filter(Boolean).join("+");
  };
  const showCombo = (k) => {
    const parts = k.split("+"), base = parts.pop();
    const keyLabel = base === "space" ? PR.t("空格") : base.length === 1 ? base.toUpperCase() : base;
    const mods = parts.map((m) => (m === "mod" ? (isMac ? "⌘" : "Ctrl") : m === "alt" ? (isMac ? "⌥" : "Alt") : m === "shift" ? (isMac ? "⇧" : "Shift") : m));
    return isMac ? mods.join("") + keyLabel : mods.concat(keyLabel).join("+");
  };
  const show = (k) => (!k ? "" : k === " " ? PR.t("空格") : k.includes("+") && k.length > 1 ? showCombo(k) : k.length === 1 ? k.toUpperCase() : k);
  PR.keyName = show;
  PR.keyOf = (id) => (PR.keysOn ? show(PR.keymap[id]) : "");
  PR.keyAction = function (k) {
    if (!PR.keysOn) return null;
    if (k === "+") k = "=";
    if (k === "_") k = "-";
    const a = PR.KEY_ACTIONS.find(([id, , , , need]) => id !== "palette" && PR.keymap[id] === k && (!need || PR.feature(need)));
    return a ? a[0] : null;
  };

  /* 設定頁儲存時呼叫：{features, keys_on, keys} */
  PR.applyUi = function (next, persist) {
    if (next.features) PR.features = Object.assign({}, DEF_FEATURES, next.features);
    if (next.keys_on != null) PR.keysOn = !!next.keys_on;
    if (next.keys) PR.keymap = avoidInkKeyConflicts(Object.assign({}, DEF_KEYS, next.keys));
    const diff = Object.fromEntries(Object.entries(PR.keymap).filter(([id, k]) => DEF_KEYS[id] !== k));
    PR.ls.set("easyread-ui", { features: PR.features, keys_on: PR.keysOn });
    PR.ls.set("easyread-keys", diff);
    if (persist) {
      PR.savePrefs("ui", { features: PR.features, keys_on: PR.keysOn });
      PR.savePrefs("keys", Object.assign(Object.fromEntries(Object.keys(DEF_KEYS).map((id) => [id, null])), diff));
    }
    PR.emit && PR.emit("ui-changed");
  };
  PR.defaultKeys = () => Object.assign({}, DEF_KEYS);

  /* 服務端 prefs 到了之後以它為準 */
  PR.useServerUi = function (p) {
    const keys = p.keys ? Object.fromEntries(Object.entries(p.keys).filter(([, v]) => v !== null)) : null;
    PR.applyUi({ features: (p.ui || {}).features || PR.features, keys_on: (p.ui || {}).keys_on, keys: keys ? Object.assign({}, DEF_KEYS, keys) : PR.keymap }, false);
  };
})(window.PR);
