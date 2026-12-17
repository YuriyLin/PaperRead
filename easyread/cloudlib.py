"""文獻庫位置切換：只複製，核對完成才更新配置；舊庫和目標已有檔案都保留。"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import socket
import stat
import uuid
from pathlib import Path

from . import config
from .cloudlib_detect import detect, target_path  # noqa: F401
from .i18n import tr
from .log import log
from .store import read_json, write_json_atomic

MIGRATION_MARKER = ".easyread-migration.json"
STAGING_PREFIX = ".easyread-copy-"


class Incomplete(ValueError):
    """目標裡留著本機一次沒完成的遷移；頁面可以提供“清理”。"""

    def __init__(self, root: Path):
        self.path = str(root)
        super().__init__(tr("目標文獻庫遷移未完成（{path}），可以先清理未完成的遷移；原文獻庫仍然保留", path=str(root)))


def _incomplete(root: Path) -> bool:
    marker = root / MIGRATION_MARKER
    if not marker.exists() and not marker.is_symlink():
        return False
    try:
        if _linked(marker):
            return True
        data = read_json(marker, {})
        # ready 先於配置切換寫入，表示目標已完整發布；不比較路徑，同一個網盤目錄在另一臺電腦上路徑不同。
        if data.get("state") == "ready":
            return False
        # 別的電腦留下的標記隨網盤同步過來：那邊的事，這裡只是普通文獻庫，不攔。
        host = data.get("host")
        return not (host and host != socket.gethostname())
    except (OSError, ValueError, AttributeError):
        return True


def _writable(folder: Path) -> bool:
    """只試一次：tempfile 在 Windows 上遇到沒許可權的目錄會重試 TMP_MAX（約 21 億）次，後端就卡死了。"""
    probe = folder / f".easyread-probe-{uuid.uuid4().hex}"
    try:
        fd = os.open(probe, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except OSError:
        return False
    os.close(fd)
    try:
        probe.unlink()
    except OSError:
        pass
    return True


def _linked(path: Path) -> bool:
    info = path.lstat()
    # 雲端佔位檔案也帶 REPARSE_POINT，不能一律拒絕；只拒絕符號連結和目錄聯接。
    return stat.S_ISLNK(info.st_mode) or getattr(info, "st_reparse_tag", 0) in (0xA0000003, 0xA000000C)


def _manifest(root: Path) -> dict[str, tuple[int, int]]:
    """逐級檢查再遍歷，不能讓連結把範圍帶出論文目錄。"""
    files = {}
    if _linked(root):
        raise ValueError(tr("文獻庫中有符號連結或目錄聯接，請改用普通資料夾：{path}", path=str(root)))
    if root.is_file():
        s = root.stat()
        return {".": (s.st_size, s.st_mtime_ns)}

    def walk(folder):
        if _linked(folder):
            raise ValueError(tr("文獻庫中有符號連結或目錄聯接，請改用普通資料夾：{path}", path=str(folder)))
        for p in folder.iterdir():
            if _linked(p):
                raise ValueError(tr("文獻庫中有符號連結或目錄聯接，請改用普通資料夾：{path}", path=str(p)))
            if p.is_dir():
                walk(p)
            elif p.is_file():
                s = p.stat()
                files[p.relative_to(root).as_posix()] = (s.st_size, s.st_mtime_ns)
            else:
                raise ValueError(tr("文獻庫中有無法複製的特殊檔案：{path}", path=str(p)))
    walk(root)
    return files


def _papers(root: Path) -> list[Path]:
    if not root.exists():
        return []
    found = []
    for p in sorted(root.iterdir()):
        if p.name.startswith("."):
            continue
        if _linked(p):
            raise ValueError(tr("文獻庫中有符號連結或目錄聯接，請改用普通資料夾：{path}", path=str(p)))
        if p.is_dir() and (p / "item.json").is_file():
            found.append(p)
    return found


def inspect(path: str | Path, *, exact: bool = False) -> dict:
    root = Path(path).resolve() if exact else target_path(path)
    if _incomplete(root):
        raise Incomplete(root)
    if root.exists() and not root.is_dir():
        return {"path": str(root), "exists": True, "writable": False, "papers": 0, "bytes": 0}
    papers = _papers(root)
    size = sum(sum(n for n, _ in _manifest(p).values()) for p in papers)
    if (root / ".trash").exists():
        size += sum(n for n, _ in _manifest(root / ".trash").values())
    parent = root
    while not parent.exists():
        if parent == parent.parent:
            raise ValueError(tr("路徑不存在：{path}", path=str(root)))
        parent = parent.parent
    # 實際建立一個檔案檢測 ACL；不建立使用者選擇的目標目錄。
    writable = _writable(parent)
    return {"path": str(root), "exists": root.exists(), "writable": writable, "papers": len(papers), "bytes": size}


def _sha(paper: Path) -> str:
    pdf = paper / "source.pdf"
    if not pdf.exists():
        return ""
    if _linked(pdf):
        raise ValueError(tr("文獻庫中有符號連結或目錄聯接，請改用普通資料夾：{path}", path=str(pdf)))
    digest = hashlib.sha256()
    with pdf.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _copy_verified(src: Path, dst: Path):
    if src.is_file():
        if _linked(src):
            raise ValueError(tr("文獻庫中有符號連結或目錄聯接，請改用普通資料夾：{path}", path=str(src)))
        before = src.stat()
        shutil.copy2(src, dst)
        after = src.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns) or dst.stat().st_size != before.st_size:
            raise ValueError(tr("複製核對失敗，文獻庫位置沒有更改"))
        return {".": (before.st_size, before.st_mtime_ns)}
    before = _manifest(src)
    # 先建目錄、逐檔案複製，禁止 copytree 預設跟隨連結。
    dst.mkdir()
    for rel in before:
        source, target = src / rel, dst / rel
        if _linked(source) or not source.resolve().is_relative_to(src.resolve()):
            raise ValueError(tr("複製過程中原始檔發生變化，請重試"))
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
    after, copied = _manifest(src), _manifest(dst)
    if before != after or {p: n for p, (n, _) in before.items()} != {p: n for p, (n, _) in copied.items()}:
        raise ValueError(tr("複製核對失敗，文獻庫位置沒有更改"))
    return before


def move(src: str | Path, dst: str | Path, mode: str) -> dict:
    if config.temp_library():
        raise ValueError(tr("臨時文獻庫不能更改位置"))
    requested = dst
    src, dst = Path(src).resolve(), target_path(dst)
    requested = Path(requested).expanduser().resolve()
    if mode not in ("copy", "use", "merge"):
        raise ValueError(tr("請選擇複製、使用或合併文獻庫"))
    if any(src == target or src.is_relative_to(target) or target.is_relative_to(src)
           for target in (requested, dst)):
        raise ValueError(tr("新舊文獻庫不能相同，也不能互相包含"))
    state = inspect(dst, exact=True)
    if not state["writable"]:
        raise ValueError(tr("目標資料夾不可寫"))
    if mode == "copy" and state["papers"]:
        raise ValueError(tr("目標已有論文，請選擇使用或合併文獻庫"))
    if mode in ("use", "merge") and not state["papers"]:
        raise ValueError(tr("目標還沒有論文，請選擇複製文獻庫"))
    result = {"ok": True, "path": str(dst), "old_path": str(src), "copied": 0, "skipped": [],
              "restart_required": True, "message": tr("文獻庫位置已更改，需要重啟 PaperRead 才能生效")}
    if mode == "use":
        config.save({"library_dir": str(dst)})
        _drop_ready_marker(dst)
        return result
    papers = _papers(src)
    digests = {_sha(p) for p in _papers(dst)} - {""} if mode == "merge" else set()
    entries = []
    for p in papers:
        if (dst / p.name).exists():
            if mode == "copy":
                raise ValueError(tr("目標中已有同名檔案或資料夾，不會覆蓋：{name}", name=p.name))
            result["skipped"].append({"id": p.name, "reason": tr("目標已有同名資料夾，已保留目標內容")})
            continue
        digest = _sha(p) if mode == "merge" else ""
        if digest and digest in digests:
            result["skipped"].append({"id": p.name, "reason": tr("目標已有相同 PDF，已跳過")})
            continue
        if digest:
            digests.add(digest)
        entries.append((p, Path(p.name)))
    if (src / ".trash").exists():
        if _linked(src / ".trash"):
            raise ValueError(tr("文獻庫中有符號連結或目錄聯接，請改用普通資料夾：{path}", path=str(src / ".trash")))
        trash_entries = list((src / ".trash").iterdir()) if (dst / ".trash").exists() else [src / ".trash"]
        for p in trash_entries:
            target = Path(".trash") if p == src / ".trash" else Path(".trash") / p.name
            if (dst / target).exists():
                if mode == "copy":
                    raise ValueError(tr("目標中已有同名檔案或資料夾，不會覆蓋：{name}", name=str(target)))
                result["skipped"].append({"id": str(target), "reason": tr("目標已有同名資料夾，已保留目標內容")})
            else:
                entries.append((p, target))
    dst.mkdir(parents=True, exist_ok=True)
    staging = dst / f"{STAGING_PREFIX}{uuid.uuid4().hex}"
    staging.mkdir()  # 不用 mkdtemp：同樣會在沒許可權時無限重試
    marker = dst / MIGRATION_MARKER
    created, parents = [], []
    marker_owned, ready, committed = False, False, False
    transaction = {"host": socket.gethostname(), "source": str(src), "target": str(dst), "staging": staging.name,
                   "entries": [str(relative) for _, relative in entries], "state": "publishing"}

    def remember(path):
        info = path.stat()
        created.append((path, info.st_dev, info.st_ino))

    try:
        snapshots = []
        for i, (source, _) in enumerate(entries):
            snapshots.append(_copy_verified(source, staging / str(i)))
        if any(_manifest(source) != snapshot for (source, _), snapshot in zip(entries, snapshots)):
            raise ValueError(tr("複製過程中原始檔發生變化，請重試"))
        # 持久標記先於任何論文釋出；崩潰或回滾被網盤鎖住時，半庫不能再被接管。
        with marker.open("x", encoding="utf-8") as output:
            marker_owned = True
            json.dump(transaction, output)
            output.flush()
            os.fsync(output.fileno())
        # 此時尚未改配置；目標同名項即使在複製期間出現，也不能覆蓋。
        for i, (_, relative) in enumerate(entries):
            target = dst / relative
            if not target.parent.resolve().is_relative_to(dst):
                raise ValueError(tr("複製過程中目標資料夾發生變化，請重試"))
            if not target.parent.exists():
                target.parent.mkdir()
                parents.append(target.parent)
            if target.exists() or target.is_symlink():
                raise ValueError(tr("目標中已有同名檔案或資料夾，不會覆蓋：{name}", name=str(relative)))
            # mkdir 是跨平臺排他佔位；之後逐個移動，只寫入自己剛建的目錄。
            staged = staging / str(i)
            if staged.is_dir():
                target.mkdir(exist_ok=False)
                remember(target)
                for child in staged.iterdir():
                    child.rename(target / child.name)
            else:
                with target.open("xb") as output, staged.open("rb") as source:
                    remember(target)
                    shutil.copyfileobj(source, output)
                if target.stat().st_size != staged.stat().st_size:
                    raise ValueError(tr("複製核對失敗，文獻庫位置沒有更改"))
            if relative.parts[0] != ".trash":
                result["copied"] += 1
        transaction["state"] = "ready"
        write_json_atomic(marker, transaction)
        ready = True
        config.save({"library_dir": str(dst)})
        committed = True
        return result
    except Exception:
        if not committed:
            rollback_failed = False
            if ready:
                try:
                    transaction["state"] = "rollback"
                    write_json_atomic(marker, transaction)
                except OSError:
                    # 不能把仍標記 ready 的完整目標刪成半庫；源庫和配置仍原樣保留。
                    log.exception("回滾標記被鎖住，保留完整的目標副本")
                    raise
            # 只移除本次獨佔建立、身份未變的項；保留合併目標原來的每一個檔案。
            for target, device, inode in reversed(created):
                try:
                    info = target.lstat()
                    if _linked(target) or (info.st_dev, info.st_ino) != (device, inode):
                        raise OSError("Migration target changed during rollback")
                    if target.is_dir():
                        shutil.rmtree(target)
                    else:
                        target.unlink()
                except OSError:
                    rollback_failed = True
            for parent in reversed(parents):
                try:
                    parent.rmdir()
                except OSError:
                    rollback_failed = True
            if marker_owned and not rollback_failed:
                try:
                    marker.unlink(missing_ok=True)
                except OSError:
                    log.exception("移除失敗遷移的標記失敗，繼續阻止使用目標")
        raise
    finally:
        def cleanup_warning(message):
            log.warning(message, exc_info=True)
            if committed:
                result.setdefault("warnings", []).append(message)
                result["message"] += "\n" + message

        if committed:
            try:
                marker.unlink()
            except OSError:
                cleanup_warning(tr("遷移已完成，但臨時標記 {path} 沒刪掉，可以手動刪", path=str(marker)))
        # 只清理本次在目標下生成的隨機 staging；絕不清理源庫或目標已有目錄。
        try:
            if staging.parent == dst and staging.resolve().parent == dst and staging.name.startswith(STAGING_PREFIX) and not _linked(staging):
                shutil.rmtree(staging)
        except OSError:
            cleanup_warning(tr("臨時目錄 {path} 沒刪掉，可以手動刪", path=str(staging)))


def _drop_ready_marker(root: Path):
    """接入一個已完整發布的庫後，順手刪掉留下的 ready 標記；刪不掉也不要緊。"""
    marker = root / MIGRATION_MARKER
    try:
        if marker.exists() and not _linked(marker) and read_json(marker, {}).get("state") == "ready":
            marker.unlink()
    except (OSError, ValueError, AttributeError):
        log.warning("沒刪掉 ready 標記 %s", marker, exc_info=True)


def cleanup(path: str | Path, current: str | Path) -> dict:
    """清理本機一次沒完成的遷移：只刪標記裡記錄的、本次要新建的項和臨時目錄，目標原有的論文不動。"""
    root = Path(path).resolve()
    marker = root / MIGRATION_MARKER
    if root == Path(current).resolve():
        raise ValueError(tr("不能清理正在使用的文獻庫"))
    if not marker.exists() or _linked(marker):
        raise ValueError(tr("這裡沒有需要清理的遷移"))
    data = read_json(marker, {}) or {}
    if data.get("state") == "ready":  # 完整的庫，只是標記沒刪掉
        marker.unlink()
        return {"ok": True, "removed": 0}
    names = list(data.get("entries") or []) + [data.get("staging") or ""]
    names += [p.name for p in root.iterdir() if p.name.startswith(STAGING_PREFIX)]
    removed, failed = 0, []
    for name in dict.fromkeys(n for n in names if n):
        target = (root / name)
        rel = Path(name)
        # 只認標記裡寫的相對路徑，且必須還在這個庫裡面
        if rel.is_absolute() or ".." in rel.parts or not target.parent.resolve().is_relative_to(root):
            continue
        if not target.exists() and not target.is_symlink():
            continue
        try:
            if _linked(target):
                raise OSError("link")
            shutil.rmtree(target) if target.is_dir() else target.unlink()
            removed += 1
        except OSError:
            failed.append(str(target))
    if failed:
        raise ValueError(tr("這些檔案被佔用，沒刪掉，請關掉網盤客戶端後重試：{path}", path=failed[0]))
    marker.unlink()
    return {"ok": True, "removed": removed}
