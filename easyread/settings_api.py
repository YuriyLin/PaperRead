"""設定頁的儲存類介面（POST）。server.py 按路徑轉過來，每個函式收請求體、返回要回給頁面的 JSON。"""
from __future__ import annotations

from . import answer_styles, chat_models, config, engines, langs, mineru, openai_api, presets
from .i18n import tr


def save_config(patch: dict) -> dict:
    patch.pop("library_dir", None)
    patch.pop("answer_prompts", None)  # 範本變更走獨立端點，避免開啟設定頁覆蓋範本。
    if "page_cap" in patch and (type(patch["page_cap"]) is not int or patch["page_cap"] < 0):
        raise ValueError(tr("頁數確認上限必須是非負整數"))
    if "local_references" in patch:
        patch["local_references"] = bool(patch["local_references"])
    if "target" in patch:
        patch["target"] = langs.valid(patch["target"])
    if isinstance(patch.get("openai"), dict):
        patch["openai"] = config.with_key(patch["openai"])
    if isinstance(patch.get("mineru"), dict):
        patch["mineru"] = config.with_mineru_token(patch["mineru"])
    return {"config": config.public(config.save(patch))}


def save_answer_template(body: dict) -> dict:
    action = body.get("action", "create")
    key = body.get("id")
    if action not in ("create", "update", "delete") or not answer_styles.custom_id(key):
        raise ValueError(tr("無效的回答方式"))
    row = None if action == "delete" else answer_styles.validate_prompts({"templates": [body]})["templates"][0]
    with config.write_lock:
        saved = dict(config.load().get("answer_prompts") or {"templates": [], "default": answer_styles.DEFAULT})
        entries = {t["id"]: t for t in saved.get("templates", [])}
        existing = entries.get(key)
        if existing == row:
            return saved
        if (action == "create" and existing is not None) or (action == "update" and existing is None):
            raise ValueError(tr("範本已變更，請重新開啟範本管理"))
        if action != "create" and "previous" in body and body["previous"] != existing:
            raise ValueError(tr("範本已變更，請重新開啟範本管理"))
        if action == "delete":
            del entries[key]
            if saved.get("default") == key:
                saved["default"] = answer_styles.DEFAULT
        else:
            entries[key] = row
        saved["templates"] = list(entries.values())
        config.save({"answer_prompts": saved})
        return saved


def save_chat_models(body: dict) -> dict:
    """儲存「問 AI」的名單和預設模型；或面板裡只改預設。"""
    patch = {}
    if "models" in body:
        patch["models"] = chat_models.sanitize(body["models"])
    if body.get("default"):
        patch["default"] = str(body["default"])
    full = {"chat": patch}
    if isinstance(body.get("keys"), dict):  # 設定裡給某家 API 填的 Key，和翻譯那邊共用
        keys = dict(config.load()["openai"].get("keys") or {})
        keys.update({str(k): str(v).strip() for k, v in body["keys"].items() if v and not str(v).startswith("••••")})
        full["openai"] = {"keys": keys}
    config.save(full)
    return chat_models.listing(config.load())


def _missing_key(o: dict) -> str:
    """內建服務一定要 Key、使用者卻還沒填：回提示文字，不必送出注定失敗的請求。"""
    p = presets.localized(o.get("preset"))
    return tr("請先填寫 {name} 的 API Key", name=p["name"]) if p and p["key"] and not o.get("api_key") else ""


def test_engine(body: dict) -> dict:
    cfg = config.load()
    engine = body.get("engine") or cfg.get("engine")
    if not engine or engine == "none":
        return {"ok": False, "message": tr("尚未設定翻譯模型，請至「設定 → 模型」選擇模型。")}
    cfg["engine"] = engine
    if isinstance(body.get(engine), dict):
        # 頁面拿不到存過的 Key，只會送回遮罩（••••）：要換回真正的 Key 再測
        patch = config.with_key(body[engine]) if engine == "openai" else body[engine]
        cfg.setdefault(engine, {}).update(patch)
    elif body.get("model"):
        cfg.setdefault(engine, {})["model"] = body["model"]
        if "reasoning_effort" in body:
            cfg[engine]["reasoning_effort"] = body["reasoning_effort"]
    missing = _missing_key(cfg["openai"]) if engine == "openai" else ""
    return {"ok": False, "message": missing} if missing else engines.test(cfg)


def list_models(body: dict) -> dict:
    """設定頁「載入可用模型」：{base_url, preset, api_key}；Key 留空或打碼時用這家已存的。"""
    o = config.with_key({"preset": str(body.get("preset") or ""), "api_key": str(body.get("api_key") or "").strip()})
    missing = "" if o["preset"] in presets.OPEN_MODEL_LISTS else _missing_key(o)
    if missing:
        return {"ok": False, "message": missing}
    try:
        return {"ok": True, "models": openai_api.models({"base_url": body.get("base_url"), "api_key": o["api_key"]})}
    except engines.EngineError as e:
        return {"ok": False, "message": str(e)[:300]}


def test_mineru(body: dict) -> dict:
    cfg = config.load()
    mcfg = dict(cfg.get("mineru") or {})
    if isinstance(body.get("mineru"), dict):
        incoming = config.with_mineru_token(body["mineru"])
        mcfg.update(incoming)
    return mineru.test_connection(mcfg, smoke=bool(body.get("smoke")))


POST = {"/api/config": save_config, "/api/chat/models": save_chat_models,
        "/api/chat/templates": save_answer_template,
        "/api/config/test": test_engine, "/api/models/list": list_models,
        "/api/mineru/test": test_mineru}
