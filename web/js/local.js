/* 線上版／手機版的「本機核心」：取代電腦版的 Python 伺服器與 MariaDB（docs/ 與手機 App 才會載入，放在 api.js 後面）。
 * - 所有資料（菜單、訂單、出單、會員、使用者、設定）都存在這台裝置瀏覽器的 IndexedDB，不會上傳到任何伺服器
 * - 業務規則照 bf/shop.py 一條一條移植（計價、出單分流、預約時段、防亂點、棄單、報表），回傳格式和電腦版 API 相同
 * - 同一台裝置開好幾個分頁（櫃台＋出單看板＋叫號螢幕＋顧客點餐頁）會共用同一份資料
 * - 不能做的事：直接連出單機（ESC/POS）、讓別的手機連進來（店內網路／外出連線）——這些請用 Windows／Mac 電腦版
 * 顧客點餐頁（order/）也載入這支檔案，用 window.BF_PUB 呼叫 pub_ 開頭的 API。
 */
(function () {
  const W = window;
  const IOS = W.ZMSIOS || null, AND = W.ZMSAndroid || null;          // 在 iPhone／iPad、Android App 裡
  const VERSION = IOS ? IOS.version : AND && AND.getVersion ? AND.getVersion() : (W.BF_WEB_VERSION || '1.0.0');
  const iosCall = (cmd, args) => W.webkit.messageHandlers.zms.postMessage({ cmd, args: args || [] });
  const APP = '資料助秘早餐店餐飲系統';
  const CREDIT = '開發：吳玉柱 先生 與 Claude AI Opus 5.5';
  const REPO = 'achir1015/zms-breakfast';

  // ================================================================ 預設資料（照 bf/seed.py）
  const FUNCS = [
    ['POS', '櫃台點餐收銀', '等級 1 可點餐、結帳、叫號；等級 2 另可作廢訂單、折扣、退款、開錢櫃'],
    ['KDS', '出單與備餐', '等級 1 可看出單看板、完成備餐；等級 2 可重印出單、調整工作站與出單機'],
    ['RSV', '預約自取與線上點餐', '等級 1 可查看預約、接受線上訂單；等級 2 可設定取餐時段、線上點餐開關'],
    ['MBR', '熟客會員', '等級 1 可查詢會員、累點；等級 2 可新增修改會員、調整點數、優惠設定'],
    ['MENU', '菜單管理', '等級 1 可查看菜單、設定售完；等級 2 可新增修改品項、價格、套餐、加料'],
    ['RPT', '營業報表', '等級 1 可看當日報表；等級 2 可看所有期間報表、匯出'],
    ['SYS', '系統管理', '使用者與權限、店家設定、網路連線、備份還原、版本更新、操作紀錄、範例資料'],
  ];
  const FUNC_NAMES = Object.fromEntries(FUNCS.map((f) => [f[0], f[1]]));
  const LEVEL_NAMES = { 0: '無', 1: '查詢', 2: '維護' };
  const R_ = (kw) => Object.fromEntries(FUNCS.map((f) => [f[0], kw[f[0]] || 0]));
  const ROLES = {
    '系統管理員': Object.fromEntries(FUNCS.map((f) => [f[0], 2])),
    '老闆／店長': R_({ POS: 2, KDS: 2, RSV: 2, MBR: 2, MENU: 2, RPT: 2 }),
    '櫃台人員': R_({ POS: 1, KDS: 1, RSV: 1, MBR: 1, MENU: 1, RPT: 1 }),
    '廚房人員': R_({ KDS: 1, MENU: 1 }),
    '外場人員': R_({ POS: 1, KDS: 1, RSV: 1, MBR: 1 }),
  };
  const DEFAULT_CFG = {
    shop_name: '', shop_phone: '', shop_addr: '', open_time: '05:30', close_time: '13:30', slot_minutes: 15,
    slot_capacity: 12, slot_items: 40, lead_minutes: 12, min_advance: 15, online_enabled: 1,
    online_pay_note: '取餐時付款（現金／電子支付）', online_confirm: 0, online_limit: 2, online_daily_max: 5,
    online_max_qty: 20, online_new_max: 300, online_new_confirm: 1, noshow_minutes: 30, noshow_block: 2,
    member_rules_ver: 1, member_rules_extra: '', points_per: 50, points_value: 1, member_discount: 0,
    ticket_header: '', ticket_footer: '謝謝光臨，祝您有美好的一天！', auto_print_receipt: 0, call_voice: 1,
    lan_enabled: 0, lan_port: 8686, tunnel_mode: 'off', tunnel_token: '', tunnel_url: '',
    pay_methods: '現金,悠遊卡,LINE Pay,街口支付,信用卡,外送平台',
    delivery_platforms: 'Uber Eats:30,foodpanda:32,電話外送:0', training: 0,
  };
  const RSV_KEYS = new Set(['open_time', 'close_time', 'slot_minutes', 'slot_capacity', 'slot_items', 'lead_minutes',
    'min_advance', 'online_enabled', 'online_pay_note', 'online_confirm', 'online_limit', 'online_daily_max',
    'online_max_qty', 'online_new_max', 'online_new_confirm', 'noshow_minutes', 'noshow_block']);
  const STATUS_NAMES = { pending: '待接單', scheduled: '預約待出單', making: '製作中', ready: '可取餐', done: '已取餐', void: '作廢' };
  const OPEN = ['pending', 'scheduled', 'making', 'ready'];
  const KINDS = ['內用', '外帶', '自取', '外送'];
  const ACTION_NAMES = { order_new: '建立訂單', pay: '結帳', void: '作廢', noshow: '標記未取（棄單）', accept: '接單',
    status: '改狀態', fire_now: '提前出單', reprint: '重印', receipt: '印收據', bump: '完成出單' };
  const PHONE_RE = /^09\d{8}$/;
  const NO_PRINTER = '線上版（瀏覽器）不能直接連接出單機：出單都會顯示在「出單看板」。要接網路／USB 出單機請用 Windows 或 Mac 電腦版。';

  // ================================================================ 小工具
  class BizError extends Error {}
  const bad = (m) => new BizError(m);
  const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
  const z2 = (n) => String(n).padStart(2, '0');
  const fmt = (d) => d.getFullYear() + '-' + z2(d.getMonth() + 1) + '-' + z2(d.getDate()) + ' ' + z2(d.getHours()) + ':' + z2(d.getMinutes()) + ':' + z2(d.getSeconds());
  const dt = (s) => new Date(String(s).replace(' ', 'T'));
  const nowS = () => fmt(new Date());
  const todayS = () => nowS().slice(0, 10);
  const addMin = (s, m) => fmt(new Date(dt(s).getTime() + m * 60000));
  const addSec = (s, sec) => fmt(new Date(dt(s).getTime() + sec * 1000));
  const secsBetween = (a, b) => Math.round((dt(b) - dt(a)) / 1000);
  const hms = (s) => (s ? String(s).slice(11, 19) : '');
  const hm = (s) => (s ? String(s).slice(11, 16) : '');
  const hmToMin = (s) => { const [h, m] = String(s || '0:0').split(':'); return int(h) * 60 + int(m); };
  const dayDiff = (a, b) => Math.round((dt(b + ' 12:00:00') - dt(a + ' 12:00:00')) / 86400000);
  const digits = (s) => String(s || '').replace(/\D/g, '');
  const sum = (arr, f) => arr.reduce((a, x) => a + (f ? f(x) : x), 0);
  const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  const token = (n) => { const a = new Uint8Array(n || 9); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };

  // ================================================================ 資料（記憶體＋IndexedDB）
  const TABLES = ['user', 'audit', 'station', 'category', 'optgroup', 'item', 'member', 'point_log', 'order', 'line', 'ticket'];
  const KEYS = ['meta', 'ids', 'sessions', 'prefs'].concat(TABLES);
  let D = null;                       // { meta:{cfg, company, seq}, ids:{}, sessions:{}, prefs:{}, user:[], … }
  const dirty = new Set();
  const VER = {};                     // 每張表的版本（新增／刪除時 +1，索引快取用）
  const CACHE = {};
  let myRev = '';
  const touch = (t) => { dirty.add(t); VER[t] = (VER[t] || 0) + 1; };
  const tbl = (t) => D[t];
  function mapBy(t, key) {
    key = key || 'id';
    const ck = t + ':' + key;
    const c = CACHE[ck];
    if (c && c.ver === VER[t]) return c.map;
    const map = new Map();
    for (const r of D[t]) map.set(r[key], r);
    CACHE[ck] = { ver: VER[t], map };
    return map;
  }
  function groupBy(t, key) {
    const ck = t + ':g:' + key;
    const c = CACHE[ck];
    if (c && c.ver === VER[t]) return c.map;
    const map = new Map();
    for (const r of D[t]) { const k = r[key]; if (!map.has(k)) map.set(k, []); map.get(k).push(r); }
    CACHE[ck] = { ver: VER[t], map };
    return map;
  }
  const byId = (t, id) => mapBy(t).get(int(id)) || null;
  function ins(t, row) {
    D.ids[t] = (D.ids[t] || 0) + 1;
    row.id = D.ids[t];
    D[t].push(row);
    touch(t); dirty.add('ids');
    return row.id;
  }
  function delWhere(t, pred) { const n = D[t].length; D[t] = D[t].filter((r) => !pred(r)); if (D[t].length !== n) touch(t); return n - D[t].length; }
  const linesOf = (oid) => groupBy('line', 'order_id').get(oid) || [];
  const ticketsOf = (oid) => groupBy('ticket', 'order_id').get(oid) || [];

  let dbp = null;
  function idb() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open('zms-breakfast', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function loadAll() {
    const d = await idb();
    const vals = await new Promise((res, rej) => {
      const t = d.transaction('kv', 'readonly'), s = t.objectStore('kv'), out = {};
      for (const k of KEYS) { const q = s.get(k); q.onsuccess = () => (out[k] = q.result); }
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
    });
    D = {};
    for (const k of KEYS) D[k] = vals[k] !== undefined ? vals[k] : (TABLES.includes(k) ? [] : {});
    D.meta.cfg = D.meta.cfg || {};
    D.meta.company = D.meta.company || { name: '' };
    D.meta.seq = D.meta.seq || 0;
    for (const t of TABLES) VER[t] = (VER[t] || 0) + 1;
    if (!vals.meta) {                 // 第一次使用：建立預設工作站（照電腦版 seed_all）
      for (const [name, color, kind, sort] of [['鐵板', '#e8590c', 'kitchen', 1], ['煎台', '#d6336c', 'kitchen', 2], ['飲料吧', '#1c7ed6', 'kitchen', 3], ['櫃台', '#2f9e44', 'counter', 9]])
        ins('station', newStation({ name, color, kind, sort }));
      dirty.add('meta');
    }
    myRev = localStorage.getItem('bf_rev') || '';
  }
  async function flush() {
    if (!dirty.size) return;
    const d = await idb();
    const keys = [...dirty];
    dirty.clear();
    await new Promise((res, rej) => {
      const t = d.transaction('kv', 'readwrite'), s = t.objectStore('kv');
      for (const k of keys) s.put(D[k], k);
      t.oncomplete = res;
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('儲存失敗（瀏覽器空間可能不足）'));
    });
    myRev = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    try { localStorage.setItem('bf_rev', myRev); } catch (e) { /* */ }
  }
  async function syncIn() {
    if (!D) return loadAll();
    const r = localStorage.getItem('bf_rev') || '';
    if (r !== myRev) await loadAll();           // 別的分頁改過資料 → 重新讀
  }
  const withLock = (fn) => (navigator.locks && navigator.locks.request ? navigator.locks.request('zms-breakfast-db', fn) : fn());
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => 0);

  // 欄位預設值（照 bf/schema.py）
  const newStation = (o) => Object.assign({ name: '', color: '#888888', kind: 'kitchen', printer: 'none', printer_addr: '', paper: 58, backup_id: null, sort: 0, active: 1 }, o);
  const newItem = (o) => Object.assign({ cat_id: 0, name: '', short: '', price: 0, station_id: null, icon: '', optgroups: [], combo: [], prep_sec: 180, hotkey: '', sold_out: 0, online: 1, sort: 0, active: 1 }, o);
  const newMember = (o) => Object.assign({ phone: '', name: '', points: 0, visits: 0, spent: 0, last_visit: null, note: '', demo: 0, created_at: nowS(), no_show: 0, blocked: 0, block_note: '', rules_at: null, rules_ver: 0, rules_by: '' }, o);
  const newOrder = (o) => Object.assign({ day: todayS(), no: 0, kind: '外帶', source: '櫃台', table_no: '', status: 'making', paid: 0, pay_method: '', subtotal: 0, discount: 0, total: 0, received: 0, platform_fee: 0,
    member_id: null, points_used: 0, points_earned: 0, cust_name: '', cust_phone: '', pickup_at: null, note: '', token: '', training: 0, void_reason: '', created_by: '', created_at: nowS(),
    fired_at: null, ready_at: null, done_at: null, paid_at: null, no_show: 0, client_ip: '', client_ua: '', agreed_at: null }, o);
  const newTicket = (o) => Object.assign({ order_id: 0, station_id: 0, printed_to: null, print_status: 'screen', print_error: '', created_at: nowS(), bumped_at: null, bumped_by: '' }, o);

  // ================================================================ 登入、權限、紀錄（照 bf/core.py）
  let U = null;                      // 目前這次呼叫的使用者 { uid, name, is_admin, role, dept, perms }
  const SYSTEM = { uid: 'system', name: '系統', is_admin: 1, role: '', dept: '', perms: {} };
  const uidOf = () => (U ? U.uid : '');
  const level = (f) => (!U ? 0 : U.is_admin ? 2 : int((U.perms || {})[f]));
  const can = (f, lvl) => level(f) >= (lvl === undefined ? 1 : lvl);
  const need = (f, lvl) => { lvl = lvl === undefined ? 2 : lvl; if (!can(f, lvl)) throw bad('您沒有「' + (FUNC_NAMES[f] || f) + '」的' + (LEVEL_NAMES[lvl] || '') + '權限'); };
  function log(action, target, detail) {
    D.audit.push({ id: (D.ids.audit = (D.ids.audit || 0) + 1), at: nowS(), uid: uidOf(), action, target: String(target ?? '').slice(0, 80), detail: String(detail ?? '').slice(0, 1000) });
    if (D.audit.length > 6000) D.audit.splice(0, D.audit.length - 5000);
    touch('audit'); dirty.add('ids');
  }
  const bumpEvent = () => { D.meta.seq = (D.meta.seq || 0) + 1; dirty.add('meta'); };

  // 密碼：PBKDF2（瀏覽器 WebCrypto）；不支援時（非 https）退回簡單雜湊
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  async function pwHash(pw, salt, iter) {
    salt = salt || token(12); iter = iter || 120000;
    if (crypto.subtle) {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: iter }, key, 256);
      return 'pbkdf2$' + iter + '$' + salt + '$' + hex(bits);
    }
    let h1 = 0x811c9dc5;
    for (const ch of salt + pw) { h1 ^= ch.charCodeAt(0); h1 = Math.imul(h1, 16777619) >>> 0; }
    return 'fnv$0$' + salt + '$' + h1.toString(16);
  }
  async function pwVerify(pw, stored) {
    const p = String(stored || '').split('$');
    if (p.length !== 4) return false;
    return (await pwHash(pw || '', p[2], int(p[1]) || 120000)) === stored;
  }
  const checkPw = (pw) => { if (String(pw || '').length < 6) throw bad('密碼至少 6 個字'); };
  function writePerms(u, perms) { u.perms = Object.fromEntries(FUNCS.map((f) => [f[0], int((perms || {})[f[0]])])); }
  async function insertUser(uid, name, pw, role, isAdmin, perms, dept) {
    uid = String(uid || '').trim();
    if (!uid) throw bad('請輸入帳號');
    const u = { uid, name: String(name || uid).trim(), pw_hash: await pwHash(pw), role: role || '', dept: dept || '', is_admin: isAdmin ? 1 : 0, active: 1, last_login: null, created_at: nowS() };
    writePerms(u, perms || ROLES[role] || {});
    D.user.push(u); touch('user');
  }
  const userBy = (uid) => D.user.find((u) => u.uid === uid) || null;
  const pubUser = (u) => (u ? { uid: u.uid, name: u.name, is_admin: !!u.is_admin, role: u.role, station: u.dept || '', perms: Object.fromEntries(FUNCS.map((f) => [f[0], u.is_admin ? 2 : int(u.perms[f[0]])])) } : null);

  // ================================================================ 店家設定（照 bf/shop.py）
  function cfg() {
    const out = Object.assign({}, DEFAULT_CFG, D.meta.cfg);
    out.shop_name = out.shop_name || D.meta.company.name || '早餐店';
    return out;
  }
  function rules(c) {
    c = c || cfg();
    const L = ['消費每滿 ' + c.points_per + ' 元累積 1 點，1 點可折抵 ' + c.points_value + ' 元，結帳時告訴櫃台要用點數。'];
    if (int(c.member_discount) > 0) L.push('會員消費享 ' + c.member_discount + '% 折扣。');
    L.push('線上預點請在選定的時段到店取餐並付款；超過取餐時間 ' + c.noshow_minutes + ' 分鐘沒有取餐，視為「棄單」。');
    if (int(c.noshow_block) > 0) L.push('棄單累計 ' + c.noshow_block + ' 次，將停止線上預點（仍可到店點餐），請到店洽詢恢復。');
    if (int(c.online_new_max) > 0) L.push('第一次線上預點金額上限 ' + c.online_new_max + ' 元，店家可能來電確認後才製作。');
    L.push('同一支手機同時最多 ' + c.online_limit + ' 張未取餐的線上訂單，一天最多 ' + c.online_daily_max + ' 張。');
    L.push('手機號碼只用來辨識會員、累積點數與取餐聯絡，不會提供給其他人。');
    L.push('訂單內容、下單時間、付款與點數紀錄，以本店系統紀錄為準；有疑問歡迎現場或來電查詢。');
    for (const x of String(c.member_rules_extra || '').split('\n')) if (x.trim()) L.push(x.trim());
    return { ver: int(c.member_rules_ver) || 1, shop: c.shop_name, lines: L };
  }
  function agree(m, via) { m.rules_at = nowS(); m.rules_ver = int(cfg().member_rules_ver) || 1; m.rules_by = String(via).slice(0, 30); touch('member'); }
  function saveCfg(vals) {
    vals = Object.fromEntries(Object.entries(vals || {}).filter(([k]) => k in DEFAULT_CFG));
    if (!Object.keys(vals).length) return cfg();
    if (Object.keys(vals).some((k) => !RSV_KEYS.has(k))) need('SYS'); else need('RSV');
    for (let [k, v] of Object.entries(vals)) {
      if (typeof DEFAULT_CFG[k] === 'number' && typeof v !== 'boolean') {
        const n = parseInt(v, 10);
        if (!Number.isFinite(n)) throw bad('「' + k + '」要填數字');
        v = n;
      }
      if ((k === 'open_time' || k === 'close_time') && !/^\d{1,2}:\d{2}$/.test(String(v))) throw bad('時間格式要像 05:30');
      D.meta.cfg[k] = v;
    }
    if ('shop_name' in vals) D.meta.company.name = vals.shop_name;
    dirty.add('meta');
    const lv = Object.assign({}, vals); delete lv.tunnel_token;
    log('cfg', '', JSON.stringify(lv));
    return cfg();
  }
  function platforms(c) {
    const out = {};
    for (const part of String((c || cfg()).delivery_platforms || '').split(',')) {
      const i = part.indexOf(':');
      const name = (i < 0 ? part : part.slice(0, i)).trim();
      if (name) out[name] = parseFloat(i < 0 ? 0 : part.slice(i + 1)) || 0;
    }
    return out;
  }

  // ================================================================ 菜單
  const bySort = (a, b) => (a.sort - b.sort) || (a.id - b.id);
  function menu(includeInactive, onlineOnly) {
    let cats = D.category.filter((c) => includeInactive || c.active).sort(bySort);
    let items = D.item.filter((i) => includeInactive || i.active).sort(bySort);
    const groups = D.optgroup.slice().sort(bySort);
    const stations = D.station.slice().sort(bySort);
    if (onlineOnly) {
      const ok = new Set(cats.filter((c) => c.online).map((c) => c.id));
      cats = cats.filter((c) => c.online);
      items = items.filter((i) => i.online && ok.has(i.cat_id));
    }
    return { categories: cats, items, optgroups: groups, stations };
  }
  const itemsMap = () => [mapBy('item'), mapBy('optgroup'), mapBy('station')];

  function saveStation(d) {
    need('KDS');
    const name = String(d.name || '').trim();
    if (!name) throw bad('請輸入工作站名稱');
    const v = { name: name.slice(0, 30), color: d.color || '#888888', kind: d.kind || 'kitchen', printer: d.printer || 'none', printer_addr: String(d.printer_addr || '').trim().slice(0, 120),
      paper: int(d.paper) || 58, backup_id: d.backup_id ? int(d.backup_id) : null, sort: int(d.sort), active: d.active === undefined ? 1 : int(d.active) };
    let sid;
    if (d.id) {
      if (d.backup_id && int(d.backup_id) === int(d.id)) throw bad('備援工作站不能是自己');
      const s = byId('station', d.id);
      if (!s) throw bad('找不到工作站');
      Object.assign(s, v); touch('station'); sid = s.id;
    } else sid = ins('station', newStation(v));
    log('station', sid, name);
    return sid;
  }
  function deleteStation(sid) {
    need('KDS'); sid = int(sid);
    if (D.item.some((i) => i.station_id === sid && i.active)) throw bad('還有品項出單到這個工作站，請先把品項改到別站');
    if (D.ticket.some((t) => t.station_id === sid)) { byId('station', sid).active = 0; touch('station'); } else delWhere('station', (s) => s.id === sid);
    log('station_del', sid);
  }
  function saveCategory(d) {
    need('MENU');
    const name = String(d.name || '').trim();
    if (!name) throw bad('請輸入分類名稱');
    const v = { name: name.slice(0, 30), color: d.color || '#f08c00', sort: int(d.sort), online: d.online === undefined ? 1 : int(d.online), active: d.active === undefined ? 1 : int(d.active) };
    if (d.id) { const c = byId('category', d.id); if (!c) throw bad('找不到分類'); Object.assign(c, v); touch('category'); return c.id; }
    return ins('category', v);
  }
  function deleteCategory(cid) {
    need('MENU'); cid = int(cid);
    if (D.item.some((i) => i.cat_id === cid && i.active)) throw bad('分類裡還有品項，請先刪除或移到別的分類');
    const c = byId('category', cid); if (c) { c.active = 0; touch('category'); }
  }
  function saveOptgroup(d) {
    need('MENU');
    const name = String(d.name || '').trim();
    if (!name) throw bad('請輸入選項群組名稱');
    const opts = [];
    for (const o of d.options || []) { const n = String(o.name || '').trim(); if (n) opts.push({ name: n.slice(0, 20), price: int(o.price) }); }
    if (!opts.length) throw bad('至少要有一個選項');
    const v = { name: name.slice(0, 30), multi: d.multi ? 1 : 0, required: d.required ? 1 : 0, options: opts, sort: int(d.sort) };
    if (d.id) { const g = byId('optgroup', d.id); if (!g) throw bad('找不到選項群組'); Object.assign(g, v); touch('optgroup'); return g.id; }
    return ins('optgroup', v);
  }
  function deleteOptgroup(gid) {
    need('MENU'); gid = int(gid);
    for (const it of D.item) it.optgroups = (it.optgroups || []).filter((x) => x !== gid);
    touch('item');
    delWhere('optgroup', (g) => g.id === gid);
  }
  function saveItem(d) {
    need('MENU');
    const name = String(d.name || '').trim();
    if (!name) throw bad('請輸入品名');
    if (!d.cat_id) throw bad('請選分類');
    const clean = [];
    for (const slot of d.combo || []) {
      const ch = (slot.choices || []).filter((c) => c.item_id).map((c) => ({ item_id: int(c.item_id), add: int(c.add) }));
      if (ch.length) clean.push({ label: String(slot.label || '選擇').slice(0, 12), choices: ch });
    }
    const price = int(d.price);
    if (price < 0) throw bad('售價不能是負的');
    const v = { cat_id: int(d.cat_id), name: name.slice(0, 40), short: String(d.short || '').trim().slice(0, 12), price, station_id: d.station_id ? int(d.station_id) : null,
      icon: String(d.icon || '').slice(0, 8), optgroups: (d.optgroups || []).map(int), combo: clean, prep_sec: int(d.prep_sec) || 180, hotkey: String(d.hotkey || '').slice(0, 4),
      sold_out: d.sold_out ? 1 : 0, online: d.online === undefined ? 1 : int(d.online), sort: int(d.sort), active: d.active === undefined ? 1 : int(d.active) };
    let iid;
    if (d.id) { const it = byId('item', d.id); if (!it) throw bad('找不到品項'); Object.assign(it, v); touch('item'); iid = it.id; } else iid = ins('item', newItem(v));
    log('item', iid, name + ' $' + price);
    return iid;
  }
  function deleteItem(iid) {
    need('MENU'); iid = int(iid);
    if (D.line.some((l) => l.item_id === iid)) { byId('item', iid).active = 0; touch('item'); } else delWhere('item', (i) => i.id === iid);
    log('item_del', iid);
  }
  function setSoldOut(iid, flag) {
    need('MENU', 1);
    const it = byId('item', iid); if (it) { it.sold_out = flag ? 1 : 0; touch('item'); }
    log('sold_out', iid, flag ? '售完' : '恢復供應');
    bumpEvent();
  }

  // ================================================================ 計價（不信任畫面送來的金額）
  function priceLines(lines, items, groups, pub) {
    if (!items) [items, groups] = itemsMap();
    const out = [];
    const optText = (item, opts, where) => {
      const allowed = new Set(item.optgroups || []);
      let add = 0; const names = [], picked = {};
      for (const o of opts || []) {
        const gid = int(o.g), g = groups.get(gid);
        if (!g || !allowed.has(gid)) throw bad('「' + item.name + '」沒有「' + o.o + '」這個選項');
        const opt = g.options.find((x) => x.name === o.o);
        if (!opt) throw bad('「' + item.name + '」沒有「' + o.o + '」這個選項');
        (picked[gid] = picked[gid] || []).push(opt.name);
        if (picked[gid].length > 1 && !g.multi) throw bad('「' + item.name + '」的「' + g.name + '」只能選一個');
        add += int(opt.price);
        names.push(opt.name + (opt.price ? '+' + opt.price : ''));
      }
      for (const gid of allowed) { const g = groups.get(gid); if (g && g.required && !picked[gid]) throw bad(where + '「' + item.name + '」請選擇' + g.name); }
      return [add, names.join('、')];
    };
    const check = (item) => {
      if (!item || !item.active) throw bad('有品項已經下架，請重新點餐');
      if (item.sold_out) throw bad('「' + item.name + '」今天已經售完');
      if (pub && !item.online) throw bad('「' + item.name + '」不開放線上點餐');
    };
    for (const ln of lines || []) {
      const item = items.get(int(ln.item_id));
      check(item);
      const qty = int(ln.qty || 1);
      if (qty < 1 || qty > 99) throw bad('數量要在 1～99 之間');
      let [add, otext] = optText(item, ln.opts, '');
      const children = [];
      if (item.combo && item.combo.length) {
        const picks = ln.combo || [];
        if (picks.length !== item.combo.length) throw bad('套餐「' + item.name + '」還沒選完');
        item.combo.forEach((slot, i) => {
          const pk = picks[i];
          const ch = slot.choices.find((c) => c.item_id === int(pk.item_id));
          if (!ch) throw bad('套餐「' + item.name + '」的' + slot.label + '選擇不正確');
          const sub = items.get(ch.item_id);
          check(sub);
          const [cadd, ctext] = optText(sub, pk.opts, slot.label);
          add += ch.add + cadd;
          children.push({ item_id: sub.id, name: sub.name, short: sub.short, qty, price: 0, amount: 0, opts: ctext, note: '', station_id: sub.station_id, slot: slot.label, add: ch.add + cadd });
        });
      }
      const price = item.price + add;
      out.push({ item_id: item.id, name: item.name, short: item.short, qty, price, amount: price * qty, opts: otext, note: String(ln.note || '').trim().slice(0, 100),
        station_id: children.length ? null : item.station_id, children });
    }
    if (!out.length) throw bad('還沒有點任何餐點');
    return out;
  }

  // ================================================================ 建立訂單
  function parsePickup(s) {
    if (!s) return null;
    s = String(s).trim();
    if (/^\d{1,2}:\d{2}$/.test(s)) { const [h, m] = s.split(':'); return todayS() + ' ' + z2(int(h)) + ':' + z2(int(m)) + ':00'; }
    const m = s.replace('T', ' ').slice(0, 16);
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(m)) throw bad('取餐時間格式不正確');
    return m + ':00';
  }
  const memberByPhone0 = (phone) => D.member.find((m) => m.phone === phone) || null;
  function memberByPhone(phone, name, create) {
    phone = digits(phone);
    if (!phone) return null;
    let m = memberByPhone0(phone);
    if (!m && create !== false) {
      if (!PHONE_RE.test(phone)) throw bad('手機號碼格式要像 0912345678');
      const id = ins('member', newMember({ phone, name: String(name || '').slice(0, 40) }));
      m = byId('member', id);
    } else if (m && name && !m.name) { m.name = name.slice(0, 40); touch('member'); }
    return m;
  }
  function createOrder(d, pub) {
    if (!pub) need('POS', 1);
    const c = cfg();
    const now = nowS(), today = now.slice(0, 10);
    const kind = d.kind || '外帶';
    if (!KINDS.includes(kind)) throw bad('用餐方式不正確');
    let source = String(d.source || (pub ? '線上預點' : '櫃台')).slice(0, 20);
    const plats = platforms(c);
    if (pub) { source = '線上預點'; if (!c.online_enabled) throw bad('目前暫停線上點餐，請直接到店點餐'); }
    const lines = priceLines(d.lines, null, null, pub);
    const subtotal = sum(lines, (l) => l.amount);
    let member = null, risky = false;
    const phone = digits(d.member_phone || d.cust_phone);
    const custName = String(d.cust_name || '').trim().slice(0, 40);
    if (pub) {
      if (!custName) throw bad('請輸入取餐稱呼');
      if (!PHONE_RE.test(phone)) throw bad('請輸入正確的手機號碼（例：0912345678）');
      if (!d.agree) throw bad('請先勾選「我會在時段內到店取餐並付款」並同意會員規則');
      const pm = memberByPhone0(phone);
      if (pm && pm.blocked) throw bad('這支手機目前無法線上預點（' + (pm.block_note || '棄單次數過多') + '），歡迎直接到店點餐或來電洽詢');
      const mine = D.order.filter((o) => o.cust_phone === phone && o.day === today);
      const openN = mine.filter((o) => OPEN.includes(o.status)).length;
      if (openN >= (int(c.online_limit) || 2)) throw bad('這支手機今天還有 ' + openN + ' 張訂單沒取餐，請先取餐或洽店家');
      const dayN = mine.filter((o) => o.source === '線上預點').length;
      if (int(c.online_daily_max) && dayN >= int(c.online_daily_max)) throw bad('這支手機今天的線上預點已達 ' + c.online_daily_max + ' 張，請直接到店或來電');
      const qty = sum(lines, (l) => l.qty);
      if (int(c.online_max_qty) && qty > int(c.online_max_qty)) throw bad('線上預點一次最多 ' + c.online_max_qty + ' 份，大量訂購請來電');
      const newbie = !pm || !D.order.some((o) => o.cust_phone === phone && o.paid);
      if (newbie && int(c.online_new_max) && subtotal > int(c.online_new_max)) throw bad('第一次線上預點金額上限 ' + c.online_new_max + ' 元，大量訂購請來電，謝謝！');
      risky = newbie || !!(pm && pm.no_show);
    }
    if (phone && (pub || d.member_phone)) member = memberByPhone(phone, custName);
    let discount = 0;
    if (member && int(c.member_discount) > 0) discount += Math.floor(subtotal * int(c.member_discount) / 100);
    const manual = int(d.discount);
    if (manual) { if (pub) throw bad('線上點餐不能自行折扣'); need('POS', 2); discount += manual; }
    const pointsUsed = int(d.points_use);
    if (pointsUsed) {
      if (!member || pub) throw bad('要先輸入會員手機才能用點數折抵');
      if (pointsUsed > member.points) throw bad('點數不足（目前 ' + member.points + ' 點）');
      discount += pointsUsed * (int(c.points_value) || 1);
    }
    discount = Math.min(discount, subtotal);
    const total = subtotal - discount;
    let fee = 0;
    if (source in plats && source !== '櫃台' && source !== '線上預點') fee = Math.round(total * plats[source] / 100);
    const pickup = parsePickup(d.pickup_at);
    if (pickup) {
      if (pickup < addMin(now, -1)) throw bad('取餐時間已經過了');
      if (pickup.slice(0, 10) !== today && pub) throw bad('線上預點只接受今天的訂單');
      const slot = slotOf(pickup, c);
      if (pub) {
        if (pickup < addMin(now, (int(c.min_advance) || 0) - 1)) throw bad('最快要 ' + c.min_advance + ' 分鐘後取餐，請選晚一點的時段');
        if (!slot.available) throw bad(slot.label + ' 這個時段已經額滿，請選其他時段');
      }
    }
    const training = (c.training || d.training) ? 1 : 0;
    const lead = int(c.lead_minutes);
    let status;
    if (pub && (c.online_confirm || (risky && c.online_new_confirm))) status = 'pending';
    else if (pickup && addMin(pickup, -lead) > now) status = 'scheduled';
    else status = 'making';
    const tok = token(9);
    const no = Math.max(0, ...D.order.filter((o) => o.day === today).map((o) => o.no)) + 1;
    const oid = ins('order', newOrder({ day: today, no, kind, source, table_no: String(d.table_no || '').slice(0, 10), status, subtotal, discount, total, platform_fee: fee,
      member_id: member ? member.id : null, points_used: pointsUsed, cust_name: custName, cust_phone: (pub || phone) ? phone : '', pickup_at: pickup,
      note: String(d.note || '').trim().slice(0, 200), token: tok, training, created_by: pub ? 'online' : uidOf(), created_at: now,
      client_ip: pub ? String(d._ip || '').slice(0, 45) : '', client_ua: pub ? String(d._ua || '').slice(0, 160) : '', agreed_at: pub ? now : null }));
    insertLines(oid, lines);
    if (pub && member) agree(member, 'online');
    if (pointsUsed) {
      member.points -= pointsUsed; touch('member');
      ins('point_log', { member_id: member.id, order_id: oid, delta: -pointsUsed, reason: '點數折抵', uid: uidOf(), at: now });
    }
    log('order_new', '#' + no, kind + ' ' + source + ' $' + total);
    if (d.pay && !pub) pay(oid, d.pay.method || '現金', int(d.pay.received));
    if (status === 'making') fire(oid);
    bumpEvent();
    return { id: oid, no, status, total, token: tok, discount, confirm: !!(pub && status === 'pending'), pickup_at: pickup ? hm(pickup) : '' };
  }
  function insertLines(oid, lines) {
    for (const l of lines) {
      const lid = ins('line', { order_id: oid, parent_id: null, item_id: l.item_id, name: l.name, qty: l.qty, price: l.price, amount: l.amount, opts: l.opts.slice(0, 200), note: l.note, station_id: l.station_id, done: 0 });
      for (const ch of l.children)
        ins('line', { order_id: oid, parent_id: lid, item_id: ch.item_id, name: ch.name, qty: ch.qty, price: 0, amount: 0, opts: ch.opts.slice(0, 200), note: ch.slot, station_id: ch.station_id, done: 0 });
    }
  }

  // ================================================================ 出單分流（線上版：只顯示在看板，不印）
  function fire(oid, reprintStation) {
    const o = byId('order', oid);
    if (!o || o.status === 'void') return;
    if (reprintStation === undefined && o.fired_at) return;
    if (reprintStation !== undefined) return;
    const sts = [...new Set(linesOf(o.id).filter((l) => l.station_id).map((l) => l.station_id))];
    for (const s of sts) ins('ticket', newTicket({ order_id: o.id, station_id: s }));
    const now = nowS();
    o.fired_at = now;
    o.status = sts.length ? 'making' : 'ready';
    if (!sts.length) o.ready_at = now;
    touch('order');
    bumpEvent();
  }
  function ticketLines(oid, sid) {
    const items = mapBy('item'), lm = mapBy('line');
    return linesOf(oid).filter((l) => l.station_id === sid).sort((a, b) => a.id - b.id).map((l) => {
      const it = items.get(l.item_id), p = l.parent_id ? lm.get(l.parent_id) : null;
      return Object.assign({}, l, { short: it ? it.short : null, combo_of: p ? p.name : null });
    });
  }
  function printReceipt(oid) {
    need('POS', 1);
    const o = byId('order', oid);
    if (!o) throw bad('找不到訂單');
    const c = cfg();
    const lines = linesOf(o.id).slice().sort((a, b) => a.id - b.id);
    const esc = (s) => String(s ?? '').replace(/[&<>]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[x]));
    const rows = lines.map((l) => l.parent_id ? '<tr><td colspan="2" class="c">　└ ' + esc(l.name) + (l.opts ? '（' + esc(l.opts) + '）' : '') + '</td></tr>'
      : '<tr><td>' + esc(l.name) + (l.qty > 1 ? ' ×' + l.qty : '') + (l.opts ? '<br><small>' + esc(l.opts) + '</small>' : '') + '</td><td class="r">' + l.amount + '</td></tr>').join('');
    const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>收據</title><style>body{font:14px/1.5 sans-serif;width:58mm;margin:0 auto}h2,p{text-align:center;margin:4px 0}h1{text-align:center;font-size:40px;margin:4px 0}table{width:100%;border-collapse:collapse}td{vertical-align:top;padding:2px 0}.r{text-align:right}.c{color:#555}hr{border:0;border-top:1px dashed #000}small{color:#555}</style></head><body>'
      + '<h2>' + esc(c.ticket_header || c.shop_name) + '</h2><p>取餐號碼</p><h1>' + o.no + '</h1><p>' + esc(o.kind) + (o.table_no ? ' 桌 ' + esc(o.table_no) : '') + (o.pickup_at ? '　取餐 ' + hm(o.pickup_at) : '') + '</p><hr><table>' + rows + '</table><hr>'
      + '<table><tr><td>小計</td><td class="r">' + o.subtotal + '</td></tr>' + (o.discount ? '<tr><td>折扣</td><td class="r">-' + o.discount + '</td></tr>' : '') + '<tr><td><b>合計</b></td><td class="r"><b>' + o.total + '</b></td></tr>'
      + (o.paid ? '<tr><td>' + esc(o.pay_method) + '</td><td class="r">' + o.received + '</td></tr>' : '<tr><td colspan="2">尚未付款</td></tr>') + '</table><hr><p>' + esc(o.created_at) + '</p><p>' + esc(c.ticket_footer) + '</p></body></html>';
    if (IOS) { iosCall('print', [html]).catch((e) => console.error(e)); log('receipt', '#' + o.no); return true; }      // AirPrint
    if (AND && AND.printHtml) { AND.printHtml(html); log('receipt', '#' + o.no); return true; }                         // Android 列印服務
    setTimeout(() => {               // 用瀏覽器列印（iPad／手機可以 AirPrint 或存成 PDF）
      const f = document.createElement('iframe');
      f.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
      document.body.appendChild(f);
      f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
      setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { /* */ } setTimeout(() => f.remove(), 60000); }, 200);
    }, 0);
    log('receipt', '#' + o.no);
    return true;
  }

  // ================================================================ 看板與叫號
  function kds(stationId, recent) {
    need('KDS', 1);
    stationId = int(stationId); recent = recent || 6;
    const om = mapBy('order'), sm = mapBy('station');
    const now = nowS(), since = addMin(now, -120);
    const mk = (t) => {
      const o = om.get(t.order_id), s = sm.get(t.station_id);
      if (!o || !s) return null;
      return Object.assign({}, t, { no: o.no, kind: o.kind, source: o.source, table_no: o.table_no, order_note: o.note, pickup_at: o.pickup_at, cust_name: o.cust_name,
        training: o.training, order_at: o.created_at, station: s.name, color: s.color, _st: o.status });
    };
    const mine = D.ticket.filter((t) => !stationId || t.station_id === stationId);
    const open = mine.filter((t) => !t.bumped_at).map(mk).filter((t) => t && (t._st === 'making' || t._st === 'ready')).sort((a, b) => a.id - b.id);
    const done = mine.filter((t) => t.bumped_at && t.bumped_at > since).map(mk).filter(Boolean).sort((a, b) => (a.bumped_at < b.bumped_at ? 1 : -1)).slice(0, recent);
    const items = mapBy('item');
    const agg = new Map();
    for (const t of open) {
      for (const l of linesOf(t.order_id)) {
        if (l.station_id !== t.station_id) continue;
        const it = items.get(l.item_id);
        const key = t.station_id + '|' + l.item_id + '|' + l.name;
        if (!agg.has(key)) agg.set(key, { station_id: t.station_id, name: (it && it.short) || l.name, full_name: l.name, qty: 0 });
        agg.get(key).qty += l.qty;
      }
    }
    for (const t of open.concat(done)) {
      t.lines = ticketLines(t.order_id, t.station_id);
      t.age = secsBetween(t.created_at, now);
      for (const k of ['created_at', 'bumped_at', 'order_at']) t[k] = hms(t[k]);
      t.pickup_at = hm(t.pickup_at);
      delete t._st;
    }
    return { open, done, summary: [...agg.values()].sort((a, b) => b.qty - a.qty), seq: D.meta.seq };
  }
  function bump(tid, undo) {
    need('KDS', 1);
    const t = byId('ticket', tid);
    if (!t) throw bad('找不到出單');
    const o = byId('order', t.order_id);
    const ls = linesOf(t.order_id).filter((l) => l.station_id === t.station_id);
    if (undo) {
      t.bumped_at = null; t.bumped_by = '';
      ls.forEach((l) => (l.done = 0));
      if (o && o.status === 'ready') { o.status = 'making'; o.ready_at = null; }
    } else {
      if (!t.bumped_at) { t.bumped_at = nowS(); t.bumped_by = uidOf(); }
      ls.forEach((l) => (l.done = 1));
      if (!ticketsOf(t.order_id).some((x) => !x.bumped_at) && o && o.status === 'making') { o.status = 'ready'; o.ready_at = nowS(); }
    }
    touch('ticket'); touch('line'); touch('order');
    bumpEvent();
  }
  function board() {
    const today = todayS();
    const rows = D.order.filter((o) => o.day === today && (o.status === 'making' || o.status === 'ready')).sort((a, b) => a.no - b.no);
    const making = rows.filter((r) => r.status === 'making').map((r) => ({ no: r.no, kind: r.kind }));
    const ready = rows.filter((r) => r.status === 'ready').sort((a, b) => ((a.ready_at || '') < (b.ready_at || '') ? 1 : -1))
      .map((r) => ({ no: r.no, kind: r.kind, name: r.cust_name, at: hms(r.ready_at) }));
    return { making, ready, seq: D.meta.seq, shop: cfg().shop_name };
  }

  // ================================================================ 訂單作業
  const summaryOf = (oid) => linesOf(oid).filter((l) => !l.parent_id).sort((a, b) => a.id - b.id).map((l) => l.name + (l.qty > 1 ? '×' + l.qty : '')).join('、') || null;
  function fmtOrder(o) {
    for (const k of ['created_at', 'fired_at', 'ready_at', 'done_at', 'paid_at']) if (o[k]) o[k] = hms(o[k]);
    if (o.pickup_at) { o.pickup_full = o.pickup_at.slice(0, 16); o.pickup_at = hm(o.pickup_at); }
    o.status_name = STATUS_NAMES[o.status] || o.status;
    for (const t of o.tickets || []) for (const k of ['created_at', 'bumped_at']) if (t[k]) t[k] = hms(t[k]);
    return o;
  }
  function overdue(o, now, minutes) {
    now = now || nowS();
    if (minutes === undefined) minutes = int(cfg().noshow_minutes) || 30;
    o.overdue = false;
    if (o.pickup_full && !o.paid && OPEN.includes(o.status)) o.overdue = addMin(o.pickup_full + ':00', minutes) < now;
    return o;
  }
  function orderGet(oid) {
    const src = byId('order', oid);
    if (!src) throw bad('找不到訂單');
    const o = Object.assign({}, src);
    const m = o.member_id ? byId('member', o.member_id) : null;
    o.member_name = m ? m.name : null; o.member_phone = m ? m.phone : null; o.member_points = m ? m.points : null;
    const sm = mapBy('station');
    o.lines = linesOf(o.id).slice().sort((a, b) => a.id - b.id).map((l) => Object.assign({}, l, { station: sm.get(l.station_id) ? sm.get(l.station_id).name : null }));
    o.tickets = ticketsOf(o.id).filter((t) => sm.get(t.station_id)).sort((a, b) => a.id - b.id).map((t) => Object.assign({}, t, { station: sm.get(t.station_id).name }));
    const tg = '#' + o.no, d2 = o.day;
    o.history = D.audit.filter((r) => r.target === tg && r.at.slice(0, 10) === d2).map((r) => ({ at: hms(r.at),
      uid: r.action === 'order_new' && o.created_by === 'online' ? '顧客（線上）' : (r.uid === '' || r.uid === 'system' ? '系統自動' : r.uid),
      action: ACTION_NAMES[r.action] || r.action, detail: r.detail || '' }));
    if (o.cust_phone) {
      const mm = memberByPhone0(o.cust_phone);
      if (mm) { o.phone_no_show = mm.no_show; o.phone_blocked = mm.blocked; o.phone_paid_orders = D.order.filter((x) => x.cust_phone === o.cust_phone && x.paid).length; }
    }
    return overdue(fmtOrder(o));
  }
  function orders(day, status, q, limit) {
    need('POS', 1);
    day = day || todayS(); limit = limit || 400;
    const c = cfg(), mins = int(c.noshow_minutes) || 30, now = nowS(), lim = addMin(now, -mins);
    let rows = D.order.filter((o) => o.day === day);
    if (status === 'open') rows = rows.filter((o) => OPEN.includes(o.status));
    else if (status === 'unpaid') rows = rows.filter((o) => !o.paid && o.status !== 'void');
    else if (status === 'overdue') rows = rows.filter((o) => !o.paid && OPEN.includes(o.status) && o.pickup_at && o.pickup_at < lim);
    else if (status === 'noshow') rows = rows.filter((o) => o.no_show);
    else if (status) rows = rows.filter((o) => o.status === status);
    if (q) { const n = /^\d+$/.test(q) ? int(q) : -1; rows = rows.filter((o) => o.no === n || o.cust_phone.includes(q) || o.cust_name.includes(q)); }
    rows = rows.sort((a, b) => b.no - a.no).slice(0, limit);
    return rows.map((r) => overdue(fmtOrder(Object.assign({}, r, { summary: summaryOf(r.id) })), now, mins));
  }
  function markNoShow(oid, note) {
    need('POS', 1);
    const o = byId('order', oid);
    if (!o || o.status === 'void' || o.status === 'done') throw bad('找不到訂單，或訂單已完成／作廢');
    if (o.paid) throw bad('這張訂單已經付款，不能標記棄單');
    const c = cfg();
    const reason = '未取餐（棄單）' + (note && note.trim() ? '：' + note.trim() : '');
    let out = { no_show: 0, blocked: false };
    o.status = 'void'; o.no_show = 1; o.void_reason = reason.slice(0, 100); touch('order');
    for (const t of ticketsOf(o.id)) { t.bumped_at = t.bumped_at || nowS(); t.bumped_by = 'noshow'; }
    touch('ticket');
    const m = o.cust_phone ? memberByPhone0(o.cust_phone) : null;
    if (m) {
      if (o.points_used) m.points += o.points_used;
      const n = m.no_show + 1, limit = int(c.noshow_block);
      const block = !!(limit && n >= limit && !m.blocked);
      m.no_show = n;
      if (block) { m.blocked = 1; m.block_note = '棄單 ' + n + ' 次自動停權'; }
      touch('member');
      out = { no_show: n, blocked: block || !!m.blocked, phone: m.phone };
    }
    log('noshow', '#' + o.no, o.cust_name + ' ' + o.cust_phone + ' 第' + out.no_show + '次');
    bumpEvent();
    return out;
  }
  function memberBlock(mid, blocked, note, reset) {
    need('MBR');
    const m = byId('member', mid);
    if (!m) throw bad('找不到會員');
    blocked = !!int(blocked);
    if (blocked && !String(note || '').trim()) throw bad('請輸入停權原因（顧客問起時可以說明）');
    m.blocked = blocked ? 1 : 0; m.block_note = blocked ? String(note || '').trim().slice(0, 100) : '';
    if (reset) m.no_show = 0;
    touch('member');
    log(blocked ? 'member_block' : 'member_unblock', m.phone, note || '');
  }
  function pay(oid, method, received) {
    need('POS', 1);
    const o = byId('order', oid);
    if (!o) throw bad('找不到訂單');
    if (o.status === 'void') throw bad('訂單已作廢');
    if (o.paid) throw bad('這張訂單已經付過款了');
    received = int(received);
    if (method === '現金' && received && received < o.total) throw bad('收現金額不足（應收 ' + o.total + ' 元）');
    const c = cfg();
    const earn = o.member_id && !o.training ? Math.floor(o.total / Math.max(1, int(c.points_per) || 50)) : 0;
    const now = nowS();
    Object.assign(o, { paid: 1, pay_method: String(method).slice(0, 20), received: received || o.total, paid_at: now, points_earned: earn });
    touch('order');
    if (o.member_id) {
      const m = byId('member', o.member_id);
      if (m) { m.points += earn; m.visits += 1; m.spent += o.total; m.last_visit = now; touch('member'); }
      if (earn) ins('point_log', { member_id: o.member_id, order_id: o.id, delta: earn, reason: '消費累點', uid: uidOf(), at: now });
    }
    log('pay', '#' + o.no, method + ' ' + o.total);
    return { change: received ? Math.max(0, received - o.total) : 0, points_earned: earn };
  }
  function accept(oid) {
    need('RSV', 1);
    const o = byId('order', oid);
    if (!o || o.status !== 'pending') throw bad('這張訂單不是待接單狀態');
    const lead = int(cfg().lead_minutes);
    if (o.pickup_at && addMin(o.pickup_at, -lead) > nowS()) { o.status = 'scheduled'; touch('order'); } else { o.status = 'making'; touch('order'); fire(o.id); }
    log('accept', '#' + o.no);
    bumpEvent();
  }
  function fireNow(oid) {
    need('POS', 1);
    const o = byId('order', oid);
    if (o && o.status === 'scheduled') { o.status = 'making'; touch('order'); }
    fire(int(oid));
  }
  function setStatus(oid, status) {
    need('POS', 1);
    if (!['ready', 'done', 'making'].includes(status)) throw bad('狀態不正確');
    const o = byId('order', oid);
    if (!o || o.status === 'void') throw bad('找不到訂單或已作廢');
    const now = nowS();
    if (status === 'done') { o.status = 'done'; o.done_at = now; o.ready_at = o.ready_at || now; for (const t of ticketsOf(o.id)) t.bumped_at = t.bumped_at || now; }
    else if (status === 'ready') { o.status = 'ready'; o.ready_at = now; for (const t of ticketsOf(o.id)) { t.bumped_at = t.bumped_at || now; t.bumped_by = uidOf(); } }
    else { o.status = 'making'; o.done_at = null; }
    touch('order'); touch('ticket');
    log('status', '#' + o.no, status);
    bumpEvent();
  }
  function voidOrder(oid, reason) {
    need('POS', 2);
    reason = String(reason || '').trim();
    if (!reason) throw bad('請輸入作廢原因');
    const o = byId('order', oid);
    if (!o || o.status === 'void') throw bad('找不到訂單或已作廢');
    o.status = 'void'; o.void_reason = reason.slice(0, 100); touch('order');
    for (const t of ticketsOf(o.id)) { t.bumped_at = t.bumped_at || nowS(); t.bumped_by = 'void'; }
    touch('ticket');
    if (o.member_id) {
      const m = byId('member', o.member_id);
      const back = o.points_used - o.points_earned;
      if (m && back) { m.points += back; ins('point_log', { member_id: m.id, order_id: o.id, delta: back, reason: '訂單作廢退回', uid: uidOf(), at: nowS() }); }
      if (m && o.paid) { m.visits = Math.max(m.visits - 1, 0); m.spent = Math.max(m.spent - o.total, 0); }
      touch('member');
    }
    log('void', '#' + o.no, reason);
    bumpEvent();
  }
  function reorderLines(oid) {
    const [items, groups] = itemsMap();
    const rows = linesOf(int(oid)).slice().sort((a, b) => a.id - b.id);
    const out = [], skipped = [];
    const optsOf = (item, text) => {
      const res = [];
      for (const part of String(text || '').split('、').filter(Boolean)) {
        const name = part.replace(/\+\d+$/, '');
        for (const gid of item.optgroups) { const g = groups.get(gid); if (g && g.options.some((o) => o.name === name)) { res.push({ g: gid, o: name }); break; } }
      }
      return res;
    };
    for (const r of rows) {
      if (r.parent_id) continue;
      const it = items.get(r.item_id);
      if (!it || !it.active || it.sold_out) { skipped.push(r.name); continue; }
      const ln = { item_id: it.id, qty: r.qty, opts: optsOf(it, r.opts), note: r.note };
      if (it.combo && it.combo.length) {
        const picks = [];
        for (const k of rows.filter((x) => x.parent_id === r.id)) {
          const sub = items.get(k.item_id);
          if (!sub || !sub.active || sub.sold_out) break;
          picks.push({ item_id: sub.id, opts: optsOf(sub, k.opts) });
        }
        if (picks.length !== it.combo.length) { skipped.push(r.name); continue; }
        ln.combo = picks;
      }
      out.push(ln);
    }
    return { lines: out, skipped };
  }

  // ================================================================ 預約時段
  function slotOf(t, c) {
    c = c || cfg();
    const step = Math.max(5, int(c.slot_minutes) || 15);
    const mins = hmToMin(t.slice(11, 16));
    const start = mins - (((mins - hmToMin(c.open_time)) % step) + step) % step;
    return slotInfo(t.slice(0, 10) + ' 00:00:00', start, step, c);
  }
  function slotInfo(base, startMin, step, c, counts) {
    const st = addMin(base, startMin), en = addMin(st, step);
    let n, q;
    if (!counts) {
      const os = D.order.filter((o) => o.pickup_at && o.pickup_at >= st && o.pickup_at < en && o.status !== 'void');
      n = os.length; q = sum(os, (o) => sum(linesOf(o.id).filter((l) => !l.parent_id), (l) => l.qty));
    } else [n, q] = counts;
    const cap = int(c.slot_capacity), capq = int(c.slot_items);
    const full = (cap && n >= cap) || (capq && q >= capq);
    return { start: hm(st), label: hm(st) + '～' + hm(en), orders: n, items: q, capacity: cap, item_cap: capq, available: !full, past: en <= nowS() };
  }
  function slots(day) {
    const c = cfg();
    const d = day || todayS();
    const step = Math.max(5, int(c.slot_minutes) || 15);
    const base = d + ' 00:00:00';
    const rows = D.order.filter((o) => o.pickup_at && o.pickup_at.slice(0, 10) === d && o.status !== 'void')
      .map((o) => ({ p: o.pickup_at, q: sum(linesOf(o.id).filter((l) => !l.parent_id), (l) => l.qty) }));
    const out = [];
    for (let m = hmToMin(c.open_time); m < hmToMin(c.close_time); m += step) {
      const st = addMin(base, m), en = addMin(st, step);
      const sel = rows.filter((r) => r.p >= st && r.p < en);
      out.push(slotInfo(base, m, step, c, [sel.length, sum(sel, (r) => r.q)]));
    }
    return out;
  }
  function scheduled(day) {
    need('RSV', 1);
    const d = day || todayS();
    return D.order.filter((o) => o.pickup_at && o.pickup_at.slice(0, 10) === d).sort((a, b) => (a.pickup_at < b.pickup_at ? -1 : a.pickup_at > b.pickup_at ? 1 : a.no - b.no))
      .map((r) => fmtOrder(Object.assign({}, r, { summary: summaryOf(r.id) })));
  }
  function schedulerTick() {
    const lim = addMin(nowS(), int(cfg().lead_minutes));
    const rows = D.order.filter((o) => o.status === 'scheduled' && o.pickup_at && o.pickup_at <= lim);
    for (const o of rows) { o.status = 'making'; touch('order'); fire(o.id); }
    return rows.length;
  }

  // ================================================================ 熟客會員
  function memberDetail(src) {
    const m = Object.assign({}, src);
    const mine = D.order.filter((o) => o.member_id === m.id && o.status !== 'void');
    m.recent = mine.slice().sort((a, b) => b.id - a.id).slice(0, 8).map((r) => fmtOrder(Object.assign({}, r, { summary: summaryOf(r.id) })));
    const fav = new Map();
    for (const o of mine) for (const l of linesOf(o.id)) {
      if (l.parent_id) continue;
      const k = l.item_id + '|' + l.name + '|' + l.opts;
      if (!fav.has(k)) fav.set(k, { item_id: l.item_id, name: l.name, opts: l.opts, qty: 0 });
      fav.get(k).qty += l.qty;
    }
    m.favorites = [...fav.values()].sort((a, b) => b.qty - a.qty).slice(0, 6);
    m.last_visit = m.last_visit ? m.last_visit.slice(0, 16) : '';
    m.created_at = m.created_at ? m.created_at.slice(0, 10) : '';
    m.rules_at = m.rules_at ? m.rules_at.slice(0, 16) : '';
    m.days_since = m.recent.length ? dayDiff(m.recent[0].day, todayS()) : null;
    return m;
  }
  function members(q, sort, segment) {
    need('MBR', 1);
    const now = nowS();
    let rows = D.member.slice();
    if (q) rows = rows.filter((m) => m.phone.includes(q) || m.name.includes(q));
    if (segment === 'regular') rows = rows.filter((m) => m.visits >= 8);
    else if (segment === 'sleeping') rows = rows.filter((m) => m.last_visit && m.last_visit < addMin(now, -14 * 1440));
    else if (segment === 'new') rows = rows.filter((m) => m.created_at > addMin(now, -7 * 1440));
    else if (segment === 'risk') rows = rows.filter((m) => m.no_show > 0 || m.blocked);
    const key = { recent: 'last_visit', visits: 'visits', spent: 'spent', points: 'points' }[sort] || 'last_visit';
    rows.sort((a, b) => { const x = a[key], y = b[key]; if (x === y) return 0; if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1; return x < y ? 1 : -1; });
    return rows.slice(0, 500).map((r) => Object.assign({}, r, { last_visit: r.last_visit ? r.last_visit.slice(0, 16) : '', created_at: (r.created_at || '').slice(0, 10), rules_at: r.rules_at ? r.rules_at.slice(0, 16) : '' }));
  }
  function memberGet(mid) {
    need('MBR', 1);
    const m0 = byId('member', mid);
    if (!m0) throw bad('找不到會員');
    const m = memberDetail(m0);
    m.points_log = D.point_log.filter((p) => p.member_id === m0.id).sort((a, b) => b.id - a.id).slice(0, 30).map((p) => Object.assign({}, p, { at: (p.at || '').slice(0, 16) }));
    return m;
  }
  function memberSave(d) {
    need('MBR');
    const phone = digits(d.phone);
    if (!PHONE_RE.test(phone)) throw bad('手機號碼格式要像 0912345678');
    if (d.id) {
      if (D.member.some((m) => m.phone === phone && m.id !== int(d.id))) throw bad('這支手機已經是別的會員');
      const m = byId('member', d.id); if (!m) throw bad('找不到會員');
      Object.assign(m, { phone, name: String(d.name || '').slice(0, 40), note: String(d.note || '').slice(0, 200) }); touch('member');
      return m.id;
    }
    if (memberByPhone0(phone)) throw bad('這支手機已經是會員');
    if (!d.agree) throw bad('請先讓顧客看過並同意會員規則');
    const mid = ins('member', newMember({ phone, name: String(d.name || '').slice(0, 40), note: String(d.note || '').slice(0, 200) }));
    agree(byId('member', mid), uidOf());
    log('member_join', phone, '同意會員規則');
    return mid;
  }
  function memberQuick(phone, name, agreeIt) {
    need('POS', 1);
    phone = digits(phone);
    let m = phone ? memberByPhone0(phone) : null;
    if (!m && !agreeIt) {
      if (!PHONE_RE.test(phone)) throw bad('手機號碼格式要像 0912345678');
      return { need_agree: true, new: true, phone, rules: rules() };
    }
    m = memberByPhone(phone, name);
    if (agreeIt) { agree(m, uidOf()); log('member_join', phone, '同意會員規則'); }
    const out = memberDetail(m);
    if (!m.rules_at || m.rules_ver < (int(cfg().member_rules_ver) || 1)) { out.need_agree = true; out.rules = rules(); }
    return out;
  }
  function memberPoints(mid, delta, reason) {
    need('MBR');
    delta = int(delta);
    if (!delta) throw bad('請輸入要增減的點數');
    const m = byId('member', mid);
    if (!m) throw bad('找不到會員');
    if (m.points + delta < 0) throw bad('點數不能扣到負的');
    m.points += delta; touch('member');
    ins('point_log', { member_id: m.id, order_id: null, delta, reason: String(reason || '手動調整').slice(0, 60), uid: uidOf(), at: nowS() });
    log('points', m.phone, (delta > 0 ? '+' : '') + delta + ' ' + (reason || ''));
  }
  function memberDelete(mid) {
    need('MBR'); mid = int(mid);
    if (D.order.some((o) => o.member_id === mid)) throw bad('這位會員有消費紀錄，不能刪除');
    delWhere('point_log', (p) => p.member_id === mid);
    delWhere('member', (m) => m.id === mid);
  }

  // ================================================================ 報表
  function report(d1, d2, incTraining) {
    need('RPT', 1);
    const today = todayS();
    d1 = d1 || today; d2 = d2 || d1;
    if ((d1 !== today || d2 !== today) && !can('RPT', 2)) throw bad('您只能查看今天的報表');
    const inRange = (o) => o.day >= d1 && o.day <= d2;
    const base = D.order.filter((o) => inRange(o) && o.status !== 'void' && (incTraining || !o.training));
    const k = { orders: base.length, revenue: sum(base, (o) => o.total), discount: sum(base, (o) => o.discount), fees: sum(base, (o) => o.platform_fee),
      member_orders: base.filter((o) => o.member_id).length, unpaid: base.filter((o) => !o.paid).length, unpaid_amt: sum(base.filter((o) => !o.paid), (o) => o.total) };
    k.avg = k.orders ? Math.round(k.revenue / k.orders) : 0;
    k.voids = D.order.filter((o) => inRange(o) && o.status === 'void').length;
    k.days = dayDiff(d1, d2) + 1;
    const grp = (f) => {
      const m = new Map();
      for (const o of base) { const g = f(o); if (!m.has(g)) m.set(g, { name: g, orders: 0, revenue: 0 }); const x = m.get(g); x.orders++; x.revenue += o.total; }
      return [...m.values()].sort((a, b) => b.revenue - a.revenue);
    };
    const hour = (s) => int(String(s).slice(11, 13)), minute = (s) => int(String(s).slice(14, 16));
    const hm_ = new Map();
    for (const o of base) { const h = hour(o.created_at); if (!hm_.has(h)) hm_.set(h, { h, orders: 0, revenue: 0 }); const x = hm_.get(h); x.orders++; x.revenue += o.total; }
    const hourly = [...hm_.values()].sort((a, b) => a.h - b.h);
    const q15 = new Map();
    for (const o of base) { const q = Math.floor((hour(o.created_at) * 60 + minute(o.created_at)) / 15); q15.set(q, (q15.get(q) || 0) + 1); }
    let peak = '';
    if (q15.size) {
      const [q, n] = [...q15.entries()].sort((a, b) => b[1] - a[1])[0];
      const m = q * 15;
      peak = z2(Math.floor(m / 60)) + ':' + z2(m % 60) + '～' + z2(Math.floor((m + 15) / 60)) + ':' + z2((m + 15) % 60) + '（平均每天 ' + (n / k.days).toFixed(1) + ' 單）';
    }
    const ids = new Set(base.map((o) => o.id));
    const topM = new Map(), madeM = new Map();
    for (const o of base) for (const l of linesOf(o.id)) {
      if (!l.parent_id) { if (!topM.has(l.name)) topM.set(l.name, { name: l.name, qty: 0, amount: 0 }); const x = topM.get(l.name); x.qty += l.qty; x.amount += l.amount; }
      if (l.station_id) { madeM.set(l.name, (madeM.get(l.name) || 0) + l.qty); }
    }
    const top = [...topM.values()].sort((a, b) => b.qty - a.qty).slice(0, 15);
    const made = [...madeM.entries()].map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty).slice(0, 15);
    const sm = new Map();
    for (const t of D.ticket) {
      if (!ids.has(t.order_id) || !t.bumped_at || t.bumped_by === 'void') continue;
      const s = byId('station', t.station_id); if (!s) continue;
      if (!sm.has(s.id)) sm.set(s.id, { s, n: 0, tot: 0, max: 0, fails: 0 });
      const x = sm.get(s.id), sec = secsBetween(t.created_at, t.bumped_at);
      x.n++; x.tot += sec; x.max = Math.max(x.max, sec); if (t.print_status === 'fail') x.fails++;
    }
    const stations = [...sm.values()].sort((a, b) => a.s.sort - b.s.sort).map((x) => ({ name: x.s.name, color: x.s.color, tickets: x.n, avg_sec: Math.floor(x.tot / x.n), max_sec: x.max, fails: x.fails }));
    const waits = base.filter((o) => o.fired_at && o.ready_at).map((o) => secsBetween(o.fired_at, o.ready_at));
    k.avg_wait = waits.length ? Math.floor(sum(waits) / waits.length) : 0;
    const dm = new Map();
    for (const o of base) { if (!dm.has(o.day)) dm.set(o.day, { day: o.day, orders: 0, revenue: 0 }); const x = dm.get(o.day); x.orders++; x.revenue += o.total; }
    const daily = [...dm.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
    const rsv = base.filter((o) => o.pickup_at);
    k.reservations = rsv.length;
    k.ontime = rsv.filter((o) => o.ready_at && o.ready_at <= o.pickup_at).length;
    k.new_members = D.member.filter((m) => (m.created_at || '').slice(0, 10) >= d1 && (m.created_at || '').slice(0, 10) <= d2).length;
    return { d1, d2, kpi: k, by_kind: grp((o) => o.kind), by_source: grp((o) => o.source), by_pay: grp((o) => (o.paid ? o.pay_method : '未付款')), hourly, peak, top, made, stations, daily };
  }

  function live() {
    const today = todayS();
    const rows = D.order.filter((o) => o.day === today);
    const cnt = (f) => rows.filter(f).length;
    const lim = addMin(nowS(), -(int(cfg().noshow_minutes) || 30));
    return { making: cnt((o) => o.status === 'making'), ready: cnt((o) => o.status === 'ready'), pending: cnt((o) => o.status === 'pending'), scheduled: cnt((o) => o.status === 'scheduled'),
      unpaid: cnt((o) => !o.paid && o.status !== 'void'), orders: rows.length, revenue: sum(rows.filter((o) => o.status !== 'void' && !o.training), (o) => o.total),
      print_fail: 0, overdue: cnt((o) => !o.paid && OPEN.includes(o.status) && o.pickup_at && o.pickup_at < lim), seq: D.meta.seq, rush: RUSH.status() };
  }

  // ================================================================ 範例資料「晨光早餐店」（照 bf/demo.py）
  const SHOP = '晨光早餐店（範例）';
  const STATIONS = [['煎台', '#d6336c', 'kitchen', 1], ['鐵板', '#e8590c', 'kitchen', 2], ['飲料吧', '#1c7ed6', 'kitchen', 3], ['櫃台', '#2f9e44', 'counter', 9]];
  const OPTGROUPS = [
    ['加料', 1, 0, [['加蛋', 10], ['加起司', 10], ['加玉米', 10], ['加肉鬆', 10], ['加培根', 15]]],
    ['蛋的熟度', 0, 0, [['全熟', 0], ['半熟', 0]]],
    ['吐司烤法', 0, 0, [['烤', 0], ['不烤', 0], ['切邊', 0]]],
    ['鐵板麵醬', 0, 1, [['黑胡椒', 0], ['蘑菇', 0], ['綜合', 0]]],
    ['冰熱', 0, 1, [['正常冰', 0], ['少冰', 0], ['去冰', 0], ['溫', 0], ['熱', 0]]],
    ['甜度', 0, 0, [['正常甜', 0], ['半糖', 0], ['微糖', 0], ['無糖', 0]]],
    ['杯型', 0, 0, [['中杯', 0], ['大杯', 10]]],
    ['辣度', 0, 0, [['不辣', 0], ['小辣', 0], ['辣', 0]]],
  ];
  const MENU = [
    ['漢堡', '#e67700', [['豬肉蛋堡', '豬蛋堡', 45, '煎台', '🍔', ['加料', '蛋的熟度'], 180], ['卡拉雞腿堡', '卡拉堡', 60, '煎台', '🍔', ['加料'], 240],
      ['牛肉起司堡', '牛起堡', 65, '煎台', '🍔', ['加料', '蛋的熟度'], 210], ['鮪魚蛋堡', '鮪蛋堡', 45, '煎台', '🍔', ['加料'], 150]]],
    ['吐司', '#f59f00', [['火腿蛋吐司', '火蛋吐', 35, '煎台', '🍞', ['加料', '吐司烤法', '蛋的熟度'], 150], ['培根蛋吐司', '培蛋吐', 40, '煎台', '🍞', ['加料', '吐司烤法', '蛋的熟度'], 150],
      ['花生厚片', '花厚', 30, '煎台', '🍞', ['吐司烤法'], 120], ['總匯三明治', '總匯', 55, '煎台', '🥪', ['吐司烤法'], 240]]],
    ['蛋餅', '#fab005', [['原味蛋餅', '原蛋餅', 30, '煎台', '🌯', ['加料', '辣度'], 150], ['起司蛋餅', '起蛋餅', 40, '煎台', '🌯', ['加料', '辣度'], 150],
      ['玉米蛋餅', '玉蛋餅', 40, '煎台', '🌯', ['加料', '辣度'], 150], ['鮪魚蛋餅', '鮪蛋餅', 45, '煎台', '🌯', ['加料', '辣度'], 150]]],
    ['鐵板麵', '#d9480f', [['鐵板麵＋荷包蛋', '鐵麵蛋', 55, '鐵板', '🍝', ['鐵板麵醬', '蛋的熟度'], 240], ['豬排鐵板麵', '豬排麵', 75, '鐵板', '🍝', ['鐵板麵醬'], 300],
      ['雞柳鐵板麵', '雞柳麵', 70, '鐵板', '🍝', ['鐵板麵醬'], 300]]],
    ['點心', '#c2255c', [['蘿蔔糕', '蘿蔔糕', 35, '鐵板', '🟫', ['加料', '辣度'], 180], ['薯餅', '薯餅', 25, '鐵板', '🥔', [], 150], ['雞塊（5塊）', '雞塊', 40, '鐵板', '🍗', [], 180],
      ['熱狗（2條）', '熱狗', 30, '鐵板', '🌭', [], 120], ['茶葉蛋', '茶葉蛋', 15, '櫃台', '🥚', [], 10]]],
    ['飲品', '#1971c2', [['古早味紅茶', '紅茶', 20, '飲料吧', '🥤', ['冰熱', '甜度', '杯型'], 40], ['香醇奶茶', '奶茶', 30, '飲料吧', '🧋', ['冰熱', '甜度', '杯型'], 50],
      ['無糖豆漿', '豆漿', 25, '飲料吧', '🥛', ['冰熱', '杯型'], 40], ['美式咖啡', '美式', 40, '飲料吧', '☕', ['冰熱', '杯型'], 90], ['拿鐵', '拿鐵', 55, '飲料吧', '☕', ['冰熱', '甜度', '杯型'], 120],
      ['瓶裝鮮奶', '鮮奶瓶', 35, '櫃台', '🍼', [], 10]]],
  ];
  const COMBOS = [
    ['A 漢堡套餐', 85, '🍱', [['主餐', [['豬肉蛋堡', 0], ['鮪魚蛋堡', 0], ['卡拉雞腿堡', 15], ['牛肉起司堡', 20]]], ['點心', [['薯餅', 0], ['熱狗（2條）', 5], ['雞塊（5塊）', 15]]],
      ['飲料', [['古早味紅茶', 0], ['香醇奶茶', 10], ['無糖豆漿', 5], ['美式咖啡', 20]]]]],
    ['B 蛋餅套餐', 60, '🍱', [['蛋餅', [['原味蛋餅', 0], ['起司蛋餅', 10], ['玉米蛋餅', 10], ['鮪魚蛋餅', 15]]], ['飲料', [['古早味紅茶', 0], ['香醇奶茶', 10], ['無糖豆漿', 5]]]]],
    ['C 鐵板麵套餐', 80, '🍱', [['麵', [['鐵板麵＋荷包蛋', 0], ['豬排鐵板麵', 20], ['雞柳鐵板麵', 15]]], ['飲料', [['古早味紅茶', 0], ['香醇奶茶', 10], ['無糖豆漿', 5]]]]],
    ['學生早安餐', 50, '🎒', [['主餐', [['火腿蛋吐司', 0], ['原味蛋餅', 0], ['花生厚片', 0]]], ['飲料', [['古早味紅茶', 0], ['無糖豆漿', 0]]]]],
  ];
  const SURNAMES = '陳林黃張李王吳劉蔡楊許鄭謝郭洪曾邱廖賴周';
  const TITLES = ['先生', '小姐', '同學', '大哥', '阿姨', '老師'];

  function Rnd(seed) {                  // 可重現的亂數（mulberry32）
    let a = seed === undefined ? (Math.random() * 2 ** 32) >>> 0 : seed >>> 0;
    const r = { random() { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; } };
    r.int = (lo, hi) => lo + Math.floor(r.random() * (hi - lo + 1));
    r.choice = (arr) => arr[Math.floor(r.random() * arr.length)];
    r.choices = (arr, w) => { const tot = sum(w); let x = r.random() * tot; for (let i = 0; i < arr.length; i++) { x -= w[i]; if (x < 0) return arr[i]; } return arr[arr.length - 1]; };
    r.uniform = (lo, hi) => lo + r.random() * (hi - lo);
    r.gauss = (mu, sd) => { const u = 1 - r.random(), v = r.random(); return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    return r;
  }
  function wipe() { for (const t of ['ticket', 'line', 'order', 'point_log', 'member', 'item', 'optgroup', 'category', 'station']) { D[t] = []; touch(t); } }
  function buildMenu() {
    const sid = {}, gid = {}, iid = {};
    for (const [name, color, kind, sort] of STATIONS) sid[name] = ins('station', newStation({ name, color, kind, sort }));
    byId('station', sid['鐵板']).backup_id = sid['煎台'];
    byId('station', sid['煎台']).backup_id = sid['鐵板'];
    OPTGROUPS.forEach(([name, multi, req, opts], i) => { gid[name] = ins('optgroup', { name, multi, required: req, options: opts.map(([n, p]) => ({ name: n, price: p })), sort: i }); });
    const comboCat = ins('category', { name: '套餐', color: '#2b8a3e', sort: 0, online: 1, active: 1 });
    MENU.forEach(([cat, color, items], ci) => {
      const cid = ins('category', { name: cat, color, sort: ci + 1, online: 1, active: 1 });
      items.forEach(([name, short, price, st, icon, groups, sec], k) => { iid[name] = ins('item', newItem({ cat_id: cid, name, short, price, station_id: sid[st], icon, optgroups: groups.map((g) => gid[g]), prep_sec: sec, sort: k })); });
    });
    COMBOS.forEach(([name, price, icon, slotsDef], k) => {
      const combo = slotsDef.map(([label, ch]) => ({ label, choices: ch.map(([n, a]) => ({ item_id: iid[n], add: a })) }));
      iid[name] = ins('item', newItem({ cat_id: comboCat, name, short: name.slice(0, 6), price, icon, combo, sort: k, hotkey: String(k + 1) }));
    });
    D.meta.cfg.shop_name = SHOP; D.meta.company.name = SHOP; dirty.add('meta');
    return iid;
  }
  function randomLines(m, rnd) {
    const items = new Map(m.items.filter((i) => !i.sold_out).map((i) => [i.id, i]));
    const groups = new Map(m.optgroups.map((g) => [g.id, g]));
    const all = [...items.values()];
    const combos = all.filter((i) => i.combo && i.combo.length), singles = all.filter((i) => !(i.combo && i.combo.length));
    const drinks = singles.filter((i) => i.station_id && i.optgroups.some((g) => groups.get(g) && groups.get(g).name === '冰熱'));
    const opts = (it) => {
      const out = [];
      for (const g of it.optgroups) {
        const grp = groups.get(g);
        if (!grp) continue;
        if (grp.required || rnd.random() < (grp.multi ? 0.25 : 0.35)) out.push({ g, o: rnd.choice(grp.required ? grp.options.slice(0, 4) : grp.options).name });
      }
      return out;
    };
    const lines = [];
    const n = rnd.choices([1, 2, 3, 4], [45, 35, 14, 6]);
    for (let i = 0; i < n; i++) {
      if (combos.length && rnd.random() < 0.42) {
        const c = rnd.choice(combos), picks = [];
        for (const slot of c.combo) { const ch = rnd.choice(slot.choices), sub = items.get(ch.item_id); if (!sub) break; picks.push({ item_id: sub.id, opts: opts(sub) }); }
        if (picks.length === c.combo.length) { lines.push({ item_id: c.id, qty: 1, opts: [], combo: picks }); continue; }
      }
      if (!singles.length) break;
      const it = rnd.choice(singles);
      lines.push({ item_id: it.id, qty: rnd.choices([1, 2, 3], [80, 16, 4]), opts: opts(it) });
    }
    if (drinks.length && !lines.some((l) => items.get(l.item_id).combo.length) && rnd.random() < 0.7) { const d = rnd.choice(drinks); lines.push({ item_id: d.id, qty: 1, opts: opts(d) }); }
    return lines;
  }
  function buildMembers(rnd, n) {
    const out = [], used = new Set();
    for (let i = 0; i < (n || 48); i++) {
      let phone;
      do { phone = '09' + String(rnd.int(10000000, 99999999)); } while (used.has(phone));
      used.add(phone);
      const created = fmt(new Date(Date.now() - rnd.int(5, 120) * 86400000));
      out.push(ins('member', newMember({ phone, name: rnd.choice(SURNAMES) + rnd.choice(TITLES), note: rnd.choice(['', '', '', '奶茶要去冰', '不吃辣', '蛋餅加辣', '對花生過敏', '每天 7:10 來']), demo: 1, created_at: created })));
    }
    return out;
  }
  function minuteOfDay(rnd) {
    const peaks = [[6 * 60 + 50, 25, 0.38], [7 * 60 + 40, 22, 0.32], [9 * 60 + 30, 45, 0.18], [11 * 60, 50, 0.12]];
    const r = rnd.random();
    let acc = 0;
    for (const [mu, sd, w] of peaks) { acc += w; if (r <= acc) return Math.round(Math.min(13 * 60 + 20, Math.max(5 * 60 + 40, rnd.gauss(mu, sd)))); }
    return 8 * 60;
  }
  function buildHistory(days, seed) {
    const rnd = Rnd(seed === undefined ? 7 : seed);
    const m = menu();
    const mems = buildMembers(rnd);
    const c = cfg(), pl = platforms(c);
    const plats = Object.keys(pl).filter((p) => p !== '電話外送');
    const pays = ['現金', '現金', '現金', '現金', '現金', '現金', '悠遊卡', '悠遊卡', 'LINE Pay', 'LINE Pay', '街口支付', '信用卡'];
    const [imap, gmap] = itemsMap();
    const mstat = new Map();
    let count = 0;
    const today = new Date(); today.setHours(12, 0, 0, 0);
    for (let back = days || 30; back > 0; back--) {
      const dd = new Date(today.getTime() - back * 86400000);
      const day = fmt(dd).slice(0, 10), wd = dd.getDay();          // 0＝星期日
      if (wd === 0 && rnd.random() < 0.7) continue;                 // 星期日多半公休
      const n = wd >= 1 && wd <= 5 ? rnd.int(130, 190) : rnd.int(90, 140);
      const times = Array.from({ length: n }, () => minuteOfDay(rnd)).sort((a, b) => a - b);
      times.forEach((mm, idx) => {
        const no = idx + 1;
        const created = addSec(day + ' 00:00:00', mm * 60 + rnd.int(0, 59));
        const kind = rnd.choices(['外帶', '內用', '自取', '外送'], [58, 22, 12, 8]);
        let source = '櫃台', pickup = null;
        if (kind === '自取') {
          source = rnd.random() < 0.7 ? '線上預點' : '電話';
          pickup = addMin(created, rnd.choice([15, 20, 30, 45]));
          const pm = int(pickup.slice(14, 16));
          pickup = pickup.slice(0, 14) + z2(pm - pm % 15) + ':00';
        } else if (kind === '外送') source = plats.length ? rnd.choice(plats) : '電話外送';
        let priced;
        try { priced = priceLines(randomLines(m, rnd), imap, gmap); } catch (e) { return; }
        const subt = sum(priced, (l) => l.amount);
        const mem = rnd.random() < 0.38 ? rnd.choice(mems) : null;
        const total = subt;
        const fee = kind === '外送' ? Math.round(total * (pl[source] || 0) / 100) : 0;
        const fired = pickup ? addMin(pickup, -12) : created;
        let prep = 0;
        const sts = new Set();
        const oid = ins('order', newOrder({}));
        for (const l of priced) {
          const lid = ins('line', { order_id: oid, parent_id: null, item_id: l.item_id, name: l.name, qty: l.qty, price: l.price, amount: l.amount, opts: l.opts, note: '', station_id: l.station_id, done: 1 });
          if (l.station_id) { sts.add(l.station_id); prep = Math.max(prep, imap.get(l.item_id).prep_sec); }
          for (const ch of l.children) {
            ins('line', { order_id: oid, parent_id: lid, item_id: ch.item_id, name: ch.name, qty: ch.qty, price: 0, amount: 0, opts: ch.opts, note: '', station_id: ch.station_id, done: 1 });
            if (ch.station_id) { sts.add(ch.station_id); prep = Math.max(prep, imap.get(ch.item_id).prep_sec); }
          }
        }
        const rush = 1 + (mm >= 6 * 60 + 30 && mm <= 8 * 60 + 30 ? 0.8 : 0);
        const ready = addSec(fired, Math.floor(prep * rush * rnd.uniform(0.8, 1.5)) + 30);
        for (const s of sts) ins('ticket', newTicket({ order_id: oid, station_id: s, created_at: fired, bumped_at: addSec(fired, Math.floor(prep * rush * rnd.uniform(0.5, 1.3)) + 20), bumped_by: 'demo' }));
        const done = addSec(ready, rnd.int(20, 300));
        const earn = mem ? Math.floor(total / (int(c.points_per) || 50)) : 0;
        Object.assign(byId('order', oid), { day, no, kind, source, status: 'done', paid: 1, pay_method: kind === '外送' ? '外送平台' : rnd.choice(pays), subtotal: subt, discount: 0, total, received: total,
          platform_fee: fee, member_id: mem, points_earned: earn, pickup_at: pickup, training: 1, created_by: 'demo', created_at: created, fired_at: fired, ready_at: ready, done_at: done, paid_at: created });
        count++;
        if (mem) { const s = mstat.get(mem) || [0, 0, 0, null]; s[0] += earn; s[1] += 1; s[2] += total; s[3] = created; mstat.set(mem, s); }
      });
    }
    for (const [mid, [pts, visits, spent, last]] of mstat) Object.assign(byId('member', mid), { points: pts % 40, visits, spent, last_visit: last });
    touch('member');
    return count;
  }
  function loadSample(withHistory) {
    need('SYS');
    wipe();
    buildMenu();
    const n = withHistory === false ? 0 : buildHistory();
    const rnd = Rnd(), m = menu(), c = cfg();
    const now = new Date();
    for (let k = 0; k < 5; k++) {
      const t = new Date(now.getTime() + (30 + k * 20) * 60000);
      if (fmt(t).slice(11, 16) >= c.close_time || fmt(t).slice(0, 10) !== fmt(now).slice(0, 10)) break;
      t.setMinutes(t.getMinutes() - t.getMinutes() % 15, 0, 0);
      try {
        createOrder({ kind: '自取', source: k % 2 === 0 ? '線上預點' : '電話', pickup_at: fmt(t).slice(0, 16).replace(' ', 'T'), lines: randomLines(m, rnd),
          cust_name: rnd.choice(SURNAMES) + '先生', cust_phone: '', training: 1 });
      } catch (e) { if (!(e instanceof BizError)) throw e; }
    }
    log('demo_load', '', n + ' 張歷史訂單');
    return n;
  }
  function clearTraining() {
    need('SYS');
    const ids = new Set(D.order.filter((o) => o.training).map((o) => o.id));
    delWhere('ticket', (t) => ids.has(t.order_id));
    delWhere('line', (l) => ids.has(l.order_id));
    delWhere('point_log', (p) => ids.has(p.order_id));
    delWhere('order', (o) => ids.has(o.id));
    const used = new Set(D.order.filter((o) => o.member_id).map((o) => o.member_id));
    delWhere('member', (m) => m.demo && !used.has(m.id));
    log('demo_clear', '', ids.size + ' 張');
    return ids.size;
  }

  // ================================================================ 尖峰模擬（只在開始模擬的這個分頁執行）
  const RUSH = {
    running: false, count: 0, interval: 8, auto_bump: false, until: 0, timer: null,
    status() { if (this.running && Date.now() > this.until) this.stop(); return { running: this.running, count: this.count, interval: this.interval, left: this.running ? Math.max(0, Math.round((this.until - Date.now()) / 1000)) : 0, auto_bump: this.auto_bump }; },
    start(interval, minutes, autoBump) {
      this.stop();
      Object.assign(this, { running: true, count: 0, interval: Math.max(2, int(interval) || 8), auto_bump: !!autoBump, until: Date.now() + Math.max(1, int(minutes) || 10) * 60000 });
      this.rnd = Rnd();
      this.next();
    },
    stop() { this.running = false; clearTimeout(this.timer); this.timer = null; },
    next() { if (!this.running) return; this.timer = setTimeout(() => this.tick(), this.interval * this.rnd.uniform(0.5, 1.5) * 1000); },
    async tick() {
      if (!this.running || Date.now() > this.until) return this.stop();
      const rnd = this.rnd;
      await withLock(async () => {
        await syncIn();
        const keep = U;
        U = SYSTEM;
        try {
          const m = menu();
          const kind = rnd.choices(['外帶', '內用', '自取', '外送'], [55, 20, 15, 10]);
          const d = { kind, lines: randomLines(m, rnd), training: 1 };
          if (kind === '外送') d.source = rnd.choice(Object.keys(platforms()).length ? Object.keys(platforms()) : ['電話外送']);
          else if (kind === '自取') { d.source = '線上預點'; d.cust_name = rnd.choice(SURNAMES) + rnd.choice(TITLES); }
          if (kind === '內用') d.table_no = String(rnd.int(1, 12));
          const r = createOrder(d);
          if (kind !== '外送' && rnd.random() < 0.8) pay(r.id, rnd.choice(['現金', '現金', '悠遊卡', 'LINE Pay']));
          this.count++;
          if (this.auto_bump) {
            const om = mapBy('order'), lim = addSec(nowS(), -40);
            for (const t of D.ticket.filter((t) => !t.bumped_at && t.created_at < lim && om.get(t.order_id) && om.get(t.order_id).training)) bump(t.id);
          }
        } catch (e) { console.warn('rush:', e.message); }
        U = keep;
        await flush();
      });
      this.next();
    },
  };

  // 背景排程（每 15 秒）：時間到的預約單送廚房
  async function tickScheduler() {
    try {
      await withLock(async () => { await syncIn(); const keep = U; U = SYSTEM; try { if (schedulerTick()) bumpEvent(); } finally { U = keep; } await flush(); });
    } catch (e) { console.warn(e); }
  }

  // ================================================================ 備份與還原（JSON 檔，下載到這台裝置）
  function backupFile() {
    need('SYS');
    const data = JSON.stringify({ app: 'zms-breakfast', version: VERSION, at: nowS(), data: Object.fromEntries(KEYS.filter((k) => k !== 'sessions').map((k) => [k, D[k]])) });
    const name = '早餐店備份_' + nowS().replace(/[-: ]/g, '').replace(/^(\d{8})(\d{6})$/, '$1_$2') + '.json';
    log('backup', name);
    if (IOS) {               // iPhone／iPad：傳給 App → 分享選單（存到「檔案」、LINE、AirDrop…）
      fetch('/__save?name=' + encodeURIComponent(name), { method: 'POST', body: data }).catch((e) => console.error(e));
      return { path: name + '（請在跳出的分享選單選「儲存到檔案」）', size: data.length };
    }
    if (AND && AND.saveText) {
      const r = JSON.parse(AND.saveText(name, data));
      if (r.status !== 'ok') throw bad('存檔失敗：' + r.message);
      return { path: r.path, size: data.length };
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
    return { path: name + '（已下載到這台裝置的「下載」資料夾）', size: data.length };
  }
  function restoreFile(text) {
    need('SYS');
    let j;
    try { j = JSON.parse(text); } catch (e) { throw bad('備份檔格式不正確'); }
    if (!j || j.app !== 'zms-breakfast' || !j.data) throw bad('這不是早餐店系統的備份檔（線上版只能還原線上版備份的 .json 檔）');
    for (const k of KEYS) { if (k === 'sessions') continue; D[k] = j.data[k] !== undefined ? j.data[k] : (TABLES.includes(k) ? [] : {}); dirty.add(k); }
    for (const t of TABLES) VER[t] = (VER[t] || 0) + 1;
    D.sessions = {}; dirty.add('sessions');
    return true;
  }

  // ================================================================ API（名稱與回傳格式同電腦版 bf/server.py）
  const pubShopCheck = () => { if (!D) throw bad('資料尚未載入'); };
  const API = {
    async state() {
      const sid = W.BF ? W.BF.sid : '';
      const u = D.sessions[sid] ? userBy(D.sessions[sid]) : null;
      const c = cfg();
      return { ready: true, error: '', app: APP, version: VERSION, platform: IOS ? 'ios' : AND ? 'android' : 'web', credit: CREDIT, native: false, zone: 'desk', web: true,
        funcs: FUNCS.map((f) => ({ id: f[0], name: f[1], desc: f[2] })), roles: ROLES, has_users: D.user.length > 0, shop: c.shop_name, training: c.training,
        user: u && u.active ? pubUser(u) : undefined };
    },
    async setup(b) {
      if (D.user.length) throw bad('系統已有使用者');
      checkPw(b.pw);
      await insertUser(b.uid, b.name, b.pw, '系統管理員', true);
      return API.login(b);
    },
    async login(b) {
      const u = userBy(String(b.uid || '').trim());
      if (!u || !(await pwVerify(b.pw, u.pw_hash))) { U = null; log('login_fail', '', ''); D.audit[D.audit.length - 1].uid = b.uid || ''; throw bad('帳號或密碼錯誤'); }
      if (!u.active) throw bad('此帳號已停用，請洽系統管理員');
      u.last_login = nowS(); touch('user');
      U = u; log('login', u.uid);
      const sid = token(18);
      D.sessions[sid] = u.uid; dirty.add('sessions');
      D.meta.last_user = u.uid; dirty.add('meta');
      return { session: sid, uid: u.uid, name: u.name };
    },
    async logout() { const sid = W.BF ? W.BF.sid : ''; if (D.sessions[sid]) { log('logout', uidOf()); delete D.sessions[sid]; dirty.add('sessions'); } return {}; },
    async last_user() { return { uid: D.meta.last_user || '' }; },
    async password(b) {
      if (!(await pwVerify(b.old, U.pw_hash))) throw bad('舊密碼不正確');
      checkPw(b.new);
      U.pw_hash = await pwHash(b.new); touch('user');
      log('password', U.uid);
      return {};
    },
    async users() {
      need('SYS', 1);
      return D.user.slice().sort((a, b) => (a.uid < b.uid ? -1 : 1)).map((u) => ({ uid: u.uid, name: u.name, role: u.role, dept: u.dept, is_admin: u.is_admin, active: u.active, last_login: u.last_login ? u.last_login.slice(0, 16) : '', perms: Object.assign({}, u.perms) }));
    },
    async user_save(b) {
      need('SYS');
      const uid = String(b.uid || '').trim();
      if (!uid || !String(b.name || '').trim()) throw bad('帳號與姓名必填');
      const isAdmin = !!b.is_admin, active = b.active === undefined ? true : !!int(b.active);
      if (b.is_new) {
        if (userBy(uid)) throw bad('帳號 ' + uid + ' 已存在');
        checkPw(b.pw);
        await insertUser(uid, b.name, b.pw, b.role || '', isAdmin, b.perms || {}, b.dept || '');
      } else {
        const u = userBy(uid); if (!u) throw bad('找不到帳號');
        if (uid === U.uid && (!isAdmin || !active) && U.is_admin) throw bad('不能取消自己的管理員身分或停用自己');
        if ((!isAdmin || !active) && !D.user.some((x) => x.is_admin && x.active && x.uid !== uid)) throw bad('至少要保留一位啟用中的系統管理員');
        Object.assign(u, { name: String(b.name).trim(), role: b.role || '', dept: b.dept || '', is_admin: isAdmin ? 1 : 0, active: active ? 1 : 0 });
        writePerms(u, b.perms || {});
        if (b.pw) { checkPw(b.pw); u.pw_hash = await pwHash(b.pw); }
        touch('user');
      }
      log('user_save', uid, JSON.stringify({ role: b.role, admin: isAdmin, perms: b.perms }));
      return {};
    },
    async user_delete(b) {
      need('SYS');
      if (b.uid === U.uid) throw bad('不能刪除自己');
      if (D.audit.some((r) => r.uid === b.uid && !['login', 'logout', 'login_fail'].includes(r.action))) throw bad('此帳號已有操作紀錄，請改為「停用」以保留稽核軌跡');
      D.user = D.user.filter((u) => u.uid !== b.uid); touch('user');
      log('user_delete', b.uid);
      return {};
    },
    async audit() { need('SYS', 1); return D.audit.slice(-300).reverse(); },
    async pref(b, method) {
      const cur = Object.assign({}, D.prefs[U.uid] || {});
      if (method === 'POST' && b && Object.keys(b).length) { Object.assign(cur, b); D.prefs[U.uid] = cur; dirty.add('prefs'); }
      return cur;
    },
    async cfg(b, method) {
      const c = method === 'POST' && b && Object.keys(b).length ? saveCfg(b) : cfg();
      if (!can('SYS', 1)) delete c.tunnel_token;
      c.platform_list = platforms(c);
      return c;
    },
    async menu(q) { return menu(q.all === '1' || q.all === 1); },
    async station_save(b) { return { id: saveStation(b) }; },
    async station_delete(b) { deleteStation(b.id); return {}; },
    async test_print() { need('KDS'); throw bad(NO_PRINTER); },
    async printers() { return []; },
    async category_save(b) { return { id: saveCategory(b) }; },
    async category_delete(b) { deleteCategory(b.id); return {}; },
    async optgroup_save(b) { return { id: saveOptgroup(b) }; },
    async optgroup_delete(b) { deleteOptgroup(b.id); return {}; },
    async item_save(b) { return { id: saveItem(b) }; },
    async item_delete(b) { deleteItem(b.id); return {}; },
    async sold_out(b) { setSoldOut(b.id, b.flag); return {}; },
    async sold_out_reset() { need('MENU', 1); D.item.forEach((i) => (i.sold_out = 0)); touch('item'); return {}; },
    async order_create(b) { return createOrder(b); },
    async orders(q) { return orders(q.day, q.status || '', q.q || ''); },
    async order(q) { if (!can('RSV', 1)) need('POS', 1); return orderGet(q.id); },
    async pay(b) { return pay(b.id, b.method || '現金', b.received || 0); },
    async void(b) { voidOrder(b.id, b.reason); return {}; },
    async accept(b) { accept(b.id); return {}; },
    async fire_now(b) { fireNow(b.id); return {}; },
    async set_status(b) { setStatus(b.id, b.status); return {}; },
    async reorder(b) { need('POS', 1); return reorderLines(b.id); },
    async receipt(b) { return printReceipt(b.id); },
    async drawer() { need('POS', 2); throw bad(NO_PRINTER); },
    async reprint() { need('KDS', 1); throw bad(NO_PRINTER); },
    async kds(q) { if (q.seq !== undefined && q.seq !== '' && int(q.seq) === D.meta.seq) { need('KDS', 1); return { same: true, seq: D.meta.seq }; } return kds(q.station, 6); },
    async bump(b) { bump(b.id, b.undo); return { seq: D.meta.seq }; },
    async board(q) { if (q.seq !== undefined && q.seq !== '' && int(q.seq) === D.meta.seq) return { same: true, seq: D.meta.seq }; return board(); },
    async live() { return live(); },
    async slots(q) { return slots(q.day); },
    async scheduled(q) { return scheduled(q.day); },
    async member_lookup(q) { need('POS', 1); const m = memberByPhone0(digits(q.phone)); return m ? memberDetail(m) : null; },
    async member_quick(b) { return memberQuick(b.phone, b.name || '', !!b.agree); },
    async member_agree(b) { need('POS', 1); const m = byId('member', b.id); if (!m) throw bad('找不到會員'); agree(m, uidOf()); log('member_agree', m.phone, '同意會員規則'); return {}; },
    async member_block(b) { memberBlock(b.id, b.blocked, b.note || '', !!b.reset); return {}; },
    async rules() { return rules(); },
    async noshow(b) { return markNoShow(b.id, b.note || ''); },
    async members(q) { return members(q.q || '', q.sort || 'recent', q.segment || ''); },
    async member(q) { return memberGet(q.id); },
    async member_save(b) { return { id: memberSave(b) }; },
    async member_points(b) { memberPoints(b.id, b.delta, b.reason); return {}; },
    async member_delete(b) { memberDelete(b.id); return {}; },
    async report(q) { return report(q.d1, q.d2, q.training === '1' || q.training === 1); },
    async demo_load(b) { need('SYS'); RUSH.stop(); return { orders: loadSample(b.history !== false) }; },
    async demo_clear() { RUSH.stop(); return { removed: clearTraining() }; },
    async rush_start(b) {
      need('POS', 1);
      if (!menu().items.length) throw bad('還沒有菜單：請先到「系統 → 範例資料」載入晨光早餐店範例，或自己建立菜單');
      RUSH.start(b.interval || 8, b.minutes || 10, b.auto_bump);
      log('rush_start', '', JSON.stringify(b));
      return RUSH.status();
    },
    async rush_stop() { RUSH.stop(); return RUSH.status(); },
    async net_info() {
      if (!can('RSV', 1)) need('SYS', 1);
      const base = location.href.replace(/[?#].*$/, '').replace(/index\.html$/, '');
      return { web: true, lan_on: false, lan_error: '', port: 0, ips: [], bases: [], tunnel: { running: false, url: '', error: '', mode: 'off' },
        urls: { app: base, kds: base + '?view=kds', board: base + '?view=board', order: base + 'order/' } };
    },
    async lan_set() { throw bad('線上版不能開放店內網路：請用 Windows／Mac 電腦版'); },
    async tunnel_start() { throw bad('線上版不能開外出連線：請用 Windows／Mac 電腦版'); },
    async tunnel_stop() { return API.net_info(); },
    async update_check() {
      if (!IOS && !AND) return { none: true, msg: '線上版每次開啟都會自動使用最新版本（目前 ' + VERSION + '）。電腦版請到 GitHub 發佈頁下載：https://github.com/' + REPO + '/releases' };
      let rel;
      try { const r = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' } }); if (!r.ok) throw new Error(r.status); rel = await r.json(); } catch (e) { throw bad('無法檢查更新（請確認網路）：' + e.message); }
      const asset = (rel.assets || []).find((x) => (IOS ? /-ios\.ipa$/ : /-android\.apk$/).test(x.name));
      const ver = String(rel.tag_name || '').replace(/^v/i, '');
      const num = (v) => String(v).split('.').map((x) => +x || 0).reduce((t, x) => t * 1000 + x, 0);
      if (!asset || num(ver) <= num(VERSION)) return { none: true, msg: '目前已是最新版本（' + VERSION + '）' };
      return { version: ver, notes: rel.body || '', page: IOS ? 'https://achir1015.github.io/zms-breakfast/ios/' : asset.browser_download_url };
    },
    async update_install() { throw bad('線上版不需要安裝更新'); },
    async backup() { return backupFile(); },
    async restore(b) { restoreFile(b.json || ''); return {}; },
    async shortcut() { throw bad('線上版請用瀏覽器的「加入主畫面／安裝應用程式」建立捷徑'); },
    async open_url(b) { const u = String(b.url || ''); if (!/^https:\/\//.test(u)) throw bad('網址不正確'); if (IOS) iosCall('open_url', [u]); else if (AND && AND.openUrl) AND.openUrl(u); else W.open(u, '_blank'); return {}; },

    // ---- 顧客線上預點（不需登入；線上版只有同一台裝置能用）
    async pub_info() {
      pubShopCheck();
      const c = cfg();
      return { shop: c.shop_name, phone: c.shop_phone || '', addr: c.shop_addr || '', online: !!c.online_enabled, open_time: c.open_time, close_time: c.close_time,
        pay_note: c.online_pay_note || '', min_advance: c.min_advance, points_per: c.points_per, rules: rules(c), new_max: int(c.online_new_max), max_qty: int(c.online_max_qty), web: true };
    },
    async pub_menu() {
      const m = menu(false, true);
      delete m.stations;
      m.items = m.items.map((it) => { const x = Object.assign({}, it); for (const k of ['station_id', 'prep_sec', 'hotkey', 'sort', 'active', 'online']) delete x[k]; return x; });
      return m;
    },
    async pub_slots() {
      const c = cfg();
      const earliest = addMin(nowS(), int(c.min_advance) - 1);
      return slots().filter((s) => !s.past && todayS() + ' ' + s.start + ':00' >= earliest).map((s) => ({ start: s.start, label: s.label, available: s.available }));
    },
    async pub_order(b) {
      const now = Date.now();
      const hits = (D.meta.rate || []).filter((t) => now - t < 600000);
      if (hits.length >= 6) throw bad('送出太多次了，請稍後再試或直接打電話給店家');
      D.meta.rate = hits.concat([now]); dirty.add('meta');
      if (b.website || (typeof b.ms === 'number' && b.ms < 3000)) throw bad('送出太快了，請再確認一次餐點後送出');
      const slot = b.slot || '';
      if (!slot) throw bad('請選擇取餐時段');
      U = SYSTEM;
      const r = createOrder({ kind: '自取', lines: b.lines, cust_name: b.name, cust_phone: b.phone, pickup_at: slot, note: String(b.note || '').slice(0, 100), agree: !!b.agree,
        _ip: '線上版（同一台裝置）', _ua: navigator.userAgent }, true);
      return { no: r.no, token: r.token, total: r.total, pickup_at: r.pickup_at, status: r.status, confirm: r.confirm };
    },
    async pub_status(q) {
      const tok = q.t || '';
      if (tok.length < 8) throw bad('查詢代號不正確');
      const o0 = D.order.find((o) => o.token === tok);
      if (!o0) throw bad('找不到這張訂單');
      const o = orderGet(o0.id);
      return { no: o.no, status: o.status, status_name: o.status_name, pickup_at: o.pickup_at || '', total: o.total, paid: o.paid, name: o.cust_name,
        lines: o.lines.map((l) => ({ name: l.name, qty: l.qty, opts: l.opts, amount: l.amount, child: !!l.parent_id })) };
    },
  };
  const NO_SESSION = new Set(['state', 'setup', 'login', 'logout', 'last_user', 'pub_info', 'pub_menu', 'pub_slots', 'pub_order', 'pub_status']);

  async function call(name, body, method) {
    return withLock(async () => {
      await syncIn();
      const f = API[name];
      if (!f) throw bad('線上版沒有這個功能（' + name + '）');
      U = null;
      if (!NO_SESSION.has(name)) {
        const sid = W.BF ? W.BF.sid : '';
        const u = D.sessions[sid] ? userBy(D.sessions[sid]) : null;
        if (!u || !u.active) { const e = new Error('請先登入'); e.status = 401; if (W.BF && W.BF.onLoggedOut) setTimeout(() => W.BF.onLoggedOut(), 0); throw e; }
        U = u;
      }
      try {
        const out = await f(body || {}, method);
        await flush();
        return clone(out);
      } catch (e) {
        await flush().catch(() => 0);          // 登入失敗紀錄等也要存
        throw e;
      } finally { U = null; }
    });
  }

  // 顧客點餐頁（order/）用
  W.BF_PUB = (name, body, q) => call(name, body || q || {}, body ? 'POST' : 'GET');

  // 店家畫面
  if (W.BF) {
    const BF = W.BF;
    BF.WEB = true;
    BF.LOCAL = { call, version: VERSION };
    setInterval(tickScheduler, 15000);
    // 別的分頁（例如顧客點餐頁）改了資料 → 讓看板、狀態列馬上更新
    W.addEventListener('storage', (e) => { if (e.key === 'bf_rev' && BF.refreshLive) BF.refreshLive(); });
  }
})();
