"""「問 AI」的回答方式；和使用哪個模型分開選擇。"""

import re

from . import i18n, langs
from .i18n import tr

DEFAULT = "standard"
STE100 = "ste100"
XRAY = "xray"
VALUES = (DEFAULT, STE100, XRAY)
WHOLE_PAPER = (STE100, XRAY)


def custom_id(value) -> bool:
    return isinstance(value, str) and re.fullmatch(r"custom-[a-zA-Z0-9_-]{1,64}", value) is not None


def parse(value=None) -> str:
    if value is None:
        return DEFAULT
    if value not in VALUES and not custom_id(value):
        raise ValueError(tr("無效的回答方式"))
    return value


def validate_prompts(settings) -> dict:
    if not isinstance(settings, dict) or not isinstance(settings.get("templates"), list):
        raise ValueError(tr("無效的回答方式"))
    templates, ids = [], set()
    for row in settings["templates"]:
        if not isinstance(row, dict) or not custom_id(row.get("id")) or row["id"] in ids:
            raise ValueError(tr("無效的回答方式"))
        if not all(isinstance(row.get(k), str) and row[k].strip() for k in ("name", "prompt")):
            raise ValueError(tr("請填寫範本名稱和提示詞"))
        ids.add(row["id"])
        templates.append({"id": row["id"], "name": row["name"].strip(), "prompt": row["prompt"].strip()})
    default = parse(settings.get("default"))
    if default not in VALUES and default not in ids:
        raise ValueError(tr("無效的回答方式"))
    return {"templates": templates, "default": default}


def _resolved_target(meta: dict | None, ui_lang: str) -> str:
    meta = meta or {}
    if meta.get("target") in langs.TARGETS:
        return meta["target"]
    if meta.get("title_zh"):
        return langs.DEFAULT
    if ui_lang == "en":
        return "en"
    if ui_lang == "pt-BR":
        return "pt-BR"
    return "zh" if ui_lang == "zh" else langs.DEFAULT


def _reply_rule(target: str, ui_lang: str) -> str:
    if ui_lang == "en":
        if target == "en":
            return "Respond in English"
        if target == "zh-TW":
            return "Respond in Traditional Chinese (Taiwan); do not use Simplified Chinese"
        if target == "pt-BR":
            return "Respond in natural Brazilian Portuguese (Português do Brasil); avoid European Portuguese phrasing"
        return f"Respond in {langs.TARGETS[langs.valid(target)][2]}"
    if target == "en":
        return "用英文（English）回答"  # i18n-ok
    if target == "pt-BR":
        return "用巴西葡萄牙語（Português do Brasil），使用自然流暢的巴西學術用語，不要使用歐洲葡萄牙語用語"  # i18n-ok
    if target == langs.DEFAULT:
        return "用繁體中文（臺灣用語），不可使用簡體字"  # i18n-ok
    return "用" + langs.prompt_name(target)  # i18n-ok


def builtin_prompt(style: str, meta: dict | None = None, ui_lang: str | None = None) -> str:
    ui = ui_lang or i18n.lang()
    target = _resolved_target(meta, ui)
    if style == STE100:
        return ste100_instructions(meta, ui_lang=ui)
    if style == XRAY:
        if ui == "en":
            return _reply_rule(target, ui) + ".\n" + XRAY_INSTRUCTIONS_EN
        return _reply_rule(target, ui) + "。\n" + XRAY_INSTRUCTIONS  # i18n-ok
    if ui == "en":
        return (_reply_rule(target, ui)
                + "; be direct, concrete, and give examples where helpful. Answer simple questions concisely; "
                "when discussing methods, equations, or experiments, anchor explanations in the paper's evidence.\n")
    return _reply_rule(target, ui) + "，直接、具體，能舉例就舉例。簡單問題直接回答；討論方法、公式或實驗時，緊扣論文證據展開。\n"  # i18n-ok


