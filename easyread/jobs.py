"""背景任務：匯入後的渲染與整篇翻譯（一條佇列，狀態落在每篇的 job.json，重啟後接著做），
以及「讓模型回答我的問題 / 重譯這段」這類小任務（另一條佇列，不用等整篇翻譯）。"""
from __future__ import annotations

import queue
import threading
import time
from uuid import uuid4

from . import chat_models, config, langs, sentence_repair, timing, translate, usage
from .engines import Cancelled, EngineError
from .i18n import tr
from .library import Library
from .log import log
from .store import DataReadError, Workspace, now_iso


def engine_for(cfg: dict, model: str | None) -> dict:
    """匯入時選了「問 AI」名單裡的模型就用它，否則用設定裡的翻譯引擎。名單裡已經沒有這個模型了，也用翻譯引擎。"""
    m = next((x for x in chat_models.models(cfg) if x.get("id") == model), None) if model else None
    if not m:
        return cfg
    out, _ = chat_models.engine_cfg(cfg, model)
    o = cfg.get("openai") or {}
    if m["engine"] == "openai" and m.get("preset") == o.get("preset") and (m.get("model") or o.get("model")) == o.get("model"):
        out["openai"]["vision"] = o.get("vision", False)  # 和翻譯引擎是同一個模型：沿用「模型能看圖」
    return out


