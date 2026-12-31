'use strict';
// Exercise the shipped early appearance script with browser preferences in memory.
// Browser paint, drawer behavior and actual computed colors are checked by neon-vm.py.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const read = file => fs.readFileSync(path.join(__dirname, '../files', file), 'utf8');
const asset = file => read('www/luci-static/simplify/' + file);
const apply = new Function('document', 'localStorage', 'matchMedia', 'ICONS', asset('appearance.js'));
const key = 'simplify.luci.appearance';
const themes = ['Frost', 'Graphite', 'Midnight', 'Auto'];
const accents = ['Lime', 'Mint', 'Teal', 'Cyan', 'Brand', 'Spectrum'];

function preferences(initial, dark=false) {
  let saved = typeof initial === 'string' ? initial : JSON.stringify(initial);
  const root = {dataset:{}};
  const document = {
    documentElement: root,
    querySelector(){return null},
    querySelectorAll(){return []},
    getElementById(id){return id === 'appearance' ? dialog : null},
    addEventListener(name, cb){this[name] = cb}
  };
  const button = {}, dialog = {addEventListener(name, cb){this[name] = cb}};
  const localStorage = {
    getItem(name){assert.equal(name, key);return saved},
    setItem(name, value){assert.equal(name, key);saved = value}
  };
  const media = {matches:dark, addEventListener(name, cb){this[name] = cb}};
  apply(document, localStorage, () => media, {});
  document.querySelector = selector => selector === '[data-look]' ? button : null;
  document.DOMContentLoaded();
  const choose = (pref, value) => {
    assert.ok(dialog.innerHTML.includes('data-pref="'+pref+'" value="'+value+'"'), pref+' '+value);
    const selected = {dataset:{pref}, value, hasAttribute(){return false}, setAttribute(k,v){this[k]=v}};
    selected.parentNode = {children:[selected]};
    dialog.click({target:{closest(){return selected}}});
    assert.equal(selected['aria-pressed'], 'true');
  };
  return {data:root.dataset, choose, saved:()=>JSON.parse(saved),
    setDark(value){media.matches = value;media.change()}};
}

test('legacy appearance preferences survive an upgrade and default to Standard', () => {
  const {data} = preferences({theme:'Midnight',accent:'Teal'});
  assert.equal(data.theme, 'midnight');
  assert.equal(data.accent, 'teal');
  assert.equal(data.surface, 'standard');
  assert.equal(data.product, undefined);
});

test('malformed or unknown appearance values fall back to Frost, Lime and Standard', () => {
  for (const value of ['{', 'null', {theme:'invalid',accent:'other',surface:'old'}]) {
    const {data} = preferences(value);
    assert.equal(data.theme, 'frost');
    assert.equal(data.accent, 'lime');
    assert.equal(data.surface, 'standard');
  }
});

test('all theme, accent and surface combinations persist between LuCI pages', () => {
  const prefs = preferences();
  for (const theme of themes) for (const accent of accents) for (const surface of ['glass','standard']) {
    prefs.choose('theme',theme);
    prefs.choose('accent',accent);
    prefs.choose('surface',surface);
    const restored = preferences(prefs.saved());
    for (const {data} of [prefs, restored]) {
      assert.equal(data.theme, theme === 'Auto' ? 'frost' : theme.toLowerCase());
      assert.equal(data.accent, accent.toLowerCase());
      assert.equal(data.surface, surface);
      assert.equal(data.product, surface === 'glass' ? 'website-neon' : undefined);
    }
  }
});

test('Auto follows the color scheme without dropping the surface or accent', () => {
  const prefs = preferences({theme:'Auto',accent:'Spectrum',surface:'glass'}, true);
  assert.equal(prefs.data.theme,'graphite');
  prefs.setDark(false);
  assert.equal(prefs.data.theme,'frost');
  assert.equal(prefs.data.surface,'glass');
  assert.equal(prefs.data.accent,'spectrum');
});

test('Frost + Lime uses ink only on the expanded sidebar and keeps login and compact logos unbacked', () => {
  const css = asset('ui.css');
  assert.match(css, /\[data-theme=frost\]\[data-accent=lime\] \.navhead \.brand\s*\{background:var\(--ink\)/);
  assert.doesNotMatch(css, /\[data-theme=frost\]\[data-accent=lime\]\s+\.brand\s*\{/);
  assert.doesNotMatch(css, /\.sign-brand\s*(?:::?(?:before|after))?\s*\{[^}]*(?:background|box-shadow)/);
  assert.match(css, /\.compact #nav \.mark\s*\{[^}]*background:var\(--accent-fill\)/);
  assert.doesNotMatch(css, /\[data-theme=frost\]\[data-accent=lime\][^{]*\.mark\b/);
  assert.doesNotMatch(css, /\.navhead\s*>\s*div\s*(?:::?before)?\s*\{[^}]*background/);
  assert.match(css, /\[data-accent=spectrum\] #nav \.mark\s*\{background:var\(--spectrum-mark\)/);
  assert.match(css, /--spectrum-mark:\s*radial-gradient/);
  assert.match(asset('assets/tokens.css'), /\[data-accent="lime"\]\s*\{[^}]*--accent-fill:\s*#d4f54a/i);
});

test('new read-only LuCI views require the existing status ACL and use the protected template', () => {
  const menu = JSON.parse(read('usr/share/luci/menu.d/luci-app-simplify.json'));
  assert.ok(!menu['admin/simplify/sharing']);
  for (const id of ['support','mobile','mesh']) {
    const route = menu['admin/simplify/' + id];
    assert.deepEqual(route.action, {type:'template',path:'simplify/dashboard'});
    assert.deepEqual(route.depends.acl, ['luci-app-simplify']);
  }
  const acl = JSON.parse(read('usr/share/rpcd/acl.d/luci-app-simplify.json'));
  assert.equal(acl['luci-app-simplify'].write, undefined);
});

test('navigation places Smarter WiFi after Overview with Ask Claudia before Your Smarter WiFi', () => {
  const template = read('usr/share/ucode/luci/template/simplify/dashboard.ut');
  const nav = template.slice(template.indexOf('<nav '),template.indexOf('</nav>'));
  assert.match(nav,/Overview[\s\S]*dashboard[\s\S]*Smarter WiFi[\s\S]*support[\s\S]*'host'[\s\S]*Connection[\s\S]*mobile[\s\S]*mesh/);
  assert.match(nav,/\['host','wifi-plus','Your Smarter WiFi',can_host\]/);
  assert.doesNotMatch(template,/Internet sharing|'sharing'/);
  assert.doesNotMatch(template, /(?:router-data|app|boot|verify)\.js"/);
  assert.match(template, /dispatcher\.build_url\('admin\/logout'\)/);
});
