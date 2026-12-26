/* Edu Studio Marks - side app. Same database and same sign-in as Edu Studio.
   Teachers key in raw marks for their own class/group only; everyone signed in can analyse and compare.
   Marks are private: the public cannot read them (the marks functions in the database decide who may). */
import { supabase, IS_CONFIGURED, LOAD_ERROR, MS_PASS, AUTH_ERROR } from './supabase-config.js';
import { normaliseConfig, pct, gradeFor, mean, subjectResult, stats, distribution, rankMap, fmt, parseCell } from './marks-engine.js';
import { openLookPicker, followLook } from './look.js';
import { barChart, groupedBar, lineChart, compareBars, downloadSvgAsPng, PALETTE } from './marks-charts.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TEACHER_KEY = 'iism.teacher';

const GRADES = [7, 8, 9, 10, 11];
const DEFAULT_SCHOOL = 'INTERNATIONAL ISLAMIC SCHOOL MALAYSIA (SECONDARY)';
const DEFAULT_SCHOOL_SUB = 'IIUM SCHOOLS SDN BHD, KL, WILAYAH PERSEKUTUAN';

/* ---------- state ---------- */
const S = {
  staff: [], classes: [], subjects: new Map(), students: [], stuById: new Map(), assigns: [], assess: [],
  cfg: normaliseConfig(null), brand: {}, sem: '', semesters: {}, marks: new Map(), loaded: new Set(), me: null, tab: 'mine', ready: false
};
const V = {
  mine: { teacher: '', open: null, term: '', dirty: new Map() },
  an: { mode: 'class', grade: 8, subject: '', cls: '', term: '', assess: '', view: 'all', sort: 'high' },
  sl: { grade: 8, cls: '', student: '', term: '', compare: 'class', detail: false, chart: true }
};
let renderToken = 0;

