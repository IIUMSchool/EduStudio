/* Edu Studio - student page. Very light on purpose: no library, no live connection, one small request.
   The answer is kept on the device for a few hours, so opening the page again usually needs no request at all.
   The database function student_view (update-v14.sql) decides what a student ID may show. */

const KEY = 'edu.student';
const FRESH_MS = 6 * 3600 * 1000;      // use the kept copy for 6 hours
const REFRESH_GAP_MS = 60 * 1000;      // the Refresh button works once a minute
const DAYS = [['Mo', 'Mon'], ['Tu', 'Tue'], ['We', 'Wed'], ['Th', 'Thu'], ['Fr', 'Fri']];
/* The same period times as rules-engine.js (TT_BASE and TT_FRIDAY): change both together. */
const TIMES = ['08:30-08:45', '08:45-09:45', '09:45-10:45', '10:45-11:15', '11:15-12:15', '12:15-13:15', '13:15-14:15', '14:15-15:15', '15:15-16:15', '16:15-16:30'];
const FRIDAY = ['08:30-08:45', '09:15-09:45', '09:45-10:15', '10:15-10:45', '10:45-11:15', '11:15-11:45', '11:45-12:15', '12:15-12:45', '', ''];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let me = null, day = DAYS[Math.min(4, Math.max(0, new Date().getDay() - 1))][0];

const stores = () => { try { return [localStorage, sessionStorage]; } catch (e) { return []; } };
function read() { for (const s of stores()) { try { const v = JSON.parse(s.getItem(KEY)); if (v && v.data) return { ...v, keep: s === localStorage }; } catch (e) { /* ignored */ } } return null; }
function forget() { stores().forEach((s) => { try { s.removeItem(KEY); } catch (e) { /* ignored */ } }); }
function save() { forget(); try { (me.keep ? localStorage : sessionStorage).setItem(KEY, JSON.stringify({ data: me.data, at: me.at })); } catch (e) { /* storage blocked */ } }

/** The database address and public key, read from the one settings file without loading the whole library. */
let conf = null;
async function config() {
  if (conf) return conf;
  const t = await (await fetch('supabase-config.js')).text();
  const pick = (n) => (t.match(new RegExp(`${n}\\s*=\\s*'([^']+)'`)) || [])[1] || '';
  conf = { url: pick('SUPABASE_URL'), key: pick('SUPABASE_PUBLISHABLE_KEY') };
  return conf;
}
async function ask(id) {
  const c = await config();
  const r = await fetch(`${c.url}/rest/v1/rpc/student_view`, { method: 'POST', headers: { apikey: c.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_id: id }) });
  if (r.status === 404) return { error: 'off' };
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
const TEXT = {
  unknown: 'That student ID was not found. Check it and try again.',
  wait: 'Too many wrong tries from this network. Please wait 15 minutes.',
  off: 'The student page is not open right now.',
  net: 'Could not reach Edu Studio. Check the internet and try again.'
};

function showLogin(msg = '') {
  me = null;
  $('#page').hidden = true; $('#page').innerHTML = '';
  $('#login').hidden = false;
  $('#err').hidden = !msg; $('#err').textContent = msg;
}
function lessonsHtml() {
  const list = me.data.lessons.filter((l) => l.d === day).sort((a, b) => a.p - b.p);
  const t = day === 'Fr' ? FRIDAY : TIMES;
  return list.map((l) => `<li><span class="t">${esc(t[l.p] || '')}</span><div><b>${esc(l.s)}</b><br><span class="muted">${esc([l.t, l.v].filter(Boolean).join(' - '))}</span></div></li>`).join('') || '<li class="muted">No lessons listed for this day.</li>';
}
function dateText(s) { const d = new Date(s + 'T00:00:00'); return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }); }
function show(note = '') {
  const d = me.data;
  $('#login').hidden = true;
  const page = $('#page');
  page.hidden = false; page.style.cssText = 'display:grid;gap:14px';
  page.innerHTML = `
    <section class="card"><h1>${esc(d.id)}${d.initials ? ` (${esc(d.initials)})` : ''}</h1>
      <p>Class <b>${esc(d.class)}</b>${d.homeroom ? ` - Homeroom teacher: ${esc(d.homeroom)}` : ''}</p>
      <p class="muted">Updated ${esc(new Date(me.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}. Something wrong? Tell your homeroom teacher.</p>
      ${note ? `<p class="bad">${esc(note)}</p>` : ''}
      <div class="row"><button type="button" id="refresh">Refresh</button><button type="button" id="out">Sign out</button></div></section>
    <section class="card"><h2>Timetable</h2><div class="days">${DAYS.map(([k, n]) => `<button type="button" data-day="${k}" aria-pressed="${k === day}">${n}</button>`).join('')}</div><ul id="lessons">${lessonsHtml()}</ul></section>
    ${d.exams ? `<section class="card"><h2>Exams</h2><ul>${d.exams.map((e) => `<li><span class="t">${esc(e.a)}${e.b ? '-' + esc(e.b) : ''}</span><div><b>${esc(e.s)}</b>${e.n && e.n !== 'Paper 1' ? ' ' + esc(e.n) : ''}<br><span class="muted">${esc([e.d ? dateText(e.d) : '', e.v].filter(Boolean).join(' - '))}</span></div></li>`).join('') || '<li class="muted">No exams scheduled yet.</li>'}</ul></section>` : ''}
    <section class="card"><h2>Subjects</h2><ul>${d.subjects.map((s) => `<li><div><b>${esc(s.name)}</b><br><span class="muted">${esc(s.teacher || 'Teacher not set yet')}</span></div></li>`).join('') || '<li class="muted">No subjects yet.</li>'}</ul></section>`;
}

async function load(id, keep) {
  const r = await ask(id);
  if (r.error) return r.error;
  me = { data: r, at: Date.now(), keep };
  save(); show();
  return '';
}

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = $('#go'), id = $('#sid').value.trim();
  if (!id) return;
  b.disabled = true; $('#err').hidden = true;
  let err;
  try { err = await load(id, $('#keep').checked); } catch (x) { err = 'net'; }
  b.disabled = false;
  if (err) showLogin(TEXT[err] || TEXT.net); else $('#sid').value = '';
});
$('#page').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.day) {
    day = b.dataset.day;
    document.querySelectorAll('[data-day]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.day === day)));
    $('#lessons').innerHTML = lessonsHtml();
  } else if (b.id === 'out') { forget(); showLogin(); }
  else if (b.id === 'refresh') {
    if (Date.now() - me.at < REFRESH_GAP_MS) { show('This is already up to date.'); return; }
    b.disabled = true;
    await renew();
  }
});
/** Reads the record again; without internet the kept copy stays on screen. */
async function renew() {
  const old = me;
  try {
    const err = await load(old.data.id, old.keep);
    if (err === 'unknown' || err === 'off') { forget(); showLogin(TEXT[err]); } else if (err) show(TEXT[err]);
  } catch (x) { me = old; show('No connection. Showing the last saved copy.'); }
}

me = read();
if (!me) showLogin();
else { show(); if (Date.now() - me.at > FRESH_MS) renew(); }
