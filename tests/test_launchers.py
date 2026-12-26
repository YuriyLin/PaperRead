"""start.sh installs again only when pyproject.toml changed.  python -m unittest tests.test_launchers"""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SH = shutil.which("sh")

# Stand-ins for uv and the environment's Python: they only record what the launcher asked for.
FAKE_UV = """#!/bin/sh
echo "uv $1" >> calls.log
if [ "$1" = venv ]; then mkdir -p .venv/bin; cp fake-python .venv/bin/python; chmod +x .venv/bin/python; exit 0; fi
[ ! -e offline ]
"""
FAKE_PYTHON = """#!/bin/sh
echo "python $1" >> calls.log
if [ "$1" = -c ]; then [ ! -e broken ]; fi
"""


@unittest.skipUnless(SH, "needs a POSIX shell")
class StartShTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="paper read ")
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        shutil.copy(ROOT / "start.sh", self.dir / "start.sh")
        (self.dir / "bin").mkdir()
        self.write("bin/uv", FAKE_UV)
        self.write("fake-python", FAKE_PYTHON)
        self.write("pyproject.toml", 'version = "1"\n')

    def write(self, name, text):
        path = self.dir / name
        path.write_text(text, encoding="utf-8", newline="\n")
        path.chmod(0o755)

    def start(self):
        (self.dir / "calls.log").unlink(missing_ok=True)
        env = dict(os.environ, PATH=str(self.dir / "bin") + os.pathsep + os.environ["PATH"])
        done = subprocess.run([SH, "start.sh"], cwd=self.dir, env=env, capture_output=True, text=True, timeout=60)
        return done.returncode, (self.dir / "calls.log").read_text(encoding="utf-8").splitlines(), done.stderr

    def test_installs_first_then_only_after_the_package_list_changes(self):
        self.assertEqual(self.start()[:2], (0, ["uv venv", "uv pip", "python -m"]))
        self.assertEqual(self.start()[:2], (0, ["python -m"]))
        self.write("pyproject.toml", 'version = "2"\n')
        self.assertEqual(self.start()[:2], (0, ["uv pip", "python -m"]))
        self.assertEqual(self.start()[:2], (0, ["python -m"]))

    def test_environments_from_before_this_check_are_updated_once(self):
        self.start()
        (self.dir / ".venv" / "paperread-installed.toml").unlink()
        self.assertEqual(self.start()[:2], (0, ["uv pip", "python -m"]))
        self.assertEqual(self.start()[:2], (0, ["python -m"]))

    def test_failed_update_still_starts_and_retries_next_time(self):
        self.start()
        self.write("pyproject.toml", 'version = "2"\n')
        self.write("offline", "")
        for _ in range(2):
            code, calls, err = self.start()
            self.assertEqual((code, calls), (0, ["uv pip", "python -c", "python -m"]))
            self.assertIn("Could not update", err)
        self.write("broken", "")
        code, calls, _ = self.start()
        self.assertEqual((code, calls), (1, ["uv pip", "python -c"]))


if __name__ == "__main__":
    unittest.main()
