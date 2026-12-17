"""讓後端開啟的視窗（資源管理器、選資料夾）彈到最前面，而不是隻在工作列閃。

Windows 只允許“剛收到使用者輸入的程序”把視窗提到前臺；後端是後臺程序，開啟的視窗會被攔下來只閃工作列。
模擬按一下 Alt 讓本程序拿到前臺許可權，再用 AllowSetForegroundWindow 把許可權交給別的程序（PowerShell 選資料夾）；
資源管理器的視窗由已在執行的 explorer 開啟，許可權交不過去，只能等視窗出現後由本程序親手提到前面。
"""
from __future__ import annotations

import os
import sys
import time


def _user32():
    import ctypes
    return ctypes.windll.user32


def allow() -> None:
    if sys.platform != "win32":
        return
    try:
        u = _user32()
        u.keybd_event(0x12, 0, 0, 0)  # VK_MENU 按下
        u.keybd_event(0x12, 0, 2, 0)  # KEYEVENTF_KEYUP
        u.AllowSetForegroundWindow(-1)  # ASFW_ANY
    except Exception:  # noqa: BLE001  拿不到許可權就退回老樣子，視窗照樣會開啟
        pass


def _explorer_windows() -> dict[int, str]:
    import ctypes
    from ctypes import wintypes
    u, found = _user32(), {}

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def each(hwnd, _):
        cls = ctypes.create_unicode_buffer(64)
        u.GetClassNameW(hwnd, cls, 64)
        if cls.value == "CabinetWClass" and u.IsWindowVisible(hwnd):
            title = ctypes.create_unicode_buffer(512)
            u.GetWindowTextW(hwnd, title, 512)
            found[hwnd] = title.value
        return True

    u.EnumWindows(each, 0)
    return found


def open_folder(path: str) -> None:
    """用資源管理器開啟資料夾，並把那個視窗提到最前面。"""
    try:
        before = _explorer_windows()
    except Exception:  # noqa: BLE001
        before = {}
    allow()
    os.startfile(path)  # noqa: S606
    name = os.path.basename(path.rstrip("\\/")) or path
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        time.sleep(0.15)
        try:
            now = _explorer_windows()
        except Exception:  # noqa: BLE001
            return
        hwnd = next((h for h in now if h not in before), None)
        if not hwnd and time.monotonic() > deadline - 2:  # 沒有新視窗：資源管理器可能複用了已開著的同名視窗
            hwnd = next((h for h, t in now.items() if t == name), None)
        if hwnd:
            u = _user32()
            allow()
            if u.IsIconic(hwnd):
                u.ShowWindow(hwnd, 9)  # SW_RESTORE
            u.SetForegroundWindow(hwnd)
            return