def ste100_instructions(meta: dict | None = None, ui_lang: str | None = None) -> str:
    ui = ui_lang or i18n.lang()
    target = _resolved_target(meta, ui)
    if ui == "en":
        if target == "en":
            target_rule = "Output only in English without bilingual translations or drafts. Keep necessary original symbols, code, and equations."
            std_rule = "Write concise, structured technical English following Simplified Technical English clarity principles; do not claim dictionary validation or formal certification."
        elif target == "zh-TW":
            target_rule = "Output only in Traditional Chinese (Taiwan) without English drafts or bilingual text; never use Simplified Chinese. Keep necessary technical terms, abbreviations, code, and equations."
            std_rule = "Apply concise technical writing principles to Traditional Chinese without applying English word-count limits mechanically or claiming English standard certification."
        else:
            lang_en = "Chinese" if target == "zh" else langs.TARGETS[langs.valid(target)][2]
            target_rule = f"Output only in {lang_en} without English drafts or bilingual text. Keep necessary technical terms, abbreviations, code, and equations."
            std_rule = f"Apply concise technical writing principles to {lang_en} without applying English word-count limits mechanically or claiming English standard certification."
        return f"""Plain-answer clarity mode is active. Prior turns provide context only and do not dictate language or formatting.
{target_rule}
{std_rule}
- Use short, direct sentences (one main idea per sentence) and keep each paragraph focused on one topic. Use bulleted or numbered lists for three or more steps, conditions, or parallel points.
- Prefer active voice and explicitly name the actor and affected object. Never guess an unknown agent or drop the subject in a way that creates ambiguity.
- For procedures, state the applicable condition before listing actions and required outcomes or limits, one action per step. Do not rewrite descriptive findings into imperative commands.
- Avoid idioms, vague pronouns, tangled clauses, and filler modifiers.
- Use one consistent term for each concept instead of cycling through synonyms.
- Preserve the paper's technical terms, abbreviations, equations, values, and units; briefly explain technical terms on first use when helpful.
- Preserve exact scope, experimental conditions, exceptions, and modality strength: never turn "may" into "certain", "recommended" into "must", or "some" into "all", and never treat unreported outcomes as absence of effect.
- Ground performance explanations in the paper's reported numbers and baseline conditions. Avoid promotional phrasing and never invent unreported frequencies, causes, mechanisms, or guarantees. Mark background knowledge clearly as supplemental explanation.
- Accuracy overrides brevity: split sentences if needed, but never drop key conditions, causality, temporal order, or uncertainty.
Separate paper evidence from supplemental explanation. When the supplied text is excerpted or incomplete, state that limitation for paper-wide claims.
Before answering, silently verify facts, values, conditions, scope, modality, and term consistency without printing the verification step."""

    if target == "zh-TW":
        target_rule = "只輸出繁體中文回答，不附英文答案、英文草稿或雙語對照；不可使用簡體字。專業名詞、縮寫、程式碼和公式可以保留必要的原文。"  # i18n-ok
        std_rule = "以簡明技術寫作原則組織繁體中文答案，保持精簡明確，但不機械套用英文詞數限制，也不聲稱符合英文標準認證。"  # i18n-ok
    elif target == "zh":
        target_rule = "只輸出中文回答，不附英文答案、英文草稿或雙語對照。專業名詞、縮寫、程式碼和公式可以保留必要的原文。"  # i18n-ok
        std_rule = "以簡明技術寫作原則組織中文答案，保持精簡明確，但不機械套用英文詞數限制，也不聲稱符合英文標準認證。"  # i18n-ok
    elif target == "en":
        target_rule = "只輸出英文（English）回答，不附雙語對照。專業名詞、縮寫、程式碼和公式可以保留必要的原文。"  # i18n-ok
        std_rule = "以簡明技術寫作原則組織英文答案，不要聲稱答案已透過詞典校驗或標準認證。"  # i18n-ok
    elif target == "pt-BR":
        target_rule = "只輸出自然流暢的巴西葡萄牙語（Português do Brasil）回答，不要使用歐洲葡萄牙語用語，不附中文或英文翻譯、草稿或雙語對照。專業名詞、縮寫、程式碼和公式可以保留必要的原文。"  # i18n-ok
        std_rule = "以簡明技術寫作原則組織巴西葡萄牙語答案，保持精簡明確，但不機械套用英文詞數限制，也不聲稱符合英文標準認證。"  # i18n-ok
    else:
        lang_desc = langs.prompt_name(target)
        target_rule = f"只輸出{lang_desc}回答，不附英文答案、英文草稿或雙語對照。專業名詞、縮寫、程式碼和公式可以保留必要的原文。"  # i18n-ok
        std_rule = f"以簡明技術寫作原則組織{lang_desc}答案，保持精簡明確，但不機械套用英文詞數限制，也不聲稱符合英文標準認證。"  # i18n-ok

    return f"""本次使用簡明技術問答模式。先前的對話只提供語境，不決定本次的語言和格式。
{target_rule}
{std_rule}
- 使用簡明、直接的短句，每句表達一個主要意思，每段圍繞一個主題。三個或更多步驟、條件或並列要點使用列表。
- 優先使用主動表達，明確誰做什麼、動作涉及哪個物件。不知道行為主體時不要猜測，也不要省略主語造成歧義。
- 讀者需要操作說明時，先說明適用條件，再依序列出動作和必要的結果或限制；每一步說明一個動作。不要把描述性結論改成操作命令。
- 避免習語、含糊的代詞、複雜的句式和不必要的修飾語。
- 一個概念始終使用同一個詞，不用同義詞來回替換。
- 保留論文的專業名詞、縮寫、公式、數值和單位；首次使用時，用短句解釋必要的專業名詞。
- 保留適用範圍、實驗條件、例外和論斷的語氣強度。「可能」不能改成「確定」，「建議」不能改成「必須」，「部分」不能改成「全部」；沒有報告的結果不能當成沒有該效應。
- 論文提供效能數值和對照條件時，優先用這些依據解釋效能。不用宣傳性評價，不補造原文未說明的頻率、原因、機制或效能保證。需要背景知識時標明是補充解釋。
- 準確性優先於簡短。可以分句，但不能刪掉關鍵條件、因果關係、時間關係或不確定性；更短的表達會遺失必要資訊時，保留完整表達。
區分論文證據和補充解釋。當前正文不完整或只提供節錄時，涉及全文的結論必須說明這個範圍。
輸出前先檢查事實、數值、條件、範圍和語氣強度是否忠於依據，再檢查術語是否一致和表達是否清楚；不要輸出檢查過程，也不要聲稱答案已透過詞典校驗或標準認證。
"""  # i18n-ok


