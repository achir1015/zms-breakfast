"""本機網頁伺服器：程式畫面（web/）、JSON API、店內網路（廚房平板／叫號螢幕）、線上點餐頁。

三種來源，權限不同：
* 本機程式視窗（127.0.0.1＋每次開程式產生的金鑰 KEY）：完整功能，登入後依權限。
* 店內網路（平板、手機連 http://電腦IP:8686/）：要用帳號登入才能用 API（廚房人員登入後只看得到出單看板）。
* 外出連線（Cloudflare 通道轉進來，標頭有 Cf-Ray）：只開放線上點餐頁與 pub_ 開頭的 API。
"""
import io
import json
import mimetypes
import os
import secrets
import socket
import threading
import time
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import APP_NAME, APP_VERSION, CREDIT, demo, maintenance, printer
from .core import BizError
from .seed import FUNCS, ROLES
from .settings import resource_dir
from .shop import EVENTS, Shop

KEY = os.environ.get("BF_KEY") or secrets.token_urlsafe(18)
WEB = os.path.join(resource_dir(), "web")
STATE = {"db": None, "st": None, "ready": False, "error": "", "native": None, "lan": None, "lan_error": "",
         "tunnel": None, "main_port": 0}
SESSIONS = {}
RATE = {}
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("application/manifest+json", ".webmanifest")

PUBLIC_API = {"pub_menu", "pub_slots", "pub_order", "pub_status", "pub_info"}
PUBLIC_STATIC = ("/order/", "/assets/", "/css/order.css", "/favicon.ico")


class ApiError(Exception):
    def __init__(self, msg, code=400):
        super().__init__(msg)
        self.code = code


def system_shop():
    """背景工作（排程、尖峰模擬、線上點餐）用的系統身分。"""
    s = Shop(STATE["db"])
    s.user = {"uid": "system", "name": "系統", "is_admin": 1}
    return s


def _sess(h, q):
    sid = h.headers.get("X-Session") or q.get("s", "")
    a = SESSIONS.get(sid)
    if not a or not a.user:
        raise ApiError("請先登入", 401)
    return a


def _need_ready():
    if not STATE["ready"]:
        raise ApiError(STATE["error"] or "資料庫啟動中，請稍候…", 503)


# ==================================================================== 登入、使用者
def api_state(h, q, body):
    a = SESSIONS.get(h.headers.get("X-Session") or "")
    out = dict(ready=STATE["ready"], error=STATE["error"], app=APP_NAME, version=APP_VERSION, credit=CREDIT,
               native=bool(STATE["native"]) and h.zone == "desk", zone=h.zone,
               funcs=[dict(id=f[0], name=f[1], desc=f[2]) for f in FUNCS], roles=ROLES)
    if STATE["ready"]:
        b = Shop(STATE["db"])
        out["has_users"] = b.has_users()
        cfg = b.cfg()
        out["shop"] = cfg.get("shop_name", "")
        out["training"] = cfg.get("training", 0)
    if a and a.user:
        out["user"] = dict(uid=a.uid, name=a.user["name"], is_admin=bool(a.user["is_admin"]), role=a.user["role"],
                           station=a.user.get("dept") or "", perms={f[0]: a.level(f[0]) for f in FUNCS})
    return out


def api_setup(h, q, body):
    _need_ready()
    if h.zone != "desk":
        raise ApiError("第一次建立管理員請在店裡的電腦操作", 403)
    Shop(STATE["db"]).create_first_admin(body.get("uid"), body.get("name"), body.get("pw"))
    return api_login(h, q, body)


def api_login(h, q, body):
    _need_ready()
    a = Shop(STATE["db"])
    a.login(body.get("uid"), body.get("pw"))
    sid = secrets.token_urlsafe(18)
    SESSIONS[sid] = a
    st = STATE["st"]
    if st and h.zone == "desk":
        st.last_user = a.uid
        st.save()
    return dict(session=sid, uid=a.uid, name=a.user["name"])


