'use strict';
// NEON single-setting controls. Keep the form's value, input and change events
// together so existing draft, validation and confirmation logic still applies.
const Segments = (() => {
  const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replaceAll('>','&gt;').replaceAll('"','&quot;');

  function group(id, label, options, current) {
    const buttons = options.map(([value,text,disabled]) =>
      '<button type="button" value="'+escape(value)+'" aria-pressed="'+(String(current)===String(value))+'"'+
      (disabled?' disabled':'')+'>'+escape(text)+'</button>').join('');
    return '<div class="segment range" role="group" aria-label="'+escape(label)+'" data-segment="'+escape(id)+'">'+
      '<input type="hidden" hidden id="'+escape(id)+'" value="'+escape(current)+'">'+buttons+'</div>';
  }

  function field(id,label,options,current) {
    return '<div class="ns-field segment-field"><span>'+escape(label)+'</span>'+
      group(id,label,options,current)+'</div>';
  }

  function set(id,value) {
    const input=document.getElementById(id);
    input.value=value;
    for (const button of input.parentElement.querySelectorAll('button'))
      button.setAttribute('aria-pressed', String(button.value===input.value));
    return input;
  }

  document.addEventListener('click', event => {
    const button=event.target.closest('[data-segment] > button');
    if (!button || button.matches(':disabled,[aria-pressed=true]')) return;
    const input=set(button.parentElement.dataset.segment, button.value);
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
  });

  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        !['Home','End','ArrowLeft','ArrowRight'].includes(event.key)) return;
    const button=event.target.closest('.segment > button');
    if (!button) return;
    const buttons=[...button.parentElement.querySelectorAll('button:enabled')];
    const delta=(event.key==='ArrowRight'?1:-1)*(getComputedStyle(button).direction==='rtl'?-1:1);
    const next=event.key==='Home'?buttons[0]:event.key==='End'?buttons.at(-1):
      buttons[(buttons.indexOf(button)+delta+buttons.length)%buttons.length];
    if (!next) return;
    event.preventDefault();
    next.focus();
    if (next!==button) next.click();
  });
  return {group,field,set};
})();