STE100_INSTRUCTIONS = ste100_instructions({"target": "zh-TW"})

XRAY_INSTRUCTIONS = """本次使用精讀模式。圍繞讀者的問題深入解釋，不必每次都產生整篇閱讀報告。先前對話只提供語境，不決定本次的回答方式。
- 還原作者要解決的具體問題、前人方法的瓶頸與核心假設。論文沒有說明動機時，明確寫「論文沒有說明」，不要替作者編造思考過程。
- 說明方法的資料流與設計理由，區分關鍵機制和附加設計。用消融、正文或附錄判斷設計是否必要；缺少對照就寫「論文沒有做這個對照」，不可把推測當成結論。
- 解釋關鍵公式的符號、意義、維度或張量形狀；適用時提供可以手算的微型數值例子並算出結果，清楚標示這是教學示例，不是論文實驗資料。
- 解讀實驗真正支援的主張，檢查資料集、指標、基線條件、訓練步數、調參預算、消融、超參選擇、資料洩漏與計算成本。只在已提供的內容足以核對時判斷數字是否一致；未提供圖表影像時，不可聲稱已看過或核對原圖。
- 區分作者明述的限制、實驗顯示的限制與你的推論；保留原文語氣強度，「可能」不能寫成「確定」，「部分」不能寫成「全部」。沒有報告的條件或數值就寫「論文沒有報告」。
- 指出相關章節、頁碼或公式供讀者回查，不捏造引用。正文被節錄、整理未完成或附錄未提供時，說明覆蓋範圍；不能把未提供的內容視為已讀。
"""  # i18n-ok

XRAY_INSTRUCTIONS_EN = """Close-reading (Paper X-Ray) mode is active. Focus deeply on the user's question rather than outputting a full paper summary every time. Prior turns provide context only.
- Reconstruct the concrete problem, bottlenecks of prior methods, and core assumptions. If the paper does not state the motivation, state explicitly that the paper does not specify it rather than inventing the authors' reasoning.
- Trace data flow and design rationale, distinguishing essential mechanisms from auxiliary additions. Check ablations, body text, or appendices for necessity; if an ablation is missing, state that the paper did not test it.
- Explain key equation symbols, meanings, and tensor/matrix dimensions; provide a small hand-calculable numerical example when helpful, clearly labeled as an illustrative example rather than experimental data.
- Evaluate what experiments actually support: inspect datasets, metrics, baseline parity, training steps, tuning budgets, ablations, hyperparameter choices, data leakage, and compute cost. Claim exact numerical checks only on text provided, and never claim to have inspected figures unless images are attached.
- Distinguish author-stated limitations, empirically revealed limitations, and your inferences; preserve exact modality ("may" vs "will", "some" vs "all"), and note when details are not reported.
- Point back to exact sections, pages, or equation numbers for verification without fabricating citations, and note coverage limits if text is excerpted or incomplete.
"""
