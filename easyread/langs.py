"""譯文語言：論文譯成哪種語言。預設中文；設定裡可以改，每篇論文第一次翻譯時記下當時的語言。

資料格式不變：譯文仍然存在 zh / caption_zh / title_zh 這些欄位裡，欄位名只是歷史叫法。
"""
from __future__ import annotations

# 程式碼 → (介面上顯示的名字, 提示詞裡怎麼稱呼, 英文名)
TARGETS = {
    "zh-TW": ("繁體中文（臺灣）", "繁體中文（臺灣用語，zh-TW；不可使用簡體字）", "Traditional Chinese (Taiwan)"),  # i18n-ok
    "zh": ("中文", "中文", "Chinese"),  # i18n-ok 語言名
    "ja": ("日本語", "日語（日本語）", "Japanese"),  # i18n-ok
    "ko": ("한국어", "韓語（한국어）", "Korean"),  # i18n-ok
    "es": ("Español", "西班牙語（Español）", "Spanish"),  # i18n-ok
    "fr": ("Français", "法語（Français）", "French"),  # i18n-ok
    "de": ("Deutsch", "德語（Deutsch）", "German"),  # i18n-ok
    "pt-BR": ("Português (Brasil)", "葡萄牙語（巴西，Português do Brasil）", "Portuguese (Brazil)"),  # i18n-ok
}
DEFAULT = "zh-TW"


def valid(code: str | None) -> str:
    return code if code in TARGETS else DEFAULT


def of_paper(meta: dict | None, cfg: dict | None = None) -> str:
    """這篇論文的譯文語言：譯過的用當時記下的，沒譯過的用設定裡的。"""
    meta = meta or {}
    if meta.get("target") in TARGETS:
        return meta["target"]
    if meta.get("title_zh"):  # 1.3 以前譯的論文沒記語言，都是中文
        return DEFAULT
    if cfg is None:
        from . import config
        cfg = config.load()
    return valid(cfg.get("target"))


def remember(ws, code: str | None) -> None:
    """匯入時選了譯文語言：記到這篇論文上。已經有譯文的論文不改，免得一篇裡混兩種語言。"""
    if code not in TARGETS:
        return

    def apply(paper):
        meta = paper.setdefault("meta", {})
        if not meta.get("target") and not any(b.get("zh") or b.get("caption_zh") for b in paper.get("blocks", [])):
            meta["target"] = code
    ws.update("paper", apply)


def prompt_name(code: str) -> str:
    return TARGETS[valid(code)][1]


def listing() -> list[dict]:
    return [{"id": k, "name": v[0]} for k, v in TARGETS.items()]


def reply_lang(meta: dict | None) -> str:
    """問 AI、整理筆記用什麼語言回答：論文譯過就用譯文語言，沒譯過跟介面語言。提示詞裡的稱呼。"""
    meta = meta or {}
    if meta.get("target") in TARGETS:
        return prompt_name(meta["target"])
    if meta.get("title_zh"):  # 1.3 以前譯的論文沒記語言，都是中文
        return prompt_name(DEFAULT)
    from . import i18n
    lang = i18n.lang()
    if lang == "zh-TW":
        return prompt_name(DEFAULT)
    if lang == "zh":
        return prompt_name("zh")
    if lang == "pt-BR":
        return prompt_name("pt-BR")
    return "英文（English）"  # i18n-ok


def reply_language_rule(meta: dict | None) -> str:
    """回覆類 prompt 的語言要求；繁中模式明確禁止模型回傳簡體字。"""
    language = reply_lang(meta)
    if language == prompt_name("zh-TW"):
        return "用繁體中文（臺灣用語），不可使用簡體字"  # i18n-ok
    if language == prompt_name("pt-BR"):
        return "用巴西葡萄牙語（Português do Brasil），使用自然流暢的巴西學術用語，不要使用歐洲葡萄牙語用語"  # i18n-ok
    return "用" + language  # i18n-ok
