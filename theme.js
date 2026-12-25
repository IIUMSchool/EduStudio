/* Edu Studio - per-device colour and light/dark mode, plus the school-wide font.
   Loaded as a classic script in <head> so the choices are applied before the page paints.
   Colour and light/dark are stored in this browser only (localStorage).
   The font is chosen by the admin in Settings for everyone; a copy is kept here so the page does not flash. */
(function () {
  'use strict';
  var KEY = 'iism.theme', MODE = 'iism.mode', FONT = 'iism.font', OWNFONT = 'iism.font.own';
  var DEFAULT_HEX = '#79553a';
  var PRESETS = [
    { name: 'Manuscript brown (default)', hex: '#79553a' },
    { name: 'Teal', hex: '#0f5f5a' },
    { name: 'Navy', hex: '#1d3f7a' },
    { name: 'Indigo', hex: '#3f3fa3' },
    { name: 'Purple', hex: '#6b3fa0' },
    { name: 'Rose', hex: '#b03a6b' },
    { name: 'Crimson', hex: '#a82a2a' },
    { name: 'Orange', hex: '#b5560f' },
    { name: 'Olive', hex: '#5d6b1f' },
    { name: 'Green', hex: '#1f7a3d' },
    { name: 'Slate', hex: '#3d4f5c' }
  ];

  var FONTS = {
    comfortaa: { name: 'Comfortaa (rounded)', stack: "'Comfortaa', 'Nunito', system-ui, sans-serif", css: 'Comfortaa:wght@400;600;700' },
    nunito: { name: 'Nunito (soft)', stack: "'Nunito', system-ui, sans-serif", css: 'Nunito:wght@400;600;700' },
    inter: { name: 'Inter (clean)', stack: "'Inter', system-ui, sans-serif", css: 'Inter:wght@400;600;700' },
    lora: { name: 'Lora (serif)', stack: "'Lora', Georgia, 'Times New Roman', serif", css: 'Lora:wght@400;600;700' },
    atkinson: { name: 'Atkinson Hyperlegible (easy to read)', stack: "'Atkinson Hyperlegible', system-ui, sans-serif", css: 'Atkinson+Hyperlegible:wght@400;700' },
    system: { name: 'Your device font', stack: "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif", css: '' }
  };
  var SIZES = { s: { name: 'Small', px: 14 }, m: { name: 'Normal', px: 15 }, l: { name: 'Large', px: 17 } };

  function validHex(h) { return typeof h === 'string' && /^#[0-9a-fA-F]{6}$/.test(h); }

  function hexToHsl(hex) {
    var r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, h = 0, s = 0, d = max - min;
    if (d) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: h, s: s * 100, l: l * 100 };
  }
  function hsl(h, s, l) { return 'hsl(' + Math.round(h) + ', ' + Math.round(s) + '%, ' + Math.round(l) + '%)'; }

  function get() { try { var v = localStorage.getItem(KEY); return validHex(v) ? v : DEFAULT_HEX; } catch (e) { return DEFAULT_HEX; } }
  function getMode() { try { var m = localStorage.getItem(MODE); return m === 'dark' || m === 'light' ? m : 'auto'; } catch (e) { return 'auto'; } }
  function isDark() {
    var m = getMode();
    if (m === 'auto') return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    return m === 'dark';
  }

  /** Applies the accent colour and the light or dark look. */
  function apply() {
    var hex = get(), dark = isDark();
    var root = document.documentElement;
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    var st = root.style;
    var keys = ['--teal-900', '--teal-700', '--teal-600', '--teal-100', '--teal-50', '--header-bg'];
    var isDefault = hex.toLowerCase() === DEFAULT_HEX;
    var headerCol = dark ? '#241f1a' : '#302923';
    if (isDefault) {
      keys.forEach(function (k) { st.removeProperty(k); });
    } else {
      var c = hexToHsl(hex);
      var s = Math.max(22, Math.min(c.s, 80));
      if (!dark) {
        var l700 = Math.max(20, Math.min(c.l, 36));
        headerCol = hsl(c.h, Math.min(s, 40), Math.max(l700 - 14, 9));
        st.setProperty('--teal-900', hsl(c.h, s, Math.max(l700 - 10, 8)));
        st.setProperty('--teal-700', hsl(c.h, s, l700));
        st.setProperty('--teal-600', hsl(c.h, s, Math.min(l700 + 8, 46)));
        st.setProperty('--teal-100', hsl(c.h, Math.min(s, 55), 92));
        st.setProperty('--teal-50', hsl(c.h, Math.min(s, 45), 96));
        st.setProperty('--header-bg', headerCol);
      } else {
        headerCol = hsl(c.h, Math.min(s, 30), 12);
        st.setProperty('--teal-900', hsl(c.h, Math.min(s, 55), 84));
        st.setProperty('--teal-700', hsl(c.h, Math.min(s, 60), 68));
        st.setProperty('--teal-600', hsl(c.h, Math.min(s, 55), 60));
        st.setProperty('--teal-100', hsl(c.h, Math.min(s, 35), 24));
        st.setProperty('--teal-50', hsl(c.h, Math.min(s, 30), 18));
        st.setProperty('--header-bg', headerCol);
      }
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', headerCol.charAt(0) === '#' ? headerCol : hex);
  }

  function set(hex) {
    if (!validHex(hex)) hex = DEFAULT_HEX;
    try { if (hex.toLowerCase() === DEFAULT_HEX) localStorage.removeItem(KEY); else localStorage.setItem(KEY, hex); } catch (e) { /* storage blocked */ }
    apply();
  }
  /** mode: 'light' | 'dark' | 'auto' */
  function setMode(m) {
    try { if (m === 'light' || m === 'dark') localStorage.setItem(MODE, m); else localStorage.removeItem(MODE); } catch (e) { /* storage blocked */ }
    apply();
    try { document.dispatchEvent(new CustomEvent('iism-mode')); } catch (e) { /* ignored */ }
  }
  function toggleMode() { setMode(isDark() ? 'light' : 'dark'); }

  /* ----- font (school-wide, chosen by the admin) ----- */
  function getFont() {
    try { var v = JSON.parse(localStorage.getItem(FONT) || 'null'); if (v && FONTS[v.f]) return { f: v.f, s: SIZES[v.s] ? v.s : 'm' }; } catch (e) { /* ignored */ }
    return { f: 'comfortaa', s: 'm' };
  }
  function loadFontCss(key) {
    var f = FONTS[key];
    if (!f || !f.css || document.getElementById('font-' + key)) return;
    var l = document.createElement('link');
    l.id = 'font-' + key; l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=' + f.css + '&display=swap';
    document.head.appendChild(l);
  }
  function applyFont(f, s, remember) {
    if (!FONTS[f]) f = 'comfortaa';
    if (!SIZES[s]) s = 'm';
    loadFontCss(f);
    var st = document.documentElement.style;
    st.setProperty('--font', FONTS[f].stack);
    st.setProperty('--font-size', SIZES[s].px + 'px');
    if (remember) { try { localStorage.setItem(FONT, JSON.stringify({ f: f, s: s })); } catch (e) { /* storage blocked */ } }
  }

  /* ----- font chosen by the person themselves (wins over the school default) ----- */
  function getOwnFont() {
    try { var v = JSON.parse(localStorage.getItem(OWNFONT) || 'null'); if (v && FONTS[v.f]) return { f: v.f, s: SIZES[v.s] ? v.s : 'm' }; } catch (e) { /* ignored */ }
    return null;
  }
  function setOwnFont(f, s) {
    if (!FONTS[f]) f = 'comfortaa';
    if (!SIZES[s]) s = 'm';
    try { localStorage.setItem(OWNFONT, JSON.stringify({ f: f, s: s })); } catch (e) { /* storage blocked */ }
    applyFont(f, s, false);
  }
  function clearOwnFont() { try { localStorage.removeItem(OWNFONT); } catch (e) { /* storage blocked */ } }

  window.IISMTheme = {
    PRESETS: PRESETS, DEFAULT: DEFAULT_HEX, FONTS: FONTS, SIZES: SIZES,
    get: get, set: set, apply: apply, validHex: validHex,
    getMode: getMode, setMode: setMode, toggleMode: toggleMode, isDark: isDark,
    getFont: getFont, applyFont: applyFont, getOwnFont: getOwnFont, setOwnFont: setOwnFont, clearOwnFont: clearOwnFont
  };
  var fs = getOwnFont() || getFont();
  applyFont(fs.f, fs.s, false);
  apply();
  if (window.matchMedia) {
    try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { if (getMode() === 'auto') apply(); }); } catch (e) { /* old browser */ }
  }
})();