def api_logout(h, q, body):
    a = SESSIONS.pop(h.headers.get("X-Session") or "", None)
    if a:
        a.logout()
    return {}


def api_last_user(h, q, body):
    return dict(uid=(STATE["st"].last_user if STATE["st"] and h.zone == "desk" else ""))


def api_password(h, q, body):
    _sess(h, q).change_password(body.get("old"), body.get("new"))
    return {}


def api_users(h, q, body):
    a = _sess(h, q)
    a.need("SYS", 1)
    rows = a.users()
    for r in rows:
        r["last_login"] = r["last_login"].strftime("%Y-%m-%d %H:%M") if r["last_login"] else ""
    return rows


def api_user_save(h, q, body):
    _sess(h, q).save_user(body.get("uid"), body.get("name"), body.get("role", ""), body.get("is_admin"),
                          body.get("active", 1), body.get("perms") or {}, pw=body.get("pw") or None,
                          is_new=body.get("is_new"), dept=body.get("dept", ""))
    return {}


def api_user_delete(h, q, body):
    _sess(h, q).delete_user(body.get("uid"))
    return {}


def api_audit(h, q, body):
    a = _sess(h, q)
    a.need("SYS", 1)
    rows = a.audit(300)
    for r in rows:
        r["at"] = r["at"].strftime("%Y-%m-%d %H:%M:%S")
    return rows


def api_pref(h, q, body):
    return _sess(h, q).pref(body or None)


# ==================================================================== 設定、菜單
def api_cfg(h, q, body):
    a = _sess(h, q)
    if body:
        cfg = a.save_cfg(body)
    else:
        cfg = a.cfg()
    if not a.can("SYS", 1):
        cfg.pop("tunnel_token", None)
    cfg["platform_list"] = a.platforms(cfg)
    return cfg


def api_menu(h, q, body):
    a = _sess(h, q)
    return a.menu(include_inactive=q.get("all") == "1")


def api_station_save(h, q, body):
    return dict(id=_sess(h, q).save_station(body))


def api_station_delete(h, q, body):
    _sess(h, q).delete_station(int(body["id"]))
    return {}


def api_test_print(h, q, body):
    a = _sess(h, q)
    if body.get("station"):                       # 還沒存檔的設定也可以直接測試
        a.need("KDS")
        st = body["station"]
        printer.send(st.get("printer"), st.get("printer_addr"), printer.test_doc(st.get("name") or "測試", st.get("paper") or 58))
        return True
    return a.test_print(int(body["id"]))


def api_printers(h, q, body):
    _sess(h, q)
    return printer.windows_printers()


def api_category_save(h, q, body):
    return dict(id=_sess(h, q).save_category(body))


def api_category_delete(h, q, body):
    _sess(h, q).delete_category(int(body["id"]))
    return {}


def api_optgroup_save(h, q, body):
    return dict(id=_sess(h, q).save_optgroup(body))


def api_optgroup_delete(h, q, body):
    _sess(h, q).delete_optgroup(int(body["id"]))
    return {}


def api_item_save(h, q, body):
    return dict(id=_sess(h, q).save_item(body))


def api_item_delete(h, q, body):
    _sess(h, q).delete_item(int(body["id"]))
    return {}


def api_sold_out(h, q, body):
    _sess(h, q).set_sold_out(int(body["id"]), body.get("flag"))
    return {}


def api_sold_out_reset(h, q, body):
    _sess(h, q).reset_sold_out()
    return {}


# ==================================================================== 訂單
def api_order_create(h, q, body):
    return _sess(h, q).create_order(body)


def api_orders(h, q, body):
    return _sess(h, q).orders(q.get("day"), q.get("status", ""), q.get("q", ""))


def api_order(h, q, body):
    a = _sess(h, q)
    a.need("POS", 1) if not a.can("RSV", 1) else None
    return a.order_get(int(q.get("id") or body.get("id")))


