"""Technical deep audit / X-Ray analysis for library papers."""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .. import chat_models, config, engines, headings, usage
from ..i18n import tr
from ..store import write_json_atomic
from . import tasks, obsidian_export

MAX_TEXT_CHARS = 48000


def _safe_report(report, phase: str, done: int, total: int, message: str, **kwargs):
    try:
        report(phase, done, total, message, **kwargs)
    except TypeError:
        report(phase, done, total, message)


def build_audit_prompt(meta: dict | None, text: str = "", focus: str = "") -> str:
    from .. import langs, i18n
    lang_desc = langs.reply_lang(meta)
    target = (meta or {}).get("target")

    if target == "pt-BR" or (not target and i18n.lang() == "pt-BR"):
        base = """Você é um auditor técnico acadêmico com padrão de revisor sênior (Senior Peer Reviewer / Area Chair).
Sua tarefa é conduzir uma análise técnica objetiva, rigorosa e crítica do artigo abaixo.

[Princípios centrais]
1. Escreva todo o relatório em português do Brasil (Português do Brasil), evitando termos de português europeu. Mantenha termos técnicos acadêmicos consagrados (ex.: Transformer, Ablation, Zero-shot, Backpropagation) em inglês ou acompanhados do termo original entre parênteses.
2. Adote tom rigoroso e crítico, sem elogios vazios. Separe com clareza as afirmações dos autores (Claims) das evidências experimentais (Evidence). Se houver saltos lógicos ou falta de evidência, aponte diretamente.
3. Fórmulas matemáticas: use apenas $TeX$ inline e $$TeX$$ em bloco isolado. Não use \\( \\) nem \\[ \\]. Use `aligned` para derivações em múltiplas linhas.
4. Citações internas: indique seção ou página (ex.: "Seção 3.2", "Tabela 2, p. 5") sem inventar referências. Quando um detalhe faltar, escreva explicitamente "Não informado no artigo".

[Estrutura obrigatória] Desenvolva o relatório usando títulos de nível 2 (##):

## 1. Hipóteses centrais e alinhamento com as evidências
- Extraia de 1 a 3 afirmações centrais (Core Claims) e inovações propostas no resumo e na introdução.
- Compare cada afirmação com a argumentação e os experimentos, classificando o suporte como "Fortemente suportado", "Parcialmente suportado" ou "Salto inferencial".
- Aponte generalizações excessivas, linguagem promocional ou alegações sem verificação experimental direta.

## 2. Auditoria de estudos de ablação (Ablation Audit)
- Separe os ganhos da arquitetura principal daqueles vindos de truques de engenharia (data augmentation, agendamento de taxa de aprendizado, regularização etc.).
- Avalie a sensibilidade aos componentes críticos com os números reportados.
- Indique controles ou ablações ausentes que deveriam ter sido executados.

## 3. Dedução passo a passo de fórmulas-chave e exemplo numérico (Formula & Toy Example)
- Escolha 1 ou 2 equações centrais e explique cada variável, operador e dimensão de tensor.
- Apresente um exemplo numérico didático calculado manualmente (ex.: vetores ou matrizes 2D simples), mostrando cada etapa intermediária até o resultado final. Indique claramente que se trata de um exemplo ilustrativo.

## 4. Condições experimentais, justiça dos baselines e revisão de dados
- Avalie se as métricas escolhidas realmente refletem o problema central ou se favorecem o método proposto.
- Verifique se os baselines são competitivos e se tiveram orçamento equivalente de treino, parâmetros e ajuste de hiperparâmetros.
- Examine riscos de vazamento de dados (data leakage), overfitting no teste e se os autores reportaram tempo de treino, FLOPs e latência de inferência.

## 5. Limitações, condições de contorno e pontos cegos
- Separe limitações reconhecidas pelos autores daquelas implícitas nos dados experimentais.
- Identifique modos de falha em casos extremos, fora da distribuição (OOD) ou em produção real.
- Destaque desafios em aberto e direções futuras relevantes.
"""
        prompt = base + (f"\n\n[Texto completo do artigo]\n{text}" if text else "")
        if focus.strip():
            prompt += f"\n\n[Foco especial solicitado pelo leitor]\n{focus.strip()}\nAlém das 5 dimensões acima, inclua ao final a seção \"## 6. Análise aprofundada do foco solicitado\"."
        return prompt

    if target == "en" or "英文" in lang_desc or "English" in lang_desc or i18n.lang() == "en":  # i18n-ok
        lang_rule = "1. Please output the entire report in English. Use standard academic English terminology (e.g., Transformer, Ablation, Zero-shot, Backpropagation)."  # i18n-ok
    elif target == "zh-TW" or lang_desc == langs.prompt_name("zh-TW"):
        lang_rule = "1. 全文一律使用繁體中文（臺灣習慣用語），學術專有名詞（如 Transformer、Ablation、Zero-shot、Backpropagation 等）保留標準英文或附括號原文；不可使用簡體字。"  # i18n-ok
    elif target == "zh" or lang_desc == "中文":  # i18n-ok
        lang_rule = "1. 全文一律使用中文，學術專有名詞（如 Transformer、Ablation、Zero-shot、Backpropagation 等）保留標準英文或附括號原文。"  # i18n-ok
    else:
        lang_rule = f"1. 全文一律使用{lang_desc}回答，學術專有名詞（如 Transformer、Ablation、Zero-shot、Backpropagation 等）保留標準英文或附括號原文。"  # i18n-ok

    base = f"""你是一位具備頂尖同行評審（Senior Peer Reviewer / Area Chair）標準的學術技術審計員。
你的任務是對以下論文進行客觀、深度、技術性的全面審查與剖析。

【核心原則】
{lang_rule}
2. 秉持「嚴謹批判、不講客套」的態度，拒絕空泛的讚美或套話；嚴格區分作者聲稱（Claim）與論文實證（Evidence）。若論文缺乏實質證據或推論跳躍，必須直接指明。
3. 數學公式：行內公式一律使用 $TeX$，獨立行間公式一律使用 $$TeX$$ 並單獨成行。不要使用 \\( \\) 或 \\[ \\]。公式內部保持乾淨，多行推導使用 aligned。
4. 引用位置：提及原文依據時標註章節名或頁碼（如「第 3.2 節」「第 5 頁表 2」），不要憑空捏造。若正文未提供某項資訊，明確註記「論文未報告」。

【報告結構】請嚴格依照以下 5 大維度展開詳細剖析，使用二級標題（##）：

## 1. 核心假說與實證對齊
- 精確提煉作者在摘要與引言中提出的 1~3 項核心假說（Core Claims）與方法創新點。
- 逐一對照正文論證與實驗結果，評估每項主張的實證支援強度（「充分支援」、「部分支援」或「存在推論跳躍」）。
- 指出作者是否有論述過於寬泛、宣傳性評價或未經直接實驗檢驗之處。

## 2. 消融實驗審計 (Ablation Audit)
- 核心架構機制 vs 輔助性技巧 (Engineering Tricks) 貢獻拆解：這篇論文的核心架構到底帶來了多少增益？哪些提升其實來自於資料增強、學習率排程、正規化等次要工程技巧？
- 關鍵元件敏感度：拿掉關鍵設計（如移除特定 Attention、特定 Loss 權重）後效能如何變化？列出關鍵資料。
- 對照組缺陷：審查作者是否缺少「應該做卻沒做」的控制組（Control Group）或消融對照？

## 3. 關鍵公式微型推導與數值示範 (Formula & Toy Example)
- 挑選本文最關鍵的 1~2 個核心數學公式，說明每個變數、運算子與張量形狀（Tensor Dimensions）的物理或統計意涵。
- 提供一組可手算的微型數值示例 (Toy Example)：設定極簡的具體數值（例如 2 個維度或 2 個 token 的小向量/小矩陣），一步步手算展示前向計算過程與每一步中間值，直至算出最終數值。明確標記這是教學示範，讓讀者看懂底層計算細節。

## 4. 實驗條件、基線公平性與資料審查
- 評估指標：所選用的指標（如 BLEU、Accuracy、FID 等）是否能真實反映該任務的核心痛點？是否有挑選有利指標的嫌疑？
- Baselines 公平性：對比的先前文獻是否為當下強基準？對照方法是否獲得了同等的訓練步數、參數量與超參數調優預算？
- 資料與開銷：是否存在潛在的資料外洩 (Data Leakage) 或過擬合測試集的風險？作者是否如實報告了 GPU/TPU 訓練時長、FLOPs 與推論延遲？

## 5. 侷限性、邊界條件與潛在盲點
- 作者明示侷限 vs 隱含邊界：區分作者在 Conclusion/Limitation 中承認的問題，與實驗資料背後隱含的適用邊界。
- 失效模式 (Failure Modes)：在哪些邊界情況、極端分佈 (OOD) 或實際落地環境中，本方法很可能會失效？
- 未解的核心挑戰與未來延伸方向。
"""
    prompt = base + (f"\n\n【論文全文內容】\n{text}" if text else "")
    if focus.strip():
        prompt += f"\n\n【讀者特別關注的審查重點】\n讀者提出了本次剖析的特別焦點：{focus.strip()}\n請在完成上述 5 大維度分析的同時，在文末增加「## 6. 特別焦點深度回應」，專門針對讀者的焦點進行深度剖析。"
    return prompt


