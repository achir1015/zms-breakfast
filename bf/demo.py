"""虛擬測試用範例：「晨光早餐店」的菜單、熟客、30 天營業紀錄，以及「尖峰模擬」（每隔幾秒自動來一張單）。

範例訂單都標記 training=1（報表預設不算），學習完可以一鍵清除。
"""
import json
import random
import threading
import time
from datetime import date, datetime, timedelta

from .core import BizError

SHOP = "晨光早餐店（範例）"

STATIONS = [  # 名稱, 顏色, 種類, 排序
    ("煎台", "#d6336c", "kitchen", 1), ("鐵板", "#e8590c", "kitchen", 2),
    ("飲料吧", "#1c7ed6", "kitchen", 3), ("櫃台", "#2f9e44", "counter", 9)]

OPTGROUPS = [  # 名稱, 複選, 必選, [(選項, 加價)]
    ("加料", 1, 0, [("加蛋", 10), ("加起司", 10), ("加玉米", 10), ("加肉鬆", 10), ("加培根", 15)]),
    ("蛋的熟度", 0, 0, [("全熟", 0), ("半熟", 0)]),
    ("吐司烤法", 0, 0, [("烤", 0), ("不烤", 0), ("切邊", 0)]),
    ("鐵板麵醬", 0, 1, [("黑胡椒", 0), ("蘑菇", 0), ("綜合", 0)]),
    ("冰熱", 0, 1, [("正常冰", 0), ("少冰", 0), ("去冰", 0), ("溫", 0), ("熱", 0)]),
    ("甜度", 0, 0, [("正常甜", 0), ("半糖", 0), ("微糖", 0), ("無糖", 0)]),
    ("杯型", 0, 0, [("中杯", 0), ("大杯", 10)]),
    ("辣度", 0, 0, [("不辣", 0), ("小辣", 0), ("辣", 0)]),
]

# 分類 → [(品名, 出單簡稱, 價格, 工作站, 圖示, [選項群組], 製作秒數)]
MENU = {
    ("漢堡", "#e67700"): [
        ("豬肉蛋堡", "豬蛋堡", 45, "煎台", "🍔", ["加料", "蛋的熟度"], 180),
        ("卡拉雞腿堡", "卡拉堡", 60, "煎台", "🍔", ["加料"], 240),
        ("牛肉起司堡", "牛起堡", 65, "煎台", "🍔", ["加料", "蛋的熟度"], 210),
        ("鮪魚蛋堡", "鮪蛋堡", 45, "煎台", "🍔", ["加料"], 150),
    ],
    ("吐司", "#f59f00"): [
        ("火腿蛋吐司", "火蛋吐", 35, "煎台", "🍞", ["加料", "吐司烤法", "蛋的熟度"], 150),
        ("培根蛋吐司", "培蛋吐", 40, "煎台", "🍞", ["加料", "吐司烤法", "蛋的熟度"], 150),
        ("花生厚片", "花厚", 30, "煎台", "🍞", ["吐司烤法"], 120),
        ("總匯三明治", "總匯", 55, "煎台", "🥪", ["吐司烤法"], 240),
    ],
    ("蛋餅", "#fab005"): [
        ("原味蛋餅", "原蛋餅", 30, "煎台", "🌯", ["加料", "辣度"], 150),
        ("起司蛋餅", "起蛋餅", 40, "煎台", "🌯", ["加料", "辣度"], 150),
        ("玉米蛋餅", "玉蛋餅", 40, "煎台", "🌯", ["加料", "辣度"], 150),
        ("鮪魚蛋餅", "鮪蛋餅", 45, "煎台", "🌯", ["加料", "辣度"], 150),
    ],
    ("鐵板麵", "#d9480f"): [
        ("鐵板麵＋荷包蛋", "鐵麵蛋", 55, "鐵板", "🍝", ["鐵板麵醬", "蛋的熟度"], 240),
        ("豬排鐵板麵", "豬排麵", 75, "鐵板", "🍝", ["鐵板麵醬"], 300),
        ("雞柳鐵板麵", "雞柳麵", 70, "鐵板", "🍝", ["鐵板麵醬"], 300),
    ],
    ("點心", "#c2255c"): [
        ("蘿蔔糕", "蘿蔔糕", 35, "鐵板", "🟫", ["加料", "辣度"], 180),
        ("薯餅", "薯餅", 25, "鐵板", "🥔", [], 150),
        ("雞塊（5塊）", "雞塊", 40, "鐵板", "🍗", [], 180),
        ("熱狗（2條）", "熱狗", 30, "鐵板", "🌭", [], 120),
        ("茶葉蛋", "茶葉蛋", 15, "櫃台", "🥚", [], 10),
    ],
    ("飲品", "#1971c2"): [
        ("古早味紅茶", "紅茶", 20, "飲料吧", "🥤", ["冰熱", "甜度", "杯型"], 40),
        ("香醇奶茶", "奶茶", 30, "飲料吧", "🧋", ["冰熱", "甜度", "杯型"], 50),
        ("無糖豆漿", "豆漿", 25, "飲料吧", "🥛", ["冰熱", "杯型"], 40),
        ("美式咖啡", "美式", 40, "飲料吧", "☕", ["冰熱", "杯型"], 90),
        ("拿鐵", "拿鐵", 55, "飲料吧", "☕", ["冰熱", "甜度", "杯型"], 120),
        ("瓶裝鮮奶", "鮮奶瓶", 35, "櫃台", "🍼", [], 10),
    ],
}

