"""資料表定義（唯一來源）：建表 SQL 與欄位中文說明。

表名前綴：sys_＝系統（使用者、權限、設定、紀錄）、bf_＝早餐店（工作站、菜單、訂單、出單、會員）。
"""

# (表名, 中文名稱, [(欄位, SQL 型別與屬性, 中文說明)], 其他限制)
TABLES = [
    ("sys_meta", "系統參數與店家設定", [
        ("k", "VARCHAR(60) NOT NULL PRIMARY KEY", "參數代號（cfg:開頭＝店家設定）"),
        ("v", "TEXT", "參數值（JSON）")], []),
    ("sys_company", "店家（單一公司）", [
        ("id", "INT NOT NULL PRIMARY KEY", "固定 1"),
        ("name", "VARCHAR(120) NOT NULL DEFAULT ''", "公司名稱"),
        ("out_dir", "VARCHAR(400) NOT NULL DEFAULT ''", "匯出資料夾")], []),
    ("sys_user", "使用者", [
        ("uid", "VARCHAR(30) NOT NULL PRIMARY KEY", "帳號"),
        ("name", "VARCHAR(60) NOT NULL", "姓名"),
        ("pw_hash", "VARCHAR(200) NOT NULL", "密碼雜湊（PBKDF2）"),
        ("role", "VARCHAR(30) NOT NULL DEFAULT ''", "角色範本"),
        ("dept", "VARCHAR(30) NOT NULL DEFAULT ''", "預設工作站（廚房人員登入後直接開這一站）"),
        ("is_admin", "TINYINT NOT NULL DEFAULT 0", "系統管理員"),
        ("active", "TINYINT NOT NULL DEFAULT 1", "啟用"),
        ("last_login", "DATETIME NULL", "最近登入"),
        ("created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "建立時間")], []),
    ("sys_user_perm", "使用者權限", [
        ("uid", "VARCHAR(30) NOT NULL", "帳號"),
        ("func", "VARCHAR(10) NOT NULL", "功能代號"),
        ("lvl", "TINYINT NOT NULL DEFAULT 0", "等級 0 無、1 查詢、2 維護")], ["PRIMARY KEY (uid, func)"]),
    ("sys_audit_log", "操作紀錄", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "時間"),
        ("uid", "VARCHAR(30) NOT NULL DEFAULT ''", "使用者"),
        ("action", "VARCHAR(30) NOT NULL", "動作"),
        ("target", "VARCHAR(80) NOT NULL DEFAULT ''", "對象"),
        ("detail", "TEXT", "內容")], ["KEY ix_at (at)"]),

    ("bf_station", "工作站（出單分流：鐵板、煎台、飲料吧、櫃台）", [
        ("id", "INT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("name", "VARCHAR(30) NOT NULL", "名稱"),
        ("color", "VARCHAR(10) NOT NULL DEFAULT '#888888'", "顏色"),
        ("kind", "VARCHAR(10) NOT NULL DEFAULT 'kitchen'", "kitchen 備餐站、counter 櫃台（印顧客收據／取餐單）"),
        ("printer", "VARCHAR(10) NOT NULL DEFAULT 'none'", "出單方式：none 只顯示在看板、net 網路出單機（ESC/POS 9100）、win Windows 印表機"),
        ("printer_addr", "VARCHAR(120) NOT NULL DEFAULT ''", "出單機位址（IP:埠）或 Windows 印表機名稱"),
        ("paper", "INT NOT NULL DEFAULT 58", "紙寬（58／80 mm）"),
        ("backup_id", "INT NULL", "備援工作站：出單機斷線時改印到這一站"),
        ("sort", "INT NOT NULL DEFAULT 0", "排序"),
        ("active", "TINYINT NOT NULL DEFAULT 1", "啟用")], []),
    ("bf_category", "菜單分類", [
        ("id", "INT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("name", "VARCHAR(30) NOT NULL", "名稱"),
        ("color", "VARCHAR(10) NOT NULL DEFAULT '#f08c00'", "按鈕顏色"),
        ("sort", "INT NOT NULL DEFAULT 0", "排序"),
        ("online", "TINYINT NOT NULL DEFAULT 1", "線上點餐顯示"),
        ("active", "TINYINT NOT NULL DEFAULT 1", "啟用")], []),
    ("bf_optgroup", "加料／口味選項群組（例：加料、蛋的熟度、甜度冰塊）", [
        ("id", "INT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("name", "VARCHAR(30) NOT NULL", "名稱"),
        ("multi", "TINYINT NOT NULL DEFAULT 0", "可複選"),
        ("required", "TINYINT NOT NULL DEFAULT 0", "必選"),
        ("options", "TEXT", "選項（JSON：[{name, price}]）"),
        ("sort", "INT NOT NULL DEFAULT 0", "排序")], []),
    ("bf_item", "品項（含套餐）", [
        ("id", "INT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("cat_id", "INT NOT NULL", "分類"),
        ("name", "VARCHAR(40) NOT NULL", "品名"),
        ("short", "VARCHAR(12) NOT NULL DEFAULT ''", "出單簡稱（廚房看得懂的短名）"),
        ("price", "INT NOT NULL DEFAULT 0", "售價"),
        ("station_id", "INT NULL", "出單工作站"),
        ("icon", "VARCHAR(8) NOT NULL DEFAULT ''", "圖示（表情符號）"),
        ("optgroups", "VARCHAR(200) NOT NULL DEFAULT ''", "可選的選項群組代號（逗號分隔）"),
        ("combo", "TEXT", "套餐內容（JSON：[{label, choices:[{item_id, add}]}]；空白＝單點）"),
        ("prep_sec", "INT NOT NULL DEFAULT 180", "標準製作秒數"),
        ("hotkey", "VARCHAR(4) NOT NULL DEFAULT ''", "快速鍵"),
        ("sold_out", "TINYINT NOT NULL DEFAULT 0", "今日售完"),
        ("online", "TINYINT NOT NULL DEFAULT 1", "線上點餐可點"),
        ("sort", "INT NOT NULL DEFAULT 0", "排序"),
        ("active", "TINYINT NOT NULL DEFAULT 1", "啟用")], ["KEY ix_cat (cat_id)"]),
    ("bf_member", "熟客會員", [
        ("id", "INT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("phone", "VARCHAR(20) NOT NULL", "手機號碼"),
        ("name", "VARCHAR(40) NOT NULL DEFAULT ''", "稱呼"),
        ("points", "INT NOT NULL DEFAULT 0", "目前點數"),
        ("visits", "INT NOT NULL DEFAULT 0", "來店次數"),
        ("spent", "INT NOT NULL DEFAULT 0", "累計消費"),
        ("last_visit", "DATETIME NULL", "最近來店"),
        ("note", "VARCHAR(200) NOT NULL DEFAULT ''", "備註（習慣、過敏）"),
        ("demo", "TINYINT NOT NULL DEFAULT 0", "範例資料"),
        ("created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "加入時間"),
        ("no_show", "INT NOT NULL DEFAULT 0", "線上預點未取餐（棄單）次數"),
        ("blocked", "TINYINT NOT NULL DEFAULT 0", "停止線上預點"),
        ("block_note", "VARCHAR(100) NOT NULL DEFAULT ''", "停權原因"),
        ("rules_at", "DATETIME NULL", "同意會員規則的時間"),
        ("rules_ver", "INT NOT NULL DEFAULT 0", "同意的會員規則版本"),
        ("rules_by", "VARCHAR(30) NOT NULL DEFAULT ''", "同意方式（online＝顧客自己在手機勾選，其他＝櫃台經手人）")],
     ["UNIQUE KEY ux_phone (phone)"]),
    ("bf_point_log", "會員點數異動", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("member_id", "INT NOT NULL", "會員"),
        ("order_id", "BIGINT NULL", "訂單"),
        ("delta", "INT NOT NULL", "增減"),
        ("reason", "VARCHAR(60) NOT NULL DEFAULT ''", "原因"),
        ("uid", "VARCHAR(30) NOT NULL DEFAULT ''", "經手人"),
        ("at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "時間")], ["KEY ix_m (member_id)"]),
    ("bf_order", "訂單", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("day", "DATE NOT NULL", "營業日"),
        ("no", "INT NOT NULL", "取餐號碼（每天從 1 開始）"),
        ("kind", "VARCHAR(6) NOT NULL DEFAULT '外帶'", "內用、外帶、自取、外送"),
        ("source", "VARCHAR(20) NOT NULL DEFAULT '櫃台'", "櫃台、線上預點、電話、外送平台名稱"),
        ("table_no", "VARCHAR(10) NOT NULL DEFAULT ''", "桌號"),
        ("status", "VARCHAR(10) NOT NULL DEFAULT 'making'", "pending 待確認、scheduled 預約待出單、making 製作中、ready 可取餐、done 已取餐、void 作廢"),
        ("paid", "TINYINT NOT NULL DEFAULT 0", "已付款"),
        ("pay_method", "VARCHAR(20) NOT NULL DEFAULT ''", "付款方式"),
        ("subtotal", "INT NOT NULL DEFAULT 0", "小計"),
        ("discount", "INT NOT NULL DEFAULT 0", "折扣（含點數折抵）"),
        ("total", "INT NOT NULL DEFAULT 0", "應收"),
        ("received", "INT NOT NULL DEFAULT 0", "收現"),
        ("platform_fee", "INT NOT NULL DEFAULT 0", "外送平台抽成"),
        ("member_id", "INT NULL", "會員"),
        ("points_used", "INT NOT NULL DEFAULT 0", "折抵點數"),
        ("points_earned", "INT NOT NULL DEFAULT 0", "獲得點數"),
        ("cust_name", "VARCHAR(40) NOT NULL DEFAULT ''", "顧客稱呼"),
        ("cust_phone", "VARCHAR(20) NOT NULL DEFAULT ''", "顧客電話"),
        ("pickup_at", "DATETIME NULL", "預約取餐時間"),
        ("note", "VARCHAR(200) NOT NULL DEFAULT ''", "整張備註"),
        ("token", "VARCHAR(24) NOT NULL DEFAULT ''", "線上訂單查詢代號"),
        ("training", "TINYINT NOT NULL DEFAULT 0", "練習／範例單（不列入報表）"),
        ("void_reason", "VARCHAR(100) NOT NULL DEFAULT ''", "作廢原因"),
        ("created_by", "VARCHAR(30) NOT NULL DEFAULT ''", "建單人（線上＝online）"),
        ("created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "建單時間"),
        ("fired_at", "DATETIME NULL", "送廚房出單時間"),
        ("ready_at", "DATETIME NULL", "備餐完成時間"),
        ("done_at", "DATETIME NULL", "取餐時間"),
        ("paid_at", "DATETIME NULL", "付款時間"),
        ("no_show", "TINYINT NOT NULL DEFAULT 0", "未取餐（棄單）"),
        ("client_ip", "VARCHAR(45) NOT NULL DEFAULT ''", "線上下單的網路位址（爭議時的證據）"),
        ("client_ua", "VARCHAR(160) NOT NULL DEFAULT ''", "線上下單的裝置／瀏覽器"),
        ("agreed_at", "DATETIME NULL", "顧客勾選「會到店取餐付款」與會員規則的時間")],
     ["UNIQUE KEY ux_day_no (day, no)", "KEY ix_status (status)", "KEY ix_pickup (pickup_at)", "KEY ix_token (token)",
      "KEY ix_member (member_id)"]),
    ("bf_order_line", "訂單明細", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("order_id", "BIGINT NOT NULL", "訂單"),
        ("parent_id", "BIGINT NULL", "所屬套餐明細（套餐內容會拆到各工作站）"),
        ("item_id", "INT NULL", "品項"),
        ("name", "VARCHAR(60) NOT NULL", "品名"),
        ("qty", "INT NOT NULL DEFAULT 1", "數量"),
        ("price", "INT NOT NULL DEFAULT 0", "單價（含加料）"),
        ("amount", "INT NOT NULL DEFAULT 0", "金額"),
        ("opts", "VARCHAR(200) NOT NULL DEFAULT ''", "加料／口味"),
        ("note", "VARCHAR(100) NOT NULL DEFAULT ''", "備註"),
        ("station_id", "INT NULL", "出單工作站"),
        ("done", "TINYINT NOT NULL DEFAULT 0", "已完成")], ["KEY ix_order (order_id)"]),
    ("bf_ticket", "出單（每張訂單依工作站拆成一張張出單）", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("order_id", "BIGINT NOT NULL", "訂單"),
        ("station_id", "INT NOT NULL", "工作站"),
        ("printed_to", "INT NULL", "實際印出的工作站（備援時不同）"),
        ("print_status", "VARCHAR(10) NOT NULL DEFAULT 'screen'", "screen 只顯示看板、ok 已印、fail 列印失敗、retry 重試中"),
        ("print_error", "VARCHAR(200) NOT NULL DEFAULT ''", "列印錯誤"),
        ("created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "出單時間"),
        ("bumped_at", "DATETIME NULL", "完成時間"),
        ("bumped_by", "VARCHAR(30) NOT NULL DEFAULT ''", "完成人")],
     ["KEY ix_station (station_id, bumped_at)", "KEY ix_order (order_id)"]),
    ("bf_pref", "個人偏好（教學是否看過、看板設定）", [
        ("uid", "VARCHAR(30) NOT NULL PRIMARY KEY", "帳號"),
        ("data", "TEXT", "設定（JSON）")], []),
]


# 舊版資料庫要補的欄位（ALTER … ADD COLUMN IF NOT EXISTS，重複執行沒關係）
UPGRADE_COLS = {"bf_member": ["no_show", "blocked", "block_note", "rules_at", "rules_ver", "rules_by"],
                "bf_order": ["no_show", "client_ip", "client_ua", "agreed_at"]}


def ddl():
    out = []
    for name, title, cols, extra in TABLES:
        body = ["  `%s` %s COMMENT '%s'" % (c, t, d.replace("'", "''")) for c, t, d in cols]
        body += ["  " + x for x in extra]
        out.append("CREATE TABLE IF NOT EXISTS `%s` (\n%s\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 "
                   "COLLATE=utf8mb4_unicode_ci COMMENT='%s'" % (name, ",\n".join(body), title))
        for c, t, d in cols:
            if c in UPGRADE_COLS.get(name, ()):
                out.append("ALTER TABLE `%s` ADD COLUMN IF NOT EXISTS `%s` %s COMMENT '%s'"
                           % (name, c, t, d.replace("'", "''")))
    return out
