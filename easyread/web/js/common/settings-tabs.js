/* 設定的另外兩頁：閱讀（功能開關、主題）、快捷鍵（總開關、改鍵）。 */
(function (PR) {
  "use strict";
  const T = PR.settingsTabs;

  /* ---------- 閱讀 ---------- */
  /* 排版：和閱讀頁 Aa 面板是同一份設定，這裡多一個「還原預設」 */
  function typeHtml(s) {
    if (!s.type) {
      const saved = PR.ls.get("easyread-prefs", {});
      const keep = {};
      for (const k of [...Object.keys(PR.TYPE_DEFAULTS), "mode", "lead", "biOrder", "dockSide"]) {
        if (k in saved) keep[k] = saved[k];
      }
      s.type = Object.assign({ dockSide: PR.savedDockSide ? PR.savedDockSide(saved) : "right" }, PR.TYPE_DEFAULTS, keep);
    }
    const t = Object.assign({ view: s.type.mode === "bi" ? "both" : s.type.lead === "original" ? "original" : "translation" }, s.type), range = (a, b, step) => { const out = []; for (let v = a; v <= b + 1e-9; v += step) out.push([+v.toFixed(2), +v.toFixed(2)]); return out; };
    const sel = (key, label, list) => '<label class="field"><span>' + label + '</span><select class="input" data-type="' + key + '">' + PR.opt(list, t[key]) + "</select></label>";
    return '<h4 class="set-h">' + PR.t("排版") + '</h4><div class="settings-sec grid3">' +
      sel("fs", PR.t("字級"), range(13, 28, 1).map(([v]) => [v, PR.t("{n} px", { n: v })])) + sel("measure", PR.t("內文寬度（每行字數）"), range(26, 50, 1).map(([v]) => [v, PR.t("{n} 字", { n: v })])) +
      sel("lh", PR.t("行距"), range(1.5, 2.4, 0.05)) + sel("font", PR.t("字型"), [["serif", PR.t("明體")], ["sans", PR.t("黑體")]]) +
      sel("view", PR.t("開啟時顯示"), [["translation", PR.t("譯文")], ["original", PR.t("原文")], ["both", PR.t("雙語")]]) + sel("margin", PR.t("邊註"), [["true", PR.t("顯示")], ["false", PR.t("收合")]]) +
      sel("dockSide", PR.t("側欄位置"), [["left", PR.t("左側")], ["right", PR.t("右側")]]) +
      '</div><div class="keys-foot" style="margin-top:4px"><span class="hint">' + PR.t("閱讀時也能在右上角 Aa 裡隨手調。") + '</span><button class="btn sm" data-type-reset>' + PR.t("還原預設排版") + "</button></div>";
  }
  T.reading = {
    render(s) {
      return typeHtml(s) + '<h4 class="set-h">' + PR.t("功能") + '</h4><p class="set-lead">' + PR.t("閱讀頁上顯示哪些功能。關掉的功能，按鈕和快捷鍵都會一起消失。") + '</p><div class="switch-list">' +
        PR.FEATURES.map(([id, name, defVal, desc]) => {
          const on = s.ui.features[id] != null ? Boolean(s.ui.features[id]) : Boolean(defVal);
          return '<label class="switch-row"><span><b>' + name + "</b><small>" + desc + '</small></span><input type="checkbox" class="switch" data-feat="' + id + '"' + (on ? " checked" : "") + "></label>";
        }).join("") +
        "</div>" + '<div class="settings-sec grid2"><label class="field"><span>' + PR.t("介面主題") + '</span><select class="input" id="themeSel">' +
        PR.opt([["auto", PR.t("跟隨系統")], ["light", PR.t("淺色")], ["dark", PR.t("深色")]], s.theme) + "</select></label>" +
        (location.protocol === "file:" ? "" : '<label class="field"><span>' + PR.t("介面語言") + '</span><select class="input" id="langSel">' +
          PR.opt([["zh-TW", PR.t("繁體中文（臺灣）")], ["en", PR.t("英文")], ["pt-BR", PR.t("葡萄牙語（巴西）")], ["auto", PR.t("跟隨系統")]], s.lang || PR.langChoice) + "</select></label>") +
        (location.protocol === "file:" ? "" : '<label class="field"><span>' + PR.t("論文譯成") + '</span><select class="input" id="targetSel">' +
          PR.opt(PR.TARGETS, s.target || PR.target) + "</select></label>") + "</div>" +
        (location.protocol === "file:" ? "" : '<p class="set-lead">' + PR.t("新翻譯的論文用這個語言；已經譯過的論文保持原來的語言。不需要譯文的話，匯入時選「讀英文原文」。") + "</p>") +
        (location.protocol !== "file:" && s.vault?.configured && s.vault?.vault
          ? '<h4 class="set-h">Obsidian Vault</h4><div class="keys-foot" style="margin-top:4px"><span class="hint" title="' + PR.esc(s.vault.vault) + '" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + PR.esc(s.vault.vault) + '</span><button type="button" class="btn sm" data-vault-change>' + PR.t("更換路徑") + '</button><button type="button" class="btn sm line danger" data-vault-clear>' + PR.t("中斷連結") + '</button></div>'
          : "");
    },
    async click(e, s) {
      if (e.target.closest("[data-vault-change]")) {
        try {
          const path = typeof PR.pickFolder === "function"
            ? await PR.pickFolder({ title: PR.t("選擇 Obsidian Vault 資料夾") })
            : (window.easyreadDesktop && typeof window.easyreadDesktop.pickFolder === "function"
                ? await window.easyreadDesktop.pickFolder()
                : (await PR.api("/api/library/pick-folder", { method: "POST", body: {} })).path || "");
          if (!path) return false;
          const saved = await PR.api("/api/research/v1/setup", { method: "POST", body: { vault: path } });
          s.vault = saved;
          PR.toast(PR.t("已更新 Obsidian Vault 路徑。"));
          return true;
        } catch (err) {
          PR.toast(PR.esc(err.message || String(err)));
          return false;
        }
      }
      if (e.target.closest("[data-vault-clear]")) {
        if (PR.confirm && !(await PR.confirm({ title: PR.t("中斷連結 Obsidian Vault？"), body: PR.t("Vault 裡的檔案不會被刪除；之後匯出時需要重新選擇資料夾。"), ok: PR.t("中斷連結"), danger: true, at: e.target }))) return false;
        try {
          const cleared = await PR.api("/api/research/v1/vault/clear", { method: "POST", body: {} });
          s.vault = cleared;
          PR.toast(PR.t("已中斷連結 Obsidian Vault。"));
          return true;
        } catch (err) {
          PR.toast(PR.esc(err.message || String(err)));
          return false;
        }
      }
      if (!e.target.closest("[data-type-reset]")) return false;
      s.type = Object.assign({}, s.type, PR.TYPE_DEFAULTS);  // 只重設排版，顯示方式保留
      return true;
    },
    change(e, s) {
      const t = e.target.dataset.type;
      if (t === "view") { s.type.mode = e.target.value === "both" ? "bi" : "zh"; if (e.target.value !== "both") s.type.lead = e.target.value; }  // 和閱讀頁頂欄一樣：mode + lead
      else if (t) s.type[t] = t === "margin" ? e.target.value === "true" : ["fs", "measure", "lh"].includes(t) ? +e.target.value : e.target.value;
      if (e.target.dataset.feat) s.ui.features[e.target.dataset.feat] = e.target.checked;
      if (e.target.id === "themeSel") { s.theme = e.target.value; PR.applyTheme(s.theme); }
      if (e.target.id === "langSel") s.lang = e.target.value;
      if (e.target.id === "targetSel") s.target = e.target.value;
      return false;
    },
  };

  /* ---------- 快捷鍵 ---------- */
  T.keys = {
    render(s) {
      let h = '<label class="switch-row big"><span><b>' + PR.t("啟用快捷鍵") + "</b><small>" + PR.t("關掉後只剩 Esc。單個字母的快捷鍵打字時不會觸發，但點著頁面時按到會觸發。") + '</small></span><input type="checkbox" class="switch" id="keysOn"' + (s.ui.keys_on ? " checked" : "") + "></label>";
      const row = (id, label, need) => {
        const off = need && s.ui.features[need] === false;
        const k = s.ui.keys[id];
        return "<span>" + label + (off ? ' <small class="hint">' + PR.t("（功能已關）") + "</small>" : "") + '</span><button class="kcap' + (s.recording === id ? " rec" : k ? "" : " off") + '" data-krec="' + id + '">' +
          (s.recording === id ? (id === "palette" ? PR.t("按 Ctrl/⌘ 加一個鍵…") : PR.t("按一個鍵…")) : k ? PR.esc(PR.keyName(k)) : PR.t("未設定")) + '</button><button class="kx" data-koff="' + id + '" title="' + PR.t("不用這個快捷鍵") + '">' + PR.t("清除") + "</button>";
      };
      // 全域搜尋不受總開關影響，自成一組；其餘單鍵快捷鍵跟著總開關變暗
      const always = PR.KEY_ACTIONS.filter((a) => a[0] === "palette"), single = PR.KEY_ACTIONS.filter((a) => a[0] !== "palette");
      h += '<div class="keys-list">' + always.map(([id, label, , group, need], i) => (i ? "" : '<div class="grp">' + group + "</div>") + row(id, label, need)).join("") + "</div>";
      h += '<div class="keys-list' + (s.ui.keys_on ? "" : " dim") + '">';
      let grp = "";
      for (const [id, label, , group, need] of single) {
        if (group !== grp) { h += '<div class="grp">' + group + "</div>"; grp = group; }
        h += row(id, label, need);
      }
      return h + '</div><div class="keys-foot"><span class="hint">' + PR.t("選取文字後 1–4 四色劃線、N 筆記、Q 提問，跟著總開關。") + '</span><button class="btn sm" data-kreset>' + PR.t("還原預設按鍵") + "</button></div>";
    },
    click(e, s) {
      const r = e.target.closest("[data-krec]"), off = e.target.closest("[data-koff]");
      if (r) { s.recording = s.recording === r.dataset.krec ? null : r.dataset.krec; return true; }
      if (off) { s.ui.keys[off.dataset.koff] = ""; s.recording = null; return true; }
      if (e.target.closest("[data-kreset]")) { s.ui.keys = PR.defaultKeys(); s.recording = null; return true; }
      return false;
    },
    change(e, s) { if (e.target.id === "keysOn") { s.ui.keys_on = e.target.checked; return true; } return false; },
    key(e, s) {
      if (e.key === "Escape") { s.recording = null; return true; }
      if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return false;
      let k;
      if (s.recording === "palette") {
        k = PR.keyCombo(e);
        if (!k) { PR.toast(PR.t("全域搜尋要搭配 Ctrl 或 ⌘，例如 Ctrl+K")); return false; }
      } else {
        if (e.ctrlKey || e.metaKey) { PR.toast(PR.t("這個操作只能設定單一按鍵")); return false; }
        k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        if (/^[1-4]$/.test(k)) { PR.toast(PR.t("1–4 留給選取文字後的劃線")); return false; }
      }
      const taken = Object.keys(s.ui.keys).find((id) => s.ui.keys[id] === k && id !== s.recording);
      if (taken) { s.ui.keys[taken] = ""; PR.toast(PR.t("「{name}」原來的鍵讓給了這個操作", { name: PR.KEY_ACTIONS.find((a) => a[0] === taken)[1] })); }
      s.ui.keys[s.recording] = k;
      s.recording = null;
      return true;
    },
  };
})(window.PR);
