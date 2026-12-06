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


def ticket_doc(shop, order, station, lines, paper=58, reprint=False, rerouted_from=""):
    """廚房出單：大字取餐號＋內外帶＋品項（加料用 >> 標示），不印價格。"""
    d = Doc(paper)
    d.raw(BEEP)
    d.text("【%s】%s" % (station, "（補印）" if reprint else ""), size=1, bold=True, align="center")
    if rerouted_from:
        d.text("※ %s出單機故障，代印" % rerouted_from, align="center")
    d.text("#%d" % order["no"], size=3, bold=True, align="center")
    kind = order["kind"] + ("　桌 " + order["table_no"] if order.get("table_no") else "")
    d.text(kind + ("　" + order["source"] if order["source"] not in ("櫃台",) else ""), size=2, bold=True, align="center")
    if order.get("pickup_at"):
        d.text("預約取餐 %s" % order["pickup_at"].strftime("%H:%M"), size=2, bold=True, align="center")
    d.line("=")
    for ln in lines:
        d.text("%s x%d" % (ln.get("short") or ln["name"], ln["qty"]), size=2, bold=True)
        if ln.get("opts"):
            d.text("  >> " + ln["opts"], size=1, bold=True)
        if ln.get("note"):
            d.text("  ** " + ln["note"])
        if ln.get("combo_of"):
            d.text("  （" + ln["combo_of"] + "）")
    if order.get("note"):
        d.line()
        d.text("備註：" + order["note"], bold=True)
    d.line()
    d.text(order["created_at"].strftime("%m/%d %H:%M:%S") + "  " + (order.get("cust_name") or ""))
    return d.cut().bytes()


def receipt_doc(cfg, order, lines, paper=58):
    """顧客收據／取餐單：店名、取餐號、明細、金額。"""
    d = Doc(paper)
    d.text(cfg.get("ticket_header") or cfg.get("shop_name") or "早餐店", size=2, bold=True, align="center")
    if cfg.get("shop_phone"):
        d.text("電話 " + cfg["shop_phone"], align="center")
    d.text("取餐號碼", align="center")
    d.text("%d" % order["no"], size=3, bold=True, align="center")
    d.text(order["kind"] + ("　預約 " + order["pickup_at"].strftime("%H:%M") if order.get("pickup_at") else ""),
           bold=True, align="center")
    d.line()
    for ln in lines:
        if ln.get("parent_id"):
            d.text("  - %s%s" % (ln["name"], (" " + ln["opts"]) if ln.get("opts") else ""))
            continue
        d.lr("%s x%d" % (ln["name"], ln["qty"]), "%d" % ln["amount"])
        if ln.get("opts"):
            d.text("  " + ln["opts"])
    d.line()
    d.lr("小計", "%d" % order["subtotal"])
    if order["discount"]:
        d.lr("折扣", "-%d" % order["discount"])
    d.lr("合計", "$%d" % order["total"], size=2, bold=True)
    if order["paid"]:
        d.lr(order["pay_method"] or "已付款", "%d" % (order["received"] or order["total"]))
        if order["received"] > order["total"]:
            d.lr("找零", "%d" % (order["received"] - order["total"]))
    else:
        d.text("尚未付款", bold=True)
    if order.get("points_earned"):
        d.text("本次獲得點數 %d" % order["points_earned"])
    d.line()
    d.text(order["created_at"].strftime("%Y/%m/%d %H:%M"))
    if cfg.get("ticket_footer"):
        d.text(cfg["ticket_footer"], align="center")
    return d.cut().bytes()


def test_doc(name, paper=58):
    d = Doc(paper)
    d.text("出單機測試", size=2, bold=True, align="center")
    d.text("工作站：" + name, align="center")
    d.text("中文 Big5 測試：蛋餅 鐵板麵 奶茶", align="center")
    d.line()
    d.lr("左邊", "右邊")
    return d.cut().bytes()
