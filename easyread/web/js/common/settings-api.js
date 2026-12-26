/* API 服務表單，設定 → 模型頁新增或修改模型時使用：
   服務下拉選單 → API Key → 模型 → 進階設定（API 位址、API 格式）。
   自訂位址時，API 位址和格式直接放在最上面。
   表單的值放在呼叫方給的物件 a 裡：{preset, base_url, api, model, vision, [keyProp]}；
   翻譯設定用 keyProp api_key（存過的顯示成 ••••），模型卡片的表單用 key。 */
(function (PR) {
  "use strict";
  const API_KINDS = [["chat", PR.t("Chat Completions（通用）")], ["responses", PR.t("Responses（OpenAI 新版 API）")]];
  const found = {};  // API 位址 → 點「載入可用模型」拉到的模型名
  const masked = (v) => String(v || "").startsWith("••••");
  const preset = (s, id) => s.presets.find((p) => p.id === id);
  const hasKey = (s, id) => (s.cfg.openai.saved_keys || []).includes(id) || !!(s.chatKeys || {})[id];
  PR.apiHasKey = hasKey;
  /* 模型的顯示名：推薦名單裡有就用「DeepSeek V4.1 Flash」，沒有就是模型名本身 */
  PR.apiModelName = (s, presetId, model) => {
    const name = ((((preset(s, presetId) || {}).models) || []).find((m) => m.id === model) || {}).name || model;
    return PR.t(name);
  };

  function tiles(s, a) {
    const choices = (s.api_choices || ["openai", "anthropic", "gemini", "deepseek", "qwen", "openrouter", "ollama", "lmstudio"]).slice();
    const legacy = a.preset && !choices.includes(a.preset) ? a.preset : "";
    const option = (id) => {
      const p = preset(s, id);
      // A service that is no longer offered: keep it selected so the saved key still belongs to this card
      if (!p) return id === legacy ? '<option value="' + PR.esc(id) + '" selected>' + PR.t("自訂 API") + " · " + PR.esc(id) + "</option>" : "";
      const suffix = (p.free ? " · " + PR.t("免費") : "") + (hasKey(s, id) ? " · ✓" : "");
      return '<option value="' + PR.esc(id) + '"' + (a.preset === id ? " selected" : "") + ">" + PR.esc(PR.t(p.name) + suffix) + "</option>";
    };
    const cloud = choices.filter((id) => id !== "ollama" && id !== "lmstudio");
    const local = choices.filter((id) => id === "ollama" || id === "lmstudio");
    return '<label class="field"><span>' + PR.t("服務") + '</span><select class="input" data-af="preset">' +
      '<option value=""' + (!a.preset ? " selected" : "") + ">" + PR.t("自訂 OpenAI 相容 API") + "</option>" +
      (cloud.length ? '<optgroup label="' + PR.t("雲端 API") + '">' + cloud.map(option).join("") + "</optgroup>" : "") +
      (local.length ? '<optgroup label="' + PR.t("本機模型") + '">' + local.map(option).join("") + "</optgroup>" : "") +
      (legacy ? '<optgroup label="' + PR.t("既有設定") + '">' + option(legacy) + "</optgroup>" : "") +
      "</select><span class=\"hint\">" + PR.t("支援 OpenAI 相容 API 的服務") + "</span></label>";
  }

  /* 模型：雲端推薦清單與即時載入清單合併；Ollama 只顯示本機實際安裝的模型。 */
  function modelField(s, a, p) {
    const rec = a.preset === "ollama" ? [] : (p && p.models) || [];
    let got = found[(a.base_url || "").trim()] || [];
    if (!got.length && a.preset === "ollama" && s.found && s.found.ollama) got = s.found.ollama.models;
    if (s.apiTyping || (!rec.length && !got.length)) {
      return '<input class="input" data-af="model" value="' + PR.esc(a.model) + '" placeholder="' + PR.t("模型名稱，例如 deepseek-flash") + '">';
    }
    const recIds = rec.map((m) => m.id);
    let h = PR.opt(rec.map((m) => [m.id, PR.t(m.name) + (m.tag ? " · " + PR.t(m.tag) : "")]), a.model);
    const rest = got.filter((m) => !recIds.includes(m));
    if (rest.length) h += '<optgroup label="' + (a.preset === "ollama" && !found[(a.base_url || "").trim()] ? PR.t("本機已下載") : PR.t("服務提供的模型")) + '">' + PR.opt(rest.map((m) => [m, m]), a.model) + "</optgroup>";
    if (a.model && !recIds.includes(a.model) && !got.includes(a.model)) h = PR.opt([[a.model, a.model]], a.model) + h;
    if (!a.model) h = '<option value="" selected>' + PR.t("選擇模型") + "</option>" + h;
    return '<select class="input" data-af="model">' + h + '<option value="__type">' + PR.t("自行輸入模型名稱…") + "</option></select>";
  }

  function html(s, a, opt) {
    const p = preset(s, a.preset);
    const kp = opt.keyProp, saved = hasKey(s, a.preset) || masked(a[kp]);
    const addr = '<div class="grid2"><label class="field"><span>' + PR.t("API 位址（Base URL）") + '</span><input class="input" data-af="base_url" value="' + PR.esc(a.base_url) + '" placeholder="https://…/v1"></label>' +
      '<label class="field"><span>' + PR.t("API 格式") + '</span><select class="input" data-af="api">' + PR.opt(API_KINDS, a.api || "chat") + "</select></label></div>";
    let note = p ? PR.esc(PR.t(p.note || "")) : PR.t("填入服務商提供的 API 位址（通常以 /v1 結尾）。不確定格式時，請使用 Chat Completions；只有服務商僅支援 Responses 時才切換。");
    if (a.preset === "ollama" && s.found) {
      const ol = s.found.ollama;
      note = (ol && ol.running ? PR.t("Ollama 正在執行，已安裝 {n} 個模型。", { n: ol.models.length }) : '<span class="bad">' + PR.t("找不到 Ollama（127.0.0.1:11434）。請確認 Ollama 已啟動。") + "</span>") + note;
    }
    const link = p && p.key_url ? ' <a href="' + p.key_url + '" target="_blank" rel="noopener">' + (p.key ? PR.t("取得 Key ↗") : PR.t("下載 ↗")) + "</a>" : "";
    const fetchMsg = s.fetchMsg || {};
    return tiles(s, a) + '<p class="hint preset-note">' + note + link + "</p>" + (p ? "" : addr) +
      (p && !p.key ? "" : '<label class="field"><span>API Key</span><input class="input" type="password" data-af="key" value="' + (masked(a[kp]) ? "" : PR.esc(a[kp] || "")) +
        '" placeholder="' + (saved ? PR.t("已儲存，留空不改") : "sk-…") + '" autocomplete="off"></label>') +
      '<label class="field"><span>' + PR.t("模型") + '</span><div class="model-row">' + modelField(s, a, p) +
      '<button class="btn sm line" data-fetch-models title="' + PR.t("從服務載入可用模型") + '">' + PR.t("載入可用模型") + "</button></div>" +
      (fetchMsg.text ? '<span class="test-result ' + (fetchMsg.cls || "") + '">' + PR.esc(fetchMsg.text) + "</span>" : "") + "</label>" +
      (opt.vision ? '<label class="check" style="margin:0 0 10px"><input type="checkbox" data-af="vision"' + (a.vision ? " checked" : "") + ">" + PR.t("模型支援圖片輸入（同時傳送原文頁面，有助於辨識公式與表格）") + "</label>" : "") +
      (p ? '<details class="api-adv"' + (s.advOpen ? " open" : "") + "><summary>" + PR.t("進階設定：API 位址與格式") + "</summary>" + addr + "</details>" : "");
  }

  function read(root, a, kp) {
    PR.$$("[data-af]", root).forEach((el) => {
      const k = el.dataset.af, v = el.type === "checkbox" ? el.checked : el.value.trim();
      if (k === "key") { if (v) a[kp] = v; }
      else if (!(k === "model" && v === "__type")) a[k] = v;
    });
    const adv = PR.$(".api-adv", root);
    PR.settingsState.advOpen = !!(adv && adv.open);
  }

  /* 換服務商：位址、格式、預設模型跟著換；換到自訂時清空讓使用者填 */
  function pick(s, a, id, kp) {
    const p = preset(s, id), prev = a.preset;
    a.preset = id;
    s.fetchMsg = null; s.apiTyping = false;
    if (p) {
      const om = id === "ollama" && s.found && s.found.ollama && s.found.ollama.models;
      Object.assign(a, { base_url: p.base_url, api: p.api || "chat", model: id === "ollama" ? (om && om.length ? om[0] : "") : p.model });
      const m = p.models.find((x) => x.id === a.model);
      a.vision = !!(m && m.vision);
    } else if (prev) Object.assign(a, { base_url: "", api: "chat", model: "", vision: false });
    a[kp] = hasKey(s, id) ? "••••" : "";
  }

  PR.apiForm = {
    html, read,
    pick(s, a, id, kp) { pick(s, a, id, kp); },
    /* 點選：服務商、載入可用模型。處理了返回 true（要重畫），沒處理返回 false */
    async click(e, s, a, kp, root) {
      if (e.target.closest("[data-fetch-models]")) {
        e.preventDefault();
        read(root, a, kp);
        const key = masked(a[kp]) ? (s.chatKeys || {})[a.preset] || "" : a[kp] || "";
        s.fetchMsg = { text: PR.t("正在載入…") };
        PR.settingsRender();
        try {
          const r = await PR.api("/api/models/list", { method: "POST", body: { base_url: a.base_url, preset: a.preset, api_key: key } });
          if (r.ok && r.models.length) { found[(a.base_url || "").trim()] = r.models; s.apiTyping = false; s.fetchMsg = { cls: "ok", text: PR.t("✓ 找到 {n} 個模型，已全部加入下拉選單", { n: r.models.length }) }; }
          else s.fetchMsg = { cls: "bad", text: r.ok ? PR.t("服務沒有提供模型清單，請自行輸入模型名稱") : "✗ " + r.message };
        } catch (err) { s.fetchMsg = { cls: "bad", text: err.message }; }
        return true;
      }
      return false;
    },
    /* 改動：下拉框選「手填」換成輸入框；換了推薦模型，「能看圖」跟著它勾上或去掉 */
    change(e, s, a, kp, root) {
      if (e.target.dataset.af === "preset") {
        pick(s, a, e.target.value, kp);
        return true;
      }
      if (e.target.dataset.af !== "model") return false;
      if (e.target.value === "__type") { e.target.value = a.model; read(root, a, kp); s.apiTyping = true; return true; }
      read(root, a, kp);
      const m = (((preset(s, a.preset) || {}).models) || []).find((x) => x.id === a.model);
      if (m) a.vision = !!m.vision;
      return true;
    },
  };
})(window.PR);