/* ---------- small helpers ---------- */
function toast(msg, kind = 'info', ms = 4200) {
  const t = document.createElement('div');
  t.className = `toast toast-${kind}`; t.textContent = msg;
  $('#toast-root').appendChild(t);
  setTimeout(() => t.classList.add('toast-out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}
const modalStack = [];
function openModal({ title, body, wide = false, footer = [], onOpen, onClose }) {
  const back = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">&times;</button></div>
      <div class="modal-body">${body}</div><div class="modal-foot"></div></div>`;
  $('#modal-root').appendChild(wrap);
  const api = { el: wrap, body: $('.modal-body', wrap), close() { const i = modalStack.indexOf(api); if (i < 0) return; modalStack.splice(i, 1); wrap.remove(); if (onClose) onClose(); if (back && back.isConnected) back.focus(); } };
  const foot = $('.modal-foot', wrap);
  footer.forEach((b) => {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn ' + (b.kind === 'primary' ? 'btn-primary' : b.kind === 'danger' ? 'btn-danger' : '');
    btn.textContent = b.label;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try { const r = b.onClick ? await b.onClick(api) : undefined; if (r !== false) api.close(); }
      catch (e) { console.error(e); toast(e && e.message ? e.message : String(e), 'error'); }
      finally { btn.disabled = false; }
    });
    foot.appendChild(btn);
  });
  $('[data-close]', wrap).addEventListener('click', () => api.close());
  modalStack.push(api);
  if (onOpen) onOpen(api);
  const first = $('input:not([readonly]):not([type=checkbox]), select, textarea', api.body);
  if (first) first.focus();
  return api;
}
/** Yes / no question in the same style as the main app. */
function confirmBox(text, okLabel = 'Continue') {
  return new Promise((resolve) => {
    let ok = false;
    openModal({
      title: 'Please confirm', body: `<p class="confirm-text">${esc(text)}</p>`,
      footer: [{ label: 'Cancel' }, { label: okLabel, kind: 'danger', onClick: () => { ok = true; } }],
      onClose: () => resolve(ok)
    });
  });
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modalStack.length) modalStack[modalStack.length - 1].close(); });
function printHtml(html, landscape = false) {
  const root = $('#print-root');
  root.innerHTML = html;
  document.body.classList.add('printing');
  let ps = null;
  if (landscape) { ps = document.createElement('style'); ps.textContent = '@page { size: A4 landscape; margin: 8mm; }'; document.head.appendChild(ps); }
  const done = () => { document.body.classList.remove('printing'); root.innerHTML = ''; if (ps) ps.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 80);
}
function downloadCsv(name, rows) {
  const csv = rows.map((r) => r.map((c) => { const t = String(c ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; }).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' })); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
const opts = (list, sel = '', blank = null) =>
  (blank !== null ? `<option value="">${esc(blank)}</option>` : '') +
  list.map((o) => { const v = typeof o === 'object' ? o.value : o, l = typeof o === 'object' ? o.label : o; return `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(l)}</option>`; }).join('');
const uid = () => 'A' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const isAdmin = () => S.me && S.me.role === 'admin';
const today = () => new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const gchip = (p) => { const g = gradeFor(p, S.cfg.Bands); return g ? `<span class="g-chip${p < S.cfg.PassMark ? ' fail' : ''}">${esc(g)}</span>` : ''; };

/* ---------- database access ---------- */
function creds() { return S.me && S.me.role === 'teacher' ? { p_code: S.me.code, p_pass: S.me.pass } : { p_code: '', p_pass: '' }; }
async function rpc(fn, args = {}) {
  const { data, error } = await supabase.rpc(fn, { ...creds(), ...args });
  if (error) throw new Error(error.message || 'Database error');
  return data;
}
async function fetchAll(table, cols, order, mod) {
  let all = [], from = 0;
  for (;;) {
    let q = supabase.from(table).select(cols).order(order).range(from, from + 999);
    if (mod) q = mod(q);
    const { data, error } = await q;
    if (error) throw error;
    all = all.concat(data || []);
    if (!data || data.length < 1000) break;
    from += 1000;
  }
  return all;
}
async function loadRef() {
  const [staff, classes, subjects, assigns, assess, settings] = await Promise.all([
    fetchAll('staff', 'teacher_code,name,role', 'teacher_code'),
    fetchAll('classes', 'class_id,grade,stream', 'class_id'),
    fetchAll('subjects', 'subject_id,name,whole_grade', 'subject_id'),
    fetchAll('teaching_assignments', '*', 'id', (q) => q.eq('removed', false)),
    fetchAll('assessments', '*', 'created_at'),
    fetchAll('settings', 'id,data', 'id')
  ]);
  const set = new Map(settings.map((r) => [r.id, r.data || {}]));
  S.brand = set.get('branding') || {};
  S.appCfg = set.get('app') || {};
  S.semesters = set.get('semesters') || {};
  S.sem = '';
  useRef({ staff, classes, subjects, assigns, assess: assess.filter((a) => !a.semester), cfg: set.get('marks') });
}
/** Puts one semester on screen: the running one, or a closed one. */
function useRef({ staff, classes, subjects, assigns, assess, cfg }) {
  S.marks.clear(); S.loaded.clear(); V.mine.open = null; V.mine.dirty.clear();
  S.staff = staff;
  S.classes = classes;
  S.subjects = new Map(subjects.map((s) => [s.subject_id, { id: s.subject_id, name: s.name, whole: !!s.whole_grade }]));
  S.assigns = assigns.filter((a) => a.grade !== null).map((a) => ({ id: a.id, teacher: a.teacher_code, subject: a.subject_id, grade: a.grade, cls: a.class || '', group: a.group_code || '', ok: a.marks_ok !== false }));
  S.assess = assess.map((a) => ({ ...a, max_mark: Number(a.max_mark) }));
  S.cfg = normaliseConfig(cfg);
}
/** Opens a closed semester (reading only), or goes back to the running one with ''. */
async function openSemester(id) {
  if (!id) { await loadRef(); await loadStudents(); return; }
  const d = await rpc('semester_read', { p_id: id });
  useRef({
    staff: d.staff || [], classes: d.classes || [], subjects: d.subjects || [], assigns: (d.teaching_assignments || []).filter((a) => !a.removed),
    assess: d.assessments || [], cfg: ((d.settings || []).find((x) => x.id === 'marks') || {}).data
  });
  S.sem = id;
  setStudents(d.students || []);
}
const semesterName = (id) => { const x = ((S.semesters.Past || []).find((p) => p.id === id)) || S.semesters.Current || {}; return x.name || ''; };
/** The student list is for signed-in staff only, so it is read after signing in and dropped after signing out. */
async function loadStudents() {
  const cols = 'student_id,name,gender,class,grade,enrolled_subjects,extra';
  let students = [];
  if (isAdmin()) students = await fetchAll('students', cols, 'student_id');
  else if (S.me) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.rpc('staff_students', creds()).select(cols).order('student_id').range(from, from + 999);
      if (error && error.code === 'PGRST202') { students = await fetchAll('students', cols, 'student_id'); break; }   // update-v12.sql has not been run yet
      if (error) throw error;
      students = students.concat(data || []);
      if (!data || data.length < 1000) break;
    }
  }
  setStudents(students);
}
function setStudents(list) {
  const from = S.sem ? '9999' : (S.semesters.Current || {}).from || '';   // people who left before this semester are not listed
  S.students = list.filter((s) => { const x = s.extra || {}; return !x.Status || (S.sem && (x.StatusDate || '') > from); }).map((s) => ({ id: s.student_id, name: s.name, gender: s.gender, cls: s.class || '', grade: s.grade, enrolled: s.enrolled_subjects || {} }))
    .sort((a, b) => a.cls.localeCompare(b.cls) || a.name.localeCompare(b.name));
  S.stuById = new Map(S.students.map((s) => [s.id, s]));
}
/** Marks are fetched one grade at a time (keeps downloads small). */
async function ensureMarks(grades, force = false) {
  const need = [...new Set(grades)].filter((g) => g !== null && g !== undefined && (force || !S.loaded.has(g)));
  await Promise.all(need.map(async (g) => {
    const rows = S.sem ? await rpc('semester_marks', { p_id: S.sem, p_grade: g }) : await rpc('marks_fetch', { p_grade: g });
    for (const a of S.assess) if (a.grade === g) S.marks.delete(a.id);
    for (const [aid, sid, score, ab] of rows) {
      let m = S.marks.get(aid);
      if (!m) { m = new Map(); S.marks.set(aid, m); }
      m.set(sid, { score: score === null ? null : Number(score), absent: !!ab });
    }
    S.loaded.add(g);
  }));
}

/* ---------- lookups and calculations ---------- */
const subjName = (id) => (S.subjects.get(id) || {}).name || id;
const staffName = (code) => code;
function unitLabel(a) { return a.cls ? a.cls : a.group && a.group !== 'ALL' ? `Group ${a.group}` : 'Whole grade'; }
function enrolledIn(st, subjectId) { const n = subjName(subjectId); return Object.prototype.hasOwnProperty.call(st.enrolled, n); }
function unitStudents(a) {
  const nm = subjName(a.subject);
  const grade = S.students.filter((s) => s.grade === a.grade);
  const enr = (s) => Object.prototype.hasOwnProperty.call(s.enrolled, nm);
  if (a.cls) { const pool = grade.filter((s) => s.cls === a.cls); const e = pool.filter(enr); return e.length ? e : pool; }
  if (a.group && a.group !== 'ALL') return grade.filter((s) => s.enrolled[nm] === a.group);
  const e = grade.filter(enr); return e.length ? e : grade;
}
function assessmentsFor(subject, grade, term = '') {
  return S.assess.filter((a) => a.subject_id === subject && a.grade === grade && (!term || a.term === term));
}
const markIn = (aid, sid) => { const m = S.marks.get(aid); return m ? m.get(sid) : undefined; };
function resultFor(sid, subject, grade, term = '') {
  return subjectResult(assessmentsFor(subject, grade, term), (aid) => markIn(aid, sid), S.cfg);
}
function brand() {
  const b = S.brand || {};
  return { logo: b.LogoDataUrl || 'icons/icon-192.png', name: b.SchoolName || DEFAULT_SCHOOL, sub: b.SchoolSub !== undefined ? b.SchoolSub : DEFAULT_SCHOOL_SUB };
}
function sheetBrandHead(right = '') {
  const b = brand();
  return `<header class="ttp-head"><div class="ttp-logo"><img src="${esc(b.logo)}" alt="School logo">${b.sub ? `<small>${esc(b.sub)}</small>` : ''}</div>
    <div class="ttp-title">${esc(b.name).replace(/\s*\(/, '<br>(')}</div><div class="ttp-right">${right}</div></header>`;
}
function myUnits() {
  if (!S.me) return [];
  let list = S.assigns;
  if (S.me.role === 'teacher') list = list.filter((a) => a.teacher === S.me.code);
  else if (V.mine.teacher) list = list.filter((a) => a.teacher === V.mine.teacher);
  return list.slice().sort((a, b) => a.grade - b.grade || subjName(a.subject).localeCompare(subjName(b.subject)) || unitLabel(a).localeCompare(unitLabel(b)));
}
const canEditUnit = (a) => !!S.me && !S.sem && (isAdmin() || (a.teacher === S.me.code && a.ok));

/* ---------- sign in ---------- */
function loadSavedTeacher() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(TEACHER_KEY) || sessionStorage.getItem(TEACHER_KEY) || 'null'); } catch (e) { saved = null; }
  if (saved && saved.pass !== MS_PASS) {   // signed in with a TeacherID before Microsoft became the only way
    try { localStorage.removeItem(TEACHER_KEY); sessionStorage.removeItem(TEACHER_KEY); } catch (e) { /* storage blocked */ }
    S.msNote = 'Teachers and staff now sign in with Microsoft. Press Teacher sign in.';
    return null;
  }
  return saved && saved.code ? { code: saved.code, pass: MS_PASS } : null;
}
async function resolveMe() {
  S.me = null; S.msNote = '';
  try {
    const { data } = await supabase.auth.getSession();
    if (data && data.session) {
      const { data: ok } = await supabase.rpc('is_admin');
      if (ok === true) { S.me = { role: 'admin', email: data.session.user.email }; return; }
      if (((data.session.user.app_metadata || {}).providers || []).includes('azure')) {
        const { data: ms, error } = await supabase.rpc('staff_microsoft_me');
        if (!error && ms && ms.code) {
          S.me = { role: 'teacher', code: ms.code, pass: MS_PASS };
          try { localStorage.setItem(TEACHER_KEY, JSON.stringify({ code: ms.code, pass: MS_PASS, at: Date.now() })); } catch (e) { /* storage blocked */ }
          return;
        }
        S.msNote = error ? 'Could not check your Microsoft account. Please try again.' : 'Open Edu Studio first and connect your Microsoft account there. You only do this once.';
      }
    }
  } catch (e) { /* ignore */ }
  const t = loadSavedTeacher();
  if (t) {
    try {
      const { data } = await supabase.rpc('teacher_login', { p_code: t.code, p_pass: t.pass });
      if (data === true) S.me = { role: 'teacher', code: t.code, pass: t.pass };
      else { localStorage.removeItem(TEACHER_KEY); sessionStorage.removeItem(TEACHER_KEY); }
    } catch (e) { S.me = { role: 'teacher', code: t.code, pass: t.pass }; }
  }
}
function renderAuth() {
  const chip = $('#user-chip');
  chip.hidden = !S.me;
  if (S.me) { chip.textContent = isAdmin() ? 'Admin' : S.me.code; chip.classList.toggle('user-chip-admin', isAdmin()); }
  $('#btn-teacher').hidden = !!S.me;
  $('#btn-signin').hidden = !!S.me;
  $('#btn-signout').hidden = !S.me;
  if (S.ready) followLook(S.me ? (isAdmin() ? 'admin' : S.me.code) : '', { get: () => rpc('prefs_get'), save: (d) => rpc('prefs_save', { p_data: d }) });
}
async function signOut() {
  try { localStorage.removeItem(TEACHER_KEY); sessionStorage.removeItem(TEACHER_KEY); } catch (e) { /* ignore */ }
  const wasAdmin = isAdmin() || !!(S.me && S.me.pass === MS_PASS);
  S.me = null; if (S.sem) { try { await loadRef(); } catch (e) { /* offline */ } $('#banner').hidden = true; } S.students = []; S.stuById = new Map(); S.marks.clear(); S.loaded.clear(); V.mine.open = null; V.mine.dirty.clear();
  if (wasAdmin) { try { await supabase.auth.signOut(); } catch (e) { /* ignore */ } }
  renderAuth(); buildTabs(); render();
}
async function afterSignIn() {
  S.tab = 'mine'; renderAuth(); buildTabs();
  try { await loadStudents(); } catch (e) { console.error(e); toast('Could not load the student list. Press Refresh.', 'error', 7000); }
  render();
}

/* ---------- tabs ---------- */
function tabList() {
  const t = [['mine', 'My classes'], ['analysis', 'Analysis'], ['slips', 'Slips']];
  if (isAdmin() && !S.sem) t.push(['setup', 'Setup']);
  return t;
}
function semPick() {
  const past = S.semesters.Past || [];
  if (!past.length) return '';
  return `<select class="cell-input sem-pick" id="sem-pick" aria-label="Semester">${opts([{ value: '', label: semesterName('') || 'This semester' }, ...past.map((p) => ({ value: p.id, label: p.name }))], S.sem)}</select>`;
}
async function pickSemester(id) {
  if (V.mine.dirty.size && !(await confirmBox('You have unsaved marks. Leave without saving?', 'Leave'))) { buildTabs(); return; }
  $('#main').innerHTML = '<p class="muted">Loading...</p>';
  try { await openSemester(id); } catch (e) { toast('Could not open that semester: ' + e.message, 'error', 7000); }
  if (S.sem && S.tab === 'setup') S.tab = 'mine';
  const b = $('#banner'); b.hidden = !S.sem; b.className = S.sem ? 'past-bar' : 'banner banner-warn'; b.textContent = S.sem ? `${semesterName(S.sem)} is closed. You can look, not change.` : '';
  buildTabs(); render();
}
function buildTabs() {
  const nav = $('#tabs');
  nav.innerHTML = S.me ? tabList().map(([id, l]) => `<button class="tab" role="tab" type="button" data-tab="${id}" aria-selected="${S.tab === id}">${esc(l)}</button>`).join('') + semPick() : '';
  nav.hidden = !S.me;
}
async function setTab(id) {
  if (V.mine.dirty.size && S.tab === 'mine' && id !== 'mine' && !(await confirmBox('You have unsaved marks. Leave without saving?', 'Leave'))) return;
  if (id !== 'mine') V.mine.dirty.clear();
  S.tab = id; buildTabs(); render();
}
async function render() {
  const token = ++renderToken;
  const main = $('#main');
  if (!IS_CONFIGURED) { main.innerHTML = `<div class="panel mk-signin"><h2>Not connected</h2><p>${esc(LOAD_ERROR || 'Fill in supabase-config.js first.')}</p></div>`; return; }
  if (!S.ready) { main.innerHTML = '<p class="muted">Loading...</p>'; return; }
  const offList = (isAdmin() ? (S.appCfg || {}).HiddenAdmin : (S.appCfg || {}).HiddenTabs) || [];
  if (offList.includes('marks')) {
    main.innerHTML = `<div class="panel mk-signin"><h2>Marks is switched off</h2><p class="muted">The admin has switched the Marks app off for now. Please check back later.</p><div class="btn-row"><a class="btn btn-primary" href="index.html">Back to Edu Studio</a></div></div>`;
    return;
  }
  if (!S.me) {
    main.innerHTML = `<div class="panel mk-signin"><h2>Sign in to see marks</h2>
      <p class="muted">Marks are private. Teachers sign in with Microsoft; the admin signs in with Google.</p>
      <div class="btn-row"><button class="btn btn-primary" data-act="teacher-login" type="button">Teacher sign in</button><button class="btn" data-act="admin-login" type="button">Admin sign in</button></div></div>`;
    return;
  }
  main.innerHTML = '<p class="muted">Loading marks...</p>';
  try {
    if (S.tab === 'mine') await renderMine(token);
    else if (S.tab === 'analysis') await renderAnalysis(token);
    else if (S.tab === 'slips') await renderSlips(token);
    else if (S.tab === 'setup' && isAdmin()) await renderSetup(token);
  } catch (e) {
    console.error(e);
    if (token === renderToken) main.innerHTML = `<div class="panel"><p class="text-bad">${esc(e.message || e)}</p><p class="muted small">If this mentions a missing function or table, the marks part of the database is not set up yet (schema.sql).</p></div>`;
  }
}

/* ---------- My classes ---------- */
async function renderMine(token) {
  if (V.mine.open) return renderGrid(token);
  const units = myUnits();
  await ensureMarks(units.map((u) => u.grade));
  if (token !== renderToken) return;
  const teachers = [...new Set(S.assigns.map((a) => a.teacher))].sort();
  const rows = units.map((u) => {
    const stus = unitStudents(u), list = assessmentsFor(u.subject, u.grade);
    let filled = 0;
    const finals = [];
    stus.forEach((st) => {
      list.forEach((a) => { const m = markIn(a.id, st.id); if (m && (m.absent || m.score !== null)) filled++; });
      const r = resultFor(st.id, u.subject, u.grade);
      if (r.percent !== null) finals.push(r.percent);
    });
    const cells = stus.length * list.length;
    return `<tr class="clickable" data-act="open" data-id="${esc(u.id)}">
      <td><b>${esc(subjName(u.subject))}</b></td><td>${u.grade}</td><td>${esc(unitLabel(u))}${u.ok || S.sem ? '' : ' <small class="muted">waiting for the admin</small>'}</td>${isAdmin() ? `<td>${esc(staffName(u.teacher))}</td>` : ''}
      <td class="num">${stus.length}</td><td class="num">${list.length}</td><td class="num">${cells ? Math.round((filled / cells) * 100) + '%' : ''}</td>
      <td class="num">${finals.length ? fmt(mean(finals)) + '%' : ''}</td><td><button class="btn btn-sm" type="button">Open</button></td></tr>`;
  }).join('');
  $('#main').innerHTML = `<div class="panel"><div class="panel-head"><h2>My classes</h2>
    ${isAdmin() ? `<select class="cell-input" id="mine-teacher" aria-label="Teacher">${opts(teachers, V.mine.teacher, 'All teachers')}</select>` : ''}</div>
    <p class="mk-note">Open a row to key in marks. Classes and groups come from the subjects assigned in Edu Studio.</p>
    <div class="mk-wrap"><table class="data"><thead><tr><th>Subject</th><th>Grade</th><th>Class / group</th>${isAdmin() ? '<th>Teacher</th>' : ''}<th class="num">Students</th><th class="num">Assessments</th><th class="num">Marks in</th><th class="num">Average</th><th></th></tr></thead>
    <tbody>${rows || `<tr><td colspan="9" class="empty">No subjects assigned yet. Add them in Edu Studio &gt; My subjects.</td></tr>`}</tbody></table></div></div>`;
}

/* ---------- mark entry grid ---------- */
const keyOf = (aid, sid) => `${aid}|${sid}`;
function savedText(aid, sid) {
  const m = markIn(aid, sid);
  if (!m) return '';
  if (m.absent) return 'AB';
  return m.score === null ? '' : String(m.score);
}
const cellText = (aid, sid) => (V.mine.dirty.has(keyOf(aid, sid)) ? V.mine.dirty.get(keyOf(aid, sid)) : savedText(aid, sid));
function gridCtx() {
  const u = S.assigns.find((a) => a.id === V.mine.open);
  if (!u) return null;
  return { u, stus: unitStudents(u), list: assessmentsFor(u.subject, u.grade, V.mine.term), edit: canEditUnit(u) };
}
function gridMarkOf(sid) {
  return (aid) => {
    const a = S.assess.find((x) => x.id === aid);
    const p = parseCell(cellText(aid, sid), a.max_mark);
    return p.error ? undefined : p;
  };
}
function renderGrid(token) {
  const c = gridCtx();
  if (!c) { V.mine.open = null; return renderMine(token); }
  const { u, stus, list, edit } = c;
  const head = list.map((a) => `<th class="mk-ah" data-a="${esc(a.id)}"><button type="button" data-act="edit-assess" data-id="${esc(a.id)}" title="Edit">${esc(a.name)}</button><small>${esc(a.type || '-')} / ${a.max_mark}${a.term ? ' &middot; ' + esc(a.term) : ''}</small></th>`).join('');
  const body = stus.map((st, r) => `<tr data-s="${esc(st.id)}"><td class="num">${r + 1}</td><td>${esc(st.id)}</td><td>${esc(st.name)}${u.cls ? '' : ` <small class="muted">${esc(st.cls)}</small>`}</td>
    ${list.map((a, k) => `<td class="mk-c"><input class="mk-in" data-a="${esc(a.id)}" data-s="${esc(st.id)}" data-r="${r}" data-c="${k}" value="${esc(cellText(a.id, st.id))}" inputmode="decimal" autocomplete="off" aria-label="${esc(st.name)} ${esc(a.name)}"${edit ? '' : ' readonly'}></td>`).join('')}
    <td class="mk-fin" data-fin></td><td class="mk-fin" data-gr></td></tr>`).join('');
  const foot = `<tr><td></td><td colspan="2">Average %</td>${list.map((a) => `<td data-avg="${esc(a.id)}"></td>`).join('')}<td data-favg></td><td></td></tr>`;
  $('#main').innerHTML = `<div class="panel"><div class="panel-head"><button class="btn btn-sm" type="button" data-act="back">&larr; Back</button>
    <h2>${esc(subjName(u.subject))} &middot; Grade ${u.grade} &middot; ${esc(unitLabel(u))}</h2><span class="panel-sub">${esc(u.teacher)} &middot; ${stus.length} students</span></div>
    <div class="toolbar">
      <select class="cell-input" id="grid-term" aria-label="Term">${opts(S.cfg.Terms, V.mine.term, 'All terms')}</select>
      ${edit ? '<button class="btn btn-primary" type="button" data-act="add-assess">+ Assessment</button>' : ''}
      ${edit ? '<button class="btn btn-primary" type="button" data-act="save" id="btn-save" disabled>Save</button>' : `<span class="muted small">View only. ${S.sem ? 'This semester is closed.' : u.teacher === S.me.code ? 'The admin has not allowed marks for this subject yet.' : 'This class belongs to another teacher.'}</span>`}
      <button class="btn" type="button" data-act="grid-csv">CSV</button><button class="btn" type="button" data-act="grid-print">Print / PDF</button>
      <span class="muted small" id="dirty-note"></span></div>
    <p class="mk-note">Type raw marks. Use AB for absent. You can paste a column from Excel. Final % uses the weights in Setup.</p>
    ${list.length ? `<div class="mk-wrap"><table class="data mk"><thead><tr><th>#</th><th>ID</th><th>Name</th>${head}<th class="mk-ah">Final %</th><th class="mk-ah">Grade</th></tr></thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table></div>`
      : `<p class="empty">No assessments yet.${edit ? ' Press + Assessment to add the first one (quiz, test, final...).' : ''}</p>`}</div>`;
  refreshCalc();
}
function refreshCalc() {
  const c = gridCtx();
  if (!c) return;
  const { stus, list } = c;
  const finals = [];
  stus.forEach((st) => {
    const tr = $(`tr[data-s="${CSS.escape(st.id)}"]`);
    if (!tr) return;
    const r = subjectResult(list, gridMarkOf(st.id), S.cfg);
    $('[data-fin]', tr).innerHTML = r.percent === null ? '' : `<span class="${r.percent < S.cfg.PassMark ? 'mk-low' : ''}">${fmt(r.percent)}</span>`;
    $('[data-gr]', tr).innerHTML = r.percent === null ? '' : gchip(r.percent);
    if (r.percent !== null) finals.push(r.percent);
  });
  list.forEach((a) => {
    const vals = stus.map((st) => { const p = parseCell(cellText(a.id, st.id), a.max_mark); return p.error || p.score === null ? null : pct(p.score, a.max_mark); }).filter((x) => x !== null);
    const td = $(`[data-avg="${CSS.escape(a.id)}"]`);
    if (td) td.textContent = vals.length ? fmt(mean(vals)) : '';
  });
  const fa = $('[data-favg]');
  if (fa) fa.textContent = finals.length ? fmt(mean(finals)) : '';
  $$('.mk-in').forEach((inp) => {
    const a = S.assess.find((x) => x.id === inp.dataset.a);
    const k = keyOf(inp.dataset.a, inp.dataset.s);
    const p = parseCell(inp.value, a.max_mark);
    inp.classList.toggle('bad', !!p.error);
    inp.title = p.error ? p.error : '';
    inp.classList.toggle('dirty', V.mine.dirty.has(k));
  });
  const n = V.mine.dirty.size;
  const sv = $('#btn-save'); if (sv) sv.disabled = n === 0;
  const dn = $('#dirty-note'); if (dn) dn.textContent = n ? `${n} unsaved change${n > 1 ? 's' : ''}` : '';
}
function onCellInput(inp) {
  const a = S.assess.find((x) => x.id === inp.dataset.a);
  const k = keyOf(inp.dataset.a, inp.dataset.s);
  const norm = (t) => { const p = parseCell(t, a.max_mark); return p.error ? 'E:' + t : p.absent ? 'AB' : p.score === null ? '' : String(p.score); };
  if (norm(inp.value) === norm(savedText(inp.dataset.a, inp.dataset.s))) V.mine.dirty.delete(k);
  else V.mine.dirty.set(k, inp.value);
}
function moveFocus(inp, dr, dc) {
  const r = Number(inp.dataset.r) + dr, c = Number(inp.dataset.c) + dc;
  const n = $(`.mk-in[data-r="${r}"][data-c="${c}"]`);
  if (n) { n.focus(); n.select(); }
}
function onGridPaste(inp, e) {
  const text = (e.clipboardData || window.clipboardData).getData('text');
  if (!/[\t\n]/.test(text.trim())) return;
  e.preventDefault();
  const lines = text.replace(/\r/g, '').split('\n'); while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const r0 = Number(inp.dataset.r), c0 = Number(inp.dataset.c);
  lines.forEach((line, i) => line.split('\t').forEach((val, j) => {
    const t = $(`.mk-in[data-r="${r0 + i}"][data-c="${c0 + j}"]`);
    if (!t || t.readOnly) return;
    t.value = val.trim(); onCellInput(t);
  }));
  refreshCalc();
}
async function saveGrid() {
  const items = []; let bad = 0;
  for (const [k, raw] of V.mine.dirty) {
    const i = k.indexOf('|'), aid = k.slice(0, i), sid = k.slice(i + 1);
    const a = S.assess.find((x) => x.id === aid);
    const p = parseCell(raw, a.max_mark);
    if (p.error) { bad++; continue; }
    items.push({ a: aid, s: sid, v: p.score, ab: p.absent });
  }
  if (bad) { toast(`${bad} mark(s) are not valid. Fix the red cells first.`, 'error'); return; }
  const btn = $('#btn-save'); if (btn) btn.disabled = true;
  try {
    for (let i = 0; i < items.length; i += 200) {
      const chunk = items.slice(i, i + 200);
      await rpc('marks_save', { p_items: chunk });
      chunk.forEach((it) => {
        let m = S.marks.get(it.a); if (!m) { m = new Map(); S.marks.set(it.a, m); }
        if (it.v === null && !it.ab) m.delete(it.s); else m.set(it.s, { score: it.v, absent: it.ab });
        V.mine.dirty.delete(keyOf(it.a, it.s));
      });
    }
    toast(`Saved ${items.length} mark${items.length === 1 ? '' : 's'}`, 'success');
  } catch (e) { toast(e.message, 'error'); }
  renderGrid(renderToken);
}
function assessmentDialog(existing) {
  const c = gridCtx();
  const u = c.u;
  const a = existing || { id: uid(), subject_id: u.subject, grade: u.grade, name: '', type: S.cfg.Types[0] ? S.cfg.Types[0].name : '', max_mark: 100, term: V.mine.term, assess_date: '' };
  const canChange = !S.sem && (!existing || isAdmin() || a.created_by === S.me.code);
  const used = existing ? [...(S.marks.get(a.id) || new Map()).values()].length : 0;
  openModal({
    title: existing ? 'Edit assessment' : 'New assessment',
    body: `<div class="form-grid">
      <div class="full"><label class="lbl" for="as-name">Name</label><input id="as-name" class="cell-input" value="${esc(a.name)}" placeholder="e.g. Quiz 1"${canChange ? '' : ' readonly'}></div>
      <div><label class="lbl" for="as-type">Type</label><select id="as-type" class="cell-input"${canChange ? '' : ' disabled'}>${opts(S.cfg.Types.map((t) => t.name), a.type)}</select></div>
      <div><label class="lbl" for="as-max">Out of (raw mark)</label><input id="as-max" class="cell-input" type="number" min="1" step="any" value="${a.max_mark}"${canChange ? '' : ' readonly'}></div>
      <div><label class="lbl" for="as-term">Term</label><select id="as-term" class="cell-input"${canChange ? '' : ' disabled'}>${opts(S.cfg.Terms, a.term, '-')}</select></div>
      <div><label class="lbl" for="as-date">Date</label><input id="as-date" class="cell-input" type="date" value="${esc(a.assess_date)}"${canChange ? '' : ' readonly'}></div>
      </div>
      <p class="mk-note">Applies to every ${esc(subjName(a.subject_id))} class in Grade ${a.grade}.${existing ? ` Made by ${esc(a.created_by)}. ${used} mark(s) saved.` : ''}${canChange ? '' : ' Only the person who made it, or the admin, can change it.'}</p>`,
    footer: [
      ...(existing && canChange ? [{ label: 'Delete', kind: 'danger', onClick: async () => {
        if (!(await confirmBox(`Delete "${a.name}" and its ${used} saved mark(s)?`, 'Delete'))) return false;
        await rpc('marks_delete_assessment', { p_id: a.id });
        S.assess = S.assess.filter((x) => x.id !== a.id); S.marks.delete(a.id);
        for (const k of [...V.mine.dirty.keys()]) if (k.startsWith(a.id + '|')) V.mine.dirty.delete(k);
        renderGrid(renderToken);
      } }] : []),
      { label: 'Cancel' },
      ...(canChange ? [{ label: 'Save', kind: 'primary', onClick: async (api) => {
        const doc = { id: a.id, subject_id: a.subject_id, grade: a.grade, name: $('#as-name', api.body).value.trim(), type: $('#as-type', api.body).value,
          max_mark: Number($('#as-max', api.body).value), term: $('#as-term', api.body).value, date: $('#as-date', api.body).value };
        if (!doc.name || !(doc.max_mark > 0)) throw new Error('Give it a name and a maximum mark');
        await rpc('marks_save_assessment', { p_doc: doc });
        const rec = { ...a, name: doc.name, type: doc.type, max_mark: doc.max_mark, term: doc.term, assess_date: doc.date, created_by: existing ? a.created_by : (isAdmin() ? 'ADMIN' : S.me.code), created_at: a.created_at || new Date().toISOString() };
        const i = S.assess.findIndex((x) => x.id === a.id);
        if (i >= 0) S.assess[i] = rec; else S.assess.push(rec);
        renderGrid(renderToken);
      } }] : [])
    ]
  });
}
function gridRows() {
  const c = gridCtx();
  const rows = [['ID', 'Name', 'Class', ...c.list.map((a) => `${a.name} (/${a.max_mark})`), 'Final %', 'Grade']];
  c.stus.forEach((st) => {
    const r = subjectResult(c.list, gridMarkOf(st.id), S.cfg);
    rows.push([st.id, st.name, st.cls, ...c.list.map((a) => cellText(a.id, st.id)), fmt(r.percent), gradeFor(r.percent, S.cfg.Bands)]);
  });
  return { c, rows };
}
function printGrid() {
  const { c, rows } = gridRows();
  const th = rows[0].map((h, i) => `<th${i > 2 ? ' class="c"' : ''}>${esc(h)}</th>`).join('');
  const tr = rows.slice(1).map((r, i) => `<tr><td class="num">${i + 1}</td>${r.map((v, j) => `<td${j > 2 ? ' class="c"' : ''}>${esc(v)}</td>`).join('')}</tr>`).join('');
  printHtml(`<section class="sheet mk-slip">${sheetBrandHead(`<small>Printed ${today()}</small>`)}
    <h2 class="mk-title">${esc(subjName(c.u.subject))} &middot; Grade ${c.u.grade} &middot; ${esc(unitLabel(c.u))}${V.mine.term ? ' &middot; ' + esc(V.mine.term) : ''}</h2>
    <p>Teacher: ${esc(c.u.teacher)}</p><table class="sheet-table"><thead><tr><th class="num">#</th>${th}</tr></thead><tbody>${tr}</tbody></table></section>`, c.list.length > 5);
}

/* ---------- Analysis ---------- */
function subjectsWithAssessments(grade) {
  return [...new Set(S.assess.filter((a) => a.grade === grade).map((a) => a.subject_id))].sort((x, y) => subjName(x).localeCompare(subjName(y)));
}
function classesOfGrade(grade) {
  return [...new Set(S.students.filter((s) => s.grade === grade).map((s) => s.cls))].filter(Boolean).sort();
}
function analysisData() {
  const { mode, grade, subject, cls, term, assess } = V.an;
  const pm = S.cfg.PassMark;
  let groups = [], cols = [], students = [], title = '', note = '';
  if (mode === 'subject') {
    const stus = S.students.filter((s) => s.grade === grade && s.cls === cls);
    const subs = [...new Set(S.assess.filter((a) => a.grade === grade && (!term || a.term === term)).map((a) => a.subject_id))];
    groups = subs.map((sid) => {
      const rows = stus.filter((st) => enrolledIn(st, sid)).map((st) => ({ id: st.id, name: st.name, cls: st.cls, percent: resultFor(st.id, sid, grade, term).percent })).filter((r) => r.percent !== null);
      return { key: sid, label: subjName(sid), rows };
    }).filter((g) => g.rows.length);
    cols = groups.map((g) => ({ key: g.key, label: g.label }));
    students = stus.map((st) => {
      const by = {};
      groups.forEach((g) => { const r = g.rows.find((x) => x.id === st.id); by[g.key] = r ? r.percent : null; });
      const vals = Object.values(by).filter((v) => v !== null);
      return { id: st.id, name: st.name, cls: st.cls, by, percent: vals.length ? mean(vals) : null };
    }).filter((r) => r.percent !== null);
    title = `Class ${cls}, Grade ${grade}: subjects compared`;
    note = 'Each student\'s final % is the average of their subject finals.';
  } else {
    const list = assessmentsFor(subject, grade, term);
    const focus = assess ? list.filter((a) => a.id === assess) : list;
    const resultOf = (st) => {
      const by = {};
      list.forEach((a) => { const m = markIn(a.id, st.id); by[a.id] = m && !m.absent && m.score !== null ? pct(m.score, a.max_mark) : null; });
      if (assess) return { by, percent: by[assess] === undefined ? null : by[assess] };
      return { by, percent: subjectResult(list, (aid) => markIn(aid, st.id), S.cfg).percent };
    };
    let units = S.assigns.filter((a) => a.subject === subject && a.grade === grade);
    if (!units.length) units = [{ id: 'all', teacher: '-', subject, grade, cls: '', group: 'ALL' }];
    const mk = (u) => unitStudents(u).map((st) => { const r = resultOf(st); return { id: st.id, name: st.name, cls: st.cls, percent: r.percent, by: r.by }; });
    if (mode === 'teacher') {
      const byT = new Map();
      units.forEach((u) => { const g = byT.get(u.teacher) || { key: u.teacher, label: u.teacher, rows: new Map() }; mk(u).forEach((r) => g.rows.set(r.id, r)); byT.set(u.teacher, g); });
      groups = [...byT.values()].map((g) => ({ ...g, rows: [...g.rows.values()].filter((r) => r.percent !== null) }));
    } else {
      groups = units.map((u) => ({ key: u.id, label: `${unitLabel(u)} (${u.teacher})`, rows: mk(u).filter((r) => r.percent !== null) }));
    }
    groups = groups.filter((g) => g.rows.length);
    cols = list.map((a) => ({ key: a.id, label: a.name, max: a.max_mark }));
    const seen = new Map();
    groups.forEach((g) => g.rows.forEach((r) => { if (!seen.has(r.id)) seen.set(r.id, r); }));
    students = [...seen.values()];
    const an = assess ? (list.find((a) => a.id === assess) || {}).name : '';
    title = `${subjName(subject) || 'No subject yet'}, Grade ${grade}${an ? ' - ' + an : ''}`;
    note = assess ? 'Percentage of the raw mark for the chosen assessment.' : 'Final % is the weighted result of all assessments (weights in Setup).';
    groups.forEach((g) => { g.trend = list.map((a) => mean(g.rows.map((r) => r.by[a.id]).filter((v) => v !== null && v !== undefined)) ); });
    void focus;
  }
  groups.forEach((g) => { g.st = stats(g.rows.map((r) => r.percent), pm); g.dist = distribution(g.rows.map((r) => r.percent), S.cfg.Bands); });
  const all = stats(students.map((r) => r.percent), pm);
  const ranks = rankMap(students);
  students.forEach((r) => { r.rank = ranks.get(r.id) || ''; r.grade = gradeFor(r.percent, S.cfg.Bands); });
  return { groups, cols, students, all, title, note, mode, term };
}
function visibleStudents(d) {
  let rows = d.students.slice();
  const v = V.an.view;
  if (v === 'below') rows = rows.filter((r) => r.percent < S.cfg.PassMark);
  else if (v === 'top10') rows = rows.sort((a, b) => b.percent - a.percent).slice(0, 10);
  else if (v.startsWith('g:')) rows = rows.filter((r) => r.grade === v.slice(2));
  const s = V.an.sort;
  rows.sort(s === 'low' ? (a, b) => a.percent - b.percent : s === 'name' ? (a, b) => a.name.localeCompare(b.name) : s === 'class' ? (a, b) => a.cls.localeCompare(b.cls) || a.name.localeCompare(b.name) : (a, b) => b.percent - a.percent);
  return rows;
}
function analysisHtml(d, print = false) {
  const bands = S.cfg.Bands, pm = S.cfg.PassMark;
  const A = d.all;
  const cards = `<div class="cards">${[['Students', A.n, ''], ['Mean', fmt(A.mean) + (A.n ? '%' : ''), ''], ['Median', fmt(A.median), ''], ['Highest', fmt(A.max), ''], ['Lowest', fmt(A.min), ''], ['Pass rate', fmt(A.passRate, 0) + (A.n ? '%' : ''), `pass mark ${pm}%`], ['Std deviation', fmt(A.sd), '']]
    .map(([l, n, s]) => `<div class="card"><div class="card-n">${esc(n)}</div><div class="card-l">${l}</div>${s ? `<div class="card-s">${esc(s)}</div>` : ''}</div>`).join('')}</div>`;
  const grpHead = d.mode === 'subject' ? 'Subject' : d.mode === 'teacher' ? 'Teacher' : 'Class / group';
  const gt = `<div class="mk-wrap"><table class="data"><thead><tr><th>${grpHead}</th><th class="num">n</th><th class="num">Mean</th><th class="num">Median</th><th class="num">Min</th><th class="num">Max</th><th class="num">SD</th><th class="num">Pass %</th>${bands.map((b) => `<th class="num">${esc(b.grade)}</th>`).join('')}</tr></thead>
    <tbody>${d.groups.map((g) => `<tr><td><b>${esc(g.label)}</b></td><td class="num">${g.st.n}</td><td class="num">${fmt(g.st.mean)}</td><td class="num">${fmt(g.st.median)}</td><td class="num">${fmt(g.st.min)}</td><td class="num">${fmt(g.st.max)}</td><td class="num">${fmt(g.st.sd)}</td><td class="num">${fmt(g.st.passRate, 0)}</td>${bands.map((b) => `<td class="num">${g.dist[b.grade] || 0}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${8 + bands.length}" class="empty">No marks yet for this selection.</td></tr>`}</tbody></table></div>`;
  const labels = d.groups.map((g) => g.label);
  const chart1 = barChart(labels, d.groups.map((g) => g.st.mean), { max: 100, step: 20, unit: '', line: { value: pm, label: `pass ${pm}%` } });
  const series = (d.groups.length > 1 && d.groups.length <= 6 ? d.groups.map((g) => ({ label: g.label, values: bands.map((b) => g.dist[b.grade] || 0) })) : [{ label: 'All students', values: bands.map((b) => distribution(d.students.map((r) => r.percent), bands)[b.grade] || 0) }]);
  const chart2 = groupedBar(bands.map((b) => b.grade), series);
  const legend = series.length > 1 ? `<div class="mk-legend">${series.map((s, i) => `<span><i style="background:${PALETTE[i % PALETTE.length]}"></i>${esc(s.label)}</span>`).join('')}</div>` : '';
  let chart3 = '', legend3 = '';
  if (d.mode !== 'subject' && d.cols.length) {
    const tg = d.groups.slice(0, 8);
    chart3 = lineChart(d.cols.map((c) => c.label), tg.map((g) => ({ label: g.label, values: g.trend })), { passLine: pm });
    legend3 = `<div class="mk-legend">${tg.map((g, i) => `<span><i style="background:${PALETTE[i % PALETTE.length]}"></i>${esc(g.label)}</span>`).join('')}</div>`;
  } else if (d.mode === 'subject') {
    const top = d.students.slice().sort((a, b) => b.percent - a.percent).slice(0, 10);
    chart3 = barChart(top.map((r) => r.name.split(' ').slice(0, 2).join(' ')), top.map((r) => r.percent), { max: 100, step: 20, line: { value: pm, label: '' } });
  }
  const cbtn = (id) => (print ? '' : `<button class="btn btn-sm" type="button" data-act="png" data-chart="${id}">Save image</button>`);
  const charts = `<div class="mk-charts">
    <div class="mk-chart" id="ch1"><h3>${d.mode === 'teacher' ? 'Mean % by teacher' : d.mode === 'subject' ? 'Mean % by subject' : 'Mean % by class / group'} ${cbtn('ch1')}</h3>${chart1}</div>
    <div class="mk-chart" id="ch2"><h3>Grade distribution ${cbtn('ch2')}</h3>${chart2}${legend}</div>
    ${chart3 ? `<div class="mk-chart" id="ch3"><h3>${d.mode === 'subject' ? 'Top 10 students' : 'Mean % by assessment'} ${cbtn('ch3')}</h3>${chart3}${legend3}</div>` : ''}</div>`;
  const rows = print ? d.students.slice().sort((a, b) => b.percent - a.percent) : visibleStudents(d);
  const st = `<div class="mk-wrap"><table class="data"><thead><tr><th class="num">#</th><th>ID</th><th>Name</th><th>Class</th>${d.cols.map((c) => `<th class="num">${esc(c.label)}</th>`).join('')}<th class="num">Final %</th><th>Grade</th></tr></thead>
    <tbody>${rows.map((r) => `<tr class="${r.percent < pm ? 'row-bad' : ''}"><td class="num">${r.rank}</td><td>${esc(r.id)}</td><td>${esc(r.name)}</td><td>${esc(r.cls)}</td>${d.cols.map((c) => `<td class="num">${fmt(r.by[c.key], 0)}</td>`).join('')}<td class="num"><b>${fmt(r.percent)}</b></td><td>${gchip(r.percent)}</td></tr>`).join('') || `<tr><td colspan="${6 + d.cols.length}" class="empty">No students.</td></tr>`}</tbody></table></div>`;
  return { cards, gt, charts, st, count: rows.length };
}
async function renderAnalysis(token) {
  const a = V.an;
  const subs = subjectsWithAssessments(a.grade);
  if (a.mode !== 'subject' && !subs.includes(a.subject)) a.subject = subs[0] || '';
  const cl = classesOfGrade(a.grade);
  if (!cl.includes(a.cls)) a.cls = cl[0] || '';
  await ensureMarks([a.grade]);
  if (token !== renderToken) return;
  const list = a.mode !== 'subject' ? assessmentsFor(a.subject, a.grade, a.term) : [];
  if (a.assess && !list.some((x) => x.id === a.assess)) a.assess = '';
  const d = analysisData();
  const h = analysisHtml(d);
  $('#main').innerHTML = `<div class="panel"><div class="panel-head"><h2>Analysis</h2><span class="panel-sub">Open to every signed-in teacher</span></div>
    <div class="toolbar">
      <select class="cell-input" id="an-mode" aria-label="Compare">${opts([{ value: 'class', label: 'Compare classes / groups' }, { value: 'teacher', label: 'Compare teachers' }, { value: 'subject', label: 'Compare subjects of a class' }], a.mode)}</select>
      <select class="cell-input" id="an-grade" aria-label="Grade">${opts(GRADES.map((g) => ({ value: g, label: 'Grade ' + g })), a.grade)}</select>
      ${a.mode === 'subject' ? `<select class="cell-input" id="an-cls" aria-label="Class">${opts(cl, a.cls)}</select>` : `<select class="cell-input" id="an-subject" aria-label="Subject">${opts(subs.map((s) => ({ value: s, label: subjName(s) })), a.subject)}</select>`}
      <select class="cell-input" id="an-term" aria-label="Term">${opts(S.cfg.Terms, a.term, 'All terms')}</select>
      ${a.mode !== 'subject' ? `<select class="cell-input" id="an-assess" aria-label="Assessment">${opts(list.map((x) => ({ value: x.id, label: x.name })), a.assess, 'Final (weighted)')}</select>` : ''}
      <button class="btn" type="button" data-act="an-print">Print / PDF</button><button class="btn" type="button" data-act="an-csv">CSV</button></div>
    <h3>${esc(d.title)}</h3><p class="mk-note">${esc(d.note)}</p>${h.cards}${h.gt}<h3>Charts</h3>${h.charts}
    <h3>Students</h3><div class="toolbar">
      <select class="cell-input" id="an-view" aria-label="Show">${opts([{ value: 'all', label: 'All students' }, { value: 'below', label: 'Below pass mark' }, { value: 'top10', label: 'Top 10' }, ...S.cfg.Bands.map((b) => ({ value: 'g:' + b.grade, label: 'Grade ' + b.grade }))], a.view)}</select>
      <select class="cell-input" id="an-sort" aria-label="Sort">${opts([{ value: 'high', label: 'Highest first' }, { value: 'low', label: 'Lowest first' }, { value: 'name', label: 'Name' }, { value: 'class', label: 'Class' }], a.sort)}</select>
      <span class="muted small">${h.count} shown</span></div>${h.st}</div>`;
}
function analysisPrint() {
  const d = analysisData(), h = analysisHtml(d, true);
  printHtml(`<section class="sheet mk-slip">${sheetBrandHead(`<small>Printed ${today()}</small>`)}<h2 class="mk-title">${esc(d.title)}${d.term ? ' &middot; ' + esc(d.term) : ''}</h2>
    ${h.cards}${h.gt}<div style="margin-top:4mm">${h.charts}</div></section><section class="sheet mk-slip"><h2 class="mk-title">Students</h2>${h.st}</section>`);
}
function analysisCsv() {
  const d = analysisData();
  const rows = [['Rank', 'ID', 'Name', 'Class', ...d.cols.map((c) => c.label), 'Final %', 'Grade']];
  d.students.slice().sort((a, b) => b.percent - a.percent).forEach((r) => rows.push([r.rank, r.id, r.name, r.cls, ...d.cols.map((c) => fmt(r.by[c.key], 1)), fmt(r.percent), r.grade]));
  downloadCsv('analysis.csv', rows);
}

/* ---------- Slips ---------- */
function slipData(st, term, compare, memo) {
  const grade = st.grade;
  const rows = [];
  for (const s of S.subjects.values()) {
    if (!enrolledIn(st, s.id)) continue;
    const list = assessmentsFor(s.id, grade, term);
    if (!list.length) continue;
    const r = subjectResult(list, (aid) => markIn(aid, st.id), S.cfg);
    if (r.percent === null) continue;
    let avg = null;
    if (compare !== 'none') {
      const k = `${s.id}|${grade}|${compare === 'class' ? st.cls : '*'}|${term}`;
      if (!memo.has(k)) {
        const peers = S.students.filter((p) => p.grade === grade && enrolledIn(p, s.id) && (compare === 'grade' || p.cls === st.cls));
        memo.set(k, mean(peers.map((p) => resultFor(p.id, s.id, grade, term).percent).filter((v) => v !== null)));
      }
      avg = memo.get(k);
    }
    const detail = list.map((a) => { const m = markIn(a.id, st.id); return `${a.name} ${m ? (m.absent ? 'AB' : m.score) : '-'}/${a.max_mark}`; }).join(' &middot; ');
    rows.push({ id: s.id, name: s.name, byType: r.byType, percent: r.percent, avg, detail });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
function slipHtml(st, rows, o) {
  const types = S.cfg.Types.map((t) => t.name);
  const sub = o.compare === 'class' ? 'Class average' : 'Grade average';
  const overall = mean(rows.map((r) => r.percent));
  const body = rows.map((r) => `<tr><td>${esc(r.name)}${o.detail ? `<span class="mk-det">${esc(r.detail).replace(/&amp;middot;/g, '&middot;')}</span>` : ''}</td>
    ${types.map((t) => { const x = Object.entries(r.byType).find(([k]) => k.toLowerCase() === t.toLowerCase()); return `<td class="c">${x ? fmt(x[1].pct, 0) : ''}</td>`; }).join('')}
    <td class="c"><b>${fmt(r.percent)}</b></td><td class="c"><b>${esc(gradeFor(r.percent, S.cfg.Bands))}</b></td>${o.compare !== 'none' ? `<td class="c">${fmt(r.avg)}</td>` : ''}</tr>`).join('');
  const chart = o.chart && rows.length ? `<div style="margin-top:3mm">${compareBars(rows.map((r) => r.name), rows.map((r) => r.percent), rows.map((r) => r.avg), 'Student %', sub, o.compare !== 'none')}</div>` : '';
  return `<section class="sheet mk-slip">${sheetBrandHead(`<small>Printed ${today()}</small>`)}
    <h2 class="mk-title">STUDENT MARKS SLIP${o.term ? ' &middot; ' + esc(o.term).toUpperCase() : ''}</h2>
    <table class="mk-stu"><tr><td>Name</td><td>${esc(st.name)}</td><td>Student ID</td><td>${esc(st.id)}</td></tr><tr><td>Class</td><td>${esc(st.cls)}</td><td>Grade</td><td>${st.grade}</td></tr></table>
    ${rows.length ? `<table class="sheet-table"><thead><tr><th>Subject</th>${types.map((t) => `<th class="c">${esc(t)} %</th>`).join('')}<th class="c">Overall %</th><th class="c">Grade</th>${o.compare !== 'none' ? `<th class="c">${sub} %</th>` : ''}</tr></thead><tbody>${body}</tbody></table>
    <p class="mk-sum"><b>Average of all subjects:</b> ${fmt(overall)}% (${esc(gradeFor(overall, S.cfg.Bands))}) &middot; ${rows.length} subject${rows.length > 1 ? 's' : ''}</p>${chart}`
      : '<p>No marks recorded yet.</p>'}
    <p class="mk-key"><b>Grades:</b> ${S.cfg.Bands.map((b) => `${esc(b.grade)} ${b.min}%+`).join(' &middot; ')} &middot; Pass mark ${S.cfg.PassMark}%. Overall % combines ${S.cfg.Types.map((t) => `${esc(t.name)} ${t.weight}%`).join(', ')}.</p>
    <div class="mk-sign"><div>Class teacher</div><div>Principal</div><div>Parent / guardian</div></div></section>`;
}
function slipStudents() {
  const v = V.sl;
  let list = S.students.filter((s) => s.grade === v.grade && (!v.cls || s.cls === v.cls));
  if (v.student) list = list.filter((s) => s.id === v.student);
  return list;
}
function buildSlips(limit) {
  const memo = new Map();
  const list = slipStudents();
  const out = limit ? list.slice(0, limit) : list;
  return { total: list.length, html: out.map((st) => slipHtml(st, slipData(st, V.sl.term, V.sl.compare, memo), V.sl)).join('') };
}
async function renderSlips(token) {
  const v = V.sl;
  await ensureMarks([v.grade]);
  if (token !== renderToken) return;
  const cl = classesOfGrade(v.grade);
  if (v.cls && !cl.includes(v.cls)) v.cls = '';
  const pool = S.students.filter((s) => s.grade === v.grade && (!v.cls || s.cls === v.cls));
  if (v.student && !pool.some((s) => s.id === v.student)) v.student = '';
  const prev = buildSlips(3);
  $('#main').innerHTML = `<div class="panel"><div class="panel-head"><h2>Marks slips</h2></div>
    <div class="toolbar">
      <select class="cell-input" id="sl-grade" aria-label="Grade">${opts(GRADES.map((g) => ({ value: g, label: 'Grade ' + g })), v.grade)}</select>
      <select class="cell-input" id="sl-cls" aria-label="Class">${opts(cl, v.cls, 'Whole grade')}</select>
      <select class="cell-input" id="sl-student" aria-label="Student">${opts(pool.map((s) => ({ value: s.id, label: `${s.name} (${s.id})` })), v.student, 'All students')}</select>
      <select class="cell-input" id="sl-term" aria-label="Term">${opts(S.cfg.Terms, v.term, 'All terms')}</select>
      <select class="cell-input" id="sl-compare" aria-label="Compare with">${opts([{ value: 'class', label: 'Show class average' }, { value: 'grade', label: 'Show grade average' }, { value: 'none', label: 'No average' }], v.compare)}</select>
      <label class="check"><input type="checkbox" id="sl-chart"${v.chart ? ' checked' : ''}> Chart</label>
      <label class="check"><input type="checkbox" id="sl-detail"${v.detail ? ' checked' : ''}> List every assessment</label>
      <button class="btn btn-primary" type="button" data-act="sl-print">Print / PDF (${prev.total})</button></div>
    <p class="mk-note">One A4 page per student. Preview shows the first ${Math.min(3, prev.total)} of ${prev.total}.</p>
    <div class="mk-prev">${prev.html || '<p class="empty">No students.</p>'}</div></div>`;
}

/* ---------- Setup (admin) ---------- */
const typeRow = (t = { name: '', weight: 0 }) => `<tr><td><input class="cell-input st-name" value="${esc(t.name)}" placeholder="Type"></td><td><input class="cell-input st-w" type="number" min="0" step="any" value="${t.weight}"> %</td><td><button class="btn btn-sm btn-danger-ghost" type="button" data-act="rm-row">&times;</button></td></tr>`;
const bandRow = (b = { grade: '', min: 0 }) => `<tr><td><input class="cell-input sb-g" value="${esc(b.grade)}" placeholder="Grade" ></td><td><input class="cell-input sb-m" type="number" step="any" value="${b.min}" > % and above</td><td><button class="btn btn-sm btn-danger-ghost" type="button" data-act="rm-row">&times;</button></td></tr>`;
async function renderSetup(token) {
  if (token !== renderToken) return;
  const c = S.cfg;
  const asRows = S.assess.slice().sort((a, b) => a.grade - b.grade || subjName(a.subject_id).localeCompare(subjName(b.subject_id))).map((a) =>
    `<tr><td>${esc(subjName(a.subject_id))}</td><td>${a.grade}</td><td>${esc(a.name)}</td><td>${esc(a.type)}</td><td class="num">${a.max_mark}</td><td>${esc(a.term)}</td><td>${esc(a.created_by)}</td><td><button class="btn btn-sm btn-danger-ghost" type="button" data-act="del-assess" data-id="${esc(a.id)}">Delete</button></td></tr>`).join('');
  $('#main').innerHTML = `<div class="panel"><div class="panel-head"><h2>Setup</h2><span class="panel-sub">Admin only</span></div>
    <h3>Assessment types and weights</h3>
    <p class="mk-note">A subject's final % blends the average of each type by these weights. Types with no marks yet are skipped and the rest are re-balanced. Aim for a total of 100.</p>
    <table class="data st-table"><tbody id="st-types">${c.Types.map(typeRow).join('')}</tbody></table>
    <div class="btn-row"><button class="btn btn-sm" type="button" data-act="add-type">+ Type</button><span id="st-total" class="muted small"></span></div>
    <h3>Grades</h3>
    <table class="data st-table"><tbody id="st-bands">${c.Bands.map(bandRow).join('')}</tbody></table>
    <div class="btn-row"><button class="btn btn-sm" type="button" data-act="add-band">+ Grade</button></div>
    <div class="form-grid" style="max-width:520px"><div><label class="lbl" for="st-pass">Pass mark %</label><input id="st-pass" class="cell-input" type="number" step="any" value="${c.PassMark}"></div>
    <div class="full"><label class="lbl" for="st-terms">Terms (one per line)</label><textarea id="st-terms" class="cell-input" rows="4">${esc(c.Terms.join('\n'))}</textarea></div></div>
    <div class="btn-row"><button class="btn btn-primary" type="button" data-act="save-setup">Save setup</button></div></div>
    <div class="panel"><div class="panel-head"><h2>All assessments</h2><span class="panel-sub">${S.assess.length} in total</span></div>
    <div class="mk-wrap"><table class="data"><thead><tr><th>Subject</th><th>Grade</th><th>Name</th><th>Type</th><th class="num">Out of</th><th>Term</th><th>By</th><th></th></tr></thead><tbody>${asRows || '<tr><td colspan="8" class="empty">None yet.</td></tr>'}</tbody></table></div></div>`;
  updateTotal();
}
function updateTotal() {
  const el = $('#st-total'); if (!el) return;
  const t = $$('#st-types .st-w').reduce((a, i) => a + (Number(i.value) || 0), 0);
  el.textContent = `Total ${Math.round(t * 100) / 100}%` + (Math.abs(t - 100) > 0.01 ? ' (not 100, results are still scaled correctly)' : '');
}
async function saveSetup() {
  const types = $$('#st-types tr').map((tr) => ({ name: $('.st-name', tr).value.trim(), weight: Number($('.st-w', tr).value) || 0 })).filter((t) => t.name);
  const bands = $$('#st-bands tr').map((tr) => ({ grade: $('.sb-g', tr).value.trim(), min: Number($('.sb-m', tr).value) || 0 })).filter((b) => b.grade);
  const terms = $('#st-terms').value.split('\n').map((t) => t.trim()).filter(Boolean);
  if (!types.length || !bands.length) { toast('Keep at least one type and one grade', 'error'); return; }
  const data = { Types: types, Terms: terms, PassMark: Number($('#st-pass').value) || 50, Bands: bands };
  const { error } = await supabase.from('settings').upsert({ id: 'marks', data });
  if (error) { toast(error.message, 'error'); return; }
  S.cfg = normaliseConfig(data);
  toast('Setup saved', 'success');
  render();
}

/* ---------- events ---------- */
function openThemePicker() {
  const a = S.appCfg || {};
  openLookPicker(openModal, { f: a.Font || window.IISMTheme.DEFAULT_FONT, s: a.FontSize || 'm' }, !!S.me);
}
const ACTIONS = {
  'teacher-login': () => microsoftLogin(),
  'admin-login': () => adminLogin(),
  open: (b) => { V.mine.open = b.dataset.id; V.mine.term = ''; V.mine.dirty.clear(); render(); },
  back: async () => { if (V.mine.dirty.size && !(await confirmBox('You have unsaved marks. Leave without saving?', 'Leave'))) return; V.mine.open = null; V.mine.dirty.clear(); render(); },
  'add-assess': () => assessmentDialog(null),
  'edit-assess': (b) => assessmentDialog(S.assess.find((a) => a.id === b.dataset.id)),
  save: () => saveGrid(),
  'grid-csv': () => { const { c, rows } = gridRows(); downloadCsv(`${c.u.subject}-G${c.u.grade}-${unitLabel(c.u)}.csv`, rows); },
  'grid-print': () => printGrid(),
  png: (b) => { const svg = $(`#${b.dataset.chart} svg`); if (svg) downloadSvgAsPng(svg, `${b.dataset.chart}.png`); },
  'an-print': async () => { await ensureMarks([V.an.grade]); analysisPrint(); },
  'an-csv': () => analysisCsv(),
  'sl-print': async () => { await ensureMarks([V.sl.grade]); const s = buildSlips(0); if (!s.total) { toast('No students selected', 'error'); return; } printHtml(s.html); },
  'add-type': () => { $('#st-types').insertAdjacentHTML('beforeend', typeRow()); updateTotal(); },
  'add-band': () => $('#st-bands').insertAdjacentHTML('beforeend', bandRow()),
  'rm-row': (b) => { b.closest('tr').remove(); updateTotal(); },
  'save-setup': () => saveSetup(),
  'del-assess': async (b) => {
    const a = S.assess.find((x) => x.id === b.dataset.id);
    if (!a || !(await confirmBox(`Delete "${a.name}" (${subjName(a.subject_id)} Grade ${a.grade}) and all its marks?`, 'Delete'))) return;
    try { await rpc('marks_delete_assessment', { p_id: a.id }); S.assess = S.assess.filter((x) => x.id !== a.id); S.marks.delete(a.id); render(); } catch (e) { toast(e.message, 'error'); }
  }
};
async function microsoftLogin() {
  const { error } = await supabase.auth.signInWithOAuth({ provider: 'azure', options: { scopes: 'email', redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } });
  if (error) toast('Microsoft sign-in failed: ' + error.message, 'error', 9000);
}
async function adminLogin() {
  try {
    const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } });
    if (error) throw error;
  } catch (e) { toast('Sign-in failed: ' + (e.message || e), 'error', 9000); }
}
function bind() {
  const main = $('#main');
  $('#tabs').addEventListener('change', (e) => { if (e.target.id === 'sem-pick') pickSemester(e.target.value); });
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t && t.closest('#tabs')) { setTab(t.dataset.tab); return; }
    const b = e.target.closest('[data-act]');
    if (b && ACTIONS[b.dataset.act]) {
      Promise.resolve(ACTIONS[b.dataset.act](b, e)).catch((err) => toast(err.message || String(err), 'error'));
    }
  });
  main.addEventListener('input', (e) => {
    if (e.target.classList.contains('mk-in')) { onCellInput(e.target); refreshCalc(); }
    else if (e.target.classList.contains('st-w')) updateTotal();
  });
  main.addEventListener('paste', (e) => { if (e.target.classList.contains('mk-in') && !e.target.readOnly) onGridPaste(e.target, e); });
  main.addEventListener('keydown', (e) => {
    const inp = e.target;
    if (!inp.classList || !inp.classList.contains('mk-in')) return;
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); moveFocus(inp, 1, 0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveFocus(inp, -1, 0); }
    else if (e.key === 'ArrowRight' && inp.selectionStart === inp.value.length) { e.preventDefault(); moveFocus(inp, 0, 1); }
    else if (e.key === 'ArrowLeft' && inp.selectionEnd === 0) { e.preventDefault(); moveFocus(inp, 0, -1); }
  });
  main.addEventListener('change', (e) => {
    const id = e.target.id, v = e.target.value;
    const an = V.an, sl = V.sl;
    if (id === 'mine-teacher') V.mine.teacher = v;
    else if (id === 'grid-term') V.mine.term = v;
    else if (id === 'an-mode') an.mode = v;
    else if (id === 'an-grade') { an.grade = Number(v); an.subject = ''; an.cls = ''; an.assess = ''; }
    else if (id === 'an-subject') { an.subject = v; an.assess = ''; }
    else if (id === 'an-cls') an.cls = v;
    else if (id === 'an-term') an.term = v;
    else if (id === 'an-assess') an.assess = v;
    else if (id === 'an-view') an.view = v;
    else if (id === 'an-sort') an.sort = v;
    else if (id === 'sl-grade') { sl.grade = Number(v); sl.cls = ''; sl.student = ''; }
    else if (id === 'sl-cls') { sl.cls = v; sl.student = ''; }
    else if (id === 'sl-student') sl.student = v;
    else if (id === 'sl-term') sl.term = v;
    else if (id === 'sl-compare') sl.compare = v;
    else if (id === 'sl-chart') sl.chart = e.target.checked;
    else if (id === 'sl-detail') sl.detail = e.target.checked;
    else return;
    render();
  });
  $('#btn-teacher').addEventListener('click', () => microsoftLogin());
  $('#btn-signin').addEventListener('click', () => adminLogin());
  $('#btn-signout').addEventListener('click', () => signOut());
  $('#btn-theme').addEventListener('click', () => openThemePicker());
  const modeBtn = $('#btn-mode');
  if (modeBtn && window.IISMTheme) {
    const syncMode = () => {
      const dark = window.IISMTheme.isDark();
      modeBtn.querySelector('svg').innerHTML = dark
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>'
        : '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>';
      modeBtn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    };
    modeBtn.addEventListener('click', () => window.IISMTheme.toggleMode());
    document.addEventListener('iism-mode', syncMode);
    syncMode();
  }
  $('#btn-refresh').addEventListener('click', async () => {
    if (V.mine.dirty.size && !(await confirmBox('Unsaved marks will be lost. Refresh anyway?', 'Refresh'))) return;
    V.mine.dirty.clear();
    try { await openSemester(S.sem); toast('Refreshed', 'success'); } catch (e) { toast(e.message, 'error'); }
    render();
  });
  window.addEventListener('beforeunload', (e) => { if (V.mine.dirty.size) { e.preventDefault(); e.returnValue = ''; } });
}

/* ---------- start ---------- */
async function init() {
  bind();
  renderAuth(); buildTabs();
  if (!IS_CONFIGURED) { render(); return; }
  const banner = $('#banner');
  try {
    await loadRef();
    await resolveMe();
    await loadStudents();
  } catch (e) {
    console.error(e);
    banner.hidden = false; banner.textContent = 'Could not load data: ' + (e.message || e);
  }
  S.ready = true;
  followLook('');
  renderAuth(); buildTabs(); render();
  if (S.msNote) toast(S.msNote, 'error', 12000);
  if (AUTH_ERROR) { toast('Sign-in did not work: ' + AUTH_ERROR, 'error', 15000); history.replaceState(null, '', location.pathname); }
  supabase.auth.onAuthStateChange(async (event) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
      const before = S.me && S.me.role;
      await resolveMe();
      if ((S.me && S.me.role) !== before) { S.marks.clear(); S.loaded.clear(); afterSignIn(); }
    }
  });
}
init();
