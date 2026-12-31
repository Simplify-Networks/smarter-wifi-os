'use strict';
// Simplify NEON v1.5 conversation view. All questions stay in this page.
const Claudia = (() => {
 let session;
 const esc=SW.h;
 function mount(root,refresh,routes){
     const host=document.createElement('div');
     host.id='claudia';host.className='s-cl-page';host.dataset.product='claudia';
     root.replaceChildren(host);
     host.innerHTML=`<section class="s-cl-page__panel" aria-label="Ask Claudia">
        <header class="s-cl-page__head">
          <div class="s-cl-page__brand"><svg class="s-cl-page__hmark ico" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="6" width="20" height="14" rx="2.5"/><path d="M10 24h8M14 20v4"/><circle cx="14" cy="13" r="3.2"/><path d="M14 8.8v1M14 16.2v1M9.8 13h1M17.2 13h1"/><circle cx="23" cy="4.5" r="1.6" fill="currentColor" stroke="none"/></svg><h1 class="s-cl-page__htitle">Ask Claudia</h1><span class="s-cl-page__live"><i></i> Connecting</span></div>
          <button class="s-cl-page__new" type="button" hidden><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg> New Session</button>
        </header>
        <div class="s-cl-page__scroll">
          <div class="s-cl-page__welcome">
            <div class="s-cl-page__blob" aria-hidden="true"></div>
            <div class="s-cl-page__ava"><span class="s-cl-page__ring" aria-hidden="true"></span><span class="s-cl-page__halo" aria-hidden="true"></span><span class="s-cl-page__face" role="img" aria-label="Claudia"></span></div>
            <div class="s-cl-page__hello"><h2 class="s-cl-page__hi">Hi, I’m Claudia.</h2><p class="s-cl-page__sub">How can I help with your Wi-Fi?</p></div>
            <div class="s-cl-page__card">
              <div class="s-cl-page__ctop"><div class="s-cl-page__pills" role="tablist" aria-label="Status view"><button class="s-cl-page__pill" type="button" role="tab" aria-controls="claudia-metrics" aria-selected="true">Overview</button><button class="s-cl-page__pill" type="button" role="tab" aria-controls="claudia-metrics" aria-selected="false" tabindex="-1">Usage</button></div></div>
              <div class="s-cl-page__tiles" id="claudia-metrics" role="tabpanel" aria-label="Overview"></div>
              <div class="s-cl-page__devices"></div>
              <p class="s-cl-page__cfoot">Select a reading to ask about it or a square to view a device.</p>
            </div>
          </div>
          <div class="s-cl-page__col" hidden role="log" aria-label="Conversation" aria-live="polite"></div>
        </div>
        <div class="s-cl-page__bar">
          <div class="s-cl-page__inner">
            <div class="s-cl-page__beam">
              <form class="s-cl-page__frame">
                <div class="s-cl-page__composer">
                  <span class="s-cl-page__cava" aria-hidden="true"></span>
                  <textarea class="s-cl-page__input" rows="1" maxlength="700" spellcheck="false" autocomplete="off" placeholder="Ask Claudia…" aria-label="Ask Claudia"></textarea>
                  <button class="s-cl-page__mic" type="button" title="Sample questions" aria-label="Sample questions"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg></button>
                  <button class="s-cl-page__send" type="submit" title="Send" aria-label="Send" disabled><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg></button>
                  <button class="s-cl-page__stop" type="button" title="Stop" aria-label="Stop" hidden><svg class="ico" viewBox="0 0 24 24" stroke-width="1.35" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/></svg></button>
                </div>
              </form>
              <span class="s-cl-page__bloom" aria-hidden="true"></span>
            </div>
            <p class="s-cl-page__note">Read-only local rules · Never enter a password here.</p>
          </div>
        </div>
      </section>`;
     session=start(host.firstElementChild,refresh,routes);
 }
 function clear(){session?.destroy();session=null}
 function update(data,status){session?.update(data,status)}
 function start(page,refresh,routes){
  let reading;
  function $(s, n) { return (n || page).querySelector(s); }
  function el(tag, cls, html) { var n = document.createElement(tag); if (cls) n.className = cls; if (html !== undefined) n.innerHTML = html; return n; }
  var welcome = $('.s-cl-page__welcome'), col = $('.s-cl-page__col'), scroll = $('.s-cl-page__scroll'), fresh = $('.s-cl-page__new');
  var form = $('.s-cl-page__frame'), beam = $('.s-cl-page__beam'), input = $('.s-cl-page__input'), send = $('.s-cl-page__send'), stopBtn = $('.s-cl-page__stop');
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches, run = null, pinned = true;
  var I = { db: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>', radar: '<path d="M19.07 4.93A10 10 0 0 0 6.99 3.34"/><path d="M4 6h.01"/><path d="M2.29 9.62A10 10 0 1 0 21.31 8.35"/><path d="M16.24 7.76A6 6 0 1 0 8.23 16.67"/><path d="M12 18h.01"/><path d="M17.99 11.66A6 6 0 0 1 15.77 16.67"/><circle cx="12" cy="12" r="2"/><path d="m13.41 10.59 5.66-5.66"/>',
    router: '<rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6.01 18H6"/><path d="M10.01 18H10"/><path d="M15 10v4"/><path d="M17.84 7.17a4 4 0 0 0-5.66 0"/><path d="M20.66 4.34a8 8 0 0 0-11.31 0"/>', alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    spark: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
    check: '<path d="M20 6 9 17l-5-5"/>', chev: '<path d="m6 9 6 6 6-6"/>', copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>' };
  function svg(k, cls) { return '<svg class="ico ' + (cls || '') + '"' + ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + I[k] + '</svg>'; }
  let topic='', tab='overview';
  // ── the text, as ClaudiaText shows it: hold back open markup, then words, pills and bold, keyed so only new words blur in ──
  function holdBack(t) {
    var tag = t.lastIndexOf('[['); if (tag >= 0 && t.indexOf(']]', tag) < 0) t = t.slice(0, tag); else if (t.slice(-1) === '[') t = t.slice(0, -1);
    return (t.split('**').length - 1) % 2 ? t.slice(0, t.lastIndexOf('**')) : t;
  }
  function itemsOf(text, base) {
    var out = [], last = 0, k = 0, re = /\[\[(critical|warning|good|info):\s*([^\]]*?)\]\]|\*\*([^*]+?)\*\*/gi, m;
    function words(seg, kb) { seg.split(/(\s+)/).forEach(function (p, i) { if (p) out.push(/^\s+$/.test(p) ? { k: kb + '-' + i, sp: p } : { k: kb + '-' + i, w: p }); }); }
    while ((m = re.exec(text))) {
      words(text.slice(last, m.index), base + 'w' + (++k));
      out.push(m[1] ? { k: base + 't' + (++k), tone: m[1].toLowerCase(), t: m[2] } : { k: base + 'b' + (++k), b: m[3] });
      last = m.index + m[0].length;
    }
    words(text.slice(last), base + 'w' + (++k)); return out;
  }
  function make(it) {
    if (it.sp) return document.createTextNode(it.sp);
    if (it.w) { var w = el('span', 's-cl-page__w'); w.textContent = it.w; return w; }
    var n = it.tone ? el('span', 's-cl-page__tone s-cl-page__tone--' + it.tone) : el('strong', 's-cl-page__b'), t = (it.tone ? it.t : it.b).trim();
    n.textContent = t; return n;
  }
  function fill(box, items) {
    var keys = box.sKeys || (box.sKeys = []), i = 0;
    for (; i < items.length && keys[i] === items[i].k; i++) if (items[i].w && box.childNodes[i].textContent !== items[i].w) box.childNodes[i].textContent = items[i].w;
    while (box.childNodes.length > i) box.removeChild(box.lastChild); keys.length = i;
    for (; i < items.length; i++) { box.appendChild(make(items[i])); keys.push(items[i].k); }
  }
  function paint() {
    var r = run, live = r.streaming || r.shown < r.target.length, last = null;
    var paras = (live ? holdBack(r.target.slice(0, r.shown)) : r.target).split(/\n{2,}/).map(function (p) { return p.trim(); }).filter(Boolean);
    r.caret.remove();
    paras.forEach(function (p, i) { var node = r.prose.children[i] || r.prose.appendChild(el('p')); fill(node, itemsOf(p, 'p' + i)); last = node; });
    while (r.prose.children.length > paras.length) r.prose.removeChild(r.prose.lastChild);
    if (live && last) last.appendChild(r.caret);
  }
  function loop(now) {                    // useSmoothText: ≥55 chars/s while streaming (3.2 × backlog), ≥160 chars/s after (7 × backlog); reduced motion shows it all
    var r = run, dt = (now - r.last) / 1000, backlog = r.target.length - r.shown; r.last = now;
    if (backlog > 0) { r.shown = reduce ? r.target.length : Math.min(r.target.length, r.shown + Math.max(1, Math.round((r.streaming ? Math.max(55, backlog * 3.2) : Math.max(160, backlog * 7)) * dt))); paint(); stick(); }
    if (r.streaming || r.shown < r.target.length) r.raf = requestAnimationFrame(loop); else { r.raf = 0; paint(); revealed(); }
  }
  // ── thinking: the pill label and the steps, keyed so earlier steps stay put ──
  function steps(finished) {
    const r=run;
    const out=[{k:'data', icon:'db',state:finished?'done':'active',
      label:finished?'Read OpenWrt status':'Reading router data',s:r.firstAt||null}];
    if(finished)r.result.findings.forEach((label,i)=>out.push({k:'t'+i,icon:i?'radar':'router',state:'done',label}));
    return out;
  }
  function syncSteps(ol, list) {
    var tops = {}, prev = null;
    [].forEach.call(ol.children, function (li) { tops[li.getAttribute('data-k')] = li.offsetTop; });
    list.forEach(function (s) {
      var li = ol.querySelector('[data-k="' + s.k + '"]');
      if (!li) { li = el('li', '', '<span class="s-cl-page__node"><i class="s-cl-page__ping"></i><span></span><b class="s-cl-page__check">' + svg('check') + '</b></span><span class="s-cl-page__sbody"><span class="s-cl-page__slabel"></span><time class="s-cl-page__stime"></time></span>'); li.setAttribute('data-k', s.k); }
      var spot = prev ? prev.nextSibling : ol.firstChild;
      if (spot !== li) ol.insertBefore(li, spot);
      li.className = 's-cl-page__step is-' + s.state;
      if (li.getAttribute('data-i') !== s.icon) { li.setAttribute('data-i', s.icon); li.querySelector('.s-cl-page__node > span').innerHTML = svg(s.icon); }
      var lab = li.querySelector('.s-cl-page__slabel'); lab.textContent = s.label;
      li.querySelector('.s-cl-page__stime').textContent = s.s == null ? '' : s.s.toFixed(1) + 's'; prev = li;
    });
    if (!reduce) [].forEach.call(ol.children, function (li) {    // framer "layout": steps below a new one slide down instead of jumping
      var was = tops[li.getAttribute('data-k')];
      if (was === undefined || was === li.offsetTop) return;
      li.style.transition = 'none'; li.style.transform = 'translateY(' + (was - li.offsetTop) + 'px)';
      requestAnimationFrame(function () { requestAnimationFrame(function () { li.style.transition = 'transform .35s cubic-bezier(.2, .9, .3, 1)'; li.style.transform = ''; }); });
    });
  }
  function think() {
    $('.s-cl-page__shim',run.think).textContent='Reading the network';
    syncSteps($('.s-cl-page__steps',run.think), steps(false));stick();
  }
  // ── one turn ──
  function later(ms, fn) { run.timers.push(setTimeout(fn, ms)); }
  function stick() { if (pinned) scroll.scrollTop = scroll.scrollHeight; }
  function busy(on) {                     // the beam fades in over 0.6 s and out over 0.5 s; Send becomes a white Stop; follow-ups wait
    var was = beam.classList.contains('is-busy'); clearTimeout(beam.sT); beam.classList.remove('is-busy', 'is-fading');
    if (on) beam.classList.add('is-busy'); else if (was) { beam.classList.add('is-fading'); beam.sT = setTimeout(function () { beam.classList.remove('is-fading'); }, 500); }
    col.setAttribute('aria-busy', String(on)); send.hidden = on; stopBtn.hidden = !on; send.disabled = !input.value.trim();
    page.querySelectorAll('.s-cl-page__sug,.s-cl-page__retry,.s-cl-page__mic').forEach(function (b) { b.disabled = on; });
  }
  async function ask(q) {
    if (!q.trim() || (run && !run.after)) return;
    welcome.hidden = true; col.hidden = false; fresh.hidden = false; pinned = true;
    var r = run = { q, t0: Date.now(), timers: [], firstAt: 0, target: '', shown: 0, streaming: true, caret: el('span', 's-cl-page__caret') };
    var user = el('div', 's-cl-page__user', '<p class="s-cl-page__bubble"></p>'); user.firstChild.textContent = q; col.appendChild(user);
    r.msg = el('article', 's-cl-page__ans is-live', '<div class="s-cl-page__aava"><span class="s-cl-page__ring" aria-hidden="true"></span><span class="s-cl-page__face" role="img" aria-label="Claudia"></span></div><div class="s-cl-page__amain"><p class="s-cl-page__aname">Claudia</p></div>');
    r.think = el('div', 's-cl-page__thinking', '<span class="s-cl-page__think" role="status"><span class="s-cl-page__torb" aria-hidden="true"></span><span class="s-cl-page__shim"></span><span class="s-cl-page__dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="s-cl-page__timer">0.0s</span></span><ol class="s-cl-page__steps"></ol>');
    $('.s-cl-page__amain', r.msg).appendChild(r.think); col.appendChild(r.msg);
    busy(true); input.focus({preventScroll:true}); think();
    r.tick = setInterval(function () { $('.s-cl-page__timer', r.think).textContent = ((Date.now() - r.t0) / 1000).toFixed(1) + 's'; }, 100);   // ticks every 0.1 s
    const data=await refresh();
    if(run!==r || r.cancelled)return;
    if(!data){stopRun('Router data unavailable. Check your LuCI session and retry.');return}
    r.result=ClaudiaAnswers.answer(q,topic,data);
    topic=r.result.topic;
    answer((Date.now()-r.t0)/1000);
  }
  function mount() {                      // the answer: chip (Checked in · routers checked · steps), its step card, the prose
    var r = run, n = r.result.findings.length, a = el('div', 's-cl-page__answer', '<div class="s-cl-page__thought"><button class="s-cl-page__chip" type="button" aria-expanded="false"><span class="s-cl-page__spark">' + svg('spark') + '</span><span class="s-cl-page__for">Checked in ' + r.firstAt.toFixed(1) + 's</span><span>·</span><span class="s-cl-page__dot"></span><span>1 router</span>' + (n ? '<span>· ' + n + (n === 1 ? ' step' : ' steps') + '</span>' : '') + svg('chev', 's-cl-page__chev') + '</button>' +
      '<div class="s-cl-page__fold" aria-hidden="true"><div class="s-cl-page__clip"><div class="s-cl-page__tcard"><ol class="s-cl-page__steps"></ol></div></div></div></div><div class="s-cl-page__prose"></div>');
    r.think.remove(); $('.s-cl-page__amain', r.msg).appendChild(a); r.prose = $('.s-cl-page__prose', a);
    syncSteps($('.s-cl-page__steps', a), steps(true));
    $('.s-cl-page__chip', a).addEventListener('click', function () { var open = this.getAttribute('aria-expanded') !== 'true'; this.setAttribute('aria-expanded', String(open)); $('.s-cl-page__fold', a).classList.toggle('is-open', open); $('.s-cl-page__fold',a).setAttribute('aria-hidden',String(!open)); });
  }
  function answer(s) {                    // first word: the thinking leaves in 0.12 s, the answer fades in over 0.25 s, the text streams in chunks
    var r = run, ANSWER = r.result.text, t = 0, n = 0, SIZE = [38, 54, 26, 61, 44, 31, 57, 47], GAP = [170, 210, 130, 200, 180, 130, 200];
    r.firstAt = s; clearInterval(r.tick); r.think.classList.add('is-out');
    later(reduce ? 0 : 120, function () { mount(); r.last = performance.now(); r.raf = requestAnimationFrame(loop); });
    for (var i = 0; i < ANSWER.length;) { var c = ANSWER.slice(i, i + SIZE[n % 8]); i += c.length; later(reduce ? 0 : t, function (chunk) { r.target += chunk; }.bind(null, c)); t += GAP[n++ % 7]; }
    later(reduce ? 0 : t + 90, function () { r.streaming = false; r.done = true; });   // done: the glow fades, Stop turns back into Send
  }
  function revealed() {
    var r=run;
    if (!r || r.after) return;
    r.msg.classList.replace('is-live','is-gone');
    r.after=el('div','s-cl-page__after');
    const sugs=el('div','s-cl-page__sugs'), foot=el('div','s-cl-page__foot');
    r.result.suggestions.forEach((q,i)=>{
      const b=el('button','s-cl-page__sug');
      b.style.setProperty('--d',(0.15+i*0.07)+'s');
      b.textContent=q;
      b.onclick=()=>ask(q);
      sugs.append(b);
    });
    const action=r.result.action;
    if(action && routes.has(action.route)){
      const open=el('a','s-cl-page__action');
      open.href=routes.get(action.route)+(action.tab?'#'+action.tab:'');
      open.textContent=action.label;foot.append(open);
    }
    const copy=el('button','s-cl-page__copy',svg('copy')+'Copy');
    copy.onclick=async()=>{
      const plain=r.result.text.replace(/\[\[\w+:\s*([^\]]*?)\]\]/g,'$1').replace(/\*\*/g,'');
      try{
        await navigator.clipboard.writeText(plain);
        copy.innerHTML=svg('check')+'Copied';
        setTimeout(()=>copy.innerHTML=svg('copy')+'Copy',1600);
      }catch{
        const selection=window.getSelection(), range=document.createRange();
        range.selectNodeContents(r.prose);selection.removeAllRanges();selection.addRange(range);
        SW.toast('Answer selected. Use Copy on your device.');
      }
    };
    foot.append(copy);
    r.after.append(sugs,foot);
    $('.s-cl-page__amain',r.msg).append(r.after);
    busy(false);stick();
  }
  function cancelRun(){
    if(!run)return;
    run.timers.forEach(clearTimeout);clearInterval(run.tick);cancelAnimationFrame(run.raf);
    run.streaming=false;run.cancelled=true;
  }
  function stopRun(reason='Stopped.'){
    if(!run||run.after)return;
    cancelRun();
    run.think.remove();run.caret.remove();
    run.msg.classList.replace('is-live','is-gone');
    const retry=el('button','s-cl-page__retry','Retry');
    const q=run.q;
    retry.onclick=()=>ask(q);
    run.after=el('div','s-cl-page__err','<p>'+esc(reason)+'</p>');
    run.after.append(retry);
    $('.s-cl-page__amain',run.msg).append(run.after);
    busy(false);stick();
  }
  function reset(){
    cancelRun(); run=null;topic='';busy(false);newTab('overview');
    col.replaceChildren();col.hidden=true;welcome.hidden=false;fresh.hidden=true;
    scroll.scrollTop=0;input.value='';resizeInput();input.focus({preventScroll:true});
  }
  const tabs=Array.from(page.querySelectorAll('.s-cl-page__pill'));
  function newTab(name){
    tab=name;
    tabs.forEach((btn,i)=>{
      const on=(i===0)===(name==='overview');
      btn.setAttribute('aria-selected',String(on));btn.tabIndex=on?0:-1;
    });
    const grid=$('.s-cl-page__tiles');
    grid.setAttribute('aria-label',name==='overview'?'Overview':'Usage');
    const devices=$('.s-cl-page__devices');
    if(!reading){grid.replaceChildren();devices.replaceChildren();return}
    const tiles=ClaudiaAnswers.tiles(tab,reading);
    tiles.forEach((m,i)=>{
      let b=grid.children[i];
      if(!b){b=el('button','s-cl-page__tile2'); b.type='button';grid.append(b)}
      b.title=m.question;
      const value='s-cl-page__tv';
      b.replaceChildren(el('span','s-cl-page__tl',esc(m.label)),el('span',value+(m.tone?' '+value+'--'+m.tone:''),esc(m.value)),el('span','s-cl-page__th',esc(m.hint)));
      b.onclick=()=>ask(m.question);
    });
    if(!reading.devices.length) {
      devices.textContent=reading.total==null?'Device list unavailable.':'No devices reported.';
      $('.s-cl-page__cfoot').textContent='Select a reading to ask about it.';
      return;
    }
    $('.s-cl-page__cfoot').textContent='Select a reading to ask about it or a square to view a device.';
    const group=el('div','s-cl-page__sq');
    const byBand=new Map();
    const selected=devices.contains(document.activeElement)?document.activeElement.title:null;
    let restore;
    for(const d of reading.devices){
      const active=['associated','reachable'].includes(d.status);
      const band=d.status==='associated'?(d.band||'Wi-Fi'):active?'LAN':'Unconfirmed';
      if(!byBand.has(band)){
        const row=el('div','s-cl-page__sqrow'),squares=el('div','s-cl-page__squares');
        row.append(el('span','s-cl-page__sqlab',esc(band)),squares);
        group.append(row);byBand.set(band,squares);
      }
      const b=el('button','s-cl-page__device',active?'<i></i>':'<i class="is-n"></i>');
      b.type='button';b.title=d.name+' · '+band;
      b.setAttribute('aria-label','View '+b.title);
      if(b.title===selected)restore=b;
      b.onclick=()=>{
        const facts=[['Status',{associated:'Associated',reachable:'Recently reachable',cached:'Cached',lease:'Lease only'}[d.status]],['Address',d.ip],['MAC',d.mac]];
        if(d.status==='associated')facts.push(['Band',d.band],['Signal',d.signal==null?'—':d.signal+' dBm'],['Connected for',d.connected],['Downloaded',d.download],['Uploaded',d.upload]);
        SW.dialog(d.name,SW.facts(facts)+'<footer>'+SW.link('devices','View devices')+'<button class="btn" data-dismiss>Close</button></footer>');
      };
      byBand.get(band).append(b);
    }
    const legend=el('div','s-cl-page__legend','<span><i></i>'+reading.total+' connected</span><span><i class="is-n"></i>'+(reading.devices.length-reading.total)+' unconfirmed</span>');
    devices.replaceChildren(group,legend);
    restore?.focus({preventScroll:true});
  }
  tabs.forEach((btn,index)=>{
    btn.onclick=()=>newTab(index?'usage':'overview');
    btn.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();
      const next=tabs[e.key==='Home'?0:e.key==='End'?1:1-index];
      next.click();next.focus({preventScroll:true});
    };
  });
  function resizeInput(){
    input.style.height='auto';
    const height=input.scrollHeight;
    input.style.height=Math.min(height,160)+'px';
    input.style.overflowY=height>160?'auto':'hidden';
    send.disabled=!input.value.trim();
  }
  scroll.addEventListener('scroll',()=>{pinned=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<100},{passive:true});
  input.addEventListener('input',resizeInput);
  input.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
      e.preventDefault();if(!send.hidden&&!send.disabled)send.click();
    }
  });
  form.onsubmit=e=>{
    e.preventDefault();const q=input.value.trim();
    if(send.hidden||!q)return;
    input.value='';resizeInput();ask(q);
  };
  stopBtn.onclick=()=>{stopRun();input.focus({preventScroll:true})};
  fresh.onclick=reset;
  $('.s-cl-page__mic').onclick=()=>{
    const phrases=['Why is my connection slow?','How do I change my Wi-Fi name?','Who is connected to my network?'];
    const dialog=SW.dialog('Sample questions','<p class="muted">Select a question to edit before sending. The microphone stays off.</p>'+phrases.map(q=>'<button type="button" class="linkrow voice-sample">'+esc(q)+'</button>').join(''));
    dialog.querySelectorAll('.voice-sample').forEach(b=>b.onclick=()=>{
      input.value=(input.value.trim()+' '+b.textContent).trim().slice(0,input.maxLength);
      resizeInput();dialog.close();input.focus({preventScroll:true});
    });
  };
  resizeInput();
  return {
    update(data,status){
      reading=data;
      const badge=$('.s-cl-page__live');
      badge.lastChild.textContent=' '+status;
      badge.classList.toggle('is-limited',status!=='Live data');
      if(!welcome.hidden)newTab(tab);
    },
    destroy(){cancelRun();clearTimeout(beam.sT);reading=null;col.replaceChildren();input.value=''}
  };
 }
 return {mount,update,clear};
})();
