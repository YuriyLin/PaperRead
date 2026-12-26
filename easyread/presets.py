"""翻譯 / 對話引擎的 API 預設：服務商、位址、推薦模型。"""

# 常見的 OpenAI 相容服務。free：有免費模型或免費額度。
# models：推薦的模型 {id, name 顯示名, tag 一句說明, vision 能看圖}；也能手填，或點「載入可用模型」從 API 載入全部。
# api：預設 chat（/chat/completions）；OpenAI 官方用 responses。
# 模型名和免費政策會變，以服務商頁面為準（2026-10 核對過）。


def _m(mid: str, name: str, tag: str = "", vision: bool = False) -> dict:
    return {"id": mid, "name": name, "tag": tag, "vision": vision}


def _build(tr) -> list[dict]:
    # tr 作參數傳進來：PRESETS 用原樣中文（按 id / 位址查詢用），presets() 用目前介面語言（顯示用）
    return [
        # ---- 雲端 API ----
        {"id": "deepseek", "name": "DeepSeek", "base_url": "https://api.deepseek.com", "model": "deepseek-flash", "key": True, "free": False,
         "models": [_m("deepseek-flash", "DeepSeek V4.1 Flash", tr("價格實惠、支援圖片"), True), _m("deepseek-v4-pro", "DeepSeek V4 Pro", tr("能力較強、不支援圖片"))],
         "key_url": "https://platform.deepseek.com/api_keys", "note": tr("DeepSeek 官方 API，依用量計費。")},
        {"id": "openai", "name": "OpenAI", "base_url": "https://api.openai.com/v1", "model": "gpt-5.6-luna", "key": True, "free": False, "api": "responses",
         "models": [_m("gpt-5.6-luna", "GPT-5.6 Luna", tr("節省成本"), True), _m("gpt-5.6-terra", "GPT-5.6 Terra", tr("效能均衡"), True), _m("gpt-5.6-sol", "GPT-5.6 Sol", tr("能力較強"), True)],
         "key_url": "https://platform.openai.com/api-keys", "note": tr("使用 Responses API。")},
        {"id": "anthropic", "name": "Anthropic", "base_url": "https://api.anthropic.com/v1", "model": "claude-sonnet-5-6", "key": True, "free": False,
         "models": [_m("claude-sonnet-5-6", "Claude Sonnet 5.6", tr("效能均衡"), True), _m("claude-opus-5-6", "Claude Opus 5.6", tr("能力較強"), True),
                    _m("claude-haiku-5-5", "Claude Haiku 5.5", tr("速度快、成本較低"), True), _m("claude-fable-5-2", "Claude Fable 5.2", tr("能力較強"), True)],
         "key_url": "https://platform.claude.com/settings/keys", "note": tr("Claude API 依用量計費，與 Claude 訂閱分開；若已安裝 Claude Code，也可改用上方選項。")},
        {"id": "qwen", "name": "Qwen (Alibaba Cloud)", "base_url": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "model": "qwen3.8-flash", "key": True, "free": False,
         "models": [_m("qwen3.8-flash", "Qwen3.8-Flash", tr("價格實惠、支援圖片"), True), _m("qwen3.7-plus", "Qwen3.7-Plus", tr("效能均衡、支援圖片"), True),
                    _m("qwen4-max", "Qwen4-Max", tr("能力最強、支援圖片"), True)],
         "key_url": "https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key", "note": tr("Alibaba Cloud Model Studio（新加坡）。API Key 依地區區分，請使用新加坡地區的 Key。")},
        {"id": "gemini", "name": "Google Gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta/openai", "model": "gemini-3.8-flash", "key": True, "free": True,
         "models": [_m("gemini-3.8-flash", "Gemini 3.8 Flash", tr("提供免費額度、支援圖片"), True), _m("gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", tr("提供免費額度、速度最快"), True),
                    _m("gemini-3.1-pro-preview", "Gemini 3.1 Pro", tr("付費、能力最強"), True)],
         "key_url": "https://aistudio.google.com/apikey", "note": tr("Flash 系列提供免費額度。")},
        {"id": "openrouter", "name": "OpenRouter", "base_url": "https://openrouter.ai/api/v1", "model": "qwen/qwen3.8-27b:free", "key": True, "free": True,
         "models": [_m("qwen/qwen3.8-27b:free", "Qwen3.8 27B", tr("免費")), _m("google/gemma-4-31b-it:free", "Gemma 4 31B", tr("免費")),
                    _m("nvidia/nemotron-3-super-120b-a12b:free", "Nemotron 3 Super", tr("免費"))],
         "key_url": "https://openrouter.ai/keys", "note": tr("一組 API Key 可使用多家模型；免費模型有頻率限制，清單可能異動，可載入最新模型。")},
        {"id": "groq", "name": "Groq", "base_url": "https://api.groq.com/openai/v1", "model": "openai/gpt-oss-120b", "key": True, "free": True,
         "models": [_m("openai/gpt-oss-120b", "GPT-OSS 120B", tr("免費額度")), _m("qwen/qwen3.8-27b", "Qwen3.8 27B", tr("免費額度、預覽版")),
                    _m("llama-3.3-70b-versatile", "Llama 3.3 70B", tr("免費額度"))],
         "key_url": "https://console.groq.com/keys", "note": tr("開源模型，回應速度快；每分鐘有呼叫上限，同時翻譯建議設為 1–2 批。")},
        {"id": "cerebras", "name": "Cerebras", "base_url": "https://api.cerebras.ai/v1", "model": "gpt-oss-120b", "key": True, "free": True,
         "models": [_m("gpt-oss-120b", "GPT-OSS 120B", tr("免費額度")), _m("qwen-3.8-27b", "Qwen3.8 27B", tr("免費額度"))],
         "key_url": "https://cloud.cerebras.ai", "note": tr("開源模型，回應速度快。")},
        # ---- 本機 ----
        {"id": "ollama", "name": "Ollama", "base_url": "http://127.0.0.1:11434/v1", "model": "", "key": False, "free": True,
         "models": [],
         "key_url": "https://ollama.com/download", "note": tr("請先安裝並啟動 Ollama，PaperRead 會載入已下載的模型。")},
        {"id": "lmstudio", "name": "LM Studio", "base_url": "http://127.0.0.1:1234/v1", "model": "", "key": False, "free": True,
         "models": [],
         "key_url": "https://lmstudio.ai", "note": tr("在 LM Studio 下載模型，開啟 Developer → Start Server，再載入可用模型。")},
    ]


