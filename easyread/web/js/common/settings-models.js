/* Claude Code / Codex 的模型下拉框，「翻譯」和「問 AI」兩頁共用（API 的表單在 settings-api.js）。
   名單來自 /api/engines 的 models（後端 cli_models.py）：Codex 就是它 /model 裡列的那些；Claude 的別名帶上實際版本。 */
(function (PR) {
  "use strict";
  const FALLBACK = { claude: { models: [{ id: "opus", name: "Opus", desc: PR.t("能力最強") }, { id: "sonnet", name: "Sonnet", desc: PR.t("快、省") }, { id: "haiku", name: "Haiku", desc: PR.t("最快最省") }] },
    codex: { default: "", models: [] },
    antigravity: { default: "gemini-4-neon", models: [
      { id: "gemini-4-neon", name: "Gemini 4 Neon" },
      { id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
      { id: "gemini-helium", name: "Gemini Helium" },
      { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
      { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
      { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
      { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" }
    ] } };
  const lists = (s) => (s.models || FALLBACK);

  /* 下拉框的選項：[[value, label]]，選項就寫模型名。Codex 一個模型都沒查到時才留一項「Codex 預設」 */
  PR.cliModelOptions = function (s, engine, value) {
    const L = lists(s)[engine] || FALLBACK[engine];
    let opts;
    if (engine === "claude") {
      opts = L.models.map((m) => [m.id, m.actual || "Claude " + m.name]);
    } else if (engine === "antigravity") {
      opts = (L.models || []).map((m) => [m.id, m.name || m.id]);
      if (!opts.length) opts.unshift(["", PR.t("Antigravity 預設")]);
    } else {
      opts = (L.models || []).map((m) => [m.id, m.name]);
      if (!opts.length) opts.unshift(["", PR.t("Codex 預設")]);
    }
    if (value && !opts.some(([v]) => v === value)) opts.push([value, value]);
    return opts;
  };
  PR.cliModelSelect = (s, engine, value, attrs) =>
    "<select class=\"input\" " + attrs + ">" + PR.opt(PR.cliModelOptions(s, engine, value), value) + "</select>";
  /* 以前存的「跟隨 CLI 預設」（模型空著）→ 換成它現在實際用的那個，翻譯固定用一個模型，不隨 CLI 設定變 */
  PR.cliPin = function (s, engine, model) {
    if (model || (engine !== "claude" && engine !== "codex" && engine !== "antigravity") || !s.models) return model;
    const L = s.models[engine] || {};
    if (engine === "codex" || engine === "antigravity") return L.default || "";
    const hit = (L.models || []).find((m) => m.actual && m.actual === L.default);
    return hit ? hit.id : "opus";
  };

  PR.modelDefaultLabel = function (s, f, key) {
    const L = lists(s)[f.kind] || {};
    const model = (L.models || []).find((m) => m.id === (f.model || L.default));
    const value = key === "reasoning_effort"
      ? L.configured_reasoning || (model && model.default_reasoning) || PR.t("未知")
      : L.configured_tier === "fast" ? PR.t("開啟 Fast")
      : L.configured_tier === "default" || (f.kind === "codex" && !L.configured_tier) ? PR.t("標準速度") : PR.t("未知");
    return PR.t("跟隨預設（{model}）", { model: value });
  };

  PR.modelReasoningFields = function (s, f) {
    const L = lists(s)[f.kind] || {};
    const model = (L.models || []).find((m) => m.id === (f.model || L.default));
    let levels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
    if (f.kind === "codex") levels = model && model.reasoning_levels && model.reasoning_levels.length ? model.reasoning_levels : ["low", "medium", "high", "xhigh", "max"];
    if (f.kind === "claude") levels = /haiku/i.test(f.model) ? [] : ["low", "medium", "high", "xhigh", "max"];
    if (f.kind === "antigravity") levels = ["low", "medium", "high", "xhigh", "max"];
    const opts = [["", PR.modelDefaultLabel(s, f, "reasoning_effort")], ...levels.map((v) => [v, v])];
    if (f.reasoning_effort && !levels.includes(f.reasoning_effort)) opts.push([f.reasoning_effort, f.reasoning_effort]);
    const field = (key, label, options) => '<label class="field"><span>' + label + '</span><select class="input" data-reasoning="' + key + '">' + PR.opt(options, f[key] || "") + '</select></label>';
    return '<div class="grid2">' + field("reasoning_effort", PR.t("推理強度"), opts) +
      (f.kind === "claude" || f.kind === "antigravity" ? "" : field("service_tier", "Fast", [["", PR.modelDefaultLabel(s, f, "service_tier")], ["fast", PR.t("開啟 Fast")], ["default", PR.t("標準速度")]])) + '</div>';

  };

})(window.PR);
