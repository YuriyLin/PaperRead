import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from easyread.jobs import Jobs
from easyread.library import Library
from easyread.store import Workspace, write_json_atomic


class StopWorker(Exception):
    pass


class JobsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.lib = Library(Path(self.tmp.name))
        root = self.lib.root / "paper0001"
        root.mkdir()
        self.ws = Workspace(root)
        write_json_atomic(self.ws.paper_path, {"meta": {"pages": [{"n": 1}], "page_count": 1}})
        with patch("easyread.jobs.threading.Thread.start"):
            self.jobs = Jobs(self.lib)

    def drain(self, small=False):
        for queue in (self.jobs.small, self.jobs.looks) if small else (self.jobs.bulk,):
            self.drain_one(queue)

    def drain_one(self, queue):
        get = queue.get

        def next_job():
            if queue.empty():
                raise StopWorker()
            return get()
        with patch.object(queue, "get", side_effect=next_job), self.assertRaises(StopWorker):
            self.jobs._bulk_loop() if queue is self.jobs.bulk else self.jobs._small_loop(queue)

    def test_duplicate_enqueue_preserves_queued_and_running_task(self):
        self.jobs.enqueue(self.ws, pages=[1])
        for state in ("queued", "running"):
            self.jobs._write(self.ws, state=state, message="original")
            before = self.ws.load("job")
            with self.assertRaisesRegex(ValueError, "已有任務"):
                self.jobs.enqueue(self.ws, pages=[2])
            self.assertEqual(self.ws.load("job"), before)
            self.assertEqual(self.jobs.bulk.qsize(), 1)

    def test_worker_marks_running_before_starting_work(self):
        self.jobs.enqueue(self.ws, pages=[1])

        def run(ws, job, cancel):
            self.assertEqual(ws.load("job")["state"], "running")
            with self.assertRaises(ValueError):
                self.jobs.enqueue(ws, pages=[2])
            self.jobs._write(ws, state="done")
        with patch.object(self.jobs, "_run_bulk", side_effect=run):
            self.drain()
        self.assertEqual(self.ws.load("job")["state"], "done")
        self.assertNotIn(self.ws.id, self.jobs.cancels)

    def test_cancel_during_preparation_is_not_reported_done(self):
        write_json_atomic(self.ws.paper_path, {"meta": {}})
        self.jobs.enqueue(self.ws, translate_after=False)
        with patch("easyread.jobs.config.load", return_value={"engine": "none"}), \
                patch("easyread.jobs.translate.prepare", side_effect=lambda ws: self.jobs.cancel(ws.id)):
            self.drain()
        self.assertEqual(self.ws.load("job")["state"], "cancelled")

    def test_cancelled_queue_entry_is_skipped_and_can_be_retried(self):
        self.jobs.enqueue(self.ws, translate_after=False)
        self.jobs.cancel(self.ws.id)
        with patch.object(self.jobs, "_run_bulk") as run:
            self.drain()
        run.assert_not_called()
        self.jobs.enqueue(self.ws, translate_after=False)
        with patch.object(self.jobs, "_run_bulk", side_effect=lambda ws, job, ev: self.jobs._write(ws, state="done")) as run:
            self.drain()
        run.assert_called_once()

    def test_resume_finishes_before_workers_start(self):
        write_json_atomic(self.ws.root / "job.json", {"state": "running", "pages": [1]})
        states = []
        with patch("easyread.jobs.threading.Thread.start", side_effect=lambda: states.append(self.ws.load("job")["state"])):
            resumed = Jobs(self.lib)
        self.assertEqual(states, ["queued"] * 3)  # full translations, small jobs, quick looks
        self.assertEqual(resumed.bulk.qsize(), 1)

    def test_small_job_ids_are_unique_with_frozen_clock(self):
        with patch("time.time", return_value=1):
            ids = {self.jobs.submit_small("answer", self.ws.id, note="n1")["id"] for _ in range(10)}
        self.assertEqual(len(ids), 10)

    def test_retry_button_and_restart_schedule_only_saved_boundary_sentence(self):
        from easyread import translate_api
        from easyread.sentence_repair import PendingSentence
        write_json_atomic(self.ws.paper_path, {"meta": {"pages": [{"n": 1}, {"n": 2}]}, "blocks": [],
                          "translation": {"done_pages": [1, 2], "boundary_pending": [2]}})
        self.jobs.enqueue(self.ws)
        with patch("easyread.jobs.config.load", return_value={"engine": "codex"}), \
                patch("easyread.jobs.translate.translate_pages", side_effect=[{2: PendingSentence("quota")}, {}]) as run:
            self.drain()
            self.assertEqual(self.ws.load("job")["boundary_failed"], [2])
            translate_api.enqueue(self.jobs, self.ws, {"failed": True})
            self.jobs.bulk.get_nowait()
            self.jobs._write(self.ws, state="running")
            self.jobs._resume()
            self.drain()
        self.assertEqual([(c.args[2], c.kwargs) for c in run.call_args_list], [([], {"repair_only": [2]})] * 2)
        self.assertEqual(self.ws.load("job")["state"], "done")

    def test_removed_paper_does_not_leave_small_job_queued_forever(self):
        job = self.jobs.submit_small("answer", self.ws.id, note="n1")
        self.lib.trash(self.ws.id)
        self.drain(small=True)
        self.assertEqual(self.jobs.small_status()[0]["state"], "error")
        self.assertIn("已移除", job["message"])

    LOOK = '{"about": "談  稀疏路由", "problem": "太慢", "approach": "", "finding": "快 $2\\\\times$", "audience": "做模型壓縮的人", "extra": 1}'

    def look(self, answer=LOOK, text="We propose sparse routing. " * 20, engine="codex"):
        """Import with a quick look and run both queues; the prompts the model saw."""
        prompts = []

        def run(cfg, prompt, *args):
            prompts.append(prompt)
            return answer
        folder = self.ws.root / "extract"
        folder.mkdir(exist_ok=True)
        for n, body in ((1, text), (2, "SECOND PAGE"), (3, "THIRD PAGE")):
            (folder / f"page-{n:03d}.txt").write_text(body, encoding="utf-8")
        with patch("easyread.jobs.config.load", return_value={"engine": engine}), patch("easyread.engines.run", side_effect=run), \
                patch("easyread.jobs.translate.translate_pages") as translate_pages:
            self.jobs.enqueue(self.ws, translate_after=False, overview=True)
            self.drain()
            self.drain(small=True)
        translate_pages.assert_not_called()
        return prompts

    def test_quick_look_reads_the_first_pages_only(self):
        prompt, = self.look()
        self.assertIn("SECOND PAGE", prompt)
        self.assertNotIn("THIRD PAGE", prompt)
        look = self.lib.summary(self.ws)["overview"]
        self.assertEqual((look["about"], look["finding"], look["approach"], look["pages"]), ("談 稀疏路由", r"快 $2\times$", "", 2))
        self.assertNotIn("extra", look)
        self.assertEqual(self.ws.load("job")["state"], "done")

    def test_quick_look_is_not_asked_without_a_model_or_when_translating(self):
        self.assertEqual(self.look(engine="none"), [])
        self.jobs.enqueue(self.ws, translate_after=True, overview=True)
        self.assertFalse(self.ws.load("job")["overview"])

    def test_failed_quick_look_keeps_the_paper_and_the_earlier_one(self):
        self.look()
        for answer, text in (("{}", "x" * 300), (self.LOOK, "scan")):
            self.look(answer, text)
            self.assertEqual(self.jobs.small_status(self.ws.id)[0]["state"], "error")
            self.assertEqual(self.ws.load("job")["state"], "done")
            self.assertEqual(self.lib.summary(self.ws)["overview"]["problem"], "太慢")

    def test_asking_twice_joins_the_quick_look_under_way(self):
        first = self.jobs.submit_small("overview", self.ws.id, model="")
        self.assertEqual(self.jobs.submit_small("overview", self.ws.id, model="")["id"], first["id"])
        self.assertEqual(self.jobs.looks.qsize(), 1)

    def test_a_long_batch_of_quick_looks_can_all_be_stopped_and_does_not_hold_up_questions(self):
        ids = [self.jobs.submit_small("overview", f"paper{n:04d}")["id"] for n in range(80)]
        self.jobs.submit_small("answer", self.ws.id, note="n1")
        self.assertEqual((self.jobs.looks.qsize(), self.jobs.small.qsize()), (80, 1))
        self.assertTrue(self.jobs.busy())
        self.assertTrue(all(self.jobs.cancel_small(i) for i in ids))
        self.assertEqual({j["state"] for j in self.jobs.small_status() if j["kind"] == "overview"}, {"cancelled"})
        with patch("easyread.overview.generate") as generate:
            self.drain(small=True)
        generate.assert_not_called()
        for _ in range(60):  # finished ones make room again
            self.jobs.submit_small("answer", self.ws.id, note="n1")
        self.assertFalse(any(j["kind"] == "overview" for j in self.jobs.small_status()))
