"""出單機：ESC/POS 熱感印表機（58／80 mm）。

* net：網路出單機（含 4G／Wi-Fi 出單機的區網模式），直接連 IP 的 9100 埠送 ESC/POS 指令。
* win：已安裝在 Windows 的印表機（USB 出單機），用 win32print 送原始資料（RAW）。
台灣常見出單機的中文字碼是 Big5（cp950），印不出來的字改成「?」。
"""
import socket
import subprocess
import sys

ESC, GS = b"\x1b", b"\x1d"
INIT = ESC + b"@"
CUT = GS + b"V\x42\x00"
BEEP = ESC + b"B\x03\x02"          # 部分機型支援：嗶三聲提醒有新單
DRAWER = ESC + b"p\x00\x19\xfa"    # 開錢櫃


def enc(s):
    return (s or "").encode("cp950", "replace")


def width_of(s):
    """半形 1、全形 2（排版用）。"""
    return sum(2 if ord(ch) > 0x7f else 1 for ch in s or "")


class Doc:
    def __init__(self, paper=58):
        self.cols = 32 if int(paper) <= 58 else 48
        self.buf = bytearray(INIT + ESC + b"t\x00" + b"\x1c&")   # 進入中文模式（FS &）

    def raw(self, b):
        self.buf += b
        return self

    def text(self, s="", size=1, bold=False, align="left"):
        a = {"left": 0, "center": 1, "right": 2}[align]
        self.buf += ESC + b"a" + bytes([a])
        n = (size - 1) * 0x11
        self.buf += GS + b"!" + bytes([n]) + b"\x1c!" + bytes([0x0c if size > 1 else 0])
        self.buf += ESC + b"E" + (b"\x01" if bold else b"\x00")
        self.buf += enc(s) + b"\n"
        self.buf += GS + b"!\x00" + b"\x1c!\x00" + ESC + b"E\x00" + ESC + b"a\x00"
        return self

    def line(self, ch="-"):
        return self.text(ch * self.cols)

    def lr(self, left, right, size=1, bold=False):
        cols = self.cols // size
        gap = max(1, cols - width_of(left) - width_of(right))
        return self.text(left + " " * gap + right, size=size, bold=bold)

    def feed(self, n=1):
        self.buf += ESC + b"d" + bytes([n])
        return self

    def cut(self):
        self.feed(4)
        self.buf += CUT
        return self

    def bytes(self):
        return bytes(self.buf)


def send(kind, addr, data, timeout=4):
    """送出 ESC/POS；失敗丟出 RuntimeError（呼叫端決定改走備援）。"""
    if kind == "net":
        host, _, port = (addr or "").partition(":")
        if not host:
            raise RuntimeError("沒有設定出單機 IP")
        try:
            with socket.create_connection((host.strip(), int(port or 9100)), timeout=timeout) as s:
                s.sendall(data)
        except OSError as e:
            raise RuntimeError("網路出單機 %s 沒有回應（%s）" % (addr, e))
        return
    if kind == "win":
        if sys.platform != "win32":
            return _send_cups(addr, data, timeout)
        try:
            import win32print
        except ImportError:
            raise RuntimeError("這台電腦不支援 Windows 印表機出單")
        try:
            h = win32print.OpenPrinter(addr)
            try:
                win32print.StartDocPrinter(h, 1, ("早餐店出單", None, "RAW"))
                win32print.StartPagePrinter(h)
                win32print.WritePrinter(h, data)
                win32print.EndPagePrinter(h)
                win32print.EndDocPrinter(h)
            finally:
                win32print.ClosePrinter(h)
        except Exception as e:
            raise RuntimeError("Windows 印表機「%s」列印失敗（%s）" % (addr, e))
        return
    raise RuntimeError("這個工作站沒有設定出單機")


def _send_cups(addr, data, timeout):
    """macOS／Linux：已安裝的印表機（USB 出單機）用 CUPS 的 lp 送原始資料。"""
    if not addr:
        raise RuntimeError("沒有選擇印表機")
    try:
        r = subprocess.run(["lp", "-d", addr, "-o", "raw", "-t", "早餐店出單"], input=data, capture_output=True,
                           timeout=max(timeout, 8))
    except FileNotFoundError:
        raise RuntimeError("這台電腦沒有列印系統（找不到 lp）")
    except subprocess.TimeoutExpired:
        raise RuntimeError("印表機「%s」沒有回應" % addr)
    if r.returncode != 0:
        raise RuntimeError("印表機「%s」列印失敗（%s）" % (addr, (r.stderr or b"").decode("utf-8", "replace").strip()[:120]))


def windows_printers():
    """這台電腦安裝的印表機名稱（Windows：win32print；macOS：lpstat）。"""
    if sys.platform != "win32":
        try:
            out = subprocess.run(["lpstat", "-e"], capture_output=True, text=True, timeout=5).stdout
            return [x.strip() for x in out.splitlines() if x.strip()]
        except Exception:
            return []
    try:
        import win32print
        return [p[2] for p in win32print.EnumPrinters(win32print.PRINTER_ENUM_LOCAL | win32print.PRINTER_ENUM_CONNECTIONS)]
    except Exception:
        return []
