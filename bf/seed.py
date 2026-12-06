"""第一次使用的預設資料：權限功能、角色、店家參數預設值。"""

# 權限功能：(代號, 名稱, 說明)；等級 0 無、1 查詢、2 維護
FUNCS = [
    ("POS", "櫃台點餐收銀", "等級 1 可點餐、結帳、叫號；等級 2 另可作廢訂單、折扣、退款、開錢櫃"),
    ("KDS", "出單與備餐", "等級 1 可看出單看板、完成備餐；等級 2 可重印出單、調整工作站與出單機"),
    ("RSV", "預約自取與線上點餐", "等級 1 可查看預約、接受線上訂單；等級 2 可設定取餐時段、線上點餐開關"),
    ("MBR", "熟客會員", "等級 1 可查詢會員、累點；等級 2 可新增修改會員、調整點數、優惠設定"),
    ("MENU", "菜單管理", "等級 1 可查看菜單、設定售完；等級 2 可新增修改品項、價格、套餐、加料"),
    ("RPT", "營業報表", "等級 1 可看當日報表；等級 2 可看所有期間報表、匯出"),
    ("SYS", "系統管理", "使用者與權限、店家設定、網路連線、備份還原、版本更新、操作紀錄、範例資料"),
]
FUNC_NAMES = {f[0]: f[1] for f in FUNCS}
LEVEL_NAMES = {0: "無", 1: "查詢", 2: "維護"}


def _r(**kw):
    return {f[0]: kw.get(f[0], 0) for f in FUNCS}


ROLES = {
    "系統管理員": {f[0]: 2 for f in FUNCS},
    "老闆／店長": _r(POS=2, KDS=2, RSV=2, MBR=2, MENU=2, RPT=2),
    "櫃台人員": _r(POS=1, KDS=1, RSV=1, MBR=1, MENU=1, RPT=1),
    "廚房人員": _r(KDS=1, MENU=1),
    "外場人員": _r(POS=1, KDS=1, RSV=1, MBR=1),
}

# 店家參數（sys_meta 的 cfg:<名稱>），畫面「店家設定」可改
DEFAULT_CFG = {
    "shop_name": "",                 # 店名（出單、線上點餐頁標題）
    "shop_phone": "",
    "shop_addr": "",
    "open_time": "05:30",            # 營業時間（線上預約可選的時段）
    "close_time": "13:30",
    "slot_minutes": 15,              # 取餐時段長度
    "slot_capacity": 12,             # 每個時段最多接幾張預約單（避免同一時間塞車）
    "slot_items": 40,                # 每個時段最多幾份餐點（0＝不限）
    "lead_minutes": 12,              # 預約單在取餐前幾分鐘自動送進廚房出單
    "min_advance": 15,               # 線上點餐最快幾分鐘後取餐
    "online_enabled": 1,             # 開放線上預點
    "online_pay_note": "取餐時付款（現金／電子支付）",
    "online_confirm": 0,             # 線上訂單要櫃台按「接單」才送廚房（0＝自動接單）
    "online_limit": 2,               # 同一支手機同時最多幾張未取餐的線上訂單（防惡作劇）
    "online_daily_max": 5,           # 同一支手機一天最多幾張線上訂單
    "online_max_qty": 20,            # 一張線上訂單最多幾份餐點
    "online_new_max": 300,           # 第一次線上預點（還沒有取餐付款紀錄）的金額上限（0＝不限）
    "online_new_confirm": 1,         # 新客或棄單過的手機，線上訂單要櫃台「接單」才送廚房（可先打電話確認）
    "noshow_minutes": 30,            # 超過取餐時間幾分鐘沒來拿、沒付款 → 列為「逾時未取」
    "noshow_block": 2,               # 棄單累計幾次自動停止線上預點（0＝不自動停權）
    "member_rules_ver": 1,           # 會員規則版本（改了規則要大家重新確認就加 1）
    "member_rules_extra": "",        # 店家自訂的其他會員規則（一行一條）
    "points_per": 50,                # 每消費多少元得 1 點
    "points_value": 1,               # 1 點折抵多少元
    "member_discount": 0,            # 會員折扣（%）
    "ticket_header": "",             # 出單抬頭（空白＝店名）
    "ticket_footer": "謝謝光臨，祝您有美好的一天！",
    "auto_print_receipt": 0,         # 結帳後自動印顧客收據
    "call_voice": 1,                 # 叫號螢幕播放真人語音
    "lan_enabled": 0,                # 開放店內網路（廚房平板、叫號螢幕、手機點餐）
    "lan_port": 8686,
    "tunnel_mode": "off",            # 外出連線：off／quick／token（讓客人在家用手機預點）
    "tunnel_token": "",
    "tunnel_url": "",
    "pay_methods": "現金,悠遊卡,LINE Pay,街口支付,信用卡,外送平台",
    "delivery_platforms": "Uber Eats:30,foodpanda:32,電話外送:0",   # 名稱:抽成%
    "training": 0,                   # 練習模式（訂單標記為練習，不列入報表）
}


def seed_all(db, first=False):
    """每次開啟都會補上缺的參考資料（INSERT IGNORE，不覆蓋使用者修改過的內容）。"""
    import json
    db.exec("INSERT IGNORE INTO sys_company (id, name) VALUES (1, '')")
    db.exec_many("INSERT IGNORE INTO sys_meta (k, v) VALUES (%s, %s)",
                 [("cfg:" + k, json.dumps(v, ensure_ascii=False)) for k, v in DEFAULT_CFG.items()])
    if not db.value("SELECT COUNT(*) FROM bf_station"):
        db.exec_many("INSERT INTO bf_station (name, color, kind, sort) VALUES (%s, %s, %s, %s)", [
            ("鐵板", "#e8590c", "kitchen", 1), ("煎台", "#d6336c", "kitchen", 2),
            ("飲料吧", "#1c7ed6", "kitchen", 3), ("櫃台", "#2f9e44", "counter", 9)])