# 套餐：(品名, 價格, 圖示, [(欄位, [(品名, 加價)])])
COMBOS = [
    ("A 漢堡套餐", 85, "🍱", [("主餐", [("豬肉蛋堡", 0), ("鮪魚蛋堡", 0), ("卡拉雞腿堡", 15), ("牛肉起司堡", 20)]),
                            ("點心", [("薯餅", 0), ("熱狗（2條）", 5), ("雞塊（5塊）", 15)]),
                            ("飲料", [("古早味紅茶", 0), ("香醇奶茶", 10), ("無糖豆漿", 5), ("美式咖啡", 20)])]),
    ("B 蛋餅套餐", 60, "🍱", [("蛋餅", [("原味蛋餅", 0), ("起司蛋餅", 10), ("玉米蛋餅", 10), ("鮪魚蛋餅", 15)]),
                            ("飲料", [("古早味紅茶", 0), ("香醇奶茶", 10), ("無糖豆漿", 5)])]),
    ("C 鐵板麵套餐", 80, "🍱", [("麵", [("鐵板麵＋荷包蛋", 0), ("豬排鐵板麵", 20), ("雞柳鐵板麵", 15)]),
                              ("飲料", [("古早味紅茶", 0), ("香醇奶茶", 10), ("無糖豆漿", 5)])]),
    ("學生早安餐", 50, "🎒", [("主餐", [("火腿蛋吐司", 0), ("原味蛋餅", 0), ("花生厚片", 0)]),
                             ("飲料", [("古早味紅茶", 0), ("無糖豆漿", 0)])]),
]

SURNAMES = "陳林黃張李王吳劉蔡楊許鄭謝郭洪曾邱廖賴周"
TITLES = ["先生", "小姐", "同學", "大哥", "阿姨", "老師"]


def wipe(db):
    """清除菜單、訂單、會員（保留使用者與設定）。"""
    for t in ("bf_ticket", "bf_order_line", "bf_order", "bf_point_log", "bf_member", "bf_item", "bf_optgroup",
              "bf_category", "bf_station"):
        db.exec("DELETE FROM %s" % t)


