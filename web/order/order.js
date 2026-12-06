/* 顧客線上預點頁：看菜單 → 選口味 → 選取餐時段 → 送出 → 看製作進度（可取餐會提醒）。
   只用 pub_ 開頭的 API；價格以店家電腦計算為準。 */
(function () {
  const $ = (s, el) => (el || document).querySelector(s);
  // append(…, 條件 ? 元素 : null)：略過 null，不要變成「null」文字
  const _append = Element.prototype.append;
  Element.prototype.append = function (...kids) { return _append.apply(this, kids.filter((k) => k !== null && k !== undefined && k !== false)); };
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(3)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
    return el;
  };
  const money = (n) => '$' + Math.round(n || 0).toLocaleString('en-US');
  async function api(name, body, q) {
    if (window.BF_PUB) return window.BF_PUB(name, body, q);      // 線上版：同一台裝置的本機資料
    let r;
    try {
      r = await fetch('/api/' + name + (q ? '?' + new URLSearchParams(q) : ''), body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    } catch (e) { throw new Error('網路不穩，請稍後再試'); }
    const j = await r.json().catch(() => null);
    if (!j || j.ok === false) throw new Error((j && j.error) || '店家暫時無法接單（' + r.status + '）');
    return j.data;
  }
  const toast = (m) => { const t = $('#toast'); t.textContent = m; t.className = 'show'; clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = ''), 3000); };

  const S = { info: null, menu: null, items: {}, groups: {}, cart: [], cat: null, t0: Date.now() };
  const MY = 'bf_my_orders', ME = 'bf_me';
  const myOrders = () => { try { return JSON.parse(localStorage.getItem(MY) || '[]'); } catch (e) { return []; } };
  const saveMy = (list) => localStorage.setItem(MY, JSON.stringify(list.slice(0, 10)));

  // ------------------------------------------------------------ 彈出面板
  function sheet(content, onClose) {
    const sh = $('#sheet'), body = $('.sheet-body', sh);
    body.innerHTML = '';
    body.append(content);
    sh.hidden = false;
    document.body.classList.add('noscroll');
    const close = () => { sh.hidden = true; document.body.classList.remove('noscroll'); if (onClose) onClose(); };
    $('.x', sh).onclick = close;
    sh.onclick = (e) => { if (e.target === sh) close(); };
    return close;
  }

  // ------------------------------------------------------------ 菜單
  function render() {
    const cats = $('#cats'), list = $('#list');
    cats.innerHTML = ''; list.innerHTML = '';
    const byCat = {};
    for (const it of S.menu.items) (byCat[it.cat_id] = byCat[it.cat_id] || []).push(it);
    const shown = S.menu.categories.filter((c) => byCat[c.id]);
    for (const c of shown) {
      cats.append(h('button', { onclick: (e) => { $('#c' + c.id).scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, c.name));
      list.append(h('h2', { id: 'c' + c.id }, c.name));
      for (const it of byCat[c.id]) {
        list.append(h('div', { class: 'it' + (it.sold_out ? ' out' : ''), onclick: () => !it.sold_out && pick(it) },
          h('span', { class: 'ic' }, it.icon || '🍽'),
          h('div', { class: 'nm' }, h('b', {}, it.name), it.combo && it.combo.length ? h('small', {}, it.combo.map((s) => s.label).join('＋')) : null),
          h('span', { class: 'pr' }, it.sold_out ? '今日售完' : money(it.price)),
          it.sold_out ? null : h('span', { class: 'add' }, '＋')));
      }
    }
    if (!shown.length) list.append(h('p', { class: 'loading' }, '目前沒有開放線上點餐的品項'));
  }

  // 選口味（一個品項的選項群組）
  function optBlock(item, chosen) {
    return item.optgroups.map((gid) => S.groups[gid]).filter(Boolean).map((g) => {
      const box = h('div', { class: 'og' }, h('div', { class: 'og-h' }, g.name, g.required ? h('em', {}, '必選') : g.multi ? h('small', {}, '可複選') : null));
      const row = h('div', { class: 'chips' });
      for (const o of g.options) {
        const b = h('button', { class: 'chip' }, o.name + (o.price ? ' +' + o.price : ''));
        const on = () => chosen.some((c) => c.g === g.id && c.o === o.name);
        const paint = () => b.classList.toggle('on', on());
        b.onclick = () => {
          if (on()) chosen.splice(chosen.findIndex((c) => c.g === g.id && c.o === o.name), 1);
          else { if (!g.multi) for (let i = chosen.length - 1; i >= 0; i--) if (chosen[i].g === g.id) chosen.splice(i, 1); chosen.push({ g: g.id, o: o.name }); }
          row.querySelectorAll('.chip').forEach((x) => x._paint && x._paint());
          box.dispatchEvent(new Event('change', { bubbles: true }));
        };
        b._paint = paint; paint();
        row.append(b);
      }
      box.append(row);
      return box;
    });
  }
  const optAdd = (chosen) => chosen.reduce((s, c) => s + ((S.groups[c.g].options.find((o) => o.name === c.o) || {}).price || 0), 0);
  const optText = (chosen) => chosen.map((c) => c.o).join('、');
  function missing(item, chosen) {
    for (const gid of item.optgroups) { const g = S.groups[gid]; if (g && g.required && !chosen.some((c) => c.g === gid)) return g.name; }
    return '';
  }

  function pick(item) {
    const line = { item_id: item.id, qty: 1, opts: [], combo: (item.combo || []).map(() => null), note: '' };
    const body = h('div', { class: 'pick' });
    const priceEl = h('b', {});
    const qtyEl = h('span', { class: 'q' }, '1');
    const calc = () => {
      let u = item.price + optAdd(line.opts);
      (item.combo || []).forEach((slot, i) => { const p = line.combo[i]; if (p) { const ch = slot.choices.find((c) => c.item_id === p.item_id); u += (ch ? ch.add : 0) + optAdd(p.opts); } });
      line.unit = u;
      priceEl.textContent = money(u * line.qty);
    };
    body.append(h('div', { class: 'pick-h' }, h('span', { class: 'ic big' }, item.icon || '🍽'), h('div', {}, h('h3', {}, item.name), h('small', {}, money(item.price)))));
    (item.combo || []).forEach((slot, i) => {
      const sub = h('div', { class: 'sub' });
      const box = h('div', { class: 'og' }, h('div', { class: 'og-h' }, slot.label, h('em', {}, '必選')));
      const row = h('div', { class: 'chips' });
      for (const ch of slot.choices) {
        const it = S.items[ch.item_id];
        if (!it) continue;
        const b = h('button', { class: 'chip' + (it.sold_out ? ' dis' : '') }, it.name + (ch.add ? ' +' + ch.add : '') + (it.sold_out ? '（售完）' : ''));
        b.onclick = () => {
          if (it.sold_out) return;
          line.combo[i] = { item_id: it.id, opts: [] };
          row.querySelectorAll('.chip').forEach((x) => x.classList.remove('on')); b.classList.add('on');
          sub.innerHTML = ''; sub.append(...optBlock(it, line.combo[i].opts));
          calc();
        };
        row.append(b);
      }
      box.append(row, sub);
      body.append(box);
    });
    body.append(...optBlock(item, line.opts));
    const note = h('input', { class: 'inp', placeholder: '備註（例如：醬少一點）', maxlength: 40 });
    body.append(note);
    body.addEventListener('change', calc);
    const dec = h('button', { class: 'round', onclick: () => { line.qty = Math.max(1, line.qty - 1); qtyEl.textContent = line.qty; calc(); } }, '－');
    const inc = h('button', { class: 'round', onclick: () => { line.qty = Math.min(20, line.qty + 1); qtyEl.textContent = line.qty; calc(); } }, '＋');
    const add = h('button', { class: 'primary wide' }, '加入　', priceEl);
    body.append(h('div', { class: 'pick-f' }, dec, qtyEl, inc, add));
    calc();
    const close = sheet(body);
    add.onclick = () => {
      let m = missing(item, line.opts);
      if (m) return toast('請選擇「' + m + '」');
      for (let i = 0; i < (item.combo || []).length; i++) {
        const p = line.combo[i];
        if (!p) return toast('請選擇套餐的「' + item.combo[i].label + '」');
        m = missing(S.items[p.item_id], p.opts);
        if (m) return toast(S.items[p.item_id].name + '：請選擇「' + m + '」');
      }
      line.note = note.value.trim();
      const parts = [optText(line.opts)].concat((item.combo || []).map((s, i) => { const p = line.combo[i]; const t = optText(p.opts); return S.items[p.item_id].name + (t ? '（' + t + '）' : ''); })).filter(Boolean);
      S.cart.push(Object.assign(line, { name: item.name, desc: parts.join('／') + (line.note ? '／' + line.note : '') }));
      if (!item.combo || !item.combo.length) delete line.combo;
      close(); bar(); toast('已加入：' + item.name);
    };
  }

  // ------------------------------------------------------------ 購物車與送出
  function bar() {
    const n = S.cart.reduce((s, l) => s + l.qty, 0);
    $('#bar').hidden = !n;
    $('#cnt').textContent = n;
    $('#sum').textContent = money(S.cart.reduce((s, l) => s + l.unit * l.qty, 0));
  }

  function cartList(root) {
    root.innerHTML = '';
    if (!S.cart.length) root.append(h('p', { class: 'hint' }, '還沒有點餐'));
    S.cart.forEach((l, i) => root.append(h('div', { class: 'cl' },
      h('div', { class: 'nm' }, h('b', {}, l.name + (l.qty > 1 ? ' ×' + l.qty : '')), l.desc ? h('small', {}, l.desc) : null),
      h('span', { class: 'pr' }, money(l.unit * l.qty)),
      h('button', { class: 'del', 'aria-label': '刪除', onclick: () => { S.cart.splice(i, 1); bar(); cartList(root); if (!S.cart.length) $('#sheet .x').click(); } }, '✕'))));
  }

  async function checkout() {
    if (!S.info.online) return toast('店家目前暫停線上點餐');
    const body = h('div', { class: 'co' });
    const cl = h('div', {});
    cartList(cl);
    const total = h('div', { class: 'tot' }, '合計 ', h('b', {}, money(S.cart.reduce((s, l) => s + l.unit * l.qty, 0))), h('small', {}, '（到店付款，金額以店家為準）'));
    const slotBox = h('div', { class: 'chips slots' }, h('span', { class: 'hint' }, '時段載入中…'));
    let slot = '';
    const me = (() => { try { return JSON.parse(localStorage.getItem(ME) || '{}'); } catch (e) { return {}; } })();
    const name = h('input', { class: 'inp', placeholder: '稱呼（例如：王小姐）', maxlength: 20, value: me.name || '' });
    const phone = h('input', { class: 'inp', placeholder: '手機（必填：取餐聯絡、累積點數）', inputmode: 'tel', maxlength: 15, value: me.phone || '' });
    const note = h('input', { class: 'inp', placeholder: '整張單備註（可不填）', maxlength: 60 });
    const send = h('button', { class: 'primary wide' }, '確認送出');
    // 會員規則（遊戲規則）＋到店取餐付款承諾：勾選才能送出
    const agree = h('input', { type: 'checkbox', id: 'agree' });
    const rulesLink = h('a', { href: '#', onclick: (e) => { e.preventDefault(); showRules(); } }, '會員規則');
    const trap = h('input', { class: 'trap', name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });   // 機器人才會填
    body.append(h('h3', {}, '🧾 我的點餐'), cl, total, h('h3', {}, '⏰ 取餐時間'), slotBox, h('h3', {}, '🙋 取餐人'), name, phone, note, trap,
      S.info.pay_note ? h('p', { class: 'hint' }, S.info.pay_note) : null,
      S.info.new_max ? h('p', { class: 'hint' }, '第一次線上預點上限 ' + money(S.info.new_max) + '，店家確認後才開始製作（可能會打電話確認）。') : null,
      h('label', { class: 'agree' }, agree, h('span', {}, '我會在選定的時段到店取餐並付款，並同意本店的 ', rulesLink, '（棄單累計會停止線上預點）。')), send);
    sheet(body);
    try {
      const slots = await api('pub_slots');
      slotBox.innerHTML = '';
      if (!slots.length) slotBox.append(h('p', { class: 'hint' }, '今天的預點時段已經結束，歡迎直接到店點餐'));
      for (const s of slots) {
        const b = h('button', { class: 'chip' + (s.available ? '' : ' dis') }, s.label.split('～')[0] + (s.available ? '' : ' 額滿'));
        b.onclick = () => { if (!s.available) return toast('這個時段已經額滿，請選其他時間'); slot = s.start; slotBox.querySelectorAll('.chip').forEach((x) => x.classList.remove('on')); b.classList.add('on'); };
        slotBox.append(b);
      }
    } catch (e) { slotBox.innerHTML = ''; slotBox.append(h('p', { class: 'hint bad' }, e.message)); }
    send.onclick = async () => {
      if (!S.cart.length) return toast('還沒有點餐');
      if (!slot) return toast('請選擇取餐時間');
      if (!name.value.trim()) return toast('請輸入稱呼，取餐時方便確認');
      const ph = phone.value.replace(/\D/g, '');
      if (!/^09\d{8}$/.test(ph)) return toast('請輸入手機號碼（09 開頭共 10 碼），取餐聯絡與累積點數用');
      if (!agree.checked) { showRules(agree); return; }
      send.disabled = true; send.textContent = '送出中…';
      try {
        const lines = S.cart.map((l) => ({ item_id: l.item_id, qty: l.qty, opts: l.opts, note: l.note, combo: l.combo }));
        const r = await api('pub_order', { lines, slot, name: name.value.trim(), phone: ph, note: note.value.trim(), agree: true, website: trap.value, ms: Date.now() - S.t0 });
        localStorage.setItem(ME, JSON.stringify({ name: name.value.trim(), phone: ph }));
        saveMy([{ t: r.token, no: r.no, at: r.pickup_at, day: new Date().toDateString() }].concat(myOrders()));
        myBadge();
        S.cart = []; bar();
        $('#sheet .x').click();
        await status(r.token);
        if (r.confirm) toast('已送出！店家確認後就會開始製作');
      } catch (e) { toast(e.message); send.disabled = false; send.textContent = '確認送出'; }
    };
  }

  // ------------------------------------------------------------ 訂單進度
  const STEP = { pending: 0, scheduled: 1, making: 2, ready: 3, done: 4, void: -1 };
  let poll = null;
  async function status(token) {
    clearInterval(poll);
    const body = h('div', { class: 'st' });
    const close = sheet(body, () => clearInterval(poll));
    let lastStatus = null;
    const draw = async () => {
      let o;
      try { o = await api('pub_status', null, { t: token }); } catch (e) { body.innerHTML = ''; body.append(h('p', { class: 'hint bad' }, e.message)); return; }
      if (lastStatus && lastStatus !== 'ready' && o.status === 'ready') { try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch (e) { /* 不支援 */ } }
      lastStatus = o.status;
      const k = STEP[o.status];
      body.innerHTML = '';
      body.append(h('div', { class: 'num' + (o.status === 'ready' ? ' ready' : '') }, h('small', {}, '取餐號碼'), h('b', {}, o.no)),
        h('p', { class: 'stn' }, o.status === 'ready' ? '✅ 餐點好了，請到櫃台取餐！' : o.status === 'void' ? '❌ 這張單已取消，有問題請打電話給店家' : o.status_name + (o.pickup_at ? '・預計 ' + o.pickup_at + ' 取餐' : '')),
        k >= 0 ? h('ol', { class: 'steps' }, ['店家確認', '已排程', '製作中', '可取餐', '已取餐'].map((t, i) => h('li', { class: i <= k ? 'on' : '' }, t))) : null,
        h('div', { class: 'cl-wrap' }, o.lines.map((l) => h('div', { class: 'cl' + (l.child ? ' child' : '') }, h('div', { class: 'nm' }, h('b', {}, (l.child ? '└ ' : '') + l.name + (l.qty > 1 ? ' ×' + l.qty : '')), l.opts ? h('small', {}, l.opts) : null), l.child ? null : h('span', { class: 'pr' }, money(l.amount))))),
        h('div', { class: 'tot' }, '合計 ', h('b', {}, money(o.total)), h('small', {}, o.paid ? '已付款' : '到店付款')),
        S.info.phone ? h('a', { class: 'btn wide', href: 'tel:' + S.info.phone }, '📞 打電話給店家 ' + S.info.phone) : null);
      if (o.status === 'done' || o.status === 'void') clearInterval(poll);
    };
    await draw();
    poll = setInterval(draw, 8000);
    return close;
  }

  // 「我的訂單」按鈕上顯示今天訂了幾張；有餐點好了就變綠色提醒
  const todayMine = () => myOrders().filter((x) => x.day === new Date().toDateString());
  let badgeTimer = null, lastMine = [];
  async function myBadge() {
    const list = todayMine(), btn = $('#my');
    lastMine = list;
    btn.hidden = !list.length;
    if (!list.length) return;
    btn.innerHTML = '';
    btn.append('我的訂單 ', h('span', { class: 'badge' }, String(list.length)));
    let ready = 0;
    await Promise.all(list.map(async (x) => {
      try { const o = await api('pub_status', null, { t: x.t }); x.status = o.status; if (o.status === 'ready') ready++; } catch (e) { /* 查不到就略過 */ }
    }));
    btn.classList.toggle('ready', ready > 0);
    if (ready) btn.lastChild.textContent = ready + ' 可取餐';
    clearTimeout(badgeTimer);
    if (list.some((x) => x.status !== 'done' && x.status !== 'void')) badgeTimer = setTimeout(myBadge, 20000);
  }

  // 會員規則：可以單獨看；從送出按鈕打開時，按「我同意」會幫忙勾選
  function showRules(box) {
    const R = S.info.rules || { lines: [] };
    const wrap = h('div', { class: 'rules' }, h('h3', {}, '📜 ' + (R.shop || '') + ' 會員規則'), h('ol', {}, R.lines.map((t) => h('li', {}, t))));
    const prev = $('#sheet').hidden ? null : $('.sheet-body').firstChild;
    const back = () => { if (prev) { const b = $('.sheet-body'); b.innerHTML = ''; b.append(prev); } else $('#sheet .x').click(); };
    wrap.append(h('button', { class: 'primary wide', onclick: () => { if (box) box.checked = true; back(); } }, box ? '我同意，回到訂單' : '我知道了'));
    if (prev) { const b = $('.sheet-body'); b.innerHTML = ''; b.append(wrap); b.parentNode.scrollTop = 0; } else sheet(wrap);
  }

  function mine() {
    const list = lastMine.length ? lastMine : todayMine();
    const body = h('div', {}, h('h3', {}, '我今天的訂單（' + list.length + ' 張）'));
    if (!list.length) body.append(h('p', { class: 'hint' }, '今天還沒有訂單'));
    const NAME = { pending: '等店家確認', scheduled: '已排程', making: '製作中', ready: '✅ 可取餐', done: '已取餐', void: '已取消' };
    for (const x of list) body.append(h('button', { class: 'btn wide' + (x.status === 'ready' ? ' ready' : ''), onclick: () => status(x.t) }, '#' + x.no + '　取餐 ' + (x.at || '') + (x.status ? '　' + (NAME[x.status] || '') : '')));
    sheet(body);
  }

  // ------------------------------------------------------------ 開始
  async function boot() {
    try {
      const [info, menu] = await Promise.all([api('pub_info'), api('pub_menu')]);
      S.info = info; S.menu = menu;
      for (const it of menu.items) S.items[it.id] = it;
      for (const g of menu.optgroups) S.groups[g.id] = g;
      document.title = info.shop + '｜線上預點自取';
      $('#shop').textContent = info.shop;
      $('#sub').textContent = '營業 ' + info.open_time + '～' + info.close_time + (info.min_advance ? '・最快 ' + info.min_advance + ' 分鐘後取餐' : '');
      if (!info.online) { const c = $('#closed'); c.hidden = false; c.textContent = '店家目前暫停線上點餐，菜單僅供參考，歡迎直接到店或來電。'; }
      else if (info.web) { const c = $('#closed'); c.hidden = false; c.textContent = '線上版試用：這個點餐頁只連到「這台裝置」瀏覽器裡的店家資料（送出的訂單會出現在同一台裝置的櫃台與出單看板）。要讓客人用自己的手機掃碼預點，請使用電腦版。'; }
      render();
    } catch (e) {
      $('#list').innerHTML = '';
      $('#list').append(h('p', { class: 'loading bad' }, e.message), h('button', { class: 'btn wide', onclick: () => location.reload() }, '重新整理'));
    }
    $('#my').onclick = mine;
    myBadge();
    $('#goBtn').onclick = checkout;
    $('#cartBtn').onclick = () => { const r = h('div', {}); cartList(r); sheet(h('div', {}, h('h3', {}, '🧾 我的點餐'), r, h('button', { class: 'primary wide', onclick: checkout }, '選時段送出 ›'))); };
    const t = new URLSearchParams(location.search).get('t');
    if (t) status(t);
  }
  boot();
})();
