/* 系統設定：店家資料、出單工作站與出單機、店內網路／線上點餐、練習與範例、使用者權限、備份、更新、關於。 */
(function () {
  const BF = window.BF;
  const { $, h, S } = BF;
  const St = (BF.Settings = {});

  BF.views.settings = {
    async show() {
      const root = $('#v-settings');
      root.innerHTML = '';
      await BF.loadCfg();
      const sys2 = BF.can('SYS', 2), sys1 = BF.can('SYS', 1);
      const card = (icon, title, desc, btns) => h('div', { class: 'card scard' }, h('div', { class: 'si' }, icon), h('div', { class: 'sb' }, h('h3', {}, title), h('p', { class: 'hint' }, desc), h('div', { class: 'row' }, btns)));
      const B = (label, fn, cls) => h('button', { class: 'btn ' + (cls || ''), onclick: fn }, label);
      const grid = h('div', { class: 'sgrid' });
      if (sys2) grid.append(card('🏪', '店家資料與收銀', '店名、電話、出單抬頭、付款方式、外送平台抽成、會員點數規則。', [B('設定', shopDialog, 'primary')]));
      if (BF.can('KDS', 2)) grid.append(card('🖨', '出單工作站與出單機', '鐵板、煎台、飲料吧分開出單；網路出單機（含 4G／Wi-Fi 出單機）或 USB 出單機；設定備援站，斷線自動改印。', [B('設定', () => { BF.go('menu'); setTimeout(() => BF.$('#mn-tab button[data-v="stations"]').click(), 50); }, 'primary')]));
      if (sys1 || BF.can('RSV', 1)) grid.append(card('📱', '店內網路與線上點餐', '廚房平板看出單、叫號螢幕、客人掃 QR 碼預點自取；外出連線讓上班族、學生在路上就能先點。', [B('設定與 QR 碼', St.network, 'primary')]));
      grid.append(card('🎓', '虛擬測試範例與練習', '載入「晨光早餐店」範例菜單與 30 天營業紀錄；尖峰模擬每幾秒自動來一張單，練習看板與叫號；練習模式的訂單不列入報表。',
        [sys2 ? B('載入範例', St.loadDemo, 'primary') : null, B('🏃 尖峰模擬', rushDialog, 'info'), sys2 ? B(S.cfg.training ? '關閉練習模式' : '開啟練習模式', toggleTraining) : null, sys2 ? B('清除範例／練習單', clearDemo) : null]));
      if (sys1) grid.append(card('👥', '使用者與權限', '老闆、櫃台、廚房、外場各自的帳號；廚房人員可以指定預設工作站，登入直接看那一站的出單。', [B('使用者', users, 'primary'), B('操作紀錄', audit)]));
      if (sys2) grid.append(card('💾', '備份與還原', BF.WEB ? '線上版的資料只存在這台裝置的瀏覽器裡（清除瀏覽器資料會不見）：請常備份，備份檔會下載成 .json 檔。' : '每天打烊後備份一次（也可以存到隨身碟）。資料在：%LOCALAPPDATA%\\ZMSBreakfast', [B('立即備份', backup, 'primary'), BF.native || BF.WEB ? B('還原…', restore) : null]));
      grid.append(card('⬆', '版本更新', '從 GitHub 檢查有沒有新版本，一鍵下載安裝（資料不會被刪除）。', [B('檢查更新', St.update, 'primary'), BF.native ? B('🖥 建立桌面捷徑', shortcut) : null]));
      grid.append(card('ℹ', '關於與語音教學', '使用說明、真人語音動態教學、版本資訊。', [B('🔊 語音教學', () => BF.Guide.menu(), 'info'), B('關於', St.about)]));
      root.append(h('div', { class: 'scroll' }, grid));
    },
  };

  // ---------------------------------------------------------------- 店家資料
  async function shopDialog() {
    const c = S.cfg;
    const keys = ['shop_name', 'shop_phone', 'shop_addr', 'ticket_header', 'ticket_footer', 'pay_methods', 'delivery_platforms', 'points_per', 'points_value', 'member_discount'];
    const f = {};
    for (const k of keys) f[k] = BF.inp(c[k], ['points_per', 'points_value', 'member_discount'].includes(k) ? { type: 'number' } : {});
    const [ap, apC] = BF.chk('結帳後自動印顧客收據（取餐單）', c.auto_print_receipt);
    const [cv, cvC] = BF.chk('叫號螢幕播放真人語音', c.call_voice);
    await BF.dialog({ title: '🏪 店家資料與收銀', width: '720px', body: h('div', {},
      h('div', { class: 'grid2' }, BF.field('店名', f.shop_name), BF.field('電話', f.shop_phone)), BF.field('地址', f.shop_addr),
      h('div', { class: 'grid2' }, BF.field('收據抬頭（空白＝店名）', f.ticket_header), BF.field('收據結尾', f.ticket_footer)),
      BF.field('付款方式（逗號分隔）', f.pay_methods), BF.field('外送平台與抽成%（名稱:抽成，逗號分隔）', f.delivery_platforms, '例：Uber Eats:30,foodpanda:32,電話外送:0　報表會統計抽成'),
      h('div', { class: 'grid3' }, BF.field('每消費幾元得 1 點', f.points_per), BF.field('1 點折抵幾元', f.points_value), BF.field('會員折扣 %', f.member_discount, '0＝不打折')), ap, cv),
    buttons: [{ label: '取消', value: null }, { label: '儲存', primary: true, onClick: async () => {
      const v = { auto_print_receipt: apC.checked ? 1 : 0, call_voice: cvC.checked ? 1 : 0 };
      for (const k of keys) v[k] = f[k].value.trim();
      S.cfg = await BF.api('cfg', v);
      $('#tb-shop').textContent = S.cfg.shop_name;
      BF.toast('已儲存', 'ok');
    } }] });
  }

  // ---------------------------------------------------------------- 出單工作站（菜單設定頁的第三個分頁）
  St.stations = async function (body) {
    const m = await BF.get('menu', { all: '1' });
    const canEdit = BF.can('KDS', 2);
    const PR = { none: '只顯示在出單看板', net: '網路出單機', win: '本機印表機（USB）' };
    body.append(h('div', { class: 'st-help card' }, h('b', {}, '出單分流：'), '每個品項指定一個工作站，一張訂單會自動拆成「鐵板單、煎台單、飲料單」分別出單；套餐裡的每一樣也會分到各自的站。',
      h('br'), h('b', {}, '斷線備援：'), '出單機沒有回應時，自動改印到「備援站」的出單機，並每分鐘重試；出單看板（平板／第二螢幕）一定看得到，不會漏單。'));
    const tbl = h('table', { class: 'tbl' }, h('tr', {}, ['工作站', '種類', '出單方式', '位址／印表機', '紙寬', '備援站', '', ''].map((x) => h('th', {}, x))));
    for (const s of m.stations.filter((x) => x.active)) {
      const bk = m.stations.find((x) => x.id === s.backup_id);
      tbl.append(h('tr', {}, h('td', {}, h('i', { class: 'dot', style: { background: s.color } }), h('b', {}, s.name)), h('td', {}, s.kind === 'counter' ? '櫃台（收據）' : '備餐站'),
        h('td', {}, PR[s.printer] || s.printer), h('td', {}, s.printer_addr), h('td', {}, s.paper + 'mm'), h('td', {}, bk ? bk.name : '—'),
        h('td', {}, s.printer !== 'none' ? h('button', { class: 'btn sm', onclick: () => BF.api('test_print', { id: s.id }).then(() => BF.toast('已送出測試頁', 'ok')).catch(BF.err) }, '🖨 測試') : null),
        h('td', {}, canEdit ? h('button', { class: 'btn sm', onclick: () => editStation(s, m.stations) }, '✎ 修改') : null)));
    }
    body.append(h('div', { class: 'scroll' }, tbl, canEdit ? h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: () => editStation({ color: '#868e96', kind: 'kitchen', printer: 'none', paper: 58 }, m.stations) }, '＋ 新增工作站') : null));
  };
  async function editStation(s, all) {
    const name = BF.inp(s.name || ''), color = BF.inp(s.color, { type: 'color', style: { width: '80px', height: '38px' } });
    const kind = BF.sel([['kitchen', '備餐站（鐵板、煎台、飲料吧…）'], ['counter', '櫃台（印顧客收據、開錢櫃）']], s.kind);
    const pr = BF.sel([['none', '不列印，只顯示在出單看板'], ['net', '網路出單機（ESC/POS，IP:9100）'], ['win', '本機印表機（USB 出單機，Windows／Mac）']], s.printer);
    const addr = BF.inp(s.printer_addr || '', { placeholder: '192.168.1.100:9100' });
    const winSel = BF.sel([['', '（讀取中…）']], s.printer_addr || '');
    const paper = BF.sel([[58, '58 mm'], [80, '80 mm']], s.paper);
    const backup = BF.sel([['', '無']].concat(all.filter((x) => x.active && x.id !== s.id).map((x) => [x.id, x.name])), s.backup_id || '');
    const sort = BF.inp(s.sort || 0, { type: 'number' });
    const addrBox = h('div', {});
    const drawAddr = () => { addrBox.innerHTML = ''; if (pr.value === 'net') addrBox.append(BF.field('出單機 IP:埠', addr, '4G／Wi-Fi 出單機請設定成區網固定 IP')); if (pr.value === 'win') addrBox.append(BF.field('本機印表機', winSel, '先在電腦安裝出單機的驅動程式（Mac 在「系統設定 → 印表機」加入）')); };
    pr.onchange = drawAddr;
    drawAddr();
    BF.get('printers').then((list) => { winSel.innerHTML = ''; winSel.append(h('option', { value: '' }, '請選擇')); list.forEach((p) => winSel.append(h('option', { value: p }, p))); winSel.value = s.printer_addr || ''; }).catch(() => 0);
    const val = () => ({ id: s.id, name: name.value, color: color.value, kind: kind.value, printer: pr.value, printer_addr: pr.value === 'win' ? winSel.value : pr.value === 'net' ? addr.value : '', paper: paper.value, backup_id: backup.value, sort: sort.value });
    const btns = [{ label: '取消', value: null }, { label: '🖨 測試列印', onClick: () => BF.api('test_print', { station: val() }).then(() => { BF.toast('已送出測試頁', 'ok'); return false; }) },
      { label: '儲存', primary: true, onClick: async () => { await BF.api('station_save', val()); BF.toast('已儲存', 'ok'); BF.views.menu.show(); } }];
    if (s.id) btns.unshift({ label: '刪除', danger: true, onClick: async () => { await BF.api('station_delete', { id: s.id }); BF.views.menu.show(); } });
    await BF.dialog({ title: s.id ? '修改工作站' : '新增工作站', width: '620px', body: h('div', {}, h('div', { class: 'grid2' }, BF.field('名稱', name), BF.field('顏色', color)), BF.field('種類', kind), BF.field('出單方式', pr), addrBox,
      h('div', { class: 'grid3' }, BF.field('紙寬', paper), BF.field('備援站（斷線時改印到）', backup), BF.field('排序', sort))), buttons: btns });
  }

  // ---------------------------------------------------------------- 店內網路、線上點餐
  St.network = async function () {
    let n;
    try { n = await BF.get('net_info'); } catch (e) { return BF.err(e); }
    const body = h('div', { class: 'netdlg' });
    const sys2 = BF.can('SYS', 2);
    if (n.web) {             // 線上版：資料在這台裝置的瀏覽器裡，別的平板／手機連不進來
      const link = (title, key, desc) => h('div', { class: 'qr card' }, h('b', {}, title), h('a', { href: n.urls[key], target: '_blank', rel: 'noopener', class: 'btn' }, '在新分頁開啟'), h('small', { class: 'hint' }, desc));
      body.append(h('h3', {}, '線上版的使用方式'),
        h('p', { class: 'hint' }, '線上版的資料只存在「這台裝置」的瀏覽器裡，不會上傳到任何伺服器，所以別的平板、手機連不進來。同一台裝置可以開好幾個分頁一起用（例如電腦接第二螢幕放叫號）：'),
        h('div', { class: 'qrs' }, link('🔥 出單看板', 'kds', '登入後只看出單'), link('📣 叫號螢幕', 'board', '拖到第二螢幕、按全螢幕'), link('🧾 顧客點餐頁（試用）', 'order', '在這台裝置體驗顧客怎麼預點')),
        h('p', { class: 'hint' }, '要讓廚房平板、客人的手機掃 QR 碼點餐、接網路／USB 出單機，請安裝 Windows 或 Mac 電腦版（店內網路、Cloudflare 外出連線、出單機備援都在電腦版）。'),
        h('p', {}, h('a', { href: 'https://github.com/achir1015/zms-breakfast/releases/latest', target: '_blank', rel: 'noopener' }, '⬇ 下載電腦版')));
      return BF.dialog({ title: '📱 店內網路與線上點餐', width: '820px', body, buttons: [{ label: '關閉', value: null }] });
    }
    const draw = () => {
      body.innerHTML = '';
      const port = BF.inp(n.port, { type: 'number', style: { width: '100px' } });
      body.append(h('h3', {}, '① 店內網路（同一個 Wi-Fi）'),
        h('p', { class: 'hint' }, '開啟後，店裡的平板、手機連同一個 Wi-Fi 就能開出單看板、叫號螢幕，客人也能掃店內的 QR 碼點餐。第一次開啟 Windows 會詢問防火牆，請按「允許」。'),
        h('div', { class: 'row' }, n.lan_on ? h('span', { class: 'badge ok' }, '🟢 已開放') : h('span', { class: 'badge' }, '⚪ 未開放'), '連接埠', port,
          sys2 ? h('button', { class: 'btn ' + (n.lan_on ? '' : 'primary'), onclick: async () => { try { n = await BF.api('lan_set', { on: !n.lan_on, port: port.value }); draw(); } catch (e) { BF.err(e); } } }, n.lan_on ? '關閉' : '開放店內網路') : null),
        n.lan_error ? h('p', { class: 'bad' }, n.lan_error) : null);
      if (n.lan_on && n.urls) {
        const q = (title, key, desc) => h('div', { class: 'qr card' }, h('b', {}, title), h('div', { class: 'qrimg', html: n.qr[key] }), h('code', {}, n.urls[key]), h('small', { class: 'hint' }, desc));
        body.append(h('div', { class: 'qrs' }, q('🧾 客人點餐', 'order', '印出來貼在櫃台、桌上'), q('🔥 廚房出單看板', 'kds', '廚房平板掃描後登入'), q('📣 叫號螢幕', 'board', '電視、平板給客人看'), q('📱 員工用（完整功能）', 'app', '店長手機、平板')),
          n.ips.length > 1 ? h('p', { class: 'hint' }, '這台電腦有多個網路位址：' + n.ips.join('、') + '（連不上時換一個試試）') : null);
      }
      body.append(h('h3', {}, '② 外出連線（讓客人在家、在路上就能先點）'),
        h('p', { class: 'hint' }, '用 Cloudflare 免費加密通道把「線上點餐頁」開放到網際網路（只開放點餐頁，後台、報表都不會被看到）。快速通道免帳號，但每次開程式網址會變；要固定網址請在 Cloudflare 建立具名通道並貼上權杖。'));
      const mode = BF.sel([['quick', '快速通道（免帳號，網址每次不同）'], ['token', '固定網址（Cloudflare 具名通道）']], n.tunnel.mode === 'token' ? 'token' : 'quick', { style: { width: '320px' } });
      const tok = BF.inp(S.cfg.tunnel_token || '', { placeholder: '通道權杖' }), url = BF.inp(S.cfg.tunnel_url || '', { placeholder: 'https://order.你的網域.com' });
      const tokBox = h('div', { class: 'grid2' }, BF.field('通道權杖', tok), BF.field('公開網址', url));
      const sync = () => tokBox.classList.toggle('hidden', mode.value !== 'token');
      mode.onchange = sync; sync();
      if (n.tunnel.running) {
        body.append(h('div', { class: 'row' }, h('span', { class: 'badge ok' }, '🟢 外出連線中'), h('code', {}, n.tunnel.order), sys2 ? h('button', { class: 'btn', onclick: async () => { n = await BF.api('tunnel_stop').catch(BF.err) || n; draw(); } }, '停止') : null),
          h('div', { class: 'qr card', style: { width: '260px' } }, h('b', {}, '線上點餐（外網）'), h('div', { class: 'qrimg', html: n.tunnel.qr }), h('small', { class: 'hint' }, '可以放到 LINE 官方帳號、Google 商家、粉絲專頁')));
      } else if (sys2) {
        body.append(h('div', { class: 'row' }, mode, h('button', { class: 'btn primary', onclick: async () => { const b = BF.busy('啟動外出連線（第一次會下載 Cloudflare 官方程式，約 1 分鐘）…'); try { n = await BF.api('tunnel_start', { mode: mode.value, token: tok.value, url: url.value }); BF.toast('外出連線已啟動', 'ok'); } catch (e) { BF.err(e); } b.close(); draw(); } }, '啟動外出連線')), tokBox,
          n.tunnel.error ? h('p', { class: 'bad' }, n.tunnel.error) : null);
      }
      body.append(h('p', { class: 'hint' }, '💡 早班網路不穩時：店內網路不需要網際網路，Wi-Fi 分享器有電就能用；出單機建議用網路線或固定 IP，並設定備援站。'));
    };
    draw();
    await BF.dialog({ title: '📱 店內網路與線上點餐', width: '900px', body, buttons: [{ label: '關閉', value: null }] });
  };

  // ---------------------------------------------------------------- 範例、練習
  St.loadDemo = async function () {
    if (!(await BF.confirm('載入「晨光早餐店」範例：會「清除目前所有菜單、訂單與會員」，建立範例菜單（4 個工作站、32 個品項、4 種套餐）、48 位熟客與 30 天的營業紀錄。使用者帳號與店家設定會保留。確定嗎？', '清除並載入範例', true))) return;
    const b = BF.busy('建立範例資料中（約 10～30 秒）…');
    try {
      const r = await BF.api('demo_load', { history: true });
      await Promise.all([BF.loadCfg(), BF.loadMenu()]);
      $('#tb-shop').textContent = S.cfg.shop_name;
      BF.toast('範例已建立：' + r.orders + ' 張歷史訂單（標記為範例，報表勾選「含範例」才會算）', 'ok');
      BF.go('pos');
    } catch (e) { BF.err(e); }
    b.close();
  };
  async function clearDemo() {
    if (!(await BF.confirm('刪除所有範例與練習訂單（菜單保留）？', '刪除', true))) return;
    try { const r = await BF.api('demo_clear'); BF.toast('已刪除 ' + r.removed + ' 張', 'ok'); BF.refreshLive(); } catch (e) { BF.err(e); }
  }
  async function toggleTraining() {
    S.cfg = await BF.api('cfg', { training: S.cfg.training ? 0 : 1 }).catch(BF.err) || S.cfg;
    BF.toast(S.cfg.training ? '練習模式已開啟：新訂單都會標記為練習' : '練習模式已關閉', 'ok');
    BF.refreshLive();
    BF.views.settings.show();
  }
  async function rushDialog() {
    const iv = BF.sel([[4, '很忙：每 3～6 秒一單'], [8, '尖峰：每 4～12 秒一單'], [15, '普通：每 8～22 秒一單']], 8);
    const mins = BF.sel([[3, '3 分鐘'], [10, '10 分鐘'], [20, '20 分鐘'], [30, '30 分鐘']], 10);
    const [ab, abC] = BF.chk('廚房自動完成（只看流程、不練習按完成）', false);
    await BF.dialog({ title: '🏃 尖峰模擬（練習用）', width: '520px', body: h('div', {}, h('p', { class: 'hint' }, '系統會自動模擬櫃台、外送、線上預點的訂單（標記為練習，不算營業額），讓新員工練習看出單看板、按完成、叫號取餐。可以搭配「另開出單看板視窗」一起看。'),
      BF.field('來單速度', iv), BF.field('模擬多久', mins), ab),
    buttons: [{ label: '取消', value: null }, { label: '開始模擬', primary: true, onClick: async () => { await BF.api('rush_start', { interval: +iv.value, minutes: +mins.value, auto_bump: abC.checked }); BF.toast('尖峰模擬開始！到「出單看板」看看', 'ok'); BF.refreshLive(); BF.go('kds'); } }] });
  }

  // ---------------------------------------------------------------- 使用者
  async function users() {
    let rows;
    try { rows = await BF.get('users'); } catch (e) { return BF.err(e); }
    const tbl = h('table', { class: 'tbl' }, h('tr', {}, ['帳號', '姓名', '角色', '預設工作站', '狀態', '最近登入'].map((x) => h('th', {}, x))),
      rows.map((u) => h('tr', { class: 'click', onclick: () => editUser(u) }, h('td', {}, u.uid), h('td', {}, u.name, u.is_admin ? h('span', { class: 'badge warn' }, '管理員') : null), h('td', {}, u.role), h('td', {}, u.dept), h('td', {}, u.active ? '啟用' : h('span', { class: 'bad' }, '停用')), h('td', { class: 'hint' }, u.last_login))));
    BF.dialog({ title: '👥 使用者與權限', width: '760px', body: tbl, buttons: [{ label: '關閉', value: null }, BF.can('SYS', 2) ? { label: '＋ 新增使用者', primary: true, onClick: async () => { await editUser({ is_new: true, active: 1, perms: {} }); return true; } } : null].filter(Boolean) });
  }
  async function editUser(u) {
    if (!BF.can('SYS', 2)) return;
    const uid = BF.inp(u.uid || '', u.is_new ? {} : { disabled: true }), name = BF.inp(u.name || ''), pw = BF.inp('', { type: 'password', placeholder: u.is_new ? '至少 6 個字' : '不改請留空白' });
    const roles = S.state.roles;
    const role = BF.sel(Object.keys(roles).map((r) => [r, r]), u.role || '櫃台人員');
    const dept = BF.sel([['', '（無）']].concat(S.menu.stations.map((s) => [s.name, s.name])), u.dept || '');
    const [ad, adC] = BF.chk('系統管理員（全部權限）', u.is_admin);
    const [ac, acC] = BF.chk('啟用', u.active);
    const perms = Object.assign({}, u.is_new ? roles[role.value] : u.perms);
    const pbox = h('table', { class: 'tbl' });
    const drawP = () => { pbox.innerHTML = ''; for (const f of S.state.funcs) { const s = BF.sel([[0, '無'], [1, '查詢'], [2, '維護']], perms[f.id] || 0, { style: { width: '90px' }, onchange: (e) => (perms[f.id] = +e.target.value) }); pbox.append(h('tr', {}, h('td', {}, h('b', {}, f.name), h('div', { class: 'hint' }, f.desc)), h('td', {}, s))); } };
    role.onchange = () => { Object.assign(perms, roles[role.value]); drawP(); };
    drawP();
    const btns = [{ label: '取消', value: null }, { label: '儲存', primary: true, onClick: async () => { await BF.api('user_save', { uid: uid.value, name: name.value, pw: pw.value, role: role.value, dept: dept.value, is_admin: adC.checked, active: acC.checked ? 1 : 0, perms, is_new: u.is_new }); BF.toast('已儲存', 'ok'); } }];
    if (!u.is_new) btns.unshift({ label: '刪除', danger: true, onClick: async () => { if (!(await BF.confirm('刪除帳號 ' + u.uid + '？', '刪除', true))) return false; await BF.api('user_delete', { uid: u.uid }); } });
    await BF.dialog({ title: u.is_new ? '新增使用者' : '修改使用者 ' + u.uid, width: '700px', body: h('div', {}, h('div', { class: 'grid3' }, BF.field('帳號', uid), BF.field('姓名', name), BF.field('密碼', pw)),
      h('div', { class: 'grid2' }, BF.field('角色範本（選了會套用權限）', role), BF.field('預設工作站（廚房人員）', dept)), ad, ac, pbox), buttons: btns });
  }
  async function audit() {
    let rows;
    try { rows = await BF.get('audit'); } catch (e) { return BF.err(e); }
    BF.dialog({ title: '📜 操作紀錄（最近 300 筆）', width: '820px', body: h('table', { class: 'tbl' }, rows.map((r) => h('tr', {}, h('td', { class: 'hint' }, r.at), h('td', {}, r.uid), h('td', {}, r.action), h('td', {}, r.target), h('td', { class: 'hint' }, (r.detail || '').slice(0, 80))))), buttons: [{ label: '關閉', value: null }] });
  }

  // ---------------------------------------------------------------- 備份、更新、捷徑、關於
  async function backup() {
    const b = BF.busy('備份中…');
    try { const r = await BF.api('backup', {}); b.close(); const ok = await BF.dialog({ title: '備份完成', body: h('div', {}, h('p', {}, '已備份到：'), h('code', {}, r.path), h('p', { class: 'hint' }, '大小 ' + Math.round(r.size / 1024) + ' KB。建議再複製一份到隨身碟或雲端硬碟。')), buttons: [BF.native ? { label: '📂 打開資料夾', value: 'open' } : null, { label: '確定', primary: true, value: true }].filter(Boolean) }); if (ok === 'open') BF.native.reveal(r.path); } catch (e) { b.close(); BF.err(e); }
  }
  async function restore() {
    if (BF.WEB) return restoreWeb();
    const p = await BF.native.pick_file('backup');
    if (!p) return;
    if (!(await BF.confirm('用「' + p + '」還原？目前所有資料會被備份檔的內容取代！', '還原', true))) return;
    const b = BF.busy('還原中…');
    try { await BF.api('restore', { path: p }); BF.toast('還原完成，請重新登入', 'ok'); setTimeout(() => location.reload(), 1200); } catch (e) { BF.err(e); }
    b.close();
  }
  function restoreWeb() {
    const inp = h('input', { type: 'file', accept: '.json,application/json' });
    inp.onchange = async () => {
      const f = inp.files[0];
      if (!f) return;
      if (!(await BF.confirm('用「' + f.name + '」還原？這台裝置目前所有資料會被備份檔的內容取代！', '還原', true))) return;
      const b = BF.busy('還原中…');
      try { await BF.api('restore', { json: await f.text() }); BF.toast('還原完成，請重新登入', 'ok'); setTimeout(() => location.reload(), 1200); } catch (e) { BF.err(e); }
      b.close();
    };
    inp.click();
  }
  St.update = async function () {
    const b = BF.busy('檢查更新…');
    let r;
    try { r = await BF.get('update_check'); } catch (e) { b.close(); return BF.err(e); }
    b.close();
    if (r.none) return BF.dialog({ title: '版本更新', body: h('p', {}, r.msg || '目前已是最新版本（' + S.state.version + '）'), buttons: [{ label: '確定', primary: true }] });
    const go = await BF.dialog({ title: '有新版本 ' + r.version, width: '560px', body: h('div', {}, h('p', {}, '目前版本 ' + S.state.version + '，最新版本 ' + r.version), h('pre', { class: 'notes' }, r.notes || '')),
      buttons: [{ label: '稍後', value: null }, r.page ? { label: BF.LOCAL && S.state.platform === 'ios' ? '前往安裝頁更新' : BF.LOCAL && S.state.platform === 'android' ? '下載新版 APK' : '前往發佈頁', primary: !BF.native, value: 'page' } : null, BF.native && r.name ? { label: '下載並安裝', primary: true, value: 'install' } : null].filter(Boolean) });
    if (go === 'page') BF.native ? BF.native.open_url(r.page) : BF.LOCAL ? BF.api('open_url', { url: r.page }).catch(BF.err) : window.open(r.page);
    if (go === 'install') {
      const bb = BF.busy('下載新版中，完成後程式會自動關閉並安裝…');
      try { await BF.api('update_install', { url: r.url }); } catch (e) { bb.close(); BF.err(e); }
    }
  };
  async function shortcut() { try { await BF.api('shortcut'); BF.toast('已在桌面建立捷徑', 'ok'); } catch (e) { BF.err(e); } }
  St.about = function () {
    BF.dialog({ title: '關於', width: '520px', body: h('div', { class: 'about' }, h('img', { src: 'assets/icon-256.png' }), h('h2', {}, '資料助秘早餐店餐飲系統'), h('p', {}, '版本 ' + S.state.version),
      h('p', {}, '尖峰接單更順、自取預約不塞車、櫃台收銀與出單整合、熟客回購更好做。'), h('p', { class: 'hint' }, S.state.credit),
      h('p', { class: 'hint' }, '教學語音：IndexTTS-2.5 真人聲音複製（台灣口音）。資料庫：MariaDB（GPL）。外出連線：Cloudflare cloudflared（Apache-2.0）。')), buttons: [{ label: '確定', primary: true }] });
  };
})();
