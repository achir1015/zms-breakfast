"""早餐店業務規則：菜單、點餐計價、出單分流、預約時段、叫號、熟客會員、報表。

所有計價與檢查都在這裡做（畫面、線上點餐頁、日後手機版都經過同一套規則）。
"""
import json
import re
import secrets
import threading
import traceback
from datetime import date, datetime, timedelta

from . import printer
from .core import Base, BizError
from .seed import DEFAULT_CFG

STATUS_NAMES = {"pending": "待接單", "scheduled": "預約待出單", "making": "製作中", "ready": "可取餐",
                "done": "已取餐", "void": "作廢"}
KINDS = ("內用", "外帶", "自取", "外送")
ACTION_NAMES = {"order_new": "建立訂單", "pay": "結帳", "void": "作廢", "noshow": "標記未取（棄單）", "accept": "接單",
                "status": "改狀態", "fire_now": "提前出單", "reprint": "重印", "receipt": "印收據", "bump": "完成出單"}
PHONE_RE = re.compile(r"^09\d{8}$")
_fire_lock = threading.Lock()
_no_lock = threading.Lock()
EVENTS = {"seq": 0}                       # 看板／叫號用：有新變化就 +1（畫面輪詢時比對）


def bump_event():
    EVENTS["seq"] += 1


def _hm(s):
    h, m = (s or "0:0").split(":")
    return int(h) * 60 + int(m)


def _j(v, default):
    try:
        return json.loads(v) if v else default
    except ValueError:
        return default


