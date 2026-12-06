/* 語音動態教學：一邊播放真人語音、一邊切換畫面並用聚光框指出按鈕。
 * 語音檔 assets/voice/<課程>-<第幾句>.mp3（IndexTTS 照真人聲音預先產生）；沒有語音檔時只顯示文字、按「下一句」繼續（不用電腦合成的機器人聲）。 */
(function () {
  const BF = window.BF;
  const { $, h } = BF;
  const G = (BF.Guide = {});
  let cur = null, chain = 0;

  G.menu = function () {
    let close;
    const box = h('div', {}, h('p', { class: 'hint' }, '選一個主題，小柯會一邊說明一邊示範，講完自動接下一課。教學中可以按「下一句」、「上一句」或「結束」。'),
      (window.BF_LESSONS || []).map((L, i) => h('div', { class: 'lesson', onclick: () => { close(); G.playFrom(i); } }, h('div', { class: 'n' }, String(i + 1)), h('div', {}, h('b', {}, L.title), h('small', {}, L.desc)))),
      h('div', { class: 'lesson', onclick: () => { close(); G.playFrom(0); } }, h('div', { class: 'n' }, '▶'), h('div', {}, h('b', {}, '全部從頭播放'), h('small', {}, '約 6 分鐘'))));
    BF.dialog({ title: '🔊 語音動態教學', width: '480px', body: box, buttons: [], onOpen: (b, c) => (close = c) });
  };
  G.autoStart = async function () {
    if (BF.S.pref.guideSeen) return;
    BF.savePref({ guideSeen: true });
    const ok = await BF.confirm('第一次使用嗎？要不要聽小柯用語音一步一步示範點餐、出單分流、叫號、預約自取和熟客回購？（之後可以按右上角「語音教學」再看）', '好，開始教學');
    if (ok) G.playFrom(0);
  };
  G.playFrom = async function (i) {
    const my = ++chain;
    const ls = window.BF_LESSONS || [];
    for (let k = Math.max(0, i); k < ls.length; k++) {
      const r = await G.play(ls[k].id, true);
      if (r === 'stop' || my !== chain) break;
      if (k + 1 < ls.length) {
        BF.toast('下一課：' + ls[k + 1].title, 'ok');
        await new Promise((res) => setTimeout(res, 1200));
        if (my !== chain) break;
      }
    }
  };
  async function doAction(a) {
    if (!a) return;
    const [k, v] = a.split(':');
    if (k === 'go') {
      const btn = $('#nav button[data-v="' + v + '"]');
      if (btn && !btn.classList.contains('hidden') && BF.S.view !== v) BF.go(v);
      await new Promise((r) => setTimeout(r, 450));
    }
  }
  G.play = async function (id, inChain) {
    if (!inChain) chain++;
    G.stop();
    const L = (window.BF_LESSONS || []).find((x) => x.id === id);
    if (!L) return;
    const me = (cur = { stop: false, idx: 0, audio: null, wake: null });
    const hole = h('div', { class: 'guide-hole' });
    const bubble = h('div', { class: 'guide-bubble' });
    document.body.append(hole, bubble);
    while (me.idx < L.steps.length && !me.stop) {
      const st = L.steps[me.idx];
      await doAction(st.do);
      const el = $(st.sel);
      const nav = { next: false, prev: false };
      const wake = () => { stopVoice(me); if (me.wake) me.wake(); };
      bubble.innerHTML = '';
      bubble.append(h('div', { class: 'who' }, h('img', { src: 'assets/icon-256.png' }), '小柯（' + L.title + '　' + (me.idx + 1) + '／' + L.steps.length + '）'),
        h('div', {}, st.say),
        h('div', { class: 'acts' },
          h('button', { class: 'ghost', onclick: () => { me.stop = true; wake(); } }, '結束'),
          me.idx > 0 ? h('button', { class: 'ghost', onclick: () => { nav.prev = true; wake(); } }, '上一句') : null,
          h('button', { onclick: () => { nav.next = true; wake(); } }, '下一句 ▶')));
      place(hole, bubble, el);
      const played = await speak(me, L.id + '-' + (me.idx + 1));
      if (me.stop) break;
      if (nav.prev) { me.idx = Math.max(0, me.idx - 1); continue; }
      // 有語音：講完停一下自動下一句；沒有語音檔：等使用者按「下一句」（最多依字數等一段時間）
      if (!nav.next) await new Promise((r) => { me.wake = r; setTimeout(r, played ? 900 : Math.max(5000, st.say.length * 260)); });
      if (nav.prev) { me.idx = Math.max(0, me.idx - 1); continue; }
      me.idx++;
    }
    hole.remove(); bubble.remove();
    if (cur === me) cur = null;
    return me.stop ? 'stop' : 'done';
  };
  G.stop = function () { if (cur) { cur.stop = true; stopVoice(cur); if (cur.wake) cur.wake(); } };

  // 說明框放在目標旁邊「有空間的那一側」，而且一定留在畫面內（窄視窗、150%／175% 縮放也一樣）
  let last = null;
  window.addEventListener('resize', () => { if (last && last.bubble.isConnected) place(last.hole, last.bubble, last.el); });
  function place(hole, bubble, el) {
    last = { hole, bubble, el };
    const z = BF.Z();
    const W = window.innerWidth / z, H = window.innerHeight / z;
    const r = el && el.isConnected ? BF.rect(el) : { left: W / 2 - 100, top: H / 2 - 50, width: 200, height: 100 };
    const pad = 6, gap = 16;
    Object.assign(hole.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
    const bw = Math.max(220, Math.min(370, W - 20));
    bubble.style.width = bw + 'px';                       // 先定寬度再量高度
    const bh = bubble.offsetHeight || 150;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const tall = r.height > H * 0.6;
    let x, y;
    if (r.left + r.width + gap + bw <= W - 10) {           // 右邊放得下
      x = r.left + r.width + gap; y = tall ? r.top + 30 : r.top + r.height / 2 - bh / 2;
    } else if (r.left - gap - bw >= 10) {                  // 左邊放得下
      x = r.left - gap - bw; y = tall ? r.top + 30 : r.top + r.height / 2 - bh / 2;
    } else {                                               // 左右都不夠：放上面或下面
      x = r.left + r.width / 2 - bw / 2;
      if (r.top + r.height + gap + bh <= H - 10) y = r.top + r.height + gap;
      else if (r.top - gap - bh >= 10) y = r.top - gap - bh;
      else y = H - bh - 10;                                // 目標很大：疊在下方
    }
    x = clamp(x, 10, Math.max(10, W - bw - 10));
    y = clamp(y, 10, Math.max(10, H - bh - 10));
    Object.assign(bubble.style, { left: x + 'px', top: y + 'px' });
  }
  function stopVoice(me) {
    if (me.audio) { me.audio.pause(); if (me.audio.onended) me.audio.onended(); me.audio = null; }
    if (me.done) me.done();
  }
  // 回傳 true＝有播放語音檔；false＝沒有語音檔（只顯示文字）
  function speak(me, key) {
    return new Promise((resolve) => {
      let finished = false;
      const done = (ok) => { if (!finished) { finished = true; me.done = null; resolve(ok !== false); } };
      me.done = () => done(true);
      const a = new Audio('assets/voice/' + key + '.mp3');
      me.audio = a;
      a.onended = () => done(true);
      a.onerror = () => { me.audio = null; done(false); };
      a.play().catch(() => { me.audio = null; done(false); });
    });
  }
})();
