"""匯入整個資料夾：遞迴找出裡面的 PDF，資料夾層級就是分類層級。

選的是 D:/論文，裡面有 CV/YOLO/a.pdf，這篇就放進“論文/CV/YOLO”；直接放在 D:/論文 下的放進“論文”。
隱藏資料夾（. 開頭）和快捷方式指向的資料夾不進去。"""
from __future__ import annotations

import os
from pathlib import Path

from ..i18n import tr
from ..zotero.reader import Entry, Snapshot

MAX_FILES = 5000


def read(path: str) -> Snapshot:
    root = Path(path).expanduser()
    if not root.is_dir():
        raise ValueError(tr("找不到這個資料夾：{path}", path=str(root)))
    root = root.resolve()
    top = root.name or str(root).rstrip("\\/:")  # 選的是磁碟機代號根目錄時沒有名字
    entries: list[Entry] = []
    cats: list[str] = []
    for d, dirs, files in os.walk(root):  # 預設不跟進快捷方式 / 軟連結指向的資料夾
        dirs[:] = sorted(x for x in dirs if not x.startswith("."))
        rel = Path(d).relative_to(root).parts
        cat = "/".join(p.replace("/", "／") for p in (top, *rel))
        pdfs = sorted(f for f in files if f.lower().endswith(".pdf") and not f.startswith("."))
        if pdfs and cat not in cats:
            # 祖先也記下，空著的中間層也按資料夾順序出現
            for k in range(1, len(rel) + 2):
                anc = "/".join(cat.split("/")[:k])
                if anc not in cats:
                    cats.append(anc)
        for f in pdfs:
            if len(entries) >= MAX_FILES:
                raise ValueError(tr("這個資料夾裡的 PDF 超過 {n} 個，請分幾次匯入，每次選一個子資料夾", n=MAX_FILES))
            entries.append(Entry(key=str(Path(d, f).relative_to(root)), meta={}, cats=[cat], pdf=Path(d) / f))
    return Snapshot(entries=entries, collections=cats)
