/* 出單看板（KDS：鐵板、煎台、飲料吧分開看）與叫號取餐螢幕。 */
(function () {
  const BF = window.BF;
  const { $, h, S } = BF;

  // ================================================================ 出單看板
  const K = { station: 0, data: null, seq: -1, timer: null, tick: null, known: new Set(), summary: true };
  BF.views.kds = {
    async show() {
      const root = $('#v-kds');
      if (!root.dataset.built) build(root);
      if (K.station === 0 && S.user.station) {
        const st = S.menu.stations.find((s) => s.name === S.user.station);
        if (st) K.station = st.id;
      }
      K.seq = -1; K.known.clear(); K.first = true;
      renderTabs();
      await poll();
      clearInterval(K.timer); clearInterval(K.tick);
      K.timer = setInterval(poll, 2000);
      K.tick = setInterval(ages, 1000);
    },
    hide() { clearInterval(K.timer); clearInterval(K.tick); },
  };
  function build(root) {
    root.dataset.built = 1;
    root.append(h('div', { class: 'kds-top' }, h('div', { id: 'kds-tabs', class: 'seg' }), h('span', { class: 'spacer' }),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'kds-sum', checked: true, onchange: (e) => { K.summary = e.target.checked; render(); } }), ' 備餐彙總'),
      h('button', { class: 'btn', onclick: () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen()).catch(() => 0) }, '⛶ 全螢幕')),
    h('div', { class: 'kds-body' }, h('div', { id: 'kds-sumbox', class: 'kds-sum' }), h('div', { id: 'kds-grid', class: 'kds-grid' })),
    h('div', { class: 'kds-done' }, h('b', {}, '最近完成（點一下可以叫回）：'), h('span', { id: 'kds-donebox' })));
  }
  function renderTabs() {
    const box = $('#kds-tabs');
    box.innerHTML = '';
    box.append(h('button', { class: K.station === 0 ? 'on' : '', onclick: () => setStation(0) }, '全部'));
    for (const s of S.menu.stations.filter((x) => x.active)) box.append(h('button', { class: K.station === s.id ? 'on' : '', style: { '--c': s.color }, onclick: () => setStation(s.id) }, h('i', { class: 'dot', style: { background: s.color } }), s.name));
  }
  function setStation(id) { K.station = id; K.seq = -1; K.known.clear(); K.first = true; renderTabs(); poll(); }
  async function poll() {
    try {
      const d = await BF.get('kds', { station: K.station, seq: K.seq });
      if (d.same) return;
      K.seq = d.seq;
      const fresh = d.open.filter((t) => !K.known.has(t.id));
      d.open.forEach((t) => K.known.add(t.id));
      if (fresh.length && !K.first) BF.chime('new');
      K.first = false;
      K.data = d;
      render();
    } catch (e) { if (e.status !== 401) $('#kds-grid').innerHTML = '<div class="empty">⚠ ' + BF.esc(e.message) + '</div>'; }
  }
  function render() {
    const d = K.data;
    if (!d) return;
    const grid = $('#kds-grid');
    grid.innerHTML = '';
    if (!d.open.length) grid.append(h('div', { class: 'empty big' }, '目前沒有要做的餐 👍', h('br'), h('small', { class: 'hint' }, '新的出單會自動出現，並發出「叮」一聲')));
    for (const t of d.open) {
      const card = h('div', { class: 'tk' + (t.print_status === 'fail' ? ' pfail' : '') + (t.training ? ' train' : ''), 'data-age': t.age, 'data-id': t.id, title: '點一下＝這一站做好了' },
        h('div', { class: 'tk-head', style: { background: t.color } }, h('b', { class: 'tk-no' }, '#' + t.no), h('span', {}, t.kind + (t.table_no ? ' 桌' + t.table_no : '')), h('span', { class: 'spacer' }), h('span', { class: 'tk-age' }, BF.secs(t.age))),
        h('div', { class: 'tk-sub' }, t.station, t.source !== '櫃台' ? h('span', { class: 'badge info' }, t.source) : null, t.pickup_at ? h('span', { class: 'badge warn' }, '取 ' + t.pickup_at) : null,
          t.training ? h('span', { class: 'badge' }, '練習') : null, t.print_status === 'fail' ? h('span', { class: 'badge bad', title: t.print_error }, '⚠ 未印出') : t.print_status === 'ok' ? h('span', { class: 'badge ok' }, '🖨') : null),
        h('div', { class: 'tk-lines' }, t.lines.map((l) => h('div', { class: 'tl' }, h('div', {}, h('b', {}, l.qty > 1 ? l.qty + '× ' : ''), l.name, l.combo_of ? h('small', { class: 'hint' }, '（' + l.combo_of + '）') : null),
          l.opts ? h('div', { class: 'tl-opt' }, '» ' + l.opts) : null, l.note && !l.combo_of ? h('div', { class: 'tl-note' }, '※ ' + l.note) : null))),
        t.order_note ? h('div', { class: 'tk-note' }, '備註：' + t.order_note) : null,
        h('div', { class: 'tk-foot' }, h('span', { class: 'hint' }, t.created_at + (t.cust_name ? '　' + t.cust_name : '')), h('span', { class: 'spacer' }),
          h('button', { class: 'mini', onclick: (e) => { e.stopPropagation(); BF.api('reprint', { id: t.order_id, station_id: t.station_id }).then(() => BF.toast('已重印', 'ok')).catch(BF.err); } }, '🖨 重印'),
          h('button', { class: 'btn ok sm', onclick: (e) => { e.stopPropagation(); bump(t); } }, '✔ 完成')));
      card.addEventListener('click', () => bump(t));
      grid.append(card);
    }
    const sb = $('#kds-sumbox');
    sb.classList.toggle('hidden', !K.summary || !d.summary.length);
    sb.innerHTML = '';
    sb.append(h('div', { class: 'sum-t' }, '還要做'));
    for (const s of d.summary) sb.append(h('div', { class: 'sum-r' }, h('b', {}, s.qty), h('span', {}, s.name)));
    const db = $('#kds-donebox');
    db.innerHTML = '';
    for (const t of d.done) db.append(h('button', { class: 'chipbtn', onclick: async () => { if (await BF.confirm('把 #' + t.no + '（' + t.station + '）叫回看板重做？', '叫回')) { await BF.api('bump', { id: t.id, undo: true }).catch(BF.err); K.seq = -1; poll(); } } }, '#' + t.no + ' ' + t.station + ' ' + t.bumped_at.slice(0, 5)));
    ages();
  }
  async function bump(t) {
    const card = document.querySelector('.tk[data-id="' + t.id + '"]');
    if (card) card.classList.add('bumping');
    try { await BF.api('bump', { id: t.id }); K.seq = -1; setTimeout(poll, 250); } catch (e) { BF.err(e); if (card) card.classList.remove('bumping'); }
  }
  function ages() {
    for (const c of document.querySelectorAll('#kds-grid .tk')) {
      const a = (+c.dataset.age || 0) + 1;
      c.dataset.age = a;
      const el = c.querySelector('.tk-age');
      if (el) el.textContent = BF.secs(a);
      c.classList.toggle('late', a >= 600);
      c.classList.toggle('slow', a >= 300 && a < 600);
    }
  }

  // ================================================================ 叫號取餐
  const B = { seq: -1, timer: null, readySet: null, queue: [], playing: false };
  BF.views.board = {
    async show() {
      const root = $('#v-board');
      if (!root.dataset.built) {
        root.dataset.built = 1;
        root.append(h('div', { class: 'board' },
          h('div', { class: 'bcol making' }, h('div', { class: 'bt' }, '🍳 製作中'), h('div', { id: 'b-making', class: 'bnums' })),
          h('div', { class: 'bcol ready' }, h('div', { class: 'bt' }, '✅ 請取餐'), h('div', { id: 'b-ready', class: 'bnums' }))),
        h('div', { class: 'board-foot' }, h('span', { id: 'b-shop' }), h('span', { class: 'spacer' }),
          h('span', { class: 'hint' }, '點「請取餐」的號碼：再叫一次／已取餐'),
          h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'b-voice', checked: true }), ' 真人語音叫號'),
          h('button', { class: 'btn', onclick: () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen()).catch(() => 0) }, '⛶ 全螢幕')));
      }
      $('#b-voice').checked = !!S.cfg.call_voice;
      B.seq = -1; B.readySet = null;
      await pollBoard();
      clearInterval(B.timer);
      B.timer = setInterval(pollBoard, 2000);
    },
    hide() { clearInterval(B.timer); },
  };
  async function pollBoard() {
    let d;
    try { d = await BF.get('board', { seq: B.seq }); } catch (e) { return; }
    if (d.same) return;
    B.seq = d.seq;
    $('#b-shop').textContent = d.shop || '';
    const mk = $('#b-making'), rd = $('#b-ready');
    mk.innerHTML = ''; rd.innerHTML = '';
    for (const o of d.making) mk.append(h('div', { class: 'bn' }, o.no));
    const now = new Set(d.ready.map((o) => o.no));
    for (const o of d.ready) {
      const isNew = B.readySet && !B.readySet.has(o.no);
      rd.append(h('div', { class: 'bn' + (isNew ? ' flash' : ''), title: o.name || '', onclick: (e) => readyMenu(e.currentTarget, o) }, o.no, o.name ? h('small', {}, o.name) : null));
      if (isNew) call(o.no);
    }
    B.readySet = now;
  }
  async function readyMenu(anchor, o) {
    BF.menu(anchor, [['📣 再叫一次 ' + o.no + ' 號', () => call(o.no)], ['✅ 已取餐（從螢幕移除）', async () => {
      const list = await BF.get('orders', { status: 'ready', q: String(o.no) }).catch(() => []);
      const ord = list.find((x) => x.no === o.no);
      if (ord) { if (!ord.paid && !(await BF.confirm('#' + o.no + ' 還沒付款（' + BF.money(ord.total) + '），確定已取餐？可以先到「今日訂單」結帳。', '仍然取餐'))) return; await BF.api('set_status', { id: ord.id, status: 'done' }).catch(BF.err); }
      B.seq = -1; pollBoard();
    }]]);
  }

  // 叫號語音：用真人錄音片段組合「來賓 二十三 號，餐點好了，請取餐」（沒有錄音檔就只響提示音）
  function digitsOf(n) {
    const out = [];
    const b = Math.floor(n / 100), t = Math.floor((n % 100) / 10), u = n % 10;
    if (b) out.push('d' + b, 'd100');
    if (t) { if (!(t === 1 && !b)) out.push('d' + t); out.push('d10'); } else if (b && u) out.push('d0');
    if (u || (!b && !t)) out.push('d' + u);
    return out;
  }
  BF.callDigits = digitsOf;
  function call(no) {
    B.queue.push(no);
    if (!B.playing) playQueue();
  }
  BF.callNumber = call;
  async function playQueue() {
    B.playing = true;
    while (B.queue.length) {
      const no = B.queue.shift();
      BF.chime('call');
      await new Promise((r) => setTimeout(r, 700));
      const voice = $('#b-voice') ? $('#b-voice').checked : S.cfg.call_voice;
      if (voice) for (const k of ['call-pre', ...digitsOf(no), 'call-post']) await playClip('assets/voice/call/' + k + '.mp3');
      await new Promise((r) => setTimeout(r, 500));
    }
    B.playing = false;
  }
  function playClip(src) {
    return new Promise((res) => {
      const a = new Audio(src);
      let done = false;
      const fin = () => { if (!done) { done = true; res(); } };
      a.onended = fin; a.onerror = fin;
      a.play().catch(fin);
      setTimeout(fin, 4000);
    });
  }
})();