class Jobs:
    def __init__(self, lib: Library):
        self.lib = lib
        self.bulk: queue.Queue[str] = queue.Queue()
        self.small: queue.Queue[dict] = queue.Queue()
        self.looks: queue.Queue[dict] = queue.Queue()  # quick looks: many can wait here without holding up questions and retranslations
        self.cancels: dict[str, threading.Event] = {}
        self.small_cancels: dict[str, threading.Event] = {}
        self.recent: list[dict] = []  # 小任務的狀態，給頁面輪詢
        self.lock = threading.Lock()
        self._resume()
        for target, args in ((self._bulk_loop, ()), (self._small_loop, (self.small,)), (self._small_loop, (self.looks,))):
            threading.Thread(target=target, args=args, daemon=True).start()

    # ---------- 整篇 ----------
    def _write(self, ws: Workspace, **fields):
        def apply(job):
            job.update(fields)
            job["updated"] = now_iso()
        try:
            ws.update("job", apply)
        except FileNotFoundError:
            # 寫入期間整篇論文被刪：工作目錄沒了就跳過，目錄還在才丟擲。
            if ws.root.exists():
                raise

    def enqueue(self, ws: Workspace, pages: list[int] | None = None, translate_after: bool = True, scope: str | None = None,
                read: bool = False, model: str = "", confirmed: bool = False, target: str = "", cap_check: bool = False,
                sentence_pages=(), overview: bool = False):
        """pages=None：按 scope（all / body / range:A-B / first:N）翻譯還沒譯的頁。
        read：只讀原文，用模型把頁整理成段落、公式、表格，不翻譯；之後再翻譯時就地補中文。
        model：用「問 AI」名單裡的哪個模型（匯入時選的）；空著用設定裡的翻譯引擎。
        confirmed：只接受真正的 True；target：續跑時保留原任務的譯文語言。
        cap_check：pages 來自系統計劃而非使用者指定，仍檢查頁數上限並跳過已完成頁；
        overview：原頁準備好後，用前幾頁產生一份速覽（不翻譯時才用）。"""
        target = langs.valid(target) if target else langs.of_paper((ws.load("paper") or {}).get("meta"))
        def apply(job):
            if job.get("state") in ("queued", "running"):
                raise ValueError(tr("這篇論文已有任務在排隊或執行，請等它結束，或先取消再重試。"))
            job.update(type="read" if read and translate_after else "translate" if translate_after else "prepare",
                       state="queued", message=tr("排隊中"), pages=pages, scope=scope or "all", translate=translate_after, read=read, model=model or "",
                       confirmed=confirmed is True, target=target, cap_check=cap_check is True,
                       done=0, total=0, error="", failed={}, boundary_failed=[], sentence_pages=list(sentence_pages),
                       overview=bool(overview and not translate_after), updated=now_iso(), usage={})
            job.pop("page_cap", None)
        with self.lock:
            ws.update("job", apply)
            self.bulk.put(ws.id)

    def cancel(self, pid: str):
        with self.lock:
            ev = self.cancels.get(pid)
            if ev:
                ev.set()
            ws = self.lib.ws(pid)
            job = (ws.load("job") or {}) if ws else {}
            if job.get("state") == "queued":
                self._write(ws, state="cancelled", message=tr("已取消"))
            elif job.get("state") == "confirm":
                self._write(ws, state="done", message=tr("已匯入，未整理") if job.get("read") else tr("已匯入，未翻譯"))

    def stop_model_work(self, ids: list[str] | None = None) -> int:
        """一鍵停止：只停用模型的部分（翻譯、整理原文、等確認頁數的），原頁照樣渲染。
        還在排隊、原頁沒渲染的改成只渲染；ids 為空就是全部。返回停了幾篇。"""
        want = set(ids) if ids is not None else None
        n = 0
        with self.lock:
            for ws in self.lib.all():
                if want is not None and ws.id not in want:
                    continue
                job = ws.load("job") or {}
                state = job.get("state")
                if state not in ("queued", "running", "confirm") or not job.get("translate"):
                    continue
                n += 1
                if state == "running":
                    ev = self.cancels.get(ws.id)
                    if ev:
                        ev.set()
                elif state == "confirm":
                    self._write(ws, state="done", message=tr("已匯入，未整理") if job.get("read") else tr("已匯入，未翻譯"))
                elif (ws.load("paper") or {}).get("meta", {}).get("pages"):
                    self._write(ws, state="cancelled", message=tr("已取消"))
                else:  # 留在隊裡，輪到時只渲染原頁
                    self._write(ws, type="prepare", translate=False, read=False, message=tr("排隊中"))
        return n

    def _resume(self):
        for ws in self.lib.all():
            try:
                job = ws.load("job") or {}
            except DataReadError as e:
                # 損壞資料保留原樣以利修復；其他論文照常恢復排隊
                log.exception("Cannot resume task; unreadable data file: %s", e.path)
                continue
            if job.get("state") in ("queued", "running"):
                self._write(ws, state="queued", message=tr("排隊中（服務重新啟動後繼續）"))
                self.bulk.put(ws.id)

    def _bulk_loop(self):
        while True:
            pid = self.bulk.get()
            try:
                self._process_bulk(pid)
            except Exception:  # noqa: BLE001
                # 論文在排隊時被刪（工作目錄沒了）等情況，記一下就接著處理下一篇。
                log.exception("後臺任務出錯 %s", pid)

    def _process_bulk(self, pid: str):
        with self.lock:
            ws = self.lib.ws(pid)
            if not ws:
                return
            job = ws.load("job") or {}
            if job.get("state") != "queued":
                return
            cancel = self.cancels[pid] = threading.Event()
            try:
                self._write(ws, state="running", message=tr("正在開始任務"))
            except Exception:
                self.cancels.pop(pid, None)
                raise
        try:
            self._run_bulk(ws, job, cancel)
        except Cancelled:
            self._write(ws, state="cancelled", message=tr("已取消，已翻譯內容已保留"))
        except Exception as e:  # noqa: BLE001
            if cancel.is_set():  # 點了停止或模型呼叫被打斷：算已取消
                self._write(ws, state="cancelled", message=tr("已取消，已翻譯內容已保留"))
                return
            msg = str(e) if isinstance(e, (EngineError, KeyError, ValueError)) else f"{type(e).__name__}: {e}"
            self._write(ws, state="error", message=tr("發生錯誤。"), error=msg[:800])
            log.exception("後臺任務出錯 %s", pid)
            try:
                translate.journal(ws, f"Stopped due to error: {msg[:500]}")
            except OSError:
                pass
        finally:
            with self.lock:
                if self.cancels.get(pid) is cancel:
                    self.cancels.pop(pid, None)
            self.bulk.task_done()

    def _run_bulk(self, ws: Workspace, job: dict, cancel: threading.Event):
        cfg = engine_for(config.load(), job.get("model"))
        if job.get("target"):
            cfg = {**cfg, "target": langs.valid(job["target"])}
        if cancel.is_set():
            raise Cancelled()
        if not ws.load("paper").get("meta", {}).get("pages"):
            self._write(ws, state="running", message=tr("正在產生原頁影像、擷取文字"))
            translate.prepare(ws)
        if cancel.is_set():
            raise Cancelled()
        read = bool(job.get("read"))
        if not job.get("translate") or cfg.get("engine") == "none":
            self._write(ws, state="done", message=tr("已匯入（沒有可用的模型，先放原頁）") if read else tr("已匯入（未開啟自動翻譯）") if job.get("translate") else tr("已匯入"))
            if job.get("overview") and cfg.get("engine") != "none":
                self.submit_small("overview", ws.id, model=job.get("model") or "")
            return
        paper = ws.load("paper")
        all_pages = [p["n"] for p in paper["meta"]["pages"]]
        tl = paper.get("translation", {})
        # 只讀原文：跳過已經整理過（或已經譯過）的頁；翻譯：跳過已經有譯文的頁，只有原文的頁會補譯文
        skip = set(tl.get("done_pages", [])) if read else set(tl.get("done_pages", [])) - set(tl.get("en_pages", []))
        planned = job.get("pages") is not None
        wanted = job["pages"] if planned else translate.scope_pages(ws, job.get("scope")) or all_pages
        pages = wanted if planned and not job.get("cap_check") else [n for n in wanted if n not in skip]
        pending = set(tl.get("boundary_pending", []))
        sentence_only = set(job.get("sentence_pages", []))
        pages = [n for n in pages if n not in sentence_only]
        scope_set = set(wanted)
        repair = sorted(n for n in pending if n in sentence_only or
                        (n in scope_set or n - 1 in scope_set) and n not in pages and n - 1 not in pages)
        if not pages and not repair:
            self._write(ws, state="done", message=tr("選定範圍已整理完") if read else tr("選定範圍已譯完"))
            return

        cap = cfg.get("page_cap", 60)
        if type(cap) is not int or cap < 0:
            cap = 60  # 手改設定寫錯時仍按預設上限保護，不把錯誤值當作不限。
        check_cap = job.get("cap_check") or (not planned and (job.get("scope") or "all") in ("all", "body"))
        if cap > 0 and len(pages) > cap and check_cap and job.get("confirmed") is not True:
            with self.lock:
                if cancel.is_set():
                    raise Cancelled()
                self._write(ws, state="confirm", total=len(pages), page_cap=cap, pages=pages, cap_check=True,
                            message=tr("這篇要整理 {n} 頁，超過了你設的 {cap} 頁，確認後再開始", n=len(pages), cap=cap) if read
                            else tr("這篇要譯 {n} 頁，超過了你設的 {cap} 頁，確認後再開始", n=len(pages), cap=cap))
            return

        meter = usage.Meter(cfg.get("engine") or "")
        meter.timing = timing.Timeline()

        def report(done, total, message):
            if cancel.is_set():
                raise Cancelled()
            self._write(ws, state="running", done=done, total=total, message=message, usage=meter.snapshot())

        started = time.time()
        try:
            failed = translate.translate_pages(ws, cfg, pages, cancel, report, meter, read,
                                               **({"repair_only": repair} if repair else {}))
        finally:  # 取消、出錯也把已經花掉的記上
            run = meter.snapshot()
            if getattr(meter, "timing", None):
                run["timing"] = meter.timing.snapshot()
            if run["calls"]:
                ws.update("job", lambda j: j.update(usage=run, usage_total=usage.merge(j.get("usage_total"), run)))
        minutes = max(1, round((time.time() - started) / 60))
        if failed:
            first = next(iter(failed.values()))
            boundaries = [p for p, reason in failed.items() if isinstance(reason, sentence_repair.PendingSentence)]
            count = len(failed) - len(boundaries)
            message = []
            if count:
                message.append(tr("{n} 頁整理失敗", n=count) if read else tr("{n} 頁翻譯失敗", n=count))
            if boundaries:
                message.append(tr("{n} 處跨頁句待補", n=len(boundaries)))
            self._write(ws, state="partial", failed={str(k): v for k, v in failed.items()}, boundary_failed=boundaries,
                        error=first, message=tr("、").join(message))
        else:
            self._write(ws, state="done", failed={}, error="",
                        message=tr("跨頁句已核對") if repair and not pages else
                        tr("原文整理完成（{n} 頁，用時約 {m} 分鐘）", n=len(pages), m=minutes) if read
                        else tr("翻譯完成（{n} 頁，用時約 {m} 分鐘）", n=len(pages), m=minutes))

    # ---------- 小任務 ----------
    def submit_small(self, kind: str, pid: str, **kw) -> dict:
        job = {"id": "j" + uuid4().hex, "kind": kind, "pid": pid, "state": "queued", "message": tr("排隊中"),
               "done": 0, "total": 0, "at": now_iso(), **kw}
        with self.lock:
            if kind in ("formula-symbols", "overview"):  # asking again, or from a second window, joins the lookup under way
                active = next((j for j in self.recent if j["kind"] == kind and j["pid"] == pid and j["state"] in ("queued", "running")
                               and (j.get("scope"), j.get("key")) == (kw.get("scope"), kw.get("key"))), None)
                if active:
                    return self._public(active)
            # Unfinished jobs always stay, or a long batch could no longer be seen or stopped
            self.recent = [job] + [j for n, j in enumerate(self.recent) if n < 49 or j["state"] in ("queued", "running")]
        cancel_evt = self.small_cancels.setdefault(job["id"], threading.Event())
        if kind == "smart-annotate":
            try:
                from .research import tasks as rtasks
                scope = rtasks.scope_id(self.lib.root)
                rtasks.register_external(job["id"], "smart-annotate", scope=scope, key=pid, paper_id=pid,
                                         title=kw.get("title", ""), cancel_event=cancel_evt)
            except Exception:
                pass
        (self.looks if kind == "overview" else self.small).put(job)
        return self._public(job) if kind == "formula-symbols" else job

    @staticmethod
    def _public(job: dict) -> dict:
        """What the page sees: the looked-up symbol list is the worker's input and too large to poll."""
        return {k: v for k, v in job.items() if k != "request"}

    def cancel_small(self, job_id: str) -> bool:
        """取消仍在執行的小任務；已寫入的候選會保留。"""
        with self.lock:
            job = next((x for x in self.recent if x.get("id") == job_id), None)
            if not job or job.get("state") not in ("queued", "running"):
                return False
            self.small_cancels.setdefault(job_id, threading.Event()).set()
            if job.get("kind") == "overview" and job["state"] == "queued":  # nothing has started, so it is over at once
                job["state"], job["message"] = "cancelled", tr("已取消")
                return True
            job["message"], job["cancelling"] = tr("正在取消"), True
            if job.get("kind") == "smart-annotate":
                try:
                    from .research import tasks as rtasks
                    rtasks.update_external(job_id, state="cancelling", phase="cancelling", message=tr("正在取消工作…"))
                except Exception:
                    pass
            return True

    def small_status(self, pid: str | None = None) -> list[dict]:
        with self.lock:
            return [self._public(j) for j in self.recent if not pid or j["pid"] == pid]

    def busy(self) -> bool:
        """還有整篇翻譯或小任務沒做完（關頁自動退出時要等它們）。"""
        if self.cancels or not self.bulk.empty() or not self.small.empty() or not self.looks.empty():
            return True
        with self.lock:
            return any(j["state"] in ("queued", "running") for j in self.recent)

    def _small_loop(self, jobs: queue.Queue):
        while True:
            job = jobs.get()
            ws = self.lib.ws(job["pid"])
            if not ws:
                job["state"], job["message"] = "error", tr("文獻已移除，無法執行任務")
                with self.lock:
                    self.small_cancels.pop(job["id"], None)
                if job.get("kind") == "smart-annotate":  # otherwise the task monitor shows it as queued forever
                    from .research import tasks as rtasks
                    rtasks.update_external(job["id"], state="failed", phase="failed", message=job["message"])
                continue
            with self.lock:
                if job["state"] == "cancelled":  # while it was still waiting
                    self.small_cancels.pop(job["id"], None)
                    continue
                cancel = self.small_cancels.setdefault(job["id"], threading.Event())
                job["state"], job["message"] = "running", tr("模型思考中")
            if job.get("kind") == "smart-annotate":
                try:
                    from .research import tasks as rtasks
                    rtasks.update_external(job["id"], state="running", phase="running", message=tr("模型思考中"))
                except Exception:
                    pass
            try:
                if cancel.is_set():
                    raise Cancelled()
                cfg = config.load()
                if job["kind"] == "answer":
                    translate.answer(ws, cfg, job["note"], None)
                elif job["kind"] == "retranslate":
                    translate.retranslate(ws, cfg, job["key"], job.get("hint", ""), None)
                elif job["kind"] == "retranslate-table":
                    translate.retranslate_table(ws, cfg, job["key"], job.get("hint", ""), cancel)
                elif job["kind"] == "smart-annotate":
                    from . import smart_annotations

                    def on_progress(done_chunks: int, total_chunks: int, count: int) -> None:
                        with self.lock:
                            job["done"] = done_chunks
                            job["total"] = total_chunks
                            job["saved"] = count
                            if total_chunks > 0:
                                if done_chunks < total_chunks:
                                    job["message"] = f"正在分析第 {done_chunks + 1} / {total_chunks} 批..."  # i18n-ok
                                else:
                                    job["message"] = tr("完成")
                            if job.get("kind") == "smart-annotate":
                                try:
                                    from .research import tasks as rtasks
                                    rtasks.update_external(job["id"], done=done_chunks, total=total_chunks, message=job["message"])
                                except Exception:
                                    pass

                    result = smart_annotations.generate(
                        ws, scope=job.get("scope", "all"), section_id=job.get("section_id", ""),
                        mode=job.get("mode", "auto"), purpose=job.get("purpose", ""),
                        intensity=job.get("intensity", "standard"),
                        model_id=job.get("model", ""), cancel=cancel,
                        on_progress=on_progress,
                    )
                    job["result"] = result
                    job["done"] = job.get("total", 0)
                elif job["kind"] == "formula-symbols":
                    from . import formula_symbols

                    def on_symbols(done_chunks: int, total_chunks: int) -> None:
                        with self.lock:
                            job.update(done=done_chunks, total=total_chunks)

                    job["result"] = formula_symbols.generate(ws, job["request"], model_id=job.get("model", ""),
                                                             cancel=cancel, on_progress=on_symbols)
                elif job["kind"] == "overview":
                    from . import overview
                    overview.generate(ws, engine_for(cfg, job.get("model")), cancel, usage.Meter(cfg.get("engine") or ""))
                if cancel.is_set():
                    raise Cancelled()
                job["state"], job["message"] = "done", tr("完成")
                if job.get("kind") in ("retranslate", "retranslate-table", "smart-annotate"):
                    try:
                        from .research import index as rindex
                        rindex.schedule_sync(self.lib, paper_id=job["pid"])
                    except Exception:
                        pass
                if job.get("kind") == "smart-annotate":
                    try:
                        from .research import tasks as rtasks
                        rtasks.update_external(job["id"], state="completed", phase="completed", done=job.get("total", 0),
                                               message=tr("完成"), result=job.get("result"))
                    except Exception:
                        pass
            except Cancelled:
                job["state"], job["message"] = "cancelled", tr("已取消")
                if job.get("kind") == "smart-annotate":
                    try:
                        from .research import tasks as rtasks
                        rtasks.update_external(job["id"], state="cancelled", phase="cancelled", message=tr("已取消"))
                    except Exception:
                        pass
            except Exception as e:  # noqa: BLE001
                job["state"], job["message"] = "error", str(e)[:500]
                if job.get("kind") == "smart-annotate":
                    try:
                        from .research import tasks as rtasks
                        rtasks.update_external(job["id"], state="failed", phase="failed", message=str(e)[:500])
                    except Exception:
                        pass
                log.exception("小任務出錯 %s", job.get("kind"))
            finally:
                with self.lock:
                    self.small_cancels.pop(job["id"], None)