def api_pay(h, q, body):
    return _sess(h, q).pay(int(body["id"]), body.get("method") or "現金", body.get("received") or 0)


def api_void(h, q, body):
    _sess(h, q).void(int(body["id"]), body.get("reason"))
    return {}


def api_accept(h, q, body):
    _sess(h, q).accept(int(body["id"]))
    return {}


def api_fire_now(h, q, body):
    _sess(h, q).fire_now(int(body["id"]))
    return {}


def api_set_status(h, q, body):
    _sess(h, q).set_status(int(body["id"]), body.get("status"))
    return {}


def api_reorder(h, q, body):
    a = _sess(h, q)
    a.need("POS", 1)
    return a.reorder_lines(int(body["id"]))


def api_receipt(h, q, body):
    return _sess(h, q).print_receipt(int(body["id"]))


def api_drawer(h, q, body):
    _sess(h, q).open_drawer()
    return {}


def api_reprint(h, q, body):
    _sess(h, q).reprint(int(body["id"]), int(body["station_id"]))
    return {}


def api_kds(h, q, body):
    a = _sess(h, q)
    if q.get("seq") and int(q["seq"]) == EVENTS["seq"]:
        a.need("KDS", 1)
        return dict(same=True, seq=EVENTS["seq"])
    return a.kds(int(q.get("station") or 0))


def api_bump(h, q, body):
    _sess(h, q).bump(int(body["id"]), undo=body.get("undo"))
    return dict(seq=EVENTS["seq"])


def api_board(h, q, body):
    a = _sess(h, q)
    if q.get("seq") and int(q["seq"]) == EVENTS["seq"]:
        return dict(same=True, seq=EVENTS["seq"])
    return a.board()


def api_live(h, q, body):
    a = _sess(h, q)
    out = a.live()
    out["rush"] = demo.RUSH.status()
    return out


def api_slots(h, q, body):
    _sess(h, q)
    return Shop(STATE["db"]).slots(q.get("day"))


def api_scheduled(h, q, body):
    return _sess(h, q).scheduled(q.get("day"))


# ==================================================================== 會員
def api_member_lookup(h, q, body):
    return _sess(h, q).member_lookup(q.get("phone") or body.get("phone"))


def api_member_quick(h, q, body):
    return _sess(h, q).member_quick(body.get("phone"), body.get("name") or "", bool(body.get("agree")))


def api_member_agree(h, q, body):
    _sess(h, q).member_agree(int(body["id"]))
    return {}


def api_member_block(h, q, body):
    _sess(h, q).member_block(int(body["id"]), body.get("blocked"), body.get("note") or "", bool(body.get("reset")))
    return {}


def api_rules(h, q, body):
    return _sess(h, q).rules()


def api_noshow(h, q, body):
    return _sess(h, q).mark_no_show(int(body["id"]), body.get("note") or "")


def api_members(h, q, body):
    return _sess(h, q).members(q.get("q", ""), q.get("sort", "recent"), q.get("segment", ""))


def api_member(h, q, body):
    return _sess(h, q).member_get(int(q.get("id")))


def api_member_save(h, q, body):
    return dict(id=_sess(h, q).member_save(body))


def api_member_points(h, q, body):
    _sess(h, q).member_points(int(body["id"]), body.get("delta"), body.get("reason"))
    return {}


def api_member_delete(h, q, body):
    _sess(h, q).member_delete(int(body["id"]))
    return {}


def api_report(h, q, body):
    return _sess(h, q).report(q.get("d1"), q.get("d2"), q.get("training") == "1")