def _same(text: str) -> str:
    return text


PRESETS = _build(_same)

# Services in the settings form, in this order. The other presets only stay for cards saved earlier.
API_CHOICES = ("openai", "anthropic", "gemini", "deepseek", "qwen", "openrouter", "ollama", "lmstudio")

# Services that are no longer offered: id -> (address, default model). Cards saved with one of them did not
# store the address, so config.load() fills it in and the card keeps working as a custom API.
RETIRED = {
    "zhipu": ("https://open.bigmodel.cn/api/paas/v4", "glm-4.7-flash"),
    "dashscope": ("https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen3.8-flash"),
    "moonshot": ("https://api.moonshot.cn/v1", "kimi-k3"),
    "siliconflow": ("https://api.siliconflow.cn/v1", "Qwen/Qwen3-8B"),
    "modelscope": ("https://api-inference.modelscope.cn/v1", "Qwen/Qwen3.8-27B"),
}


# These services return their model list without a key.
OPEN_MODEL_LISTS = ("openrouter",)


def api_choices() -> list[str]:
    return list(API_CHOICES)


def presets() -> list[dict]:
    """給介面顯示用：名稱、說明按目前語言（語言執行時才知道、還能切換，所以每次現算）。"""
    from .i18n import tr
    return _build(tr)


def localized(preset_id: str | None) -> dict | None:
    return next((p for p in presets() if p["id"] == preset_id), None)
