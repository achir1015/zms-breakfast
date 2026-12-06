"""業務規則測試：用暫存資料夾啟動一個獨立的 MariaDB（埠 3688），建立範例後檢查點餐、出單分流、預約、會員、報表。

執行：.venv\\Scripts\\python -m pytest -q tests
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import urllib.request
from datetime import datetime, timedelta

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
TMP = tempfile.mkdtemp(prefix="bf-test-")
os.environ["BF_DATA_DIR"] = TMP
os.environ.setdefault("BF_MARIADB_BIN", os.path.join(HERE, "packaging", "mariadb", "bin"))

from bf import demo, server  # noqa: E402
from bf.core import BizError  # noqa: E402
from bf.settings import Settings  # noqa: E402
from bf.shop import Shop  # noqa: E402


@pytest.fixture(scope="module")
def shop():
    st = Settings.load()
    st.port = 3688
    st.save()
    server.start_database(st)
    assert server.STATE["ready"], server.STATE["error"]
    s = Shop(server.STATE["db"])
    s.create_first_admin("admin", "測試管理員", "admin123")
    s.login("admin", "admin123")
    demo.load_sample(s)
    yield s
    server.stop_database()
    shutil.rmtree(TMP, ignore_errors=True)


def _item(s, name):
    return next(i for i in s.menu()["items"] if i["name"] == name)


def _grp(s, name):
    return next(g for g in s.menu()["optgroups"] if g["name"] == name)


def test_sample_loaded(shop):
    m = shop.menu()
    assert len(m["items"]) >= 30 and len(m["stations"]) == 4
    assert shop.db.value("SELECT COUNT(*) FROM bf_order WHERE training=1") > 1000
    assert shop.db.value("SELECT COUNT(*) FROM bf_member") >= 40


def test_combo_split_to_stations(shop):
    combo = _item(shop, "A 漢堡套餐")
    burger, tea, hash_ = _item(shop, "卡拉雞腿堡"), _item(shop, "香醇奶茶"), _item(shop, "薯餅")
    ice, sweet = _grp(shop, "冰熱"), _grp(shop, "甜度")
    add = _grp(shop, "加料")
    r = shop.create_order({"kind": "外帶", "lines": [
        {"item_id": combo["id"], "qty": 2, "combo": [
            {"item_id": burger["id"], "opts": [{"g": add["id"], "o": "加起司"}]},
            {"item_id": hash_["id"]},
            {"item_id": tea["id"], "opts": [{"g": ice["id"], "o": "去冰"}, {"g": sweet["id"], "o": "半糖"}]}]}]})
    # 85 + 卡拉 15 + 起司 10 + 奶茶 10 = 120 × 2
    assert r["total"] == 240
    o = shop.order_get(r["id"])
    stations = {t["station"] for t in o["tickets"]}
    assert stations == {"煎台", "鐵板", "飲料吧"}            # 一張單拆成三站出單
    assert o["status"] == "making"
    for t in o["tickets"]:
        shop.bump(t["id"])
    assert shop.order_get(r["id"])["status"] == "ready"
    assert any(b["no"] == r["no"] for b in shop.board()["ready"])
    shop.set_status(r["id"], "done")
    assert shop.order_get(r["id"])["status"] == "done"


def test_required_option_and_soldout(shop):
    tea = _item(shop, "古早味紅茶")
    with pytest.raises(BizError, match="冰熱"):
        shop.create_order({"lines": [{"item_id": tea["id"]}]})
    egg = _item(shop, "茶葉蛋")
    shop.set_sold_out(egg["id"], True)
    with pytest.raises(BizError, match="售完"):
        shop.create_order({"lines": [{"item_id": egg["id"]}]})
    shop.set_sold_out(egg["id"], False)


def test_pay_points_and_reorder(shop):
    toast = _item(shop, "火腿蛋吐司")
    r = shop.create_order({"kind": "內用", "member_phone": "0911222333", "lines": [{"item_id": toast["id"], "qty": 3}]})
    pay = shop.pay(r["id"], "現金", 200)
    assert pay["change"] == 200 - 105 and pay["points_earned"] == 105 // 50
    m = shop.member_lookup("0911222333")
    assert m["points"] == 2 and m["visits"] == 1 and m["favorites"][0]["name"] == "火腿蛋吐司"
    again = shop.reorder_lines(r["id"])
    assert again["lines"][0]["item_id"] == toast["id"] and again["lines"][0]["qty"] == 3
    r2 = shop.create_order({"member_phone": "0911222333", "points_use": 2, "lines": again["lines"]})
    assert r2["discount"] == 2
    shop.void(r2["id"], "測試作廢")
    assert shop.member_lookup("0911222333")["points"] == 2      # 作廢退回點數


def test_reservation_scheduled_then_fired(shop):
    cfg = shop.cfg()
    noodles = _item(shop, "鐵板麵＋荷包蛋")
    sauce = _grp(shop, "鐵板麵醬")
    now = datetime.now()
    pickup = (now + timedelta(minutes=60)).replace(second=0, microsecond=0)
    if pickup.date() != now.date():
        pytest.skip("快半夜，跳過預約測試")
    r = shop.create_order({"kind": "自取", "pickup_at": pickup.isoformat(), "cust_name": "王先生",
                           "lines": [{"item_id": noodles["id"], "opts": [{"g": sauce["id"], "o": "蘑菇"}]}]})
    assert r["status"] == "scheduled"
    assert not shop.order_get(r["id"])["tickets"]                 # 還沒出單
    shop.db.exec("UPDATE bf_order SET pickup_at=NOW() + INTERVAL %s MINUTE WHERE id=%s",
                 (int(cfg["lead_minutes"]) - 1, r["id"]))
    shop.scheduler_tick()
    o = shop.order_get(r["id"])
    assert o["status"] == "making" and o["tickets"][0]["station"] == "鐵板"


def test_public_order_rules(shop):
    shop.save_cfg({"open_time": "00:00", "close_time": "23:59", "min_advance": 0, "slot_capacity": 1})
    tea = _item(shop, "無糖豆漿")
    ice = _grp(shop, "冰熱")
    line = [{"item_id": tea["id"], "opts": [{"g": ice["id"], "o": "熱"}]}]
    with pytest.raises(BizError, match="手機"):
        shop.create_order({"cust_name": "小明", "cust_phone": "123", "lines": line, "pickup_at": "23:58"}, public=True)
    now = datetime.now()
    if now.hour == 23 and now.minute > 40:
        pytest.skip("快半夜")
    slot = shop.slots()[-1]["start"]
    with pytest.raises(BizError, match="勾選"):                    # 沒勾「會到店取餐付款」
        shop.create_order({"cust_name": "小明", "cust_phone": "0922333444", "lines": line, "pickup_at": slot}, public=True)
    r = shop.create_order({"cust_name": "小明", "cust_phone": "0922333444", "lines": line, "pickup_at": slot,
                           "agree": True}, public=True)
    assert r["status"] == "pending" and r["token"] and r["confirm"]   # 新客要店家接單
    with pytest.raises(BizError, match="額滿"):                    # 每個時段只收 1 張
        shop.create_order({"cust_name": "小華", "cust_phone": "0922333555", "lines": line, "pickup_at": slot,
                           "agree": True}, public=True)
    shop.save_cfg({"open_time": "05:30", "close_time": "13:30", "min_advance": 15, "slot_capacity": 12})


def test_member_rules_and_no_show(shop):
    shop.save_cfg({"open_time": "00:00", "close_time": "23:59", "min_advance": 0, "slot_capacity": 50, "slot_items": 0})
    now = datetime.now()
    if now.hour == 23 and now.minute > 40:
        pytest.skip("快半夜")
    slot = shop.slots()[-1]["start"]
    tea = _item(shop, "無糖豆漿")
    ice = _grp(shop, "冰熱")
    line = [{"item_id": tea["id"], "opts": [{"g": ice["id"], "o": "熱"}]}]
    # 櫃台加入會員：先回傳規則，同意後才建立
    r = shop.member_quick("0955000111", "陳先生")
    assert r["need_agree"] and r["new"] and len(r["rules"]["lines"]) >= 5
    assert not shop.db.value("SELECT 1 FROM bf_member WHERE phone='0955000111'")
    m = shop.member_quick("0955000111", "陳先生", agree=True)
    assert m["rules_at"] and not m.get("need_agree")
    with pytest.raises(BizError, match="會員規則"):
        shop.member_save({"phone": "0955000222", "name": "林小姐"})
    # 新客金額上限
    big = [{"item_id": tea["id"], "qty": 15, "opts": [{"g": ice["id"], "o": "熱"}]}]
    with pytest.raises(BizError, match="第一次"):
        shop.create_order({"cust_name": "王", "cust_phone": "0955000333", "lines": big, "pickup_at": slot, "agree": True}, public=True)
    # 付過款的熟客 → 不用等接單
    a = shop.create_order({"cust_name": "王", "cust_phone": "0955000333", "lines": line, "pickup_at": slot, "agree": True}, public=True)
    assert a["status"] == "pending"
    shop.accept(a["id"])
    shop.pay(a["id"], "現金", 100)
    b = shop.create_order({"cust_name": "王", "cust_phone": "0955000333", "lines": line, "pickup_at": slot, "agree": True}, public=True)
    assert b["status"] == "scheduled"
    o = shop.order_get(b["id"])
    assert o["agreed_at"] and any(x["action"] == "建立訂單" for x in o["history"])
    # 棄單兩次 → 自動停權
    assert shop.mark_no_show(b["id"])["no_show"] == 1
    c = shop.create_order({"cust_name": "王", "cust_phone": "0955000333", "lines": line, "pickup_at": slot, "agree": True}, public=True)
    assert c["status"] == "pending"                                  # 棄單過 → 要店家確認
    res = shop.mark_no_show(c["id"])
    assert res["no_show"] == 2 and res["blocked"]
    with pytest.raises(BizError, match="無法線上預點"):
        shop.create_order({"cust_name": "王", "cust_phone": "0955000333", "lines": line, "pickup_at": slot, "agree": True}, public=True)
    assert shop.order_get(c["id"])["status"] == "void"
    mid = shop.db.value("SELECT id FROM bf_member WHERE phone='0955000333'")
    shop.member_block(mid, 0, reset=True)
    assert shop.db.row("SELECT no_show, blocked FROM bf_member WHERE id=%s", (mid,)) == {"no_show": 0, "blocked": 0}
    shop.save_cfg({"open_time": "05:30", "close_time": "13:30", "min_advance": 15, "slot_capacity": 12, "slot_items": 40})


def test_printer_fallback_to_backup(shop):
    st = {s["name"]: s for s in shop.menu()["stations"]}
    # 鐵板設成連不到的網路出單機，備援是煎台（也連不到）→ 標記失敗，但看板仍然看得到
    for name in ("鐵板", "煎台"):
        s = dict(st[name], printer="net", printer_addr="127.0.0.1:9")
        shop.save_station(s)
    hash_ = _item(shop, "薯餅")
    r = shop.create_order({"lines": [{"item_id": hash_["id"]}]})
    t = shop.order_get(r["id"])["tickets"][0]
    shop.print_ticket(t["id"])
    t = shop.db.row("SELECT * FROM bf_ticket WHERE id=%s", (t["id"],))
    assert t["print_status"] == "fail" and "沒有回應" in t["print_error"]
    assert any(x["id"] == t["id"] for x in shop.kds()["open"])
    for name in ("鐵板", "煎台"):
        shop.save_station(dict(st[name], printer="none", printer_addr=""))


def test_report(shop):
    from datetime import date
    rep = shop.report((date.today() - timedelta(days=30)).isoformat(), date.today().isoformat(), include_training=True)
    assert rep["kpi"]["orders"] > 1000 and rep["top"] and rep["hourly"] and rep["stations"]
    assert rep["peak"]


def test_http_permissions(shop):
    srv = server.serve(0)
    port = srv.server_address[1]

    def call(path, body=None, headers=None):
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path),
                                     data=json.dumps(body).encode() if body is not None else None,
                                     headers=dict({"Content-Type": "application/json"}, **(headers or {})))
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")
    assert call("/api/menu")[0] == 401                                       # 沒登入
    assert call("/api/pub_menu", headers={"Cf-Ray": "x"})[0] == 200          # 外部只能用線上點餐
    assert call("/api/login", {"uid": "admin", "pw": "admin123"}, headers={"Cf-Ray": "x"})[0] == 403
    code, j = call("/api/login", {"uid": "admin", "pw": "admin123"})
    assert code == 200
    code, j = call("/api/menu", headers={"X-Session": j["data"]["session"]})
    assert code == 200 and j["data"]["items"]
    srv.shutdown()


def test_upgrade_adds_new_columns():
    """舊版資料庫開啟時要補上新欄位（ALTER … ADD COLUMN IF NOT EXISTS）。"""
    from bf.schema import UPGRADE_COLS, ddl
    alters = [s for s in ddl() if s.startswith("ALTER")]
    assert len(alters) == sum(len(v) for v in UPGRADE_COLS.values())