AUDIT_PROMPT_SYSTEM = build_audit_prompt({"target": "zh-TW"})

BUCKET_KEYWORDS = {
    "intro_bg": ("abstract", "introduction", "background", "related work", "overview", "motivation", "緒論", "引言", "背景", "相關工作", "概述"),
    "method_formula": ("method", "approach", "architecture", "formulation", "model", "proposed", "framework", "方法", "架構", "模型", "演算法", "公式", "推導"),
    "experiments_ablation": ("experiment", "result", "ablation", "benchmark", "evaluation", "setup", "baseline", "實驗", "結果", "消融", "評估", "基準"),
    "limitations_conclusion": ("limitation", "discussion", "conclusion", "future work", "broader impact", "侷限", "討論", "結論", "未來工作", "影響"),
    "appendix": ("appendix", "supplement", "supplementary", "proof", "附錄", "補充資料", "證明"),
}


def analyze_paper_sections(blocks: list[dict[str, Any]]) -> dict[str, Any]:
    """Bucket paper blocks into semantic categories so long papers preserve later sections."""
    buckets: dict[str, list[dict[str, Any]]] = {
        "intro_bg": [],
        "method_formula": [],
        "experiments_ablation": [],
        "limitations_conclusion": [],
        "appendix": [],
        "other": [],
    }
    current_bucket = "intro_bg"
    found_sections = set()
    max_page = 1

    for block in blocks:
        page = int(block.get("page") or 1)
        if page > max_page:
            max_page = page

        kind = block.get("type") or "paragraph"
        if kind == "references":
            continue

        if kind == "heading":
            h_text = " ".join(str(block.get(k) or "").lower() for k in ("en", "zh", "num"))
            matched = False
            for bucket_name, kws in BUCKET_KEYWORDS.items():
                if any(kw in h_text for kw in kws):
                    current_bucket = bucket_name
                    found_sections.add(bucket_name)
                    matched = True
                    break
            if not matched:
                current_bucket = "other"

        buckets[current_bucket].append(block)

    from .. import i18n
    is_pt = i18n.lang() == "pt-BR"
    section_labels = (
        {
            "intro_bg": "Resumo e Introdução",
            "method_formula": "Métodos e Fórmulas",
            "experiments_ablation": "Experimentos e Ablações",
            "limitations_conclusion": "Limitações e Discussão",
            "appendix": "Apêndice e Material Suplementar",
        }
        if is_pt else
        {
            "intro_bg": "摘要與引言",
            "method_formula": "方法與公式",
            "experiments_ablation": "實驗與消融",
            "limitations_conclusion": "限制與討論",
            "appendix": "附錄與補充",
        }
    )
    covered = [section_labels[k] for k in ("intro_bg", "method_formula", "experiments_ablation", "limitations_conclusion") if k in found_sections]
    uncovered = [section_labels[k] for k in ("intro_bg", "method_formula", "experiments_ablation", "limitations_conclusion") if k not in found_sections]
    if "appendix" in found_sections:
        covered.append(section_labels["appendix"])
    else:
        uncovered.append("Tabelas do apêndice e suplementos" if is_pt else "附錄部分表格與補充")

    if not covered:
        covered = ["Texto completo (sem divisão explícita em seções)" if is_pt else "全文段落（無明確章節結構）"]

    data_scope = (
        f"Texto completo págs. 1–{max_page} (cobrindo: {', '.join(covered)})"
        if is_pt else
        f"全文 1–{max_page} 頁（涵蓋：{'、'.join(covered)}）"
    )
    return {
        "covered_sections": covered,
        "uncovered_sections": uncovered,
        "data_scope": data_scope,
        "max_page": max_page,
        "buckets": buckets,
    }


