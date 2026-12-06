/* 菜單設定：分類、品項（出單工作站、加料、價格）、套餐組合、加料／口味群組、今日售完。 */
(function () {
  const BF = window.BF;
  const { $, h, S } = BF;
  const E = { cat: null, tab: 'items', menu: null };
  const ICONS = '🍔🍞🥪🌯🍝🥔🌭🍗🥚🍳🥓🧀🥞🧇🥐🥯🍙🍱🥗🍜🍲🟫🥟🥤🧋🥛☕🍵🧃🍼🍊🍎🍰🍩🎒⭐'.match(/./gu);

  BF.views.menu = {
    async show() {
      const root = $('#v-menu');
      if (!root.dataset.built) {
        root.dataset.built = 1;
        root.append(h('div', { class: 'toolbar' }, h('div', { class: 'seg', id: 'mn-tab' }), h('span', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: async () => { if (await BF.confirm('把所有「今日售完」恢復供應？（每天開店前按一次）', '全部恢復')) { await BF.api('sold_out_reset').catch(BF.err); BF.views.menu.show(); } } }, '♻ 售完全部恢復')),
        h('div', { id: 'mn-body', class: 'mn-body' }));
        const seg = $('#mn-tab');
        for (const [v, t] of [['items', '🍳 分類與品項'], ['groups', '🧂 加料／口味選項'], ['stations', '🔥 出單工作站']]) seg.append(h('button', { 'data-v': v, onclick: () => { E.tab = v; BF.views.menu.show(); } }, t));
      }
      BF.$$('#mn-tab button').forEach((b) => b.classList.toggle('on', b.dataset.v === E.tab));
      E.menu = await BF.get('menu', { all: '1' });
      S.menu = await BF.get('menu');
      const body = $('#mn-body');
      body.innerHTML = '';
      if (E.tab === 'items') items(body);
      if (E.tab === 'groups') groups(body);
      if (E.tab === 'stations') BF.Settings.stations(body);
    },
  };
  const canEdit = () => BF.can('MENU', 2);
  const refresh = () => BF.views.menu.show();

  // ---------------------------------------------------------------- 分類與品項
  function items(body) {
    const cats = E.menu.categories.filter((c) => c.active);
    if (!E.cat || !cats.find((c) => c.id === E.cat)) E.cat = (cats[0] || {}).id;
    const left = h('div', { class: 'card mn-cats' }, h('h3', {}, '分類'), cats.map((c) => h('div', { class: 'mn-cat' + (c.id === E.cat ? ' on' : ''), onclick: () => { E.cat = c.id; refresh(); } },
      h('i', { class: 'dot', style: { background: c.color } }), c.name, h('span', { class: 'spacer' }), h('small', { class: 'hint' }, E.menu.items.filter((i) => i.cat_id === c.id && i.active).length),
      canEdit() ? h('button', { class: 'mini', onclick: (e) => { e.stopPropagation(); editCat(c); } }, '✎') : null)),
    canEdit() ? h('button', { class: 'btn', style: { width: '100%', marginTop: '8px' }, onclick: () => editCat({}) }, '＋ 新增分類') : null);
    const list = E.menu.items.filter((i) => i.cat_id === E.cat && i.active);
    const station = (id) => E.menu.stations.find((s) => s.id === id);
    const tbl = h('table', { class: 'tbl' }, h('tr', {}, ['', '品名', '出單簡稱', '售價', '出單站', '加料／口味', '快速鍵', '線上', '今日', ''].map((x) => h('th', {}, x))));
    for (const it of list) {
      const st = station(it.station_id);
      tbl.append(h('tr', { class: canEdit() ? 'click' : '', onclick: () => canEdit() && editItem(it) },
        h('td', { class: 'ic' }, it.icon), h('td', {}, h('b', {}, it.name), it.combo.length ? h('div', { class: 'hint' }, '套餐：' + it.combo.map((s) => s.label + '（' + s.choices.length + ' 選 1）').join('＋')) : null),
        h('td', {}, it.short), h('td', {}, BF.money(it.price)),
        h('td', {}, it.combo.length ? h('span', { class: 'hint' }, '依選擇拆到各站') : st ? h('span', { class: 'badge', style: { background: st.color, color: '#fff' } }, st.name) : h('span', { class: 'bad' }, '未設定')),
        h('td', { class: 'hint' }, it.optgroups.map((g) => (E.menu.optgroups.find((x) => x.id === g) || {}).name).filter(Boolean).join('、')),
        h('td', {}, it.hotkey), h('td', {}, it.online ? '✔' : '—'),
        h('td', {}, h('button', { class: 'btn sm ' + (it.sold_out ? 'danger' : ''), onclick: async (e) => { e.stopPropagation(); await BF.api('sold_out', { id: it.id, flag: !it.sold_out }).catch(BF.err); refresh(); } }, it.sold_out ? '售完' : '供應中')),
        h('td', {}, canEdit() ? h('button', { class: 'mini', onclick: (e) => { e.stopPropagation(); editItem(Object.assign({}, it, { id: null, name: it.name + '（複製）' })); } }, '⧉') : null)));
    }
    if (!list.length) tbl.append(h('tr', {}, h('td', { colspan: 10, class: 'hint', style: { padding: '24px', textAlign: 'center' } }, cats.length ? '這個分類還沒有品項' : '先在左邊新增分類，或到「系統設定 → 範例資料」載入範例菜單')));
    const right = h('div', { class: 'mn-items' }, h('div', { class: 'row', style: { marginBottom: '8px' } }, h('h3', { style: { margin: 0 } }, (cats.find((c) => c.id === E.cat) || {}).name || ''), h('span', { class: 'spacer' }),
      canEdit() && E.cat ? h('button', { class: 'btn', onclick: () => editItem({ cat_id: E.cat, combo: [{ label: '主餐', choices: [] }, { label: '飲料', choices: [] }], optgroups: [] }) }, '＋ 新增套餐') : null,
      canEdit() && E.cat ? h('button', { class: 'btn primary', onclick: () => editItem({ cat_id: E.cat, combo: [], optgroups: [] }) }, '＋ 新增品項') : null),
    h('div', { class: 'scroll' }, tbl));
    body.append(left, right);
  }
  async function editCat(c) {
    const name = BF.inp(c.name || ''), color = BF.inp(c.color || '#f08c00', { type: 'color', style: { width: '80px', height: '38px' } }), sort = BF.inp(c.sort || 0, { type: 'number' });
    const [onl, onlC] = BF.chk('線上點餐顯示這個分類', c.online === undefined ? 1 : c.online);
    const btns = [{ label: '取消', value: null }, { label: '儲存', primary: true, onClick: async () => { const r = await BF.api('category_save', { id: c.id, name: name.value, color: color.value, sort: sort.value, online: onlC.checked ? 1 : 0 }); E.cat = r.id; refresh(); } }];
    if (c.id) btns.unshift({ label: '刪除', danger: true, onClick: async () => { await BF.api('category_delete', { id: c.id }); refresh(); } });
    await BF.dialog({ title: c.id ? '修改分類' : '新增分類', body: h('div', {}, BF.field('名稱', name), h('div', { class: 'grid2' }, BF.field('按鈕顏色', color), BF.field('排序（小的在前）', sort)), onl), buttons: btns });
  }
  async function editItem(it) {
    const items = E.menu.items.filter((i) => i.active && !i.combo.length);
    const f = {
      name: BF.inp(it.name || ''), short: BF.inp(it.short || '', { placeholder: '出單用，例：豬蛋堡' }), price: BF.inp(it.price ?? '', { type: 'number' }),
      cat_id: BF.sel(E.menu.categories.filter((c) => c.active).map((c) => [c.id, c.name]), it.cat_id),
      station_id: BF.sel([['', '（不出單，例如現成商品）']].concat(E.menu.stations.filter((s) => s.active).map((s) => [s.id, s.name])), it.station_id || ''),
      prep_sec: BF.inp(it.prep_sec || 180, { type: 'number' }), hotkey: BF.sel([['', '無']].concat('1234567890'.split('').map((k) => [k, k])), it.hotkey || ''),
      sort: BF.inp(it.sort || 0, { type: 'number' }),
    };
    let icon = it.icon || '';
    const icons = h('div', { class: 'icons' });
    const drawIcons = () => { icons.innerHTML = ''; for (const c of ICONS) icons.append(h('button', { class: 'chipbtn' + (c === icon ? ' on' : ''), onclick: () => { icon = c; drawIcons(); } }, c)); };
    drawIcons();
    const og = new Set(it.optgroups || []);
    const ogBox = h('div', { class: 'row' }, E.menu.optgroups.map((g) => { const [l, c] = BF.chk(g.name + (g.required ? '（必選）' : ''), og.has(g.id)); c.onchange = () => (c.checked ? og.add(g.id) : og.delete(g.id)); return l; }));
    const [onl, onlC] = BF.chk('線上點餐可以點', it.online === undefined ? 1 : it.online);
    const isCombo = (it.combo || []).length > 0;
    const combo = JSON.parse(JSON.stringify(it.combo || []));
    const comboBox = h('div', { class: 'combo-ed' });
    const drawCombo = () => {
      comboBox.innerHTML = '';
      combo.forEach((slot, si) => {
        const row = h('div', { class: 'card slot-ed' }, h('div', { class: 'row' }, h('b', {}, '第 ' + (si + 1) + ' 項'), BF.inp(slot.label, { style: { width: '120px' }, oninput: (e) => (slot.label = e.target.value) }),
          h('span', { class: 'hint' }, '（客人從下面選一個；加價填在右邊）'), h('span', { class: 'spacer' }), h('button', { class: 'mini', onclick: () => { combo.splice(si, 1); drawCombo(); } }, '刪除這項')));
        slot.choices.forEach((ch, ci) => row.append(h('div', { class: 'row' }, BF.sel(items.map((i) => [i.id, i.name + ' ' + BF.money(i.price)]), ch.item_id, { style: { width: '260px' }, onchange: (e) => (ch.item_id = +e.target.value) }),
          '加價', BF.inp(ch.add || 0, { type: 'number', style: { width: '80px' }, oninput: (e) => (ch.add = +e.target.value || 0) }), h('button', { class: 'mini', onclick: () => { slot.choices.splice(ci, 1); drawCombo(); } }, '✕'))));
        row.append(h('button', { class: 'btn sm', onclick: () => { slot.choices.push({ item_id: (items[0] || {}).id, add: 0 }); drawCombo(); } }, '＋ 加一個選擇'));
        comboBox.append(row);
      });
      comboBox.append(h('button', { class: 'btn sm', onclick: () => { combo.push({ label: '選擇', choices: [] }); drawCombo(); } }, '＋ 再加一項（例如點心）'));
    };
    if (isCombo) drawCombo();
    const body = h('div', {},
      h('div', { class: 'grid3' }, BF.field('品名', f.name), BF.field(isCombo ? '套餐價' : '售價', f.price), BF.field('分類', f.cat_id)),
      isCombo ? null : h('div', { class: 'grid3' }, BF.field('出單工作站', f.station_id, '出單分流：這個品項送到哪一站做'), BF.field('出單簡稱', f.short), BF.field('標準製作秒數', f.prep_sec, '報表比較出餐速度')),
      h('div', { class: 'grid3' }, BF.field('快速鍵（櫃台按數字）', f.hotkey), BF.field('排序', f.sort), h('div', {}, onl)),
      BF.field('圖示', icons),
      isCombo ? h('div', {}, h('h4', {}, '套餐內容（組合鍵：一次選好主餐、點心、飲料，系統會自動拆到各工作站出單）'), comboBox) : BF.field('可選的加料／口味', ogBox, '在「加料／口味選項」頁可以新增群組'));
    const btns = [{ label: '取消', value: null }, { label: '儲存', primary: true, onClick: async () => {
      await BF.api('item_save', { id: it.id, name: f.name.value, short: f.short.value, price: f.price.value, cat_id: f.cat_id.value, station_id: isCombo ? null : f.station_id.value,
        prep_sec: f.prep_sec.value, hotkey: f.hotkey.value, sort: f.sort.value, icon, optgroups: isCombo ? [] : [...og], combo: isCombo ? combo : [], online: onlC.checked ? 1 : 0, sold_out: it.sold_out || 0 });
      BF.toast('已儲存', 'ok'); refresh();
    } }];
    if (it.id) btns.unshift({ label: '刪除', danger: true, onClick: async () => { if (!(await BF.confirm('刪除「' + it.name + '」？（有銷售紀錄的品項會改成停用，報表不受影響）', '刪除', true))) return false; await BF.api('item_delete', { id: it.id }); refresh(); } });
    await BF.dialog({ title: (it.id ? '修改' : '新增') + (isCombo ? '套餐' : '品項'), width: '820px', body, buttons: btns });
  }

  // ---------------------------------------------------------------- 加料／口味群組
  function groups(body) {
    const box = h('div', { class: 'mn-groups' });
    for (const g of E.menu.optgroups) {
      const used = E.menu.items.filter((i) => i.active && i.optgroups.includes(g.id)).length;
      box.append(h('div', { class: 'card gcard', onclick: () => canEdit() && editGroup(g) }, h('div', { class: 'row' }, h('b', {}, g.name), g.required ? h('span', { class: 'badge bad' }, '必選') : null, g.multi ? h('span', { class: 'badge info' }, '可複選') : h('span', { class: 'badge' }, '單選'), h('span', { class: 'spacer' }), h('small', { class: 'hint' }, used + ' 個品項使用')),
        h('div', { class: 'row', style: { marginTop: '6px' } }, g.options.map((o) => h('span', { class: 'chipbtn' }, o.name + (o.price ? ' +' + o.price : ''))))));
    }
    if (canEdit()) box.append(h('button', { class: 'card gcard add', onclick: () => editGroup({ options: [{ name: '', price: 0 }] }) }, '＋ 新增選項群組', h('br'), h('small', { class: 'hint' }, '例：加料（加蛋 +10）、甜度、冰塊、蛋的熟度')));
    body.append(box);
  }
  async function editGroup(g) {
    const name = BF.inp(g.name || '');
    const [m, mC] = BF.chk('可以複選（例：加料可以同時加蛋、加起司）', g.multi);
    const [r, rC] = BF.chk('必選（點這個品項一定要選，例：飲料的冰熱）', g.required);
    const opts = JSON.parse(JSON.stringify(g.options || []));
    const list = h('div', {});
    const draw = () => { list.innerHTML = ''; opts.forEach((o, i) => list.append(h('div', { class: 'row', style: { margin: '4px 0' } }, BF.inp(o.name, { placeholder: '選項名稱', style: { width: '200px' }, oninput: (e) => (o.name = e.target.value) }), '加價', BF.inp(o.price || 0, { type: 'number', style: { width: '90px' }, oninput: (e) => (o.price = +e.target.value || 0) }), h('button', { class: 'mini', onclick: () => { opts.splice(i, 1); draw(); } }, '✕')))); list.append(h('button', { class: 'btn sm', onclick: () => { opts.push({ name: '', price: 0 }); draw(); } }, '＋ 加一個選項')); };
    draw();
    const btns = [{ label: '取消', value: null }, { label: '儲存', primary: true, onClick: async () => { await BF.api('optgroup_save', { id: g.id, name: name.value, multi: mC.checked, required: rC.checked, options: opts }); refresh(); } }];
    if (g.id) btns.unshift({ label: '刪除', danger: true, onClick: async () => { if (!(await BF.confirm('刪除選項群組「' + g.name + '」？使用它的品項會一起移除這個選項。', '刪除', true))) return false; await BF.api('optgroup_delete', { id: g.id }); refresh(); } });
    await BF.dialog({ title: g.id ? '修改選項群組' : '新增選項群組', width: '560px', body: h('div', {}, BF.field('群組名稱', name), m, h('br'), r, h('h4', {}, '選項'), list), buttons: btns });
  }
})();
