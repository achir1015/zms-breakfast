/* 熟客會員：查詢、分群（常客、沉睡、新客）、點數、常點品項、消費紀錄。 */
(function () {
  const BF = window.BF;
  const { $, h, S } = BF;
  const M = { q: '', sort: 'recent', segment: '' };

  BF.views.members = {
    async show() {
      const root = $('#v-members');
      if (!root.dataset.built) {
        root.dataset.built = 1;
        root.append(h('div', { class: 'toolbar' },
          h('input', { class: 'inp', placeholder: '🔍 手機或稱呼', style: { width: '200px' }, oninput: (e) => { M.q = e.target.value.trim(); clearTimeout(M.t); M.t = setTimeout(load, 300); } }),
          h('div', { class: 'seg', id: 'm-seg' }),
          BF.sel([['recent', '依最近來店'], ['visits', '依來店次數'], ['spent', '依消費金額'], ['points', '依點數']], M.sort, { style: { width: '150px' }, onchange: (e) => { M.sort = e.target.value; load(); } }),
          h('span', { class: 'spacer' }), h('span', { id: 'm-sum', class: 'hint' }),
          BF.can('MBR', 2) ? h('button', { class: 'btn primary', onclick: () => edit({}) }, '＋ 新增會員') : null),
        h('div', { class: 'hint', style: { padding: '0 14px 6px' } }, '💡 熟客回購：櫃台輸入手機就會帶出「常點」和「再來一份上次的」；沉睡會員可以打電話或傳訊息邀請回來（點數加倍等）。'),
        h('div', { class: 'scroll' }, h('table', { class: 'tbl', id: 'm-tbl' })));
        const seg = $('#m-seg');
        for (const [v, t] of [['', '全部'], ['regular', '⭐ 常客（8 次以上）'], ['sleeping', '😴 沉睡（14 天沒來）'], ['new', '🆕 本週新會員'], ['risk', '⚠ 棄單／停權']]) seg.append(h('button', { 'data-v': v, onclick: () => { M.segment = v; load(); } }, t));
      }
      await load();
    },
  };
  async function load() {
    BF.$$('#m-seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === M.segment));
    let rows = [];
    try { rows = await BF.get('members', M); } catch (e) { return BF.err(e); }
    const t = $('#m-tbl');
    t.innerHTML = '';
    t.append(h('tr', {}, ['手機', '稱呼', '點數', '來店', '累計消費', '最近來店', '備註'].map((x, i) => h('th', { class: [2, 3, 4].includes(i) ? 'r' : '' }, x))));
    for (const m of rows) t.append(h('tr', { class: 'click', onclick: () => detail(m.id) }, h('td', {}, m.phone, m.demo ? h('span', { class: 'badge' }, '範例') : null,
        m.blocked ? h('span', { class: 'badge bad', title: m.block_note }, '⛔ 停權') : m.no_show ? h('span', { class: 'badge warn' }, '棄單 ' + m.no_show) : null,
        !m.rules_at && !m.demo ? h('span', { class: 'badge', title: '還沒確認會員規則' }, '未確認規則') : null), h('td', {}, m.name),
      h('td', { class: 'r' }, m.points), h('td', { class: 'r' }, m.visits), h('td', { class: 'r' }, BF.money(m.spent)), h('td', {}, m.last_visit), h('td', { class: 'hint' }, m.note)));
    if (!rows.length) t.append(h('tr', {}, h('td', { colspan: 7, class: 'hint', style: { textAlign: 'center', padding: '30px' } }, '沒有會員資料。櫃台點餐時輸入客人手機就會自動加入。')));
    $('#m-sum').textContent = rows.length + ' 位';
  }
  async function detail(id) {
    let m;
    try { m = await BF.get('member', { id }); } catch (e) { return BF.err(e); }
    const body = h('div', {},
      h('div', { class: 'row' }, h('span', { class: 'badge ok big' }, m.points + ' 點'), h('span', {}, '來店 ' + m.visits + ' 次'), h('span', {}, '累計 ' + BF.money(m.spent)),
        h('span', { class: 'hint' }, '加入 ' + m.created_at + '　最近 ' + (m.last_visit || '—'))),
      m.note ? h('p', {}, '📝 ' + m.note) : null,
      h('div', { class: 'row' }, m.rules_at ? h('span', { class: 'badge ok' }, '✔ 已同意會員規則 ' + m.rules_at + '（' + (m.rules_by === 'online' ? '顧客線上勾選' : '櫃台 ' + m.rules_by) + '）') : h('span', { class: 'badge warn' }, '尚未確認會員規則'),
        m.no_show ? h('span', { class: 'badge warn' }, '線上預點棄單 ' + m.no_show + ' 次') : null,
        m.blocked ? h('span', { class: 'badge bad' }, '⛔ 已停止線上預點：' + (m.block_note || '')) : null),
      h('h4', {}, '常點品項'), h('div', { class: 'row' }, m.favorites.length ? m.favorites.map((f) => h('span', { class: 'badge' }, f.name + (f.opts ? '（' + f.opts + '）' : '') + ' ×' + f.qty)) : h('span', { class: 'hint' }, '還沒有紀錄')),
      h('h4', {}, '最近消費'), h('table', { class: 'tbl' }, m.recent.map((o) => h('tr', { class: 'click', onclick: () => BF.Orders.detail(o.id) }, h('td', {}, o.day), h('td', {}, '#' + o.no), h('td', {}, o.summary), h('td', { class: 'r' }, BF.money(o.total))))),
      h('h4', {}, '點數紀錄'), h('table', { class: 'tbl' }, m.points_log.map((p) => h('tr', {}, h('td', {}, p.at), h('td', {}, p.reason), h('td', { class: 'r ' + (p.delta > 0 ? 'ok' : 'bad') }, (p.delta > 0 ? '+' : '') + p.delta)))));
    const btns = [{ label: '關閉', value: null }];
    if (BF.can('MBR', 2)) {
      btns.unshift({ label: '刪除', danger: true, onClick: async () => { if (!(await BF.confirm('確定刪除會員 ' + m.phone + '？', '刪除', true))) return false; await BF.api('member_delete', { id: m.id }); load(); return true; } },
        { label: '± 調整點數', onClick: async () => { const v = await BF.prompt('調整點數（加點填正數、扣點填負數）', '', '點數'); if (!v) return false; const r = await BF.prompt('原因', '活動贈點', '原因'); await BF.api('member_points', { id: m.id, delta: parseInt(v, 10), reason: r || '手動調整' }); BF.toast('已調整', 'ok'); load(); return true; } },
        { label: '✎ 修改', onClick: async () => { await edit(m); return true; } },
        m.blocked ? { label: '✅ 恢復線上預點', onClick: async () => { const reset = await BF.confirm('恢復 ' + m.phone + ' 的線上預點？要順便把棄單次數歸零嗎？', '恢復並歸零'); await BF.api('member_block', { id: m.id, blocked: 0, reset: reset ? 1 : 0 }); BF.toast('已恢復', 'ok'); load(); return true; } }
          : { label: '⛔ 停止線上預點', onClick: async () => { const r = await BF.prompt('停止 ' + m.phone + ' 線上預點', m.no_show ? '棄單 ' + m.no_show + ' 次' : '', '原因（顧客問起時可以說明）'); if (!r) return false; await BF.api('member_block', { id: m.id, blocked: 1, note: r }); BF.toast('已停止線上預點', 'ok'); load(); return true; } });
    }
    BF.dialog({ title: '💛 ' + (m.name || '會員') + '　' + m.phone, width: '720px', body, buttons: btns });
  }
  async function edit(m) {
    const phone = BF.inp(m.phone || '', { inputmode: 'numeric', placeholder: '0912345678' }), name = BF.inp(m.name || ''), note = BF.inp(m.note || '', { placeholder: '例：奶茶去冰、不吃辣、對花生過敏' });
    await BF.dialog({ title: m.id ? '修改會員' : '新增會員', body: h('div', {}, BF.field('手機', phone), BF.field('稱呼', name), BF.field('備註（習慣、過敏）', note, '櫃台輸入手機時會提醒')),
      buttons: [{ label: '取消', value: null }, { label: '儲存', primary: true, onClick: async () => {
        let agree = 0;
        if (!m.id) {   // 新會員：先給顧客看會員規則並同意
          if (!/^09\d{8}$/.test(phone.value.replace(/\D/g, ''))) { BF.toast('手機號碼要 09 開頭 10 碼', 'err'); return false; }
          if (!(await BF.rulesDialog(await BF.get('rules')))) return false;
          agree = 1;
        }
        await BF.api('member_save', { id: m.id, phone: phone.value, name: name.value, note: note.value, agree }); BF.toast('已儲存', 'ok'); load();
      } }] });
  }
})();