def _format_blocks(blocks: list[dict[str, Any]], max_chars: int | None = None) -> str:
    lines = []
    total = 0
    section = "未標示章節"
    for block in blocks:
        kind = block.get("type") or "paragraph"
        if kind == "references":
            continue
        if kind == "heading":
            section = headings.label(block, "en", "zh") or section
            lines.append(f"\n[章節標題 p.{block.get('page') or '?'}] {section}")
            continue
        content = [str(block.get(k) or "").strip() for k in ("en", "caption_en", "tex")]
        if not any(content):
            content = [str(block.get(k) or "").strip() for k in ("zh", "caption_zh")]
        if kind == "list":
            content.extend(str(item.get("en") or item.get("zh") or "").strip() for item in block.get("items") or [])
        if kind == "table":
            content.extend(" | ".join(map(str, row)) for row in (block.get("head") or []) + (block.get("rows") or []))
        val = "\n".join(p for p in content if p)
        if val:
            entry = f"[{block.get('id') or '?'} p.{block.get('page') or '?'}] {val}"
            lines.append(entry)
            total += len(entry)
            if max_chars is not None and total >= max_chars:
                lines.append("...（本章節超過字數配額已節錄）...")
                break
    return "\n".join(lines)


def extract_paper_text(ws, max_chars: int = MAX_TEXT_CHARS) -> tuple[dict, str]:
    """Extract paper text. If total text fits within max_chars, include all blocks in order;
    if it exceeds max_chars, allocate proportional budgets across sections to prevent losing later chapters."""
    paper = ws.load("paper") or {}
    meta = paper.get("meta") or {}
    blocks = paper.get("blocks") or []

    if not blocks:
        return meta, ""

    title = meta.get("title_zh") or meta.get("title_en") or ws.id
    authors = meta.get("authors") or ""
    abstract = meta.get("abstract") or ""
    header_lines = [f"論文標題：{title}"]
    if authors:
        header_lines.append(f"作者：{authors}")
    if abstract:
        header_lines.append(f"摘要：\n{abstract}\n")
    header_text = "\n".join(header_lines)

    full_body = _format_blocks(blocks, max_chars=None)
    full_untruncated = f"{header_text}\n{full_body}".strip()
    if len(full_untruncated) <= max_chars:
        return meta, full_untruncated

    remaining_chars = max(1000, max_chars - len(header_text))
    analysis = analyze_paper_sections(blocks)
    buckets = analysis["buckets"]

    budgets = {
        "intro_bg": int(remaining_chars * 0.20),
        "method_formula": int(remaining_chars * 0.35),
        "experiments_ablation": int(remaining_chars * 0.35),
        "limitations_conclusion": int(remaining_chars * 0.10),
    }

    bucket_texts = []
    has_buckets = sum(1 for k in budgets if len(buckets.get(k) or []) > 0) >= 2
    if has_buckets:
        for k, budget in budgets.items():
            b_blocks = buckets.get(k) or []
            if b_blocks:
                b_text = _format_blocks(b_blocks, budget)
                if b_text.strip():
                    bucket_texts.append(b_text)
        if buckets.get("other"):
            other_text = _format_blocks(buckets["other"], int(remaining_chars * 0.10))
            if other_text.strip():
                bucket_texts.append(other_text)
        if buckets.get("appendix"):
            app_text = _format_blocks(buckets["appendix"], int(remaining_chars * 0.08))
            if app_text.strip():
                bucket_texts.append(app_text)
        body_text = "\n\n".join(bucket_texts)
        return meta, f"{header_text}\n\n{body_text}"

    # Fallback when paper has no recognizable section headings: keep head + middle + tail
    head_budget = int(remaining_chars * 0.45)
    tail_budget = remaining_chars - head_budget
    head_part = full_body[:head_budget]
    tail_part = full_body[-tail_budget:] if tail_budget > 0 else ""
    return meta, f"{header_text}\n{head_part}\n\n...（中間段落因超過字數上限已節錄）...\n\n{tail_part}"


