/* 今日訂單（查詢、結帳、作廢、重印、取餐）與預約自取（時段容量、待接單、線上點餐網址）。 */
(function () {
  const BF = window.BF;
  const { $, h, S } = BF;
  const STATUS_CLS = { pending: 'bad', scheduled: 'info', making: 'warn', ready: 'ok', done: '', void: 'bad' };

  // ================================================================ 今日訂單
  const O = { day: '', status: 'open', q: '' };
  BF.views.orders = {
    async show() {
      const root = $('#v-orders');
      if (!root.dataset.built) {
        root.dataset.built = 1;
        O.day = BF.today();
        root.append(h('div', { class: 'toolbar' },
          h('input', { type: 'date', class: 'inp', id: 'o-day', value: O.day, style: { width: '160px' }, onchange: (e) => { O.day = e.target.value; load(); } }),
          h('div', { class: 'seg', id: 'o-st' }),
          h('input', { class: 'inp', id: 'o-q', placeholder: '號碼／電話／稱呼', style: { width: '170px' }, oninput: (e) => { O.q = e.target.value.trim(); clearTimeout(O.t); O.t = setTimeout(load, 300); } }),
          h('span', { class: 'spacer' }), h('span', { id: 'o-sum', class: 'hint' })),
        h('div', { class: 'scroll' }, h('table', { class: 'tbl', id: 'o-tbl' })));
        const seg = $('#o-st');
        for (const [v, t] of [['open', '未完成'], ['unpaid', '未付款'], ['overdue', '⏰ 逾時未取'], ['ready', '可取餐'], ['done', '已取餐'], ['noshow', '棄單'], ['void', '作廢'], ['', '全部']]) seg.append(h('button', { 'data-v': v, onclick: () => { O.status = v; load(); } }, t));
      }
      await load();
    },
  };
  BF.on('changed', () => { if (S.view === 'orders') load(); });
  async function load() {
    BF.$$('#o-st button').forEach((b) => b.classList.toggle('on', b.dataset.v === O.status));
    let rows = [];
    try { rows = await BF.get('orders', { day: O.day, status: O.status, q: O.q }); } catch (e) { return BF.err(e); }
    const t = $('#o-tbl');
    t.innerHTML = '';
    t.append(h('tr', {}, ['號碼', '時間', '方式', '來源', '內容', '金額', '付款', '狀態', ''].map((x, i) => h('th', { class: i === 5 ? 'r' : '' }, x))));
    let sum = 0;
    for (const o of rows) {
      if (o.status !== 'void') sum += o.total;
      t.append(h('tr', { class: 'click' + (o.overdue ? ' overdue' : ''), onclick: () => BF.Orders.detail(o.id) },
        h('td', {}, h('b', { class: 'ono' }, '#' + o.no), o.training ? h('span', { class: 'badge' }, '練習') : null),
        h('td', {}, o.created_at.slice(0, 5), o.pickup_at ? h('div', { class: 'badge ' + (o.overdue ? 'bad' : 'warn') }, (o.overdue ? '⏰ 逾時 ' : '取 ') + o.pickup_at) : null),
        h('td', {}, o.kind + (o.table_no ? ' 桌' + o.table_no : '')), h('td', {}, o.source, o.cust_name ? h('div', { class: 'hint' }, o.cust_name) : null),
        h('td', { style: { maxWidth: '340px' } }, o.summary || ''), h('td', { class: 'r' }, BF.money(o.total)),
        h('td', {}, o.paid ? h('span', { class: 'ok' }, '✔ ' + o.pay_method) : o.status === 'void' ? '' : h('span', { class: 'bad' }, '未付')),
        h('td', {}, h('span', { class: 'badge ' + (STATUS_CLS[o.status] || '') }, o.status_name)),
        h('td', {}, quickBtn(o))));
    }
    if (!rows.length) t.append(h('tr', {}, h('td', { colspan: 9, class: 'hint', style: { textAlign: 'center', padding: '30px' } }, '沒有訂單')));
    $('#o-sum').textContent = rows.length + ' 張，合計 ' + BF.money(sum);
  }
  function quickBtn(o) {
    const stop = (f) => (e) => { e.stopPropagation(); f(); };
    if (o.overdue) return h('button', { class: 'btn danger sm', onclick: stop(() => BF.Orders.noShow(o)) }, '未取（棄單）');
    if (o.status === 'pending') return h('button', { class: 'btn ok sm', onclick: stop(() => act('accept', o)) }, '接單');
    if (!o.paid && o.status !== 'void') return h('button', { class: 'btn primary sm', onclick: stop(() => BF.Orders.pay(o)) }, '結帳');
    if (o.status === 'ready') return h('button', { class: 'btn ok sm', onclick: stop(() => act('done', o)) }, '已取餐');
    return null;
  }
  async function act(kind, o) {
    try {
      if (kind === 'accept') await BF.api('accept', { id: o.id });
      if (kind === 'done') await BF.api('set_status', { id: o.id, status: 'done' });
      BF.refreshLive();
      if (S.view === 'orders') load();
      if (S.view === 'rsv') BF.views.rsv.show();
    } catch (e) { BF.err(e); }
  }

  BF.ordersFilter = (v) => { O.status = v; };
  BF.Orders = {
    // 顧客沒來拿也沒付錢：作廢並記一次棄單（累計到設定次數，這支手機自動停止線上預點）
    async noShow(o) {
      const note = BF.inp('', { placeholder: '可不填（例：打電話沒接）' });
      const ok = await BF.dialog({ title: '#' + o.no + ' 標記「未取餐（棄單）」', width: '520px',
        body: h('div', {}, h('p', {}, (o.cust_name || '顧客') + ' ' + (o.cust_phone || '') + '　' + BF.money(o.total) + (o.pickup_at ? '　取餐時間 ' + o.pickup_at : '')),
          h('p', { class: 'hint' }, '訂單會作廢（不算營業額），並在這支手機記一次棄單；累計 ' + (S.cfg.noshow_block || 0) + ' 次自動停止線上預點。做好的餐點可以改賣給現場客人。'),
          BF.field('備註', note)),
        buttons: [{ label: '取消', value: false }, { label: '確定棄單', danger: true, value: true }] });
      if (!ok) return false;
      try {
        const r = await BF.api('noshow', { id: o.id, note: note.value });
        BF.toast('#' + o.no + ' 已標記棄單' + (r.no_show ? '（這支手機第 ' + r.no_show + ' 次）' : '') + (r.blocked ? '，已停止線上預點' : ''), r.blocked ? 'err' : 'ok');
        BF.refreshLive(); if (S.view === 'orders') load();
        return true;
      } catch (e) { BF.err(e); return false; }
    },
    async pay(o) {
      const methods = (S.cfg.pay_methods || '現金').split(',').map((s) => s.trim());
      let method = o.kind === '外送' && o.source !== '電話外送' ? '外送平台' : methods[0];
      if (!methods.includes(method)) method = methods[0];
      const recv = BF.inp('', { type: 'number', placeholder: '收現金額（空白＝剛好）' });
      const seg = h('div', { class: 'seg wide' });
      const draw = () => { seg.innerHTML = ''; for (const m of methods) seg.append(h('button', { class: m === method ? 'on' : '', onclick: () => { method = m; draw(); } }, m)); recv.classList.toggle('hidden', method !== '現金'); };
      draw();
      const r = await BF.dialog({ title: '#' + o.no + ' 結帳　應收 ' + BF.money(o.total), width: '520px', body: h('div', {}, seg, h('div', { style: { marginTop: '10px' } }, recv)),
        buttons: [{ label: '取消', value: null }, { label: '確認收款', primary: true, onClick: () => BF.api('pay', { id: o.id, method, received: method === '現金' ? parseInt(recv.value, 10) || 0 : 0 }) }] });
      if (r) { BF.toast('#' + o.no + ' 已結帳' + (r.change ? '，找零 ' + BF.money(r.change) : '') + (r.points_earned ? '，會員得 ' + r.points_earned + ' 點' : ''), 'ok'); BF.refreshLive(); if (S.view === 'orders') load(); }
      return r;
    },
    async detail(id) {
      let o;
      try { o = await BF.get('order', { id }); } catch (e) { return BF.err(e); }
      const lines = h('table', { class: 'tbl' }, h('tr', {}, h('th', {}, '品項'), h('th', {}, '出單站'), h('th', { class: 'r' }, '數量'), h('th', { class: 'r' }, '金額')),
        o.lines.map((l) => h('tr', {}, h('td', { style: l.parent_id ? { paddingLeft: '26px', color: 'var(--fg2)' } : {} }, (l.parent_id ? '└ ' : '') + l.name, l.opts ? h('div', { class: 'hint' }, l.opts) : null, l.note && !l.parent_id ? h('div', { class: 'hint' }, '備註：' + l.note) : null),
          h('td', {}, l.station || ''), h('td', { class: 'r' }, l.qty), h('td', { class: 'r' }, l.parent_id ? '' : BF.money(l.amount)))));
      const info = h('div', { class: 'grid2 odinfo' },
        h('div', {}, '狀態：', h('span', { class: 'badge ' + (STATUS_CLS[o.status] || '') }, o.status_name), o.training ? h('span', { class: 'badge' }, '練習') : null),
        h('div', {}, '方式：' + o.kind + (o.table_no ? ' 桌 ' + o.table_no : '') + '　來源：' + o.source),
        h('div', {}, '建單：' + o.created_at + '（' + (o.created_by || '') + '）'),
        h('div', {}, o.pickup_at ? '預約取餐：' + o.pickup_full : '出單：' + (o.fired_at || '—')),
        h('div', {}, '做好：' + (o.ready_at || '—') + '　取餐：' + (o.done_at || '—')),
        h('div', {}, '付款：' + (o.paid ? o.pay_method + ' ' + o.paid_at : '未付款')),
        o.cust_name || o.cust_phone ? h('div', {}, '顧客：' + o.cust_name + ' ' + (o.cust_phone || '')) : null,
        o.member_id ? h('div', {}, '會員：' + (o.member_name || '') + ' ' + o.member_phone + '（得 ' + o.points_earned + ' 點' + (o.points_used ? '，用 ' + o.points_used + ' 點' : '') + '）') : null,
        o.note ? h('div', {}, '備註：' + o.note) : null, o.void_reason ? h('div', { class: 'bad' }, '作廢原因：' + o.void_reason) : null,
        o.overdue ? h('div', { class: 'bad' }, '⏰ 已超過取餐時間 ' + (S.cfg.noshow_minutes || 30) + ' 分鐘，還沒取餐付款') : null,
        o.cust_phone && o.phone_paid_orders !== undefined ? h('div', {}, '這支手機：付款完成 ' + o.phone_paid_orders + ' 次',
          o.phone_no_show ? h('span', { class: 'badge warn' }, '棄單 ' + o.phone_no_show + ' 次') : null, o.phone_blocked ? h('span', { class: 'badge bad' }, '⛔ 已停止線上預點') : null,
          !o.phone_paid_orders ? h('span', { class: 'badge info' }, '新客') : null) : null);
      // 爭議（不認帳）時的證據
      const ev = o.source === '線上預點' || (o.history && o.history.length) ? h('details', { class: 'ev', style: { marginTop: '8px' } }, h('summary', {}, '🧾 訂單紀錄與證據（顧客不認帳時可查）'),
        o.source === '線上預點' ? h('div', {}, h('b', {}, '線上下單：'), o.created_at + '　網路位址 ' + (o.client_ip || '—'), h('br'), h('b', {}, '裝置：'), o.client_ua || '—', h('br'),
          h('b', {}, '顧客勾選「會到店取餐付款」並同意會員規則：'), o.agreed_at || '—') : null,
        o.history && o.history.length ? h('div', { class: 'hist' }, o.history.map((x) => h('div', {}, x.at + '　' + x.uid + '　' + x.action + (x.detail ? '　' + x.detail : '')))) : null) : null;
      const tks = h('div', { class: 'row', style: { marginTop: '8px' } }, h('b', {}, '出單：'), o.tickets.length ? o.tickets.map((t) => h('span', { class: 'badge ' + (t.print_status === 'fail' ? 'bad' : t.bumped_at ? 'ok' : 'warn'), title: t.print_error || '' },
        t.station + ' ' + (t.bumped_at ? '✔' + t.bumped_at.slice(0, 5) : '製作中') + (t.print_status === 'fail' ? ' ⚠未印' : ''))) : h('span', { class: 'hint' }, o.status === 'scheduled' ? '預約單，時間到自動出單' : '沒有需要備餐的品項'));
      const sum = h('div', { class: 'odsum' }, '小計 ' + BF.money(o.subtotal) + (o.discount ? '　折扣 -' + o.discount : '') + (o.platform_fee ? '　平台抽成 ' + o.platform_fee : ''), h('b', {}, '　應收 ' + BF.money(o.total)));
      const btns = [{ label: '關閉', value: null }];
      if (o.status !== 'void') {
        btns.unshift({ label: '🖨 收據', onClick: () => BF.api('receipt', { id: o.id }).then(() => BF.toast('已列印', 'ok')).catch(BF.err).then(() => false) });
        if (o.status === 'pending') btns.push({ label: '接單', cls: 'ok', onClick: () => act('accept', o).then(() => true) });
        if (o.status === 'scheduled') btns.push({ label: '🔥 提早出單', onClick: () => BF.api('fire_now', { id: o.id }).then(() => { BF.refreshLive(); return true; }) });
        if (['making', 'ready'].includes(o.status)) btns.push({ label: '📣 叫號', onClick: () => { BF.callNumber(o.no); return false; } });
        if (o.status === 'making') btns.push({ label: '✔ 全部做好', onClick: () => BF.api('set_status', { id: o.id, status: 'ready' }).then(() => true) });
        if (o.status === 'ready') btns.push({ label: '✅ 已取餐', cls: 'ok', onClick: () => act('done', o).then(() => true) });
        if (!o.paid && o.cust_phone && ['pending', 'scheduled', 'making', 'ready'].includes(o.status)) btns.push({ label: '未取（棄單）', danger: !!o.overdue, onClick: () => BF.Orders.noShow(o) });
        if (!o.paid) btns.push({ label: '💰 結帳', primary: true, onClick: async () => ((await BF.Orders.pay(o)) ? true : false) });
        if (BF.can('POS', 2)) btns.splice(1, 0, { label: '作廢', danger: true, onClick: async () => { const r = await BF.prompt('作廢 #' + o.no + '（' + BF.money(o.total) + '）', '', '作廢原因（例：客人取消、點錯）'); if (!r) return false; await BF.api('void', { id: o.id, reason: r }); BF.toast('已作廢', 'ok'); BF.refreshLive(); return true; } });
      }
      btns.push({ label: '🔁 再點一份', onClick: async () => { const r = await BF.api('reorder', { id: o.id }); BF.go('pos'); r.lines.forEach((l) => BF.POS.addLine(l)); if (r.skipped.length) BF.toast('已售完或下架未加入：' + r.skipped.join('、'), 'err'); return true; } });
      await BF.dialog({ title: '訂單 #' + o.no + '　' + o.day, width: '760px', body: h('div', {}, info, lines, sum, tks, ev), buttons: btns });
      if (S.view === 'orders') load();
      if (S.view === 'rsv') BF.views.rsv.show();
    },
  };

  // ================================================================ 預約自取
  const R = { day: '' };
  BF.views.rsv = {
    async show() {
      const root = $('#v-rsv');
      if (!root.dataset.built) {
        root.dataset.built = 1;
        R.day = BF.today();
        root.append(h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: () => { R.day = BF.dayAdd(R.day, -1); BF.views.rsv.show(); } }, '◀'),
          h('input', { type: 'date', class: 'inp', id: 'r-day', style: { width: '160px' }, onchange: (e) => { R.day = e.target.value; BF.views.rsv.show(); } }),
          h('button', { class: 'btn', onclick: () => { R.day = BF.dayAdd(R.day, 1); BF.views.rsv.show(); } }, '▶'),
          h('span', { class: 'spacer' }), h('span', { id: 'r-online', class: 'hint' }),
          BF.can('RSV', 2) ? h('button', { class: 'btn', id: 'r-set', onclick: rsvSettings }, '⚙ 時段與線上點餐設定') : null,
          h('button', { class: 'btn info', onclick: () => BF.Settings.network() }, '📱 線上點餐網址／QR 碼')),
        h('div', { class: 'rsv-body' }, h('div', { class: 'card rsv-slots' }, h('h3', {}, '取餐時段（每格容量）'), h('div', { id: 'r-slots' })),
          h('div', { class: 'rsv-list' }, h('div', { id: 'r-pending' }), h('h3', {}, '預約單'), h('div', { class: 'scroll' }, h('table', { class: 'tbl', id: 'r-tbl' })))));
      }
      $('#r-day').value = R.day;
      $('#r-online').textContent = S.cfg.online_enabled ? '🟢 線上預點開放中（每 ' + S.cfg.slot_minutes + ' 分鐘一個時段，每格最多 ' + S.cfg.slot_capacity + ' 單）' : '⚪ 線上預點已暫停';
      const [slots, rows] = await Promise.all([BF.get('slots', { day: R.day }), BF.get('scheduled', { day: R.day })]).catch((e) => { BF.err(e); return [[], []]; });
      const sb = $('#r-slots');
      sb.innerHTML = '';
      for (const s of slots) {
        const cap = s.capacity || 1;
        const pct = Math.min(100, Math.round((s.orders / cap) * 100));
        sb.append(h('div', { class: 'slot-r' + (s.past ? ' past' : '') + (s.available ? '' : ' full') },
          h('span', { class: 'slot-l' }, s.label), h('div', { class: 'slot-bar' }, h('i', { style: { width: pct + '%' } })),
          h('span', { class: 'slot-n' }, s.orders + (s.capacity ? '/' + s.capacity : '') + ' 單' + (s.item_cap ? '・' + s.items + '/' + s.item_cap + ' 份' : '')),
          !s.available ? h('span', { class: 'badge bad' }, '額滿') : null));
      }
      // 捲到第一個還沒過的時段（不用從清晨往下找）
      const first = sb.querySelector('.slot-r:not(.past)');
      if (first && !R.scrolled) { R.scrolled = true; sb.scrollTop = Math.max(0, first.offsetTop - sb.offsetTop - 40); }
      const pend = rows.filter((o) => o.status === 'pending');
      const pb = $('#r-pending');
      pb.innerHTML = '';
      if (pend.length) pb.append(h('div', { class: 'card pend' }, h('h3', { class: 'bad' }, '🔔 待接單 ' + pend.length + ' 張'), pend.map((o) => h('div', { class: 'row pend-r' }, h('b', {}, '#' + o.no), o.pickup_at, o.cust_name, o.cust_phone, h('span', { class: 'hint' }, o.summary), h('span', { class: 'spacer' }), BF.money(o.total),
        h('button', { class: 'btn ok sm', onclick: () => act('accept', o) }, '接單'), h('button', { class: 'btn sm', onclick: () => BF.Orders.detail(o.id) }, '明細')))));
      const t = $('#r-tbl');
      t.innerHTML = '';
      t.append(h('tr', {}, ['取餐', '號碼', '顧客', '來源', '內容', '金額', '狀態'].map((x) => h('th', {}, x))));
      for (const o of rows) t.append(h('tr', { class: 'click', onclick: () => BF.Orders.detail(o.id) }, h('td', {}, h('b', {}, o.pickup_at)), h('td', {}, '#' + o.no), h('td', {}, o.cust_name + ' ' + (o.cust_phone || '')), h('td', {}, o.source), h('td', {}, o.summary), h('td', {}, BF.money(o.total)), h('td', {}, h('span', { class: 'badge ' + (STATUS_CLS[o.status] || '') }, o.status_name))));
      if (!rows.length) t.append(h('tr', {}, h('td', { colspan: 7, class: 'hint', style: { textAlign: 'center', padding: '24px' } }, '這天沒有預約單')));
    },
  };
  BF.on('changed', () => { if (S.view === 'rsv') BF.views.rsv.show(); });

  async function rsvSettings() {
    const c = S.cfg;
    const f = {
      open_time: BF.inp(c.open_time, { type: 'time' }), close_time: BF.inp(c.close_time, { type: 'time' }),
      slot_minutes: BF.sel([[10, '10 分鐘'], [15, '15 分鐘'], [20, '20 分鐘'], [30, '30 分鐘']], c.slot_minutes),
      slot_capacity: BF.inp(c.slot_capacity, { type: 'number' }), slot_items: BF.inp(c.slot_items, { type: 'number' }),
      lead_minutes: BF.inp(c.lead_minutes, { type: 'number' }), min_advance: BF.inp(c.min_advance, { type: 'number' }),
      online_limit: BF.inp(c.online_limit, { type: 'number' }), online_pay_note: BF.inp(c.online_pay_note),
      online_daily_max: BF.inp(c.online_daily_max, { type: 'number' }), online_max_qty: BF.inp(c.online_max_qty, { type: 'number' }),
      online_new_max: BF.inp(c.online_new_max, { type: 'number' }), noshow_minutes: BF.inp(c.noshow_minutes, { type: 'number' }),
      noshow_block: BF.inp(c.noshow_block, { type: 'number' }),
    };
    const [nc, ncC] = BF.chk('新客（還沒付款紀錄）或棄單過的手機，要櫃台「接單」才製作（可先打電話確認）', c.online_new_confirm);
    const [onl, onlC] = BF.chk('開放線上預點（客人用手機掃 QR 碼點餐、選取餐時段）', c.online_enabled);
    const [cf, cfC] = BF.chk('線上訂單要櫃台按「接單」才送廚房（不勾＝自動接單）', c.online_confirm);
    await BF.dialog({ title: '⏰ 取餐時段與線上點餐', width: '640px', body: h('div', {}, onl, cf,
      h('div', { class: 'grid2' }, BF.field('最早取餐', f.open_time), BF.field('最晚取餐', f.close_time), BF.field('每個時段長度', f.slot_minutes),
        BF.field('每個時段最多幾張單', f.slot_capacity, '避免同一時間太多人來拿，0＝不限'), BF.field('每個時段最多幾份餐', f.slot_items, '以份數控制備餐量，0＝不限'),
        BF.field('取餐前幾分鐘自動出單', f.lead_minutes, '預約單會在這個時間送進廚房'), BF.field('線上最快幾分鐘後取餐', f.min_advance), BF.field('同一手機最多幾張未取餐', f.online_limit, '防止惡作劇'),
        BF.field('付款說明（顯示在點餐頁）', f.online_pay_note)),
      h('h4', { style: { margin: '14px 0 4px' } }, '🛡 防止惡意亂點、棄單'), nc,
      h('div', { class: 'grid2' }, BF.field('同一手機一天最多幾張', f.online_daily_max), BF.field('一張線上單最多幾份', f.online_max_qty, '大量訂購請客人來電'),
        BF.field('新客第一次金額上限', f.online_new_max, '0＝不限'), BF.field('超過取餐時間幾分鐘算逾時未取', f.noshow_minutes),
        BF.field('棄單幾次自動停止線上預點', f.noshow_block, '0＝不自動停權；可在熟客會員解除')),
      h('p', { class: 'hint' }, '另外系統會：手機號碼必填、顧客要勾選「會到店取餐付款」並同意會員規則、同一網路 10 分鐘最多送 6 張、擋掉機器人亂送，並記錄下單時間／網路位址／裝置，顧客不認帳時可在訂單明細查看。')),
    buttons: [{ label: '取消', value: null }, { label: '儲存', primary: true, onClick: async () => {
      const v = { online_enabled: onlC.checked ? 1 : 0, online_confirm: cfC.checked ? 1 : 0, online_new_confirm: ncC.checked ? 1 : 0 };
      for (const k in f) v[k] = f[k].value;
      S.cfg = await BF.api('cfg', v);
      BF.toast('已儲存', 'ok');
      BF.views.rsv.show();
    } }] });
  }
})();
