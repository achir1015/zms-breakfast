/* 櫃台點餐收銀：分類、品項大按鈕、套餐組合鍵、加料、會員、快速結帳。 */
(function () {
  const BF = window.BF;
  const { $, h, S } = BF;
  const P = (BF.POS = { cat: null, cart: [], kind: '外帶', table: '', pickup: '', platform: '', member: null, note: '', discount: 0, points: 0 });
  let root, built = false;

  BF.views.pos = {
    async show() {
      if (!built) build();
      await BF.loadMenu();
      if (!P.cat || !S.menu.categories.find((c) => c.id === P.cat)) P.cat = (S.menu.categories[0] || {}).id;
      renderCats(); renderItems(); renderCart();
      document.addEventListener('keydown', onKey);
    },
    hide() { document.removeEventListener('keydown', onKey); },
  };
  BF.on('changed', () => { if (S.view === 'pos') BF.loadMenu().then(renderItems).catch(() => 0); });

  function build() {
    built = true;
    root = $('#v-pos');
    root.append(
      h('div', { class: 'pos-left' },
        h('div', { id: 'pos-cats', class: 'pos-cats' }),
        h('div', { id: 'pos-items', class: 'pos-items' })),
      h('div', { class: 'pos-right', id: 'pos-right' },
        h('div', { class: 'seg', id: 'pos-kind' }),
        h('div', { id: 'pos-kind-extra', class: 'pos-extra' }),
        h('div', { class: 'pos-member', id: 'pos-member' }),
        h('div', { class: 'pos-cart', id: 'pos-cart' }),
        h('div', { class: 'pos-sum', id: 'pos-sum' }),
        h('div', { class: 'pos-acts' },
          h('button', { class: 'btn', id: 'pos-clear', onclick: clearCart, title: '清除這張單（Esc）' }, '🗑 清除'),
          h('button', { class: 'btn info big', id: 'pos-send', onclick: () => submit(false), title: '先出單，取餐時再結帳' }, '📤 送單'),
          h('button', { class: 'btn primary big', id: 'pos-pay', onclick: () => submit(true), title: '結帳並出單（Enter）' }, '💰 結帳'))));
    renderKind();
  }

  // ---------------------------------------------------------------- 分類與品項
  function renderCats() {
    const box = $('#pos-cats');
    box.innerHTML = '';
    for (const c of S.menu.categories) {
      box.append(h('button', { class: 'cat' + (c.id === P.cat ? ' on' : ''), style: { '--c': c.color }, onclick: () => { P.cat = c.id; renderCats(); renderItems(); } }, c.name));
    }
    if (!S.menu.categories.length) box.append(h('div', { class: 'hint', style: { padding: '10px' } }, '還沒有菜單'));
  }
  function renderItems() {
    const box = $('#pos-items');
    if (!box) return;
    box.innerHTML = '';
    if (!S.menu.items.length) {
      box.append(h('div', { class: 'empty' }, h('p', {}, '還沒有菜單。'),
        BF.can('SYS', 2) ? h('button', { class: 'btn primary big', onclick: () => BF.Settings.loadDemo() }, '🎓 載入「晨光早餐店」範例（菜單＋30 天營業紀錄）') : null,
        h('p', { class: 'hint' }, '或到「菜單設定」自己建立分類與品項。')));
      return;
    }
    const cat = S.menu.categories.find((c) => c.id === P.cat);
    for (const it of S.menu.items.filter((i) => i.cat_id === P.cat)) {
      const b = h('button', { class: 'item' + (it.sold_out ? ' out' : '') + (it.combo.length ? ' combo' : ''), style: { '--c': (cat || {}).color || '#f08c00' },
        onclick: () => (it.sold_out ? BF.toast('「' + it.name + '」今天已售完（右鍵可以恢復供應）', 'err') : pick(it)),
        oncontextmenu: (e) => { e.preventDefault(); soldOutMenu(e.currentTarget, it); } },
      h('span', { class: 'ic' }, it.icon || '🍽'), h('span', { class: 'nm' }, it.name), h('span', { class: 'pr' }, BF.money(it.price)),
      it.hotkey ? h('span', { class: 'hk' }, it.hotkey) : null, it.sold_out ? h('span', { class: 'so' }, '售完') : null);
      box.append(b);
    }
  }
  function soldOutMenu(anchor, it) {
    if (!BF.can('MENU', 1)) return;
    BF.menu(anchor, [[it.sold_out ? '✅ 恢復供應' : '⛔ 設為今日售完', async () => { await BF.api('sold_out', { id: it.id, flag: !it.sold_out }).catch(BF.err); await BF.loadMenu(); renderItems(); }]]);
  }
  const itemOf = (id) => S.menu.items.find((i) => i.id === id);
  const groupOf = (id) => S.menu.optgroups.find((g) => g.id === id);

  // ---------------------------------------------------------------- 點品項：套餐、加料
  function pick(it) {
    if (it.combo.length) return comboDialog(it);
    const needs = it.optgroups.map(groupOf).some((g) => g && g.required);
    if (needs) return optionDialog(it);
    addLine({ item_id: it.id, qty: 1, opts: [], note: '' });
  }
  function addLine(ln) {
    const key = JSON.stringify([ln.item_id, ln.opts, ln.combo || null, ln.note]);
    const same = P.cart.find((c) => JSON.stringify([c.item_id, c.opts, c.combo || null, c.note]) === key);
    if (same) same.qty += ln.qty; else P.cart.push(ln);
    renderCart();
  }
  function optChips(item, chosen, onChange) {
    const box = h('div', { class: 'opts' });
    for (const gid of item.optgroups) {
      const g = groupOf(gid);
      if (!g) continue;
      const row = h('div', { class: 'optrow' }, h('b', {}, g.name + (g.required ? ' *' : '') + (g.multi ? '（可複選）' : '')));
      for (const o of g.options) {
        const on = chosen.some((c) => c.g === g.id && c.o === o.name);
        row.append(h('button', { class: 'chipbtn' + (on ? ' on' : ''), onclick: () => {
          const i = chosen.findIndex((c) => c.g === g.id && c.o === o.name);
          if (i >= 0) chosen.splice(i, 1);
          else { if (!g.multi) for (let k = chosen.length - 1; k >= 0; k--) if (chosen[k].g === g.id) chosen.splice(k, 1); chosen.push({ g: g.id, o: o.name }); }
          onChange();
        } }, o.name + (o.price ? ' +' + o.price : '')));
      }
      box.append(row);
    }
    return box;
  }
  function missing(item, chosen) {
    return item.optgroups.map(groupOf).filter((g) => g && g.required && !chosen.some((c) => c.g === g.id)).map((g) => g.name);
  }
  function optionDialog(it, edit) {
    const ln = edit ? JSON.parse(JSON.stringify(edit)) : { item_id: it.id, qty: 1, opts: [], note: '' };
    const body = h('div', { class: 'optdlg' });
    const note = BF.inp(ln.note, { placeholder: '例：不要美乃滋、醬另外放' });
    const qty = h('span', { class: 'qtyv' }, ln.qty);
    const draw = () => { body.innerHTML = ''; body.append(optChips(it, ln.opts, draw), h('div', { class: 'row', style: { marginTop: '10px' } }, h('b', {}, '數量'),
      h('button', { class: 'btn', onclick: () => { ln.qty = Math.max(1, ln.qty - 1); qty.textContent = ln.qty; } }, '－'), qty,
      h('button', { class: 'btn', onclick: () => { ln.qty++; qty.textContent = ln.qty; } }, '＋')), BF.field('備註', note)); };
    draw();
    BF.dialog({ title: (it.icon || '') + ' ' + it.name + '　' + BF.money(it.price), width: '560px', body, focus: false, buttons: [{ label: '取消', value: null }, { label: edit ? '修改' : '加入', primary: true, onClick: () => {
      const m = missing(it, ln.opts);
      if (m.length) throw new Error('請選擇：' + m.join('、'));
      ln.note = note.value.trim();
      if (edit) { Object.assign(edit, ln); renderCart(); } else addLine(ln);
    } }] });
  }
  function comboDialog(it, edit) {
    const ln = edit ? JSON.parse(JSON.stringify(edit)) : { item_id: it.id, qty: 1, opts: [], note: '', combo: it.combo.map((slot) => ({ item_id: slot.choices[0].item_id, opts: [] })) };
    const body = h('div', { class: 'optdlg' });
    const priceEl = h('b', { class: 'combo-price' });
    const note = BF.inp(ln.note, { placeholder: '整份套餐的備註' });
    const draw = () => {
      body.innerHTML = '';
      it.combo.forEach((slot, si) => {
        const cur = ln.combo[si];
        const row = h('div', { class: 'slot' }, h('div', { class: 'slot-t' }, slot.label));
        const chips = h('div', { class: 'row' });
        for (const ch of slot.choices) {
          const sub = itemOf(ch.item_id);
          if (!sub) continue;
          chips.append(h('button', { class: 'chipbtn big' + (cur.item_id === ch.item_id ? ' on' : '') + (sub.sold_out ? ' out' : ''), disabled: sub.sold_out ? true : null,
            onclick: () => { cur.item_id = ch.item_id; cur.opts = []; draw(); } }, (sub.icon || '') + ' ' + sub.name + (ch.add ? ' +' + ch.add : '') + (sub.sold_out ? '（售完）' : '')));
        }
        row.append(chips);
        const sub = itemOf(cur.item_id);
        if (sub && sub.optgroups.length) row.append(optChips(sub, cur.opts, draw));
        body.append(row);
      });
      body.append(BF.field('備註', note), h('div', { class: 'row' }, h('span', {}, '這份套餐：'), priceEl));
      priceEl.textContent = BF.money(linePrice(ln));
    };
    draw();
    BF.dialog({ title: (it.icon || '') + ' ' + it.name + '（套餐 ' + BF.money(it.price) + '）', width: '720px', body, focus: false, buttons: [{ label: '取消', value: null }, { label: edit ? '修改' : '加入', primary: true, onClick: () => {
      for (let i = 0; i < it.combo.length; i++) { const sub = itemOf(ln.combo[i].item_id); const m = missing(sub, ln.combo[i].opts); if (m.length) throw new Error(it.combo[i].label + '「' + sub.name + '」請選擇：' + m.join('、')); }
      ln.note = note.value.trim();
      if (edit) { Object.assign(edit, ln); renderCart(); } else addLine(ln);
    } }] });
  }

  // ---------------------------------------------------------------- 價格（顯示用；實際以電腦端計算為準）
  function optAdd(opts) { return (opts || []).reduce((s, c) => { const g = groupOf(c.g); const o = g && g.options.find((x) => x.name === c.o); return s + (o ? o.price : 0); }, 0); }
  function linePrice(ln) {
    const it = itemOf(ln.item_id);
    if (!it) return 0;
    let p = it.price + optAdd(ln.opts);
    if (ln.combo) ln.combo.forEach((c, i) => { const ch = it.combo[i] && it.combo[i].choices.find((x) => x.item_id === c.item_id); p += (ch ? ch.add : 0) + optAdd(c.opts); });
    return p;
  }
  function lineDesc(ln) {
    const it = itemOf(ln.item_id);
    const parts = [];
    if (ln.combo) ln.combo.forEach((c) => { const s = itemOf(c.item_id); parts.push((s ? s.name : '?') + (c.opts.length ? '（' + c.opts.map((o) => o.o).join('、') + '）' : '')); });
    if (ln.opts.length) parts.push(ln.opts.map((o) => o.o).join('、'));
    if (ln.note) parts.push('備註：' + ln.note);
    return [it ? it.name : '?', parts.join('／')];
  }
  function totals() {
    const sub = P.cart.reduce((s, l) => s + linePrice(l) * l.qty, 0);
    let disc = 0;
    if (P.member && S.cfg.member_discount) disc += Math.floor(sub * S.cfg.member_discount / 100);
    disc += P.discount + P.points * (S.cfg.points_value || 1);
    disc = Math.min(disc, sub);
    return { sub, disc, total: sub - disc };
  }

  // ---------------------------------------------------------------- 右側：用餐方式、會員、購物車、金額
  function renderKind() {
    const box = $('#pos-kind');
    box.innerHTML = '';
    for (const k of ['外帶', '內用', '自取', '外送']) box.append(h('button', { class: k === P.kind ? 'on' : '', onclick: () => { P.kind = k; renderKind(); } }, { 外帶: '🥡 ', 內用: '🍽 ', 自取: '⏰ ', 外送: '🛵 ' }[k] + k));
    const ex = $('#pos-kind-extra');
    ex.innerHTML = '';
    if (P.kind === '內用') ex.append(h('label', { class: 'row' }, '桌號', BF.inp(P.table, { style: { width: '90px' }, oninput: (e) => (P.table = e.target.value) })));
    if (P.kind === '自取') {
      const sel = BF.sel([['', '馬上做（現場等）']], P.pickup, { style: { width: '220px' }, onchange: (e) => (P.pickup = e.target.value) });
      BF.get('slots').then((rows) => { for (const r of rows) if (!r.past) sel.append(h('option', { value: r.start, disabled: r.available ? null : true }, r.label + '（' + r.orders + (r.capacity ? '／' + r.capacity : '') + ' 單' + (r.available ? '' : '，額滿') + '）')); sel.value = P.pickup; }).catch(() => 0);
      ex.append(h('label', { class: 'row' }, '取餐時間', sel), h('label', { class: 'row' }, '稱呼', BF.inp(P.cust || '', { style: { width: '120px' }, placeholder: '王先生', oninput: (e) => (P.cust = e.target.value) })));
    }
    if (P.kind === '外送') {
      const plats = Object.keys(S.cfg.platform_list || {});
      if (!P.platform || !plats.includes(P.platform)) P.platform = plats[0] || '';
      ex.append(h('label', { class: 'row' }, '來源', BF.sel(plats.map((p) => [p, p + (S.cfg.platform_list[p] ? '（抽成 ' + S.cfg.platform_list[p] + '%）' : '')]), P.platform, { style: { width: '220px' }, onchange: (e) => (P.platform = e.target.value) })));
    }
    renderMember();
  }
  function renderMember() {
    const box = $('#pos-member');
    box.innerHTML = '';
    if (!P.member) {
      const inp = BF.inp('', { placeholder: '熟客手機（輸入 09 開頭 10 碼）', inputmode: 'numeric', id: 'pos-phone', style: { flex: 1 } });
      const go = async () => {
        const v = inp.value.replace(/\D/g, '');
        if (!/^09\d{8}$/.test(v)) return BF.toast('手機號碼要 09 開頭 10 碼', 'err');
        try {
          let m = await BF.api('member_quick', { phone: v });
          if (m.new) {
            // 新會員：先把會員規則給顧客看，同意了才加入
            if (!(await BF.rulesDialog(m.rules, { intro: '「' + v + '」還不是會員。加入會員可以累積點數、下次「再來一份」。請顧客看過以下規則：' }))) return;
            m = await BF.api('member_quick', { phone: v, agree: 1 });
            BF.toast('已加入會員', 'ok');
          } else if (m.need_agree) {
            // 舊會員還沒確認過（或規則改版）：請顧客確認一次
            if (await BF.rulesDialog(m.rules, { intro: '會員規則有更新（或尚未確認過），請顧客看過後確認：', ok: '顧客已確認', cancel: '下次再說' })) {
              await BF.api('member_agree', { id: m.id }); m.need_agree = false; BF.toast('已記錄顧客同意會員規則', 'ok');
            }
          }
          P.member = m; P.points = 0; renderMember(); renderCart();
        } catch (e) { BF.err(e); }
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.stopPropagation(); go(); } });
      inp.addEventListener('input', () => { if (inp.value.replace(/\D/g, '').length === 10) go(); });
      box.append(h('div', { class: 'row' }, h('span', {}, '💛'), inp, h('button', { class: 'btn', onclick: go }, '查詢')));
      return;
    }
    const m = P.member;
    const head = h('div', { class: 'row' }, h('b', {}, '💛 ' + (m.name || '會員') + '　' + m.phone), h('span', { class: 'badge ok' }, m.points + ' 點'),
      h('span', { class: 'hint' }, '來店 ' + m.visits + ' 次' + (m.days_since !== null && m.days_since !== undefined ? '，上次 ' + (m.days_since === 0 ? '今天' : m.days_since + ' 天前') : '')),
      m.blocked ? h('span', { class: 'badge bad', title: m.block_note }, '⛔ 停止線上預點') : m.no_show ? h('span', { class: 'badge warn' }, '棄單 ' + m.no_show + ' 次') : null,
      m.rules_at ? null : h('span', { class: 'badge warn' }, '未確認規則'),
      h('span', { class: 'spacer' }), h('button', { class: 'mini', onclick: () => { P.member = null; P.points = 0; renderMember(); renderCart(); } }, '✕'));
    box.append(head);
    if (m.note) box.append(h('div', { class: 'mnote' }, '📝 ' + m.note));
    const acts = h('div', { class: 'row fav' });
    if (m.recent && m.recent.length) acts.append(h('button', { class: 'btn ok sm', title: m.recent[0].summary, onclick: () => reorder(m.recent[0].id) }, '🔁 再來一份上次的'));
    for (const f of (m.favorites || []).slice(0, 4)) {
      const it = itemOf(f.item_id);
      if (it && !it.sold_out) acts.append(h('button', { class: 'chipbtn', title: '常點 ' + f.qty + ' 次', onclick: () => (it.combo.length ? pick(it) : reorderFav(it, f)) }, (it.icon || '') + f.name + (f.opts ? '（' + f.opts + '）' : '')));
    }
    if (m.points > 0) {
      const max = m.points;
      acts.append(h('button', { class: 'chipbtn', onclick: async () => { const v = await BF.prompt('點數折抵（目前 ' + max + ' 點，1 點折 ' + (S.cfg.points_value || 1) + ' 元）', String(P.points || max), '要用幾點'); if (v === null) return; P.points = Math.max(0, Math.min(max, parseInt(v, 10) || 0)); renderCart(); } }, '🎁 用點數'));
    }
    box.append(acts);
  }
  async function reorder(oid) {
    try {
      const r = await BF.api('reorder', { id: oid });
      r.lines.forEach(addLine);
      if (r.skipped.length) BF.toast('以下品項已售完或下架，沒有加入：' + r.skipped.join('、'), 'err');
      else BF.toast('已帶入上次點的餐', 'ok');
    } catch (e) { BF.err(e); }
  }
  function reorderFav(it, f) {
    const opts = [];
    for (const part of (f.opts || '').split('、').filter(Boolean)) {
      const name = part.replace(/\+\d+$/, '');
      for (const gid of it.optgroups) { const g = groupOf(gid); if (g && g.options.some((o) => o.name === name)) { opts.push({ g: gid, o: name }); break; } }
    }
    if (missing(it, opts).length) return optionDialog(it, null);
    addLine({ item_id: it.id, qty: 1, opts, note: '' });
  }

  function renderCart() {
    const box = $('#pos-cart');
    if (!box) return;
    box.innerHTML = '';
    if (!P.cart.length) box.append(h('div', { class: 'cart-empty' }, '點左邊的餐點加入這張單', h('br'), h('small', {}, '套餐用組合鍵一次選好；按住或右鍵可以設定售完')));
    P.cart.forEach((ln, i) => {
      const it = itemOf(ln.item_id);
      const [name, desc] = lineDesc(ln);
      box.append(h('div', { class: 'cl' },
        h('div', { class: 'cl-main', onclick: () => it && (it.combo.length ? comboDialog(it, ln) : optionDialog(it, ln)), title: '點一下修改' },
          h('div', { class: 'cl-name' }, (it && it.icon ? it.icon + ' ' : '') + name), desc ? h('div', { class: 'cl-desc' }, desc) : null),
        h('div', { class: 'cl-qty' },
          h('button', { onclick: () => { ln.qty--; if (ln.qty <= 0) P.cart.splice(i, 1); renderCart(); } }, '－'), h('span', {}, ln.qty),
          h('button', { onclick: () => { ln.qty++; renderCart(); } }, '＋')),
        h('div', { class: 'cl-amt' }, BF.money(linePrice(ln) * ln.qty))));
    });
    box.scrollTop = box.scrollHeight;
    const t = totals();
    const sum = $('#pos-sum');
    sum.innerHTML = '';
    sum.append(...[h('div', { class: 'row' }, h('span', {}, '共 ' + P.cart.reduce((s, l) => s + l.qty, 0) + ' 份'), h('span', { class: 'spacer' }),
      h('button', { class: 'mini', onclick: editNote }, P.note ? '📝 ' + P.note.slice(0, 12) : '📝 整單備註'),
      BF.can('POS', 2) ? h('button', { class: 'mini', onclick: editDiscount }, P.discount ? '折 ' + P.discount : '💲 折扣') : null),
    t.disc ? h('div', { class: 'row small' }, h('span', {}, '小計 ' + BF.money(t.sub)), h('span', { class: 'spacer' }), h('span', { class: 'bad' }, '折扣 -' + t.disc + (P.points ? '（含點數 ' + P.points + '）' : ''))) : null,
    h('div', { class: 'total' }, h('span', {}, '應收'), h('b', { id: 'pos-total' }, BF.money(t.total)))].filter(Boolean));
    $('#pos-pay').disabled = $('#pos-send').disabled = !P.cart.length;
  }
  async function editNote() { const v = await BF.prompt('整單備註（會印在每一站的出單上）', P.note, '備註'); if (v !== null) { P.note = v; renderCart(); } }
  async function editDiscount() { const v = await BF.prompt('折扣金額（元）', String(P.discount || ''), '折多少元', 'number'); if (v !== null) { P.discount = Math.max(0, parseInt(v, 10) || 0); renderCart(); } }
  function clearCart() { P.cart = []; P.member = null; P.points = 0; P.discount = 0; P.note = ''; P.table = ''; P.pickup = ''; P.cust = ''; renderMember(); renderKind(); renderCart(); }
  BF.POS.clear = clearCart;
  BF.POS.addLine = addLine;

  // ---------------------------------------------------------------- 送單／結帳
  async function submit(payNow) {
    if (!P.cart.length) return;
    if (P.kind === '自取' && P.pickup && !P.cust && !P.member) { BF.toast('預約自取請輸入稱呼或會員手機', 'err'); return; }
    const t = totals();
    let pay = null;
    if (payNow) { pay = await payDialog(t.total); if (!pay) return; }
    const d = { kind: P.kind, table_no: P.table, lines: P.cart, note: P.note, discount: P.discount, points_use: P.points,
      member_phone: P.member ? P.member.phone : '', cust_name: P.cust || (P.member ? P.member.name : ''), pay };
    if (P.kind === '自取' && P.pickup) d.pickup_at = P.pickup;
    if (P.kind === '外送') d.source = P.platform;
    if (P.kind === '自取' && !P.pickup) d.source = '櫃台';
    try {
      const r = await BF.api('order_create', d);
      done(r, pay, t.total);
      clearCart();
      BF.refreshLive();
    } catch (e) { BF.err(e); }
  }
  function payDialog(total) {
    const methods = (S.cfg.pay_methods || '現金').split(',').map((s) => s.trim()).filter(Boolean);
    let method = methods[0], received = 0;
    const recv = h('div', { class: 'recv' });
    const change = h('div', { class: 'change' });
    const upd = () => { recv.textContent = method === '現金' ? (received ? '收 ' + BF.money(received) : '收剛好') : method; change.textContent = method === '現金' && received > total ? '找零 ' + BF.money(received - total) : ''; change.classList.toggle('bad', method === '現金' && received > 0 && received < total); if (method === '現金' && received > 0 && received < total) change.textContent = '金額不足'; };
    const mrow = h('div', { class: 'seg wide' });
    const cash = h('div', { class: 'cash' });
    const drawM = () => { mrow.innerHTML = ''; for (const m of methods) mrow.append(h('button', { class: m === method ? 'on' : '', onclick: () => { method = m; drawM(); upd(); } }, m)); cash.classList.toggle('hidden', method !== '現金'); };
    for (const v of [total, 100, 200, 500, 1000]) cash.append(h('button', { class: 'btn big', onclick: () => { received = v === total ? total : received + v; upd(); } }, v === total ? '剛好 ' + total : '+' + v));
    cash.append(h('button', { class: 'btn big', onclick: () => { received = 0; upd(); } }, '重來'));
    const kp = BF.inp('', { type: 'number', placeholder: '或輸入收到的金額', oninput: (e) => { received = parseInt(e.target.value, 10) || 0; upd(); } });
    cash.append(kp);
    drawM(); upd();
    return BF.dialog({ title: '結帳　應收 ' + BF.money(total), width: '560px', focus: false, body: h('div', { class: 'paydlg' }, mrow, cash, recv, change),
      onOpen: (box) => box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); box.querySelector('.btn.primary').click(); } }),
      buttons: [{ label: '取消', value: null }, { label: '確認收款並出單', primary: true, onClick: () => { if (method === '現金' && received && received < total) throw new Error('收現金額不足'); return { method, received: method === '現金' ? received : 0 }; } }] });
  }
  function done(r, pay, total) {
    const body = h('div', { class: 'done-box' }, h('div', { class: 'hint' }, '取餐號碼'), h('div', { class: 'bigno' }, r.no),
      r.status === 'scheduled' ? h('div', { class: 'badge info' }, '預約 ' + r.pickup_at + ' 取餐，時間到前 ' + S.cfg.lead_minutes + ' 分鐘自動出單') : h('div', { class: 'badge ok' }, '已送到廚房出單'),
      pay && pay.received > total ? h('div', { class: 'change' }, '找零 ' + BF.money(pay.received - total)) : null,
      !pay ? h('div', { class: 'badge warn' }, '尚未付款（取餐時結帳）') : null);
    let closeFn;
    BF.dialog({ title: '✅ 訂單完成', width: '380px', body, buttons: [{ label: '🖨 印收據', onClick: () => BF.api('receipt', { id: r.id }).then(() => BF.toast('已列印', 'ok')).catch(BF.err).then(() => false) }, { label: '下一位', primary: true, value: true }],
      onOpen: (b, c) => (closeFn = c) });
    setTimeout(() => closeFn && document.body.contains(body) && closeFn(true), pay && pay.received > total ? 6000 : 2500);
  }

  // ---------------------------------------------------------------- 快速鍵
  function onKey(e) {
    if (document.querySelector('.dlg-wrap') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    if (e.key === 'Enter' && P.cart.length) { e.preventDefault(); submit(true); return; }
    if (e.key === 'Escape') { clearCart(); return; }
    if (e.key === 'Delete' && P.cart.length) { P.cart.pop(); renderCart(); return; }
    if (/^[0-9]$/.test(e.key)) {
      const it = S.menu.items.find((i) => i.hotkey === e.key && !i.sold_out);
      if (it) { e.preventDefault(); pick(it); }
    }
  }
})();