def get_report(ws) -> dict | None:
    if not ws:
        return None
    rep = ws.load("report")
    if rep and isinstance(rep, dict) and rep.get("markdown"):
        return rep
    return None


def list_reports(lib) -> list[dict]:
    reports = []
    for ws in lib.all():
        rep = ws.load("report")
        if rep and isinstance(rep, dict) and rep.get("markdown"):
            meta = (ws.load("paper") or {}).get("meta") or {}
            item = ws.load("item") or {}
            reports.append({
                "paper_id": ws.id,
                "title": meta.get("title_zh") or meta.get("title_en") or item.get("title") or ws.id,
                "authors": meta.get("authors") or item.get("authors") or "",
                "year": meta.get("year") or item.get("year") or "",
                "venue": meta.get("venue") or item.get("venue") or "",
                "model": rep.get("model", ""),
                "created_at": rep.get("created_at", ""),
                "updated_at": rep.get("updated_at", ""),
                "focus": rep.get("focus", ""),
                "markdown": rep.get("markdown", ""),
            })
    return sorted(reports, key=lambda x: str(x.get("updated_at") or ""), reverse=True)


def delete_report(ws) -> dict:
    if not ws:
        raise ValueError(tr("找不到指定的論文"))
    report_file = ws.root / "report.json"
    if report_file.is_file():
        report_file.unlink()
    return {"ok": True, "paper_id": ws.id}


