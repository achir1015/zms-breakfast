/* 營業報表：營收、尖峰時段、品項排行、各工作站出餐速度、用餐方式／來源／付款方式、每日趨勢。 */
(function () {
  const BF = window.BF;
  const { $, h, S } = BF;
  const R = { d1: '', d2: '', preset: 'today', training: null, data: null };
  const PAL = ['#e8590c', '#1c7ed6', '#2f9e44', '#f08c00', '#ae3ec9', '#0c8599', '#e64980', '#5c940d', '#868e96'];

  BF.views.report = {
    async show() {
      const root = $('#v-report');
      if (!root.dataset.built) {
        root.dataset.built = 1;
        root.append(h('div', { class: 'toolbar' }, h('div', { class: 'seg', id: 'rp-pre' }),
          h('input', { type: 'date', class: 'inp', id: 'rp-d1', style: { width: '150px' }, onchange: () => { R.preset = ''; R.d1 = $('#rp-d1').value; load(); } }), '～',
          h('input', { type: 'date', class: 'inp', id: 'rp-d2', style: { width: '150px' }, onchange: () => { R.preset = ''; R.d2 = $('#rp-d2').value; load(); } }),
          h('label', { class: 'chk', title: '範例資料與練習模式的訂單' }, h('input', { type: 'checkbox', id: 'rp-tr', onchange: (e) => { R.training = e.target.checked; load(); } }), ' 含範例／練習單'),
          h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: exportCsv }, '⬇ 匯出 CSV'), h('button', { class: 'btn', onclick: () => window.print() }, '🖨 列印')),
        h('div', { class: 'scroll', id: 'rp-body' }));
        const seg = $('#rp-pre');
        for (const [v, t] of [['today', '今天'], ['yesterday', '昨天'], ['7', '近 7 天'], ['month', '本月'], ['30', '近 30 天']]) seg.append(h('button', { 'data-v': v, onclick: () => { R.preset = v; load(); } }, t));
      }
      if (R.training === null) R.training = /範例/.test(S.cfg.shop_name || '') || !!S.cfg.training;
      $('#rp-tr').checked = R.training;
      await load();
    },
  };
  function applyPreset() {
    const t = BF.today();
    if (R.preset === 'today') R.d1 = R.d2 = t;
    if (R.preset === 'yesterday') R.d1 = R.d2 = BF.dayAdd(t, -1);
    if (R.preset === '7') { R.d1 = BF.dayAdd(t, -6); R.d2 = t; }
    if (R.preset === '30') { R.d1 = BF.dayAdd(t, -29); R.d2 = t; }
    if (R.preset === 'month') { R.d1 = t.slice(0, 8) + '01'; R.d2 = t; }
  }
  async function load() {
    if (R.preset) applyPreset();
    if (!BF.can('RPT', 2)) { R.d1 = R.d2 = BF.today(); R.preset = 'today'; }
    BF.$$('#rp-pre button').forEach((b) => b.classList.toggle('on', b.dataset.v === R.preset));
    $('#rp-d1').value = R.d1; $('#rp-d2').value = R.d2;
    const body = $('#rp-body');
    try { R.data = await BF.get('report', { d1: R.d1, d2: R.d2, training: R.training ? '1' : '0' }); } catch (e) { body.innerHTML = ''; body.append(h('div', { class: 'empty' }, e.message)); return; }
    const d = R.data, k = d.kpi;
    body.innerHTML = '';
    const kpi = (t, v, sub, cls) => h('div', { class: 'card kpi ' + (cls || '') }, h('div', { class: 'kt' }, t), h('div', { class: 'kv' }, v), sub ? h('div', { class: 'ks' }, sub) : null);
    body.append(h('div', { class: 'kpis' },
      kpi('營業額', BF.money(k.revenue), k.days > 1 ? '日均 ' + BF.money(k.revenue / k.days) : '折扣 ' + BF.money(k.discount)),
      kpi('訂單數', k.orders + ' 張', k.days > 1 ? '日均 ' + (k.orders / k.days).toFixed(1) + ' 張' : '作廢 ' + k.voids + ' 張'),
      kpi('客單價', BF.money(k.avg), '會員訂單 ' + (k.orders ? Math.round(k.member_orders / k.orders * 100) : 0) + '%'),
      kpi('平均出餐', k.avg_wait ? BF.secs(k.avg_wait) : '—', '從出單到全部做好'),
      kpi('預約準時率', k.reservations ? Math.round(k.ontime / k.reservations * 100) + '%' : '—', '預約 ' + k.reservations + ' 張'),
      kpi('未收款', BF.money(k.unpaid_amt), k.unpaid + ' 張', k.unpaid ? 'warnc' : ''),
      kpi('外送平台抽成', BF.money(k.fees), '新會員 ' + k.new_members + ' 位')));
    if (!k.orders) { body.append(h('div', { class: 'empty' }, '這段期間沒有訂單。', !R.training ? h('div', { class: 'hint' }, '範例資料的訂單要勾選「含範例／練習單」才看得到。') : null)); return; }
    const grid = h('div', { class: 'rp-grid' });
    body.append(grid);
    grid.append(h('div', { class: 'card span2' }, h('h3', {}, '⏱ 各時段來客（尖峰：' + (d.peak || '—') + '）'), barChart(fillHours(d.hourly), (r) => r.h + '時', (r) => r.orders, (r) => r.orders + ' 單／' + BF.money(r.revenue), '#e8590c')));
    if (d.daily.length > 1) grid.append(h('div', { class: 'card span2' }, h('h3', {}, '📈 每日營業額'), barChart(d.daily, (r) => r.day.slice(5), (r) => r.revenue, (r) => r.day + '　' + BF.money(r.revenue) + '（' + r.orders + ' 單）', '#1c7ed6')));
    grid.append(h('div', { class: 'card' }, h('h3', {}, '🏆 熱賣品項（份數）'), rankTable(d.top, (r) => [r.name, r.qty + ' 份', BF.money(r.amount)])));
    grid.append(h('div', { class: 'card' }, h('h3', {}, '🔥 各工作站出餐速度'), d.stations.length ? h('table', { class: 'tbl' }, h('tr', {}, h('th', {}, '工作站'), h('th', { class: 'r' }, '出單'), h('th', { class: 'r' }, '平均'), h('th', { class: 'r' }, '最久'), h('th', { class: 'r' }, '列印失敗')),
      d.stations.map((s) => h('tr', {}, h('td', {}, h('i', { class: 'dot', style: { background: s.color } }), s.name), h('td', { class: 'r' }, s.tickets), h('td', { class: 'r' }, BF.secs(s.avg_sec)), h('td', { class: 'r ' + (s.max_sec > 900 ? 'bad' : '') }, BF.secs(s.max_sec)), h('td', { class: 'r ' + (s.fails ? 'bad' : '') }, s.fails)))) : h('p', { class: 'hint' }, '沒有資料'),
    h('h3', {}, '🍳 備餐量（含套餐拆出來的）'), rankTable(d.made.slice(0, 8), (r) => [r.name, r.qty + ' 份', ''])));
    grid.append(h('div', { class: 'card' }, h('h3', {}, '🥡 用餐方式'), shares(d.by_kind)));
    grid.append(h('div', { class: 'card' }, h('h3', {}, '📲 訂單來源'), shares(d.by_source)));
    grid.append(h('div', { class: 'card' }, h('h3', {}, '💳 付款方式'), shares(d.by_pay)));
  }
  function fillHours(rows) {
    if (!rows.length) return rows;
    const lo = Math.min(5, rows[0].h), hi = Math.max(13, rows[rows.length - 1].h);
    const out = [];
    for (let i = lo; i <= hi; i++) out.push(rows.find((r) => r.h === i) || { h: i, orders: 0, revenue: 0 });
    return out;
  }
  function barChart(rows, label, value, tip, color) {
    const W = 900, H = 220, pad = 28, n = rows.length || 1, bw = (W - pad * 2) / n;
    const max = Math.max(1, ...rows.map(value));
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + (H + 30));
    svg.setAttribute('class', 'chart');
    const el = (t, a, txt) => { const e = document.createElementNS(ns, t); for (const k in a) e.setAttribute(k, a[k]); if (txt !== undefined) e.textContent = txt; svg.append(e); return e; };
    for (let g = 0; g <= 4; g++) { const y = pad + (H - pad) * (1 - g / 4); el('line', { x1: pad, x2: W - pad, y1: y, y2: y, stroke: '#eadfcb', 'stroke-width': 1 }); }
    const skip = Math.ceil(n / 16);
    rows.forEach((r, i) => {
      const v = value(r), bh = (H - pad) * (v / max), x = pad + i * bw + bw * 0.15;
      const rect = el('rect', { x, y: H - bh, width: bw * 0.7, height: Math.max(0, bh), rx: 3, fill: color });
      const t = document.createElementNS(ns, 'title'); t.textContent = tip(r); rect.append(t);
      if (v && n <= 16) el('text', { x: x + bw * 0.35, y: H - bh - 4, 'text-anchor': 'middle', 'font-size': 12, fill: '#5c4a33' }, v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v);
      if (i % skip === 0) el('text', { x: x + bw * 0.35, y: H + 18, 'text-anchor': 'middle', 'font-size': 12, fill: '#7a6a55' }, label(r));
    });
    return svg;
  }
  function rankTable(rows, cols) {
    const max = Math.max(1, ...rows.map((r) => r.qty || 0));
    return h('table', { class: 'tbl rank' }, rows.map((r, i) => { const c = cols(r); return h('tr', {}, h('td', { class: 'rk' }, i + 1), h('td', {}, c[0], h('div', { class: 'rbar' }, h('i', { style: { width: Math.round((r.qty / max) * 100) + '%' } }))), h('td', { class: 'r' }, c[1]), h('td', { class: 'r hint' }, c[2])); }));
  }
  function shares(rows) {
    const total = rows.reduce((s, r) => s + r.revenue, 0) || 1;
    const bar = h('div', { class: 'sharebar' }, rows.map((r, i) => h('i', { style: { width: (r.revenue / total * 100) + '%', background: PAL[i % PAL.length] }, title: r.name })));
    return h('div', {}, bar, h('table', { class: 'tbl' }, rows.map((r, i) => h('tr', {}, h('td', {}, h('i', { class: 'dot', style: { background: PAL[i % PAL.length] } }), r.name), h('td', { class: 'r' }, r.orders + ' 單'), h('td', { class: 'r' }, BF.money(r.revenue)), h('td', { class: 'r hint' }, Math.round(r.revenue / total * 100) + '%')))));
  }
  function exportCsv() {
    const d = R.data;
    if (!d) return;
    const rows = [['資料助秘早餐店餐飲系統 營業報表', d.d1 + '～' + d.d2], [], ['營業額', d.kpi.revenue], ['訂單數', d.kpi.orders], ['客單價', d.kpi.avg], ['折扣', d.kpi.discount], ['外送抽成', d.kpi.fees], [],
      ['時段', '訂單數', '營業額'], ...d.hourly.map((r) => [r.h + '時', r.orders, r.revenue]), [], ['品項', '份數', '金額'], ...d.top.map((r) => [r.name, r.qty, r.amount]), [],
      ['用餐方式', '訂單數', '營業額'], ...d.by_kind.map((r) => [r.name, r.orders, r.revenue]), [], ['來源', '訂單數', '營業額'], ...d.by_source.map((r) => [r.name, r.orders, r.revenue]), [],
      ['付款方式', '訂單數', '營業額'], ...d.by_pay.map((r) => [r.name, r.orders, r.revenue]), [], ['日期', '訂單數', '營業額'], ...d.daily.map((r) => [r.day, r.orders, r.revenue])];
    const csv = '﻿' + rows.map((r) => r.map((c) => '"' + String(c ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: '早餐店營業報表_' + d.d1 + '_' + d.d2 + '.csv' });
    document.body.append(a); a.click(); a.remove();
  }
})();