class Shop(Base):
    # ================================================================ 店家設定
    def cfg(self):
        out = dict(DEFAULT_CFG)
        for r in self.db.rows("SELECT k, v FROM sys_meta WHERE k LIKE 'cfg:%%'"):
            out[r["k"][4:]] = _j(r["v"], r["v"])
        out["shop_name"] = out.get("shop_name") or self.company().get("name") or "早餐店"
        return out

    RSV_KEYS = {"open_time", "close_time", "slot_minutes", "slot_capacity", "slot_items", "lead_minutes",
                "min_advance", "online_enabled", "online_pay_note", "online_confirm", "online_limit",
                "online_daily_max", "online_max_qty", "online_new_max", "online_new_confirm", "noshow_minutes",
                "noshow_block"}

    def rules(self, cfg=None):
        """會員規則（加入會員、線上預點時顯示給顧客確認）。依目前設定自動產生，店家可再加自訂條文。"""
        cfg = cfg or self.cfg()
        L = ["消費每滿 %s 元累積 1 點，1 點可折抵 %s 元，結帳時告訴櫃台要用點數。" % (cfg.get("points_per"), cfg.get("points_value"))]
        if int(cfg.get("member_discount") or 0) > 0:
            L.append("會員消費享 %s%% 折扣。" % cfg["member_discount"])
        L.append("線上預點請在選定的時段到店取餐並付款；超過取餐時間 %s 分鐘沒有取餐，視為「棄單」。" % cfg.get("noshow_minutes"))
        if int(cfg.get("noshow_block") or 0) > 0:
            L.append("棄單累計 %s 次，將停止線上預點（仍可到店點餐），請到店洽詢恢復。" % cfg["noshow_block"])
        if int(cfg.get("online_new_max") or 0) > 0:
            L.append("第一次線上預點金額上限 %s 元，店家可能來電確認後才製作。" % cfg["online_new_max"])
        L.append("同一支手機同時最多 %s 張未取餐的線上訂單，一天最多 %s 張。" % (cfg.get("online_limit"), cfg.get("online_daily_max")))
        L.append("手機號碼只用來辨識會員、累積點數與取餐聯絡，不會提供給其他人。")
        L.append("訂單內容、下單時間、付款與點數紀錄，以本店系統紀錄為準；有疑問歡迎現場或來電查詢。")
        for x in str(cfg.get("member_rules_extra") or "").splitlines():
            if x.strip():
                L.append(x.strip())
        return dict(ver=int(cfg.get("member_rules_ver") or 1), shop=cfg.get("shop_name"), lines=L)

    def _agree(self, mid, via):
        ver = int(self.cfg().get("member_rules_ver") or 1)
        self.db.exec("UPDATE bf_member SET rules_at=NOW(), rules_ver=%s, rules_by=%s WHERE id=%s", (ver, via[:30], mid))

    def save_cfg(self, vals):
        vals = {k: v for k, v in (vals or {}).items() if k in DEFAULT_CFG}
        if not vals:
            return self.cfg()
        if set(vals) - self.RSV_KEYS:
            self.need("SYS")
        else:
            self.need("RSV")
        for k, v in vals.items():
            if isinstance(DEFAULT_CFG[k], int) and not isinstance(v, bool):
                try:
                    v = int(v)
                except (TypeError, ValueError):
                    raise BizError("「%s」要填數字" % k)
            if k in ("open_time", "close_time") and not re.match(r"^\d{1,2}:\d{2}$", str(v)):
                raise BizError("時間格式要像 05:30")
            self.db.exec("REPLACE INTO sys_meta (k, v) VALUES (%s, %s)", ("cfg:" + k, json.dumps(v, ensure_ascii=False)))
        if "shop_name" in vals:
            self.db.exec("UPDATE sys_company SET name=%s WHERE id=1", (vals["shop_name"],))
        self.log("cfg", "", json.dumps({k: v for k, v in vals.items() if k != "tunnel_token"}, ensure_ascii=False))
        return self.cfg()

    def platforms(self, cfg=None):
        out = {}
        for part in (cfg or self.cfg()).get("delivery_platforms", "").split(","):
            name, _, pct = part.partition(":")
            if name.strip():
                try:
                    out[name.strip()] = float(pct or 0)
                except ValueError:
                    out[name.strip()] = 0
        return out

    # ================================================================ 菜單
    def menu(self, include_inactive=False, online_only=False):
        w = "" if include_inactive else " WHERE active=1"
        cats = self.db.rows("SELECT * FROM bf_category%s ORDER BY sort, id" % w)
        items = self.db.rows("SELECT * FROM bf_item%s ORDER BY sort, id" % w)
        groups = self.db.rows("SELECT * FROM bf_optgroup ORDER BY sort, id")
        stations = self.db.rows("SELECT * FROM bf_station ORDER BY sort, id")
        for g in groups:
            g["options"] = _j(g["options"], [])
        for it in items:
            it["combo"] = _j(it["combo"], [])
            it["optgroups"] = [int(x) for x in (it["optgroups"] or "").split(",") if x.strip().isdigit()]
        if online_only:
            ok_cats = {c["id"] for c in cats if c["online"]}
            cats = [c for c in cats if c["online"]]
            items = [i for i in items if i["online"] and i["cat_id"] in ok_cats]
        return dict(categories=cats, items=items, optgroups=groups, stations=stations)

    def _items_map(self):
        m = self.menu(include_inactive=True)
        return ({i["id"]: i for i in m["items"]}, {g["id"]: g for g in m["optgroups"]},
                {s["id"]: s for s in m["stations"]})

    def save_station(self, d):
        self.need("KDS")
        name = (d.get("name") or "").strip()
        if not name:
            raise BizError("請輸入工作站名稱")
        vals = (name[:30], d.get("color") or "#888888", d.get("kind") or "kitchen", d.get("printer") or "none",
                (d.get("printer_addr") or "").strip()[:120], int(d.get("paper") or 58),
                int(d["backup_id"]) if d.get("backup_id") else None, int(d.get("sort") or 0), int(d.get("active", 1)))
        if d.get("id"):
            if d.get("backup_id") and int(d["backup_id"]) == int(d["id"]):
                raise BizError("備援工作站不能是自己")
            self.db.exec("UPDATE bf_station SET name=%s, color=%s, kind=%s, printer=%s, printer_addr=%s, paper=%s, "
                         "backup_id=%s, sort=%s, active=%s WHERE id=%s", vals + (int(d["id"]),))
            sid = int(d["id"])
        else:
            sid = self.db.exec("INSERT INTO bf_station (name, color, kind, printer, printer_addr, paper, backup_id, "
                               "sort, active) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)", vals)
        self.log("station", sid, name)
        return sid

    def delete_station(self, sid):
        self.need("KDS")
        if self.db.value("SELECT 1 FROM bf_item WHERE station_id=%s AND active=1 LIMIT 1", (sid,)):
            raise BizError("還有品項出單到這個工作站，請先把品項改到別站")
        if self.db.value("SELECT 1 FROM bf_ticket WHERE station_id=%s LIMIT 1", (sid,)):
            self.db.exec("UPDATE bf_station SET active=0 WHERE id=%s", (sid,))
        else:
            self.db.exec("DELETE FROM bf_station WHERE id=%s", (sid,))
        self.log("station_del", sid)

    def test_print(self, sid):
        self.need("KDS")
        st = self.db.row("SELECT * FROM bf_station WHERE id=%s", (sid,))
        if not st:
            raise BizError("找不到工作站")
        printer.send(st["printer"], st["printer_addr"], printer.test_doc(st["name"], st["paper"]))
        return True

    def save_category(self, d):
        self.need("MENU")
        name = (d.get("name") or "").strip()
        if not name:
            raise BizError("請輸入分類名稱")
        vals = (name[:30], d.get("color") or "#f08c00", int(d.get("sort") or 0), int(d.get("online", 1)),
                int(d.get("active", 1)))
        if d.get("id"):
            self.db.exec("UPDATE bf_category SET name=%s, color=%s, sort=%s, online=%s, active=%s WHERE id=%s",
                         vals + (int(d["id"]),))
            return int(d["id"])
        return self.db.exec("INSERT INTO bf_category (name, color, sort, online, active) VALUES (%s,%s,%s,%s,%s)", vals)

    def delete_category(self, cid):
        self.need("MENU")
        if self.db.value("SELECT 1 FROM bf_item WHERE cat_id=%s AND active=1 LIMIT 1", (cid,)):
            raise BizError("分類裡還有品項，請先刪除或移到別的分類")
        self.db.exec("UPDATE bf_category SET active=0 WHERE id=%s", (cid,))

    def save_optgroup(self, d):
        self.need("MENU")
        name = (d.get("name") or "").strip()
        if not name:
            raise BizError("請輸入選項群組名稱")
        opts = []
        for o in d.get("options") or []:
            n = (o.get("name") or "").strip()
            if n:
                opts.append({"name": n[:20], "price": int(o.get("price") or 0)})
        if not opts:
            raise BizError("至少要有一個選項")
        vals = (name[:30], int(bool(d.get("multi"))), int(bool(d.get("required"))),
                json.dumps(opts, ensure_ascii=False), int(d.get("sort") or 0))
        if d.get("id"):
            self.db.exec("UPDATE bf_optgroup SET name=%s, multi=%s, required=%s, options=%s, sort=%s WHERE id=%s",
                         vals + (int(d["id"]),))
            return int(d["id"])
        return self.db.exec("INSERT INTO bf_optgroup (name, multi, required, options, sort) VALUES (%s,%s,%s,%s,%s)", vals)

    def delete_optgroup(self, gid):
        self.need("MENU")
        for it in self.db.rows("SELECT id, optgroups FROM bf_item"):
            ids = [x for x in (it["optgroups"] or "").split(",") if x and int(x) != int(gid)]
            self.db.exec("UPDATE bf_item SET optgroups=%s WHERE id=%s", (",".join(ids), it["id"]))
        self.db.exec("DELETE FROM bf_optgroup WHERE id=%s", (gid,))

    def save_item(self, d):
        self.need("MENU")
        name = (d.get("name") or "").strip()
        if not name:
            raise BizError("請輸入品名")
        if not d.get("cat_id"):
            raise BizError("請選分類")
        combo = d.get("combo") or []
        clean = []
        for slot in combo:
            ch = [{"item_id": int(c["item_id"]), "add": int(c.get("add") or 0)} for c in slot.get("choices") or []
                  if c.get("item_id")]
            if ch:
                clean.append({"label": (slot.get("label") or "選擇")[:12], "choices": ch})
        price = int(d.get("price") or 0)
        if price < 0:
            raise BizError("售價不能是負的")
        vals = (int(d["cat_id"]), name[:40], (d.get("short") or "").strip()[:12], price,
                int(d["station_id"]) if d.get("station_id") else None, (d.get("icon") or "")[:8],
                ",".join(str(int(x)) for x in d.get("optgroups") or []),
                json.dumps(clean, ensure_ascii=False) if clean else "", int(d.get("prep_sec") or 180),
                (d.get("hotkey") or "")[:4], int(bool(d.get("sold_out"))), int(d.get("online", 1)),
                int(d.get("sort") or 0), int(d.get("active", 1)))
        if d.get("id"):
            self.db.exec("UPDATE bf_item SET cat_id=%s, name=%s, short=%s, price=%s, station_id=%s, icon=%s, "
                         "optgroups=%s, combo=%s, prep_sec=%s, hotkey=%s, sold_out=%s, online=%s, sort=%s, active=%s "
                         "WHERE id=%s", vals + (int(d["id"]),))
            iid = int(d["id"])
        else:
            iid = self.db.exec("INSERT INTO bf_item (cat_id, name, short, price, station_id, icon, optgroups, combo, "
                               "prep_sec, hotkey, sold_out, online, sort, active) "
                               "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)", vals)
        self.log("item", iid, "%s $%d" % (name, price))
        return iid

    def delete_item(self, iid):
        self.need("MENU")
        if self.db.value("SELECT 1 FROM bf_order_line WHERE item_id=%s LIMIT 1", (iid,)):
            self.db.exec("UPDATE bf_item SET active=0 WHERE id=%s", (iid,))     # 有銷售紀錄：停用保留報表
        else:
            self.db.exec("DELETE FROM bf_item WHERE id=%s", (iid,))
        self.log("item_del", iid)

    def set_sold_out(self, iid, flag):
        self.need("MENU", 1)
        self.db.exec("UPDATE bf_item SET sold_out=%s WHERE id=%s", (int(bool(flag)), iid))
        self.log("sold_out", iid, "售完" if flag else "恢復供應")
        bump_event()

    def reset_sold_out(self):
        self.need("MENU", 1)
        self.db.exec("UPDATE bf_item SET sold_out=0")

    # ================================================================ 計價
    def price_lines(self, lines, items=None, groups=None, public=False):
        """把畫面送來的點餐內容換算成明細（價格一律由這裡算，不信任畫面送來的金額）。

        lines: [{item_id, qty, opts:[{g, o}], note, combo:[{item_id, opts:[…]}]}]
        回傳 [{item_id, name, short, qty, price, amount, opts, note, station_id, children:[…]}]
        """
        if items is None:
            items, groups, _ = self._items_map()
        out = []

        def opt_text(item, opts, where):
            allowed = set(item["optgroups"])
            add, names, picked = 0, [], {}
            for o in opts or []:
                gid = int(o.get("g") or 0)
                g = groups.get(gid)
                if not g or gid not in allowed:
                    raise BizError("「%s」沒有「%s」這個選項" % (item["name"], o.get("o")))
                opt = next((x for x in g["options"] if x["name"] == o.get("o")), None)
                if not opt:
                    raise BizError("「%s」沒有「%s」這個選項" % (item["name"], o.get("o")))
                picked.setdefault(gid, []).append(opt["name"])
                if len(picked[gid]) > 1 and not g["multi"]:
                    raise BizError("「%s」的「%s」只能選一個" % (item["name"], g["name"]))
                add += int(opt["price"])
                names.append(opt["name"] + ("+%d" % opt["price"] if opt["price"] else ""))
            for gid in allowed:
                g = groups.get(gid)
                if g and g["required"] and gid not in picked:
                    raise BizError("%s「%s」請選擇%s" % (where, item["name"], g["name"]))
            return add, "、".join(names)

        def check(item):
            if not item or not item["active"]:
                raise BizError("有品項已經下架，請重新點餐")
            if item["sold_out"]:
                raise BizError("「%s」今天已經售完" % item["name"])
            if public and not item["online"]:
                raise BizError("「%s」不開放線上點餐" % item["name"])

        for ln in lines or []:
            item = items.get(int(ln.get("item_id") or 0))
            check(item)
            qty = int(ln.get("qty") or 1)
            if qty < 1 or qty > 99:
                raise BizError("數量要在 1～99 之間")
            add, otext = opt_text(item, ln.get("opts"), "")
            children = []
            if item["combo"]:
                picks = ln.get("combo") or []
                if len(picks) != len(item["combo"]):
                    raise BizError("套餐「%s」還沒選完" % item["name"])
                for slot, pk in zip(item["combo"], picks):
                    ch = next((c for c in slot["choices"] if c["item_id"] == int(pk.get("item_id") or 0)), None)
                    if not ch:
                        raise BizError("套餐「%s」的%s選擇不正確" % (item["name"], slot["label"]))
                    sub = items.get(ch["item_id"])
                    check(sub)
                    cadd, ctext = opt_text(sub, pk.get("opts"), slot["label"])
                    add += ch["add"] + cadd
                    children.append(dict(item_id=sub["id"], name=sub["name"], short=sub["short"], qty=qty, price=0,
                                         amount=0, opts=ctext, note="", station_id=sub["station_id"],
                                         slot=slot["label"], add=ch["add"] + cadd))
            price = item["price"] + add
            out.append(dict(item_id=item["id"], name=item["name"], short=item["short"], qty=qty, price=price,
                            amount=price * qty, opts=otext, note=(ln.get("note") or "").strip()[:100],
                            station_id=None if children else item["station_id"], children=children))
        if not out:
            raise BizError("還沒有點任何餐點")
        return out

    # ================================================================ 建立訂單
    def _parse_pickup(self, s):
        if not s:
            return None
        s = str(s).strip()
        now = datetime.now()
        try:
            if re.match(r"^\d{1,2}:\d{2}$", s):
                h, m = s.split(":")
                return now.replace(hour=int(h), minute=int(m), second=0, microsecond=0)
            return datetime.fromisoformat(s.replace("T", " ")[:16])
        except ValueError:
            raise BizError("取餐時間格式不正確")

    def _member_by_phone(self, phone, name="", create=True):
        phone = re.sub(r"\D", "", phone or "")
        if not phone:
            return None
        m = self.db.row("SELECT * FROM bf_member WHERE phone=%s", (phone,))
        if not m and create:
            if not PHONE_RE.match(phone):
                raise BizError("手機號碼格式要像 0912345678")
            mid = self.db.exec("INSERT INTO bf_member (phone, name) VALUES (%s, %s)", (phone, (name or "")[:40]))
            m = self.db.row("SELECT * FROM bf_member WHERE id=%s", (mid,))
        elif m and name and not m["name"]:
            self.db.exec("UPDATE bf_member SET name=%s WHERE id=%s", (name[:40], m["id"]))
        return m

    def create_order(self, d, public=False):
        """建立訂單；回傳 {id, no, status, total, token}。public＝線上點餐頁（不需登入）。"""
        if not public:
            self.need("POS", 1)
        cfg = self.cfg()
        now = datetime.now()
        kind = d.get("kind") or "外帶"
        if kind not in KINDS:
            raise BizError("用餐方式不正確")
        source = (d.get("source") or ("線上預點" if public else "櫃台"))[:20]
        plats = self.platforms(cfg)
        if public:
            source = "線上預點"
            if not cfg.get("online_enabled"):
                raise BizError("目前暫停線上點餐，請直接到店點餐")
        lines = self.price_lines(d.get("lines"), public=public)
        subtotal = sum(l["amount"] for l in lines)
        member = None
        phone = re.sub(r"\D", "", d.get("member_phone") or d.get("cust_phone") or "")
        cust_name = (d.get("cust_name") or "").strip()[:40]
        if public:
            if not cust_name:
                raise BizError("請輸入取餐稱呼")
            if not PHONE_RE.match(phone):
                raise BizError("請輸入正確的手機號碼（例：0912345678）")
            if not d.get("agree"):
                raise BizError("請先勾選「我會在時段內到店取餐並付款」並同意會員規則")
            pm = self.db.row("SELECT * FROM bf_member WHERE phone=%s", (phone,))
            if pm and pm["blocked"]:
                raise BizError("這支手機目前無法線上預點（%s），歡迎直接到店點餐或來電洽詢"
                               % (pm["block_note"] or "棄單次數過多"))
            open_n = self.db.value("SELECT COUNT(*) FROM bf_order WHERE cust_phone=%s AND day=%s AND status IN "
                                   "('pending','scheduled','making','ready')", (phone, now.date()))
            if open_n >= int(cfg.get("online_limit") or 2):
                raise BizError("這支手機今天還有 %d 張訂單沒取餐，請先取餐或洽店家" % open_n)
            day_n = self.db.value("SELECT COUNT(*) FROM bf_order WHERE cust_phone=%s AND day=%s AND source='線上預點'",
                                  (phone, now.date()))
            if int(cfg.get("online_daily_max") or 0) and day_n >= int(cfg["online_daily_max"]):
                raise BizError("這支手機今天的線上預點已達 %s 張，請直接到店或來電" % cfg["online_daily_max"])
            qty = sum(l["qty"] for l in lines)
            if int(cfg.get("online_max_qty") or 0) and qty > int(cfg["online_max_qty"]):
                raise BizError("線上預點一次最多 %s 份，大量訂購請來電" % cfg["online_max_qty"])
            # 新客：還沒有任何「付款完成」的紀錄
            newbie = not pm or not self.db.value("SELECT 1 FROM bf_order WHERE cust_phone=%s AND paid=1 LIMIT 1", (phone,))
            if newbie and int(cfg.get("online_new_max") or 0) and subtotal > int(cfg["online_new_max"]):
                raise BizError("第一次線上預點金額上限 %s 元，大量訂購請來電，謝謝！" % cfg["online_new_max"])
            risky = newbie or bool(pm and pm["no_show"])
        if phone and (public or d.get("member_phone")):
            member = self._member_by_phone(phone, cust_name)
        discount = 0
        if member and int(cfg.get("member_discount") or 0) > 0:
            discount += subtotal * int(cfg["member_discount"]) // 100
        manual = int(d.get("discount") or 0)
        if manual:
            if public:
                raise BizError("線上點餐不能自行折扣")
            self.need("POS", 2)
            discount += manual
        points_used = int(d.get("points_use") or 0)
        if points_used:
            if not member or public:
                raise BizError("要先輸入會員手機才能用點數折抵")
            if points_used > member["points"]:
                raise BizError("點數不足（目前 %d 點）" % member["points"])
            discount += points_used * int(cfg.get("points_value") or 1)
        discount = min(discount, subtotal)
        total = subtotal - discount
        fee = 0
        if source in plats and source not in ("櫃台", "線上預點"):
            fee = round(total * plats[source] / 100)
        pickup = self._parse_pickup(d.get("pickup_at"))
        if pickup:
            if pickup < now - timedelta(minutes=1):
                raise BizError("取餐時間已經過了")
            if pickup.date() != now.date() and public:
                raise BizError("線上預點只接受今天的訂單")
            slot = self.slot_of(pickup, cfg)
            if public:
                if pickup < now + timedelta(minutes=int(cfg.get("min_advance") or 0)) - timedelta(minutes=1):
                    raise BizError("最快要 %s 分鐘後取餐，請選晚一點的時段" % cfg.get("min_advance"))
                if not slot["available"]:
                    raise BizError("%s 這個時段已經額滿，請選其他時段" % slot["label"])
        training = int(bool(cfg.get("training") or d.get("training")))
        lead = timedelta(minutes=int(cfg.get("lead_minutes") or 0))
        if public and (cfg.get("online_confirm") or (risky and cfg.get("online_new_confirm"))):
            status = "pending"
        elif pickup and pickup - lead > now:
            status = "scheduled"
        else:
            status = "making"
        token = secrets.token_urlsafe(9)
        with _no_lock:
            with self.db.transaction():
                no = int(self.db.value("SELECT COALESCE(MAX(no),0) FROM bf_order WHERE day=%s FOR UPDATE",
                                       (now.date(),)) or 0) + 1
                oid = self.db.exec(
                    "INSERT INTO bf_order (day, no, kind, source, table_no, status, subtotal, discount, total, "
                    "platform_fee, member_id, points_used, cust_name, cust_phone, pickup_at, note, token, training, "
                    "created_by, created_at, client_ip, client_ua, agreed_at) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    (now.date(), no, kind, source, (d.get("table_no") or "")[:10], status, subtotal, discount, total,
                     fee, member["id"] if member else None, points_used, cust_name, phone if (public or phone) else "",
                     pickup, (d.get("note") or "").strip()[:200], token, training,
                     "online" if public else self.uid, now, (d.get("_ip") or "")[:45] if public else "",
                     (d.get("_ua") or "")[:160] if public else "", now if public else None))
                self._insert_lines(oid, lines)
                if public and member:
                    self._agree(member["id"], "online")
                if points_used:
                    self.db.exec("UPDATE bf_member SET points=points-%s WHERE id=%s", (points_used, member["id"]))
                    self.db.exec("INSERT INTO bf_point_log (member_id, order_id, delta, reason, uid) VALUES "
                                 "(%s,%s,%s,'點數折抵',%s)", (member["id"], oid, -points_used, self.uid))
        self.log("order_new", "#%d" % no, "%s %s $%d" % (kind, source, total))
        pay = d.get("pay")
        if pay and not public:
            self.pay(oid, pay.get("method") or "現金", int(pay.get("received") or 0))
        if status == "making":
            self.fire(oid)
        bump_event()
        return dict(id=oid, no=no, status=status, total=total, token=token, discount=discount,
                    confirm=bool(public and status == "pending"),
                    pickup_at=pickup.strftime("%H:%M") if pickup else "")

    def _insert_lines(self, oid, lines):
        for l in lines:
            lid = self.db.exec("INSERT INTO bf_order_line (order_id, item_id, name, qty, price, amount, opts, note, "
                               "station_id) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                               (oid, l["item_id"], l["name"], l["qty"], l["price"], l["amount"], l["opts"][:200],
                                l["note"], l["station_id"]))
            for c in l["children"]:
                self.db.exec("INSERT INTO bf_order_line (order_id, parent_id, item_id, name, qty, price, amount, opts, "
                             "note, station_id) VALUES (%s,%s,%s,%s,%s,0,0,%s,%s,%s)",
                             (oid, lid, c["item_id"], c["name"], c["qty"], c["opts"][:200], c["slot"], c["station_id"]))

    # ================================================================ 出單分流
    def fire(self, oid, reprint_station=None):
        """把訂單依工作站拆成出單（鐵板、煎台、飲料吧…），送到看板並列印。"""
        with _fire_lock:
            o = self.db.row("SELECT * FROM bf_order WHERE id=%s", (oid,))
            if not o or o["status"] == "void":
                return
            if reprint_station is None and o["fired_at"]:
                return
            rows = self.db.rows("SELECT station_id FROM bf_order_line WHERE order_id=%s AND station_id IS NOT NULL "
                                "GROUP BY station_id", (oid,))
            tids = []
            if reprint_station is None:
                for r in rows:
                    tids.append(self.db.exec("INSERT INTO bf_ticket (order_id, station_id) VALUES (%s, %s)",
                                             (oid, r["station_id"])))
                status = "making" if rows else "ready"
                self.db.exec("UPDATE bf_order SET status=%%s, fired_at=NOW()%s WHERE id=%%s"
                             % (", ready_at=NOW()" if status == "ready" else ""), (status, oid))
            else:
                t = self.db.row("SELECT id FROM bf_ticket WHERE order_id=%s AND station_id=%s ORDER BY id DESC LIMIT 1",
                                (oid, reprint_station))
                if t:
                    tids.append(t["id"])
        bump_event()
        if tids:
            threading.Thread(target=self._print_tickets, args=(tids, reprint_station is not None), daemon=True).start()

    def _print_tickets(self, tids, reprint=False):
        try:
            for tid in tids:
                self.print_ticket(tid, reprint)
        except Exception:
            traceback.print_exc()
        finally:
            self.db.close()

    def print_ticket(self, tid, reprint=False):
        t = self.db.row("SELECT * FROM bf_ticket WHERE id=%s", (tid,))
        if not t:
            return
        stations = {s["id"]: s for s in self.db.rows("SELECT * FROM bf_station")}
        st = stations.get(t["station_id"])
        if not st or st["printer"] == "none":
            self.db.exec("UPDATE bf_ticket SET print_status='screen' WHERE id=%s", (tid,))
            return
        o = self.db.row("SELECT * FROM bf_order WHERE id=%s", (t["order_id"],))
        lines = self._ticket_lines(t["order_id"], t["station_id"])
        tried, errors, target = set(), [], st
        while target and target["id"] not in tried:
            tried.add(target["id"])
            if target["printer"] != "none":
                try:
                    data = printer.ticket_doc(self.cfg(), o, st["name"], lines, target["paper"], reprint,
                                              rerouted_from=st["name"] if target["id"] != st["id"] else "")
                    printer.send(target["printer"], target["printer_addr"], data)
                    self.db.exec("UPDATE bf_ticket SET print_status='ok', printed_to=%s, print_error=%s WHERE id=%s",
                                 (target["id"], "；".join(errors)[:200], tid))
                    return
                except Exception as e:
                    errors.append(str(e))
            target = stations.get(target["backup_id"]) if target["backup_id"] else None
        self.db.exec("UPDATE bf_ticket SET print_status='fail', print_error=%s WHERE id=%s",
                     ("；".join(errors)[:200] or "沒有可用的出單機", tid))
        bump_event()

    def _ticket_lines(self, oid, station_id):
        rows = self.db.rows("SELECT l.*, i.short, p.name AS combo_of FROM bf_order_line l "
                            "LEFT JOIN bf_item i ON i.id=l.item_id LEFT JOIN bf_order_line p ON p.id=l.parent_id "
                            "WHERE l.order_id=%s AND l.station_id=%s ORDER BY l.id", (oid, station_id))
        return rows

    def reprint(self, oid, station_id):
        self.need("KDS", 1)
        self.fire(oid, reprint_station=int(station_id))
        self.log("reprint", oid, str(station_id))

    def print_receipt(self, oid):
        self.need("POS", 1)
        o = self.db.row("SELECT * FROM bf_order WHERE id=%s", (oid,))
        if not o:
            raise BizError("找不到訂單")
        st = self.db.row("SELECT * FROM bf_station WHERE kind='counter' AND active=1 AND printer<>'none' "
                         "ORDER BY sort LIMIT 1")
        if not st:
            raise BizError("櫃台工作站沒有設定出單機（請到「設定 → 工作站與出單機」設定）")
        lines = self.db.rows("SELECT * FROM bf_order_line WHERE order_id=%s ORDER BY id", (oid,))
        printer.send(st["printer"], st["printer_addr"], printer.receipt_doc(self.cfg(), o, lines, st["paper"]))
        return True

    def open_drawer(self):
        self.need("POS", 2)
        st = self.db.row("SELECT * FROM bf_station WHERE kind='counter' AND active=1 AND printer<>'none' "
                         "ORDER BY sort LIMIT 1")
        if not st:
            raise BizError("櫃台工作站沒有設定出單機")
        printer.send(st["printer"], st["printer_addr"], printer.INIT + printer.DRAWER)
        self.log("drawer")

    def retry_failed_prints(self):
        """背景排程：列印失敗的出單每分鐘自動重試一次（出單機恢復連線後自動補印）。"""
        rows = self.db.rows("SELECT id FROM bf_ticket WHERE print_status='fail' AND bumped_at IS NULL "
                            "AND created_at > NOW() - INTERVAL 30 MINUTE")
        for r in rows:
            self.db.exec("UPDATE bf_ticket SET print_status='retry' WHERE id=%s", (r["id"],))
            self.print_ticket(r["id"])

    # ================================================================ 看板（KDS）與叫號
    def kds(self, station_id=0, recent=6):
        """未完成的出單（依出單時間），每張附該站的品項；另回傳最近完成的幾張（可以叫回）。"""
        self.need("KDS", 1)
        w, args = "", []
        if station_id:
            w, args = " AND t.station_id=%s", [int(station_id)]
        sql = ("SELECT t.*, o.no, o.kind, o.source, o.table_no, o.note AS order_note, o.pickup_at, o.cust_name, "
               "o.training, o.created_at AS order_at, s.name AS station, s.color FROM bf_ticket t "
               "JOIN bf_order o ON o.id=t.order_id JOIN bf_station s ON s.id=t.station_id WHERE %s" + w)
        open_ = self.db.rows(sql % "t.bumped_at IS NULL AND o.status IN ('making','ready')" + " ORDER BY t.id", args)
        done = self.db.rows(sql % "t.bumped_at IS NOT NULL AND t.bumped_at > NOW() - INTERVAL 2 HOUR"
                            + " ORDER BY t.bumped_at DESC LIMIT %s", args + [recent])
        now = datetime.now()
        for t in open_ + done:
            t["lines"] = self._ticket_lines(t["order_id"], t["station_id"])
            t["age"] = int((now - t["created_at"]).total_seconds())
            for k in ("created_at", "bumped_at", "order_at"):
                t[k] = t[k].strftime("%H:%M:%S") if t.get(k) else ""
            t["pickup_at"] = t["pickup_at"].strftime("%H:%M") if t.get("pickup_at") else ""
        # 整體備餐統計：每站還有幾份（給「彙總」顯示：煎台現在要做 6 個蛋餅）
        summary = self.db.rows(
            "SELECT t.station_id, COALESCE(i.short, l.name) AS name, l.name AS full_name, SUM(l.qty) AS qty "
            "FROM bf_ticket t JOIN bf_order o ON o.id=t.order_id "
            "JOIN bf_order_line l ON l.order_id=t.order_id AND l.station_id=t.station_id "
            "LEFT JOIN bf_item i ON i.id=l.item_id WHERE t.bumped_at IS NULL AND o.status IN ('making','ready')%s "
            "GROUP BY t.station_id, l.item_id, l.name, i.short ORDER BY qty DESC" % w, args)
        for s in summary:
            s["qty"] = int(s["qty"])
            if not s["name"]:
                s["name"] = s["full_name"]
        return dict(open=open_, done=done, summary=summary, seq=EVENTS["seq"])

    def bump(self, tid, undo=False):
        self.need("KDS", 1)
        t = self.db.row("SELECT * FROM bf_ticket WHERE id=%s", (tid,))
        if not t:
            raise BizError("找不到出單")
        if undo:
            self.db.exec("UPDATE bf_ticket SET bumped_at=NULL, bumped_by='' WHERE id=%s", (tid,))
            self.db.exec("UPDATE bf_order_line SET done=0 WHERE order_id=%s AND station_id=%s", (t["order_id"], t["station_id"]))
            self.db.exec("UPDATE bf_order SET status='making', ready_at=NULL WHERE id=%s AND status='ready'", (t["order_id"],))
        else:
            self.db.exec("UPDATE bf_ticket SET bumped_at=NOW(), bumped_by=%s WHERE id=%s AND bumped_at IS NULL",
                         (self.uid, tid))
            self.db.exec("UPDATE bf_order_line SET done=1 WHERE order_id=%s AND station_id=%s", (t["order_id"], t["station_id"]))
            left = self.db.value("SELECT COUNT(*) FROM bf_ticket WHERE order_id=%s AND bumped_at IS NULL", (t["order_id"],))
            if not left:
                self.db.exec("UPDATE bf_order SET status='ready', ready_at=NOW() WHERE id=%s AND status='making'",
                             (t["order_id"],))
        bump_event()

    def board(self):
        """叫號螢幕：製作中與可取餐的號碼（今天）。"""
        rows = self.db.rows("SELECT id, no, kind, status, cust_name, source, ready_at, pickup_at FROM bf_order "
                            "WHERE day=%s AND status IN ('making','ready') ORDER BY no", (date.today(),))
        making = [dict(no=r["no"], kind=r["kind"]) for r in rows if r["status"] == "making"]
        ready = sorted([r for r in rows if r["status"] == "ready"], key=lambda r: r["ready_at"] or datetime.min,
                       reverse=True)
        return dict(making=making, ready=[dict(no=r["no"], kind=r["kind"], name=r["cust_name"],
                                               at=r["ready_at"].strftime("%H:%M:%S") if r["ready_at"] else "")
                                          for r in ready], seq=EVENTS["seq"], shop=self.cfg().get("shop_name"))

    # ================================================================ 訂單作業
    def order_get(self, oid):
        o = self.db.row("SELECT o.*, m.name AS member_name, m.phone AS member_phone, m.points AS member_points "
                        "FROM bf_order o LEFT JOIN bf_member m ON m.id=o.member_id WHERE o.id=%s", (oid,))
        if not o:
            raise BizError("找不到訂單")
        o["lines"] = self.db.rows("SELECT l.*, s.name AS station FROM bf_order_line l LEFT JOIN bf_station s "
                                  "ON s.id=l.station_id WHERE l.order_id=%s ORDER BY l.id", (oid,))
        o["tickets"] = self.db.rows("SELECT t.*, s.name AS station FROM bf_ticket t JOIN bf_station s "
                                    "ON s.id=t.station_id WHERE t.order_id=%s ORDER BY t.id", (oid,))
        # 爭議（不認帳）時的證據：誰在什麼時候做了什麼
        o["history"] = [dict(at=r["at"].strftime("%H:%M:%S"),
                             uid="顧客（線上）" if r["action"] == "order_new" and o["created_by"] == "online"
                             else ("系統自動" if r["uid"] in ("", "system") else r["uid"]),
                             action=ACTION_NAMES.get(r["action"], r["action"]),
                             detail=r["detail"] or "") for r in self.db.rows(
            "SELECT * FROM sys_audit_log WHERE target=%s AND at >= %s AND at < %s + INTERVAL 1 DAY ORDER BY id",
            ("#%d" % o["no"], o["day"], o["day"]))]
        if o.get("agreed_at"):
            o["agreed_at"] = o["agreed_at"].strftime("%Y-%m-%d %H:%M:%S")
        if o.get("cust_phone"):
            mm = self.db.row("SELECT no_show, blocked, rules_at FROM bf_member WHERE phone=%s", (o["cust_phone"],))
            if mm:
                o["phone_no_show"], o["phone_blocked"] = mm["no_show"], mm["blocked"]
                o["phone_paid_orders"] = int(self.db.value("SELECT COUNT(*) FROM bf_order WHERE cust_phone=%s AND paid=1",
                                                           (o["cust_phone"],)) or 0)
        return self._overdue(_fmt_order(o))

    def _overdue(self, o, now=None, minutes=None):
        """預約／線上單：過了取餐時間 N 分鐘還沒取餐也沒付款 → 逾時未取（可標記棄單）。"""
        now = now or datetime.now()
        if minutes is None:
            minutes = int(self.cfg().get("noshow_minutes") or 30)
        o["overdue"] = False
        if o.get("pickup_full") and not o.get("paid") and o.get("status") in ("pending", "scheduled", "making", "ready"):
            o["overdue"] = datetime.strptime(o["pickup_full"], "%Y-%m-%d %H:%M") + timedelta(minutes=minutes) < now
        return o

    def orders(self, day=None, status="", q="", limit=400):
        self.need("POS", 1)
        day = day or date.today().isoformat()
        where, args = ["o.day=%s"], [day]
        if status == "open":
            where.append("o.status IN ('pending','scheduled','making','ready')")
        elif status == "unpaid":
            where.append("o.paid=0 AND o.status<>'void'")
        elif status == "overdue":
            where.append("o.paid=0 AND o.status IN ('pending','scheduled','making','ready') AND o.pickup_at IS NOT NULL "
                         "AND o.pickup_at < NOW() - INTERVAL %s MINUTE")
            args.append(int(self.cfg().get("noshow_minutes") or 30))
        elif status == "noshow":
            where.append("o.no_show=1")
        elif status:
            where.append("o.status=%s")
            args.append(status)
        if q:
            where.append("(o.no=%s OR o.cust_phone LIKE %s OR o.cust_name LIKE %s)")
            args += [int(q) if str(q).isdigit() else -1, "%" + q + "%", "%" + q + "%"]
        rows = self.db.rows("SELECT o.*, (SELECT GROUP_CONCAT(CONCAT(l.name, IF(l.qty>1, CONCAT('×', l.qty), '')) "
                            "ORDER BY l.id SEPARATOR '、') FROM bf_order_line l WHERE l.order_id=o.id AND "
                            "l.parent_id IS NULL) AS summary FROM bf_order o WHERE %s ORDER BY o.no DESC LIMIT %%s"
                            % " AND ".join(where), tuple(args) + (limit,))
        now, mins = datetime.now(), int(self.cfg().get("noshow_minutes") or 30)
        return [self._overdue(_fmt_order(r), now, mins) for r in rows]

    def mark_no_show(self, oid, note=""):
        """顧客沒來拿也沒付錢：訂單作廢並記一次棄單；累計到設定次數自動停止這支手機線上預點。"""
        self.need("POS", 1)
        o = self.db.row("SELECT * FROM bf_order WHERE id=%s", (oid,))
        if not o or o["status"] in ("void", "done"):
            raise BizError("找不到訂單，或訂單已完成／作廢")
        if o["paid"]:
            raise BizError("這張訂單已經付款，不能標記棄單")
        cfg = self.cfg()
        reason = "未取餐（棄單）" + ("：" + note.strip() if note and note.strip() else "")
        out = dict(no_show=0, blocked=False)
        with self.db.transaction():
            self.db.exec("UPDATE bf_order SET status='void', no_show=1, void_reason=%s WHERE id=%s", (reason[:100], oid))
            self.db.exec("UPDATE bf_ticket SET bumped_at=COALESCE(bumped_at, NOW()), bumped_by='noshow' WHERE order_id=%s",
                         (oid,))
            m = self.db.row("SELECT * FROM bf_member WHERE phone=%s", (o["cust_phone"],)) if o["cust_phone"] else None
            if m:
                if o["points_used"]:
                    self.db.exec("UPDATE bf_member SET points=points+%s WHERE id=%s", (o["points_used"], m["id"]))
                n = m["no_show"] + 1
                limit = int(cfg.get("noshow_block") or 0)
                block = bool(limit and n >= limit and not m["blocked"])
                self.db.exec("UPDATE bf_member SET no_show=%s, blocked=IF(%s, 1, blocked), block_note=IF(%s, %s, block_note) "
                             "WHERE id=%s", (n, block, block, "棄單 %d 次自動停權" % n, m["id"]))
                out = dict(no_show=n, blocked=block or bool(m["blocked"]), phone=m["phone"])
        self.log("noshow", "#%d" % o["no"], "%s %s 第%s次" % (o["cust_name"], o["cust_phone"], out["no_show"]))
        bump_event()
        return out

    def member_block(self, mid, blocked, note="", reset=False):
        self.need("MBR")
        m = self.db.row("SELECT * FROM bf_member WHERE id=%s", (mid,))
        if not m:
            raise BizError("找不到會員")
        blocked = bool(int(blocked))
        if blocked and not (note or "").strip():
            raise BizError("請輸入停權原因（顧客問起時可以說明）")
        self.db.exec("UPDATE bf_member SET blocked=%s, block_note=%s, no_show=IF(%s, 0, no_show) WHERE id=%s",
                     (int(blocked), (note or "").strip()[:100] if blocked else "", bool(reset), mid))
        self.log("member_block" if blocked else "member_unblock", m["phone"], note or "")

    def pay(self, oid, method, received=0):
        self.need("POS", 1)
        o = self.db.row("SELECT * FROM bf_order WHERE id=%s", (oid,))
        if not o:
            raise BizError("找不到訂單")
        if o["status"] == "void":
            raise BizError("訂單已作廢")
        if o["paid"]:
            raise BizError("這張訂單已經付過款了")
        received = int(received or 0)
        if method == "現金" and received and received < o["total"]:
            raise BizError("收現金額不足（應收 %d 元）" % o["total"])
        cfg = self.cfg()
        earn = 0
        if o["member_id"] and not o["training"]:
            earn = o["total"] // max(1, int(cfg.get("points_per") or 50))
        self.db.exec("UPDATE bf_order SET paid=1, pay_method=%s, received=%s, paid_at=NOW(), points_earned=%s "
                     "WHERE id=%s", (method[:20], received or o["total"], earn, oid))
        if o["member_id"]:
            self.db.exec("UPDATE bf_member SET points=points+%s, visits=visits+1, spent=spent+%s, last_visit=NOW() "
                         "WHERE id=%s", (earn, o["total"], o["member_id"]))
            if earn:
                self.db.exec("INSERT INTO bf_point_log (member_id, order_id, delta, reason, uid) VALUES "
                             "(%s,%s,%s,'消費累點',%s)", (o["member_id"], oid, earn, self.uid))
        self.log("pay", "#%d" % o["no"], "%s %d" % (method, o["total"]))
        if cfg.get("auto_print_receipt"):
            try:
                self.print_receipt(oid)
            except Exception:
                pass
        return dict(change=max(0, received - o["total"]) if received else 0, points_earned=earn)

    def accept(self, oid):
        """線上訂單接單（需要確認時）。"""
        self.need("RSV", 1)
        o = self.db.row("SELECT * FROM bf_order WHERE id=%s AND status='pending'", (oid,))
        if not o:
            raise BizError("這張訂單不是待接單狀態")
        lead = timedelta(minutes=int(self.cfg().get("lead_minutes") or 0))
        if o["pickup_at"] and o["pickup_at"] - lead > datetime.now():
            self.db.exec("UPDATE bf_order SET status='scheduled' WHERE id=%s", (oid,))
        else:
            self.db.exec("UPDATE bf_order SET status='making' WHERE id=%s", (oid,))
            self.fire(oid)
        self.log("accept", "#%d" % o["no"])
        bump_event()

    def fire_now(self, oid):
        """預約單提早送廚房。"""
        self.need("POS", 1)
        self.db.exec("UPDATE bf_order SET status='making' WHERE id=%s AND status='scheduled'", (oid,))
        self.fire(oid)

    def set_status(self, oid, status):
        self.need("POS", 1)
        if status not in ("ready", "done", "making"):
            raise BizError("狀態不正確")
        o = self.db.row("SELECT * FROM bf_order WHERE id=%s", (oid,))
        if not o or o["status"] == "void":
            raise BizError("找不到訂單或已作廢")
        if status == "done":
            self.db.exec("UPDATE bf_order SET status='done', done_at=NOW(), ready_at=COALESCE(ready_at, NOW()) "
                         "WHERE id=%s", (oid,))
            self.db.exec("UPDATE bf_ticket SET bumped_at=COALESCE(bumped_at, NOW()) WHERE order_id=%s", (oid,))
        elif status == "ready":
            self.db.exec("UPDATE bf_order SET status='ready', ready_at=NOW() WHERE id=%s", (oid,))
            self.db.exec("UPDATE bf_ticket SET bumped_at=COALESCE(bumped_at, NOW()), bumped_by=%s WHERE order_id=%s",
                         (self.uid, oid))
        else:
            self.db.exec("UPDATE bf_order SET status='making', done_at=NULL WHERE id=%s", (oid,))
        self.log("status", "#%d" % o["no"], status)
        bump_event()

    def void(self, oid, reason):
        self.need("POS", 2)
        reason = (reason or "").strip()
        if not reason:
            raise BizError("請輸入作廢原因")
        o = self.db.row("SELECT * FROM bf_order WHERE id=%s", (oid,))
        if not o or o["status"] == "void":
            raise BizError("找不到訂單或已作廢")
        with self.db.transaction():
            self.db.exec("UPDATE bf_order SET status='void', void_reason=%s WHERE id=%s", (reason[:100], oid))
            self.db.exec("UPDATE bf_ticket SET bumped_at=COALESCE(bumped_at, NOW()), bumped_by='void' WHERE order_id=%s",
                         (oid,))
            if o["member_id"]:
                back = o["points_used"] - o["points_earned"]
                if back:
                    self.db.exec("UPDATE bf_member SET points=points+%s WHERE id=%s", (back, o["member_id"]))
                    self.db.exec("INSERT INTO bf_point_log (member_id, order_id, delta, reason, uid) VALUES "
                                 "(%s,%s,%s,'訂單作廢退回',%s)", (o["member_id"], oid, back, self.uid))
                if o["paid"]:
                    self.db.exec("UPDATE bf_member SET visits=GREATEST(visits-1,0), spent=GREATEST(spent-%s,0) "
                                 "WHERE id=%s", (o["total"], o["member_id"]))
        self.log("void", "#%d" % o["no"], reason)
        bump_event()

    def reorder_lines(self, oid):
        """「再來一份」：把舊訂單換成點餐內容（下架或售完的品項略過）。"""
        items, groups, _ = self._items_map()
        rows = self.db.rows("SELECT * FROM bf_order_line WHERE order_id=%s ORDER BY id", (oid,))
        out, skipped = [], []

        def opts_of(item, text):
            res = []
            for part in [p for p in (text or "").split("、") if p]:
                name = re.sub(r"\+\d+$", "", part)
                for gid in item["optgroups"]:
                    g = groups.get(gid)
                    if g and any(o["name"] == name for o in g["options"]):
                        res.append({"g": gid, "o": name})
                        break
            return res
        for r in rows:
            if r["parent_id"]:
                continue
            it = items.get(r["item_id"])
            if not it or not it["active"] or it["sold_out"]:
                skipped.append(r["name"])
                continue
            ln = {"item_id": it["id"], "qty": r["qty"], "opts": opts_of(it, r["opts"]), "note": r["note"]}
            if it["combo"]:
                kids = [k for k in rows if k["parent_id"] == r["id"]]
                picks = []
                for k in kids:
                    sub = items.get(k["item_id"])
                    if not sub or not sub["active"] or sub["sold_out"]:
                        break
                    picks.append({"item_id": sub["id"], "opts": opts_of(sub, k["opts"])})
                if len(picks) != len(it["combo"]):
                    skipped.append(r["name"])
                    continue
                ln["combo"] = picks
            out.append(ln)
        return dict(lines=out, skipped=skipped)

    # ================================================================ 預約時段
    def slot_of(self, t, cfg=None):
        cfg = cfg or self.cfg()
        step = max(5, int(cfg.get("slot_minutes") or 15))
        mins = t.hour * 60 + t.minute
        start = mins - (mins - _hm(cfg["open_time"])) % step
        day = t.date()
        st = datetime.combine(day, datetime.min.time()) + timedelta(minutes=start)
        return self._slot_info(st, step, cfg)

    def _slot_info(self, st, step, cfg, counts=None):
        en = st + timedelta(minutes=step)
        if counts is None:
            r = self.db.row("SELECT COUNT(DISTINCT o.id) AS n, COALESCE(SUM(l.qty),0) AS q FROM bf_order o "
                            "LEFT JOIN bf_order_line l ON l.order_id=o.id AND l.parent_id IS NULL "
                            "WHERE o.pickup_at >= %s AND o.pickup_at < %s AND o.status<>'void'", (st, en))
            n, q = int(r["n"] or 0), int(r["q"] or 0)
        else:
            n, q = counts
        cap, capq = int(cfg.get("slot_capacity") or 0), int(cfg.get("slot_items") or 0)
        full = (cap and n >= cap) or (capq and q >= capq)
        return dict(start=st.strftime("%H:%M"), label="%s～%s" % (st.strftime("%H:%M"), en.strftime("%H:%M")),
                    orders=n, items=q, capacity=cap, item_cap=capq, available=not full,
                    past=st + timedelta(minutes=step) <= datetime.now())

    def slots(self, day=None):
        cfg = self.cfg()
        d = date.fromisoformat(day) if day else date.today()
        step = max(5, int(cfg.get("slot_minutes") or 15))
        base = datetime.combine(d, datetime.min.time())
        start, end = _hm(cfg["open_time"]), _hm(cfg["close_time"])
        rows = self.db.rows("SELECT o.id, o.pickup_at, (SELECT COALESCE(SUM(qty),0) FROM bf_order_line l "
                            "WHERE l.order_id=o.id AND l.parent_id IS NULL) AS q FROM bf_order o "
                            "WHERE o.pickup_at >= %s AND o.pickup_at < %s AND o.status<>'void'",
                            (base, base + timedelta(days=1)))
        out = []
        m = start
        while m < end:
            st = base + timedelta(minutes=m)
            en = st + timedelta(minutes=step)
            sel = [r for r in rows if st <= r["pickup_at"] < en]
            out.append(self._slot_info(st, step, cfg, (len(sel), sum(int(r["q"]) for r in sel))))
            m += step
        return out

    def scheduled(self, day=None):
        self.need("RSV", 1)
        d = day or date.today().isoformat()
        rows = self.db.rows("SELECT o.*, (SELECT GROUP_CONCAT(CONCAT(l.name, IF(l.qty>1, CONCAT('×', l.qty), '')) "
                            "ORDER BY l.id SEPARATOR '、') FROM bf_order_line l WHERE l.order_id=o.id AND "
                            "l.parent_id IS NULL) AS summary FROM bf_order o WHERE o.pickup_at IS NOT NULL AND "
                            "DATE(o.pickup_at)=%s ORDER BY o.pickup_at, o.no", (d,))
        return [_fmt_order(r) for r in rows]

    def scheduler_tick(self):
        """背景排程（每 15 秒）：時間到的預約單送廚房；列印失敗的出單自動重試。"""
        cfg = self.cfg()
        lead = int(cfg.get("lead_minutes") or 0)
        rows = self.db.rows("SELECT id FROM bf_order WHERE status='scheduled' AND pickup_at <= NOW() + INTERVAL %s MINUTE",
                            (lead,))
        for r in rows:
            self.db.exec("UPDATE bf_order SET status='making' WHERE id=%s AND status='scheduled'", (r["id"],))
            self.fire(r["id"])
        now = datetime.now()
        if now.second < 15:
            self.retry_failed_prints()
        return len(rows)

    # ================================================================ 熟客會員
    def member_lookup(self, phone):
        self.need("POS", 1)
        phone = re.sub(r"\D", "", phone or "")
        m = self.db.row("SELECT * FROM bf_member WHERE phone=%s", (phone,)) if phone else None
        if not m:
            return None
        return self._member_detail(m)

    def _member_detail(self, m):
        m["recent"] = [_fmt_order(r) for r in self.db.rows(
            "SELECT o.*, (SELECT GROUP_CONCAT(CONCAT(l.name, IF(l.qty>1, CONCAT('×', l.qty), '')) ORDER BY l.id "
            "SEPARATOR '、') FROM bf_order_line l WHERE l.order_id=o.id AND l.parent_id IS NULL) AS summary "
            "FROM bf_order o WHERE o.member_id=%s AND o.status<>'void' ORDER BY o.id DESC LIMIT 8", (m["id"],))]
        m["favorites"] = self.db.rows(
            "SELECT l.item_id, l.name, l.opts, SUM(l.qty) AS qty FROM bf_order_line l JOIN bf_order o ON o.id=l.order_id "
            "WHERE o.member_id=%s AND o.status<>'void' AND l.parent_id IS NULL GROUP BY l.item_id, l.name, l.opts "
            "ORDER BY qty DESC LIMIT 6", (m["id"],))
        for f in m["favorites"]:
            f["qty"] = int(f["qty"])
        m["last_visit"] = m["last_visit"].strftime("%Y-%m-%d %H:%M") if m.get("last_visit") else ""
        m["created_at"] = m["created_at"].strftime("%Y-%m-%d") if m.get("created_at") else ""
        m["rules_at"] = m["rules_at"].strftime("%Y-%m-%d %H:%M") if m.get("rules_at") else ""
        days = None
        if m["recent"]:
            days = (date.today() - date.fromisoformat(m["recent"][0]["day"])).days
        m["days_since"] = days
        return m

    def members(self, q="", sort="recent", segment=""):
        self.need("MBR", 1)
        where, args = [], []
        if q:
            where.append("(phone LIKE %s OR name LIKE %s)")
            args += ["%" + q + "%", "%" + q + "%"]
        if segment == "regular":
            where.append("visits >= 8")
        elif segment == "sleeping":
            where.append("last_visit < NOW() - INTERVAL 14 DAY")
        elif segment == "new":
            where.append("created_at > NOW() - INTERVAL 7 DAY")
        elif segment == "risk":
            where.append("(no_show > 0 OR blocked = 1)")
        order = {"recent": "last_visit DESC", "visits": "visits DESC", "spent": "spent DESC",
                 "points": "points DESC"}.get(sort, "last_visit DESC")
        rows = self.db.rows("SELECT * FROM bf_member%s ORDER BY %s LIMIT 500"
                            % ((" WHERE " + " AND ".join(where)) if where else "", order), tuple(args))
        for r in rows:
            r["last_visit"] = r["last_visit"].strftime("%Y-%m-%d %H:%M") if r["last_visit"] else ""
            r["created_at"] = r["created_at"].strftime("%Y-%m-%d")
            r["rules_at"] = r["rules_at"].strftime("%Y-%m-%d %H:%M") if r.get("rules_at") else ""
        return rows

    def member_get(self, mid):
        self.need("MBR", 1)
        m = self.db.row("SELECT * FROM bf_member WHERE id=%s", (mid,))
        if not m:
            raise BizError("找不到會員")
        m = self._member_detail(m)
        m["points_log"] = self.db.rows("SELECT * FROM bf_point_log WHERE member_id=%s ORDER BY id DESC LIMIT 30", (mid,))
        for p in m["points_log"]:
            p["at"] = p["at"].strftime("%Y-%m-%d %H:%M")
        return m

    def member_save(self, d):
        self.need("MBR")
        phone = re.sub(r"\D", "", d.get("phone") or "")
        if not PHONE_RE.match(phone):
            raise BizError("手機號碼格式要像 0912345678")
        if d.get("id"):
            if self.db.value("SELECT 1 FROM bf_member WHERE phone=%s AND id<>%s", (phone, int(d["id"]))):
                raise BizError("這支手機已經是別的會員")
            self.db.exec("UPDATE bf_member SET phone=%s, name=%s, note=%s WHERE id=%s",
                         (phone, (d.get("name") or "")[:40], (d.get("note") or "")[:200], int(d["id"])))
            return int(d["id"])
        if self.db.value("SELECT 1 FROM bf_member WHERE phone=%s", (phone,)):
            raise BizError("這支手機已經是會員")
        if not d.get("agree"):
            raise BizError("請先讓顧客看過並同意會員規則")
        mid = self.db.exec("INSERT INTO bf_member (phone, name, note) VALUES (%s,%s,%s)",
                           (phone, (d.get("name") or "")[:40], (d.get("note") or "")[:200]))
        self._agree(mid, self.uid)
        self.log("member_join", phone, "同意會員規則")
        return mid

    def member_quick(self, phone, name="", agree=False):
        """櫃台輸入手機號碼：有就帶出；沒有就先顯示會員規則，顧客同意（agree）後才加入。"""
        self.need("POS", 1)
        phone = re.sub(r"\D", "", phone or "")
        m = self.db.row("SELECT * FROM bf_member WHERE phone=%s", (phone,)) if phone else None
        if not m and not agree:
            if not PHONE_RE.match(phone):
                raise BizError("手機號碼格式要像 0912345678")
            return dict(need_agree=True, new=True, phone=phone, rules=self.rules())
        m = self._member_by_phone(phone, name)
        if agree:
            self._agree(m["id"], self.uid)
            self.log("member_join", phone, "同意會員規則")
            m = self.db.row("SELECT * FROM bf_member WHERE id=%s", (m["id"],))
        out = self._member_detail(m)
        ver = int(self.cfg().get("member_rules_ver") or 1)
        if not m["rules_at"] or m["rules_ver"] < ver:
            out["need_agree"], out["rules"] = True, self.rules()       # 規則改版或舊會員：請顧客再確認一次
        return out

    def member_agree(self, mid):
        self.need("POS", 1)
        m = self.db.row("SELECT phone FROM bf_member WHERE id=%s", (mid,))
        if not m:
            raise BizError("找不到會員")
        self._agree(mid, self.uid)
        self.log("member_agree", m["phone"], "同意會員規則")

    def member_points(self, mid, delta, reason):
        self.need("MBR")
        delta = int(delta or 0)
        if not delta:
            raise BizError("請輸入要增減的點數")
        m = self.db.row("SELECT * FROM bf_member WHERE id=%s", (mid,))
        if not m:
            raise BizError("找不到會員")
        if m["points"] + delta < 0:
            raise BizError("點數不能扣到負的")
        self.db.exec("UPDATE bf_member SET points=points+%s WHERE id=%s", (delta, mid))
        self.db.exec("INSERT INTO bf_point_log (member_id, delta, reason, uid) VALUES (%s,%s,%s,%s)",
                     (mid, delta, (reason or "手動調整")[:60], self.uid))
        self.log("points", m["phone"], "%+d %s" % (delta, reason))

    def member_delete(self, mid):
        self.need("MBR")
        if self.db.value("SELECT 1 FROM bf_order WHERE member_id=%s LIMIT 1", (mid,)):
            raise BizError("這位會員有消費紀錄，不能刪除")
        self.db.exec("DELETE FROM bf_point_log WHERE member_id=%s", (mid,))
        self.db.exec("DELETE FROM bf_member WHERE id=%s", (mid,))

    # ================================================================ 報表
    def report(self, d1=None, d2=None, include_training=False):
        self.need("RPT", 1)
        today = date.today()
        d1 = date.fromisoformat(d1) if d1 else today
        d2 = date.fromisoformat(d2) if d2 else d1
        if (d1 != today or d2 != today) and not self.can("RPT", 2):
            raise BizError("您只能查看今天的報表")
        base = "o.day BETWEEN %s AND %s AND o.status<>'void'" + ("" if include_training else " AND o.training=0")
        a = (d1, d2)
        k = self.db.row("SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS revenue, COALESCE(SUM(discount),0) AS discount, "
                        "COALESCE(SUM(platform_fee),0) AS fees, COALESCE(SUM(member_id IS NOT NULL),0) AS member_orders, "
                        "COALESCE(SUM(paid=0),0) AS unpaid, COALESCE(SUM(IF(paid=0,total,0)),0) AS unpaid_amt "
                        "FROM bf_order o WHERE " + base, a)
        k = {x: int(v or 0) for x, v in k.items()}
        k["avg"] = round(k["revenue"] / k["orders"]) if k["orders"] else 0
        k["voids"] = int(self.db.value("SELECT COUNT(*) FROM bf_order o WHERE o.day BETWEEN %s AND %s AND o.status='void'", a) or 0)
        k["days"] = (d2 - d1).days + 1

        def grp(col):
            return [dict(name=r["g"], orders=int(r["n"]), revenue=int(r["s"] or 0)) for r in self.db.rows(
                "SELECT %s AS g, COUNT(*) AS n, SUM(total) AS s FROM bf_order o WHERE %s GROUP BY g ORDER BY s DESC"
                % (col, base), a)]
        by_kind, by_source, by_pay = grp("kind"), grp("source"), grp("IF(paid=1, pay_method, '未付款')")
        hourly = self.db.rows("SELECT HOUR(created_at) AS h, COUNT(*) AS n, SUM(total) AS s FROM bf_order o WHERE "
                              + base + " GROUP BY h ORDER BY h", a)
        hourly = [dict(h=int(r["h"]), orders=int(r["n"]), revenue=int(r["s"] or 0)) for r in hourly]
        q15 = self.db.rows("SELECT FLOOR((HOUR(created_at)*60+MINUTE(created_at))/15) AS q, COUNT(*) AS n FROM bf_order o "
                           "WHERE " + base + " GROUP BY q ORDER BY n DESC LIMIT 1", a)
        peak = ""
        if q15:
            m = int(q15[0]["q"]) * 15
            peak = "%02d:%02d～%02d:%02d（平均每天 %.1f 單）" % (m // 60, m % 60, (m + 15) // 60, (m + 15) % 60,
                                                           int(q15[0]["n"]) / k["days"])
        top = self.db.rows("SELECT l.name, SUM(l.qty) AS qty, SUM(l.amount) AS amount FROM bf_order_line l JOIN bf_order o "
                           "ON o.id=l.order_id WHERE " + base + " AND l.parent_id IS NULL GROUP BY l.name "
                           "ORDER BY qty DESC LIMIT 15", a)
        top = [dict(name=r["name"], qty=int(r["qty"]), amount=int(r["amount"] or 0)) for r in top]
        made = self.db.rows("SELECT l.name, SUM(l.qty) AS qty FROM bf_order_line l JOIN bf_order o ON o.id=l.order_id "
                            "WHERE " + base + " AND l.station_id IS NOT NULL GROUP BY l.name ORDER BY qty DESC LIMIT 15", a)
        made = [dict(name=r["name"], qty=int(r["qty"])) for r in made]
        stations = self.db.rows(
            "SELECT s.name, s.color, COUNT(t.id) AS n, AVG(TIMESTAMPDIFF(SECOND, t.created_at, t.bumped_at)) AS avg_sec, "
            "MAX(TIMESTAMPDIFF(SECOND, t.created_at, t.bumped_at)) AS max_sec, "
            "SUM(t.print_status='fail') AS fails FROM bf_ticket t JOIN bf_order o ON o.id=t.order_id "
            "JOIN bf_station s ON s.id=t.station_id WHERE " + base + " AND t.bumped_at IS NOT NULL AND t.bumped_by<>'void' "
            "GROUP BY s.id ORDER BY s.sort", a)
        stations = [dict(name=r["name"], color=r["color"], tickets=int(r["n"]), avg_sec=int(r["avg_sec"] or 0),
                         max_sec=int(r["max_sec"] or 0), fails=int(r["fails"] or 0)) for r in stations]
        wait = self.db.value("SELECT AVG(TIMESTAMPDIFF(SECOND, fired_at, ready_at)) FROM bf_order o WHERE " + base +
                             " AND fired_at IS NOT NULL AND ready_at IS NOT NULL", a)
        k["avg_wait"] = int(wait or 0)
        daily = self.db.rows("SELECT day, COUNT(*) AS n, SUM(total) AS s FROM bf_order o WHERE " + base +
                             " GROUP BY day ORDER BY day", a)
        daily = [dict(day=r["day"].isoformat(), orders=int(r["n"]), revenue=int(r["s"] or 0)) for r in daily]
        rsv = self.db.row("SELECT COUNT(*) AS n, SUM(ready_at IS NOT NULL AND ready_at <= pickup_at) AS ontime "
                          "FROM bf_order o WHERE " + base + " AND pickup_at IS NOT NULL", a)
        k["reservations"] = int(rsv["n"] or 0)
        k["ontime"] = int(rsv["ontime"] or 0)
        new_members = int(self.db.value("SELECT COUNT(*) FROM bf_member WHERE DATE(created_at) BETWEEN %s AND %s", a) or 0)
        k["new_members"] = new_members
        return dict(d1=d1.isoformat(), d2=d2.isoformat(), kpi=k, by_kind=by_kind, by_source=by_source, by_pay=by_pay,
                    hourly=hourly, peak=peak, top=top, made=made, stations=stations, daily=daily)

    # ================================================================ 個人偏好、首頁狀態
    def pref(self, data=None):
        if not self.user:
            return {}
        cur = _j(self.db.value("SELECT data FROM bf_pref WHERE uid=%s", (self.uid,)), {})
        if data:
            cur.update(data)
            self.db.exec("REPLACE INTO bf_pref (uid, data) VALUES (%s, %s)", (self.uid, json.dumps(cur, ensure_ascii=False)))
        return cur

    def live(self):
        """櫃台右上角的即時狀態：製作中、待取餐、待接單、未付款、列印失敗。"""
        today = date.today()
        r = self.db.row("SELECT SUM(status='making') AS making, SUM(status='ready') AS ready, "
                        "SUM(status='pending') AS pending, SUM(status='scheduled') AS scheduled, "
                        "SUM(paid=0 AND status<>'void') AS unpaid, COUNT(*) AS orders, "
                        "SUM(IF(status<>'void' AND training=0, total, 0)) AS revenue FROM bf_order WHERE day=%s", (today,))
        out = {k: int(v or 0) for k, v in r.items()}
        out["print_fail"] = int(self.db.value("SELECT COUNT(*) FROM bf_ticket WHERE print_status='fail' AND bumped_at IS NULL") or 0)
        out["overdue"] = int(self.db.value(
            "SELECT COUNT(*) FROM bf_order WHERE day=%s AND paid=0 AND status IN ('pending','scheduled','making','ready') "
            "AND pickup_at IS NOT NULL AND pickup_at < NOW() - INTERVAL %s MINUTE",
            (today, int(self.cfg().get("noshow_minutes") or 30))) or 0)
        out["seq"] = EVENTS["seq"]
        return out


def _fmt_order(o):
    for k in ("created_at", "fired_at", "ready_at", "done_at", "paid_at"):
        if o.get(k):
            o[k] = o[k].strftime("%H:%M:%S")
    if o.get("pickup_at"):
        o["pickup_full"] = o["pickup_at"].strftime("%Y-%m-%d %H:%M")
        o["pickup_at"] = o["pickup_at"].strftime("%H:%M")
    if isinstance(o.get("day"), date):
        o["day"] = o["day"].isoformat()
    o["status_name"] = STATUS_NAMES.get(o.get("status"), o.get("status"))
    for t in o.get("tickets") or []:
        for k in ("created_at", "bumped_at"):
            if t.get(k):
                t[k] = t[k].strftime("%H:%M:%S")
    return o