def current_task(root: Path, pid: str | None = None) -> dict | None:
    scope = tasks.scope_id(root)
    live = next((t for t in tasks.list_tasks(scope=scope)
                 if t.get("kind") == "deep-analysis" and (not pid or t.get("paper_id") == pid or t.get("key") == pid)), None)
    if live:
        return tasks.get(live["id"], scope=scope) or live
    return None


def start_deep_analysis_task(app, pid: str, model: str = "", focus: str = "") -> dict:
    ws = app.lib.ws(pid)
    if not ws:
        raise ValueError(tr("找不到指定的論文：{id}", id=pid))
    scope = tasks.scope_id(app.lib.root)
    previous_report = get_report(ws)

    def run(cancel, report):
        paper = ws.load("paper") or {}
        blocks = paper.get("blocks") or []
        if not blocks:
            raise ValueError(tr("論文尚未完成原文整理，無法進行深度剖析。"))

        analysis = analyze_paper_sections(blocks)
        data_scope = analysis["data_scope"]

        _safe_report(report, "read", 1, 4, tr("正在讀取論文原文與章節結構…"),
                     stage_label=tr("讀取全文"),
                     data_scope=data_scope,
                     preserved_previous=previous_report)

        meta, text = extract_paper_text(ws)
        if not text.strip():
            raise ValueError(tr("論文尚未完成原文整理，無法進行深度剖析。"))

        _safe_report(report, "audit", 2, 4, tr("正在進行深度技術審計與微型推導…"),
                     stage_label=tr("深度技術審計"),
                     data_scope=data_scope,
                     preserved_previous=previous_report)

        cfg = config.load()
        model_cfg, selected = chat_models.engine_cfg(cfg, model or (cfg.get("chat") or {}).get("default"))
        meter = usage.Meter(model_cfg.get("engine", ""))

        prompt = build_audit_prompt(meta, text, focus)

        answer = engines.run(engines.for_translation(model_cfg), prompt, app.lib.root, [], cancel, meter).strip()

        _safe_report(report, "save", 3, 4, tr("正在儲存深度剖析報告…"),
                     stage_label=tr("產生剖析報告"),
                     data_scope=data_scope,
                     preserved_previous=previous_report)

        now_iso = datetime.now(timezone.utc).isoformat()
        result_data = {
            "paper_id": ws.id,
            "title": meta.get("title_zh") or meta.get("title_en") or ws.id,
            "model": selected.get("name") or selected.get("id") or model or "",
            "created_at": now_iso,
            "updated_at": now_iso,
            "focus": focus,
            "markdown": answer,
        }
        write_json_atomic(ws.root / "report.json", result_data)

        _safe_report(report, "done", 4, 4, tr("深度剖析報告已完成！"),
                     stage_label=tr("剖析完成"),
                     data_scope=data_scope,
                     result_state="completed",
                     next_actions=["view"])
        return {"paper_id": pid, "result": result_data}

    task = tasks.submit("deep-analysis", run, retry_failed=True, scope=scope,
                        key=pid, paper_id=pid, preserved_previous=previous_report)
    return task