def build_menu(db):
    sid = {}
    for name, color, kind, sort in STATIONS:
        sid[name] = db.exec("INSERT INTO bf_station (name, color, kind, sort) VALUES (%s,%s,%s,%s)", (name, color, kind, sort))
    db.exec("UPDATE bf_station SET backup_id=%s WHERE name='鐵板'", (sid["煎台"],))   # 鐵板出單機壞了印到煎台
    db.exec("UPDATE bf_station SET backup_id=%s WHERE name='煎台'", (sid["鐵板"],))
    gid = {}
    for i, (name, multi, req, opts) in enumerate(OPTGROUPS):
        gid[name] = db.exec("INSERT INTO bf_optgroup (name, multi, required, options, sort) VALUES (%s,%s,%s,%s,%s)",
                            (name, multi, req, json.dumps([{"name": n, "price": p} for n, p in opts], ensure_ascii=False), i))
    combo_cat = db.exec("INSERT INTO bf_category (name, color, sort) VALUES ('套餐', '#2b8a3e', 0)")
    iid = {}
    hot = iter("123456789")
    for ci, ((cat, color), items) in enumerate(MENU.items()):
        cid = db.exec("INSERT INTO bf_category (name, color, sort) VALUES (%s,%s,%s)", (cat, color, ci + 1))
        for k, (name, short, price, st, icon, groups, sec) in enumerate(items):
            iid[name] = db.exec(
                "INSERT INTO bf_item (cat_id, name, short, price, station_id, icon, optgroups, prep_sec, sort) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (cid, name, short, price, sid[st], icon, ",".join(str(gid[g]) for g in groups), sec, k))
    for k, (name, price, icon, slots) in enumerate(COMBOS):
        combo = [{"label": lbl, "choices": [{"item_id": iid[n], "add": a} for n, a in ch]} for lbl, ch in slots]
        iid[name] = db.exec("INSERT INTO bf_item (cat_id, name, short, price, icon, combo, sort, hotkey) "
                            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                            (combo_cat, name, name[:6], price, icon, json.dumps(combo, ensure_ascii=False), k, next(hot)))
    db.exec("REPLACE INTO sys_meta (k, v) VALUES ('cfg:shop_name', %s)", (json.dumps(SHOP, ensure_ascii=False),))
    db.exec("UPDATE sys_company SET name=%s WHERE id=1", (SHOP,))
    return iid


def random_lines(shop, menu, rnd):
    """隨機點一張早餐店常見的單（套餐多、飲料幾乎必點）。"""
    items = {i["id"]: i for i in menu["items"] if not i["sold_out"]}
    groups = {g["id"]: g for g in menu["optgroups"]}
    by_cat = {}
    for i in items.values():
        by_cat.setdefault(i["cat_id"], []).append(i)
    combos = [i for i in items.values() if i["combo"]]
    singles = [i for i in items.values() if not i["combo"]]
    drinks = [i for i in singles if i["station_id"] and any(groups.get(g, {}).get("name") == "冰熱" for g in i["optgroups"])]

    def opts(it):
        out = []
        for g in it["optgroups"]:
            grp = groups.get(g)
            if not grp:
                continue
            if grp["required"] or rnd.random() < (0.25 if grp["multi"] else 0.35):
                o = rnd.choice(grp["options"][:4] if grp["required"] else grp["options"])
                out.append({"g": g, "o": o["name"]})
        return out

    lines = []
    n = rnd.choices([1, 2, 3, 4], [45, 35, 14, 6])[0]
    for _ in range(n):
        if combos and rnd.random() < 0.42:
            c = rnd.choice(combos)
            picks = []
            for slot in c["combo"]:
                ch = rnd.choice(slot["choices"])
                sub = items.get(ch["item_id"])
                if not sub:
                    break
                picks.append({"item_id": sub["id"], "opts": opts(sub)})
            if len(picks) == len(c["combo"]):
                lines.append({"item_id": c["id"], "qty": 1, "opts": [], "combo": picks})
                continue
        it = rnd.choice(singles)
        lines.append({"item_id": it["id"], "qty": rnd.choices([1, 2, 3], [80, 16, 4])[0], "opts": opts(it)})
    if drinks and not any(items[l["item_id"]]["combo"] for l in lines) and rnd.random() < 0.7:
        d = rnd.choice(drinks)
        lines.append({"item_id": d["id"], "qty": 1, "opts": opts(d)})
    return lines


def build_members(db, rnd, n=48):
    out = []
    used = set()
    for i in range(n):
        while True:
            phone = "09%08d" % rnd.randint(10000000, 99999999)
            if phone not in used:
                used.add(phone)
                break
        name = rnd.choice(SURNAMES) + rnd.choice(TITLES)
        note = rnd.choice(["", "", "", "奶茶要去冰", "不吃辣", "蛋餅加辣", "對花生過敏", "每天 7:10 來"])
        mid = db.exec("INSERT INTO bf_member (phone, name, note, demo, created_at) VALUES (%s,%s,%s,1,%s)",
                      (phone, name, note, datetime.now() - timedelta(days=rnd.randint(5, 120))))
        out.append(mid)
    return out


def _minute_of_day(rnd):
    """早餐店一天的來客分布：06:30～08:30 是尖峰，09:30 後慢慢變少。"""
    peaks = [(6 * 60 + 50, 25, 0.38), (7 * 60 + 40, 22, 0.32), (9 * 60 + 30, 45, 0.18), (11 * 60, 50, 0.12)]
    r = rnd.random()
    acc = 0
    for mu, sd, w in peaks:
        acc += w
        if r <= acc:
            return int(min(13 * 60 + 20, max(5 * 60 + 40, rnd.gauss(mu, sd))))
    return 8 * 60


def build_history(shop, days=30, seed=7):
    """直接寫入 30 天的營業紀錄（含出單與備餐時間，報表才有資料）。"""
    db = shop.db
    rnd = random.Random(seed)
    menu = shop.menu()
    members = build_members(db, rnd)
    cfg = shop.cfg()
    plats = [p for p, pct in shop.platforms(cfg).items() if p != "電話外送"]
    pays = ["現金"] * 6 + ["悠遊卡"] * 2 + ["LINE Pay"] * 2 + ["街口支付", "信用卡"]
    items = {i["id"]: i for i in menu["items"]}
    imap, gmap, _ = shop._items_map()
    today = date.today()
    oid = int(db.value("SELECT COALESCE(MAX(id),0) FROM bf_order") or 0)
    lid = int(db.value("SELECT COALESCE(MAX(id),0) FROM bf_order_line") or 0)
    orders, lines_rows, tickets = [], [], []
    mstat = {}
    for back in range(days, 0, -1):
        day = today - timedelta(days=back)
        if day.weekday() == 6 and rnd.random() < 0.7:      # 星期日多半公休
            continue
        n = rnd.randint(130, 190) if day.weekday() < 5 else rnd.randint(90, 140)
        times = sorted(_minute_of_day(rnd) for _ in range(n))
        for no, m in enumerate(times, 1):
            created = datetime.combine(day, datetime.min.time()) + timedelta(minutes=m, seconds=rnd.randint(0, 59))
            kind = rnd.choices(["外帶", "內用", "自取", "外送"], [58, 22, 12, 8])[0]
            source = "櫃台"
            pickup = None
            if kind == "自取":
                source = "線上預點" if rnd.random() < 0.7 else "電話"
                pickup = created + timedelta(minutes=rnd.choice([15, 20, 30, 45]))
                pickup = pickup.replace(minute=pickup.minute - pickup.minute % 15, second=0)
            elif kind == "外送":
                source = rnd.choice(plats) if plats else "電話外送"
            try:
                priced = shop.price_lines(random_lines(shop, menu, rnd), imap, gmap)
            except BizError:
                continue
            sub = sum(l["amount"] for l in priced)
            mem = rnd.choice(members) if rnd.random() < 0.38 else None
            total = sub
            fee = round(total * shop.platforms(cfg).get(source, 0) / 100) if kind == "外送" else 0
            oid += 1
            fired = pickup - timedelta(minutes=12) if pickup else created
            prep = 0
            st_ids = set()
            for l in priced:
                lid += 1
                parent = lid
                lines_rows.append((lid, oid, None, l["item_id"], l["name"], l["qty"], l["price"], l["amount"], l["opts"],
                                   l["station_id"], 1))
                if l["station_id"]:
                    st_ids.add(l["station_id"])
                    prep = max(prep, items[l["item_id"]]["prep_sec"])
                for c in l["children"]:
                    lid += 1
                    lines_rows.append((lid, oid, parent, c["item_id"], c["name"], c["qty"], 0, 0, c["opts"],
                                       c["station_id"], 1))
                    if c["station_id"]:
                        st_ids.add(c["station_id"])
                        prep = max(prep, items[c["item_id"]]["prep_sec"])
            rush = 1.0 + (0.8 if 6 * 60 + 30 <= m <= 8 * 60 + 30 else 0)
            ready = fired + timedelta(seconds=int(prep * rush * rnd.uniform(0.8, 1.5)) + 30)
            for s in st_ids:
                tickets.append((oid, s, fired, fired + timedelta(seconds=int(prep * rush * rnd.uniform(0.5, 1.3)) + 20)))
            done = ready + timedelta(seconds=rnd.randint(20, 300))
            earn = total // int(cfg.get("points_per") or 50) if mem else 0
            orders.append((oid, day, no, kind, source, "", "done", 1, "外送平台" if kind == "外送" else rnd.choice(pays),
                           sub, 0, total, total, fee, mem, 0, earn, "", "", pickup, "", "", 1, "demo", created,
                           fired, ready, done, created))
            if mem:
                s = mstat.setdefault(mem, [0, 0, 0, None])
                s[0] += earn
                s[1] += 1
                s[2] += total
                s[3] = created
    db.exec_many("INSERT INTO bf_order (id, day, no, kind, source, table_no, status, paid, pay_method, subtotal, discount, "
                 "total, received, platform_fee, member_id, points_used, points_earned, cust_name, cust_phone, pickup_at, "
                 "note, token, training, created_by, created_at, fired_at, ready_at, done_at, paid_at) VALUES "
                 "(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)", orders)
    db.exec_many("INSERT INTO bf_order_line (id, order_id, parent_id, item_id, name, qty, price, amount, opts, station_id, "
                 "done) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)", lines_rows)
    db.exec_many("INSERT INTO bf_ticket (order_id, station_id, print_status, created_at, bumped_at, bumped_by) VALUES "
                 "(%s,%s,'screen',%s,%s,'demo')", tickets)
    for mid, (pts, visits, spent, last) in mstat.items():
        db.exec("UPDATE bf_member SET points=%s, visits=%s, spent=%s, last_visit=%s WHERE id=%s",
                (pts % 40, visits, spent, last, mid))
    return len(orders)


def load_sample(shop, with_history=True):
    """載入範例：清空菜單與訂單後建立晨光早餐店（使用者、權限、出單機以外的設定都保留）。"""
    shop.need("SYS")
    db = shop.db
    wipe(db)
    build_menu(db)
    n = build_history(shop) if with_history else 0
    # 今天的幾張預約單（給「預約自取」畫面看）
    rnd = random.Random()
    menu = shop.menu()
    now = datetime.now()
    cfg = shop.cfg()
    close = cfg["close_time"]
    for k in range(5):
        t = now + timedelta(minutes=30 + k * 20)
        if t.strftime("%H:%M") >= close or t.date() != now.date():
            break
        t = t.replace(minute=t.minute - t.minute % 15, second=0, microsecond=0)
        try:
            shop.create_order({"kind": "自取", "source": "線上預點" if k % 2 == 0 else "電話", "pickup_at": t.isoformat(),
                               "lines": random_lines(shop, menu, rnd), "cust_name": rnd.choice(SURNAMES) + "先生",
                               "cust_phone": "", "training": 1})
        except BizError:
            pass
    shop.log("demo_load", "", "%d 張歷史訂單" % n)
    return n


def clear_training(shop):
    shop.need("SYS")
    db = shop.db
    ids = [r["id"] for r in db.rows("SELECT id FROM bf_order WHERE training=1")]
    for i in range(0, len(ids), 500):
        part = ids[i:i + 500]
        ph = ",".join(["%s"] * len(part))
        db.exec("DELETE FROM bf_ticket WHERE order_id IN (%s)" % ph, part)
        db.exec("DELETE FROM bf_order_line WHERE order_id IN (%s)" % ph, part)
        db.exec("DELETE FROM bf_point_log WHERE order_id IN (%s)" % ph, part)
        db.exec("DELETE FROM bf_order WHERE id IN (%s)" % ph, part)
    db.exec("DELETE FROM bf_member WHERE demo=1 AND id NOT IN (SELECT member_id FROM bf_order WHERE member_id IS NOT NULL)")
    shop.log("demo_clear", "", "%d 張" % len(ids))
    return len(ids)


# ================================================================ 尖峰模擬
class Rush:
    """每隔幾秒自動來一張練習單（櫃台、線上、外送都有），讓員工練習看板與叫號。"""

    def __init__(self):
        self.thread = None
        self.stop_ev = threading.Event()
        self.count = 0
        self.interval = 8
        self.auto_bump = False
        self.until = 0

    @property
    def running(self):
        return bool(self.thread and self.thread.is_alive())

    def start(self, shop_factory, interval=8, minutes=10, auto_bump=False):
        self.stop()
        self.stop_ev = threading.Event()
        self.count = 0
        self.interval = max(2, int(interval))
        self.auto_bump = bool(auto_bump)
        self.until = time.time() + max(1, int(minutes)) * 60
        self.thread = threading.Thread(target=self._run, args=(shop_factory,), daemon=True)
        self.thread.start()

    def stop(self):
        self.stop_ev.set()
        t = self.thread
        if t and t.is_alive() and t is not threading.current_thread():
            t.join(timeout=3)

    def status(self):
        return dict(running=self.running, count=self.count, interval=self.interval,
                    left=max(0, int(self.until - time.time())) if self.running else 0, auto_bump=self.auto_bump)

    def _run(self, shop_factory):
        rnd = random.Random()
        while not self.stop_ev.is_set() and time.time() < self.until:
            shop = shop_factory()
            try:
                menu = shop.menu()
                kind = rnd.choices(["外帶", "內用", "自取", "外送"], [55, 20, 15, 10])[0]
                d = {"kind": kind, "lines": random_lines(shop, menu, rnd), "training": 1}
                if kind == "外送":
                    d["source"] = rnd.choice(list(shop.platforms()) or ["電話外送"])
                elif kind == "自取":
                    d["source"] = "線上預點"
                    d["cust_name"] = rnd.choice(SURNAMES) + rnd.choice(TITLES)
                if kind == "內用":
                    d["table_no"] = str(rnd.randint(1, 12))
                r = shop.create_order(d)
                if kind != "外送" and rnd.random() < 0.8:
                    shop.pay(r["id"], rnd.choice(["現金", "現金", "悠遊卡", "LINE Pay"]))
                self.count += 1
                if self.auto_bump:
                    for t in shop.db.rows("SELECT t.id FROM bf_ticket t JOIN bf_order o ON o.id=t.order_id WHERE "
                                          "t.bumped_at IS NULL AND o.training=1 AND t.created_at < NOW() - INTERVAL 40 SECOND"):
                        shop.bump(t["id"])
            except Exception as e:                       # 售完、時段滿等就略過這一張
                print("rush:", e)
            finally:
                shop.db.close()
            self.stop_ev.wait(self.interval * rnd.uniform(0.5, 1.5))


RUSH = Rush()
