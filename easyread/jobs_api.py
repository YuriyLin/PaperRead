"""後臺任務的批次介面：一鍵停止翻譯。單篇的取消仍走 /api/p/<id>/cancel。"""
from __future__ import annotations

from .i18n import tr


def post(app, path: str, body: dict):
    if path == "/api/jobs/stop":  # ids 不給就是全部
        ids = body.get("ids")
        if ids is not None and not (isinstance(ids, list) and all(isinstance(i, str) for i in ids)):
            raise ValueError(tr("ids 必須是字串陣列"))
        return {"stopped": app.jobs.stop_model_work(ids)}
    return None


POST = {"/api/jobs/stop"}