def apply_to_paper_note(ws, report_markdown: str) -> dict:
    if not ws:
        raise ValueError(tr("找不到指定的論文"))
    from .. import i18n
    reader = ws.load("reader") or {}
    current_note = (reader.get("paper_note") or {}).get("body") or ""
    now_str = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M")
    heading = f"## 🔬 Relatório de Análise Profunda do Artigo ({now_str})" if i18n.lang() == "pt-BR" else f"## 🔬 論文深度剖析報告（{now_str}）"
    section_text = f"\n\n---\n\n{heading}\n\n{report_markdown.strip()}\n"
    new_body = (current_note.rstrip() + section_text) if current_note.strip() else section_text.strip()
    res = ws.apply_reader_ops([{"op": "paper_note", "body": new_body}])
    return {"ok": True, "rev": res.get("rev")}


def export_to_obsidian(ws, report_data: dict) -> dict:
    if not ws:
        raise ValueError(tr("找不到指定的論文"))
    from .. import i18n
    meta = (ws.load("paper") or {}).get("meta") or {}
    title = meta.get("title_zh") or meta.get("title_en") or ws.id
    markdown = str(report_data.get("markdown") or "").strip()
    if not markdown:
        saved = get_report(ws)
        markdown = (saved or {}).get("markdown") or ""
    if not markdown:
        raise ValueError(tr("目前尚無可匯出的深度剖析報告"))
    stem = obsidian_export._safe_title(meta.get("title_en") or meta.get("title_zh") or ws.id, "Paper")
    suffix = "Análise Profunda" if i18n.lang() == "pt-BR" else "深度剖析"
    doc = {
        "id": f"paper:{ws.id}:deep_analysis",
        "kind": "deep-analysis",
        "paper_id": ws.id,
        "title": f"{title} - {suffix}",
        "filename": f"{stem}-deep-analysis",
        "body": markdown,
    }
    return obsidian_export.export_to_vault([doc])
