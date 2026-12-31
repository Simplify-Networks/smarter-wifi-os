'use strict';
function neonControls(){
  const root=document.documentElement;
  const solid=getComputedStyle(root).getPropertyValue('--accent').trim();
  const gradient=['brand','spectrum'].includes(root.dataset.accent);
  const stops=gradient?[...document.querySelectorAll('#neon-stroke stop')].map(e=>
    '<stop offset="'+e.getAttribute('offset')+'" stop-color="'+getComputedStyle(e).stopColor+'"/>').join(''):'';
  const fill=gradient?'url(#a)':solid;
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke-linecap="round">'+
    '<defs><linearGradient id="a">'+stops+'</linearGradient></defs>'+
    '<path d="m5 8 5 5 5-5" stroke="#171a20" opacity=".36" stroke-width="2.7"/>'+
    '<path d="m5 8 5 5 5-5" stroke="'+fill+'" stroke-width="1.35"/></svg>';
  root.style.setProperty('--select-icon','url("data:image/svg+xml,'+encodeURIComponent(svg)+'")');
}

(() => {
  const key = 'simplify.luci.appearance', root = document.documentElement;
  const themes = ['Frost','Graphite','Midnight','Auto'];
  const accents = ['Lime','Mint','Teal','Cyan','Brand','Spectrum'];
  const media = matchMedia('(prefers-color-scheme: dark)');
  let selected = {};
  try { selected = JSON.parse(localStorage.getItem(key)) || {}; } catch (_) {}
  let theme = themes.includes(selected.theme) ? selected.theme : 'Frost';
  let accent = accents.includes(selected.accent) ? selected.accent : 'Lime';
  let surface = selected.surface === 'glass' ? 'glass' : 'standard';
  const icon = (name, size=19) => '<svg class="ico" aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">'+(ICONS[name]||'')+'</svg>';
  function apply(){
    root.dataset.theme = theme==='Auto' ? media.matches?'graphite':'frost' : theme.toLowerCase();
    root.dataset.accent = accent.toLowerCase();
    root.dataset.surface = surface;
    if(surface==='glass') root.dataset.product='website-neon';
    else delete root.dataset.product;
    if(document.body)neonControls();
    const trigger = document.querySelector('.login [data-look]');
    if(trigger) trigger.innerHTML = icon(theme==='Auto'?'monitor':theme==='Frost'?'sun':'moon',18)+'<span>'+theme+'</span>'+icon('chevron-down',15);
  }
  apply();
  media.addEventListener('change',apply);
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('i[data-icon]').forEach(node => node.outerHTML=icon(node.dataset.icon));
    apply();
    const dialog = document.getElementById('appearance');
    const pwToggle = document.getElementById('show-pw');
    if (pwToggle) pwToggle.addEventListener('click', () => {
      const pw = document.getElementById('luci_password');
      const show = pw.type==='password';
      pw.type = show?'text':'password';
      pwToggle.setAttribute('aria-label',show?'Hide password':'Show password');
      pwToggle.innerHTML = icon(show?'eye-off':'eye');
    });
    const choose = (list,prop,pick) => list.map((s,i) => {
      const color = i<4 ? '--accent-'+s.toLowerCase() : i===4?'--gradient-brand':'--gradient-neon';
      const sample = prop==='accent'?'<i style="background:var('+color+')"></i>':'';
      const label=prop==='surface' ? (s==='glass'?'Liquid Glass':'Standard') : s;
      return '<button type="button" data-pref="'+prop+'" value="'+s+'" aria-pressed="'+(s===pick)+'">'+sample+label+'</button>';
    }).join('');
    if(!dialog) return;
    dialog.innerHTML = '<header class="spread"><h2 id="look-title">Appearance</h2><button class="iconbtn" aria-label="Close" data-close>'+icon('x')+'</button></header>'+
      '<h3>Theme</h3><div class="choices segment range" role="group" aria-label="Theme">'+choose(themes,'theme',theme)+'</div>'+
      '<h3>Surface</h3><div class="choices segment range" role="group" aria-label="Surface">'+choose(['standard','glass'],'surface',surface)+'</div>'+
      '<h3>Accent colour</h3><div class="swatches" role="group" aria-label="Accent colour">'+choose(accents,'accent',accent)+'</div>'+
      '<footer><button class="btn primary" data-close>Done</button></footer>';
    document.querySelector('[data-look]').onclick = () => dialog.showModal();
    dialog.addEventListener('click', ev=>{
      if(ev.target===dialog){
        const box=dialog.getBoundingClientRect();
        if(ev.clientX<box.left||ev.clientX>box.right||ev.clientY<box.top||ev.clientY>box.bottom)dialog.close();
        return;
      }
      const button = ev.target.closest('button');
      if(!button)return;
      if(button.hasAttribute('data-close'))return dialog.close();
      const pref=button.dataset.pref;
      if(pref==='theme')theme=button.value;
      else if(pref==='accent')accent=button.value;
      else if(pref==='surface')surface=button.value;
      else return;
      for(const option of button.parentNode.children)option.setAttribute('aria-pressed',option===button?'true':'false');
      apply();
      try{localStorage.setItem(key,JSON.stringify({theme,accent,surface}))}catch(_){}
    });
  });
})();