# ==================================================================== 範例、尖峰模擬
def api_demo_load(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    demo.RUSH.stop()
    return dict(orders=demo.load_sample(a, with_history=body.get("history", True)))


def api_demo_clear(h, q, body):
    a = _sess(h, q)
    demo.RUSH.stop()
    return dict(removed=demo.clear_training(a))


def api_rush_start(h, q, body):
    a = _sess(h, q)
    a.need("POS", 1)
    if not a.menu()["items"]:
        raise BizError("還沒有菜單：請先到「系統 → 範例資料」載入晨光早餐店範例，或自己建立菜單")
    demo.RUSH.start(system_shop, body.get("interval", 8), body.get("minutes", 10), body.get("auto_bump"))
    a.log("rush_start", "", json.dumps(body, ensure_ascii=False))
    return demo.RUSH.status()


def api_rush_stop(h, q, body):
    _sess(h, q)
    demo.RUSH.stop()
    return demo.RUSH.status()


# ==================================================================== 網路：店內連線、外出連線、QR 碼
def lan_ips():
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))          # 不會真的送出封包，只是讓系統選出對外網卡
        ips.append(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            if ip not in ips and not ip.startswith("127.") and not ip.startswith("169.254."):
                ips.append(ip)
    except OSError:
        pass
    return ips


def qr_svg(text, scale=8):
    import qrcode
    import qrcode.image.svg
    img = qrcode.make(text, image_factory=qrcode.image.svg.SvgPathImage, box_size=scale, border=2)
    buf = io.BytesIO()
    img.save(buf)
    return buf.getvalue().decode("utf-8")


def api_net_info(h, q, body):
    a = _sess(h, q)
    a.need("SYS", 1) if not a.can("RSV", 1) else None
    cfg = a.cfg()
    lan = STATE["lan"]
    port = lan.server_address[1] if lan else int(cfg.get("lan_port") or 8686)
    ips = lan_ips()
    base = ["http://%s:%d" % (ip, port) for ip in ips]
    t = STATE["tunnel"]
    out = dict(lan_on=bool(lan), lan_error=STATE["lan_error"], port=port, ips=ips, bases=base,
               tunnel=dict(running=bool(t and t.running), url=t.url if t and t.running else "",
                           error=t.error if t else "", mode=cfg.get("tunnel_mode")))
    if base:
        b = base[0]
        out["urls"] = dict(app=b + "/", kds=b + "/?view=kds", board=b + "/?view=board", order=b + "/order/")
        out["qr"] = {k: qr_svg(v, 5) for k, v in out["urls"].items()}
    if out["tunnel"]["url"]:
        out["tunnel"]["order"] = out["tunnel"]["url"] + "/order/"
        out["tunnel"]["qr"] = qr_svg(out["tunnel"]["order"], 5)
    return out


def api_lan_set(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    on = bool(body.get("on"))
    port = int(body.get("port") or 8686)
    a.save_cfg({"lan_enabled": int(on), "lan_port": port})
    st = STATE["st"]
    st.extra["lan_enabled"], st.extra["lan_port"] = on, port
    st.save()
    stop_lan()
    if on:
        start_lan(port)
        if STATE["lan_error"]:
            raise BizError(STATE["lan_error"])
    return api_net_info(h, q, {})


def api_tunnel_start(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    from .tunnel import Tunnel
    cfg = a.save_cfg({"tunnel_mode": body.get("mode") or "quick", "tunnel_token": body.get("token") or "",
                      "tunnel_url": body.get("url") or ""})
    old = STATE["tunnel"]
    if old:
        old.stop()
    t = Tunnel(STATE["main_port"], cfg["tunnel_mode"], cfg["tunnel_token"], cfg["tunnel_url"])
    STATE["tunnel"] = t
    try:
        t.start(timeout=90)
    except Exception as e:
        raise BizError("外出連線啟動失敗：%s" % e)
    return api_net_info(h, q, {})


def api_tunnel_stop(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    t = STATE["tunnel"]
    if t:
        t.stop()
    STATE["tunnel"] = None
    a.save_cfg({"tunnel_mode": "off"})
    return api_net_info(h, q, {})


def api_qr(h, q, body):
    _sess(h, q)
    return qr_svg(q.get("text") or body.get("text") or "", int(q.get("scale") or 6))


# ==================================================================== 系統：更新、備份、捷徑
def api_update_check(h, q, body):
    _sess(h, q)
    try:
        info = maintenance.check_update(platform=q.get("platform") or None)
    except Exception as e:
        msg = str(e)
        if "404" in msg:
            return dict(none=True, msg="目前還沒有發佈新版本")
        raise BizError("無法檢查更新（請確認網路）：%s" % e)
    return info or dict(none=True)


def api_update_install(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    url = body.get("url") or ""
    if not url.startswith("https://github.com/"):
        raise BizError("更新網址不正確")
    path = maintenance.download(url)
    maintenance.launch_installer(path)
    quit_fn = STATE.get("quit")
    if quit_fn:
        threading.Timer(1.0, quit_fn).start()
    return {}


def api_backup(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    path = body.get("path")
    if not path:
        import datetime as _dt
        from .settings import data_dir
        d = os.path.join(data_dir(), "backup")
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, "早餐店備份_%s.sql.gz" % _dt.datetime.now().strftime("%Y%m%d_%H%M%S"))
    size = maintenance.backup(STATE["st"], path)
    a.log("backup", os.path.basename(path))
    return dict(path=path, size=size)


def api_restore(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    p = body.get("path") or ""
    if not os.path.isfile(p):
        raise BizError("找不到備份檔")
    maintenance.restore(STATE["st"], p)
    a.log("restore", os.path.basename(p))
    return {}


def api_shortcut(h, q, body):
    _sess(h, q)
    maintenance.create_desktop_shortcut()
    return {}


# ==================================================================== 線上點餐（不需登入）
def _pub_shop():
    _need_ready()
    return system_shop()


def api_pub_info(h, q, body):
    s = _pub_shop()
    cfg = s.cfg()
    return dict(shop=cfg["shop_name"], phone=cfg.get("shop_phone", ""), addr=cfg.get("shop_addr", ""),
                online=bool(cfg.get("online_enabled")), open_time=cfg["open_time"], close_time=cfg["close_time"],
                pay_note=cfg.get("online_pay_note", ""), min_advance=cfg.get("min_advance"),
                points_per=cfg.get("points_per"), rules=s.rules(cfg), new_max=int(cfg.get("online_new_max") or 0),
                max_qty=int(cfg.get("online_max_qty") or 0))


def api_pub_menu(h, q, body):
    s = _pub_shop()
    m = s.menu(online_only=True)
    m.pop("stations", None)
    for it in m["items"]:
        for k in ("station_id", "prep_sec", "hotkey", "sort", "active", "online"):
            it.pop(k, None)
    return m


def api_pub_slots(h, q, body):
    s = _pub_shop()
    cfg = s.cfg()
    import datetime as _dt
    earliest = _dt.datetime.now() + _dt.timedelta(minutes=int(cfg.get("min_advance") or 0))
    out = []
    for sl in s.slots():
        if sl["past"]:
            continue
        h_, m_ = sl["start"].split(":")
        start = _dt.datetime.now().replace(hour=int(h_), minute=int(m_), second=0, microsecond=0)
        if start < earliest - _dt.timedelta(minutes=1):     # 和下單規則一致：取餐時間（時段開始）要晚於「最快幾分鐘後」
            continue
        out.append(dict(start=sl["start"], label=sl["label"], available=sl["available"]))
    return out


def api_pub_order(h, q, body):
    ip = h.headers.get("Cf-Connecting-Ip") or h.client_address[0]
    now = time.time()
    hits = [t for t in RATE.get(ip, []) if now - t < 600]
    if len(hits) >= 6:
        raise ApiError("送出太多次了，請稍後再試或直接打電話給店家", 429)
    RATE[ip] = hits + [now]
    # 機器人亂送：隱藏欄位有填、或打開頁面不到 3 秒就送出 → 假裝成功但不建單
    if body.get("website") or (isinstance(body.get("ms"), (int, float)) and body["ms"] < 3000):
        raise BizError("送出太快了，請再確認一次餐點後送出")
    s = _pub_shop()
    slot = body.get("slot") or ""
    body = dict(kind="自取", lines=body.get("lines"), cust_name=body.get("name"), cust_phone=body.get("phone"),
                pickup_at=slot or None, note=(body.get("note") or "")[:100], agree=bool(body.get("agree")),
                _ip=ip, _ua=h.headers.get("User-Agent") or "")
    if not slot:
        raise BizError("請選擇取餐時段")
    r = s.create_order(body, public=True)
    return dict(no=r["no"], token=r["token"], total=r["total"], pickup_at=r["pickup_at"], status=r["status"],
                confirm=r.get("confirm", False))


def api_pub_status(h, q, body):
    s = _pub_shop()
    tok = q.get("t") or ""
    if len(tok) < 8:
        raise BizError("查詢代號不正確")
    o = s.db.row("SELECT id FROM bf_order WHERE token=%s", (tok,))
    if not o:
        raise BizError("找不到這張訂單")
    o = s.order_get(o["id"])
    return dict(no=o["no"], status=o["status"], status_name=o["status_name"], pickup_at=o.get("pickup_at") or "",
                total=o["total"], paid=o["paid"], name=o["cust_name"],
                lines=[dict(name=l["name"], qty=l["qty"], opts=l["opts"], amount=l["amount"], child=bool(l["parent_id"]))
                       for l in o["lines"]])


# ==================================================================== HTTP
ROUTES = {n[4:]: f for n, f in globals().items() if n.startswith("api_") and callable(f)}
GET_OK = {"state", "users", "audit", "last_user", "pref", "cfg", "menu", "orders", "order", "kds", "board", "live",
          "slots", "scheduled", "member_lookup", "members", "member", "report", "net_info", "qr", "update_check",
          "printers", "pub_menu", "pub_slots", "pub_status", "pub_info", "rules"}
NO_SESSION = {"state", "setup", "login", "logout", "last_user"} | PUBLIC_API


class Handler(BaseHTTPRequestHandler):
    server_version = "ZMSBreakfast"
    zone = "lan"

    def log_message(self, *a):
        pass

    def _q(self):
        u = urllib.parse.urlparse(self.path)
        return u.path, dict(urllib.parse.parse_qsl(u.query))

    def _zone(self, q):
        ip = self.client_address[0]
        if self.headers.get("Cf-Ray") or self.headers.get("Cf-Connecting-Ip"):
            return "public"
        if ip in ("127.0.0.1", "::1") and (q.get("k") == KEY or self.headers.get("X-Key") == KEY):
            return "desk"
        return "lan"

    def _send(self, code, data, ctype="application/json; charset=utf-8", extra=None):
        body = data if isinstance(data, (bytes, bytearray)) else json.dumps(data, ensure_ascii=False, default=str).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path, q = self._q()
        self.zone = self._zone(q)
        if path.startswith("/api/"):
            return self._api(path[5:], q, None)
        return self._static(path)

    def do_POST(self):
        path, q = self._q()
        self.zone = self._zone(q)
        n = int(self.headers.get("Content-Length") or 0)
        if n > 8 * 1024 * 1024:
            return self._send(413, {"ok": False, "error": "資料太大"})
        raw = self.rfile.read(n) if n else b""
        if path.startswith("/api/"):
            return self._api(path[5:], q, raw, post=True)
        self._send(404, {"error": "not found"})

    def _api(self, name, q, raw, post=False):
        f = ROUTES.get(name)
        if not f or (not post and name not in GET_OK):
            return self._send(404, {"ok": False, "error": "沒有這個功能：" + name})
        if self.zone == "public" and name not in PUBLIC_API:
            return self._send(403, {"ok": False, "error": "外部網路只能使用線上點餐"})
        try:
            body = json.loads(raw.decode("utf-8")) if raw else {}
            res = f(self, q, body)
            return self._send(200, {"ok": True, "data": res})
        except ApiError as e:
            return self._send(e.code, {"ok": False, "error": str(e)})
        except BizError as e:
            return self._send(400, {"ok": False, "error": str(e)})
        except RuntimeError as e:
            return self._send(400, {"ok": False, "error": str(e)})
        except Exception as e:
            traceback.print_exc()
            return self._send(500, {"ok": False, "error": "程式錯誤：%s" % e})
        finally:
            if STATE["db"]:
                STATE["db"].close()                # 每個請求結束就歸還連線（執行緒會被重複使用）

    def _static(self, path):
        if path in ("", "/"):
            path = "/order/" if self.zone == "public" else "/index.html"
        if path.endswith("/"):
            path += "index.html"
        if self.zone == "public" and not path.startswith(PUBLIC_STATIC):
            return self._send(302, b"", "text/plain", {"Location": "/order/"})
        fp = os.path.normpath(os.path.join(WEB, urllib.parse.unquote(path).lstrip("/")))
        if not fp.startswith(os.path.normpath(WEB)) or not os.path.isfile(fp):
            return self._send(404, b"not found", "text/plain")
        ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "image/svg+xml"):
            ctype += "; charset=utf-8"
        with open(fp, "rb") as fh:
            data = fh.read()
        self._send(200, data, ctype, {"Cache-Control": "no-cache"})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False


def serve(port=0, host="127.0.0.1"):
    srv = Server((host, port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    if host == "127.0.0.1":
        STATE["main_port"] = srv.server_address[1]
    return srv


def start_lan(port):
    """開放店內網路：0.0.0.0:port（第一次 Windows 會跳防火牆詢問，請按「允許」）。"""
    STATE["lan_error"] = ""
    try:
        STATE["lan"] = serve(int(port), "0.0.0.0")
    except OSError as e:
        STATE["lan"] = None
        STATE["lan_error"] = "連接埠 %s 被別的程式占用了，請換一個（%s）" % (port, e)


def stop_lan():
    srv = STATE.get("lan")
    STATE["lan"] = None
    if srv:
        threading.Thread(target=srv.shutdown, daemon=True).start()
        srv.server_close()


def _scheduler():
    while True:
        time.sleep(15)
        if not STATE["ready"]:
            continue
        try:
            system_shop().scheduler_tick()
        except Exception:
            traceback.print_exc()
        finally:
            try:
                STATE["db"].close()
            except Exception:
                pass


def start_database(st=None):
    """啟動內建資料庫並建表（在背景執行緒呼叫）。"""
    from .database import DB
    from .dbserver import LocalDatabaseServer
    from .settings import Settings
    try:
        st = st or Settings.load()
        STATE["st"] = st
        srv = None
        if st.mode == "embedded":
            srv = LocalDatabaseServer(st)
            srv.start()
            st.save()
        db = DB(st)
        db.prepare()
        db.close()
        STATE["db"], STATE["dbserver"], STATE["ready"] = db, srv, True
        if st.extra.get("lan_enabled") and not STATE["lan"]:
            start_lan(st.extra.get("lan_port") or 8686)
        threading.Thread(target=_scheduler, daemon=True).start()
        cfg = system_shop().cfg()
        if cfg.get("tunnel_mode") in ("quick", "token") and STATE["main_port"]:
            def _t():
                from .tunnel import Tunnel
                t = Tunnel(STATE["main_port"], cfg["tunnel_mode"], cfg.get("tunnel_token"), cfg.get("tunnel_url"))
                STATE["tunnel"] = t
                try:
                    t.start(timeout=90)
                except Exception as e:
                    print("tunnel:", e)
            threading.Thread(target=_t, daemon=True).start()
    except Exception as e:
        traceback.print_exc()
        STATE["error"] = "資料庫啟動失敗：%s" % e


def stop_database():
    demo.RUSH.stop()
    t = STATE.get("tunnel")
    if t:
        try:
            t.stop()
        except Exception:
            pass
    srv = STATE.get("dbserver")
    if srv:
        srv.stop()
