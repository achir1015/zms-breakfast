/* 與本機伺服器溝通、電腦功能、小工具（對話框、提示、選單）。 */
(function () {
  const BF = (window.BF = window.BF || {});
  const qs = new URLSearchParams(location.search);
  const K = qs.get('k') || sessionStorage.getItem('bf_k') || '';
  if (K) sessionStorage.setItem('bf_k', K);
  BF.key = K;
  BF.view = qs.get('view') || '';
  // 店內平板（沒有金鑰）登入狀態存在 localStorage：重新整理不用再登入
  const store = K ? sessionStorage : localStorage;
  BF.sid = store.getItem('bf_sid') || '';
  BF.setSession = (s) => { BF.sid = s || ''; if (s) store.setItem('bf_sid', s); else store.removeItem('bf_sid'); };

  async function req(name, opts, q) {
    const url = '/api/' + name + '?k=' + encodeURIComponent(K) + (q || '');
    let r;
    try {
      r = await fetch(url, Object.assign({ headers: { 'X-Session': BF.sid } }, opts));
    } catch (e) {
      throw new Error('無法連到店裡的電腦（可能已關閉或網路中斷）');
    }
    let j = null;
    try { j = await r.json(); } catch (e) { /* 非 JSON */ }
    if (!r.ok || !j || j.ok === false) {
      const msg = (j && j.error) || ('錯誤 ' + r.status);
      if (r.status === 401 && BF.onLoggedOut) BF.onLoggedOut();
      const err = new Error(msg);
      err.status = r.status;
      throw err;
    }
    return j.data;
  }
  BF.api = (name, body) => (BF.LOCAL ? BF.LOCAL.call(name, body || {}, 'POST') : req(name, { method: 'POST', body: JSON.stringify(body || {}), headers: { 'X-Session': BF.sid, 'Content-Type': 'application/json' } }));
  BF.get = (name, params) => (BF.LOCAL ? BF.LOCAL.call(name, params || {}, 'GET') : req(name, { method: 'GET' }, params ? '&' + new URLSearchParams(params).toString() : ''));

  // 電腦功能（pywebview）；網頁版、平板沒有時是 null
  BF.native = null;
  BF.nativeReady = new Promise((res) => {
    const ok = () => { BF.native = window.pywebview && window.pywebview.api ? window.pywebview.api : null; res(BF.native); };
    if (window.pywebview && window.pywebview.api) ok();
    else { window.addEventListener('pywebviewready', ok); setTimeout(ok, 2500); }
  });

  // ------------------------------------------------------------ 小工具
  // append(…, 條件 ? 元素 : null)：略過 null／false，不要變成「null」文字
  const _append = Element.prototype.append;
  Element.prototype.append = function (...kids) { return _append.apply(this, kids.filter((k) => k !== null && k !== undefined && k !== false)); };
  BF.$ =(s, el) => (el || document).querySelector(s);
  BF.$$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  BF.h = function (tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(3)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
    return el;
  };
  BF.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  BF.money = (n) => '$' + Math.round(n || 0).toLocaleString('en-US');
  BF.Z = () => parseFloat(document.documentElement.style.zoom) || 1;
  BF.rect = (el) => { const r = el.getBoundingClientRect(), z = BF.Z(); return { left: r.left / z, top: r.top / z, right: r.right / z, bottom: r.bottom / z, width: r.width / z, height: r.height / z }; };
  BF.today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  BF.dayAdd = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  BF.secs = (s) => { s = Math.max(0, s | 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  BF.toast = function (msg, kind) {
    let box = BF.$('#toasts');
    if (!box) { box = BF.h('div', { id: 'toasts' }); document.body.append(box); }
    const t = BF.h('div', { class: 'toast ' + (kind || '') }, msg);
    box.append(t);
    setTimeout(() => t.classList.add('out'), kind === 'err' ? 6000 : 3000);
    setTimeout(() => t.remove(), kind === 'err' ? 6600 : 3600);
  };
  BF.err = (e) => { console.error(e); BF.toast(e && e.message ? e.message : String(e), 'err'); };

  // 對話框：BF.dialog({title, body, buttons:[{label, primary, danger, value, onClick}], width}) → Promise(value)
  BF.dialog = function (o) {
    return new Promise((resolve) => {
      const close = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape' && o.esc !== false) { e.stopPropagation(); close(null); } };
      const btns = (o.buttons || [{ label: '確定', primary: true, value: true }]).map((b) =>
        BF.h('button', { class: 'btn ' + (b.primary ? 'primary' : '') + (b.danger ? ' danger' : '') + (b.cls ? ' ' + b.cls : ''), onclick: async () => {
          if (b.onClick) { try { const r = await b.onClick(); if (r === false) return; if (r !== undefined) return close(r); } catch (e) { return BF.err(e); } }
          close(b.value !== undefined ? b.value : b.label);
        } }, b.label));
      const box = BF.h('div', { class: 'dlg ' + (o.cls || ''), style: o.width ? { width: o.width } : null },
        BF.h('div', { class: 'dlg-head' }, BF.h('span', {}, o.title || ''), BF.h('button', { class: 'x', title: '關閉', onclick: () => close(null) }, '✕')),
        BF.h('div', { class: 'dlg-body' }, o.body || ''),
        btns.length ? BF.h('div', { class: 'dlg-foot' }, btns) : null);
      const wrap = BF.h('div', { class: 'dlg-wrap' }, box);
      document.body.append(wrap);
      document.addEventListener('keydown', onKey, true);
      const f = box.querySelector('input:not([type=checkbox]),select,textarea');
      if (f && o.focus !== false) setTimeout(() => f.focus(), 30);
      if (o.onOpen) o.onOpen(box, close);
    });
  };
  BF.confirm = (msg, okLabel, danger) => BF.dialog({ title: '請確認', body: BF.h('p', {}, msg), buttons: [{ label: '取消', value: false }, { label: okLabel || '確定', primary: true, danger, value: true }] });
  BF.prompt = (title, value, label, type) => {
    const inp = BF.h('input', { class: 'inp', value: value || '', type: type || 'text' });
    return BF.dialog({ title, body: BF.h('label', { class: 'fld' }, label || '', inp), buttons: [{ label: '取消', value: null }, { label: '確定', primary: true, onClick: () => inp.value.trim() || false }],
      onOpen: () => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.closest('.dlg').querySelector('.btn.primary').click(); }) });
  };
  BF.busy = function (msg) {
    const el = BF.h('div', { class: 'busy' }, BF.h('div', { class: 'busy-box' }, BF.h('div', { class: 'spinner' }), BF.h('div', { class: 'busy-msg' }, msg || '處理中…')));
    document.body.append(el);
    return { set: (m) => (el.querySelector('.busy-msg').textContent = m), close: () => el.remove() };
  };
  BF.menu = function (anchor, items) {
    BF.$$('.menu').forEach((m) => m.remove());
    const m = BF.h('div', { class: 'menu' }, items.map((it) => it ? BF.h('button', { onclick: () => { m.remove(); it[1](); } }, it[0]) : BF.h('hr')));
    document.body.append(m);
    const r = BF.rect(anchor);
    m.style.top = Math.min(window.innerHeight / BF.Z() - m.offsetHeight - 8, r.bottom + 4) + 'px';
    m.style.left = Math.max(8, Math.min(window.innerWidth / BF.Z() - m.offsetWidth - 8, r.left)) + 'px';
    setTimeout(() => document.addEventListener('click', function off(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('click', off); } }), 0);
  };
  // 表單小工具：BF.field('名稱', 元素)、BF.sel([[值, 文字]], 目前值)
  BF.field = (label, el, hint) => BF.h('label', { class: 'fld' }, BF.h('span', {}, label), el, hint ? BF.h('small', { class: 'hint' }, hint) : null);
  BF.inp = (value, attrs) => BF.h('input', Object.assign({ class: 'inp', value: value ?? '' }, attrs || {}));
  BF.sel = (opts, value, attrs) => { const s = BF.h('select', Object.assign({ class: 'inp' }, attrs || {}), opts.map(([v, t]) => BF.h('option', { value: v }, t))); s.value = value ?? ''; return s; };
  BF.chk = (label, checked) => { const c = BF.h('input', { type: 'checkbox' }); c.checked = !!checked; return [BF.h('label', { class: 'chk' }, c, ' ', label), c]; };

  // 會員規則（遊戲規則）：給顧客看，勾選同意才加入。rules＝{ver, shop, lines}；回傳 true＝同意
  BF.rulesDialog = function (rules, o) {
    o = o || {};
    const [lab, c] = BF.chk(o.check || '顧客已看過並同意以上會員規則', false);
    const btn = { label: o.ok || '同意並加入會員', primary: true, onClick: () => { if (!c.checked) { BF.toast('請先勾選「顧客已看過並同意」', 'err'); return false; } return true; } };
    return BF.dialog({ title: '📜 ' + (rules.shop || '') + ' 會員規則' + (rules.ver > 1 ? '（第 ' + rules.ver + ' 版）' : ''), cls: 'rules-dlg', width: '620px',
      body: h('div', { class: 'rules' }, o.intro ? h('p', { class: 'hint' }, o.intro) : null,
        h('ol', {}, rules.lines.map((t) => h('li', {}, t))), h('div', { class: 'rules-ok' }, lab)),
      buttons: [{ label: o.cancel || '不同意', value: false }, btn] });
  };
  const h = (...a) => BF.h(...a);

  // 簡單的提示音（新出單、叫號前的「叮咚」；不是語音）
  let actx = null;
  BF.chime = function (kind) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const notes = kind === 'call' ? [659, 523] : kind === 'err' ? [220, 180] : [880, 1175];
      notes.forEach((f, i) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        const t = actx.currentTime + i * 0.28;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
        o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.55);
      });
    } catch (e) { /* 沒有聲音裝置 */ }
  };

  const L = {};
  BF.on = (n, f) => (L[n] = L[n] || []).push(f);
  BF.emit = (n, d) => (L[n] || []).forEach((f) => { try { f(d); } catch (e) { console.error(e); } });
})();
