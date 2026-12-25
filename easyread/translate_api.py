"""整篇翻譯入口：繼續確認中的任務、重試失敗頁、給已整理的原文補譯文。"""
from __future__ import annotations

from . import paperdata, translate
from .i18n import tr


def enqueue(jobs, ws, body: dict) -> dict:
    last = ws.load("job") or {}
    pending = last.get("state") == "confirm"
    explicit = body.get("pages") is not None
    pages = paperdata.parse_pages(body["pages"]) if explicit else None
    if explicit:
        meta = (ws.load("paper") or {}).get("meta") or {}
        total_pages = int(meta.get("page_count") or len(meta.get("pages") or []) or 0)
        if not pages:
            raise ValueError(
                tr("請輸入 1 到 {max} 之間的有效頁碼範圍", max=total_pages) if total_pages
                else tr("頁碼格式不正確，請輸入例如 12-14 或 3, 5-7")
            )
        if total_pages and any(n < 1 or n > total_pages for n in pages):
            raise ValueError(tr("請輸入 1 到 {max} 之間的有效頁碼範圍", max=total_pages))
    cap_check = False
    scope = body.get("scope") or (last.get("scope") if pending else None)
    read = bool(last.get("read")) if pending else bool(body.get("read"))
    model = (last.get("model") or "") if pending else str(body.get("model") or "")
    target = (last.get("target") or "") if pending else ""
    if pending and not explicit:
        # 確認的是等待時已算好的頁，不能因為後來又整理了原文而擴大範圍。
        pages = last.get("pages")
        cap_check = last.get("cap_check") is True
        if pages is not None and body.get("scope") and scope != last.get("scope"):
            selected = translate.scope_pages(ws, scope)
            if selected is not None:
                pages = [n for n in pages if n in selected]
                cap_check = False  # 使用者已選擇更小的明確範圍。
    sentence_pages = []
    if body.get("boundaries"):
        pages = [int(n) for n in (ws.load("paper").get("translation") or {}).get("boundary_pending", [])]
        sentence_pages = list(pages)
        read, model, target = False, "", ""
    elif body.get("failed"):
        pages = sorted(int(k) for k in (last.get("failed") or {})) or None
        sentence_pages = [int(n) for n in (last.get("boundary_failed") or [])]
        read, model, target = bool(last.get("read")), last.get("model") or "", last.get("target") or ""
    elif body.get("en"):
        read = False
        if not explicit and not pending:
            pages = sorted(set((ws.load("paper").get("translation") or {}).get("en_pages", [])))
            cap_check = True  # 系統生成的頁計劃仍需確認；使用者親自填 pages 才豁免。
    jobs.enqueue(ws, pages=pages, translate_after=True, scope=scope, read=read, model=model,
                 confirmed=body.get("confirmed") is True, target=target, cap_check=cap_check,
                 **({"sentence_pages": sentence_pages} if sentence_pages else {}))
    return {"ok": True}
