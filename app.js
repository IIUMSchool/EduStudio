/* =====================================================================
   Edu Studio  -  app.js
   Vanilla JS (ES modules) + Supabase (database and admin Google sign-in)
   Connection values: supabase-config.js.  Database access: data-layer.js.
   ===================================================================== */

import { IS_CONFIGURED, LOAD_ERROR, MS_PASS, AUTH_ERROR } from './supabase-config.js';
import { makeSupabaseStore } from './data-layer.js';

import {
  TEACHING_ROLES, STREAM, UPPER_STREAMS, DEFAULT_CURRICULUM, getCurriculumConfig, getStreamGrades, getStreams, getStreamNames, isStreamedGrade,
  normStream, DEFAULT_SUBJECTS, IE_SUBJECTS, IE_REMOVED,
  loose, docId, uniq, natCompare, isTeachingRole, normalizeClassId, gradeOfClass, sectionOfClass,
  defaultGroupFor, requirementsFor, effectiveStream, evaluateStudent, missingLabel, autoAssignEnrolment,
  buildContext, teachersFor, computeWorkload, studentsInList,
  toMin, examsOverlap, matchStudentsForExam, findExamConflicts, conflictsForDraft,
  examsForStudent, examsForInvigilator, compareExams, fmtDate, fmtBirth,
  toCsv, enrolmentToString,
  subjectsOfferedToGrade, papersFor, hasNoPaper, NO_PAPER_SUBJECTS, subjectModeFor, autoModeFor, coreStateFor, baseCoreStateFor, subjectGradeState, gradeStateLabel,
  TT_DAYS, TT_PERIOD_NUMBERS, periodInfo, slotDocId, entryFromAssignment, entryLabel, slotsOfTeacher,
  lessonsPerDay, timetableVenueClashes, compareTimetables, WHOLE_GRADE_GROUP, WHOLE_GRADE_SUBJECTS,
  subjectOfferedIn, examVenueIds, examSeating, examVenueOf, examVenueText, MAX_EXAM_VENUES
} from './rules-engine.js';

import { parseWorkbook, buildImportPlan, assignmentDocId } from './importer.js';
import { installFeatures } from './features.js';
import { installV7 } from './v7.js';
import { installV8 } from './v8.js';

/* =====================================================================
   1. Tiny helpers
   ===================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const COL = {
  staff: 'staff', students: 'students', classes: 'classes', subjects: 'subjects',
  assignments: 'teaching_assignments', venues: 'venues', exams: 'exam_timetable', timetable: 'timetable', settings: 'settings',
  calendar: 'calendar_events', relief: 'relief', activity: 'activity_log'
};
/** Collections that are read on demand with limit() instead of a live listener (the activity log is admin-only). */
const NO_SYNC = new Set(['activity']);
const KEY_OF = Object.fromEntries(Object.entries(COL).map(([k, v]) => [v, k]));
const ID_FIELD = { staff: 'TeacherCode', students: 'StudentID', classes: 'ClassID', subjects: 'SubjectID', venues: 'VenueID', exams: 'ExamID', assignments: null, timetable: null, settings: null, calendar: 'EventID', relief: null, activity: null };
const GRADES = [7, 8, 9, 10, 11];
const ROLE_RANK = ['PRINCIPAL', 'HEAD OF IISM AL', 'COORDINATOR', 'TEACHER', 'TEACHER AL'];

function debounce(fn, ms = 160) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function download(filename, text, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function slug(s) { return String(s ?? '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'file'; }
const today = () => new Date().toISOString().slice(0, 10);

function toast(msg, kind = 'info', ms = 4200) {
  const t = document.createElement('div');
  t.className = `toast toast-${kind}`;
  t.textContent = msg;
  $('#toast-root').appendChild(t);
  setTimeout(() => t.classList.add('toast-out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + src));
    document.head.appendChild(s);
  });
}

/* ---------- Modals ---------- */

const modalStack = [];

function openModal({ title, body, wide = false, footer = [], onOpen, onClose }) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `
    <div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">&times;</button></div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot"></div>
    </div>`;
  $('#modal-root').appendChild(wrap);
  const api = {
    el: wrap,
    body: $('.modal-body', wrap),
    close() {
      wrap.remove();
      const i = modalStack.indexOf(api);
      if (i >= 0) modalStack.splice(i, 1);
      if (onClose) onClose();
    }
  };
  const foot = $('.modal-foot', wrap);
  footer.forEach((b) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn ' + (b.kind === 'primary' ? 'btn-primary' : b.kind === 'danger' ? 'btn-danger' : '');
    btn.textContent = b.label;
    if (b.id) btn.id = b.id;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const r = b.onClick ? await b.onClick(api) : undefined;
        if (r !== false) api.close();
      } catch (e) {
        console.error(e);
        if (!e || !e.handled) toast(e && e.message ? e.message : String(e), 'error');
      } finally { btn.disabled = false; }
    });
    foot.appendChild(btn);
  });
  $('[data-close]', wrap).addEventListener('click', () => api.close());
  modalStack.push(api);
  if (onOpen) onOpen(api);
  const first = $('input:not([readonly]):not([type=checkbox]), select, textarea, button.btn-primary', api.body);
  if (first) first.focus();
  return api;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modalStack.length) modalStack[modalStack.length - 1].close();
});

function confirmDialog(message, { okLabel = 'Confirm', danger = false, title = 'Please confirm' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const m = openModal({
      title,
      body: `<p class="confirm-text">${message}</p>`,
      footer: [
        { label: 'Cancel', onClick: () => { done = true; resolve(false); } },
        { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: () => { done = true; resolve(true); } }
      ],
      onClose: () => { if (!done) resolve(false); }
    });
    return m;
  });
}

/** Shows a name list first: untick anyone to leave them out, then print or download only the ticked students. */
function previewStudentList(list, title, subtitle, opts = {}) {
  if (!list.length) { toast('There are no students in this list.', 'info'); return null; }
  const sections = listSections(list, opts);
  const extra = opts.extra;
  const span = 5 + (extra ? 1 : 0);
  const off = new Set();
  const rows = sections.map((sec) => {
    const tl = sectionTeacherLine(sec.students, opts);
    return `<tr class="pv-sec"><td colspan="${span}"><b>${esc(sec.label || 'All students')}</b> <small class="muted">${sec.students.length}</small>${tl ? `<div class="pv-teacher">${esc(tl)}</div>` : ''}</td></tr>`
      + sec.students.map((s) => `<tr><td><input type="checkbox" data-pv="${esc(s.StudentID)}" checked aria-label="Include ${esc(s.Name)}"></td><td>${esc(s.StudentID)}</td><td>${esc(s.Name)}</td><td>${esc(s.Gender)}</td><td>${esc(s.Class)}</td>${extra ? `<td>${esc(extra.map[s.StudentID] || '')}</td>` : ''}</tr>`).join('');
  }).join('');
  const picked = () => list.filter((s) => !off.has(s.StudentID));
  return openModal({
    title: `${title}${subtitle ? ' - ' + subtitle : ''}`, wide: true,
    body: `<div class="toolbar"><button type="button" class="btn btn-sm" data-pvall="1">Tick all</button><button type="button" class="btn btn-sm" data-pvall="0">Untick all</button><span class="muted" id="pv-n"></span></div>
      <div class="table-wrap pv-wrap"><table class="data"><thead><tr><th></th><th>StudentID</th><th>Name</th><th>Gender</th><th>Class</th>${extra ? `<th>${esc(extra.header)}</th>` : ''}</tr></thead><tbody>${rows}</tbody></table></div>`,
    footer: [
      { label: 'Close' },
      { label: 'Print / PDF', kind: 'primary', onClick: () => { const l = picked(); if (!l.length) { toast('Tick at least one student.', 'error'); return false; } printHtml(studentListSheet(l, title, subtitle, opts)); return false; } }
    ],
    onOpen: (api) => {
      const root = api.el;
      const count = () => { $('#pv-n', root).textContent = `${list.length - off.size} of ${list.length} ticked`; };
      root.addEventListener('change', (e) => {
        const id = e.target.dataset && e.target.dataset.pv;
        if (id === undefined) return;
        if (e.target.checked) off.delete(id); else off.add(id);
        count();
      });
      root.addEventListener('click', (e) => {
        const b = e.target.closest('[data-pvall]');
        if (!b) return;
        const on = b.dataset.pvall === '1';
        $$('[data-pv]', root).forEach((i) => { i.checked = on; if (on) off.delete(i.dataset.pv); else off.add(i.dataset.pv); });
        count();
      });
      count();
    }
  });
}
/* ---------- Print ---------- */

/** orientation: 'landscape' makes the browser print dialog open on A4 landscape without the user changing it. */
function printHtml(html, { orientation = 'portrait' } = {}) {
  const root = $('#print-root');
  root.innerHTML = html;
  document.body.classList.add('printing');
  let pageStyle = null;
  if (orientation === 'landscape') {
    pageStyle = document.createElement('style');
    pageStyle.textContent = '@page { size: A4 landscape; margin: 8mm; }';
    document.head.appendChild(pageStyle);
  }
  const cleanup = () => { document.body.classList.remove('printing'); root.innerHTML = ''; if (pageStyle) pageStyle.remove(); window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  setTimeout(() => window.print(), 60);
}

/* =====================================================================
   2. Data layer  (Supabase, or an in-memory demo store when
      supabase-config.js still holds the placeholder values)
   ===================================================================== */

function cleanValue(v) {
  if (Array.isArray(v)) return v.map(cleanValue);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) o[k] = cleanValue(x);
    return o;
  }
  return v;
}
function cleanDoc(data) {
  const o = {};
  for (const [k, x] of Object.entries(data)) {
    if (k.startsWith('_') || x === undefined) continue;
    o[k] = cleanValue(x);
  }
  return o;
}

function makeMemoryStore() {
  const mem = {};
  const att = new Map();
  const demoFb = [];
  const demoNotes = [];
  const listeners = {};
  Object.values(COL).forEach((c) => { mem[c] = new Map(); listeners[c] = new Set(); });
  const notify = (c) => {
    const docs = [...mem[c].entries()].map(([id, d]) => ({ ...JSON.parse(JSON.stringify(d)), _id: id }));
    listeners[c].forEach((cb) => cb(docs, false));
  };
  const apply = (op) => {
    if (op.type === 'delete') mem[op.col].delete(op.id);
    else if (op.type === 'merge') mem[op.col].set(op.id, { ...(mem[op.col].get(op.id) || {}), ...cleanDoc(op.data) });
    else mem[op.col].set(op.id, cleanDoc(op.data));
  };
  return {
    mode: 'memory',
    subscribe(colName, cb) {
      listeners[colName].add(cb);
      queueMicrotask(() => notify(colName));
      return () => listeners[colName].delete(cb);
    },
    async set(c, id, data) { apply({ type: 'set', col: c, id, data }); notify(c); },
    async merge(c, id, data) { apply({ type: 'merge', col: c, id, data }); notify(c); },
    async remove(c, id) { apply({ type: 'delete', col: c, id }); notify(c); },
    async enrol(ops, by) {
      ops.forEach((o) => {
        const cur = mem[COL.students].get(o.id);
        if (!cur) return;
        const e = { ...(cur.EnrolledSubjects || {}) };
        if (o.group == null) delete e[o.sub]; else e[o.sub] = o.group;
        mem[COL.students].set(o.id, { ...cur, EnrolledSubjects: e, ...(by ? { EnrolBy: by } : {}) });
      });
      notify(COL.students);
    },
    async teacherLogin(code, pass) {
      const s = mem[COL.staff].get(code);
      return !!(s && s.TeacherID && String(s.TeacherID).trim().toLowerCase() === String(pass).trim().toLowerCase());
    },
    async refresh() { /* nothing to reload in demo mode */ },
    async attSave(rows, by) { rows.forEach((r) => { const k = [r.d, r.p, r.s, r.i].join('|'); if (!r.st) att.delete(k); else att.set(k, { ...r, by: by || 'Admin' }); }); return rows.length; },
    async attDay(date, ids) { const set = new Set(ids); return [...att.values()].filter((r) => r.d === date && set.has(r.i)).map((r) => ({ p: r.p, s: r.s, i: r.i, st: r.st, by: r.by })); },
    async attOverview(date) {
      const g = new Map();
      [...att.values()].filter((r) => r.d === date).forEach((r) => {
        const k = r.p + '|' + r.s;
        const o = g.get(k) || { p: r.p, s: r.s, by: r.by, n: 0, P: 0, A: 0 };
        const st = r.st === 'L' ? 'P' : r.st === 'E' ? 'A' : r.st;
        o.n++; if (st === 'P' || st === 'A') o[st]++; g.set(k, o);
      });
      return [...g.values()];
    },
    async attRange(from, to, session) { return [...att.values()].filter((r) => r.s === session && r.d >= from && r.d <= to).map((r) => ({ d: r.d, p: r.p, i: r.i, st: r.st, by: r.by })); },
    async reliefSave(items, by) { items.forEach((it) => mem[COL.relief].set(it.id, cleanDoc({ ...it.doc, By: by || 'Admin' }))); notify(COL.relief); },
    async reliefDelete(ids) { ids.forEach((id) => mem[COL.relief].delete(id)); notify(COL.relief); },
    async cocuSave(rows) {
      rows.forEach((r) => {
        const cur = mem[COL.students].get(r.id);
        if (cur) mem[COL.students].set(r.id, { ...cur, SportHouse: r.house, Club: r.club, Props: { ...(cur.Props || {}), 'Sports / games': r.sports, 'Uniform body': r.uniform, 'Elite club': r.elite || '' } });
      });
      notify(COL.students);
      return rows.length;
    },
    async tcolorsSave(map, by) {
      const cur = mem[COL.settings].get('tcolors') || { _id: 'tcolors' };
      mem[COL.settings].set('tcolors', { ...cur, [by]: { ...map } });
      notify(COL.settings);
      return Object.keys(map).length;
    },
    async fbSubmit(message, page, by) {
      const who = by || 'Admin';
      const now = Date.now();
      const mine = demoFb.filter((f) => f.by === who);
      if (mine.some((f) => now - new Date(f.at).getTime() < 30000)) throw new Error('Please wait a moment before sending another message.');
      if (mine.filter((f) => now - new Date(f.at).getTime() < 3600000).length >= 3) throw new Error('You have sent 3 messages in the last hour. Please try again later.');
      demoFb.unshift({ id: 'fb' + now, by: who, message, page, status: 'new', at: new Date().toISOString() });
      return { ok: true };
    },
    async fbList() { return demoFb.map((f) => ({ ...f })); },
    async fbSet(id, status) { const f = demoFb.find((x) => x.id === id); if (f) f.status = status; },
    async fbDelete(id) { const i = demoFb.findIndex((x) => x.id === id); if (i >= 0) demoFb.splice(i, 1); },
    async notifSend(n) {
      const id = 'n' + Date.now() + Math.random().toString(36).slice(2, 5);
      demoNotes.unshift({ id, title: n.title, body: n.body || '', tab: n.tab || '', kind: n.kind || 'note', all: !(n.to || []).length, to: n.to || [], by: 'Admin', at: new Date().toISOString(), reads: new Set() });
      return id;
    },
    async notifList(by) {
      return demoNotes.filter((n) => n.all || n.to.includes(by)).map((n) => ({ id: n.id, title: n.title, body: n.body, tab: n.tab, kind: n.kind, at: n.at, read: n.reads.has(by) }));
    },
    async notifRead(ids, by) { demoNotes.forEach((n) => { if (ids.includes(n.id)) n.reads.add(by); }); return ids.length; },
    async notifSent() { return demoNotes.map((n) => ({ id: n.id, title: n.title, body: n.body, tab: n.tab, kind: n.kind, all: n.all, to: n.to, by: n.by, at: n.at, reads: n.reads.size })); },
    async notifDelete(id) { const i = demoNotes.findIndex((n) => n.id === id); if (i >= 0) demoNotes.splice(i, 1); },
    async recent(c, field, n) {
      return [...mem[c].entries()].map(([id, d]) => ({ ...JSON.parse(JSON.stringify(d)), _id: id }))
        .sort((a, b) => String(b[field]).localeCompare(String(a[field]))).slice(0, n);
    },
    async batch(ops, onProgress) {
      const cols = new Set();
      ops.forEach((o) => { apply(o); cols.add(o.col); });
      cols.forEach(notify);
      if (onProgress) onProgress(ops.length, ops.length);
    }
  };
}

const store = IS_CONFIGURED ? makeSupabaseStore() : makeMemoryStore();

/* =====================================================================
   3. Application state + derived data
   ===================================================================== */

const S = { staff: [], students: [], classes: [], subjects: [], assignments: [], venues: [], exams: [], timetable: [], settings: [], calendar: [], relief: [], activity: [] };

const UI = {
  tab: 'home',
  pendingTab: null,
  user: null,
  savedTeacher: null,
  teacher: null,        // { code, pass } after a teacher signs in with their passcode
  admin: false,
  demoAdmin: false,
  loaded: new Set(),
  built: new Set(),
  stale: new Set(),
  editing: {},          // viewKey -> row id currently edited inline
  selected: new Set(),  // selected student IDs
  f: {                  // persistent filters
    students: { q: '', cls: '', grade: '', stream: '', subject: '', group: '', status: '', sort: 'class', page: 1, show: false, view: '' },
    teachers: { q: '', sort: 'code', show: false, view: 'cards' },
    homeroom: { cls: '' },
    mysubjects: { open: '', month: new Date().toISOString().slice(0, 7), dateMode: 'blank', as: '' },
    staff: { q: '', role: '' },
    assignments: { q: '', teacher: '', subject: '', grade: '' },
    exams: { q: '', grade: '', subject: '', date: '', venue: '' },
    audit: { mode: 'all', cls: '', grade: '', sort: 'class' },
    subjects: { grade: '', manage: false },
    timetable: { teacher: '', compare: [], mode: 'edit', cmpOnlyFree: false, bulk: [] },
    workSort: 'students'
  },
  lastError: null
};

let ver = 0;
let _ctx = null, _ctxVer = -1, _work = null, _workVer = -1, _conf = null, _confVer = -1;
const ctx = () => { if (_ctxVer !== ver) { _ctx = buildContext(S); _ctxVer = ver; } return _ctx; };
const workload = () => { if (_workVer !== ver) { _work = computeWorkload(ctx()); _workVer = ver; } return _work; };
const conflicts = () => { if (_confVer !== ver) { _conf = findExamConflicts(ctx()); _confVer = ver; } return _conf; };

const SORTERS = {
  staff: (a, b) => (ROLE_RANK.indexOf(a.Role) + 1 || 99) - (ROLE_RANK.indexOf(b.Role) + 1 || 99) || natCompare(a.Name, b.Name),
  students: (a, b) => natCompare(a.Class, b.Class) || natCompare(a.Name, b.Name),
  classes: (a, b) => natCompare(a.ClassID, b.ClassID),
  subjects: (a, b) => {
    const ia = DEFAULT_SUBJECTS.findIndex(([, n]) => n === a.Name), ib = DEFAULT_SUBJECTS.findIndex(([, n]) => n === b.Name);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || natCompare(a.Name, b.Name);
  },
  assignments: (a, b) => natCompare(a.TeacherCode, b.TeacherCode) || natCompare(a.SubjectID, b.SubjectID) || natCompare(a.Grade, b.Grade) || natCompare(a.Class || a.Group, b.Class || b.Group),
  venues: (a, b) => natCompare(a.Name, b.Name),
  timetable: (a, b) => natCompare(a.TeacherCode, b.TeacherCode) || natCompare(a.Day, b.Day) || (a.Period - b.Period),
  settings: (a, b) => natCompare(a._id, b._id),
  calendar: (a, b) => String(a.Start).localeCompare(String(b.Start)) || natCompare(a.Title, b.Title),
  relief: (a, b) => String(b.Date).localeCompare(String(a.Date)) || (a.Period - b.Period),
  exams: compareExams
};

/* ---------- admin gate ---------- */

function isAdmin() { return UI.admin; }

function requireAdmin() {
  if (!isAdmin()) {
    toast('Sign in with the admin Google account to make changes.', 'error');
    const e = new Error('Not signed in as admin'); e.handled = true; throw e;
  }
}

function explainWriteError(e) {
  console.error(e);
  const code = e && e.code ? String(e.code) : '';
  if (code.includes('permission-denied')) {
    toast(!isAdmin() && UI.teacher
      ? 'Not allowed. Sign in again with your passcode.'
      : 'Not allowed. Sign in again as admin, and check the admin email in schema.sql.', 'error', 7000);
  } else if (!e || !e.handled) {
    toast('Save failed: ' + (e && e.message ? e.message : e), 'error', 7000);
  }
  if (e) e.handled = true;
}

/** Wrap a write so every admin action has the same guard + error reporting. */
async function write(fn) {
  requireAdmin();
  try { return await fn(); } catch (e) { explainWriteError(e); throw e; }
}

const saveDoc = async (key, id, data) => { const r = await write(() => store.set(COL[key], docId(id), data)); logActivity('admin.save', `Saved ${COL[key]} / ${id}`); return r; };
const mergeDoc = async (key, id, data) => { const r = await write(() => store.merge(COL[key], docId(id), data)); logActivity('admin.update', `Updated ${COL[key]} / ${id}`); return r; };
const removeDoc = async (key, id) => { const r = await write(() => store.remove(COL[key], docId(id))); logActivity('admin.delete', `Deleted ${COL[key]} / ${id}`); return r; };
const runBatch = async (ops, onProgress) => {
  const r = await write(() => store.batch(ops, onProgress));
  const cols = uniq(ops.map((o) => o.col));
  logActivity('admin.batch', `${ops.length} change(s) in ${cols.join(', ')}`);
  return r;
};

/* ---------- activity log (what each teacher and the admin did) ---------- */

let actSeq = 0;
/** One small document per action in activity_log. Only the admin can read it; the log never blocks real work. */
function logActivity(action, summary, extra = {}) {
  try {
    const admin = isAdmin();
    const by = extra.actor || (admin ? 'Admin' : UI.teacher ? UI.teacher.code : '');
    if (!by) return;
    const at = new Date().toISOString();
    const id = `${at.replace(/\D/g, '').slice(0, 17)}_${++actSeq}_${Math.random().toString(36).slice(2, 6)}`;
    const data = { Actor: by, Role: admin ? 'admin' : 'teacher', Action: action, Summary: String(summary || '').slice(0, 300), At: at };
    if (extra.teacher) data.TeacherCode = extra.teacher;
    if (!admin && UI.teacher) data.TeacherPass = UI.teacher.pass;
    Promise.resolve(store.set(COL.activity, id, data)).catch((e) => console.warn('activity log not saved', e && e.code));
  } catch (e) { /* ignored */ }
}

/* ---------- teacher passcode sign-in and teacher writes ---------- */

/* A teacher signs in with their TeacherCode and their TeacherID as the passcode.
   The database checks the passcode on every teacher save and limits it to that teacher's own records. */
const TEACHER_KEY = 'iism.teacher';

/** Returns the passcode when it is right, otherwise ''. */
async function checkTeacherLogin(code, typed) {
  const pass = String(typed == null ? '' : typed).trim();
  if (!code || !pass) return '';
  return (await store.teacherLogin(code, pass)) ? pass : '';
}

/** The teacher sign-in is kept on the device (localStorage) until the teacher taps Sign out, so it survives closing the app.
    Choosing "Keep me signed in" off keeps it for this browser session only. */
function saveTeacherLogin(keep = true) {
  try {
    localStorage.removeItem(TEACHER_KEY); sessionStorage.removeItem(TEACHER_KEY);
    if (UI.teacher) (keep ? localStorage : sessionStorage).setItem(TEACHER_KEY, JSON.stringify({ code: UI.teacher.code, pass: UI.teacher.pass, at: Date.now() }));
  } catch (e) { /* storage blocked */ }
}

/** Reads the remembered sign-in and applies it at once, so the teacher is signed in on the first screen even before the staff list arrives. */
function loadSavedTeacher() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(TEACHER_KEY) || sessionStorage.getItem(TEACHER_KEY) || 'null'); } catch (e) { saved = null; }
  UI.savedTeacher = saved && saved.code && saved.pass ? saved : null;
  if (UI.savedTeacher) UI.teacher = { code: UI.savedTeacher.code, pass: String(UI.savedTeacher.pass) };
  syncTeacher();
}

/** Checks the remembered sign-in once; signs the teacher out only when the database says the passcode is wrong. */
async function verifyTeacher() {
  const saved = UI.savedTeacher;
  if (!saved) return;
  UI.savedTeacher = null;
  try {
    if (!(await checkTeacherLogin(saved.code, saved.pass))) {
      UI.teacher = null;
      syncTeacher();
      try { localStorage.removeItem(TEACHER_KEY); sessionStorage.removeItem(TEACHER_KEY); } catch (e) { /* ignored */ }
      toast('Saved sign-in is no longer valid. Sign in again.', 'info');
      renderAuth();
      UI.built.forEach((v) => UI.stale.add(v));
      refreshView(UI.tab);
    }
  } catch (e) { /* offline: keep the saved sign-in */ }
}

function logoutTeacher() {
  UI.teacher = null;
  syncTeacher();
  saveTeacherLogin();
  try { localStorage.removeItem(TEACHER_KEY); sessionStorage.removeItem(TEACHER_KEY); } catch (e) { /* ignored */ }
  renderAuth();
  UI.built.forEach((v) => UI.stale.add(v));
  refreshView(UI.tab);
}

const MS_LOGO = '<svg viewBox="0 0 21 21" width="16" height="16" aria-hidden="true"><path fill="#f25022" d="M0 0h10v10H0z"/><path fill="#7fba00" d="M11 0h10v10H11z"/><path fill="#00a4ef" d="M0 11h10v10H0z"/><path fill="#ffb900" d="M11 11h10v10H11z"/></svg>';

/** Goes to the Microsoft sign-in page. The person comes back here signed in (see initAuth). */
async function signInMicrosoft() {
  try {
    const { error } = await store.signInMicrosoft();
    if (error) throw error;
  } catch (e) {
    console.error(e);
    toast('Microsoft sign-in failed: ' + ((e && e.message) || e), 'error', 10000);
  }
}

/** Signs a teacher in with their linked Microsoft account. */
function enterMicrosoft(code) {
  const fresh = !(UI.teacher && UI.teacher.code === code && UI.teacher.pass === MS_PASS);
  UI.savedTeacher = null;
  UI.teacher = { code, pass: MS_PASS };
  syncTeacher();
  saveTeacherLogin(true);
  if (fresh) { logActivity('login', `${code} signed in with Microsoft`); toast(`Signed in: ${fullName(code)}`, 'success'); }
}

/** First Microsoft sign-in: ask once which teacher this is. */
function openMicrosoftLink(email) {
  const staff = [...S.staff].filter((s) => s.TeacherCode).sort(byCode);
  let linked = false;
  return openModal({
    title: 'One more step, only this once',
    body: `<p>You signed in as <b>${esc(email)}</b>. Choose your code and type your TeacherID to connect this account. Next time, the Microsoft button is enough.</p>
      <div class="form-grid">
        <div><label class="lbl" for="ml-code">Teacher code</label><select id="ml-code" class="cell-input"><option value="">Choose</option>${options(staff.map((s) => ({ value: s.TeacherCode, label: s.TeacherCode })), '')}</select></div>
        <div><label class="lbl" for="ml-pass">TeacherID</label><input id="ml-pass" class="cell-input" type="password" autocomplete="off"></div>
      </div>
      <p class="text-bad small" id="ml-err" hidden></p>`,
    footer: [
      { label: 'Cancel' },
      {
        label: 'Connect', kind: 'primary',
        onClick: async (api) => {
          const err = $('#ml-err', api.el);
          const code = $('#ml-code', api.el).value, pass = $('#ml-pass', api.el).value.trim();
          if (!code || !pass) { err.hidden = false; err.textContent = 'Choose your code and type your TeacherID.'; return false; }
          try {
            enterMicrosoft(await store.linkMicrosoft(code, pass));
            linked = true;
          } catch (e) { err.hidden = false; err.textContent = (e && e.message) || 'Could not connect the account.'; return false; }
          renderAuth();
          UI.built.forEach((v) => UI.stale.add(v));
          refreshView(UI.tab);
          return true;
        }
      }
    ],
    onClose: () => { if (!linked) store.signOut(); }
  });
}

/** Admin: the Microsoft accounts that teachers have connected, with a way to remove a wrong one. */
async function openMicrosoftList() {
  requireAdmin();
  let list;
  try { list = await store.msList(); } catch (e) { toast('Could not read the list. Run update-v13.sql once in Supabase.', 'error', 7000); return; }
  const html = () => (list.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Code</th><th>Name</th><th>Microsoft account</th><th></th></tr></thead><tbody>${list.map((r) => `<tr><td><b>${esc(r.code)}</b></td><td>${esc(fullName(r.code))}</td><td>${esc(r.email)}</td><td class="actions"><button type="button" class="btn btn-sm btn-danger-ghost" data-msdel="${esc(r.code)}">Remove</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nobody has connected a Microsoft account yet.</p>');
  openModal({
    title: 'Microsoft accounts', wide: true,
    body: `<p class="muted small">Teachers connect their own account the first time they sign in with Microsoft. Remove a wrong one here; the teacher can then connect again.</p><div id="ms-rows">${html()}</div>`,
    footer: [{ label: 'Close' }],
    onOpen: (api) => {
      api.el.addEventListener('click', async (ev) => {
        const b = ev.target.closest('[data-msdel]');
        if (!b) return;
        b.disabled = true;
        try {
          await store.msRemove(b.dataset.msdel);
          list = list.filter((r) => r.code !== b.dataset.msdel);
          $('#ms-rows', api.el).innerHTML = html();
          toast('Removed.', 'success', 1800);
        } catch (e) { b.disabled = false; toast('Could not remove it.', 'error'); }
      });
    }
  });
}

function openTeacherLogin() {
  const staff = [...S.staff].filter((s) => isTeachingRole(s.Role)).sort(byCode);
  const others = [...S.staff].filter((s) => !isTeachingRole(s.Role) && s.TeacherCode).sort(byCode);
  const choice = (s) => ({ value: s.TeacherCode, label: s.TeacherCode });
  return openModal({
    title: 'Teacher and staff sign in',
    body: `${store.signInMicrosoft ? `<div class="btn-row"><button type="button" class="btn" id="tl-ms">${MS_LOGO} Sign in with Microsoft</button></div>
      <p class="muted small">Or use your code and passcode:</p>` : ''}<div class="form-grid">
        <div><label class="lbl" for="tl-code">Teacher code</label><select id="tl-code" class="cell-input"><option value="">Choose</option>${options(staff.map(choice), '')}${others.length ? `<optgroup label="Other staff">${options(others.map(choice), '')}</optgroup>` : ''}</select></div>
        <div><label class="lbl" for="tl-pass">Passcode</label><input id="tl-pass" class="cell-input" type="password" autocomplete="off" autocapitalize="characters" placeholder="Teacher ID"></div>
        <label class="check full"><input type="checkbox" id="tl-keep" checked> Keep me signed in</label>
      </div>
      <p class="text-bad small" id="tl-err" hidden></p>`,
    footer: [
      { label: 'Cancel' },
      {
        label: 'Sign in', kind: 'primary',
        onClick: async (api) => {
          const code = $('#tl-code', api.el).value;
          const typed = $('#tl-pass', api.el).value;
          const err = $('#tl-err', api.el);
          let real = '';
          try { real = code ? await checkTeacherLogin(code, typed) : ''; } catch (e) { err.hidden = false; err.textContent = 'Could not reach the database.'; return false; }
          if (!real) { err.hidden = false; err.textContent = code ? 'Wrong passcode.' : 'Choose your code.'; return false; }
          UI.teacher = { code, pass: real };
          syncTeacher();
          saveTeacherLogin($('#tl-keep', api.el).checked);
          logActivity('login', `${fullName(code)} signed in`);
          renderAuth();
          UI.built.forEach((v) => UI.stale.add(v));
          toast(`Signed in: ${fullName(code)}`, 'success');
          refreshView(UI.tab);
          return true;
        }
      }
    ],
    onOpen: (api) => {
      const ms = $('#tl-ms', api.el);
      if (ms) ms.addEventListener('click', signInMicrosoft);
      $('#tl-pass', api.el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $$('.modal-foot .btn-primary', api.el)[0].click(); } });
    }
  });
}

/* ---------- three levels: admin, coordinator, teacher ---------- */

const accessCfg = () => S.settings.find((d) => d._id === 'access') || {};
const departments = () => (Array.isArray(accessCfg().Departments) ? accessCfg().Departments : []).filter((d) => d && d.id);
const coordRule = (code) => { const c = (accessCfg().Coordinators || {})[code]; return c && typeof c === 'object' ? c : null; };
/** Whether the signed-in coordinator may use a permission (Attendance, Relief, Timetable) for a teacher. Mirrors the database rule. */
function coordCan(perm, target) {
  if (!UI.teacher || isAdmin()) return false;
  const c = coordRule(UI.teacher.code);
  if (!c || !c[perm]) return false;
  if (!target || target === UI.teacher.code) return true;
  if ((c.Teachers || []).includes(target)) return true;
  return departments().some((d) => (c.Depts || []).includes(d.id) && (d.members || []).includes(target));
}
/** Teachers a coordinator can reach with a permission (their own code first). */
const coordTeachers = (perm) => (UI.teacher ? uniq([UI.teacher.code, ...teachingStaff().map((s) => s.TeacherCode).filter((c) => coordCan(perm, c))]) : []);
/** Student records are for signed-in staff only (update-v12.sql enforces it in the database). */
const seesStudents = () => isAdmin() || !!UI.teacher;
/** Tells the data layer who is signed in, so it can read or drop the student list. */
function syncTeacher() { if (store.setTeacher) store.setTeacher(UI.teacher); }
const roleLevel = () => (isAdmin() ? 'admin' : UI.teacher ? (coordRule(UI.teacher.code) ? 'coordinator' : 'teacher') : 'visitor');
const departmentOf = (code) => departments().filter((d) => (d.members || []).includes(code)).map((d) => d.name).join(', ');

/** Admin can change any teacher's records. A signed-in teacher can only change their own (a coordinator also the timetables the admin allowed). */
const canEditAs = (code, key) => isAdmin() || (!!UI.teacher && !!code && (UI.teacher.code === code || (key === 'timetable' && coordCan('Timetable', code))));

/** The admin's lock: when On, teachers (not the admin) cannot change the ticked areas. Mirrors the database check. */
const LOCK_AREAS = [
  ['Subjects', 'My subjects', 'adding or removing subjects and choosing students'],
  ['Timetable', 'Timetable', 'placing lessons in the timetable'],
  ['Attendance', 'Attendance', 'marking attendance'],
  ['Relief', 'Relief', 'planning relief'],
  ['Cocu', 'Sports & COCU', 'sports house, club and uniform body']
];
const lockCfg = () => appSettings().Lock || {};
const isLocked = (area) => !isAdmin() && !!lockCfg().On && lockCfg()[area] !== false;
const LOCK_TEXT = 'The admin has locked changes. Ask the admin to unlock.';
/** True (with a message) when an area is locked for the person using the app. */
function lockedNow(area) {
  if (!isLocked(area)) return false;
  toast(LOCK_TEXT, 'error', 4500);
  return true;
}
const lockNoteHtml = (area) => (isLocked(area) ? `<div class="note lock-note"><b>Locked.</b> ${LOCK_TEXT} You can still look at everything.</div>` : '');

function requireAs(code, key) {
  if (lockedNow(key === 'timetable' ? 'Timetable' : 'Subjects')) { const e = new Error('Locked'); e.handled = true; throw e; }
  if (!canEditAs(code, key)) {
    toast(UI.teacher ? 'You can only change your own subjects and timetable.' : 'Sign in as a teacher (passcode) or as admin to make changes.', 'error');
    const e = new Error('Not allowed'); e.handled = true; throw e;
  }
}

async function writeAs(code, fn, key) {
  requireAs(code, key);
  try { return await fn(); } catch (e) { explainWriteError(e); throw e; }
}

/** Extra field the rules use to verify a teacher write. */
const passFor = (code) => (!isAdmin() && UI.teacher && (UI.teacher.code === code || coordCan('Timetable', code)) ? { TeacherPass: UI.teacher.pass, LoginCode: UI.teacher.code } : {});

/** Teacher-aware save / remove. Teachers cannot delete, so a removal blanks or flags the record and the app hides it. */
function describeWrite(key, data, removed) {
  if (key === 'assignments') {
    const who = data.Class ? `class ${data.Class}` : data.Group === WHOLE_GRADE_GROUP ? `whole grade ${data.Grade}` : `grade ${data.Grade} ${blockWho(data)}`;
    return removed ? `Removed ${subjectName(data.SubjectID)} (${who})` : `Added or changed ${subjectName(data.SubjectID)} (${who})${data.Venue ? ' at ' + data.Venue : ''}`;
  }
  if (key === 'timetable') {
    const en = data.Entries || [];
    return en.length ? `Timetable ${data.Day} period ${data.Period}: ${uniq(en.map((e) => subjectName(e.SubjectID) + ' ' + (e.Class || (e.Group === WHOLE_GRADE_GROUP ? 'Gr ' + e.Grade : 'Gr ' + e.Grade + ' ' + blockWho(e))))).join(', ')}` : `Cleared timetable ${data.Day} period ${data.Period}`;
  }
  return `Changed ${COL[key]}`;
}
const logWrite = (key, code, data, removed) => logActivity(key === 'timetable' ? (removed ? 'timetable.clear' : 'timetable.save') : (removed ? 'assignment.remove' : 'assignment.save'), describeWrite(key, data, removed) + (isAdmin() ? ` for ${code}` : ''), { teacher: code });

const saveAs = async (key, code, id, data) => {
  const r = await writeAs(code, () => store.set(COL[key], docId(id), { ...data, ...passFor(code) }), key);
  logWrite(key, code, data, key === 'assignments' ? !!data.Removed : !(data.Entries || []).length);
  return r;
};
async function removeAs(key, code, id, softData) {
  const r = await writeAs(code, () => (isAdmin()
    ? store.remove(COL[key], docId(id))
    : store.set(COL[key], docId(id), { ...softData, ...passFor(code) })), key);
  logWrite(key, code, softData, true);
  return r;
}

/** Teachers enrol students in their own subjects. Only the EnrolledSubjects entry of that subject changes.
    ops: [{ id: StudentID doc id, sub: subject name, group: code | null (null = take the student out) }] */
async function enrolStudents(code, ops, summary) {
  requireAs(code);
  if (!ops.length) return;
  try {
    if (isAdmin()) await store.enrol(ops.map((o) => ({ ...o, id: docId(o.id) })), '', '');
    else await store.enrol(ops.map((o) => ({ ...o, id: docId(o.id) })), code, UI.teacher.pass);
  } catch (e) { explainWriteError(e); throw e; }
  logActivity('enrol', summary, { teacher: code });
}

/* ---------- subscriptions ---------- */

const unsubs = [];

function startSync() {
  Object.keys(COL).filter((key) => !NO_SYNC.has(key)).forEach((key) => {
    const unsub = store.subscribe(COL[key], (docs, fromCache) => {
      const list = docs.filter((d) => {
        // teachers cannot delete: they "remove" an assignment or empty a slot, and those records are hidden here
        if (key === 'assignments') return !d.Removed;
        if (key === 'timetable') return Array.isArray(d.Entries) && d.Entries.length > 0;
        return true;
      }).map((d) => {
        if (key === 'assignments') return { ...d, id: d._id };
        // Older records may still say 'Humanities/Ghazali'; show them as 'Humanities'.
        if ((key === 'students' || key === 'classes') && d.Stream) return { ...d, Stream: normStream(d.Stream) };
        return d;
      });
      list.sort(SORTERS[key]);
      S[key] = list;
      UI.loaded.add(key);
      if (key === 'staff') verifyTeacher();
      if (key === 'settings') applyAppearance();
      ver++;
      scheduleRender();
      setConnection(fromCache ? 'cache' : 'live');
    }, (err) => {
      if (key === 'relief') { console.warn('Relief table not found yet: run update-v7.sql in Supabase.', err); return; }
      console.error('Database read failed for', key, err);
      UI.lastError = err;
      setConnection('error', err);
    });
    unsubs.push(unsub);
  });
}

function setConnection(state, err) {
  const pill = $('#conn-pill');
  if (!pill) return;
  pill.className = 'pill';
  if (store.mode === 'memory') { pill.textContent = 'Demo (offline)'; pill.classList.add('pill-warn'); return; }
  if (state === 'error') {
    pill.textContent = err && String(err.code).includes('permission') ? 'Read blocked' : 'Offline';
    pill.classList.add('pill-bad');
    return;
  }
  pill.textContent = state === 'cache' ? 'Cached' : 'Live';
  pill.classList.add(state === 'cache' ? 'pill-warn' : 'pill-ok');
}

/* ---------- render scheduling ---------- */

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    UI.built.forEach((v) => { if (v !== UI.tab) UI.stale.add(v); });
    refreshView(UI.tab);
    document.dispatchEvent(new CustomEvent('iism-data'));
  });
}

function refreshView(name) {
  const v = VIEWS[name];
  if (!v) return;
  if (!UI.built.has(name)) { v.build(); UI.built.add(name); }
  if (UI.editing[name]) { UI.stale.add(name); return; }   // do not wipe a row that is being edited
  v.refresh();
  UI.stale.delete(name);
  showLockBanner(name);
  updateAdminVisibility();
}

/** A short "Locked" note at the top of every view that the admin's lock covers. */
const LOCK_VIEWS = { mysubjects: 'Subjects', homeroom: 'Subjects', timetable: 'Timetable', attendance: 'Attendance', relief: 'Relief', cocu: 'Cocu' };
function showLockBanner(name) {
  const area = LOCK_VIEWS[name];
  const el = area && $(`#view-${name}`);
  if (!el) return;
  let b = el.querySelector(':scope > .lock-banner');
  const on = isLocked(area);
  if (!on) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement('div'); b.className = 'lock-banner'; el.prepend(b); }
  b.innerHTML = lockNoteHtml(area);
}

function endEdit(name) {
  UI.editing[name] = null;
  refreshView(name);
}

/* ---------- tabs: who sees what ---------- */

/** who: 'public' = everyone, 'signedin' = any signed-in teacher or staff member (or admin), 'teacher' = signed-in teacher (or admin), 'admin' = admin only.
    hideable = the admin can show or hide the tab for visitors and teachers in Settings. */
const TAB_DEFS = [
  { id: 'home', label: 'Home', who: 'public' },
  { id: 'dashboard', label: 'Dashboard', who: 'admin' },
  { id: 'students', label: 'Students', who: 'signedin', hideable: true },
  { id: 'teachers', label: 'Teachers', who: 'public', hideable: true },
  { id: 'staff', label: 'Staff', who: 'public', hideable: true },
  { id: 'mysubjects', label: 'My subjects', who: 'teacher', hideable: true },
  { id: 'homeroom', label: 'My Homeroom', who: 'homeroom', hideable: true },
  { id: 'classes', label: 'Classes', who: 'admin' },
  { id: 'subjects', label: 'Subjects', who: 'admin' },
  { id: 'timetable', label: 'Timetable', who: 'teacher', hideable: true },
  { id: 'attendance', label: 'Attendance', who: 'teacher', hideable: true },
  { id: 'relief', label: 'Relief', who: 'coord:Relief', hideable: true },
  { id: 'cocu', label: 'Sports & COCU', who: 'coord:Cocu', hideable: true },
  { id: 'calendar', label: 'Calendar', who: 'public', hideable: true },
  { id: 'exams', label: 'Exams', who: 'public', hideable: true },
  { id: 'exports', label: 'Exports', who: 'admin' },
  { id: 'audit', label: 'Audit', who: 'admin' },
  { id: 'activity', label: 'Activity log', who: 'admin' },
  { id: 'notices', label: 'Messages', who: 'admin' },
  { id: 'access', label: 'Access', who: 'admin' },
  { id: 'settings', label: 'Settings', who: 'admin' }
];
const tabDef = (id) => TAB_DEFS.find((t) => t.id === id);
const appSettings = () => S.settings.find((d) => d._id === 'app') || {};
/** Tabs in the order the admin chose in Settings (Home always first; new tabs go to the end). */
function orderedTabs() {
  const saved = (appSettings().TabOrder || []).filter((id) => id !== 'home' && tabDef(id));
  const rest = TAB_DEFS.filter((t) => t.id !== 'home' && !saved.includes(t.id)).map((t) => t.id);
  return [TAB_DEFS[0], ...[...saved, ...rest].map(tabDef)];
}
async function saveTabSettings(patch) {
  const cur = { ...appSettings() };
  delete cur._id;
  await saveDoc('settings', 'app', { HiddenTabs: [], HiddenAdmin: [], TabOrder: [], Font: '', FontSize: '', ...cur, ...patch });
}
/** Tabs the admin hid from teachers and visitors (they stay in the admin's own view). */
const hiddenTabs = () => new Set(((S.settings.find((d) => d._id === 'app') || {}).HiddenTabs) || []);
/** Tabs the admin hid from their own tab bar (they stay for teachers, and can still be opened from Settings). */
const hiddenForAdmin = () => new Set(((S.settings.find((d) => d._id === 'app') || {}).HiddenAdmin) || []);
/** The Exams tab is the on/off switch for everything about exams (schedules, slips, invigilation). */
const examOn = () => !hiddenTabs().has('exams');
const tabLabel = (t) => (t.id === 'timetable' && !isAdmin() ? 'My timetable' : t.id === 'mysubjects' && isAdmin() ? 'By teacher' : t.id === 'homeroom' && isAdmin() ? 'Homerooms' : t.label);
const homeroomClassesOf = (code) => (code ? S.classes.filter((cl) => cl.HomeroomTeacherCode === code).sort((a, b) => natCompare(a.ClassID, b.ClassID)) : []);

/** Tabs the admin switched off for one teacher in the Access table. */
const tabOnFor = (code) => { const o = (accessCfg().TabOn || {})[code]; return Array.isArray(o) ? o : []; };
const tabOffFor = (code) => { const o = (accessCfg().TabOff || {})[code]; return Array.isArray(o) ? o : []; };

function tabAllowed(id) {
  const t = tabDef(id);
  if (!t || !VIEWS[id]) return false;
  if (isAdmin()) return true;
  if (t.who === 'admin') return false;
  if (t.who.startsWith('coord:') && !coordCan(t.who.slice(6))) return false;
  if ((t.who === 'teacher' || t.who === 'signedin') && !UI.teacher) return false;
  // office and support staff see the teaching tabs only when the admin switched them on in Access
  if (t.who === 'teacher' && isOtherStaff(UI.teacher.code) && !tabOnFor(UI.teacher.code).includes(id)) return false;
  if (t.who === 'homeroom' && !(UI.teacher && homeroomClassesOf(UI.teacher.code).length)) return false;
  if (UI.teacher && tabOffFor(UI.teacher.code).includes(id)) return false;
  return !(t.hideable && hiddenTabs().has(id));
}

/** Whether the tab is listed on the tab bar of whoever is looking (the admin can hide tabs from their own bar). */
function tabShown(id) {
  if (!tabAllowed(id)) return false;
  if (isAdmin() && id !== 'home' && id !== 'settings' && hiddenForAdmin().has(id)) return false;
  return true;
}

const NAV_GROUPS = [
  { title: '', ids: ['home', 'dashboard'] },
  { title: 'People', ids: ['students', 'teachers', 'staff', 'classes', 'subjects', 'homeroom', 'mysubjects', 'cocu'] },
  { title: 'Daily', ids: ['timetable', 'attendance', 'relief', 'calendar', 'exams'] },
  { title: 'Admin', ids: ['notices', 'exports', 'audit', 'activity', 'access', 'settings'] }
];

/** The Marks side app link: the admin switches it on or off in Settings (separately for the admin's own menu and for teachers and visitors). */
const marksShown = () => (isAdmin() ? !hiddenForAdmin().has('marks') : !hiddenTabs().has('marks'));

/** The student page (student.html): the admin opens or closes it in Settings. */
const studentPageOn = () => !hiddenTabs().has('studentpage');

function renderTabs() {
  const nav = $('#tabs');
  const lm = $('#link-marks');
  if (lm) lm.hidden = !marksShown();
  const ls = $('#link-student');
  if (ls) ls.hidden = seesStudents() || !studentPageOn();
  const list = orderedTabs().filter((t) => tabShown(t.id));
  const sig = list.map((t) => t.id + ':' + tabLabel(t)).join('|');
  if (nav.dataset.sig === sig) return;
  nav.dataset.sig = sig;
  const byId = {};
  list.forEach((t) => { byId[t.id] = t; });
  const btn = (t) => `<button role="tab" class="tab ${t.who === 'admin' ? 'admin-only' : ''}" data-tab="${t.id}" aria-selected="${t.id === UI.tab}">${iconSvg(t.id)}<span>${esc(tabLabel(t))}</span></button>`;
  const placed = new Set();
  const html = NAV_GROUPS.map((g) => {
    const items = g.ids.map((id) => byId[id]).filter(Boolean);
    items.forEach((t) => placed.add(t.id));
    if (!items.length) return '';
    return `<div class="side-group">${g.title ? `<div class="side-title">${esc(g.title)}</div>` : ''}${items.map(btn).join('')}</div>`;
  });
  const rest = list.filter((t) => !placed.has(t.id));
  if (rest.length) html.push(`<div class="side-group">${rest.map(btn).join('')}</div>`);
  nav.innerHTML = html.join('');
}

function setSidebar(open) {
  const wide = window.matchMedia('(min-width: 1000px)').matches;
  if (wide) {
    document.body.classList.toggle('sb-collapsed', !open);
    try { localStorage.setItem('iism.sb', open ? '1' : '0'); } catch (e) { /* storage blocked */ }
  } else {
    document.body.classList.toggle('sb-open', open);
  }
  const m = $('#btn-menu');
  if (m) m.setAttribute('aria-expanded', String(open));
}
function sidebarOpen() {
  return window.matchMedia('(min-width: 1000px)').matches ? !document.body.classList.contains('sb-collapsed') : document.body.classList.contains('sb-open');
}

function showTab(name) {
  if (!VIEWS[name]) name = 'home';
  if (!tabAllowed(name)) {
    const t = tabDef(name);
    if (t && (t.who === 'admin' || t.who === 'teacher' || t.who === 'signedin' || t.who === 'homeroom' || t.who.startsWith('coord:'))) UI.pendingTab = name;
    name = 'home';
  }
  UI.tab = name;
  const nav = $('#tabs');
  nav.dataset.sig = '';
  renderTabs();
  $$('.tab').forEach((t) => {
    const on = t.dataset.tab === name;
    t.setAttribute('aria-selected', String(on));
    if (on && t.scrollIntoView && t.offsetParent) { try { t.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) { /* ignored */ } }
  });
  $$('.view').forEach((v) => { v.hidden = v.dataset.view !== name; });
  if (location.hash.slice(1) !== name) history.replaceState(null, '', '#' + name);
  refreshView(name);
  window.scrollTo({ top: 0 });
}

function updateAdminVisibility() {
  document.body.classList.toggle('is-admin', isAdmin());
  document.body.classList.toggle('is-teacher', !isAdmin() && !!UI.teacher);
  renderTabs();
  if (!tabAllowed(UI.tab)) showTab('home');
  else if (UI.pendingTab && tabAllowed(UI.pendingTab)) { const t = UI.pendingTab; UI.pendingTab = null; showTab(t); }
}

/* ---------- small formatters used everywhere ---------- */

const subjectName = (sid) => (ctx().subjectById[sid] || {}).Name || sid || '';
const teacherName = (code) => (ctx().staffByCode[code] || {}).Name || '';
const teacherTag = (code) => code ? `<span class="tcode" title="${esc(teacherName(code))}">${esc(code)}</span>` : '<span class="muted">-</span>';
const studentLabel = (id) => { const s = ctx().studentById[id]; return s ? s.Name : id; };

function badge(text, kind = '', title = '') {
  return `<span class="badge ${kind ? 'badge-' + kind : ''}" ${title ? `title="${esc(title)}"` : ''}>${esc(text)}</span>`;
}

function options(list, selected, { blank = null } = {}) {
  const items = list.map((o) => (typeof o === 'object' ? o : { value: o, label: o }));
  return (blank !== null ? `<option value="">${esc(blank)}</option>` : '') +
    items.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(selected ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('');
}

const teachingStaff = () => S.staff.filter((s) => isTeachingRole(s.Role));
/** Office and support staff: everyone whose role is not a teaching role. They are never listed with the teachers. */
const otherStaff = () => S.staff.filter((s) => !isTeachingRole(s.Role));
const isOtherStaff = (code) => { const r = ctx().staffByCode[code]; return !!r && !isTeachingRole(r.Role); };
const byCode = (a, b) => String(a.TeacherCode).localeCompare(String(b.TeacherCode), undefined, { sensitivity: 'base', numeric: true });
/** Dropdowns show only the short TeacherCode, sorted alphabetically. Full names are used on printed sheets and slips. */
const teacherOptions = (list = teachingStaff()) => [...list].sort(byCode).map((s) => ({ value: s.TeacherCode, label: s.TeacherCode }));
const fullName = (code) => teacherName(code) || code;
const classOptions = () => S.classes.map((c) => ({ value: c.ClassID, label: c.ClassID }));
/** Subjects offered to a grade (empty until a grade is chosen); keeps a current value selectable. */
const gradeSubjectOptions = (grade, cur) => {
  const list = grade ? offeredSubjects(grade).map((x) => ({ value: x.SubjectID, label: x.Name })) : [];
  if (cur && !list.some((o) => o.value === cur)) list.push({ value: cur, label: (ctx().subjectById[cur] || {}).Name || cur });
  return list;
};
const gradeClassOptions = (grade) => (grade ? S.classes.filter((cl) => Number(cl.Grade) === Number(grade)).sort(SORTERS.classes) : S.classes).map((cl) => ({ value: cl.ClassID, label: cl.ClassID }));
const subjectOptions = () => S.subjects.map((s) => ({ value: s.SubjectID, label: s.Name }));
/** Every venue: the listed venues plus one per class (capacity = number of students in the class unless overridden). */
const allVenues = () => ctx().allVenues;
/** Names of the venues of an exam (a class room for each class, or the 1-3 venues chosen), as text. */
const examVenueNames = (e) => examVenueText(e, ctx()) || '';
const examUsesVenue = (e, vid) => examVenueIds(e, ctx()).includes(vid);
/** Short names of the venues an exam uses, plus the combined seats. */
function examVenueInfo(e) {
  const c = ctx();
  const ids = examVenueIds(e, c);
  const seats = ids.reduce((sum, id) => sum + (Number((c.venueById[id] || {}).SeatingCapacity) || 0), 0);
  return { ids, names: ids.map((id) => (c.venueById[id] || {}).Name || id), seats, known: ids.every((id) => c.venueById[id] && Number(c.venueById[id].SeatingCapacity)) };
}
const venueName = (id) => { const v = ctx().venueById[id]; return v ? v.Name : (id || ''); };
const venueOptions = () => allVenues().map((v) => ({ value: v.VenueID, label: `${v.Name} (${v.SeatingCapacity})` }));
/** Venue choices for a teaching assignment; keeps an older free-text value selectable. */
const assignVenueOptions = (cur) => {
  const list = allVenues().map((v) => ({ value: v.VenueID, label: v.IsClass ? `Class ${v.VenueID}` : (v.Name && v.Name !== v.VenueID ? `${v.Name} (${v.VenueID})` : v.VenueID) }));
  if (cur && !list.some((o) => o.value === cur)) list.push({ value: cur, label: cur });
  return list;
};

function bar(value, max, { warnAt = 0.9, label = '' } = {}) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  const over = max > 0 && value > max;
  const cls = over ? 'bar-over' : max > 0 && value / max >= warnAt ? 'bar-warn' : 'bar-ok';
  return `<div class="bar ${cls}" title="${esc(label || `${value} / ${max}`)}"><div class="bar-fill" style="width:${max > 0 ? pct : 0}%"></div><span class="bar-text">${value} / ${max || '?'}</span></div>`;
}

/** Delegated click handling for [data-act] buttons inside a root. */
function bindActions(root, map) {
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t || !root.contains(t) || t.disabled) return;
    const fn = map[t.dataset.act];
    if (fn) { e.preventDefault(); fn(t, e); }
  });
}

function rowValues(rowEl) {
  const v = {};
  $$('[data-f]', rowEl).forEach((i) => {
    v[i.dataset.f] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? (i.value === '' ? null : Number(i.value)) : i.value.trim();
  });
  return v;
}

function inputHtml({ f, type = 'text', value = '', list = '', ro = false, ph = '', w = '' }) {
  if (type === 'checkbox') return `<input type="checkbox" data-f="${f}" ${value ? 'checked' : ''} ${ro ? 'disabled' : ''}>`;
  return `<input class="cell-input ${w}" type="${type}" data-f="${f}" value="${esc(value)}" ${list ? `list="${list}"` : ''} ${ro ? 'readonly' : ''} placeholder="${esc(ph)}">`;
}
function selectHtml({ f, opts, value, blank = null, w = '' }) {
  return `<select class="cell-input ${w}" data-f="${f}">${options(opts, value, { blank })}</select>`;
}

/* =====================================================================
   4. Auth
   ===================================================================== */

function renderAuth() {
  const chip = $('#user-chip');
  const inBtn = $('#btn-signin');
  const outBtn = $('#btn-signout');
  const tBtn = $('#btn-teacher');
  const google = !!(UI.user || UI.demoAdmin);
  if (google && isAdmin()) {
    const email = UI.user ? UI.user.email : 'demo@local';
    chip.hidden = false; chip.textContent = `Admin - ${email}`; chip.className = 'user-chip user-chip-admin';
    inBtn.hidden = true; tBtn.hidden = true; outBtn.hidden = false;
  } else if (UI.teacher) {
    chip.hidden = false; chip.textContent = `${roleLevel() === 'coordinator' ? 'Coordinator' : 'Teacher'} - ${UI.teacher.code}`; chip.className = 'user-chip';
    chip.title = fullName(UI.teacher.code);
    inBtn.hidden = true; tBtn.hidden = true; outBtn.hidden = false;
  } else if (google) {
    chip.hidden = false; chip.textContent = `${UI.user ? UI.user.email : 'demo'} (view only)`; chip.className = 'user-chip';
    inBtn.hidden = true; tBtn.hidden = false; outBtn.hidden = false;
  } else {
    chip.hidden = true; inBtn.hidden = false; tBtn.hidden = false; outBtn.hidden = true;
  }
  const topIn = $('#btn-top-signin');
  if (topIn) topIn.hidden = !tBtn || tBtn.hidden || !!UI.teacher;
  updateAdminVisibility();
  document.dispatchEvent(new CustomEvent('iism-auth'));
}

/** The link window needs the list of teacher codes, which may still be loading. */
function openMicrosoftLinkWhenReady(email, tries = 40) {
  if (!UI.user) return;
  if (S.staff.length || !tries) { openMicrosoftLink(email); return; }
  setTimeout(() => openMicrosoftLinkWhenReady(email, tries - 1), 250);
}

function initAuth() {
  $('#btn-signin').addEventListener('click', async () => {
    if (store.mode === 'memory') {
      UI.demoAdmin = true; UI.admin = true; renderAuth(); refreshView(UI.tab);
      toast('Demo admin. Nothing is saved.', 'info');
      return;
    }
    try {
      const { error } = await store.signInGoogle();
      if (error) throw error;
    } catch (e) {
      console.error(e);
      toast('Sign-in failed: ' + ((e && e.message) || e), 'error', 10000);
    }
  });
  $('#btn-teacher').addEventListener('click', () => openTeacherLogin());
  $('#btn-top-signin').addEventListener('click', () => openTeacherLogin());
  $('#btn-theme').addEventListener('click', () => openThemePicker());
  $('#btn-refresh').addEventListener('click', async () => {
    const b = $('#btn-refresh');
    b.disabled = true;
    try { await store.refresh(); toast('Updated.', 'success', 1500); } catch (e) { toast('Could not update.', 'error'); }
    b.disabled = false;
  });
  $('#btn-signout').addEventListener('click', async () => {
    if (UI.teacher) { logoutTeacher(); if (!UI.user && !UI.demoAdmin) return; }
    if (store.mode === 'memory') { UI.demoAdmin = false; UI.admin = false; renderAuth(); refreshView(UI.tab); return; }
    await store.signOut();
  });
  if (store.mode === 'memory') { renderAuth(); return; }
  if (AUTH_ERROR) {
    toast('Sign-in did not work: ' + AUTH_ERROR, 'error', 15000);
    history.replaceState(null, '', location.pathname);
  }
  store.onAuth((user, admin, ms) => {
    UI.user = user;
    UI.admin = admin;
    if (!user && navigator.onLine && UI.teacher && UI.teacher.pass === MS_PASS) logoutTeacher();   // the Microsoft session has ended
    if (ms && ms.code) enterMicrosoft(ms.code);
    renderAuth();
    if (ms && !ms.code) {
      if (ms.failed) toast(ms.missing ? 'Microsoft sign-in is not set up in the database yet. The admin needs to run update-v13.sql.' : 'Could not check your Microsoft account. Please try again.', 'error', 9000);
      else openMicrosoftLinkWhenReady(ms.email);
    }
    if (user && !admin && !ms) toast(`${user.email} is not the admin account. View only.`, 'info', 6000);
    if (admin) toast('Signed in as admin.', 'success');
    UI.built.forEach((v) => UI.stale.add(v));
    refreshView(UI.tab);
  });
}

/* =====================================================================
   5. Shared admin operations (seed, import, bulk stream, auto-assign...)
   ===================================================================== */

async function autoAssignStudents(students) {
  requireAdmin();
  const c = ctx();
  const ops = [];
  let changed = 0, skipped = 0, noStream = 0;
  for (const st of students) {
    if (st.ApprovedException) { skipped++; continue; }
    const ev = c.evals[st.StudentID];
    if (ev && ev.req.mode === 'unassigned') { noStream++; continue; }
    const r = autoAssignEnrolment(st, c.classById[st.Class], c.subjectByName, blockCodeFor);
    if (r.added.length || r.removed.length) {
      ops.push({ type: 'merge', col: COL.students, id: docId(st.StudentID), data: { EnrolledSubjects: r.enrolled } });
      changed++;
    }
  }
  if (ops.length) await runBatch(ops);
  return { changed, skipped, noStream };
}

function describeAutoAssign(r) {
  const parts = [`${r.changed} student(s) updated`];
  if (r.skipped) parts.push(`${r.skipped} skipped (approved exception)`);
  if (r.noStream) parts.push(`${r.noStream} skipped (class has no stream yet)`);
  return parts.join(', ') + '.';
}

async function seedSample() {
  requireAdmin();
  let mod;
  try { mod = await import('./sample-data.js'); } catch (e) {
    toast('sample-data.js was not found next to index.html.', 'error', 6000);
    return;
  }
  const { SAMPLE, buildSampleExams } = mod;
  const ops = [];
  const add = (key, list, idOf) => list.forEach((d) => {
    const data = { ...d }; delete data.id;
    ops.push({ type: 'set', col: COL[key], id: docId(idOf(d)), data });
  });
  add('staff', SAMPLE.staff, (d) => d.TeacherCode);
  add('classes', SAMPLE.classes, (d) => d.ClassID);
  add('subjects', SAMPLE.subjects, (d) => d.SubjectID);
  add('students', SAMPLE.students, (d) => d.StudentID);
  add('assignments', SAMPLE.teaching_assignments, (d) => d.id);
  add('venues', SAMPLE.venues, (d) => d.VenueID);
  add('exams', buildSampleExams(), (d) => d.ExamID);
  add('calendar', SAMPLE.calendar_events || [], (d) => d.EventID);
  const ok = await confirmDialog(
    `Load <b>${ops.length}</b> sample documents (staff, classes, subjects, students, teaching assignments, venues, two sample exams and the 2026/27 draft school calendar)?<br>` +
    'Documents with the same IDs are overwritten; everything else is kept.', { okLabel: 'Seed sample data' });
  if (!ok) return;
  const progress = toastProgress('Seeding');
  await runBatch(ops, progress.update);
  progress.done();
  toast(`Seeded ${ops.length} documents.`, 'success');
}

function toastProgress(label) {
  const t = document.createElement('div');
  t.className = 'toast toast-info';
  $('#toast-root').appendChild(t);
  t.textContent = `${label}...`;
  return {
    update: (n, total) => { t.textContent = `${label}: ${n} / ${total}`; },
    done: () => setTimeout(() => t.remove(), 600)
  };
}

async function clearAllData() {
  requireAdmin();
  const total = Object.keys(COL).filter((k) => k !== 'activity').reduce((n, k) => n + S[k].length, 0);
  if (!total) { toast('There is nothing to delete.', 'info'); return; }
  const m = openModal({
    title: 'Delete ALL data',
    body: `<p class="confirm-text">This permanently deletes <b>${total}</b> documents from every collection (students, staff, classes, subjects, assignments, venues, exams, timetable, calendar). The activity log is kept.
      Consider downloading a backup first.</p>
      <label class="lbl" for="del-confirm">Type <b>DELETE</b> to confirm</label><input id="del-confirm" class="cell-input" autocomplete="off">`,
    footer: [
      { label: 'Download backup first', onClick: () => { downloadBackup(); return false; } },
      { label: 'Cancel' },
      {
        label: 'Delete everything', kind: 'danger',
        onClick: async () => {
          if ($('#del-confirm', m.el).value.trim() !== 'DELETE') { toast('Type DELETE to confirm.', 'error'); return false; }
          const ops = [];
          Object.keys(COL).filter((k) => k !== 'activity').forEach((k) => S[k].forEach((d) => ops.push({ type: 'delete', col: COL[k], id: d._id })));
          const p = toastProgress('Deleting');
          await runBatch(ops, p.update);
          p.done();
          toast('All data deleted.', 'success');
        }
      }
    ]
  });
}

function downloadBackup() {
  const out = {};
  Object.keys(COL).filter((k) => k !== 'activity').forEach((k) => { out[COL[k]] = S[k].map((d) => { const x = { ...d }; if (k !== 'assignments') delete x._id; else { x.id = d._id; delete x._id; } return x; }); });
  download(`iism-backup-${today()}.json`, JSON.stringify(out, null, 2), 'application/json');
}

/** One Excel file with a sheet for every list (students, staff, classes, subjects, assignments, venues, exams, timetable, calendar, relief, settings). Built from what is already on the screen, so it adds no load to the database. */
async function downloadAll() {
  requireAdmin();
  const X = await ensureXLSX();
  const wb = X.utils.book_new();
  const NAMES = { staff: 'Staff', students: 'Students', classes: 'Classes', subjects: 'Subjects', assignments: 'Assignments', venues: 'Venues', exams: 'Exams', timetable: 'Timetable', settings: 'Settings', calendar: 'Calendar', relief: 'Relief' };
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return v.every((x) => x === null || typeof x !== 'object') ? v.join(', ') : JSON.stringify(v);
    if (typeof v === 'object') return JSON.stringify(v);
    return v;
  };
  let sheets = 0;
  Object.keys(NAMES).forEach((k) => {
    const list = S[k] || [];
    if (!list.length) return;
    const keys = [];
    list.forEach((d) => Object.keys(d).forEach((f) => { if (f !== '_id' && !/pass/i.test(f) && !keys.includes(f)) keys.push(f); }));
    const rows = list.map((d) => keys.map((f) => { const v = cell(d[f]); return typeof v === 'string' && v.length > 32000 ? v.slice(0, 32000) : v; }));
    X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([keys, ...rows]), NAMES[k]);
    sheets++;
  });
  if (!sheets) { toast('There is no data to download yet.', 'info'); return; }
  X.writeFile(wb, `iism-all-data-${today()}.xlsx`);
  logActivity('export.all', `All data downloaded (${sheets} sheets)`);
  toast('Downloaded one Excel file with every list. Passwords are left out.', 'success');
}

/* ---------- Bulk class & stream assignment ---------- */

function openBulkStreamModal(preselect = []) {
  requireAdmin();
  const c = ctx();
  const classRows = S.classes.map((cl) => {
    const n = (c.studentsByClass[cl.ClassID] || []).length;
    return `<label class="check"><input type="checkbox" value="${esc(cl.ClassID)}" ${preselect.includes(cl.ClassID) ? 'checked' : ''}> <b>${esc(cl.ClassID)}</b> <small>${n} students &middot; ${esc(cl.Stream || 'no stream')}</small></label>`;
  }).join('');
  const m = openModal({
    title: 'Bulk stream',
    wide: true,
    body: `
      <div class="form-grid">
        <div class="full"><span class="lbl">Classes</span><div class="check-grid" id="bs-classes">${classRows}</div></div>
        <div><label class="lbl" for="bs-stream">Stream</label>
          <select id="bs-stream" class="cell-input"></select></div>
        <div class="full" id="bs-choices"></div>
        <div class="full note" id="bs-preview"></div>
      </div>`,
    footer: [
      { label: 'Cancel' },
      {
        label: 'Apply', kind: 'primary', id: 'bs-apply',
        onClick: async () => {
          const sel = $$('#bs-classes input:checked', m.el).map((i) => i.value);
          const st = $('#bs-stream', m.el).value;
          const info = bsInfo(m);
          if (!sel.length) { toast('Select at least one class.', 'error'); return false; }
          if (info.error) { toast(info.error, 'error'); return false; }
          const choices = {};
          $$('#bs-choices select', m.el).forEach((s) => { if (s.value) choices[s.dataset.slot] = s.value; });
          const res = await applyBulkStream(sel, st, choices);
          toast(`Stream set for ${sel.length} class(es). ${describeAutoAssign(res)}`, 'success', 6000);
        }
      }
    ],
    onOpen: (api) => bsRefresh(api)
  });
  m.el.addEventListener('change', () => bsRefresh(m));
  return m;
}

function bsInfo(m) {
  const c = ctx();
  const sel = $$('#bs-classes input:checked', m.el).map((i) => i.value);
  const grades = uniq(sel.map((id) => gradeOfClass(id)));
  const lower = grades.length > 0 && grades.every((g) => !isStreamedGrade(g));
  const upper = grades.length > 0 && grades.every((g) => isStreamedGrade(g));
  const error = !sel.length ? '' : (!lower && !upper ? 'Select classes that are all streamed grades, or all non-streamed grades.' : '');
  const students = sel.flatMap((id) => c.studentsByClass[id] || []);
  return { sel, lower, upper, error, students };
}

function bsRefresh(m) {
  const info = bsInfo(m);
  const streamSel = $('#bs-stream', m.el);
  const prev = streamSel.value;
  const streams = getStreamNames();
  if (info.lower) streamSel.innerHTML = options([STREAM.LOWER], STREAM.LOWER);
  else streamSel.innerHTML = options(streams, streams.includes(prev) ? prev : (streams[0] || ''));
  streamSel.disabled = info.lower;
  const stream = streamSel.value;

  // optional default choices for each slot
  const box = $('#bs-choices', m.el);
  const keep = {};
  $$('#bs-choices select', m.el).forEach((s) => { keep[s.dataset.slot] = s.value; });
  if (info.sel.length && !info.error) {
    const grade = gradeOfClass(info.sel[0]);
    const req = requirementsFor(grade, stream, false);
    box.innerHTML = `<span class="lbl">Optional: default choice for students who have not picked one yet</span>
      <div class="form-grid">${req.slots.map((s) => `<div><label class="lbl small">${esc(s.label)}</label>
        <select class="cell-input" data-slot="${s.id}">${options(s.options, keep[s.id] || '', { blank: 'Leave empty' })}</select></div>`).join('')}</div>`;
  } else box.innerHTML = '';

  const exc = info.students.filter((s) => s.ApprovedException).length;
  $('#bs-preview', m.el).innerHTML = !info.sel.length
    ? 'Select one or more classes.'
    : info.error ? `<span class="text-bad">${esc(info.error)}</span>`
      : `<b>${info.sel.length}</b> class(es), <b>${info.students.length}</b> student(s) will be updated${exc ? `; <b>${exc}</b> with an approved exception will keep their subjects` : ''}.`;
}

async function applyBulkStream(classIds, stream, choices) {
  requireAdmin();
  const c = ctx();
  const ops = [];
  let changed = 0, skipped = 0;
  for (const cid of classIds) {
    const cls = c.classById[cid];
    if (cls) ops.push({ type: 'merge', col: COL.classes, id: docId(cid), data: { Stream: stream } });
    for (const st of c.studentsByClass[cid] || []) {
      const data = { Stream: stream };
      if (st.ApprovedException) skipped++;
      else {
        const r = autoAssignEnrolment({ ...st, Stream: stream }, { ...(cls || {}), Stream: stream }, c.subjectByName, blockCodeFor);
        const enrolled = r.enrolled;
        for (const slot of r.req.slots) {
          const pick = choices[slot.id];
          if (pick && !slot.options.some((o) => enrolled[o] !== undefined)) {
            enrolled[pick] = defaultGroupFor(c.subjectByName[pick] || { Name: pick });
          }
        }
        data.EnrolledSubjects = enrolled;
        changed++;
      }
      ops.push({ type: 'merge', col: COL.students, id: docId(st.StudentID), data });
    }
  }
  await runBatch(ops);
  return { changed, skipped, noStream: 0 };
}

/* ---------- CSV / Excel importer UI ---------- */

async function ensureXLSX() {
  if (window.XLSX) return window.XLSX;
  await loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js');
  return window.XLSX;
}

function openImportModal() {
  requireAdmin();
  let wb = null, plan = null;
  const KINDS = [['auto', 'Auto-detect (recommended)'], ['staff', 'Staff / Teachers'], ['students', 'Students'], ['matrix', 'Student enrolment matrix (e.g. "Grade 10")'],
    ['classes', 'Classes'], ['subjects', 'Subjects'], ['assignments', 'Teaching assignments'], ['venues', 'Venues'], ['exams', 'Exam timetable']];
  const m = openModal({
    title: 'Import',
    wide: true,
    body: `
      <div class="form-grid">
        <div class="full"><label class="lbl" for="imp-file">File</label><input id="imp-file" type="file" accept=".xlsx,.xls,.csv"></div>
        <div><label class="lbl" for="imp-kind">Table type (for CSV files)</label>
          <select id="imp-kind" class="cell-input">${options(KINDS.map(([v, l]) => ({ value: v, label: l })), 'auto')}</select></div>
        <div class="check-wrap"><label class="check"><input type="checkbox" id="imp-replace"> Replace mode: delete existing documents of the imported collections that are not in the file</label></div>
        <div class="full note" id="imp-preview">Choose a file to preview what will be imported.</div>
      </div>`,
    footer: [
      { label: 'Cancel' },
      {
        label: 'Import', kind: 'primary', id: 'imp-go',
        onClick: async () => {
          if (!plan || !plan.ops.length) { toast('Nothing to import yet. Choose a file first.', 'error'); return false; }
          if ($('#imp-replace', m.el).checked && plan.deletes.length) {
            const ok = await confirmDialog(`Replace mode will delete <b>${plan.deletes.length}</b> existing document(s) that are not in the file. Continue?`, { danger: true, okLabel: 'Import and delete' });
            if (!ok) return false;
          }
          const ops = [
            ...plan.ops.map((o) => ({ type: 'merge', col: o.col, id: o.id, data: o.data })),
            ...plan.deletes.map((d) => ({ type: 'delete', col: d.col, id: d.id }))
          ];
          const p = toastProgress('Importing');
          await runBatch(ops, p.update);
          p.done();
          toast(`Imported ${plan.ops.length} document(s)${plan.deletes.length ? `, deleted ${plan.deletes.length}` : ''}.`, 'success', 6000);
        }
      }
    ]
  });
  const preview = $('#imp-preview', m.el);
  const rebuild = async () => {
    if (!wb) return;
    try {
      const XLSX = await ensureXLSX();
      const parsed = parseWorkbook(XLSX, wb, $('#imp-kind', m.el).value);
      plan = buildImportPlan(parsed, { staff: S.staff, students: S.students, classes: S.classes, subjects: S.subjects, assignments: S.assignments, venues: S.venues, exams: S.exams },
        { replace: $('#imp-replace', m.el).checked });
      const rows = Object.entries(plan.summary).map(([k, n]) => `<tr><td>${esc(k)}</td><td class="num">${n}</td><td class="num">${plan.deleteSummary[k] || 0}</td></tr>`).join('');
      preview.innerHTML = `
        <div><b>Sheets found:</b> ${plan.sheets.map((s) => `${esc(s.name)} <small>(${esc(s.kind)}, ${s.rows} rows)</small>`).join(' &middot; ') || 'none'}</div>
        ${rows ? `<table class="mini-table"><thead><tr><th>Collection</th><th>Write</th><th>Delete</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="text-bad">No importable rows found.</p>'}
        ${plan.warnings.length ? `<details><summary>${plan.warnings.length} warning(s)</summary><ul class="warn-list">${plan.warnings.slice(0, 60).map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}`;
    } catch (e) {
      console.error(e);
      plan = null;
      preview.innerHTML = `<span class="text-bad">Could not read the file: ${esc(e.message || e)}</span>`;
    }
  };
  $('#imp-file', m.el).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    preview.textContent = 'Reading file...';
    try {
      const XLSX = await ensureXLSX();
      if (/\.csv$/i.test(f.name)) wb = XLSX.read(await f.text(), { type: 'string' });
      else wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
      await rebuild();
    } catch (err) {
      preview.innerHTML = `<span class="text-bad">Could not read the file: ${esc(err.message || err)}</span>`;
    }
  });
  $('#imp-kind', m.el).addEventListener('change', rebuild);
  $('#imp-replace', m.el).addEventListener('change', rebuild);
}

/* =====================================================================
   6. Dashboard
   ===================================================================== */

function computeAlerts() {
  const c = ctx();
  const alerts = [];
  const evs = Object.values(c.evals);

  if (!S.students.length && UI.loaded.has('students')) {
    alerts.push({ kind: 'info', title: 'No data yet', detail: isAdmin() ? 'Use "Seed Sample Data" or "Import" below.' : 'The administrator has not loaded any data yet.' });
    return alerts;
  }

  const missing = evs.filter((e) => e.issues.missing).length;
  if (missing) alerts.push({ kind: 'bad', title: `${missing} student(s) are missing a required subject or track choice`, detail: 'Approved exceptions are not counted.', go: ['audit', { mode: 'missing' }], label: 'Review' });

  const noStreamClasses = S.classes.filter((cl) => Number(cl.Grade) >= 10 && !cl.Stream && (c.studentsByClass[cl.ClassID] || []).length);
  if (noStreamClasses.length) alerts.push({
    kind: 'warn', title: `${noStreamClasses.length} upper-grade class(es) have no stream`,
    detail: noStreamClasses.map((x) => x.ClassID).join(', ') + ' - their subject rules cannot be checked until a stream is set.',
    go: ['classes'], label: 'Assign streams', adminAct: 'bulk'
  });

  // unmapped groups
  const unmapped = new Map();
  for (const st of S.students) {
    for (const [sn, g] of Object.entries(st.EnrolledSubjects || {})) {
      if (!c.subjectByName[sn]) { unmapped.set(`${sn} (unknown subject)`, (unmapped.get(`${sn} (unknown subject)`) || 0) + 1); continue; }
      if (!teachersFor(c, st, sn, g).length) { const k = shownGroup(st, sn) ? `${sn} (${blockLabel(sn, g, st.Grade)})` : sn; unmapped.set(k, (unmapped.get(k) || 0) + 1); }
    }
  }
  if (unmapped.size) alerts.push({
    kind: 'warn', title: `${unmapped.size} subject block(s) have students but no teacher`,
    detail: [...unmapped.entries()].slice(0, 8).map(([k, n]) => `${k}: ${n}`).join('; ') + (unmapped.size > 8 ? ' ...' : ''),
    go: ['subjects'], label: 'Open subjects'
  });

  // invalid assignments
  let badAssign = 0;
  for (const a of S.assignments) if (assignmentProblems(a).length) badAssign++;
  if (badAssign) alerts.push({ kind: 'warn', title: `${badAssign} teaching assignment(s) reference an unknown class, subject or non-teaching staff member`, go: ['subjects'], label: 'Fix' });

  const confErr = conflicts().all.filter((x) => x.severity === 'error');
  if (confErr.length) alerts.push({ kind: 'bad', title: `${confErr.length} exam scheduling conflict(s)`, detail: 'Capacity overruns, double-booked invigilators or students sitting two papers at once.', go: ['exams'], label: 'Open exams' });

  const stale = S.exams.filter((e) => examOutOfSync(e));
  if (stale.length) alerts.push({ kind: 'info', title: `${stale.length} exam(s) have student lists that no longer match enrolments`, go: ['exams'], label: 'Re-match', adminAct: 'rematch' });

  const over = S.classes.filter((cl) => Number(cl.Capacity) && (c.studentsByClass[cl.ClassID] || []).length > Number(cl.Capacity));
  if (over.length) alerts.push({ kind: 'warn', title: `${over.length} class(es) are over capacity`, detail: over.map((x) => x.ClassID).join(', '), go: ['classes'], label: 'View' });

  const extra = evs.filter((e) => e.issues.extra).length;
  if (extra) alerts.push({ kind: 'info', title: `${extra} student(s) take extra subjects`, go: ['audit', { mode: 'extra' }], label: 'View' });
  const exc = evs.filter((e) => e.issues.exception).length;
  if (exc) alerts.push({ kind: 'info', title: `${exc} student(s) have manual exceptions or override notes`, go: ['audit', { mode: 'exception' }], label: 'View' });

  if (!alerts.length) alerts.push({ kind: 'ok', title: 'No problems found', detail: 'Every student meets the curriculum rules and no scheduling conflicts exist.' });
  return alerts;
}

function dashboardBuild() {
  const root = $('#view-dashboard');
  root.innerHTML = `
    <div class="cards" id="dash-cards"></div>
    <section class="panel admin-only" id="dash-admin">
      <div class="panel-head"><h2>Admin tools</h2></div>
      <div class="btn-row">
        <button class="btn btn-primary" data-act="seed">Seed Sample Data</button>
        <button class="btn btn-primary" data-act="import">Import</button>
        <button class="btn" data-act="bulk">Bulk stream</button>
        <button class="btn" data-act="autoall">Auto-assign all</button>
        <button class="btn" data-act="rematch">Re-match exams</button>
        <button class="btn btn-primary" data-act="downall">Download all (Excel)</button>
        <button class="btn" data-act="backup">Backup (JSON)</button>
        <button class="btn btn-danger" data-act="clear">Delete all data</button>
      </div>
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Validation alerts</h2></div>
      <div id="dash-alerts"></div>
    </section>
    <section class="panel">
      <div class="panel-head">
        <h2>Teacher workload</h2>
        <div class="inline-controls"><label for="work-sort" class="muted">Sort by</label>
          <select id="work-sort" class="cell-input"><option value="students">Students</option><option value="units">Subjects / blocks</option><option value="classes">Classes</option><option value="name">Name</option></select>
          <label class="check"><input type="checkbox" id="work-all"> include non-teaching staff</label>
        </div>
      </div>
      <div class="table-wrap" id="dash-work"></div>
    </section>`;
  bindActions(root, {
    seed: () => seedSample().catch(() => {}),
    import: () => openImportModal(),
    bulk: () => openBulkStreamModal(),
    autoall: async () => {
      const r = await confirmDialog(`Add missing Core subjects for all <b>${S.students.length}</b> students (classes with a stream only; approved exceptions are skipped)?`, { okLabel: 'Auto-assign' });
      if (r) { try { toast(describeAutoAssign(await autoAssignStudents(S.students)), 'success', 6000); } catch (e) { /* reported */ } }
    },
    rematch: () => rematchExams(S.exams).catch(() => {}),
    backup: () => downloadBackup(),
    downall: () => downloadAll(),
    clear: () => clearAllData().catch(() => {}),
    alertgo: (t) => { const a = dashAlerts[Number(t.dataset.i)]; if (a && a.go) { if (a.go[1]) Object.assign(UI.f.audit, a.go[1]); showTab(a.go[0]); } },
    alertact: (t) => { const a = dashAlerts[Number(t.dataset.i)]; if (!a) return; if (a.adminAct === 'bulk') openBulkStreamModal(S.classes.filter((cl) => Number(cl.Grade) >= 10 && !cl.Stream).map((x) => x.ClassID)); if (a.adminAct === 'rematch') rematchExams(S.exams).catch(() => {}); },
    teacher: (t) => openTeacherDetail(t.dataset.code)
  });
  $('#work-sort', root).addEventListener('change', (e) => { UI.f.workSort = e.target.value; dashboardRefresh(); });
  $('#work-all', root).addEventListener('change', dashboardRefresh);
}

let dashAlerts = [];

function dashboardRefresh() {
  const c = ctx();
  const evs = Object.values(c.evals);
  const confErr = conflicts().all.filter((x) => x.severity === 'error').length;
  const issues = evs.filter((e) => e.issues.missing).length;
  $('#dash-cards').innerHTML = [
    ['Students', S.students.length, `${evs.filter((e) => e.issues.extra).length} with extras`],
    ['Staff', S.staff.length, `${teachingStaff().length} teaching roles`],
    ['Classes', S.classes.length, `${S.classes.filter((x) => Number(x.Grade) >= 10 && !x.Stream).length} without stream`],
    ['Subjects', S.subjects.length, `${S.assignments.length} teaching assignments`],
    ['Exams', S.exams.length, `${S.venues.length} venues`],
    ['Needs attention', issues + confErr, `${issues} enrolment, ${confErr} exam`]
  ].map(([l, n, s], i) => `<div class="card ${i === 5 && n ? 'card-alert' : ''}"><div class="card-n">${n}</div><div class="card-l">${l}</div><div class="card-s">${esc(s)}</div></div>`).join('');

  dashAlerts = computeAlerts();
  $('#dash-alerts').innerHTML = dashAlerts.map((a, i) => `
    <div class="alert alert-${a.kind}">
      <div class="alert-main"><b>${esc(a.title)}</b>${a.detail ? `<div class="small">${esc(a.detail)}</div>` : ''}</div>
      <div class="alert-actions">
        ${a.adminAct ? `<button class="btn btn-sm admin-only" data-act="alertact" data-i="${i}">${a.adminAct === 'bulk' ? 'Assign now' : 'Re-match now'}</button>` : ''}
        ${a.go ? `<button class="btn btn-sm" data-act="alertgo" data-i="${i}">${esc(a.label || 'Open')}</button>` : ''}
      </div>
    </div>`).join('');

  const W = workload();
  const includeAll = $('#work-all').checked;
  const inv = {};
  S.exams.forEach((e) => (e.InvigilatorTeacherCodes || []).forEach((cde) => { inv[cde] = (inv[cde] || 0) + 1; }));
  let rows = S.staff.filter((s) => includeAll || isTeachingRole(s.Role) || W[s.TeacherCode]).map((s) => {
    const w = W[s.TeacherCode];
    return { code: s.TeacherCode, name: s.Name, role: s.Role, students: w ? w.students.size : 0, units: w ? w.units.size : 0, classes: w ? w.classes.size : 0, subjects: w ? w.subjects.size : 0, inv: inv[s.TeacherCode] || 0 };
  });
  const sort = UI.f.workSort;
  rows.sort((a, b) => sort === 'name' ? natCompare(a.name, b.name) : (b[sort] - a[sort]) || natCompare(a.name, b.name));
  $('#work-sort').value = sort;
  const max = Math.max(1, ...rows.map((r) => r.students));
  $('#dash-work').innerHTML = `<table class="data"><thead><tr><th>Code</th><th>Name</th><th>Role</th><th class="num">Students</th><th class="load-col">Load</th><th class="num">Subjects / blocks</th><th class="num">Classes</th><th class="num">Invigilations</th></tr></thead><tbody>
    ${rows.map((r) => `<tr class="clickable" data-act="teacher" data-code="${esc(r.code)}" tabindex="0">
      <td><b>${esc(r.code)}</b></td><td>${esc(r.name)}</td><td><small>${esc(r.role)}</small></td>
      <td class="num">${r.students}</td><td><div class="bar bar-ok"><div class="bar-fill" style="width:${Math.round((r.students / max) * 100)}%"></div></div></td>
      <td class="num">${r.units}</td><td class="num">${r.classes}</td><td class="num">${r.inv}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">No staff yet.</td></tr>'}
    </tbody></table>`;
}

function openTeacherDetail(code) {
  const c = ctx();
  const w = workload()[code];
  const staff = c.staffByCode[code] || { Name: code, Role: '' };
  const entries = w ? [...w.units.entries()].sort((x, y) => natCompare(x[1].label, y[1].label)) : [];
  const duties = examOn() ? examsForInvigilator(c, code) : [];
  const hrClasses = homeroomClassesOf(code).map((x) => x.ClassID);
  return openModal({
    title: `${staff.Name}${staff.Name !== code ? ` (${code})` : ''}`, wide: true,
    body: `
      <p class="muted">${esc(staff.Role)}${hrClasses.length ? ' &middot; Homeroom ' + esc(hrClasses.join(', ')) : ''} ${seesStudents() ? ` &middot; ${w ? w.students.size : 0} unique students` : ''} &middot; ${entries.length} subject/block units &middot; ${w ? w.classes.size : 0} classes</p>
      <h3>Subjects taught</h3>
      <table class="data"><thead><tr><th>Subject / class or block</th>${seesStudents() ? '<th class="num">Students</th><th></th>' : ''}</tr></thead><tbody>
      ${entries.map(([, u], i) => `<tr><td>${esc(u.label)}</td>${seesStudents() ? `<td class="num">${u.students.size}</td><td class="actions"><button type="button" class="btn btn-sm" data-unit="${i}">Name list</button></td>` : ''}</tr>`).join('') || '<tr><td colspan="3" class="empty">No teaching units.</td></tr>'}</tbody></table>
      ${examOn() ? `<h3>Exam invigilation</h3>
      <table class="data"><thead><tr><th>Date</th><th>Time</th><th>Exam</th><th>Venue</th></tr></thead><tbody>
      ${duties.map((e) => `<tr><td>${esc(fmtDate(e.Date))}</td><td>${esc(e.StartTime)}-${esc(e.EndTime)}</td><td>${esc(subjectName(e.SubjectID))} ${esc(e.PaperName)} (G${e.Grade})</td><td>${esc(examVenueText(e, c))}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No invigilation duties.</td></tr>'}</tbody></table>` : ''}`,
    footer: [
      ...(isAdmin() ? [{ label: 'Assign subjects', kind: 'primary', onClick: () => { UI.f.mysubjects.as = code; UI.f.mysubjects.subject = ''; showTab('mysubjects'); return true; } }] : []),
      { label: 'Print schedule', kind: isAdmin() ? '' : 'primary', onClick: () => { printHtml(teacherSheetHtml(code)); return false; } },
      { label: 'Print timetable', onClick: () => { printHtml(timetableSheetHtml([code]), { orientation: 'landscape' }); return false; } },
      { label: 'Close' }
    ],
    onOpen: (api) => {
      api.el.addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-unit]');
        if (!b) return;
        const [, u] = entries[Number(b.dataset.unit)];
        const list = sortStudents([...u.students].map((id) => c.studentById[id]).filter(Boolean), 'class');
        previewStudentList(list, `${staff.Name} - ${u.label}`, 'Student name list', { teacher: code, subject: u.subject || '' });
      });
    }
  });
}

/* =====================================================================
   VIEWS registry (filled progressively below)
   ===================================================================== */
const VIEWS = {};
VIEWS.dashboard = { build: dashboardBuild, refresh: dashboardRefresh };

/* =====================================================================
   7. Students
   ===================================================================== */

const SUBJECT_ORDER = () => Object.fromEntries(S.subjects.map((s, i) => [s.Name, i]));

/* ---------- group codes: only for subjects without a whole-class teacher ---------- */

/** True when a subject is split into grade groups (some teacher is assigned a group, or the subject lists several groups). */
function subjectIsGroupBased(subjectName) {
  const c = ctx();
  const sub = c.subjectByName[subjectName];
  if (!sub) return false;
  const prefix = sub.SubjectID + '|';
  if (Object.keys(c.groupAssign).some((k) => k.startsWith(prefix) && !k.endsWith('|' + WHOLE_GRADE_GROUP))) return true;
  return Object.keys(sub.Groups || {}).length > 1 && !S.assignments.some((a) => a.SubjectID === sub.SubjectID && a.Class && !a.Group);
}

/** True when the subject has group codes for this student (it is group-based and the student's class has no whole-class teacher for it). */
function groupApplies(st, subjectName) {
  const sub = ctx().subjectByName[subjectName];
  if (!sub || !subjectIsGroupBased(subjectName)) return false;
  return !(ctx().classAssign[`${sub.SubjectID}|${st.Class}`] || []).some((a) => !a.Group);
}

/** The group code to show for a student's subject: empty when the whole class has one teacher for it. */
function shownGroup(st, subjectName) {
  const g = (st.EnrolledSubjects || {})[subjectName];
  if (g === undefined || g === null || g === '') return '';
  const c = ctx();
  const sub = c.subjectByName[subjectName];
  if (!sub) return '';
  const viaClass = (c.classAssign[`${sub.SubjectID}|${st.Class}`] || []).some((a) => !a.Group);
  return !viaClass && subjectIsGroupBased(subjectName) ? String(g) : '';
}

/** The homeroom teacher of a class as a line of text, or an empty string. */
function homeroomLine(cls) {
  const cl = ctx().classById[cls];
  const code = cl && cl.HomeroomTeacherCode;
  return code ? `Homeroom teacher: ${fullName(code)}${fullName(code) !== code ? ' (' + code + ')' : ''}` : '';
}

/** The subjects shown as columns for a set of students (subject order of the school, only subjects somebody takes). */
function subjectColumns(list) {
  const c = ctx();
  const order = SUBJECT_ORDER();
  const names = new Set();
  list.forEach((st) => Object.keys(st.EnrolledSubjects || {}).forEach((n) => names.add(n)));
  return [...names].sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99)).map((n) => ({ name: n, id: (c.subjectByName[n] || {}).SubjectID || n }));
}

/** Teacher short codes for one student and subject, shown under the subject in the spreadsheet view. */
const teacherCodesFor = (st, subjectName) => teachersFor(ctx(), st, subjectName, (st.EnrolledSubjects || {})[subjectName]);

function chipsHtml(st, ev) {
  const c = ctx();
  const order = SUBJECT_ORDER();
  const names = Object.keys(st.EnrolledSubjects || {}).sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99));
  return names.map((n) => {
    const sub = c.subjectByName[n];
    const extra = ev.extras.includes(n);
    const off = ev.notOffered.includes(n);
    const teachers = teacherCodesFor(st, n);
    const title = `${n}${teachers.length ? ' - ' + teachers.join(', ') : ' - no teacher mapped'}${extra ? ' - EXTRA subject' : ''}${off ? ' - NOT OFFERED to this grade or class' : ''}`;
    return `<span class="chip ${extra ? 'chip-extra' : ''} ${off ? 'chip-off' : ''} ${!teachers.length ? 'chip-noteacher' : ''}" title="${esc(title)}">${esc(n)}${extra ? '<em>Extra</em>' : ''}${off ? '<em>Not offered</em>' : ''}</span>`;
  }).join('') || '<span class="muted">none</span>';
}
function statusBadges(st, ev) {
  const out = [];
  if (ev.issues.noStream) out.push(badge('No stream', 'warn', 'Set the class stream so the subject rules can be checked'));
  if (ev.issues.missing) out.push(badge(`Missing ${ev.missing.length}`, 'bad', ev.missing.map(missingLabel).join('; ')));
  if (ev.hasException) out.push(badge(ev.missing.length ? `Exception (${ev.missing.length} waived)` : 'Exception', 'exc', st.SubjectOverrideNotes || 'Approved exception'));
  else if (ev.hasNotes) out.push(badge('Note', 'info', st.SubjectOverrideNotes));
  if (ev.extras.length) out.push(badge(`+${ev.extras.length} Extra`, 'extra', ev.extras.join(', ')));
  if (ev.ieConflicts.length) out.push(badge('IE conflict', 'warn', 'Intensive English students should not take: ' + ev.ieConflicts.join(', ')));
  if (ev.notIE.length) out.push(badge('Not an IE student', 'warn', 'Enrolled in Intensive English subjects but not marked Intensive English: ' + ev.notIE.join(', ')));
  if (ev.notOffered.length) out.push(badge('Not offered', 'bad', 'Enrolled in subjects not offered to this grade or class: ' + ev.notOffered.join(', ')));
  if (st.IntensiveEnglish) out.push(badge('IE', 'ie', 'Intensive English'));
  if (!ev.issues.missing && !ev.issues.noStream && !ev.extras.length && !ev.hasException && !ev.hasNotes && !ev.notOffered.length && !ev.notIE.length) out.push(badge('OK', 'ok'));
  return out.join(' ');
}

/* ---------- name list sorting ---------- */
const SORT_MODES = [
  ['class', 'Class, then A to Z'], ['az', 'Name A to Z'],
  ['m', 'Gender: boys first, then A to Z'], ['f', 'Gender: girls first, then A to Z'], ['id', 'Student ID']
];
const sortOptionsHtml = (cur) => options([...(String(cur).startsWith('col:') ? [['col', 'Column header (click again to reverse)']] : []), ...SORT_MODES].map(([value, label]) => ({ value: value === 'col' ? cur : value, label: 'Sort: ' + label })), cur || 'class');

/** Column-header sort of the Students table: mode = 'col:<key>:<asc|desc>'. */
const STUDENT_COLS = {
  id: (a, b) => natCompare(a.StudentID, b.StudentID),
  name: (a, b) => natCompare(a.Name, b.Name),
  gender: (a, b) => natCompare(a.Gender, b.Gender) || natCompare(a.Name, b.Name),
  class: (a, b) => natCompare(a.Class, b.Class) || natCompare(a.Name, b.Name),
  stream: (a, b) => natCompare(a.Stream, b.Stream) || natCompare(a.Class, b.Class) || natCompare(a.Name, b.Name),
  born: (a, b) => natCompare(a.BirthDate, b.BirthDate) || natCompare(a.Name, b.Name),
  grade: (a, b) => (Number(a.Grade) || 0) - (Number(b.Grade) || 0) || natCompare(a.Class, b.Class) || natCompare(a.Name, b.Name),
  house: (a, b) => natCompare(a.SportHouse, b.SportHouse) || natCompare(a.Name, b.Name),
  club: (a, b) => natCompare(a.Club, b.Club) || natCompare(a.Name, b.Name),
  nat: (a, b) => natCompare(a.Nationality, b.Nationality) || natCompare(a.Name, b.Name),
  ie: (a, b) => Number(!!b.IntensiveEnglish) - Number(!!a.IntensiveEnglish) || natCompare(a.Name, b.Name),
  subjects: (a, b) => Object.keys(a.EnrolledSubjects || {}).length - Object.keys(b.EnrolledSubjects || {}).length || natCompare(a.Name, b.Name),
  status: (a, b) => { const e = ctx().evals; return (Number(e[b.StudentID].issues.missing) - Number(e[a.StudentID].issues.missing)) || natCompare(a.Name, b.Name); }
};

/* ---------- several-level sorting chosen by the user ---------- */
const SORT_FIELDS = [
  ['class', 'Class', ['Low to high', 'High to low'], (a, b) => natCompare(a.Class, b.Class)],
  ['grade', 'Grade', ['Low to high', 'High to low'], (a, b) => Number(a.Grade) - Number(b.Grade)],
  ['name', 'Name', ['A to Z', 'Z to A'], (a, b) => natCompare(a.Name, b.Name)],
  ['gender', 'Gender', ['Boys first', 'Girls first'], (a, b) => { const r = (x) => { const g = String(x.Gender || '').toUpperCase(); return g === 'M' ? 0 : g === 'F' ? 1 : 2; }; return r(a) - r(b); }],
  ['id', 'Student ID', ['Low to high', 'High to low'], (a, b) => natCompare(a.StudentID, b.StudentID)],
  ['stream', 'Stream', ['A to Z', 'Z to A'], (a, b) => natCompare(a.Stream, b.Stream)],
  ['born', 'Date of birth', ['Oldest first', 'Youngest first'], (a, b) => natCompare(a.BirthDate, b.BirthDate)],
  ['house', 'Sport house', ['A to Z', 'Z to A'], (a, b) => natCompare(a.SportHouse, b.SportHouse)]
];
const defaultSorts = () => [{ key: 'class', dir: 'asc' }, { key: 'name', dir: 'asc' }];

/** Sort students by the chosen levels in order (the first level is the most important); ties fall back to class and name. */
function sortStudentsBy(list, sorts) {
  const levels = (sorts || []).map((l) => ({ cmp: (SORT_FIELDS.find((f) => f[0] === l.key) || [])[3], sign: l.dir === 'desc' ? -1 : 1 })).filter((l) => l.cmp);
  return [...list].sort((a, b) => {
    for (const l of levels) { const r = l.cmp(a, b); if (r) return r * l.sign; }
    return natCompare(a.Class, b.Class) || natCompare(a.Name, b.Name);
  });
}

/** Draws "Sort by / Then by" rows into a box; the sorts array is edited in place and onChange runs after every change. */
function sortBuilder(box, sorts, onChange) {
  const draw = () => {
    const fieldOpts = (cur) => SORT_FIELDS.map((f) => `<option value="${f[0]}" ${f[0] === cur ? 'selected' : ''}>${esc(f[1])}</option>`).join('');
    const dirOpts = (l) => { const f = SORT_FIELDS.find((x) => x[0] === l.key) || SORT_FIELDS[0]; return `<option value="asc" ${l.dir !== 'desc' ? 'selected' : ''}>${esc(f[2][0])}</option><option value="desc" ${l.dir === 'desc' ? 'selected' : ''}>${esc(f[2][1])}</option>`; };
    box.innerHTML = sorts.map((l, i) => `<div class="sort-row"><span class="lbl">${i ? 'Then by' : 'Sort by'}</span>
      <select class="cell-input" data-sk="${i}" aria-label="Sort field ${i + 1}">${fieldOpts(l.key)}</select>
      <select class="cell-input" data-sd="${i}" aria-label="Direction ${i + 1}">${dirOpts(l)}</select>
      ${sorts.length > 1 ? `<button type="button" class="btn btn-sm btn-danger-ghost" data-srm="${i}" aria-label="Remove level ${i + 1}">Remove</button>` : ''}</div>`).join('')
      + (sorts.length < 5 ? '<button type="button" class="btn btn-sm" data-sadd="1">+ Add sort level</button>' : '');
  };
  box.onchange = (e) => {
    const k = e.target.dataset.sk, d = e.target.dataset.sd;
    if (k !== undefined) { sorts[Number(k)] = { key: e.target.value, dir: 'asc' }; }
    else if (d !== undefined) sorts[Number(d)].dir = e.target.value;
    else return;
    draw(); onChange();
  };
  box.onclick = (e) => {
    const rm = e.target.closest('[data-srm]');
    if (rm) { sorts.splice(Number(rm.dataset.srm), 1); draw(); onChange(); return; }
    if (e.target.closest('[data-sadd]')) {
      const used = new Set(sorts.map((l) => l.key));
      const next = SORT_FIELDS.find((f) => !used.has(f[0]));
      sorts.push({ key: next ? next[0] : 'name', dir: 'asc' }); draw(); onChange();
    }
  };
  draw();
}

function sortStudents(list, mode = 'class') {
  const col = String(mode).match(/^col:(\w+):(asc|desc)$/);
  if (col && STUDENT_COLS[col[1]]) {
    const k = STUDENT_COLS[col[1]];
    return [...list].sort((a, b) => (col[2] === 'desc' ? -1 : 1) * k(a, b));
  }
  const byName = (a, b) => natCompare(a.Name, b.Name);
  const byClass = (a, b) => natCompare(a.Class, b.Class);
  const rank = (s, first) => { const g = String(s.Gender || '').toUpperCase(); return g === first ? 0 : (g === 'M' || g === 'F') ? 1 : 2; };
  const cmp = {
    class: (a, b) => byClass(a, b) || byName(a, b),
    az: (a, b) => byName(a, b) || byClass(a, b),
    m: (a, b) => rank(a, 'M') - rank(b, 'M') || byClass(a, b) || byName(a, b),
    f: (a, b) => rank(a, 'F') - rank(b, 'F') || byClass(a, b) || byName(a, b),
    id: (a, b) => natCompare(a.StudentID, b.StudentID)
  }[mode] || ((a, b) => byClass(a, b) || byName(a, b));
  return [...list].sort(cmp);
}

/** Apply student filters (shared by Students tab and Exports). */
function filterStudents(f) {
  const c = ctx();
  const q = (f.q || '').trim().toLowerCase();
  const out = S.students.filter((s) => {
    const ev = c.evals[s.StudentID];
    if (q && !(s.Name.toLowerCase().includes(q) || s.StudentID.toLowerCase().includes(q) || String(s.SportHouse || '').toLowerCase().includes(q) || String(s.Club || '').toLowerCase().includes(q) || String(s.Nationality || '').toLowerCase().includes(q))) return false;
    if (f.cls && s.Class !== f.cls) return false;
    if (f.grade && String(s.Grade) !== String(f.grade)) return false;
    if (f.stream && (ev.req.stream || s.Stream || '') !== f.stream) return false;
    if (f.subject) {
      const g = (s.EnrolledSubjects || {})[f.subject];
      if (g === undefined) return false;
      if (f.group && g !== f.group) return false;
    }
    switch (f.status) {
      case 'missing': if (!ev.issues.missing) return false; break;
      case 'extra': if (!ev.issues.extra) return false; break;
      case 'exception': if (!ev.issues.exception) return false; break;
      case 'ie': if (!s.IntensiveEnglish) return false; break;
      case 'notoffered': if (!ev.issues.notOffered) return false; break;
      case 'notie': if (!ev.notIE.length) return false; break;
      case 'nostream': if (!ev.issues.noStream) return false; break;
      case 'ok': if (ev.issues.missing || ev.issues.noStream || ev.issues.notOffered || ev.notIE.length) return false; break;
      default: break;
    }
    return true;
  });
  return f.sorts ? sortStudentsBy(out, f.sorts) : sortStudents(out, f.sort);
}

function fillSelect(sel, opts, value, blank) {
  const sig = JSON.stringify([opts, blank]);
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = options(opts, value, { blank });
    sel.dataset.sig = sig;
  }
  sel.value = value ?? '';
}

function groupCodesFor(subjectName) {
  const sub = ctx().subjectByName[subjectName];
  const codes = new Set(Object.keys((sub && sub.Groups) || {}));
  S.students.forEach((s) => { const g = (s.EnrolledSubjects || {})[subjectName]; if (g) codes.add(g); });
  return [...codes].sort(natCompare);
}

/* ---------- subject blocks are shown by the short name of their teacher, never by a code ---------- */

/** The short teacher name(s) of one block of a subject (optionally in one grade). */
function blockTeachers(subjectName, code, grade) {
  const c = ctx();
  const sub = c.subjectByName[subjectName];
  if (!sub) return [];
  const list = grade ? (c.groupAssign[`${sub.SubjectID}|${Number(grade)}|${code}`] || []) : S.assignments.filter((a) => a.SubjectID === sub.SubjectID && a.Group === code);
  let t = uniq(list.map((a) => a.TeacherCode).filter(Boolean));
  if (!t.length && sub.Groups && sub.Groups[code]) t = [sub.Groups[code]];
  return t.sort(natCompare);
}
const blockLabel = (subjectName, code, grade) => { const t = blockTeachers(subjectName, code, grade); return t.length ? t.join(' / ') : 'No teacher yet'; };
/** The blocks that exist for a subject (in one grade when given), as dropdown choices labelled with the teacher. */
function blockChoices(subjectName, grade, current) {
  const c = ctx();
  const sub = c.subjectByName[subjectName];
  const codes = new Set();
  if (sub) {
    const pre = sub.SubjectID + '|';
    Object.keys(c.groupAssign).forEach((k) => {
      if (!k.startsWith(pre)) return;
      const [, g, code] = k.split('|');
      if (code !== WHOLE_GRADE_GROUP && (!grade || Number(g) === Number(grade))) codes.add(code);
    });
    Object.keys(sub.Groups || {}).forEach((x) => codes.add(x));
  }
  S.students.forEach((s) => { const g = (s.EnrolledSubjects || {})[subjectName]; if (g && (!grade || Number(s.Grade) === Number(grade))) codes.add(g); });
  if (current) codes.add(current);
  const seen = {};
  return [...codes].sort(natCompare).map((code) => {
    const base = blockLabel(subjectName, code, grade);
    seen[base] = (seen[base] || 0) + 1;
    return { value: code, label: seen[base] > 1 ? `${base} (${seen[base]})` : base };
  });
}
/** When a subject has exactly one block in a grade, its code (so students joining the subject land in it). */
function soleBlock(subjectName, grade) {
  const sub = ctx().subjectByName[subjectName];
  if (!sub || modeOf(sub, grade) !== 'block') return '';
  const real = blockChoices(subjectName, grade, '').filter((o) => blockTeachers(subjectName, o.value, grade).length);
  return real.length === 1 ? real[0].value : '';
}
const blockCodeFor = (name, grade) => soleBlock(name, grade);
/** "block (Muaz)" for a timetable or assignment record, so lists show the teacher and never the code. */
function blockWho(e) {
  const nm = (ctx().subjectById[e.SubjectID] || {}).Name || '';
  const t = nm ? blockTeachers(nm, e.Group, e.Grade) : [];
  return t.length ? `block (${t.join('/')})` : 'block';
}

function studentsBuild() {
  const root = $('#view-students');
  root.innerHTML = `
    <div id="st-landing"></div>
    <div id="st-query" hidden>
      <div class="toolbar">
        <button class="btn btn-sm" data-act="gallery" id="st-back">&larr; Classes</button>
        <input type="search" id="st-q" class="cell-input grow" placeholder="Search name or student ID" aria-label="Search students">
        <select id="st-cls" class="cell-input" aria-label="Class"></select>
        <select id="st-grade" class="cell-input" aria-label="Grade"></select>
        <select id="st-stream" class="cell-input" aria-label="Stream"></select>
        <select id="st-subject" class="cell-input" aria-label="Subject"></select>
        <select id="st-group" class="cell-input" aria-label="Block"></select>
        <select id="st-status" class="cell-input" aria-label="Status"></select>
        <select id="st-sort" class="cell-input" aria-label="Sort names">${sortOptionsHtml(UI.f.students.sort)}</select>
      </div>
      <div class="toolbar">
        <span class="muted" id="st-summary"></span><span class="spacer"></span>
        <button class="btn btn-primary admin-only" data-act="add">+ Add student</button>
        <button class="btn" data-act="cols">Columns...</button>
        <button class="btn" data-act="togsubs" id="st-subs"></button>
        <button class="btn admin-only" data-act="ie-tool">Intensive English...</button>
        <button class="btn" data-act="print">Print list</button>
      </div>
      <div class="bulkbar admin-only" id="st-bulk" hidden>
        <b id="st-bulk-n"></b>
        <button class="btn btn-sm" data-act="bulk-add">Enrol in subject...</button>
        <button class="btn btn-sm" data-act="bulk-remove">Remove subject...</button>
        <button class="btn btn-sm" data-act="bulk-ie-on">Set Intensive English</button>
        <button class="btn btn-sm" data-act="bulk-ie-off">Clear Intensive English</button>
        <button class="btn btn-sm" data-act="bulk-auto">Apply auto-assign rules</button>
        <button class="btn btn-sm" data-act="bulk-exc-on">Mark approved exception</button>
        <button class="btn btn-sm" data-act="bulk-exc-off">Clear exception</button>
        <button class="btn btn-sm btn-danger" data-act="bulk-del">Delete</button>
        <button class="btn btn-sm" data-act="bulk-clear">Clear selection</button>
      </div>
      <div class="table-wrap sheet-scroll tbl-scroll" id="st-table"></div>
      <div class="pager" id="st-pager"></div>
    </div>`;
  const f = UI.f.students;
  const set = (id, key) => $(id, root).addEventListener('input', debounce((e) => { f[key] = e.target.value; f.page = 1; if (key === 'subject') f.group = ''; studentsRefresh(); }, 120));
  set('#st-q', 'q'); ['#st-cls:cls', '#st-grade:grade', '#st-stream:stream', '#st-subject:subject', '#st-group:group', '#st-status:status', '#st-sort:sort'].forEach((p) => {
    const [id, key] = p.split(':'); $(id, root).addEventListener('change', (e) => { f[key] = e.target.value; f.page = 1; if (key === 'subject') f.group = ''; studentsRefresh(); });
  });
  bindActions(root, {
    add: () => openStudentEditor(null),
    print: () => previewStudentList(filterStudents(f), 'Student list', describeStudentFilter(f), { subject: f.subject, group: f.group, cls: f.cls }),
    edit: (t) => openStudentEditor(t.dataset.id),
    del: (t) => deleteStudents([t.dataset.id]),
    view: (t) => openStudentCard(t.dataset.id),
    showall: () => { Object.assign(f, { q: '', cls: '', grade: '', stream: '', subject: '', group: '', status: '', show: true, page: 1 }); studentsRefresh(); },
    gallery: () => { Object.assign(f, { q: '', cls: '', grade: '', stream: '', subject: '', group: '', status: '', show: false, page: 1 }); studentsRefresh(); },
    galclass: (t) => { Object.assign(f, { q: '', grade: '', stream: '', subject: '', group: '', status: '', cls: t.dataset.cls, show: true, page: 1 }); studentsRefresh(); },
    togsubs: () => { f.subs = !studentsShowSubjects(f); studentsRefresh(); },
    cols: () => openStudentColumns(),
    'ie-tool': () => openIntensiveEnglishModal(),
    'bulk-ie-on': () => openIeApplyModal([...UI.selected], true),
    'bulk-ie-off': () => openIeApplyModal([...UI.selected], false),
    page: (t) => { f.page = Number(t.dataset.p); studentsRefresh(); },
    stusort: (t) => { const m = String(f.sort).match(/^col:(\w+):(asc|desc)$/); f.sort = `col:${t.dataset.key}:${m && m[1] === t.dataset.key && m[2] === 'asc' ? 'desc' : 'asc'}`; f.page = 1; studentsRefresh(); },
    'bulk-add': () => openBulkEnrolModal([...UI.selected], 'add'),
    'bulk-remove': () => openBulkEnrolModal([...UI.selected], 'remove'),
    'bulk-auto': async () => { const list = S.students.filter((s) => UI.selected.has(s.StudentID)); try { toast(describeAutoAssign(await autoAssignStudents(list)), 'success', 6000); } catch (e) { /* reported */ } },
    'bulk-exc-on': () => bulkException(true),
    'bulk-exc-off': () => bulkException(false),
    'bulk-del': () => deleteStudents([...UI.selected]),
    'bulk-clear': () => { UI.selected.clear(); studentsRefresh(); }
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches('[data-sel]')) { if (t.checked) UI.selected.add(t.dataset.id); else UI.selected.delete(t.dataset.id); updateBulkBar(); }
    if (t.matches('#st-selall')) {
      const ids = filterStudents(UI.f.students).map((s) => s.StudentID);
      ids.forEach((id) => (t.checked ? UI.selected.add(id) : UI.selected.delete(id)));
      studentsRefresh();
    }
  });
}
function describeStudentFilter(f) {
  const bits = [];
  if (f.cls) bits.push('Class ' + f.cls);
  if (f.grade) bits.push('Grade ' + f.grade);
  if (f.stream) bits.push(f.stream);
  if (f.subject) bits.push(f.subject + (f.group ? ' - ' + blockLabel(f.subject, f.group, f.grade) : ''));
  if (f.status) bits.push('status: ' + f.status);
  if (f.q) bits.push(`search "${f.q}"`);
  return bits.join(' - ') || 'All students';
}

function updateBulkBar() {
  const bar = $('#st-bulk');
  if (!bar) return;
  bar.hidden = UI.selected.size === 0;
  $('#st-bulk-n').textContent = `${UI.selected.size} selected`;
}

/** Subject columns are shown on a wide screen and folded away on a phone until the user asks for them. */
const studentsShowSubjects = (f) => (typeof f.subs === 'boolean' ? f.subs : !window.matchMedia('(max-width: 720px)').matches);

/* ---------- choose which student properties the table shows ---------- */

const STU_COLS_KEY = 'iism.stcols';
const STU_COLS_DEFAULT_OFF = ['grade', 'stream', 'born', 'nat', 'ie'];
function loadStudentColPrefs() { try { return JSON.parse(localStorage.getItem(STU_COLS_KEY) || '{}') || {}; } catch (e) { return {}; } }
/** Every property the Students table can show: name is always on. val(s) gives the cell text. */
function studentColumns() {
  const prefs = loadStudentColPrefs();
  const propKeys = uniq(S.students.flatMap((x) => Object.keys(x.Props || {}))).filter((k) => !/sport|game/i.test(k)).sort(natCompare);
  const list = [
    { k: 'id', label: 'ID', sort: 'id' },
    { k: 'gender', label: 'Sex', sort: 'gender', val: (s) => s.Gender || '' },
    { k: 'class', label: 'Class', sort: 'class', val: (s) => s.Class || '' },
    { k: 'grade', label: 'Grade', sort: 'grade', val: (s) => s.Grade || '' },
    { k: 'stream', label: 'Stream', sort: 'stream', val: (s) => s.Stream || (ctx().classById[s.Class] || {}).Stream || '' },
    { k: 'born', label: 'Birth date', sort: 'born', admin: true, val: (s) => fmtBirth(s.BirthDate) || '' },
    { k: 'house', label: 'House', sort: 'house', val: (s) => s.SportHouse || '' },
    { k: 'club', label: 'Club', sort: 'club', val: (s) => s.Club || '' },
    { k: 'sports', label: 'Sports', val: (s) => studentSports(s) },
    { k: 'nat', label: 'Nationality', sort: 'nat', val: (s) => s.Nationality || '' },
    { k: 'ie', label: 'Intensive English', sort: 'ie', val: (s) => (s.IntensiveEnglish ? 'Yes' : '') },
    ...propKeys.map((k) => ({ k: 'p:' + k, label: k, val: (s) => String((s.Props || {})[k] ?? '') })),
    { k: 'subjects', label: 'Subjects (teacher names)' },
    { k: 'status', label: 'Status', sort: 'status' }
  ].filter((d) => !d.admin || isAdmin());
  return list.map((d) => ({ ...d, on: d.k === 'subjects' ? studentsShowSubjects(UI.f.students) : (prefs[d.k] !== undefined ? !!prefs[d.k] : !STU_COLS_DEFAULT_OFF.includes(d.k)) }));
}
const studentColumnOn = (k) => { const d = studentColumns().find((x) => x.k === k); return d ? d.on : true; };

function openStudentColumns() {
  const draw = () => studentColumns().map((d) => `<label class="check"><input type="checkbox" data-col="${esc(d.k)}" ${d.on ? 'checked' : ''}> ${esc(d.label)}</label>`).join('');
  const m = openModal({
    title: 'Student table columns',
    body: `<p class="muted">Tick the properties to show. Name is always shown. Your choice is remembered on this device.</p>
      <div class="check-grid check-wrap" id="col-list">${draw()}</div>`,
    footer: [
      { label: 'Reset', onClick: () => { localStorage.removeItem(STU_COLS_KEY); UI.f.students.subs = undefined; $('#col-list', m.el).innerHTML = draw(); studentsRefresh(); return false; } },
      { label: 'Done', kind: 'primary' }
    ],
    onOpen: (api) => {
      api.el.addEventListener('change', (e) => {
        const t = e.target.closest('[data-col]');
        if (!t) return;
        if (t.dataset.col === 'subjects') UI.f.students.subs = t.checked;
        else { const p = loadStudentColPrefs(); p[t.dataset.col] = t.checked; localStorage.setItem(STU_COLS_KEY, JSON.stringify(p)); }
        studentsRefresh();
      });
    }
  });
  return m;
}

/* ---------- Intensive English: set or clear for many students or whole classes ---------- */

/** Set or clear Intensive English for the given students (Grades 7-9 only); optionally fix their subjects to match. */
async function applyIntensiveEnglish(ids, on, alsoSubjects) {
  requireAdmin();
  const c = ctx();
  const ops = [];
  let changed = 0, skipped = 0, subjectsFixed = 0;
  for (const id of ids) {
    const st = c.studentById[id];
    if (!st) continue;
    const g = Number(st.Grade);
    if (g < 7 || g > 9) { skipped++; continue; }
    if (!!st.IntensiveEnglish === on && !alsoSubjects) continue;
    const data = { IntensiveEnglish: on };
    if (alsoSubjects) {
      const probe = { ...st, IntensiveEnglish: on };
      const r = autoAssignEnrolment(probe, c.classById[st.Class], c.subjectByName, blockCodeFor);
      if (r.added.length || r.removed.length) {
        data.EnrolledSubjects = r.enrolled;
        subjectsFixed++;
        // leaving Intensive English: the English slot of the track is chosen again by the homeroom or admin
      }
    }
    if (!!st.IntensiveEnglish !== on) changed++;
    ops.push({ type: 'merge', col: COL.students, id: docId(id), data });
  }
  if (ops.length) await runBatch(ops);
  logActivity('students', `Intensive English ${on ? 'set' : 'cleared'} for ${changed} student(s)${alsoSubjects ? `, subjects updated for ${subjectsFixed}` : ''}`);
  return { changed, skipped, subjectsFixed };
}

function ieSummaryText(r, on) {
  return `Intensive English ${on ? 'set' : 'cleared'} for ${r.changed} student(s).${r.subjectsFixed ? ` Subjects updated for ${r.subjectsFixed}.` : ''}${r.skipped ? ` ${r.skipped} skipped (only Grades 7-9 can take Intensive English).` : ''}`;
}

/** Confirm box for the students ticked in the table. */
function openIeApplyModal(ids, on) {
  if (!ids.length) return null;
  requireAdmin();
  const m = openModal({
    title: `${on ? 'Set' : 'Clear'} Intensive English for ${ids.length} student(s)`,
    body: `<p>Only Grades 7-9 students can be in Intensive English. Others are skipped.</p>
      <label class="check"><input type="checkbox" id="ie-sub" checked> Also update their subjects (${on ? 'takes out ' + IE_REMOVED.join(', ') + ' and adds ' + IE_SUBJECTS.join(', ') : 'takes out ' + IE_SUBJECTS.join(', ') + ' and adds the normal subjects back; the English choice must be picked again'})</label>`,
    footer: [{ label: 'Cancel' }, {
      label: on ? 'Set Intensive English' : 'Clear Intensive English', kind: 'primary',
      onClick: async () => { const r = await applyIntensiveEnglish(ids, on, $('#ie-sub', m.el).checked); toast(ieSummaryText(r, on), 'success', 6000); }
    }]
  });
  return m;
}

/** Class table for Grades 7-9: tick classes, then set or clear Intensive English for all their students. */
function openIntensiveEnglishModal() {
  requireAdmin();
  const c = ctx();
  const classes = S.classes.filter((cl) => Number(cl.Grade) >= 7 && Number(cl.Grade) <= 9).sort((a, b) => natCompare(a.ClassID, b.ClassID));
  const rows = () => classes.map((cl) => {
    const list = c.studentsByClass[cl.ClassID] || [];
    const n = list.filter((x) => x.IntensiveEnglish).length;
    return `<tr><td><label class="check"><input type="checkbox" data-ie-cls="${esc(cl.ClassID)}"> <b>${esc(cl.ClassID)}</b></label></td><td class="num">${esc(cl.Grade)}</td><td class="num">${list.length}</td><td class="num">${n ? badge(`${n} in IE`, 'ie') : '<span class="muted">0</span>'}</td></tr>`;
  }).join('');
  const m = openModal({
    title: 'Intensive English by class', wide: true,
    body: `<p class="muted">Tick classes, then set or clear Intensive English for every student in them. To pick single students, tick them in the Students table instead.</p>
      <div class="table-wrap"><table class="data"><thead><tr><th>Class</th><th class="num">Grade</th><th class="num">Students</th><th class="num">Now in IE</th></tr></thead><tbody>${rows() || '<tr><td colspan="4" class="empty">No Grade 7-9 classes.</td></tr>'}</tbody></table></div>
      <p><label class="check"><input type="checkbox" id="ie-sub" checked> Also update subjects to match (Intensive English replaces History, Arabic, English and similar subjects with IE - Grammar, Listening and Reading)</label></p>`,
    footer: [
      { label: 'Close' },
      { label: 'Clear Intensive English', onClick: () => run(false) },
      { label: 'Set Intensive English', kind: 'primary', onClick: () => run(true) }
    ]
  });
  async function run(on) {
    const picked = $$('[data-ie-cls]', m.el).filter((i) => i.checked).map((i) => i.dataset.ieCls);
    if (!picked.length) { toast('Tick at least one class.', 'error'); return false; }
    const ids = picked.flatMap((cid) => (ctx().studentsByClass[cid] || []).map((x) => x.StudentID));
    const r = await applyIntensiveEnglish(ids, on, $('#ie-sub', m.el).checked);
    toast(ieSummaryText(r, on), 'success', 6000);
  }
  return m;
}

function studentsRefresh() {
  const root = $('#view-students');
  const f = UI.f.students;
  const c = ctx();
  const hasFilter = !!(f.q.trim() || f.cls || f.grade || f.stream || f.subject || f.group || f.status);
  const landing = !f.show && !hasFilter;
  $('#st-landing', root).hidden = !landing;
  $('#st-query', root).hidden = landing;
  if (landing) {
    const rows = S.classes.slice().sort((a, b) => natCompare(a.ClassID, b.ClassID)).map((cl) => {
      const list = c.studentsByClass[cl.ClassID] || [];
      const hr = cl.HomeroomTeacherCode;
      return `<tr class="clickable" data-act="galclass" data-cls="${esc(cl.ClassID)}" tabindex="0">
        <td class="sticky-col"><button type="button" class="name-link" data-act="galclass" data-cls="${esc(cl.ClassID)}"><b>${esc(cl.ClassID)}</b></button></td>
        <td class="num">${esc(cl.Grade || '')}</td><td class="num">${list.length}</td>
        <td>${hr ? `${esc(fullName(hr) || hr)} <small class="muted">${esc(hr)}</small>` : '<span class="muted">not set</span>'}</td></tr>`;
    }).join('');
    $('#st-landing', root).innerHTML = `<div class="toolbar"><h2>Students</h2><span class="spacer"></span>
        <button type="button" class="btn btn-primary admin-only" data-act="add">+ Add student</button>
        <button type="button" class="btn btn-primary" data-act="showall">All students (${S.students.length})</button></div>
      <div class="table-wrap tbl-scroll"><table class="data" id="st-class-table"><thead><tr><th class="sticky-col">Class</th><th class="num">Grade</th><th class="num">Students</th><th>Homeroom teacher</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4" class="empty">No classes yet.</td></tr>'}</tbody></table></div>`;
    return;
  }
  fillSelect($('#st-cls', root), S.classes.map((x) => x.ClassID), f.cls, 'All classes');
  fillSelect($('#st-grade', root), GRADES.map(String), f.grade, 'All grades');
  fillSelect($('#st-stream', root), [STREAM.LOWER, ...getStreamNames()], f.stream, 'All streams');
  fillSelect($('#st-subject', root), S.subjects.map((s) => s.Name), f.subject, 'All subjects');
  const grouped = !!f.subject && subjectIsGroupBased(f.subject);
  fillSelect($('#st-group', root), grouped ? blockChoices(f.subject, f.grade || '', '') : [], grouped ? f.group : '', grouped ? 'All blocks' : 'Block (block subjects)');
  $('#st-group', root).disabled = !grouped;
  fillSelect($('#st-status', root), [
    { value: 'missing', label: 'Missing required' }, { value: 'extra', label: 'Takes extra subjects' }, { value: 'exception', label: 'Exception / note' },
    { value: 'ie', label: 'Intensive English' }, { value: 'notoffered', label: 'Has a subject not offered' }, { value: 'notie', label: 'IE subjects but not IE student' }, { value: 'nostream', label: 'Class has no stream' }, { value: 'ok', label: 'Compliant' }], f.status, 'Any status');
  if ($('#st-q', root) !== document.activeElement) $('#st-q', root).value = f.q;
  $('#st-sort', root).innerHTML = sortOptionsHtml(f.sort);

  const list = filterStudents(f);
  const PAGE = 100;
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  if (f.page > pages) f.page = pages;
  const slice = list.slice((f.page - 1) * PAGE, f.page * PAGE);
  const hrNote = f.cls && homeroomLine(f.cls) ? ` &middot; ${esc(homeroomLine(f.cls))}` : '';
  $('#st-summary', root).innerHTML = `${list.length} of ${S.students.length} students${hrNote}`;
  $$('[data-act="print"]', root).forEach((b) => { b.disabled = !list.length; });
  const allSel = list.length > 0 && list.every((s) => UI.selected.has(s.StudentID));
  const showSubs = studentsShowSubjects(f);
  $('#st-subs', root).textContent = showSubs ? 'Hide subjects' : 'Show subjects';
  const subCols = showSubs ? subjectColumns(slice) : [];
  const shown = studentColumns().filter((d) => d.on && d.k !== 'subjects' && d.k !== 'status');
  const showStatus = studentColumnOn('status');
  const cur = String(f.sort).match(/^col:(\w+):(asc|desc)$/);
  const stuTh = (key, label, cls = '') => {
    const on = cur && cur[1] === key;
    return `<th class="${cls}" aria-sort="${on ? (cur[2] === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" class="sort-btn ${on ? 'sorted-' + cur[2] : ''}" data-act="stusort" data-key="${key}">${label}<span class="sort-ind" aria-hidden="true"></span></button></th>`;
  };
  const rowHtml = (s, i) => {
    const ev = c.evals[s.StudentID];
    const v = `data-act="view" data-id="${esc(s.StudentID)}"`;
    const cells = subCols.map((col) => {
      if ((s.EnrolledSubjects || {})[col.name] === undefined) return '<td class="sj-cell"></td>';
      const t = teacherCodesFor(s, col.name);
      const extra = ev.extras.includes(col.name);
      return `<td class="sj-cell ${extra ? 'sj-extra' : ''}" ${v}>${t.length ? t.map((k) => `<span class="tcode" title="${esc(fullName(k))}">${esc(k)}</span>`).join(' ') : '<span class="chip-noteacher" title="No teacher mapped">?</span>'}${extra ? '<em class="sj-x" title="Extra subject">+</em>' : ''}</td>`;
    }).join('');
    const props = shown.map((d) => `<td ${v}>${d.k === 'id' ? `<small>${esc(s.StudentID)}</small>` : esc(d.val(s))}</td>`).join('');
    return `<tr>
      <td class="admin-only sticky-0"><input type="checkbox" data-sel data-id="${esc(s.StudentID)}" ${UI.selected.has(s.StudentID) ? 'checked' : ''} aria-label="Select ${esc(s.Name)}"></td>
      <td class="num">${(f.page - 1) * PAGE + i + 1}</td>
      <td class="sticky-name"><button type="button" class="name-link" ${v}>${esc(s.Name)}</button>${s.IntensiveEnglish ? ' ' + badge('IE', 'ie') : ''}</td>
      ${props}${cells}
      ${showStatus ? `<td ${v}>${statusBadges(s, ev)}</td>` : ''}
      <td class="actions admin-only"><button class="btn btn-sm" data-act="edit" data-id="${esc(s.StudentID)}">Edit</button>
        <button class="btn btn-sm btn-danger-ghost" data-act="del" data-id="${esc(s.StudentID)}" aria-label="Delete ${esc(s.Name)}">Delete</button></td></tr>`;
  };
  const nCols = 4 + shown.length + subCols.length + (showStatus ? 1 : 0);
  $('#st-table', root).innerHTML = `<table class="data students-table sj-table"><thead><tr>
      <th class="admin-only sticky-0"><input type="checkbox" id="st-selall" ${allSel ? 'checked' : ''} aria-label="Select all filtered"></th>
      <th class="num">#</th>${stuTh('name', 'Name', 'sticky-name')}${shown.map((d) => (d.sort ? stuTh(d.sort, esc(d.label)) : `<th>${esc(d.label)}</th>`)).join('')}
      ${subCols.map((col) => `<th class="sj-head" title="${esc(col.name)}">${esc(col.id)}</th>`).join('')}${showStatus ? stuTh('status', 'Status') : ''}<th class="admin-only"></th></tr></thead>
      <tbody>${slice.map(rowHtml).join('') || `<tr><td colspan="${nCols}" class="empty">No students match.</td></tr>`}</tbody></table>
    ${subCols.length ? '<p class="muted small">Each subject shows the short name of its teacher. + marks an extra subject, ? means no teacher is mapped yet. Click a student for details.</p>' : ''}`;
  $('#st-pager', root).innerHTML = pages > 1
    ? Array.from({ length: pages }, (_, i) => `<button class="btn btn-sm ${i + 1 === f.page ? 'btn-primary' : ''}" data-act="page" data-p="${i + 1}">${i + 1}</button>`).join('')
    : '';
  updateBulkBar();
}
/** Callout box for one student: every subject taken, exam schedule, and the print buttons. */
function openStudentCard(sid) {
  const c = ctx();
  const st = c.studentById[sid];
  if (!st) return null;
  const ev = c.evals[sid];
  const rows = studentSubjectRows(sid);
  const showExams = examOn();
  const exams = showExams ? examsForStudent(c, sid) : [];
  const venueOf = (e) => { const v = examVenueOf(e, c, sid); return (c.venueById[v] || {}).Name || v || ''; };
  const missing = !ev.hasException && ev.missing.length ? `<p class="sheet-warn">Still to be chosen: ${esc(ev.missing.map(missingLabel).join('; '))}</p>` : '';
  const hr = homeroomLine(st.Class);
  return openModal({
    title: st.Name, wide: true,
    body: `
      ${hr ? `<p class="hr-line"><b>${esc(hr)}</b></p>` : ''}
      <p class="muted">${esc(studentInfoLine(st, ev))}${isAdmin() && fmtBirth(st.BirthDate) ? ' - Born ' + esc(fmtBirth(st.BirthDate)) : ''}</p>
      <p>${statusBadges(st, ev)}</p>
      ${studentExtras(st).length ? `<dl class="kv-list">${studentExtras(st).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
      <h3>Subjects taken (${ev.count}${ev.req.standard ? ' of ' + ev.req.standard : ''})</h3>
      <table class="data"><thead><tr><th class="num">#</th><th>ID</th><th>Subject</th><th>Teacher</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr><td class="num">${i + 1}</td><td><b>${esc(r.id)}</b></td><td>${esc(r.name)}${r.notOffered ? ' ' + badge('Not offered', 'bad') : r.extra ? ' ' + badge('Extra', 'extra') : r.core ? ' ' + badge('Core', 'core') : ''}</td>
        <td>${r.teachers.length ? esc(r.teachers.map(fullName).join(', ')) : '<span class="muted">no teacher mapped</span>'}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No subjects enrolled.</td></tr>'}</tbody></table>
      ${missing}
      ${showExams ? `<h3>Exam schedule</h3>
      <table class="data"><thead><tr><th>Date</th><th>Time</th><th>Paper</th><th>Venue</th></tr></thead><tbody>
      ${exams.map((e) => `<tr><td>${esc(fmtDate(e.Date))}</td><td>${esc(e.StartTime)}-${esc(e.EndTime)}</td><td>${esc(examLabel(e))}</td><td>${esc(venueOf(e))}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No exams scheduled yet.</td></tr>'}</tbody></table>` : ''}`,
    footer: [
      { label: 'Print subject list', kind: 'primary', onClick: () => { printHtml(studentSubjectSheetHtml(sid)); return false; } },
      ...(isAdmin() ? [{ label: 'Edit subjects', onClick: (api) => { api.close(); openStudentEditor(sid); return false; } }] : []),
      ...(isHomeroomOf(st) ? [{ label: 'Change subjects', onClick: (api) => { api.close(); openHomeroomEditor(sid); return false; } }] : []),
      { label: 'Close' }
    ]
  });
}
function stripMeta(o) { const x = { ...o }; Object.keys(x).forEach((k) => { if (k.startsWith('_')) delete x[k]; }); return x; }

async function deleteStudents(ids) {
  if (!ids.length) return;
  requireAdmin();
  const ok = await confirmDialog(`Delete <b>${ids.length}</b> student record(s)? They are also removed from exam seat lists the next time lists are re-matched.`, { danger: true, okLabel: 'Delete' });
  if (!ok) return;
  try {
    await runBatch(ids.map((id) => ({ type: 'delete', col: COL.students, id: docId(id) })));
    ids.forEach((id) => UI.selected.delete(id));
    toast(`${ids.length} student(s) deleted.`, 'success');
  } catch (e) { /* reported */ }
}

async function bulkException(on) {
  const ids = [...UI.selected];
  if (!ids.length) return;
  try {
    await runBatch(ids.map((id) => ({ type: 'merge', col: COL.students, id: docId(id), data: { ApprovedException: on } })));
    toast(`${ids.length} student(s) ${on ? 'marked as approved exception' : 'exception cleared'}.`, 'success');
  } catch (e) { /* reported */ }
}

function openBulkEnrolModal(ids, mode) {
  if (!ids.length) return;
  requireAdmin();
  const adding = mode === 'add';
  const students = ids.map((id) => ctx().studentById[id]).filter(Boolean);
  const grades = uniq(students.map((x) => Number(x.Grade)).filter(Boolean));
  // adding: only subjects offered to at least one of the chosen students; removing: any subject
  const subs = adding ? S.subjects.filter((sub) => students.some((st) => subjectOfferedIn(sub, Number(st.Grade), st.Class))) : S.subjects;
  const m = openModal({
    title: adding ? `Enrol ${ids.length} student(s) in a subject` : `Remove a subject from ${ids.length} student(s)`,
    body: `<div class="form-grid">
      <div class="full"><label class="lbl" for="be-sub">Subject</label><select id="be-sub" class="cell-input">${options(subs.map((s) => s.Name), '')}</select></div>
      ${adding ? `<div id="be-grpbox"><label class="lbl" for="be-grp">Subject block (by teacher)</label><select id="be-grp" class="cell-input"></select></div>
      <div class="check-wrap"><label class="check"><input type="checkbox" id="be-over" checked> Overwrite the block if already enrolled</label></div>` : ''}
      <div class="full note">${adding ? 'Students who are not offered the subject (their grade or class is switched off in Subject setup) are skipped. ' : ''}Students with an approved exception are changed too - this is a manual action.</div></div>`,
    footer: [
      { label: 'Cancel' },
      {
        label: adding ? 'Enrol' : 'Remove', kind: 'primary',
        onClick: async () => {
          const sub = $('#be-sub', m.el).value;
          if (!sub) { toast('Pick a subject.', 'error'); return false; }
          const subDoc = ctx().subjectByName[sub];
          const over = adding && $('#be-over', m.el).checked;
          const ops = [];
          let notOff = 0;
          for (const id of ids) {
            const st = ctx().studentById[id];
            if (!st) continue;
            const e = { ...(st.EnrolledSubjects || {}) };
            if (adding) {
              if (!subjectOfferedIn(subDoc, Number(st.Grade), st.Class)) { notOff++; continue; }
              const grp = ($('#be-grp', m.el).value || '').trim() || soleBlock(sub, Number(st.Grade)) || defaultGroupFor(subDoc);
              if (e[sub] === undefined || over) e[sub] = grp; else continue;
            } else { if (e[sub] === undefined) continue; delete e[sub]; }
            ops.push({ type: 'merge', col: COL.students, id: docId(id), data: { EnrolledSubjects: e } });
          }
          if (ops.length) await runBatch(ops);
          toast(`${ops.length} student(s) updated.${notOff ? ` ${notOff} skipped because the subject is not offered to them.` : ''}`, notOff ? 'info' : 'success');
        }
      }
    ],
    onOpen: (api) => {
      if (!adding) return;
      const upd = () => {
        const sub = $('#be-sub', api.el).value;
        const sd = ctx().subjectByName[sub];
        const block = sd && grades.some((g) => modeOf(sd, g) === 'block');
        $('#be-grpbox', api.el).hidden = !block;
        const ch = block ? blockChoices(sub, grades.length === 1 ? grades[0] : '', '') : [];
        const pre = ch.find((x) => blockTeachers(sub, x.value).length) || ch[0];
        fillSelect($('#be-grp', api.el), ch, pre ? pre.value : '', block && !ch.length ? 'No block yet' : null);
      };
      $('#be-sub', api.el).addEventListener('change', upd); upd();
    }
  });
}

/* ---------- Full student editor (subjects, manual override) ---------- */

/** Distinct values already used for a student field, offered as suggestions (houses, clubs, nationalities). */
function distinctValues(field) { return uniq(S.students.map((x) => x[field]).filter(Boolean)).sort(natCompare); }

function propRowHtml(k, v) {
  return `<div class="prop-row"><input class="cell-input" data-pk value="${esc(k)}" placeholder="Property name" aria-label="Property name"><input class="cell-input" data-pv value="${esc(v)}" placeholder="Value" aria-label="Property value"><button type="button" class="btn btn-sm btn-danger-ghost" data-rmprop aria-label="Remove property">&times;</button></div>`;
}

/** Sport house, club, nationality and any custom properties as a short line / list. */
/** The sports or games a student plays (the column comes from the imported sheet, so match its name loosely). */
function studentSports(s) {
  const p = s.Props || {};
  const k = Object.keys(p).find((x) => /sport|game/i.test(x));
  return k ? String(p[k] || '') : '';
}

function studentExtras(st) {
  const items = [['Sport house', st.SportHouse], ['Club', st.Club], ['Nationality', st.Nationality], ...Object.entries(st.Props || {})].filter(([, v]) => v);
  return items;
}


/** Subjects a student of this grade (and class) may be given: only what Subject setup offers. */
function subjectsForStudent(grade, classId) {
  return S.subjects.filter((sub) => subjectOfferedIn(sub, grade, classId));
}
/** One subject row of the student popup: tick box, the block (shown by teacher name) and a tag. */
function enrolRowHtml(n, g, grade, notOffered) {
  const c = ctx();
  const sub = c.subjectByName[n] || { Name: n };
  const block = modeOf(sub, grade) === 'block' || (sub.SubjectID && subjectIsGroupBased(n) && modeOf(sub, grade) !== 'class' && modeOf(sub, grade) !== 'whole');
  const keep = g !== undefined ? g : (soleBlock(n, grade) || defaultGroupFor(sub));
  const ch = block ? blockChoices(n, grade, keep) : [];
  const sel = block
    ? `<select class="cell-input grp" data-grp aria-label="Subject block of ${esc(n)}">${ch.map((o) => `<option value="${esc(o.value)}" ${o.value === keep ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`
    : `<input type="hidden" data-grp value="${esc(keep)}">`;
  return `<div class="enrol-row ${notOffered ? 'not-offered' : ''}" data-sub="${esc(n)}">
      <label class="check"><input type="checkbox" data-en ${g !== undefined ? 'checked' : ''}> <span>${esc(n)}</span></label>
      ${sel}
      <span class="enrol-tag"></span></div>`;
}

function openStudentEditor(id) {
  requireAdmin();
  const c = ctx();
  const isNew = !id;
  const st = isNew
    ? { StudentID: '', Name: '', Gender: 'M', Class: UI.f.students.cls || (S.classes[0] || {}).ClassID || '', Grade: null, Stream: '', IntensiveEnglish: false, BirthDate: '', SportHouse: '', Club: '', Nationality: '', Props: {}, EnrolledSubjects: {}, SubjectOverrideNotes: '', ApprovedException: false }
    : stripMeta(c.studentById[id]);
  const order = SUBJECT_ORDER();
  /** The subject rows for a class: offered subjects, plus any not-offered one the student already has (shown in red so it can be removed). */
  const buildEnrolRows = (cls, enrolledNow, ie) => {
    const grade = gradeOfClass(cls);
    const ieOn = ie === undefined ? !!st.IntensiveEnglish : ie;
    const names = subjectsForStudent(grade, cls).map((x) => x.Name).filter((n) => ieOn || !IE_SUBJECTS.includes(n) || (enrolledNow || {})[n] !== undefined);
    const bad = [];
    Object.keys(enrolledNow || {}).forEach((n) => { if (!names.includes(n)) { names.push(n); bad.push(n); } });
    names.sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99));
    return names.map((n) => enrolRowHtml(n, (enrolledNow || {})[n], grade, bad.includes(n))).join('') +
      `<p class="panel-sub">Only subjects offered to Grade ${esc(grade || '?')}${cls ? ' (' + esc(cls) + ')' : ''} are listed. Change this in Subjects, Subject setup.</p>`;
  };
  const enrolRows = buildEnrolRows(st.Class, st.EnrolledSubjects);

  let root = null;
  const m = openModal({
    title: isNew ? 'Add student' : `${st.Name} - ${st.StudentID}`,
    wide: true,
    body: `
      <div class="editor-grid">
        <div>
          <div class="form-grid">
            <div><label class="lbl" for="se-id">StudentID</label><input id="se-id" class="cell-input" value="${esc(st.StudentID)}" ${isNew ? '' : 'readonly'} placeholder="e.g. IS0000"></div>
            <div><label class="lbl" for="se-gender">Gender</label><select id="se-gender" class="cell-input">${options(['M', 'F'], st.Gender)}</select></div>
            <div class="full"><label class="lbl" for="se-name">Name</label><input id="se-name" class="cell-input" value="${esc(st.Name)}"></div>
            <div><label class="lbl" for="se-class">Class</label><select id="se-class" class="cell-input">${options(S.classes.map((x) => x.ClassID), st.Class)}</select></div>
            <div><label class="lbl" for="se-stream">Stream</label><select id="se-stream" class="cell-input"></select></div>
            <div><label class="lbl" for="se-birth">Birth date</label><input id="se-birth" type="date" class="cell-input" value="${esc(st.BirthDate || '')}"></div>
            <div class="check-wrap"><label class="check"><input type="checkbox" id="se-ie" ${st.IntensiveEnglish ? 'checked' : ''}> Intensive English (Grades 7-9)</label></div>
            <div class="full check-wrap"><label class="check"><input type="checkbox" id="se-exc" ${st.ApprovedException ? 'checked' : ''}> <b>Approved exception</b> - do not flag missing subjects, skip auto-assign</label></div>
            <div><label class="lbl" for="se-house">Sport house</label><input id="se-house" class="cell-input" list="dl-houses" value="${esc(st.SportHouse || '')}" placeholder="e.g. Red"><datalist id="dl-houses">${distinctValues('SportHouse').map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
            <div><label class="lbl" for="se-club">Club</label><input id="se-club" class="cell-input" list="dl-clubs" value="${esc(st.Club || '')}" placeholder="e.g. Robotics"><datalist id="dl-clubs">${distinctValues('Club').map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
            <div><label class="lbl" for="se-nat">Nationality</label><input id="se-nat" class="cell-input" list="dl-nats" value="${esc(st.Nationality || '')}" placeholder="e.g. Malaysian"><datalist id="dl-nats">${distinctValues('Nationality').map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
            <div class="full"><span class="lbl">More properties</span>
              <div id="se-props">${Object.entries(st.Props || {}).map(([k, v]) => propRowHtml(k, v)).join('')}</div>
              <button type="button" class="btn btn-sm" id="se-addprop">+ Add property</button>
              </div>
            <div class="full"><label class="lbl" for="se-notes">Subject override notes</label><textarea id="se-notes" class="cell-input" rows="2" placeholder="Reason for the manual exception">${esc(st.SubjectOverrideNotes || '')}</textarea></div>
          </div>
          <div class="panel-sub" id="se-status"></div>
        </div>
        <div>
          <div class="btn-row"><button type="button" class="btn btn-sm" id="se-auto">Apply auto-assign rules</button><button type="button" class="btn btn-sm" id="se-clear">Clear all</button></div>
          <div class="enrol-grid" id="se-enrol">${enrolRows}</div>
        </div>
      </div>`,
    footer: [
      { label: 'Cancel' },
      {
        label: isNew ? 'Add student' : 'Save changes', kind: 'primary',
        onClick: async () => {
          const d = readDraft();
          const sid = $('#se-id', root).value.trim();
          if (!sid) { toast('StudentID is required.', 'error'); return false; }
          if (isNew && ctx().studentById[sid]) { toast(`StudentID ${sid} already exists.`, 'error'); return false; }
          if (!d.Name) { toast('Name is required.', 'error'); return false; }
          if (!d.Class) { toast('Pick a class.', 'error'); return false; }
          const data = { ...st, ...d, StudentID: sid };
          await saveDoc('students', sid, data);
          toast(isNew ? 'Student added.' : 'Student saved.', 'success');
        }
      }
    ],
    onOpen: (api) => { root = api.el; wire(api); }
  });

  function readDraft() {
    const cls = $('#se-class', root).value;
    const grade = gradeOfClass(cls);
    const enrolled = {};
    $$('.enrol-row', root).forEach((r) => {
      if ($('[data-en]', r).checked) enrolled[r.dataset.sub] = ($('[data-grp]', r).value || '').trim() || soleBlock(r.dataset.sub, grade) || defaultGroupFor(c.subjectByName[r.dataset.sub] || { Name: r.dataset.sub });
    });
    return {
      Name: $('#se-name', root).value.trim(), Gender: $('#se-gender', root).value, Class: cls, Grade: grade,
      Stream: !isStreamedGrade(grade) ? STREAM.LOWER : $('#se-stream', root).value,
      BirthDate: $('#se-birth', root).value, IntensiveEnglish: $('#se-ie', root).checked,
      SportHouse: $('#se-house', root).value.trim(), Club: $('#se-club', root).value.trim(), Nationality: $('#se-nat', root).value.trim(),
      Props: Object.fromEntries($$('.prop-row', root).map((r) => [$('[data-pk]', r).value.trim(), $('[data-pv]', r).value.trim()]).filter(([k]) => k)),
      ApprovedException: $('#se-exc', root).checked, SubjectOverrideNotes: $('#se-notes', root).value.trim(), EnrolledSubjects: enrolled
    };
  }

  function wire(api) {
    const streamSel = $('#se-stream', api.el);
    const syncStream = (reset) => {
      const cls = $('#se-class', api.el).value;
      const grade = gradeOfClass(cls);
      if (!isStreamedGrade(grade)) { streamSel.innerHTML = options([STREAM.LOWER], STREAM.LOWER); streamSel.disabled = true; return; }
      streamSel.disabled = false;
      const cur = reset ? ((c.classById[cls] || {}).Stream || '') : (streamSel.value || st.Stream || (c.classById[cls] || {}).Stream || '');
      streamSel.innerHTML = options(getStreamNames(), cur, { blank: 'Not set' });
    };
    syncStream(false);
    const live = () => {
      const d = readDraft();
      const ev = evaluateStudent({ ...st, ...d }, c.classById[d.Class]);
      const tags = {};
      ev.extras.forEach((x) => { tags[x] = 'extra'; });
      ev.notOffered.forEach((x) => { tags[x] = 'off'; });
      ev.notIE.forEach((x) => { tags[x] = 'noie'; });
      $$('.enrol-row', api.el).forEach((r) => {
        const n = r.dataset.sub;
        const tag = $('.enrol-tag', r);
        tag.innerHTML = tags[n] === 'off' ? badge('Not offered', 'bad') : tags[n] === 'noie' ? badge('Not IE', 'warn') : tags[n] ? badge('Extra', 'extra') : (ev.req.core.includes(n) ? badge('Core', 'core') : '');
        r.classList.toggle('on', $('[data-en]', r).checked);
      });
      $('#se-status', api.el).innerHTML = `
        <h3>Curriculum check <small class="muted">${esc(ev.req.mode === 'unassigned' ? 'stream not set' : (ev.req.stream || '') + (ev.req.ie ? ' + Intensive English' : ''))}</small></h3>
        ${ev.req.mode === 'unassigned' ? `<p class="text-warn">Pick a stream (${esc(getStreamNames().join(' / '))}) to check the rules for this student.</p>` : `
        <p><b>${ev.count}</b> subject(s) enrolled &middot; standard ${ev.req.standard}${ev.extras.length ? ` &middot; ${badge(ev.extras.length + ' extra', 'extra')}` : ''}${d.ApprovedException ? ' ' + badge('Exception', 'exc') : ''}</p>
        ${ev.missing.length ? `<ul class="warn-list ${d.ApprovedException ? 'muted-list' : ''}">${ev.missing.map((x) => `<li>${esc(missingLabel(x))}${x.type === 'slot' ? ` <small>(${esc(x.options.join(' / '))})</small>` : ''}</li>`).join('')}</ul>` : '<p class="text-ok">All required subjects and track choices are covered.</p>'}
        ${ev.ieConflicts.length ? `<p class="text-warn">Intensive English students should not take: ${esc(ev.ieConflicts.join(', '))}</p>` : ''}
        ${ev.notIE.length ? `<p class="text-warn">Not an Intensive English student, but enrolled in: ${esc(ev.notIE.join(', '))}</p>` : ''}
        ${ev.notOffered.length ? `<p class="text-warn">Not offered to this grade or class: ${esc(ev.notOffered.join(', '))}. Untick to remove.</p>` : ''}`}`;
    };
    api.el.addEventListener('input', live);
    api.el.addEventListener('change', (e) => {
      if (e.target.id === 'se-class') {
        syncStream(true);
        const d = readDraft();
        $('#se-enrol', api.el).innerHTML = buildEnrolRows(d.Class, d.EnrolledSubjects, d.IntensiveEnglish);
      }
      live();
    });
    // changing Intensive English re-checks the subjects tagged for it
    $('#se-ie', api.el).addEventListener('change', () => { const d = readDraft(); $('#se-enrol', api.el).innerHTML = buildEnrolRows(d.Class, d.EnrolledSubjects, d.IntensiveEnglish); live(); });
    $('#se-auto', api.el).addEventListener('click', () => {
      const d = readDraft();
      const r = autoAssignEnrolment({ ...st, ...d }, c.classById[d.Class], c.subjectByName, blockCodeFor);
      $('#se-enrol', api.el).innerHTML = buildEnrolRows(d.Class, r.enrolled, d.IntensiveEnglish);
      live();
      toast(r.req.mode === 'unassigned' ? 'Set a stream first to apply Grade 10-11 rules.' : `Added ${r.added.length}, removed ${r.removed.length} subject(s).`, 'info');
    });
    $('#se-addprop', api.el).addEventListener('click', () => {
      $('#se-props', api.el).insertAdjacentHTML('beforeend', propRowHtml('', ''));
      const rows = $$('.prop-row', api.el); const last = rows[rows.length - 1];
      if (last) $('[data-pk]', last).focus();
    });
    api.el.addEventListener('click', (e) => { const b = e.target.closest('[data-rmprop]'); if (b) { b.closest('.prop-row').remove(); live(); } });
    $('#se-clear', api.el).addEventListener('click', () => { $$('[data-en]', api.el).forEach((i) => { i.checked = false; }); live(); });
    live();
  }
}

/* =====================================================================
   8. Generic editable grid + Classes / Subjects / Staff / Teaching
   ===================================================================== */

function gridHtml({ cols, rows, key, editingId, blank, rowClass, actions, empty = 'Nothing here yet.' }) {
  const head = cols.map((c) => `<th class="${c.cls || ''} ${c.admin ? 'admin-only' : ''}">${c.h || ''}</th>`).join('') + '<th class="admin-only"></th>';
  const renderRow = (r, isNew) => {
    const editing = isNew || key(r) === editingId;
    const cells = cols.map((c) => `<td class="${c.cls || ''} ${c.admin ? 'admin-only' : ''}">${editing && c.edit ? c.edit(r, isNew) : c.cell(r, isNew)}</td>`).join('');
    const act = editing
      ? `<button class="btn btn-sm btn-primary" data-act="save" data-id="${esc(isNew ? '__new__' : key(r))}">Save</button> <button class="btn btn-sm" data-act="cancel">Cancel</button>`
      : actions(r);
    return `<tr data-id="${esc(isNew ? '__new__' : key(r))}" class="${editing ? 'editing' : (rowClass ? rowClass(r) : '')}">${cells}<td class="actions admin-only">${act}</td></tr>`;
  };
  let body = (editingId === '__new__' && blank ? renderRow(blank(), true) : '') + rows.map((r) => renderRow(r, false)).join('');
  if (!body) body = `<tr><td colspan="${cols.length + 1}" class="empty">${empty}</td></tr>`;
  return `<table class="data"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

const rowOf = (container, id) => $(`tr[data-id="${CSS.escape(id)}"]`, container);

/* ---------- Classes ---------- */

function classesBuild() {
  const root = $('#view-classes');
  root.innerHTML = `
    <div class="toolbar">
      <span class="muted" id="cl-summary"></span><span class="spacer"></span>
      <button class="btn admin-only" data-act="streams">Stream setup</button>
      <button class="btn btn-primary admin-only" data-act="bulk">Bulk stream</button>
      <button class="btn admin-only" data-act="add">+ Add class</button>
    </div>
    <div class="table-wrap" id="cl-table"></div>`;
  bindActions(root, {
    streams: () => openStreamSetup(),
    bulk: () => openBulkStreamModal(),
    add: () => { UI.editing.classes = '__new__'; classesRefresh(); },
    edit: (t) => { UI.editing.classes = t.dataset.id; classesRefresh(); },
    cancel: () => endEdit('classes'),
    save: (t) => saveClass(t.dataset.id),
    stream: (t) => openBulkStreamModal([t.dataset.id]),
    del: (t) => deleteClass(t.dataset.id)
  });
}

function classesRefresh() {
  const c = ctx();
  const streamNames = getStreamNames();
  $('#cl-summary').textContent = `${S.classes.length} classes, ${S.students.length} students`;
  $('#cl-table').innerHTML = gridHtml({
    rows: S.classes, key: (r) => r.ClassID, editingId: UI.editing.classes,
    blank: () => ({ ClassID: '', ClassName: '', Grade: null, Section: '', Stream: '', HomeroomTeacherCode: '', Capacity: null }),
    empty: 'No classes yet. Use Seed Sample Data or Import.',
    cols: [
      { h: 'Class', cell: (r) => `<b>${esc(r.ClassID)}</b>`, edit: (r, n) => n ? inputHtml({ f: 'ClassID', ph: 'e.g. 10G', w: 'w-sm' }) : `<b>${esc(r.ClassID)}</b>` },
      { h: 'Class name', cell: (r) => (r.ClassName ? esc(r.ClassName) : '<span class="muted">-</span>'), edit: (r) => inputHtml({ f: 'ClassName', value: r.ClassName || '', ph: 'e.g. Ibnu Nafis', w: 'w-name' }) },
      { h: 'Grade', cell: (r) => esc(r.Grade) },
      { h: 'Section', cell: (r) => esc(r.Section || sectionOfClass(r.ClassID)) },
      {
        h: 'Stream', cell: (r) => r.Stream ? badge(r.Stream, r.Stream === STREAM.LOWER ? 'ie' : 'core') : (isStreamedGrade(r.Grade) ? badge('not set', 'warn') : ''),
        edit: (r, n) => (!n && !isStreamedGrade(r.Grade)) ? badge(STREAM.LOWER, 'ie') : selectHtml({ f: 'Stream', opts: n ? [STREAM.LOWER, ...streamNames] : streamNames, value: r.Stream, blank: n ? 'By grade' : 'Not set' })
      },
      {
        h: 'Homeroom teacher', cell: (r) => r.HomeroomTeacherCode ? `${teacherTag(r.HomeroomTeacherCode)} <small class="muted">${esc(teacherName(r.HomeroomTeacherCode))}</small>` : '<span class="muted">-</span>',
        edit: (r) => selectHtml({ f: 'HomeroomTeacherCode', opts: teacherOptions(teachingStaff().concat(S.staff.filter((s) => s.TeacherCode === r.HomeroomTeacherCode && !isTeachingRole(s.Role)))), value: r.HomeroomTeacherCode, blank: 'None' })
      },
      { h: 'Capacity', cls: 'num', cell: (r) => (r.Capacity ?? '-'), edit: (r) => inputHtml({ f: 'Capacity', type: 'number', value: r.Capacity ?? '', w: 'w-sm' }) },
      {
        h: 'Students', cell: (r) => { const n = (c.studentsByClass[r.ClassID] || []).length; return Number(r.Capacity) ? bar(n, Number(r.Capacity)) : `${n}`; }
      },
      {
        h: 'Needs attention', cell: (r) => {
          const list = c.studentsByClass[r.ClassID] || [];
          const m = list.filter((s) => c.evals[s.StudentID].issues.missing).length;
          return m ? badge(`${m} missing`, 'bad') : (list.length ? badge('OK', 'ok') : '');
        }
      }
    ],
    actions: (r) => `<button class="btn btn-sm" data-act="stream" data-id="${esc(r.ClassID)}">Assign stream</button>
      <button class="btn btn-sm" data-act="edit" data-id="${esc(r.ClassID)}">Edit</button>
      <button class="btn btn-sm btn-danger-ghost" data-act="del" data-id="${esc(r.ClassID)}">Delete</button>`
  });
}

async function saveClass(id) {
  const row = rowOf($('#cl-table'), id);
  const v = rowValues(row);
  const isNew = id === '__new__';
  const c = ctx();
  const cid = isNew ? normalizeClassId(v.ClassID, S.classes.map((x) => x.ClassID)) : id;
  if (!/^\d{1,2}[A-Z]+$/.test(cid)) { toast('ClassID must look like 10G or 11IN (grade + letters).', 'error'); return; }
  const grade = gradeOfClass(cid);
  if (grade < 7 || grade > 11) { toast('Grade must be between 7 and 11.', 'error'); return; }
  if (isNew && c.classById[cid]) { toast(`Class ${cid} already exists.`, 'error'); return; }
  const prev = c.classById[cid];
  const stream = !isStreamedGrade(grade) ? STREAM.LOWER : (v.Stream || '');
  const data = { ClassID: cid, ClassName: String(v.ClassName || '').trim().slice(0, 60), Grade: grade, Section: sectionOfClass(cid), Stream: stream, HomeroomTeacherCode: v.HomeroomTeacherCode || '', Capacity: v.Capacity === null ? null : Number(v.Capacity) };
  try {
    const ops = [{ type: 'set', col: COL.classes, id: docId(cid), data }];
    let moved = 0;
    if (prev && prev.Stream !== stream) {
      (c.studentsByClass[cid] || []).forEach((s) => { if (s.Stream !== stream) { ops.push({ type: 'merge', col: COL.students, id: docId(s.StudentID), data: { Stream: stream } }); moved++; } });
    }
    await runBatch(ops);
    endEdit('classes');
    toast(moved ? `Class saved. Stream updated for ${moved} student(s). Use "Assign stream" to also fill Core subjects.` : 'Class saved.', 'success', 5000);
  } catch (e) { /* reported */ }
}

async function deleteClass(id) {
  const n = (ctx().studentsByClass[id] || []).length;
  const ok = await confirmDialog(`Delete class <b>${esc(id)}</b>?${n ? ` It still has <b>${n}</b> student(s); their records are kept but will point to a class that no longer exists.` : ''}`, { danger: true, okLabel: 'Delete' });
  if (ok) { try { await removeDoc('classes', id); toast('Class deleted.', 'success'); } catch (e) { /* reported */ } }
}

/* ---------- Subjects ---------- */

/** Subjects offered to a grade, directly from Subject setup. */
function offeredSubjects(grade) {
  const g = Number(grade);
  if (!g) return [];
  return S.subjects.filter((sub) => subjectOfferedIn(sub, g)).sort(SORTERS.subjects);
}

const gradeClasses = (g) => S.classes.filter((cl) => Number(cl.Grade) === Number(g)).sort(SORTERS.classes);
/** Grades a subject is offered to, directly from Subject setup. */
const subjectGrades = (sub) => GRADES.filter((x) => subjectGradeState(sub, x) !== 'none');
/** True when a subject may be taken in this class: its grade and the class are both switched on in Subject setup. */
const classOffered = (sub, classId) => !sub || subjectOfferedIn(sub, gradeOfClass(classId), classId);
const subjectIsWholeGrade = (sub) => !!sub && (sub.Mode === 'whole' || (sub.Mode !== 'class' && sub.Mode !== 'block' && (sub.WholeGrade === true || WHOLE_GRADE_SUBJECTS.includes(sub.Name))));
/** How a subject is taught in a grade: 'class' (whole class), 'block' (subject block) or 'whole' (whole grade). */
const modeOf = (sub, grade) => subjectModeFor(sub, grade);
const MODE_LABEL = { class: 'Whole class', block: 'Subject block', whole: 'Whole grade' };
/** Where a subject stands in a grade: 'none', 'core', 'stream:<Name>', or 'choice'. */
function gradeState(sub, g) {
  return subjectGradeState(sub, g);
}
/** The subject fields that record a table of grade states (explicit GradeSetup plus synced legacy fields). */
function subjectFieldsFromStates(sub, states) {
  const GradeSetup = {};
  const OfferedGrades = [];
  const CoreOn = [], CoreOff = [];
  GRADES.forEach((g) => {
    const want = states[g] || 'none';
    GradeSetup[String(g)] = want;
    if (want !== 'none') OfferedGrades.push(g);
    const base = baseCoreStateFor(sub, g);
    if (want === 'core' && base !== 'core') CoreOn.push(g);
    else if ((want === 'choice' || want === 'none') && (base === 'core' || base.startsWith('stream:'))) CoreOff.push(g);
  });
  return { GradeSetup, OfferedGrades, OfferedSet: true, CoreOn, CoreOff };
}
/** A short unique ID for a new subject (people never see it; the app shows the name). */
function newSubjectId(name) {
  const words = String(name).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const base = (words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 4) : (words[0] || 'SUB').slice(0, 3));
  let id = base, i = 2;
  while (ctx().subjectById[id]) id = base + i++;
  return id;
}
function stateOptions(cur, grade) {
  const streamed = isStreamedGrade(grade);
  const list = [
    ['none', 'Not offered'],
    ['core', streamed ? 'Core (all)' : 'Core'],
    ...(streamed ? getStreamNames().map((s) => [`stream:${s}`, `Core (${s})`]) : []),
    ['choice', 'Optional']
  ];
  return list.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
}
const modeOptions = (cur) => [['', 'Automatic'], ['class', 'Whole class'], ['block', 'Subject block'], ['whole', 'Whole grade']]
  .map(([v, l]) => `<option value="${v}" ${v === (cur || '') ? 'selected' : ''}>${l}</option>`).join('');

function subjectsBuild() {
  const root = $('#view-subjects');
  const f = UI.f.subjects;
  root.innerHTML = `
    <div class="toolbar">
      <label class="lbl-inline" for="sj-grade">Grade</label>
      <select id="sj-grade" class="cell-input" aria-label="Grade"></select>
      <span class="muted" id="sj-summary"></span><span class="spacer"></span>
      <button class="btn admin-only" data-act="streams" id="sj-streams" hidden>Stream setup</button>
      <button class="btn admin-only" data-act="cleanup" id="sj-cleanup" hidden>Clean up enrolments</button>
      <button class="btn admin-only" data-act="manage" id="sj-manage"></button>
      <button class="btn btn-primary admin-only" data-act="addgrade" id="sj-addgrade" hidden>+ Add subject to grade</button>
      <button class="btn btn-primary admin-only" data-act="add" id="sj-add" hidden>+ New subject</button>
    </div>
    <p class="muted small" id="sj-help"></p>
    <div id="sj-pe"></div>
    <div class="save-bar" id="sj-bar" hidden><span><b>Unsaved changes.</b> Press Save changes to keep them.</span><span class="spacer"></span>
      <button type="button" class="btn" data-act="discard">Discard</button><button type="button" class="btn btn-primary" data-act="savesetup">Save changes</button></div>
    <div class="table-wrap" id="sj-table"></div>`;
  $('#sj-grade', root).addEventListener('change', (e) => { f.grade = e.target.value; f.manage = false; subjectsRefresh(); });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.classList.contains('asg-t')) sjSetTeacher(t.dataset.id, t.value);
    else if (t.classList.contains('asg-v')) msSetVenue(t.dataset.id, t.value);
    else if (t.closest('.sj-setup')) { UI.editing.subjects = true; $('#sj-bar', root).hidden = false; }
  });
  bindActions(root, {
    streams: () => openStreamSetup(),
    add: () => openSubjectEditor(null),
    addgrade: () => openAddToGrade(Number(f.grade)),
    edit: (t) => openSubjectEditor(t.dataset.id),
    del: (t) => deleteSubject(t.dataset.id),
    papers: (t) => openPapersEditor(t.dataset.id, Number(f.grade)),
    assign: (t) => openSubjectAssign(t.dataset.id, Number(f.grade)),
    stu: (t) => openEnrolModal(t.dataset.id),
    rm: (t) => msRemove(t.dataset.id),
    offgrade: (t) => sjRemoveFromGrade(t.dataset.id, Number(f.grade)),
    pickgrade: (t) => { f.grade = t.dataset.g; f.manage = false; subjectsRefresh(); },
    manage: () => { f.manage = !f.manage; endEdit('subjects'); },
    savesetup: () => sjSaveSetup(),
    cleanup: () => cleanUpEnrolments(),
    discard: () => endEdit('subjects'),
    addpe: async () => {
      try { await saveDoc('subjects', 'PE', { SubjectID: 'PE', Name: 'Physical Education', Groups: {}, ExamPapers: ['Paper 1'], ExamPapersByGrade: { '7': [], '8': [], '9': [], '10': [], '11': [] }, GradeSetup: { '7': 'choice', '8': 'choice', '9': 'choice', '10': 'choice', '11': 'choice' }, OfferedGrades: [7, 8, 9, 10, 11], OfferedSet: true, OfferedClasses: [], Mode: 'whole', WholeGrade: true, CoreOn: [], CoreOff: [] }); toast('Physical Education added for Grades 7 to 11.', 'success'); } catch (e) { /* reported */ }
    }
  });
}

/** Changes the teacher of one assignment straight from the Subjects list. */
async function sjSetTeacher(id, teacher) {
  const a = S.assignments.find((x) => x.id === id);
  if (!a || !teacher || a.TeacherCode === teacher) return;
  const data = { TeacherCode: teacher, SubjectID: a.SubjectID, Grade: a.Grade, Class: a.Class || '', Group: a.Group || '', Venue: a.Venue || '', Notes: a.Notes || '' };
  try {
    await runBatch([{ type: 'delete', col: COL.assignments, id: docId(a.id) }, { type: 'set', col: COL.assignments, id: assignmentDocId(data), data }]);
    logActivity('assignment.save', `Teacher of ${subjectName(a.SubjectID)} ${a.Class || 'group ' + a.Group} changed from ${a.TeacherCode} to ${teacher}`);
    toast('Teacher changed.', 'success', 1800);
  } catch (e) { /* reported */ }
  subjectsRefresh();
}

/** Takes a subject out of one grade (it stays in the other grades). */
async function sjRemoveFromGrade(subjectId, grade) {
  requireAdmin();
  const sub = ctx().subjectById[subjectId];
  if (!sub || !grade) return;
  const used = S.assignments.filter((a) => a.SubjectID === subjectId && (Number(a.Grade) === grade || gradeOfClass(normalizeClassId(a.Class, Object.keys(ctx().classById))) === grade)).length;
  const ok = await confirmDialog(`Take <b>${esc(sub.Name)}</b> out of Grade ${grade}?${used ? ` ${used} teacher assignment(s) of this grade stay until you remove them.` : ''} Students keep their enrolment.`, { okLabel: 'Take out' });
  if (!ok) return;
  const states = {};
  GRADES.forEach((g) => { states[g] = g === grade ? 'none' : gradeState(sub, g); });
  try { await runBatch([{ type: 'merge', col: COL.subjects, id: docId(subjectId), data: subjectFieldsFromStates(sub, states) }]); toast(`${sub.Name} is no longer offered to Grade ${grade}.`, 'success'); } catch (e) { /* reported */ }
}

/** Subject setup: one row per subject, how it is taught and what it is in every grade. */
function sjSetupHtml() {
  const counts = {};
  S.students.forEach((s) => Object.keys(s.EnrolledSubjects || {}).forEach((n) => { counts[n] = (counts[n] || 0) + 1; }));
  const rows = S.subjects.slice().sort(SORTERS.subjects).map((r) => {
    const cells = GRADES.map((g) => {
      const cur = gradeState(r, g);
      return `<td><select class="cell-input sj-gs" data-g="${g}" aria-label="${esc(r.Name)} Grade ${g}">${stateOptions(cur, g)}</select></td>`;
    }).join('');
    return `<tr data-sid="${esc(r.SubjectID)}"><td class="sticky-name"><b>${esc(r.Name)}</b>${r.OfferedClasses && r.OfferedClasses.length ? ' <span class="chip" title="Only some classes take this subject">some classes</span>' : ''}</td>
      <td><select class="cell-input sj-mode" aria-label="How ${esc(r.Name)} is taught">${modeOptions(r.Mode)}</select></td>${cells}
      <td class="num">${counts[r.Name] || 0}</td>
      <td class="actions"><button class="btn btn-sm" data-act="edit" data-id="${esc(r.SubjectID)}">Edit</button> <button class="btn btn-sm btn-danger-ghost" data-act="del" data-id="${esc(r.SubjectID)}">Delete</button></td></tr>`;
  }).join('');
  return `<table class="data sj-setup"><thead><tr><th class="sticky-name">Subject</th><th>How it is taught</th>${GRADES.map((g) => `<th>Grade ${g}</th>`).join('')}<th class="num">Students</th><th></th></tr></thead>
    <tbody>${rows || `<tr><td colspan="${GRADES.length + 4}" class="empty">No subjects yet.</td></tr>`}</tbody></table>`;
}

function subjectsRefresh() {
  const c = ctx();
  const f = UI.f.subjects;
  const g = Number(f.grade) || 0;
  fillSelect($('#sj-grade'), GRADES.map((x) => ({ value: String(x), label: `Grade ${x}` })), f.grade, 'Choose a grade');
  $('#sj-manage').textContent = f.manage ? 'Back to grade view' : 'Subject setup';
  $('#sj-add').hidden = !f.manage;
  $('#sj-cleanup').hidden = !f.manage;
  $('#sj-streams').hidden = !f.manage;
  $('#sj-addgrade').hidden = f.manage || !g;
  $('#sj-grade').disabled = f.manage;
  $('#sj-bar').hidden = !UI.editing.subjects;
  $('#sj-pe').innerHTML = isAdmin() && S.subjects.length && !S.subjects.some((x) => x.SubjectID === 'PE' || x.Name === 'Physical Education')
    ? '<div class="note">PE is not in the subject list. <button type="button" class="btn btn-sm btn-primary" data-act="addpe">Add PE</button></div>' : '';

  if (f.manage) {
    $('#sj-summary').textContent = `${S.subjects.length} subjects`;
    $('#sj-help').innerHTML = 'You control every subject here. Core applies consistently across student profiles, My Homeroom, auto-assign, and Audit. Use Stream setup to edit streams and choice tracks.';
    $('#sj-table').innerHTML = sjSetupHtml();
    return;
  }

  if (!g) {
    $('#sj-summary').textContent = '';
    $('#sj-help').textContent = '';
    $('#sj-table').innerHTML = `<div class="start-prompt"><h2>Choose a grade first</h2>
      <div class="grade-pills">${GRADES.map((x) => `<button type="button" class="btn btn-primary" data-act="pickgrade" data-g="${x}">Grade ${x}</button>`).join('')}</div></div>`;
    return;
  }

  const list = offeredSubjects(g);
  const classIds = Object.keys(c.classById);
  const nGrade = S.students.filter((s) => Number(s.Grade) === g);
  $('#sj-summary').textContent = `${list.length} subjects offered to Grade ${g}`;
  $('#sj-help').textContent = '';
  $('#sj-table').innerHTML = gridHtml({
    rows: list, key: (r) => r.SubjectID, editingId: null, empty: `No subjects are offered to Grade ${g}.`,
    cols: [
      { h: 'Subject', cell: (r) => `<b>${esc(r.Name)}</b>` },
      { h: 'Type', cell: (r) => { const st = gradeState(r, g); return `<span class="chip ${st === 'core' || st.startsWith('stream:') ? 'chip-core' : ''}">${esc(gradeStateLabel(st === 'none' ? 'choice' : st))}</span>`; } },
      { h: 'How taught', cell: (r) => esc(MODE_LABEL[modeOf(r, g)]) },
      {
        h: 'Teachers and venues', cell: (r) => {
          const mine = S.assignments.filter((a) => a.SubjectID === r.SubjectID && ((a.Class && !a.Group && gradeOfClass(normalizeClassId(a.Class, classIds)) === g) || (a.Group && Number(a.Grade) === g)));
          const label = (a) => (a.Group === WHOLE_GRADE_GROUP ? 'Whole grade' : a.Group ? 'Subject block' : normalizeClassId(a.Class, classIds));
          mine.sort((a, b) => (a.Group ? 1 : 0) - (b.Group ? 1 : 0) || natCompare(a.Class || a.Group, b.Class || b.Group));
          if (!mine.length) return '<span class="muted">not assigned</span>';
          return `<div class="asg-list">${mine.map((a) => isAdmin()
            ? `<div class="asg-row"><span class="chip">${esc(label(a))}</span>
                <select class="cell-input asg-t" data-id="${esc(a.id)}" aria-label="Teacher">${options(teacherOptions(), a.TeacherCode)}</select>
                <select class="cell-input asg-v" data-id="${esc(a.id)}" aria-label="Venue">${options(assignVenueOptions(a.Venue || ''), a.Venue || '', { blank: 'Default' })}</select>
                <button type="button" class="btn btn-sm" data-act="stu" data-id="${esc(a.id)}" title="Students">${assignmentStudentCount(a)}</button>
                <button type="button" class="btn btn-sm btn-danger-ghost" data-act="rm" data-id="${esc(a.id)}" aria-label="Remove">&times;</button></div>`
            : `<div class="asg-row"><span class="chip" title="${esc(teacherName(a.TeacherCode))}">${esc(label(a))} &rarr; ${esc(a.TeacherCode)}${a.Venue ? ' @ ' + esc(a.Venue) : ''}</span></div>`).join('')}</div>`;
        }
      },
      {
        h: 'Exam papers', cell: (r) => {
          const ps = papersFor(r, g);
          return (ps.length ? ps.map((p) => `<span class="chip chip-paper">${esc(p)}</span>`).join(' ') : '<span class="muted">no paper</span>')
            + ` <button class="btn btn-sm admin-only" data-act="papers" data-id="${esc(r.SubjectID)}">Papers</button>`;
        }
      },
      { h: 'Students', cls: 'num', cell: (r) => nGrade.filter((s) => (s.EnrolledSubjects || {})[r.Name] !== undefined).length }
    ],
    actions: (r) => `<button class="btn btn-sm btn-primary" data-act="assign" data-id="${esc(r.SubjectID)}">Assign teacher</button>
      <button class="btn btn-sm btn-danger-ghost" data-act="offgrade" data-id="${esc(r.SubjectID)}" title="Stop offering this subject to Grade ${g}">Take out</button>`
  });
}

/** Takes every student out of the subjects that are not offered to their grade or class. */
async function cleanUpEnrolments() {
  requireAdmin();
  const c = ctx();
  const ops = [];
  let entries = 0;
  S.students.forEach((st) => {
    const ev = c.evals[st.StudentID];
    if (!ev || !ev.notOffered.length) return;
    const e = { ...(st.EnrolledSubjects || {}) };
    ev.notOffered.forEach((n) => { delete e[n]; entries++; });
    ops.push({ type: 'merge', col: COL.students, id: docId(st.StudentID), data: { EnrolledSubjects: e } });
  });
  if (!ops.length) { toast('Every enrolment matches what is offered. Nothing to clean up.', 'info', 4000); return; }
  const ok = await confirmDialog(`${ops.length} student(s) are in subjects that are not offered to their grade or class (${entries} enrolment${entries === 1 ? '' : 's'}). Remove those enrolments?`, { okLabel: 'Remove them', danger: true, title: 'Clean up enrolments' });
  if (!ok) return;
  try {
    await runBatch(ops);
    logActivity('subjects.cleanup', `Removed ${entries} enrolment(s) in subjects not offered, for ${ops.length} student(s)`);
    toast(`Removed ${entries} enrolment(s) for ${ops.length} student(s).`, 'success');
  } catch (e) { /* reported */ }
}

async function sjSaveSetup() {
  requireAdmin();
  const c = ctx();
  const ops = [];
  $$('#sj-table tr[data-sid]').forEach((tr) => {
    const sub = c.subjectById[tr.dataset.sid];
    if (!sub) return;
    const mode = $('.sj-mode', tr).value;
    const states = {};
    $$('.sj-gs', tr).forEach((sel) => { states[sel.dataset.g] = sel.value; });
    const changed = (sub.Mode || '') !== mode || !sub.GradeSetup || GRADES.some((g) => gradeState(sub, g) !== states[g]);
    if (!changed) return;
    ops.push({ type: 'merge', col: COL.subjects, id: docId(sub.SubjectID), data: { ...subjectFieldsFromStates(sub, states), Mode: mode, WholeGrade: mode === 'whole' || (mode === '' && WHOLE_GRADE_SUBJECTS.includes(sub.Name)) } });
  });
  if (!ops.length) { toast('Nothing was changed.', 'info', 1800); endEdit('subjects'); return; }
  try {
    await runBatch(ops);
    logActivity('subjects.setup', `Subject setup saved for ${ops.length} subject(s)`);
    toast(`Saved ${ops.length} subject${ops.length === 1 ? '' : 's'}.`, 'success');
    endEdit('subjects');
  } catch (e) { /* reported */ }
}

/** Add subjects to one grade from a table: each subject not yet offered, with Core or Optional. */
function openAddToGrade(grade) {
  requireAdmin();
  if (!grade) { toast('Choose a grade first.', 'error'); return null; }
  const rest = S.subjects.filter((x) => gradeState(x, grade) === 'none').sort(SORTERS.subjects);
  if (!rest.length) { toast(`Every subject is already offered to Grade ${grade}. Use New subject in Subject setup to create another.`, 'info', 5000); return null; }
  const streamed = isStreamedGrade(grade);
  const addOpts = [
    ['', 'Do not add'],
    ['core', streamed ? 'Core (all)' : 'Core'],
    ...(streamed ? getStreamNames().map((s) => [`stream:${s}`, `Core (${s})`]) : []),
    ['choice', 'Optional']
  ].map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  const m = openModal({
    title: `Add subjects to Grade ${grade}`,
    body: `<p class="muted small">Choose Core or Optional for each subject you want to add. Leave a row on "Do not add" to skip it.</p>
      <div class="table-wrap"><table class="data"><thead><tr><th>Subject</th><th>How it is taught</th><th>Add as</th></tr></thead><tbody>${rest.map((r) => `<tr data-sid="${esc(r.SubjectID)}"><td><b>${esc(r.Name)}</b></td><td>${esc(MODE_LABEL[modeOf(r, grade)])}</td>
        <td><select class="cell-input ag-s" aria-label="Add ${esc(r.Name)}">${addOpts}</select></td></tr>`).join('')}</tbody></table></div>`,
    wide: true,
    footer: [{ label: 'Cancel' }, {
      label: 'Add', kind: 'primary',
      onClick: async () => {
        const ops = [];
        $$('tr[data-sid]', m.el).forEach((tr) => {
          const v = $('.ag-s', tr).value;
          if (!v) return;
          const sub = ctx().subjectById[tr.dataset.sid];
          const states = {};
          GRADES.forEach((g) => { states[g] = g === grade ? v : gradeState(sub, g); });
          ops.push({ type: 'merge', col: COL.subjects, id: docId(sub.SubjectID), data: subjectFieldsFromStates(sub, states) });
        });
        if (!ops.length) { toast('Choose Core or Optional for at least one subject.', 'error'); return false; }
        await runBatch(ops);
        toast(`${ops.length} subject${ops.length === 1 ? '' : 's'} added to Grade ${grade}.`, 'success');
      }
    }]
  });
  return m;
}

/**
 * Assign a subject of ONE grade to a teacher: either to whole classes (the default) or, when a subject has
 * no class, to the grade with a group code (and an optional venue).
 */
function openSubjectAssign(subjectId, grade) {
  requireAdmin();
  const c = ctx();
  const sub = c.subjectById[subjectId];
  grade = Number(grade);
  if (!sub) return null;
  if (!grade) { toast('Choose a grade first.', 'error'); return null; }
  const classIds = Object.keys(c.classById);
  const gClasses = gradeClasses(grade);
  const inGrade = (a) => Number(a.Grade) === grade || gradeOfClass(normalizeClassId(a.Class, classIds)) === grade;
  const classAssigns = () => S.assignments.filter((a) => a.SubjectID === subjectId && !a.Group && a.Class && inGrade(a));
  const groupAssigns = () => S.assignments.filter((a) => a.SubjectID === subjectId && a.Group && Number(a.Grade) === grade);
  const teacherSel = `<select id="sa-teacher" class="cell-input">${options(teacherOptions(), '', { blank: 'Choose a teacher' })}</select>`;
  const classBoxes = gClasses.filter((cl) => classOffered(sub, cl.ClassID)).map((cl) => {
    const cur = classAssigns().find((a) => normalizeClassId(a.Class, classIds) === cl.ClassID);
    const n = (c.studentsByClass[cl.ClassID] || []).length;
    return `<div class="sa-clsrow"><label class="check"><input type="checkbox" data-cls="${esc(cl.ClassID)}"> <b>${esc(cl.ClassID)}</b> <small class="muted">${n} students${cur ? ' - now ' + esc(cur.TeacherCode) : ''}</small></label><select class="cell-input sa-ct" data-ct="${esc(cl.ClassID)}" aria-label="Teacher for ${esc(cl.ClassID)}">${options(teacherOptions(), '', { blank: 'Same' })}</select></div>`;
  }).join('') || `<span class="muted">There are no Grade ${grade} classes yet.</span>`;
  const current = () => {
    const rows = classAssigns().sort((a, b) => natCompare(a.Class, b.Class)).map((a) => {
      const cid = normalizeClassId(a.Class, classIds);
      const enrolled = (c.studentsByClass[cid] || []).filter((x) => (x.EnrolledSubjects || {})[sub.Name] !== undefined).length;
      return `<tr><td><b>${esc(cid)}</b></td><td>Whole class</td><td>${esc(a.TeacherCode)} <small class="muted">${esc(teacherName(a.TeacherCode))}</small></td><td>${esc(a.Venue || cid)}</td><td class="num">${enrolled} / ${(c.studentsByClass[cid] || []).length}</td>
        <td class="actions"><button type="button" class="btn btn-sm btn-danger-ghost" data-rm="${esc(a.id)}">Remove</button></td></tr>`;
    }).concat(groupAssigns().sort((a, b) => natCompare(a.Group, b.Group)).map((a) =>
      `<tr><td>Grade ${esc(a.Grade)}</td><td>${a.Group === WHOLE_GRADE_GROUP ? 'Whole grade' : 'Subject block'}</td><td>${esc(a.TeacherCode)} <small class="muted">${esc(teacherName(a.TeacherCode))}</small></td><td>${esc(a.Venue || '-')}</td><td class="num">${assignmentStudentCount(a)}</td>
        <td class="actions"><button type="button" class="btn btn-sm btn-danger-ghost" data-rm="${esc(a.id)}">Remove</button></td></tr>`));
    return rows.join('') || '<tr><td colspan="6" class="empty">Nothing assigned yet.</td></tr>';
  };
  const m = openModal({
    title: `Assign ${sub.Name} - Grade ${grade}`, wide: true,
    body: `
      <h3>Current assignments (Grade ${grade})</h3>
      <table class="data"><thead><tr><th>Class / grade</th><th>Type</th><th>Teacher</th><th>Venue</th><th class="num">Enrolled</th><th></th></tr></thead><tbody id="sa-current">${current()}</tbody></table>
      <h3>New assignment</h3>
      ${(() => { const md = modeOf(sub, grade); return `<div class="seg"><span class="lbl">How it is taught</span> <span class="chip">${esc(MODE_LABEL[md])}</span><input type="radio" name="sa-mode" value="${md === 'block' ? 'group' : md}" checked hidden></div>`; })()}
      <div class="form-grid">
        <div class="full" id="sa-class-box"><span class="lbl">Grade ${grade} classes</span><div class="check-grid check-wrap">${classBoxes}</div>
          <label class="check"><input type="checkbox" id="sa-enrol" checked> Also enrol every student of the selected classes in ${esc(sub.Name)}; Intensive English exclusions are respected</label></div>
        <div id="sa-grade-box" hidden><span class="lbl">Grade</span><div class="grade-fixed">Grade ${grade}</div></div>
        <div class="full" id="sa-group-box" hidden><span class="lbl">Teachers and venues of the blocks</span><div id="sa-group-rows"></div><button type="button" class="btn btn-sm" id="sa-group-add">+ Add another teacher</button></div>
        <div id="sa-teacher-box"><label class="lbl" for="sa-teacher">Teacher</label>${teacherSel}</div>
        <div id="sa-venue-box"><label class="lbl" for="sa-venue">Venue (optional)</label><select id="sa-venue" class="cell-input">${options(assignVenueOptions(''), '', { blank: 'Default (the class room)' })}</select></div>
        <div class="full"><label class="lbl" for="sa-notes">Notes</label><input id="sa-notes" class="cell-input" placeholder="optional"></div>
        <div class="full note" id="sa-hint"></div>
      </div>`,
    footer: [
      { label: 'Close' },
      {
        label: 'Assign', kind: 'primary',
        onClick: async () => {
          const mode = $('input[name="sa-mode"]:checked', m.el).value;
          const teacher = $('#sa-teacher', m.el).value;
          const venue = $('#sa-venue', m.el).value;
          const notes = $('#sa-notes', m.el).value.trim();
          const ops = [];
          if (mode === 'class') {
            const picked = $$('[data-cls]:checked', m.el).map((i) => i.dataset.cls);
            if (!picked.length) { toast('Tick at least one class.', 'error'); return false; }
            const tOf = (cid) => $(`.sa-ct[data-ct="${cid}"]`, m.el).value || teacher;
            if (picked.some((cid) => !tOf(cid))) { toast('Choose a teacher.', 'error'); return false; }
            const enrol = $('#sa-enrol', m.el).checked;
            let enrolled = 0, skipped = 0;
            picked.forEach((cid) => {
              classAssigns().filter((a) => normalizeClassId(a.Class, classIds) === cid).forEach((a) => ops.push({ type: 'delete', col: COL.assignments, id: docId(a.id) }));
              const data = { TeacherCode: tOf(cid), SubjectID: subjectId, Grade: grade, Class: cid, Group: '', Venue: venue, Notes: notes };
              ops.push({ type: 'set', col: COL.assignments, id: assignmentDocId(data), data });
              if (!enrol) return;
              (c.studentsByClass[cid] || []).forEach((st) => {
                if ((st.EnrolledSubjects || {})[sub.Name] !== undefined) return;
                if (st.IntensiveEnglish && Number(st.Grade) <= 9 && IE_REMOVED.includes(sub.Name)) { skipped++; return; }
                if (trackSibling(st, sub.Name) || !classOffered(sub, st.Class)) return;
                ops.push({ type: 'merge', col: COL.students, id: docId(st.StudentID), data: { EnrolledSubjects: { ...(st.EnrolledSubjects || {}), [sub.Name]: defaultGroupFor(sub) } } });
                enrolled++;
              });
            });
            await runBatch(ops);
            toast(`${sub.Name} assigned to ${picked.length} class(es) for ${uniq(picked.map(tOf)).join(', ')}.${enrol ? ` ${enrolled} student(s) newly enrolled${skipped ? `, ${skipped} Intensive English student(s) skipped` : ''}.` : ''}`, 'success', 6000);
            return true;
          }
          if (mode === 'whole') {
            if (!teacher) { toast('Choose a teacher.', 'error'); return false; }
            const wd = { TeacherCode: teacher, SubjectID: subjectId, Grade: grade, Class: '', Group: WHOLE_GRADE_GROUP, Venue: venue, Notes: notes };
            await runBatch([{ type: 'set', col: COL.assignments, id: assignmentDocId(wd), data: wd }]);
            toast(`${sub.Name} assigned to the whole of Grade ${grade} for ${teacher}.`, 'success');
            return true;
          }
          const rows = $$('.sa-grow', m.el).map((r) => ({ teacher: $('.sa-gt', r).value, venue: $('.sa-gv', r).value })).filter((r) => r.teacher || r.venue);
          if (!rows.length) { toast('Choose a teacher and a venue.', 'error'); return false; }
          if (rows.some((r) => !r.teacher)) { toast('Choose a teacher on every row.', 'error'); return false; }
          if (rows.some((r) => !r.venue)) { toast('A subject block always needs a venue.', 'error'); return false; }
          if (uniq(rows.map((r) => r.teacher)).length !== rows.length) { toast('Each teacher can be added once per block list.', 'error'); return false; }
          rows.forEach((r) => { r.group = String(r.teacher).toUpperCase(); });
          const taken = gClasses.map((cl) => cl.ClassID).filter((cid) => classAssigns().some((a) => normalizeClassId(a.Class, classIds) === cid));
          if (gClasses.length && taken.length === gClasses.length) {
            toast(`Every Grade ${grade} class already has ${sub.Name}. Remove one first.`, 'error', 7000);
            return false;
          }
          if (taken.length) {
            const go = await confirmDialog(`${taken.join(', ')} already have ${esc(sub.Name)} assigned as a whole class and keep their class teacher. This block will apply only to students in the other Grade ${grade} classes. Continue?`, { okLabel: 'Assign block' });
            if (!go) return false;
          }
          await runBatch(rows.map((r) => { const data = { TeacherCode: r.teacher, SubjectID: subjectId, Grade: grade, Class: '', Group: r.group, Venue: r.venue, Notes: notes }; return { type: 'set', col: COL.assignments, id: assignmentDocId(data), data }; }));
          toast(`${rows.length} block(s) of ${sub.Name} assigned.`, 'success');
          return true;
        }
      }
    ],
    onOpen: (api) => {
      const root = api.el;
      const hint = () => {
        const mode = $('input[name="sa-mode"]:checked', root).value;
        $('#sa-class-box', root).hidden = mode !== 'class';
        $('#sa-grade-box', root).hidden = mode === 'class';
        $('#sa-group-box', root).hidden = mode !== 'group';
        $('#sa-teacher-box', root).hidden = mode === 'group';
        $('#sa-venue-box', root).hidden = mode === 'group';
        if (mode === 'whole') { $('#sa-hint', root).textContent = `${sub.Name} is taught to every class of Grade ${grade} together (the timetable shows all the classes). Choose the teacher and venue. It is a timetable item only: students are not enrolled in it and it does not change the curriculum checks.`; return; }
        if (mode === 'class') { $('#sa-hint', root).textContent = 'Whole-class assignment is the default. The teacher you choose teaches every student of the ticked classes, replacing any teacher already assigned to that class for this subject. The venue defaults to the class room.'; return; }
        const taken = gClasses.filter((cl) => classAssigns().some((a) => normalizeClassId(a.Class, classIds) === cl.ClassID)).map((cl) => cl.ClassID);
        $('#sa-hint', root).textContent = taken.length
          ? `Grade ${grade}: ${taken.join(', ')} already have a whole-class teacher and keep it. A subject block only applies to students in the other classes. Add each teacher of the block with the venue they teach in. Then tick the block for each student under My subjects or the student's Subjects.`
          : `Use a subject block when the students of ${sub.Name} come from different classes. Add each teacher of the block with the venue they teach in (a venue is always needed).`;
      };
      const groupRow = () => `<div class="kv-row sa-grow"><select class="cell-input sa-gt" aria-label="Teacher">${options(teacherOptions(), '', { blank: 'Choose a teacher' })}</select><select class="cell-input sa-gv" aria-label="Venue">${options(assignVenueOptions(''), '', { blank: 'Choose a venue' })}</select><button type="button" class="icon-btn" data-grm aria-label="Remove row">&times;</button></div>`;
      $('#sa-group-rows', root).innerHTML = groupRow();
      $('#sa-group-add', root).addEventListener('click', () => $('#sa-group-rows', root).insertAdjacentHTML('beforeend', groupRow()));
      root.addEventListener('click', (ev) => { const x = ev.target.closest('[data-grm]'); if (x && $$('.sa-grow', root).length > 1) x.closest('.sa-grow').remove(); });
      root.addEventListener('change', hint);
      hint();
      root.addEventListener('click', async (ev) => {
        const b = ev.target.closest('[data-rm]');
        if (!b) return;
        const a = S.assignments.find((x) => x.id === b.dataset.rm);
        if (!a) return;
        const ok = await confirmDialog(`Remove ${esc(a.TeacherCode)} from ${esc(sub.Name)} ${esc(a.Class || 'group ' + a.Group)}? Students stay enrolled.`, { danger: true, okLabel: 'Remove' });
        if (!ok) return;
        try { await removeDoc('assignments', a.id); toast('Assignment removed.', 'success'); setTimeout(() => { if ($('#sa-current', root)) $('#sa-current', root).innerHTML = current(); hint(); }, 80); } catch (e) { /* reported */ }
      });
    }
  });
  return m;
}

/**
 * Exam papers of one subject in one grade. Every subject starts with ONE paper (Paper 1; Quran, Iqra', Tahfiz and PE start with none).
 * You can rename a paper, add papers, or remove them all (including that first paper) for a subject with no exam.
 */
function openPapersEditor(subjectId, grade, onSaved, addOne = false) {
  requireAdmin();
  const sub = ctx().subjectById[subjectId];
  if (!sub || !grade) return null;
  const start = papersFor(sub, grade);
  const row = (name) => `<div class="kv-row" data-orig="${esc(name)}"><input class="cell-input p-name" value="${esc(name)}" aria-label="Paper name"><button type="button" class="icon-btn" data-rm aria-label="Remove paper">&times;</button></div>`;
  const m = openModal({
    title: `Exam papers - ${sub.Name}, Grade ${grade}`,
    body: `<div id="pp-list">${start.map(row).join('')}</div>
      <p class="muted small" id="pp-none" ${start.length ? 'hidden' : ''}>No exam paper. ${esc(sub.Name)} will not appear in the exam scheduler for Grade ${grade}.</p>
      <button type="button" class="btn btn-sm" id="pp-add">+ Add paper</button>`,
    footer: [
      { label: 'Cancel' },
      {
        label: 'Save papers', kind: 'primary',
        onClick: async () => {
          const rows = $$('#pp-list .kv-row', m.el);
          const names = uniq(rows.map((r) => $('.p-name', r).value.trim()).filter(Boolean));
          const by = { ...(sub.ExamPapersByGrade || {}) };
          const dflt = hasNoPaper(sub) ? [] : ['Paper 1'];
          if (JSON.stringify(names) === JSON.stringify(dflt)) delete by[String(grade)]; else by[String(grade)] = names;
          const ops = [{ type: 'merge', col: COL.subjects, id: docId(subjectId), data: { ExamPapersByGrade: by } }];
          let renamed = 0;
          rows.forEach((r) => {
            const old = r.dataset.orig, now = $('.p-name', r).value.trim();
            if (old && now && old !== now) {
              S.exams.filter((e) => e.SubjectID === subjectId && Number(e.Grade) === Number(grade) && e.PaperName === old)
                .forEach((e) => { ops.push({ type: 'merge', col: COL.exams, id: docId(e.ExamID), data: { PaperName: now } }); renamed++; });
            }
          });
          const dropped = S.exams.filter((e) => e.SubjectID === subjectId && Number(e.Grade) === Number(grade) && e.PaperName && !names.includes(e.PaperName) && !rows.some((r) => r.dataset.orig === e.PaperName && $('.p-name', r).value.trim())).length;
          await runBatch(ops);
          toast(`Papers saved for ${sub.Name}, Grade ${grade}${renamed ? `; renamed on ${renamed} scheduled exam(s)` : ''}${dropped ? `; ${dropped} scheduled exam(s) still use a removed paper, delete them in Exams if needed` : ''}.`, 'success', dropped ? 7000 : 3500);
          if (onSaved) onSaved(names);
        }
      }
    ]
  });
  const sync = () => { $('#pp-none', m.el).hidden = $$('#pp-list .kv-row', m.el).length > 0; };
  $('#pp-add', m.el).addEventListener('click', () => {
    const have = $$('#pp-list .p-name', m.el).map((i) => i.value.trim());
    let n = have.length + 1;
    while (have.includes(`Paper ${n}`)) n++;
    $('#pp-list', m.el).insertAdjacentHTML('beforeend', row(`Paper ${n}`).replace(/data-orig="[^"]*"/, 'data-orig=""'));
    sync();
  });
  m.el.addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) { b.closest('.kv-row').remove(); sync(); } });
  if (addOne) { $('#pp-add', m.el).click(); const ins = $$('#pp-list .p-name', m.el); const last = ins[ins.length - 1]; if (last) { last.focus(); last.select(); } }
  return m;
}

/** Add or edit a subject: name, how it is taught, what it is in each grade (a table), and which classes take it. */
function openSubjectEditor(id) {
  requireAdmin();
  const c = ctx();
  const isNew = !id;
  const sub = isNew ? { SubjectID: '', Name: '', Groups: {}, ExamPapers: ['Paper 1'] } : stripMeta(c.subjectById[id]);
  const cur = (g) => (isNew ? 'none' : gradeState(sub, g));
  const m = openModal({
    title: isNew ? 'New subject' : `Edit ${sub.Name}`,
    wide: true,
    body: `
      <div class="form-grid">
        <div><label class="lbl" for="sj-name">Subject name</label><input id="sj-name" class="cell-input" value="${esc(sub.Name)}" placeholder="e.g. Physics"></div>
        <div><label class="lbl" for="sj-mode">How it is taught</label><select id="sj-mode" class="cell-input">${modeOptions(sub.Mode)}</select></div>
        <div class="full"><span class="lbl">Grades</span>
          <table class="data sj-gtable"><thead><tr><th>Grade</th><th>This subject is</th></tr></thead><tbody>${GRADES.map((g) => `<tr><td>Grade ${g}</td><td><select class="cell-input" data-gs="${g}" aria-label="Grade ${g}">${stateOptions(cur(g), g)}</select></td></tr>`).join('')}</tbody></table>
          <p class="muted small">Core: every student of the grade takes it. Optional: a choice or an extra. Whole class: teachers get whole classes. Subject block: teachers pick students from the grade by class. Whole grade: timetable only (for example PE).</p></div>
        <div class="full"><span class="lbl">Classes that take it</span>
          <div id="sj-classes" class="sj-classes"></div></div>
        <p class="full muted small">Exam papers are set per grade: Subjects, choose a grade, then Papers. You can remove the default paper too.</p>
      </div>`,
    footer: [
      { label: 'Cancel' },
      {
        label: isNew ? 'Add subject' : 'Save subject', kind: 'primary',
        onClick: async () => {
          const name = $('#sj-name', m.el).value.trim();
          if (!name) { toast('The subject name is required.', 'error'); return false; }
          if (isNew && c.subjectByName[name]) { toast('A subject with that name already exists.', 'error'); return false; }
          if (!isNew && name !== sub.Name && c.subjectByName[name]) { toast('Another subject already uses that name.', 'error'); return false; }
          const states = {};
          $$('[data-gs]', m.el).forEach((sel) => { states[sel.dataset.gs] = sel.value; });
          if (GRADES.every((g) => states[g] === 'none')) { toast('Offer the subject to at least one grade.', 'error'); return false; }
          const mode = $('#sj-mode', m.el).value;
          const offered = GRADES.filter((g) => states[g] !== 'none');
          const everyClass = offered.flatMap((g) => gradeClasses(g).map((cl) => cl.ClassID));
          const tickedClasses = $$('[data-sc]:checked', m.el).map((i) => i.dataset.sc);
          const OfferedClasses = everyClass.length && everyClass.every((cid) => tickedClasses.includes(cid)) ? [] : tickedClasses.filter((cid) => everyClass.includes(cid));
          const sid = isNew ? newSubjectId(name) : sub.SubjectID;
          const ref = isNew ? { ...sub, Name: name } : sub;   // the built-in curriculum looks at the NAME
          const data = { SubjectID: sid, Name: name, Groups: sub.Groups || {}, ExamPapers: sub.ExamPapers && sub.ExamPapers.length ? sub.ExamPapers : ['Paper 1'], ExamPapersByGrade: sub.ExamPapersByGrade || {}, OfferedClasses, Mode: mode, WholeGrade: mode === 'whole' || (mode === '' && WHOLE_GRADE_SUBJECTS.includes(name)), ...subjectFieldsFromStates(ref, states) };
          const ops = [{ type: 'set', col: COL.subjects, id: docId(sid), data }];
          let migrated = 0;
          if (!isNew && name !== sub.Name) {
            S.students.forEach((s) => {
              if (s.EnrolledSubjects && s.EnrolledSubjects[sub.Name] !== undefined) {
                const e = { ...s.EnrolledSubjects }; e[name] = e[sub.Name]; delete e[sub.Name];
                ops.push({ type: 'merge', col: COL.students, id: docId(s.StudentID), data: { EnrolledSubjects: e } }); migrated++;
              }
            });
          }
          await runBatch(ops);
          toast(`Subject saved${migrated ? `; renamed in ${migrated} student enrolment(s)` : ''}.`, 'success');
        }
      }
    ]
  });
  const classBoxes = () => {
    const gs = $$('[data-gs]', m.el).filter((x) => x.value !== 'none').map((x) => Number(x.dataset.gs));
    const had = new Set($$('[data-sc]:checked', m.el).map((i) => i.dataset.sc));
    const before = new Set($$('[data-sc]', m.el).map((i) => i.dataset.sc));
    const first = !$('[data-sc]', m.el);
    const restricted = Array.isArray(sub.OfferedClasses) && sub.OfferedClasses.length;
    $('#sj-classes', m.el).innerHTML = gs.length ? gs.map((g) => `<div class="sj-class-row"><b>Grade ${g}</b> ${gradeClasses(g).map((cl) => {
      const on = first ? (!restricted || sub.OfferedClasses.includes(cl.ClassID)) : (!before.has(cl.ClassID) || had.has(cl.ClassID));
      return `<label class="check"><input type="checkbox" data-sc="${esc(cl.ClassID)}" ${on ? 'checked' : ''}> ${esc(cl.ClassID)}</label>`;
    }).join('') || '<span class="muted small">no classes yet</span>'}</div>`).join('') : '<span class="muted small">Offer the subject to a grade first.</span>';
  };
  $('.sj-gtable', m.el).addEventListener('change', classBoxes);
  classBoxes();
  return m;
}

async function deleteSubject(id) {
  const sub = ctx().subjectById[id];
  if (!sub) return;
  const enrolled = S.students.filter((s) => (s.EnrolledSubjects || {})[sub.Name] !== undefined);
  const used = S.assignments.filter((a) => a.SubjectID === id).length + S.exams.filter((e) => e.SubjectID === id).length;
  const ok = await confirmDialog(`Delete subject <b>${esc(sub.Name)}</b>?${enrolled.length ? ` It will also be removed from <b>${enrolled.length}</b> student enrolment(s).` : ''}${used ? ` ${used} teaching assignment(s)/exam(s) still reference it.` : ''}`, { danger: true, okLabel: 'Delete' });
  if (!ok) return;
  try {
    const ops = [{ type: 'delete', col: COL.subjects, id: docId(id) }];
    enrolled.forEach((s) => { const e = { ...s.EnrolledSubjects }; delete e[sub.Name]; ops.push({ type: 'merge', col: COL.students, id: docId(s.StudentID), data: { EnrolledSubjects: e } }); });
    await runBatch(ops);
    toast('Subject deleted.', 'success');
  } catch (e) { /* reported */ }
}

/** Stream setup: choose which grades use streams, edit/add/remove streams, and configure choice tracks (pick 1 each). */
function openStreamSetup() {
  requireAdmin();
  const cfg = getCurriculumConfig();
  const draft = {
    StreamGrades: cfg.StreamGrades.slice(),
    Streams: cfg.Streams.map((s) => ({ name: s.name, orig: s.name, slots: (s.slots || []).map((sl) => ({ id: sl.id, label: sl.label, options: (sl.options || []).slice() })) })),
    LowerSlots: (cfg.LowerSlots || []).map((sl) => ({ id: sl.id, label: sl.label, options: (sl.options || []).slice() }))
  };
  const allSubjectNames = () => S.subjects.slice().sort(SORTERS.subjects).map((s) => s.Name);

  const slotHtml = (sl, scope, idx) => {
    const subs = allSubjectNames();
    const chosen = (sl.options || []).filter((n) => subs.includes(n));
    const summary = chosen.length ? `${chosen.length} selected: ${chosen.join(', ')}` : 'No subjects selected';
    return `<div class="ss-slot" data-scope="${esc(scope)}" data-sidx="${idx}">
      <div class="ss-slot-head">
        <input class="cell-input ss-slot-label" value="${esc(sl.label)}" placeholder="Track name (e.g. Elective)" aria-label="Track name">
        <button type="button" class="btn btn-sm btn-danger-ghost" data-ss="rmslot" title="Remove track">&times;</button>
      </div>
      <details class="ss-picker"><summary class="small muted">${esc(summary)}</summary>
        <div class="ss-checks">${subs.map((n) => `<label class="check"><input type="checkbox" class="ss-opt" value="${esc(n)}" ${chosen.includes(n) ? 'checked' : ''}> ${esc(n)}</label>`).join('') || '<span class="muted small">No subjects yet.</span>'}</div>
      </details>
    </div>`;
  };

  let root = null;
  const render = () => {
    const gradesHtml = GRADES.map((g) => `<label class="check"><input type="checkbox" class="ss-grade" value="${g}" ${draft.StreamGrades.includes(g) ? 'checked' : ''}> Grade ${g}</label>`).join('');
    const streamsHtml = draft.Streams.map((st, i) => `<div class="ss-card" data-st="${i}">
      <div class="ss-card-head">
        <input class="cell-input ss-st-name" value="${esc(st.name)}" placeholder="Stream name (e.g. Science)" aria-label="Stream name">
        <button type="button" class="btn btn-sm btn-danger-ghost" data-ss="rmstream" data-st="${i}">Remove</button>
      </div>
      <div class="ss-slots">${st.slots.map((sl, j) => slotHtml(sl, `st:${i}`, j)).join('') || '<p class="muted small">No choice tracks (only Core subjects).</p>'}</div>
      <button type="button" class="btn btn-sm" data-ss="addslot" data-scope="st:${i}">+ Add choice track</button>
    </div>`).join('');
    const lowerHtml = `<div class="ss-card">
      <div class="ss-slots">${draft.LowerSlots.map((sl, j) => slotHtml(sl, 'lower', j)).join('') || '<p class="muted small">No choice tracks.</p>'}</div>
      <button type="button" class="btn btn-sm" data-ss="addslot" data-scope="lower">+ Add choice track</button>
    </div>`;
    $('#ss-body', root).innerHTML = `
      <div class="ss-sec">
        <span class="lbl">Grades that use streams</span>
        <div class="ss-grades">${gradesHtml}</div>
        <p class="muted small">Unchecked grades do not use streams (Lower). Core subjects for each grade and stream are set in Subject setup.</p>
      </div>
      <div class="ss-sec">
        <div class="ss-sec-head"><span class="lbl">Streams</span><button type="button" class="btn btn-sm" data-ss="addstream">+ Add stream</button></div>
        <div class="ss-streams">${streamsHtml || '<p class="muted small">No streams yet.</p>'}</div>
      </div>
      <div class="ss-sec">
        <span class="lbl">Non-streamed grades (Lower) &mdash; choice tracks</span>
        ${lowerHtml}
      </div>`;
  };

  const syncFromDom = () => {
    draft.StreamGrades = $$('.ss-grade:checked', root).map((i) => Number(i.value)).sort((a, b) => a - b);
    $$('.ss-card[data-st]', root).forEach((card) => {
      const i = Number(card.dataset.st);
      if (!draft.Streams[i]) return;
      draft.Streams[i].name = $('.ss-st-name', card).value.trim();
      draft.Streams[i].slots = $$('.ss-slot', card).map((el, j) => ({
        id: (draft.Streams[i].slots[j] && draft.Streams[i].slots[j].id) || '',
        label: $('.ss-slot-label', el).value.trim(),
        options: $$('.ss-opt:checked', el).map((c) => c.value)
      }));
    });
    draft.LowerSlots = $$('.ss-slot[data-scope="lower"]', root).map((el, j) => ({
      id: (draft.LowerSlots[j] && draft.LowerSlots[j].id) || '',
      label: $('.ss-slot-label', el).value.trim(),
      options: $$('.ss-opt:checked', el).map((c) => c.value)
    }));
  };

  const m = openModal({
    title: 'Stream setup',
    wide: true,
    body: '<div id="ss-body"></div>',
    footer: [
      {
        label: 'Reset to default',
        onClick: () => {
          const def = JSON.parse(JSON.stringify(DEFAULT_CURRICULUM));
          draft.StreamGrades = def.StreamGrades;
          draft.Streams = def.Streams.map((s) => ({ name: s.name, orig: s.name, slots: s.slots }));
          draft.LowerSlots = def.LowerSlots;
          render();
          return false;
        }
      },
      { label: 'Cancel' },
      {
        label: 'Save stream setup', kind: 'primary',
        onClick: async () => {
          syncFromDom();
          if (draft.StreamGrades.length && !draft.Streams.length) { toast('Add at least one stream, or uncheck all streamed grades.', 'error'); return false; }
          const seen = new Set();
          for (const st of draft.Streams) {
            if (!st.name) { toast('Every stream must have a name.', 'error'); return false; }
            if (seen.has(st.name.toLowerCase())) { toast(`Duplicate stream name: ${st.name}.`, 'error'); return false; }
            seen.add(st.name.toLowerCase());
          }
          const cleanSlot = (sl, i) => ({
            id: sl.id || sl.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `slot_${i + 1}`,
            label: sl.label || `Track ${i + 1}`,
            options: sl.options
          });
          const out = {
            StreamGrades: draft.StreamGrades,
            Streams: draft.Streams.map((st) => ({ name: st.name, slots: st.slots.filter((sl) => sl.label || sl.options.length).map(cleanSlot) })),
            LowerSlots: draft.LowerSlots.filter((sl) => sl.label || sl.options.length).map(cleanSlot)
          };
          const ops = [{ type: 'set', col: COL.settings, id: 'curriculum', data: out }];
          // Rename stream references on classes, students, and subjects when a stream is renamed
          const renames = {};
          draft.Streams.forEach((st) => { if (st.orig && st.orig !== st.name) renames[st.orig] = st.name; });
          let moved = 0;
          if (Object.keys(renames).length) {
            S.classes.forEach((cl) => {
              if (cl.Stream && renames[cl.Stream]) {
                ops.push({ type: 'merge', col: COL.classes, id: docId(cl.ClassID), data: { Stream: renames[cl.Stream] } });
                moved++;
              }
            });
            S.students.forEach((s) => {
              if (s.Stream && renames[s.Stream]) {
                ops.push({ type: 'merge', col: COL.students, id: docId(s.StudentID), data: { Stream: renames[s.Stream] } });
              }
            });
            S.subjects.forEach((sub) => {
              if (!sub.GradeSetup) return;
              let changed = false;
              const gs = { ...sub.GradeSetup };
              Object.keys(gs).forEach((g) => {
                if (typeof gs[g] === 'string' && gs[g].startsWith('stream:')) {
                  const old = gs[g].slice(7);
                  if (renames[old]) { gs[g] = `stream:${renames[old]}`; changed = true; }
                }
              });
              if (changed) ops.push({ type: 'merge', col: COL.subjects, id: docId(sub.SubjectID), data: { GradeSetup: gs } });
            });
          }
          await runBatch(ops);
          logActivity('curriculum.save', `Stream setup saved (${out.Streams.map((s) => s.name).join(', ')})`);
          toast(`Stream setup saved${moved ? ` (${moved} class(es) updated)` : ''}.`, 'success');
        }
      }
    ],
    onOpen: (api) => {
      root = api.el;
      render();
      root.addEventListener('click', (e) => {
        const b = e.target.closest('[data-ss]');
        if (!b) return;
        syncFromDom();
        const act = b.dataset.ss;
        if (act === 'addstream') {
          draft.Streams.push({ name: '', orig: '', slots: [] });
          render();
          const ins = $$('.ss-st-name', root);
          if (ins.length) ins[ins.length - 1].focus();
        } else if (act === 'rmstream') {
          draft.Streams.splice(Number(b.dataset.st), 1);
          render();
        } else if (act === 'addslot') {
          const scope = b.dataset.scope;
          const target = scope === 'lower' ? draft.LowerSlots : draft.Streams[Number(scope.slice(3))].slots;
          target.push({ id: '', label: '', options: [] });
          render();
        } else if (act === 'rmslot') {
          const box = b.closest('.ss-slot');
          const scope = box.dataset.scope, idx = Number(box.dataset.sidx);
          const target = scope === 'lower' ? draft.LowerSlots : draft.Streams[Number(scope.slice(3))].slots;
          target.splice(idx, 1);
          render();
        }
      });
      root.addEventListener('change', (e) => {
        if (!e.target.classList.contains('ss-opt')) return;
        const box = e.target.closest('.ss-slot');
        if (!box) return;
        const chosen = $$('.ss-opt:checked', box).map((c) => c.value);
        const sum = $('.ss-picker summary', box);
        if (sum) sum.textContent = chosen.length ? `${chosen.length} selected: ${chosen.join(', ')}` : 'No subjects selected';
      });
    }
  });
  return m;
}

/* ---------- Teaching assignments (helpers; edited from the Subjects tab, or by teachers in My subjects) ---------- */

function assignmentProblems(a) {
  const c = ctx();
  const out = [];
  if (!c.subjectById[a.SubjectID]) out.push('Unknown subject');
  const t = c.staffByCode[a.TeacherCode];
  if (!t) out.push('Unknown TeacherCode'); else if (!isTeachingRole(t.Role)) out.push(`${t.Role} is not a teaching role`);
  if (a.Class) {
    const cid = normalizeClassId(a.Class, Object.keys(c.classById));
    if (!c.classById[cid]) out.push(`Unknown class ${a.Class}`);
    else if (a.Grade && gradeOfClass(cid) !== Number(a.Grade)) out.push('Grade does not match class');
  }
  if (!a.Class && !a.Group) out.push('Needs a Class or a Group');
  if (!a.Class && a.Group && !a.Grade) out.push('Group needs a Grade');
  return out;
}

function assignmentStudentCount(a) {
  const c = ctx();
  const sub = c.subjectById[a.SubjectID];
  if (!sub) return 0;
  if (a.Group === WHOLE_GRADE_GROUP) return S.students.filter((s) => Number(s.Grade) === Number(a.Grade)).length;
  if (a.Group) return S.students.filter((s) => (!a.Grade || Number(s.Grade) === Number(a.Grade)) && (s.EnrolledSubjects || {})[sub.Name] === a.Group).length;
  const cid = normalizeClassId(a.Class, Object.keys(c.classById));
  return (c.studentsByClass[cid] || []).filter((s) => (s.EnrolledSubjects || {})[sub.Name] !== undefined).length;
}

/* ---------- Teachers (public view of the workload table) ---------- */

function teachersBuild() {
  const root = $('#view-teachers');
  const f = UI.f.teachers;
  root.innerHTML = `
    <div class="toolbar">
      <input type="search" id="tc-q" class="cell-input grow" placeholder="Search teacher name or code" aria-label="Search teachers">
      <select id="tc-sort" class="cell-input" aria-label="Sort teachers">
        <option value="code">Sort: Code A to Z</option><option value="name">Sort: Name A to Z</option>
        <option value="students">Sort: Most students</option><option value="units">Sort: Most subjects / blocks</option>
      </select>
      <span class="muted" id="tc-summary"></span>
    </div>
    <div class="table-wrap tbl-scroll" id="tc-table"></div>`;
  $('#tc-q', root).addEventListener('input', debounce((e) => { f.q = e.target.value; teachersRefresh(); }, 120));
  $('#tc-sort', root).addEventListener('change', (e) => { f.sort = e.target.value; teachersRefresh(); });
  bindActions(root, { teacher: (t) => openTeacherDetail(t.dataset.code) });
}
function teachersRefresh() {
  const f = UI.f.teachers;
  const W = workload();
  const q = f.q.trim().toLowerCase();
  const showInv = examOn();
  const inv = {};
  if (showInv) S.exams.forEach((e) => (e.InvigilatorTeacherCodes || []).forEach((k) => { inv[k] = (inv[k] || 0) + 1; }));
  const rows = S.staff.filter((s) => (isTeachingRole(s.Role) || (W[s.TeacherCode] && W[s.TeacherCode].units.size)) && (!q || `${s.Name} ${s.TeacherCode}`.toLowerCase().includes(q)))
    .map((s) => {
      const w = W[s.TeacherCode];
      return { code: s.TeacherCode, name: s.Name, role: s.Role, subjects: w ? [...w.subjects].sort(natCompare) : [], students: w ? w.students.size : 0, units: w ? w.units.size : 0, classes: w ? w.classes.size : 0, inv: inv[s.TeacherCode] || 0, hr: homeroomClassesOf(s.TeacherCode).map((x) => x.ClassID) };
    });
  rows.sort((a, b) => f.sort === 'name' ? natCompare(a.name, b.name) : f.sort === 'students' ? b.students - a.students || natCompare(a.code, b.code)
    : f.sort === 'units' ? b.units - a.units || natCompare(a.code, b.code) : byCode({ TeacherCode: a.code }, { TeacherCode: b.code }));
  if ($('#tc-q') !== document.activeElement) $('#tc-q').value = f.q;
  $('#tc-sort').value = f.sort;
  $('#tc-summary').textContent = `${rows.length} teacher(s)`;
  $('#tc-table').innerHTML = `<table class="data"><thead><tr><th>Code</th><th class="sticky-col">Name</th><th>Role</th><th>Department</th><th>Homeroom</th><th>Subjects</th>${seesStudents() ? '<th class="num">Students</th>' : ''}<th class="num">Classes</th>${showInv ? '<th class="num">Invigilations</th>' : ''}</tr></thead><tbody>
    ${rows.map((r) => `<tr class="clickable" data-act="teacher" data-code="${esc(r.code)}" tabindex="0">
      <td><b>${esc(r.code)}</b></td><td class="sticky-col"><button type="button" class="name-link" data-act="teacher" data-code="${esc(r.code)}">${esc(r.name)}</button></td><td><small>${esc(r.role)}</small></td>
      <td><small>${esc(departmentOf(r.code))}</small></td>
      <td>${esc(r.hr.join(', '))}</td>
      <td class="wrap">${r.subjects.map((n) => `<span class="chip">${esc(n)}</span>`).join(' ') || '<span class="muted">none</span>'}</td>
      ${seesStudents() ? `<td class="num">${r.students}</td>` : ''}<td class="num">${r.classes}</td>${showInv ? `<td class="num">${r.inv}</td>` : ''}</tr>`).join('') || `<tr><td colspan="${showInv ? 9 : 8}" class="empty">No teachers match.</td></tr>`}</tbody></table>`;
}

/* ---------- Staff (office and support staff: never mixed with the teachers) ---------- */

function staffBuild() {
  const root = $('#view-staff');
  const f = UI.f.staff;
  root.innerHTML = `
    <div class="toolbar">
      <input type="search" id="sf-q" class="cell-input grow" placeholder="Search staff name or code" aria-label="Search staff">
      <select id="sf-role" class="cell-input" aria-label="Role"></select>
      <span class="muted" id="sf-summary"></span><span class="spacer"></span>
      <button class="btn btn-primary admin-only" data-act="add">+ Add staff</button>
    </div>
    <p class="muted small">Office and support staff. Teachers are in the Teachers tab. To let a staff member sign in and choose what they can open, set a passcode here, then use the Access tab.</p>
    <div class="table-wrap tbl-scroll" id="sf-table"></div>`;
  $('#sf-q', root).addEventListener('input', debounce((e) => { f.q = e.target.value; staffRefresh(); }, 120));
  $('#sf-role', root).addEventListener('change', (e) => { f.role = e.target.value; staffRefresh(); });
  bindActions(root, {
    add: () => { UI.editing.staff = '__new__'; staffRefresh(); },
    edit: (t) => { UI.editing.staff = t.dataset.id; staffRefresh(); },
    cancel: () => endEdit('staff'),
    save: (t) => saveStaff(t.dataset.id),
    del: (t) => deleteStaff(t.dataset.id)
  });
}

function staffRefresh() {
  const f = UI.f.staff;
  const all = otherStaff();
  const roles = uniq(all.map((x) => x.Role).filter(Boolean)).sort(natCompare);
  fillSelect($('#sf-role'), roles, f.role, 'All roles');
  const q = f.q.trim().toLowerCase();
  const rows = all.filter((s) => (!f.role || s.Role === f.role) && (!q || `${s.Name} ${s.TeacherCode} ${s.Role}`.toLowerCase().includes(q))).sort(byCode);
  if ($('#sf-q') !== document.activeElement) $('#sf-q').value = f.q;
  $('#sf-summary').textContent = `${rows.length} of ${all.length} staff`;
  const admin = isAdmin();
  $('#sf-table').innerHTML = gridHtml({
    rows, key: (r) => r.TeacherCode, editingId: UI.editing.staff,
    blank: () => ({ TeacherCode: '', Name: '', Role: '', TeacherID: '' }),
    empty: 'No office or support staff yet.',
    cols: [
      { h: 'Code', cell: (r) => `<b>${esc(r.TeacherCode)}</b>`, edit: (r, n) => n ? inputHtml({ f: 'TeacherCode', ph: 'e.g. Aini', w: 'w-sm' }) : `<b>${esc(r.TeacherCode)}</b>` },
      { h: 'Name', cls: 'sticky-col', cell: (r) => esc(r.Name), edit: (r) => inputHtml({ f: 'Name', value: r.Name || '', ph: 'Full name', w: 'w-name' }) },
      { h: 'Role', cell: (r) => esc(r.Role || ''), edit: (r) => inputHtml({ f: 'Role', value: r.Role || '', ph: 'e.g. SECRETARY', list: 'dl-staff-roles', w: 'w-name' }) + `<datalist id="dl-staff-roles">${roles.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>` },
      { h: 'Sign-in passcode', admin: true, cell: (r) => (admin ? (r.TeacherID ? `<code>${esc(r.TeacherID)}</code>` : '<span class="muted">not set</span>') : ''), edit: (r) => inputHtml({ f: 'TeacherID', value: r.TeacherID || '', ph: 'Passcode', w: 'w-name' }) }
    ],
    actions: (r) => `<button class="btn btn-sm" data-act="edit" data-id="${esc(r.TeacherCode)}">Edit</button> <button class="btn btn-sm btn-danger-ghost" data-act="del" data-id="${esc(r.TeacherCode)}">Delete</button>`
  });
}

async function saveStaff(id) {
  requireAdmin();
  const row = rowOf($('#sf-table'), id);
  const v = rowValues(row);
  const isNew = id === '__new__';
  const code = isNew ? String(v.TeacherCode || '').trim() : id;
  if (!code) { toast('Enter a short code.', 'error'); return; }
  if (!String(v.Name || '').trim()) { toast('Enter the name.', 'error'); return; }
  if (!String(v.Role || '').trim()) { toast('Enter the role (for example SECRETARY).', 'error'); return; }
  if (isTeachingRole(v.Role)) { toast('That role is a teaching role. Teachers are added through the importer or the Teachers tab, not here.', 'error', 6000); return; }
  if (isNew && ctx().staffByCode[code]) { toast(`The code ${code} is already used.`, 'error'); return; }
  const prev = ctx().staffByCode[code] || {};
  try {
    await saveDoc('staff', code, { ...stripMeta(prev), TeacherCode: code, Name: v.Name.trim(), Role: v.Role.trim().toUpperCase(), TeacherID: v.TeacherID || '' });
    endEdit('staff');
    toast('Staff saved.', 'success');
  } catch (e) { /* reported */ }
}
async function deleteStaff(id) {
  requireAdmin();
  const ok = await confirmDialog(`Delete <b>${esc(id)}</b> (${esc(fullName(id))}) from the staff list? Their sign-in stops working.`, { danger: true, okLabel: 'Delete' });
  if (ok) { try { await removeDoc('staff', id); toast('Staff deleted.', 'success'); } catch (e) { /* reported */ } }
}
VIEWS.staff = { build: staffBuild, refresh: staffRefresh };
VIEWS.students = { build: studentsBuild, refresh: studentsRefresh };
VIEWS.teachers = { build: teachersBuild, refresh: teachersRefresh };
VIEWS.classes = { build: classesBuild, refresh: classesRefresh };
VIEWS.subjects = { build: subjectsBuild, refresh: subjectsRefresh };

/* =====================================================================
   9. Exams: venues, scheduler, invigilation, conflict checks
   ===================================================================== */

const sameList = (a, b) => {
  const x = [...(a || [])].sort(), y = [...(b || [])].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

function examOutOfSync(exam) {
  if (exam.AutoMatch === false) return false;
  return !sameList(exam.AssignedStudentIDs, matchStudentsForExam(exam, ctx()));
}

/** Re-match every auto-matched exam (or the supplied list) against live enrolments. */
async function rematchExams(list = S.exams) {
  requireAdmin();
  const c = ctx();
  const ops = [];
  list.forEach((e) => {
    if (e.AutoMatch === false) return;
    const m = matchStudentsForExam(e, c);
    if (!sameList(e.AssignedStudentIDs, m)) ops.push({ type: 'merge', col: COL.exams, id: docId(e.ExamID), data: { AssignedStudentIDs: m } });
  });
  if (!ops.length) { toast('All auto-matched exams are already up to date.', 'info'); return 0; }
  await runBatch(ops);
  toast(`Student lists re-matched for ${ops.length} exam(s).`, 'success');
  return ops.length;
}

function examLabel(e) {
  // The one default paper ("Paper 1") is not repeated in the label; extra or renamed papers are.
  const sub = ctx().subjectById[e.SubjectID];
  const only = sub && papersFor(sub, e.Grade).length <= 1 && (!e.PaperName || e.PaperName === 'Paper 1');
  return `${subjectName(e.SubjectID)}${e.PaperName && !only ? ' - ' + e.PaperName : ''}`;
}

function timeRange(e) { return `${esc(e.StartTime || '')}${e.EndTime ? ' - ' + esc(e.EndTime) : ''}`; }

function newExamId(subjectId, paper, grade) {
  const n = String(paper || '').match(/(\d+)/);
  const base = `${subjectId}-${n ? 'P' + n[1] : slug(paper || 'P')}-G${grade || 'X'}`;
  let id = base, i = 2;
  while (ctx().examById[id]) id = `${base}-${i++}`;
  return id;
}

/* ---------- view ---------- */

/* ---------- exam printouts (name lists, invigilation schedules, student exam slips) ---------- */

const XP = { exam: '', venue: '', teacher: '', student: '', batch: { kind: 'exam', value: '' }, sorts: defaultSorts() };

function examPrintHtml() {
  return `<details class="panel" id="ex-print-panel">
      <summary class="panel-head"><h2>Print exam lists</h2><span class="panel-sub">Name lists, invigilation schedules and exam slips</span></summary>
      <h3>Student name list by exam or venue</h3>
      <div class="form-grid">
        <div><label class="lbl" for="xp-exam">Exam</label><select id="xp-exam" class="cell-input"></select></div>
        <div><label class="lbl" for="xp-venue">Venue</label><select id="xp-venue" class="cell-input"></select></div>
        <div class="full"><span class="lbl">Order of the names</span><div id="xp-sorts" class="sort-box"></div></div>
      </div>
      <div class="btn-row"><button type="button" class="btn btn-primary" data-act="xp-list">Preview and print name list</button><span class="muted" id="xp-info"></span></div>
      <h3>Teacher invigilation schedule</h3>
      <div class="form-grid"><div><label class="lbl" for="xp-teacher">Teacher</label><select id="xp-teacher" class="cell-input"></select></div></div>
      <div class="btn-row"><button type="button" class="btn btn-primary" data-act="xp-inv">Print schedule</button><button type="button" class="btn" data-act="xp-invall">Print all teachers</button></div>
      <h3>Student exam slips</h3>
      <div class="form-grid"><div class="full"><label class="lbl" for="xp-student">Student (ID or name)</label><input id="xp-student" class="cell-input" list="dl-xp" placeholder="e.g. IS0000" autocomplete="off"><datalist id="dl-xp"></datalist></div></div>
      <div class="btn-row"><button type="button" class="btn btn-primary" data-act="xp-slip">Print exam slip</button></div>
      <div class="form-grid">
        <div><label class="lbl" for="xp-kind">Slips for a whole</label><select id="xp-kind" class="cell-input"><option value="exam">Exam</option><option value="venue">Venue</option><option value="class">Class</option></select></div>
        <div><label class="lbl" for="xp-value">Choose</label><select id="xp-value" class="cell-input"></select></div>
      </div>
      <div class="btn-row"><button type="button" class="btn" data-act="xp-bslips">Print exam slips</button><span class="muted" id="xp-binfo"></span></div>
    </details>`;
}

function examNameList() {
  const c = ctx();
  const f = XP;
  if (!f.exam && !f.venue) return null;
  const exams = S.exams.filter((e) => (!f.venue || examUsesVenue(e, f.venue)) && (!f.exam || e.ExamID === f.exam));
  const map = {};
  const short = (e) => { const n = String(e.PaperName || '').match(/(\d+)/); const d = new Date(e.Date + 'T00:00:00'); return `${subjectName(e.SubjectID)}${n ? ' P' + n[1] : ''} ${Number.isNaN(d.getTime()) ? e.Date : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${e.StartTime || ''}`.trim(); };
  exams.forEach((e) => (e.AssignedStudentIDs || []).forEach((id) => { (map[id] ||= []).push(short(e)); }));
  const list = sortStudentsBy(Object.keys(map).map((id) => c.studentById[id]).filter(Boolean), f.sorts);
  const bits = [];
  if (f.venue) bits.push('Venue ' + ((c.venueById[f.venue] || {}).Name || f.venue));
  if (f.exam) { const e = c.examById[f.exam]; if (e) bits.push(`${examLabel(e)} G${e.Grade}`); }
  return {
    list, title: 'Exam name list', subtitle: bits.join(' - '), flat: !f.sorts.length || f.sorts[0].key !== 'class',
    extra: f.exam ? null : { header: 'Exams', map: Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.join('; ')])) },
    invigilators: uniq(exams.flatMap((e) => e.InvigilatorTeacherCodes || []))
  };
}

function examSlipIds() {
  const c = ctx();
  const { kind, value } = XP.batch;
  if (!value) return [];
  let ids = [];
  if (kind === 'class') ids = (c.studentsByClass[value] || []).map((x) => x.StudentID);
  if (kind === 'venue') ids = uniq(S.exams.filter((e) => examUsesVenue(e, value)).flatMap((e) => (e.AssignedStudentIDs || []).filter((sid) => examVenueOf(e, c, sid) === value)));
  if (kind === 'exam') ids = (c.examById[value] || {}).AssignedStudentIDs || [];
  return ids.map((id) => c.studentById[id]).filter(Boolean).sort(byClassName).map((x) => x.StudentID);
}

function examPrintBind(root) {
  $('#ex-print-panel', root).addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'xp-exam') XP.exam = t.value;
    else if (t.id === 'xp-venue') XP.venue = t.value;
    else if (t.id === 'xp-teacher') XP.teacher = t.value;
    else if (t.id === 'xp-kind') { XP.batch.kind = t.value; XP.batch.value = ''; }
    else if (t.id === 'xp-value') XP.batch.value = t.value;
    else return;
    examPrintRefresh();
  });
  $('#xp-student', root).addEventListener('input', debounce((e) => { XP.student = e.target.value; }, 150));
  sortBuilder($('#xp-sorts', root), XP.sorts, () => {});
  bindActions($('#ex-print-panel', root), {
    'xp-list': () => { const x = examNameList(); if (!x) { toast('Choose an exam or a venue first.', 'error'); return; } previewStudentList(x.list, x.title, x.subtitle, { extra: x.extra, invigilators: x.invigilators, flat: x.flat }); },
    'xp-inv': () => { if (XP.teacher) printHtml(invigilationSheetHtml(XP.teacher)); else toast('Choose a teacher first.', 'error'); },
    'xp-invall': () => {
      const codes = uniq(S.exams.flatMap((e) => e.InvigilatorTeacherCodes || [])).sort(natCompare);
      if (!codes.length) { toast('No invigilators are set yet.', 'info'); return; }
      printHtml(codes.map(invigilationSheetHtml).join(''));
    },
    'xp-slip': () => { const x = resolveStudent(XP.student || $('#xp-student').value); if (x) printHtml(slipPagesHtml([x.StudentID])); else toast('Enter a valid StudentID first.', 'error'); },
    'xp-bslips': () => { const ids = examSlipIds(); if (ids.length) printHtml(slipPagesHtml(ids)); else toast('Choose an exam, venue or class with students.', 'error'); }
  });
}

function examPrintRefresh() {
  if (!$('#xp-exam')) return;
  const c = ctx();
  const examOpts = [...S.exams].sort(compareExams).map((e) => ({ value: e.ExamID, label: `${examLabel(e)} - G${e.Grade} - ${e.Date}` }));
  fillSelect($('#xp-exam'), examOpts, XP.exam, 'Any / none');
  fillSelect($('#xp-venue'), allVenues().map((v) => ({ value: v.VenueID, label: v.Name })), XP.venue, 'Any / none');
  const x = examNameList();
  $('#xp-info').textContent = x ? `${x.list.length} student(s) - ${x.subtitle}` : '';
  const inv = uniq(S.exams.flatMap((e) => e.InvigilatorTeacherCodes || [])).sort(natCompare);
  if (!XP.teacher && UI.teacher && inv.includes(UI.teacher.code)) XP.teacher = UI.teacher.code;
  fillSelect($('#xp-teacher'), teacherOptions(S.staff), XP.teacher, 'Choose a teacher');
  const dl = $('#dl-xp');
  if (dl.dataset.n !== String(S.students.length)) { dl.innerHTML = S.students.map((st) => `<option value="${esc(st.StudentID)}">${esc(st.Name)} (${esc(st.Class)})</option>`).join(''); dl.dataset.n = String(S.students.length); }
  $('#xp-kind').value = XP.batch.kind;
  const bopts = XP.batch.kind === 'class' ? S.classes.map((x2) => x2.ClassID) : XP.batch.kind === 'venue' ? allVenues().map((v) => ({ value: v.VenueID, label: v.Name })) : examOpts;
  fillSelect($('#xp-value'), bopts, XP.batch.value, 'Choose');
  $('#xp-binfo').textContent = XP.batch.value ? `${examSlipIds().length} student(s) in scope` : '';
}

function examsBuild() {
  const root = $('#view-exams');
  root.innerHTML = `
    ${examPrintHtml()}
    <details class="panel" id="ex-venues-panel">
      <summary class="panel-head"><h2>Venues</h2><span class="panel-sub" id="vn-summary"></span></summary>
      <div class="toolbar"><span class="spacer"></span><button class="btn btn-sm admin-only" data-act="vadd">+ Add venue</button></div>
      <div class="table-wrap" id="vn-table"></div>
    </details>
    <div class="toolbar">
      <input type="search" id="ex-q" class="cell-input grow" placeholder="Search subject, paper, venue, invigilator" aria-label="Search exams">
      <select id="ex-grade" class="cell-input" aria-label="Grade"></select>
      <select id="ex-subject" class="cell-input" aria-label="Subject"></select>
      <select id="ex-date" class="cell-input" aria-label="Date"></select>
      <select id="ex-venue" class="cell-input" aria-label="Venue"></select>
      <span class="muted" id="ex-summary"></span>
      <span class="spacer"></span>
      <button class="btn admin-only" data-act="rematch">Re-match student lists</button>
      <button class="btn btn-primary admin-only" data-act="add">+ Schedule exam</button>
    </div>
    <div id="ex-list"></div>`;
  examPrintBind(root);
  const f = UI.f.exams;
  $('#ex-q', root).addEventListener('input', debounce((e) => { f.q = e.target.value; examsRefresh(); }, 120));
  [['#ex-grade', 'grade'], ['#ex-subject', 'subject'], ['#ex-date', 'date'], ['#ex-venue', 'venue']].forEach(([id, k]) =>
    $(id, root).addEventListener('change', (e) => { f[k] = e.target.value; examsRefresh(); }));
  bindActions(root, {
    vadd: () => { UI.editing.exams = '__new__'; $('#ex-venues-panel').open = true; examsRefresh(); },
    vedit: (t) => { UI.editing.exams = t.dataset.id; examsRefresh(); },
    cancel: () => endEdit('exams'),
    save: (t) => saveVenue(t.dataset.id),
    vdel: (t) => deleteVenue(t.dataset.id),
    rematch: () => rematchExams().catch(() => {}),
    add: () => openExamEditor(null),
    edit: (t) => openExamEditor(t.dataset.id),
    dup: (t) => openExamEditor(null, t.dataset.id),
    del: (t) => deleteExam(t.dataset.id),
    seats: (t) => openExamStudents(t.dataset.id)
  });
}

function examsRefresh() {
  const f = UI.f.exams;
  const c = ctx();
  $('#ex-print-panel').hidden = !seesStudents();
  $('#ex-venues-panel').hidden = !seesStudents();
  examPrintRefresh();
  const conf = conflicts().byExam;

  /* venues */
  const nCls = allVenues().filter((v) => v.IsClass).length;
  $('#vn-summary').textContent = `${allVenues().length - nCls} venue(s) + ${nCls} class room(s)`;
  const used = {};
  S.exams.forEach((e) => { examVenueIds(e, ctx()).forEach((vid) => { used[vid] = (used[vid] || 0) + 1; }); });
  $('#vn-table').innerHTML = gridHtml({
    rows: allVenues(), key: (r) => r.VenueID, editingId: UI.editing.exams,
    rowClass: (r) => (r.IsClass ? 'row-class' : ''),
    blank: () => ({ VenueID: '', Name: '', SeatingCapacity: null }),
    empty: 'No venues yet. Add the halls and rooms used for exams.',
    cols: [
      { h: 'VenueID', cell: (r) => `<b>${esc(r.VenueID)}</b>`, edit: (r, n) => n ? inputHtml({ f: 'VenueID', ph: 'e.g. HALL', w: 'w-sm' }) : `<b>${esc(r.VenueID)}</b>` },
      { h: 'Name', cell: (r) => esc(r.Name), edit: (r) => inputHtml({ f: 'Name', value: r.Name, w: 'w-name' }) },
      { h: 'Type', cell: (r) => (r.IsClass ? badge('Class', 'info', r.Virtual ? 'Capacity = number of students in the class. Edit to override.' : 'Capacity overridden') : 'Venue') },
      { h: 'Seating capacity', cls: 'num', cell: (r) => esc(r.SeatingCapacity ?? ''), edit: (r) => inputHtml({ f: 'SeatingCapacity', type: 'number', value: r.SeatingCapacity ?? '', w: 'w-sm' }) },
      { h: 'Exams', cls: 'num', cell: (r) => used[r.VenueID] || 0 }
    ],
    actions: (r) => `<button class="btn btn-sm" data-act="vedit" data-id="${esc(r.VenueID)}">Edit</button>
      ${r.Virtual ? '' : `<button class="btn btn-sm btn-danger-ghost" data-act="vdel" data-id="${esc(r.VenueID)}">${r.IsClass ? 'Reset to default' : 'Delete'}</button>`}`
  });

  /* filters */
  const dates = uniq(S.exams.map((e) => e.Date).filter(Boolean)).sort();
  fillSelect($('#ex-grade'), GRADES.map(String), f.grade, 'All grades');
  fillSelect($('#ex-subject'), subjectOptions(), f.subject, 'All subjects');
  fillSelect($('#ex-date'), dates.map((d) => ({ value: d, label: fmtDate(d) })), f.date, 'All dates');
  fillSelect($('#ex-venue'), venueOptions().map((o) => ({ value: o.value, label: o.label })), f.venue, 'All venues');
  if ($('#ex-q') !== document.activeElement) $('#ex-q').value = f.q;

  const q = f.q.trim().toLowerCase();
  const rows = S.exams.filter((e) => (!f.grade || String(e.Grade) === f.grade) && (!f.subject || e.SubjectID === f.subject) && (!f.date || e.Date === f.date) && (!f.venue || examUsesVenue(e, f.venue))
    && (!q || `${examLabel(e)} ${e.SubjectID} ${examVenueIds(e, c).join(' ')} ${examVenueNames(e)} ${(e.InvigilatorTeacherCodes || []).join(' ')}`.toLowerCase().includes(q))).sort(compareExams);
  const errs = !seesStudents() ? 0 : conflicts().all.filter((x) => x.severity === 'error').length;
  $('#ex-summary').innerHTML = `${rows.length} of ${S.exams.length} exam(s)${errs ? ` &middot; <span class="text-bad">${errs} conflict(s)</span>` : ''}`;

  if (!rows.length) { $('#ex-list').innerHTML = `<div class="empty panel">${S.exams.length ? 'No exams match the filters.' : 'No exams scheduled yet. Admins can use "+ Schedule exam".'}</div>`; return; }

  const byDate = {};
  rows.forEach((e) => { (byDate[e.Date || ''] ||= []).push(e); });
  $('#ex-list').innerHTML = Object.keys(byDate).sort().map((d) => `
    <section class="panel">
      <div class="panel-head"><h2>${d ? esc(fmtDate(d)) : 'No date set'}</h2><span class="panel-sub">${byDate[d].length} paper(s)</span></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>Time</th><th>Subject / Paper</th><th>Grade</th><th>Venue</th>${seesStudents() ? '<th>Enrolled / Capacity</th>' : ''}<th>Invigilators</th>${seesStudents() ? '<th>Checks</th><th></th>' : ''}</tr></thead>
        <tbody>${byDate[d].map((e) => examRow(e, c, conf[e.ExamID] || [])).join('')}</tbody>
      </table></div>
    </section>`).join('');
}

function examRow(e, c, issues) {
  const full = seesStudents();   // visitors see the schedule only: no student numbers, lists or checks
  if (!full) issues = [];
  const vi = examVenueInfo(e);
  const sm = examSeating(e, c);
  const n = (e.AssignedStudentIDs || []).length;
  const hard = issues.filter((i) => i.severity === 'error');
  const soft = issues.filter((i) => i.severity === 'warn');
  const info = issues.filter((i) => i.severity === 'info');
  const checks = [
    hard.length ? badge(`${hard.length} conflict${hard.length > 1 ? 's' : ''}`, 'bad') : '',
    soft.length ? badge(`${soft.length} warning${soft.length > 1 ? 's' : ''}`, 'warn') : '',
    info.length ? badge('note', 'info', info.map((i) => i.text).join(' ')) : '',
    examOutOfSync(e) ? badge('list out of date', 'warn', 'Enrolments changed since students were matched. Admins can re-match.') : '',
    !issues.length && !examOutOfSync(e) ? badge('OK', 'ok') : ''
  ].filter(Boolean).join(' ');
  const inv = (e.InvigilatorTeacherCodes || []).length
    ? (e.InvigilatorTeacherCodes || []).map((k) => `<span class="chip" title="${esc(teacherName(k))}">${esc(k)}</span>`).join(' ')
    : badge('none', 'warn');
  const detail = [...hard, ...soft].map((i) => `<li class="${i.severity === 'error' ? 'text-bad' : 'text-warn'}">${esc(i.text)}</li>`).join('');
  return `<tr class="${hard.length ? 'row-bad' : ''}">
    <td class="nowrap">${timeRange(e)}</td>
    <td><b>${esc(examLabel(e))}</b>${e.Notes ? `<div class="muted small">${esc(e.Notes)}</div>` : ''}${detail ? `<ul class="warn-list">${detail}</ul>` : ''}</td>
    <td>${esc(e.Grade ?? '')}</td>
    <td>${vi.ids.length ? vi.names.map((x) => `<div>${esc(x)}${full && vi.ids.length > 1 && e.VenueMode !== 'class' ? ` <small class="muted">${sm.count[vi.ids[vi.names.indexOf(x)]] || 0}</small>` : ''}</div>`).join('') : '<span class="muted">-</span>'}</td>
    ${full ? `<td>${vi.ids.length && vi.seats && vi.known ? bar(n, vi.seats) : `${n} student(s)`}</td>` : ''}
    <td>${inv}</td>
    ${full ? `<td>${checks}</td>
    <td class="actions"><button class="btn btn-sm" data-act="seats" data-id="${esc(e.ExamID)}">Students</button>
      <span class="admin-only"><button class="btn btn-sm" data-act="edit" data-id="${esc(e.ExamID)}">Edit</button>
      <button class="btn btn-sm" data-act="dup" data-id="${esc(e.ExamID)}">Duplicate</button>
      <button class="btn btn-sm btn-danger-ghost" data-act="del" data-id="${esc(e.ExamID)}">Delete</button></span></td>` : ''}
  </tr>`;
}

/* ---------- venue CRUD ---------- */

async function saveVenue(id) {
  const v = rowValues(rowOf($('#vn-table'), id));
  const isNew = id === '__new__';
  const vid = (isNew ? v.VenueID : id).trim();
  if (!vid || !v.Name) { toast('VenueID and Name are required.', 'error'); return; }
  if (isNew && ctx().venueById[vid]) { toast(`Venue ${vid} already exists${ctx().venueById[vid].IsClass ? '' : ''}.`, 'error', 6000); return; }
  try {
    await saveDoc('venues', vid, { VenueID: vid, Name: v.Name, SeatingCapacity: Number(v.SeatingCapacity) || 0 });
    endEdit('exams');
    toast('Venue saved.', 'success');
  } catch (e) { /* reported */ }
}

async function deleteVenue(id) {
  const n = S.exams.filter((e) => e.VenueID === id || (e.VenueIDs || []).includes(id)).length;
  const isCls = !!ctx().venueById[id]?.IsClass;
  const ok = await confirmDialog(isCls ? `Reset class room <b>${esc(id)}</b> to its default (name and capacity = number of students)?` : `Delete venue <b>${esc(id)}</b>?${n ? ` ${n} exam(s) use it and will show a "venue not found" warning.` : ''}`, { danger: true, okLabel: isCls ? 'Reset' : 'Delete' });
  if (ok) { try { await removeDoc('venues', id); toast(isCls ? 'Class room reset.' : 'Venue deleted.', 'success'); } catch (e) { /* reported */ } }
}

/* ---------- exam CRUD ---------- */

async function deleteExam(id) {
  const e = ctx().examById[id];
  if (!e) return;
  const ok = await confirmDialog(`Delete exam <b>${esc(examLabel(e))}</b> (Grade ${esc(e.Grade)}, ${esc(fmtDate(e.Date))})?`, { danger: true, okLabel: 'Delete' });
  if (ok) { try { await removeDoc('exams', id); toast('Exam deleted.', 'success'); } catch (er) { /* reported */ } }
}

function openExamEditor(id, duplicateOf = null) {
  requireAdmin();
  const c = ctx();
  const src = id ? c.examById[id] : (duplicateOf ? c.examById[duplicateOf] : null);
  const isNew = !id;
  const ex = src ? JSON.parse(JSON.stringify(stripMeta(src))) : {
    ExamID: '', SubjectID: '', PaperName: '', Grade: Number(UI.f.exams.grade) || 10, Date: '', StartTime: '08:30', EndTime: '10:00', VenueID: '', VenueIDs: [], VenueMode: '',
    InvigilatorTeacherCodes: [], AssignedStudentIDs: [], MatchClasses: [], MatchGroups: [], AutoMatch: true, Notes: ''
  };
  if (duplicateOf) { ex.ExamID = ''; ex.Date = ''; ex.AssignedStudentIDs = []; }
  const selClasses = new Set(ex.MatchClasses || []);
  const selGroups = new Set(ex.MatchGroups || []);
  const invSel = new Set(ex.InvigilatorTeacherCodes || []);
  // students are assigned by class first (default); group is the alternative
  let matchMode = (ex.MatchGroups || []).length && !(ex.MatchClasses || []).length ? 'group' : 'class';
  let root = null;
  let paperPick = ex.PaperName || '';
  let paperOverride = null;   // { sid, grade, names } right after the papers were edited
  // venues: a whole-class subject uses the class rooms; a subject block (or whole grade) uses 1-3 venues the admin picks.
  // An older exam that already has a venue keeps it (choose-myself).
  let chooseOwn = ex.VenueMode === 'pick' || (!ex.VenueMode && !!ex.VenueID);
  const picks = [...(Array.isArray(ex.VenueIDs) && ex.VenueIDs.length ? ex.VenueIDs : [ex.VenueID]).filter(Boolean)].slice(0, MAX_EXAM_VENUES);
  const subMode = () => { const sub = ctx().subjectById[$('#ex-sub', root).value]; return sub ? modeOf(sub, Number($('#ex-grade2', root).value)) : ''; };
  const venueModeNow = () => (subMode() === 'class' && !chooseOwn ? 'class' : 'pick');

  /** Papers of the chosen subject in the chosen grade: one by default, none for Quran / Iqra' / Tahfiz. */
  const paperList = (sid, grade) => {
    const sub = ctx().subjectById[sid];
    if (paperOverride && paperOverride.sid === sid && paperOverride.grade === grade) return paperOverride.names;
    return sub ? papersFor(sub, grade) : [];
  };

  const body = `
    <div class="editor-grid">
      <div class="form-grid">
        <div><label class="lbl" for="ex-grade2">Grade <small class="muted">(choose first)</small></label><select id="ex-grade2" class="cell-input">${options(GRADES.map(String), String(ex.Grade))}</select></div>
        <div><label class="lbl" for="ex-sub">Subject</label><select id="ex-sub" class="cell-input"></select></div>
        <div class="full" id="ex-paperbox"></div>
        <div><label class="lbl" for="ex-date2">Date</label><input id="ex-date2" type="date" class="cell-input" value="${esc(ex.Date)}"></div>
        <div><label class="lbl" for="ex-start">Start time</label><input id="ex-start" type="time" class="cell-input" value="${esc(ex.StartTime)}"></div>
        <div><label class="lbl" for="ex-end">End time</label><input id="ex-end" type="time" class="cell-input" value="${esc(ex.EndTime)}"></div>
        <div class="full" id="ex-venuebox"></div>
        <div><label class="lbl" for="ex-id">ExamID</label><input id="ex-id" class="cell-input" value="${esc(ex.ExamID)}" ${isNew ? 'placeholder="auto"' : 'readonly'}></div>
        <div class="full"><label class="lbl" for="ex-notes">Notes</label><input id="ex-notes" class="cell-input" value="${esc(ex.Notes || '')}"></div>
        <div class="full">
          <label class="check"><input type="checkbox" id="ex-auto" ${ex.AutoMatch !== false ? 'checked' : ''}> Auto-match students from current enrolments</label>
          <div id="ex-match" class="note"></div>
        </div>
      </div>
      <div>
        <span class="lbl">Invigilators (any staff member)</span>
        <input type="search" id="ex-invq" class="cell-input" placeholder="Filter staff" aria-label="Filter invigilators">
        <div class="check-grid check-wrap" id="ex-inv"></div>
        <div id="ex-live" class="live-panel"></div>
      </div>
    </div>`;

  const m = openModal({
    title: isNew ? (duplicateOf ? 'Duplicate exam' : 'Schedule exam') : `Edit exam ${ex.ExamID}`,
    wide: true,
    body,
    footer: [
      { label: 'Cancel' },
      {
        label: isNew ? 'Schedule exam' : 'Save exam', kind: 'primary',
        onClick: async () => {
          const d = readDraft();
          if (!d.SubjectID || !d.Date || !d.StartTime || !d.EndTime) { toast('Grade, subject, date and start/end time are required.', 'error'); return false; }
          if (toMin(d.EndTime) <= toMin(d.StartTime)) { toast('End time must be after start time.', 'error'); return false; }
          const errs = conflictsForDraft(ctx(), d).filter((x) => x.severity === 'error');
          if (errs.length) {
            const go = await confirmDialog(`This exam has ${errs.length} conflict(s):<ul class="warn-list">${errs.map((x) => `<li>${esc(x.text)}</li>`).join('')}</ul>Save anyway?`, { okLabel: 'Save anyway', title: 'Scheduling conflicts' });
            if (!go) return false;
          }
          if (d.ExamID === '__draft__') d.ExamID = newExamId(d.SubjectID, d.PaperName, d.Grade);
          await saveDoc('exams', d.ExamID, d);
          toast('Exam saved.', 'success');
        }
      }
    ],
    onOpen: (api) => { root = api.el; wire(); }
  });

  function readDraft() {
    const sid = $('#ex-sub', root).value;
    const d = {
      ExamID: $('#ex-id', root).value.trim() || ex.ExamID || '',
      SubjectID: sid,
      PaperName: currentPaper(),
      Grade: Number($('#ex-grade2', root).value),
      Date: $('#ex-date2', root).value,
      StartTime: $('#ex-start', root).value,
      EndTime: $('#ex-end', root).value,
      VenueMode: venueModeNow(),
      VenueIDs: venueModeNow() === 'pick' ? uniq(picks.filter(Boolean)) : [],
      VenueID: venueModeNow() === 'pick' ? (picks.filter(Boolean)[0] || '') : '',
      InvigilatorTeacherCodes: [...invSel].sort(natCompare),
      MatchClasses: matchMode === 'class' ? [...selClasses] : [],
      MatchGroups: matchMode === 'group' ? [...selGroups] : [],
      AutoMatch: $('#ex-auto', root).checked,
      Notes: $('#ex-notes', root).value.trim()
    };
    d.AssignedStudentIDs = d.AutoMatch ? matchStudentsForExam(d, ctx()) : (ex.AssignedStudentIDs || []);
    if (!d.ExamID) d.ExamID = '__draft__';
    return d;
  }

  function currentPaper() {
    const sid = $('#ex-sub', root).value;
    const list = paperList(sid, Number($('#ex-grade2', root).value));
    if (!list.length) return '';
    return list.length === 1 ? list[0] : (list.includes(paperPick) ? paperPick : list[0]);
  }

  function renderSubjects() {
    const grade = Number($('#ex-grade2', root).value);
    const list = offeredSubjects(grade);
    const cur = $('#ex-sub', root).value || ex.SubjectID;
    const opts = list.map((x) => ({ value: x.SubjectID, label: x.Name }));
    if (cur && !opts.some((o) => o.value === cur) && c.subjectById[cur]) opts.push({ value: cur, label: c.subjectById[cur].Name });
    $('#ex-sub', root).innerHTML = options(opts, cur, { blank: `- subject offered to Grade ${grade} -` });
  }

  /** One default paper: nothing to choose. More than one: a picker. Quran / Iqra' / Tahfiz: no paper. */
  function renderPapers() {
    const sid = $('#ex-sub', root).value;
    const grade = Number($('#ex-grade2', root).value);
    const sub = ctx().subjectById[sid];
    const box = $('#ex-paperbox', root);
    if (!sub) { box.innerHTML = '<span class="lbl">Paper</span><div class="muted small">Choose a subject.</div>'; return; }
    const list = paperList(sid, grade);
    if (!list.length) { box.innerHTML = `<span class="lbl">Paper</span><div class="muted small">${esc(sub.Name)} has no exam paper.</div>`; return; }
    const add = `<button type="button" class="btn btn-sm admin-only" id="ex-addpaper">+ Add extra paper</button>`;
    if (list.length === 1) { box.innerHTML = `<span class="lbl">Paper</span><div class="inline-controls"><span class="chip chip-paper">${esc(list[0])}</span>${add}</div>`; return; }
    const cur = list.includes(paperPick) ? paperPick : list[0];
    box.innerHTML = `<label class="lbl" for="ex-paper">Paper <small class="muted">(Grade ${grade} has ${list.length})</small></label><div class="inline-controls"><select id="ex-paper" class="cell-input">${options(list, cur)}</select>${add}</div>`;
  }

  /** Venue choice: class rooms for a whole-class subject, up to three venues for a subject block. */
  function renderVenues() {
    const mode = venueModeNow();
    const box = $('#ex-venuebox', root);
    const sm = subMode();
    if (mode === 'class') {
      const rooms = examVenueIds({ ...readDraft(), VenueMode: 'class' }, ctx());
      box.innerHTML = `<span class="lbl">Venue</span>
        <div class="note">${rooms.length ? `Each class sits in its own classroom: <b>${esc(rooms.join(', '))}</b>.` : 'Each class sits in its own classroom. Choose a subject and classes to see them.'}</div>
        <label class="check"><input type="checkbox" id="ex-own"> Choose venues myself instead</label>`;
      return;
    }
    const sel = (i) => `<div><label class="lbl" for="ex-v${i}">Venue ${i + 1}${i === 0 ? '' : ' <small class="muted">(optional)</small>'}</label><select id="ex-v${i}" class="cell-input" data-vsel="${i}">${options(venueOptions(), picks[i] || '', { blank: i === 0 ? 'Choose a venue' : 'None' })}</select></div>`;
    box.innerHTML = `<span class="lbl">Venue${sm === 'block' ? ' <small class="muted">(subject block: use up to 3 venues)</small>' : ''}</span>
      <div class="form-grid">${[0, 1, 2].map(sel).join('')}</div>
      <div class="muted small">With more than one venue, students fill Venue 1 first (up to its seats), then Venue 2, then Venue 3.</div>
      ${sm === 'class' ? '<label class="check"><input type="checkbox" id="ex-own" checked> Choose venues myself (untick to use each class\'s own classroom)</label>' : ''}`;
  }

  function renderMatch() {
    const sid = $('#ex-sub', root).value;
    const sub = c.subjectById[sid];
    const grade = Number($('#ex-grade2', root).value);
    const classes = S.classes.filter((cl) => Number(cl.Grade) === grade).map((cl) => cl.ClassID);
    const groups = sub ? uniq([...Object.keys(sub.Groups || {}), ...S.students.map((s) => (s.EnrolledSubjects || {})[sub.Name]).filter((g) => g !== undefined)]).sort(natCompare) : [];
    [...selClasses].forEach((x) => { if (!classes.includes(x)) selClasses.delete(x); });
    [...selGroups].forEach((x) => { if (!groups.includes(x)) selGroups.delete(x); });
    const allCls = !selClasses.size;
    $('#ex-match', root).innerHTML = `
      <div class="inline-controls"><span class="lbl">Assign students by</span>
        <label class="check"><input type="radio" name="ex-mm" data-mm="class" ${matchMode === 'class' ? 'checked' : ''}> Class <small class="muted">(default)</small></label>
        <label class="check"><input type="radio" name="ex-mm" data-mm="group" ${matchMode === 'group' ? 'checked' : ''}> Block</label></div>
      ${matchMode === 'class'
    ? `
      <div class="check-grid">${classes.map((x) => `<label class="check"><input type="checkbox" data-mc="${esc(x)}" ${allCls || selClasses.has(x) ? 'checked' : ''}> ${esc(x)}</label>`).join('') || '<span class="muted">no classes for this grade</span>'}</div>`
    : `
      <div class="check-grid">${groups.map((x) => `<label class="check"><input type="checkbox" data-mg="${esc(x)}" ${selGroups.has(x) ? 'checked' : ''}> ${esc(sub ? blockLabel(sub.Name, x, grade) : x)}</label>`).join('') || '<span class="muted">no blocks</span>'}</div>`}`;
    $('#ex-match', root).style.display = $('#ex-auto', root).checked ? '' : 'none';
  }

  function renderInv() {
    const q = $('#ex-invq', root).value.trim().toLowerCase();
    $('#ex-inv', root).innerHTML = [...S.staff].sort(byCode).filter((s) => invSel.has(s.TeacherCode) || !q || `${s.Name} ${s.TeacherCode} ${s.Role}`.toLowerCase().includes(q))
      .map((s) => `<label class="check" title="${esc(s.Name)}"><input type="checkbox" data-inv="${esc(s.TeacherCode)}" ${invSel.has(s.TeacherCode) ? 'checked' : ''}> <b>${esc(s.TeacherCode)}</b></label>`).join('')
      || '<span class="muted">No staff.</span>';
  }

  function live() {
    const d = readDraft();
    const vi = examVenueInfo(d);
    const sm = examSeating(d, ctx());
    const n = d.AssignedStudentIDs.length;
    const issues = d.SubjectID ? conflictsForDraft(ctx(), d).filter((i) => d.Date || i.type === 'capacity' || i.type === 'venue') : [];
    const staleNote = d.AutoMatch ? '' : '<div class="muted small">Manual list.</div>';
    $('#ex-live', root).innerHTML = `
      <span class="lbl">Live check</span>
      <div>${n} student(s) ${d.AutoMatch ? 'matched' : 'on the manual list'}${vi.ids.length ? '' : ' - choose a venue to see capacity'}</div>
      ${vi.ids.length && vi.seats && vi.known ? bar(n, vi.seats) : ''}
      ${vi.ids.length > 1 ? `<ul class="muted small">${vi.ids.map((id, i) => `<li>${esc(vi.names[i])}: ${sm.count[id] || 0} student(s)${Number((c.venueById[id] || {}).SeatingCapacity) ? ' of ' + esc(c.venueById[id].SeatingCapacity) : ''}</li>`).join('')}</ul>` : ''}
      ${staleNote}
      ${issues.length ? `<ul class="warn-list">${issues.map((i) => `<li class="${i.severity === 'error' ? 'text-bad' : i.severity === 'warn' ? 'text-warn' : 'muted'}">${esc(i.text)}</li>`).join('')}</ul>` : '<div class="text-ok small">No conflicts detected.</div>'}`;
  }

  function wire() {
    renderSubjects(); renderPapers(); renderMatch(); renderVenues(); renderInv(); live();
    $('#ex-sub', root).addEventListener('change', () => { paperPick = ''; renderPapers(); renderMatch(); renderVenues(); live(); });
    $('#ex-grade2', root).addEventListener('change', () => { paperPick = ''; renderSubjects(); renderPapers(); renderMatch(); renderVenues(); live(); });
    $('#ex-auto', root).addEventListener('change', () => { renderMatch(); renderVenues(); live(); });
    ['#ex-date2', '#ex-start', '#ex-end'].forEach((q) => $(q, root).addEventListener('input', live));
    $('#ex-invq', root).addEventListener('input', renderInv);
    root.addEventListener('click', (ev) => {
      if (!ev.target.closest('#ex-addpaper')) return;
      const sid = $('#ex-sub', root).value;
      const grade = Number($('#ex-grade2', root).value);
      if (!sid) { toast('Choose a subject first.', 'error'); return; }
      // open the paper list with one extra paper already added, ready to rename
      openPapersEditor(sid, grade, (names) => { paperOverride = { sid, grade, names }; paperPick = names[names.length - 1]; renderPapers(); live(); }, true);
    });
    root.addEventListener('input', (ev) => { if (ev.target.id === 'ex-paper') { paperPick = ev.target.value; live(); } });
    root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.inv !== undefined) { t.checked ? invSel.add(t.dataset.inv) : invSel.delete(t.dataset.inv); live(); }
      if (t.dataset.mm !== undefined) { matchMode = t.dataset.mm; renderMatch(); renderVenues(); live(); }
      if (t.id === 'ex-own') { chooseOwn = t.checked; renderVenues(); live(); }
      if (t.dataset.vsel !== undefined) { picks[Number(t.dataset.vsel)] = t.value; for (let i = 0; i < 3; i++) if (picks[i] === undefined) picks[i] = ''; live(); }
      if (t.dataset.mc !== undefined) {
        const boxes = $$('[data-mc]', root);
        const on = boxes.filter((x) => x.checked).map((x) => x.dataset.mc);
        selClasses.clear();
        if (on.length && on.length < boxes.length) on.forEach((x) => selClasses.add(x));
        else if (!on.length) { boxes.forEach((x) => { x.checked = true; }); toast('At least one class stays ticked.', 'info'); }
        renderVenues(); live();
      }
      if (t.dataset.mg !== undefined) { t.checked ? selGroups.add(t.dataset.mg) : selGroups.delete(t.dataset.mg); renderVenues(); live(); }
    });
  }
  return m;
}

/* ---------- seated student list ---------- */

function openExamStudents(id) {
  const c = ctx();
  const e = c.examById[id];
  if (!e) return;
  let list = [...(e.AssignedStudentIDs || [])];
  let manual = false;
  const vi = examVenueInfo(e);
  const title = `${examLabel(e)} - Grade ${e.Grade}`;
  const sub = `${fmtDate(e.Date)} ${e.StartTime || ''}-${e.EndTime || ''}${vi.names.length ? ' - ' + vi.names.join(', ') : ''}`;
  let root = null;
  let sortMode = 'class';
  const rows = () => list.map((sid) => c.studentById[sid]).filter(Boolean);
  const sorted = () => sortStudents(rows(), sortMode);
  const draw = () => {
    const sts = sorted();
    const group = (s) => { const sn = (c.subjectById[e.SubjectID] || {}).Name; const g = shownGroup(s, sn); return g ? blockLabel(sn, g, s.Grade) : ''; };
    const seat = examSeating({ ...e, AssignedStudentIDs: list }, c);
    $('#es-count', root).innerHTML = vi.ids.length && vi.seats && vi.known ? bar(list.length, vi.seats) : `${list.length} student(s)`;
    const vname = (sid) => { const id = seat.of[sid]; return id ? ((c.venueById[id] || {}).Name || id) : ''; };
    $('#es-body', root).innerHTML = sts.map((s, i) => `<tr><td class="num">${i + 1}</td><td>${esc(s.StudentID)}</td><td>${esc(s.Name)}</td><td>${esc(s.Class)}</td><td>${esc(group(s))}</td><td>${esc(vname(s.StudentID))}</td>
      <td class="admin-only"><button class="btn btn-sm btn-danger-ghost" data-rm="${esc(s.StudentID)}">Remove</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">No students seated.</td></tr>';
    $('#es-manual', root).hidden = !manual;
    updateAdminVisibility();
  };
  const m = openModal({
    title: `Students - ${title}`,
    wide: true,
    body: `
      <p class="muted">${esc(sub)}</p>
      <div id="es-count"></div>
      <div class="toolbar"><select id="es-sort" class="cell-input" aria-label="Sort names">${sortOptionsHtml('class')}</select></div>
      <div class="alert alert-info admin-only" id="es-manual" hidden>Unsaved manual changes. Saving switches off auto-match for this exam; use Re-match to restore it.</div>
      <div class="toolbar admin-only">
        <input id="es-add" class="cell-input grow" list="dl-es" placeholder="Add a student by ID or name">
        <datalist id="dl-es">${S.students.map((s) => `<option value="${esc(s.StudentID)}">${esc(s.Name)} (${esc(s.Class)})</option>`).join('')}</datalist>
        <button class="btn btn-sm" id="es-addbtn">Add</button>
        <button class="btn btn-sm" id="es-rematch">Re-match</button>
      </div>
      <div class="table-wrap"><table class="data"><thead><tr><th class="num">#</th><th>StudentID</th><th>Name</th><th>Class</th><th>Block</th><th>Venue</th><th class="admin-only"></th></tr></thead><tbody id="es-body"></tbody></table></div>
      <div class="es-inv"><h3>Invigilation</h3>${(e.InvigilatorTeacherCodes || []).length ? `<ul class="inv-list">${[...e.InvigilatorTeacherCodes].sort(natCompare).map((k) => `<li><b>${esc(fullName(k))}</b> <span class="muted">${esc(k)}</span></li>`).join('')}</ul>` : '<p class="muted">No invigilators assigned yet.</p>'}</div>`,
    footer: [
      { label: 'Print list', onClick: () => { previewStudentList(sorted(), title, sub, { invigilators: e.InvigilatorTeacherCodes || [] }); return false; } },
      { label: 'Close' },
      { label: 'Save list', kind: 'primary', id: 'es-save', onClick: async () => {
        if (!isAdmin()) { toast('Sign in as admin to edit.', 'error'); return false; }
        if (!manual) return true;
        await mergeDoc('exams', id, { AssignedStudentIDs: list, AutoMatch: false });
        toast('Student list saved (auto-match off).', 'success');
      } }
    ],
    onOpen: (api) => {
      root = api.el;
      draw();
      $('#es-sort', root).addEventListener('change', (ev) => { sortMode = ev.target.value; draw(); });
      $('#es-body', root).addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-rm]');
        if (b) { list = list.filter((x) => x !== b.dataset.rm); manual = true; draw(); }
      });
      $('#es-addbtn', root).addEventListener('click', () => {
        const val = $('#es-add', root).value.trim();
        const s = c.studentById[val] || S.students.find((x) => x.Name.toLowerCase() === val.toLowerCase());
        if (!s) { toast('Student not found.', 'error'); return; }
        if (!list.includes(s.StudentID)) { list.push(s.StudentID); manual = true; }
        $('#es-add', root).value = '';
        draw();
      });
      $('#es-rematch', root).addEventListener('click', async () => {
        list = matchStudentsForExam(e, c); manual = false;
        try { await mergeDoc('exams', id, { AssignedStudentIDs: list, AutoMatch: true }); toast('List re-matched and saved.', 'success'); } catch (er) { /* reported */ }
        draw();
      });
    }
  });
  return m;
}

VIEWS.exams = { build: examsBuild, refresh: examsRefresh };

/* =====================================================================
   9b. Teaching timetable (periods x days), compare, print
   ===================================================================== */

const tm = (hhmm) => String(hhmm || '').replace(/^0/, '').replace(':', ':');
const timeSpan = (info) => (info.start ? `${tm(info.start)} - ${tm(info.end)}` : '');
const slotKey = (day, p) => `${day}${p}`;

/** Colours: every subject has ONE colour, used for all its slots (the admin can change it in Settings). */
const SLOT_COLORS = ['#ffd6d6', '#ffe3c2', '#fff3bf', '#d8f5c9', '#c9f0e6', '#cfe8ff', '#dcd6ff', '#f6d6f2', '#e5e0d8', '#bfe3a8'];
const validColor = (c) => /^#[0-9a-fA-F]{6}$/.test(String(c || ''));
function textOn(hex) {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#1b2a2a' : '#ffffff';
}
function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))))).toString(16).padStart(2, '0');
  return `#${f(0)}${f(8)}${f(4)}`;
}
/** The automatic colour of a subject: spread around the colour wheel in the order of the standard subject list. */
function autoSubjectColor(sid) {
  let i = DEFAULT_SUBJECTS.findIndex(([id]) => id === sid);
  if (i < 0) { let h = 0; String(sid).split('').forEach((ch) => { h = (h * 31 + ch.charCodeAt(0)) % 997; }); i = DEFAULT_SUBJECTS.length + h; }
  return hslToHex((i * 137.508 + 20) % 360, 62, 84);
}
const subjectColorMap = () => S.settings.find((d) => d._id === 'subjectcolors') || {};
/** A teacher's own colours: { "<teacher code>": { "ISL|10": "#aabbcc" } }. They change nothing for anyone else. */
const teacherColorDoc = () => S.settings.find((d) => d._id === 'tcolors') || {};
const tcKey = (sid, grade) => `${sid}|${Number(grade) || ''}`;
const teacherColorOf = (code, sid, grade) => { const m = code ? teacherColorDoc()[code] : null; const c = m && typeof m === 'object' ? m[tcKey(sid, grade)] : ''; return validColor(c) ? c : ''; };
/** code and grade are optional: with them, the teacher's own colour for that subject and grade wins. */
const subjectColor = (sid, code, grade) => {
  const own = teacherColorOf(code, sid, grade);
  if (own) return own;
  const c = subjectColorMap()[sid];
  return validColor(c) ? c : autoSubjectColor(sid);
};
/** A slot takes the colour of its (first) subject. */
const slotColorOf = (slot) => { const en = (slot && slot.Entries) || []; return en.length && en[0].SubjectID ? subjectColor(en[0].SubjectID, slot.TeacherCode, en[0].Grade) : ''; };
const slotStyle = (slot) => { const c = slotColorOf(slot); return c ? `style="background:${c};color:${textOn(c)}"` : ''; };

/** Teachers who can appear in the timetable: teaching staff, anyone with an assignment, anyone already placed. */
function ttTeachers() {
  const codes = new Set(teachingStaff().map((s) => s.TeacherCode));
  S.assignments.forEach((a) => codes.add(a.TeacherCode));
  S.timetable.forEach((t) => codes.add(t.TeacherCode));
  return [...codes].filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
}

/** What a teacher is assigned to teach (the Subjects / Teaching assignments), each with its default venue. */
function ttUnits(code) {
  const c = ctx();
  const ids = Object.keys(c.classById);
  return S.assignments.filter((a) => a.TeacherCode === code).map((a) => ({ a, e: entryFromAssignment(a, ids) }))
    .sort((x, y) => natCompare(x.e.SubjectID, y.e.SubjectID) || natCompare(x.e.Grade, y.e.Grade) || natCompare(x.e.Class || x.e.Group, y.e.Class || y.e.Group));
}

const ttVenueLabel = (id) => { const v = ctx().venueById[id]; return v && !v.IsClass ? v.Name : (id || ''); };
const isWholeGrade = (e) => !e.Class && e.Group === WHOLE_GRADE_GROUP;
const ttWho = (e) => (e.Class ? e.Class : isWholeGrade(e) ? `Gr ${e.Grade || '?'} (all)` : `Gr ${e.Grade || '?'}${e.Group ? ' ' + blockWho(e) : ''}`);
/** Longer wording for lists and pickers. */
const ttWhoLong = (e) => (e.Class ? `Class ${e.Class}` : isWholeGrade(e) ? `Grade ${e.Grade || '?'} (whole grade)` : `Grade ${e.Grade || '?'} ${blockWho(e)}`);
/** On the printed sheet a whole-grade lesson lists every class of the grade, like the school sheet (9F/9G/9R). */
const ttWhoPrint = (e) => (isWholeGrade(e) ? (gradeClasses(e.Grade).map((cl) => cl.ClassID).join('/') || `Gr ${e.Grade}`) : ttWho(e));

/** The three lines of a cell, as in the school's printed timetable: venue, classes (bold), subject codes. */
function ttCellParts(slot) {
  const en = (slot && slot.Entries) || [];
  const venues = uniq(en.map((e) => (e.Venue && e.Venue !== e.Class ? ttVenueLabel(e.Venue) : '')).filter(Boolean));
  const classes = uniq(en.map(ttWho));
  const subjects = uniq(en.map((e) => subjectName(e.SubjectID)));
  return { venues, classes, subjects };
}

function ttClashSet(code) {
  const out = new Map();
  timetableVenueClashes(S.timetable).forEach((cl) => { if (cl.teachers.includes(code)) out.set(cl.slot, cl); });
  return out;
}

/** The timetable grid. editable = clickable buttons; otherwise plain cells (print). */
function ttGridHtml(code, { editable = false } = {}) {
  const map = slotsOfTeacher(S.timetable, code);
  const per = lessonsPerDay(map);
  const clash = editable ? ttClashSet(code) : new Map();
  const ids = new Set(S.assignments.filter((a) => a.TeacherCode === code).map((a) => a.id));
  const head = TT_PERIOD_NUMBERS.map((n) => {
    const i = periodInfo('Mo', n);
    return `<th scope="col"><div class="tt-pn">${n}</div><div class="tt-pt">${esc(timeSpan(i))}</div><div class="tt-pd">${i.mins} min</div></th>`;
  }).join('');
  const rows = TT_DAYS.map((d) => {
    const cells = TT_PERIOD_NUMBERS.map((n) => {
      const info = periodInfo(d.id, n);
      const base = periodInfo('Mo', n);
      const own = info.start !== base.start || info.end !== base.end;
      const tline = own && info.kind !== 'none' ? `<span class="tt-own">${esc(timeSpan(info))}</span>` : '';
      if (info.kind === 'none') return '<td class="tt-cell tt-none" aria-label="No school"></td>';
      if (info.kind === 'break') return `<td class="tt-cell tt-break"><span class="tt-brk">Break</span>${tline}</td>`;
      const slot = map[slotKey(d.id, n)];
      const filled = slot && (slot.Entries || []).length;
      const p = ttCellParts(slot);
      const orphan = filled && slot.Entries.some((e) => e.AssignmentId && !ids.has(e.AssignmentId));
      const cl = clash.get(slotKey(d.id, n));
      const inner = filled
        ? `<span class="tt-v">${esc(p.venues.join(', '))}</span><span class="tt-c">${esc(p.classes.join(' / '))}</span><span class="tt-s">${esc(p.subjects.join(' / '))}</span>${tline}`
        : `${tline}`;
      const colored = filled && !!slotColorOf(slot);
      const cls = `tt-cell ${filled ? 'tt-filled' : 'tt-empty'} ${colored ? 'tt-colored' : ''} ${orphan ? 'tt-orphan' : ''} ${cl ? 'tt-clash' : ''}`;
      const title = cl ? `Venue ${cl.venue} is also used by ${cl.teachers.filter((t) => t !== code).join(', ')} in this period` : orphan ? 'An assignment placed here has since been removed' : '';
      return editable
        ? `<td class="${cls}" data-day="${d.id}" data-p="${n}" ${colored ? slotStyle(slot) : ''}><button type="button" class="tt-slot" ${filled ? 'draggable="true"' : ''} data-act="slot" data-day="${d.id}" data-p="${n}" title="${esc(title)}" aria-label="${esc(d.name + ' period ' + n + (filled ? ': ' + p.subjects.join(', ') + ' ' + p.classes.join(', ') : ': empty'))}">${inner}</button></td>`
        : `<td class="${cls}" ${colored ? slotStyle(slot) : ''}>${inner}</td>`;
    }).join('');
    return `<tr><th scope="row" class="tt-day"><span class="tt-day-s">${d.id}</span><span class="tt-day-f">${d.name}</span></th>${cells}<td class="tt-sum">${per[d.id] || 0}</td></tr>`;
  }).join('');
  return `<table class="tt-grid ${editable && UI.ttPick ? 'tt-picking' : ''}"><thead><tr><th class="tt-corner"></th>${head}<th scope="col" class="tt-sumh">Sum of lessons</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** School name, sub line and logo for printed sheets (admin can upload the logo in Settings). */
const DEFAULT_SCHOOL = 'INTERNATIONAL ISLAMIC SCHOOL MALAYSIA (SECONDARY)';
const DEFAULT_SCHOOL_SUB = 'IIUM SCHOOLS SDN BHD, KL, WILAYAH PERSEKUTUAN';
function brand() {
  const b = S.settings.find((d) => d._id === 'branding') || {};
  return { logo: b.LogoDataUrl || 'icons/icon-192.png', hasLogo: !!b.LogoDataUrl, name: b.SchoolName || DEFAULT_SCHOOL, sub: b.SchoolSub !== undefined ? b.SchoolSub : DEFAULT_SCHOOL_SUB };
}
/** School name on two lines, the bracket part (SECONDARY) goes to the second line. */
const brandNameHtml = (name) => esc(name).replace(/\s*\(/, '<br>(');
/** Shared sheet header: logo top left, school name centred, short title / name on the right. */
function sheetBrandHead(rightHtml = '') {
  const b = brand();
  return `<header class="ttp-head"><div class="ttp-logo"><img src="${esc(b.logo)}" alt="School logo">${b.sub ? `<small>${esc(b.sub)}</small>` : ''}</div>
    <div class="ttp-title">${brandNameHtml(b.name)}</div><div class="ttp-right">${rightHtml}</div></header>`;
}

/** The printed grid: fixed column widths and fixed row heights so every border lines up whatever is placed in a slot. */
function ttPrintTable(code) {
  const map = slotsOfTeacher(S.timetable, code);
  const per = lessonsPerDay(map);
  const head = TT_PERIOD_NUMBERS.map((n) => { const i = periodInfo('Mo', n); return `<th scope="col"><span class="ttp-pn">${n}</span><span class="ttp-pt">${esc(timeSpan(i))}</span></th>`; }).join('');
  const rows = TT_DAYS.map((d) => {
    const cells = TT_PERIOD_NUMBERS.map((n) => {
      const info = periodInfo(d.id, n);
      const base = periodInfo('Mo', n);
      const own = info.start !== base.start || info.end !== base.end;
      const slot = map[slotKey(d.id, n)];
      const en = (slot && slot.Entries) || [];
      if (info.kind === 'none' || info.kind === 'break' || !en.length) {
        return `<td><div class="ttp-in">${own && info.kind === 'lesson' ? `<span class="ttp-own">${esc(timeSpan(info))}</span>` : ''}</div></td>`;
      }
      const venues = uniq(en.map((e) => ttVenueLabel(e.Venue || e.Class)).filter(Boolean));
      const classes = uniq(en.map(ttWhoPrint));
      const subjects = uniq(en.map((e) => subjectName(e.SubjectID)));
      const colored = slotColorOf(slot) ? `style="background:${slotColorOf(slot)}"` : '';
      return `<td ${colored}><div class="ttp-in"><span class="ttp-v">${esc(venues.join(', '))}</span><span class="ttp-c">${esc(classes.join(' / '))}</span><span class="ttp-s">${esc(subjects.join('/'))}${own ? ' ' + esc(timeSpan(info)) : ''}</span></div></td>`;
    }).join('');
    return `<tr><th scope="row" class="ttp-day">${d.id === 'Mo' ? 'Mo' : d.id === 'Tu' ? 'Tu' : d.id}</th>${cells}<td class="ttp-sum">${per[d.id] || 0}</td></tr>`;
  }).join('');
  return `<table class="ttp"><colgroup><col class="ttp-c0">${TT_PERIOD_NUMBERS.map(() => '<col>').join('')}<col class="ttp-c1"></colgroup>
    <thead><tr><th></th>${head}<th scope="col" class="ttp-sumh">Sum of lessons</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** Printable timetable sheets: one A4 landscape page per teacher, laid out like the school's own timetable. */
function timetableSheetHtml(codes) {
  const stamp = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
  return codes.map((code) => `<section class="sheet tt-sheet">
      ${sheetBrandHead(`<span class="ttp-teacher" title="${esc(fullName(code))}">${esc(code)}</span>`)}
      ${ttPrintTable(code)}
      <footer class="ttp-foot"><span>Timetable generated: ${esc(stamp)}</span><span>Edu Studio</span></footer>
    </section>`).join('');
}

/* ---------- view ---------- */

function timetableBuild() {
  const root = $('#view-timetable');
  const f = UI.f.timetable;
  root.innerHTML = `
    <div class="toolbar tt-modes" role="tablist" aria-label="Timetable mode">
      <button type="button" class="btn" data-act="mode" data-mode="edit" role="tab">Teacher timetable</button>
      <button type="button" class="btn" data-act="mode" data-mode="compare" role="tab">Compare teachers</button>
      <span class="spacer"></span>
      <button type="button" class="btn admin-only" data-act="bulk">Bulk print...</button>
    </div>
    <div id="tt-edit">
      <div class="toolbar">
        <label class="lbl-inline" for="tt-teacher"><b>Teacher</b></label>
        <select id="tt-teacher" class="cell-input" aria-label="Teacher"></select>
        <span class="muted" id="tt-summary"></span><span class="spacer"></span>
        <button type="button" class="btn" data-act="print">Print timetable</button>
        <button type="button" class="btn btn-danger-ghost" data-act="clearall">Clear this timetable</button>
      </div>
      <p class="muted small" id="tt-help"></p>
      <div id="tt-tray"></div>
      <div class="tt-wrap" id="tt-grid"></div>
      <h3 class="tt-h3">Assigned subjects <span class="muted small" id="tt-check-sum"></span></h3>
      <div class="table-wrap" id="tt-check"></div>
    </div>
    <div id="tt-compare" hidden>
      <div class="check-grid check-wrap tt-pick" id="tt-pick"></div>
      <div class="toolbar"><label class="check"><input type="checkbox" id="tt-onlyfree"> Highlight only slots where everyone is free</label><span class="spacer"></span><span class="muted" id="tt-cmp-sum"></span></div>
      <div class="tt-wrap" id="tt-cmp-grid"></div>
      <div id="tt-cmp-list"></div>
    </div>`;
  $('#tt-teacher', root).addEventListener('change', (e) => { f.teacher = e.target.value; timetableRefresh(); });
  $('#tt-onlyfree', root).addEventListener('change', (e) => { f.cmpOnlyFree = e.target.checked; timetableRefresh(); });
  $('#tt-pick', root).addEventListener('change', (e) => {
    const t = e.target.closest('[data-cmp]');
    if (!t) return;
    const set = new Set(f.compare);
    if (t.checked) { if (set.size >= 5) { t.checked = false; toast('You can compare up to five teachers.', 'info'); return; } set.add(t.dataset.cmp); } else set.delete(t.dataset.cmp);
    f.compare = [...set];
    timetableRefresh();
  });
  /* drag a subject from the list onto a slot (or tap a subject, then tap slots); drag a filled slot to move it */
  const dropCell = (e) => e.target.closest('td.tt-cell[data-day]');
  root.addEventListener('dragstart', (e) => {
    const chip = e.target.closest('[data-chip]'), btn = e.target.closest('.tt-slot[draggable="true"]');
    if (chip) { e.dataTransfer.setData('text/plain', 'unit:' + chip.dataset.chip); e.dataTransfer.effectAllowed = 'copy'; }
    else if (btn) { e.dataTransfer.setData('text/plain', `slot:${btn.dataset.day}:${btn.dataset.p}`); e.dataTransfer.effectAllowed = 'move'; }
  });
  root.addEventListener('dragover', (e) => { const td = dropCell(e); if (!td) return; e.preventDefault(); $$('.tt-over', root).forEach((x) => { if (x !== td) x.classList.remove('tt-over'); }); td.classList.add('tt-over'); });
  root.addEventListener('dragleave', (e) => { const td = dropCell(e); if (td && !td.contains(e.relatedTarget)) td.classList.remove('tt-over'); });
  root.addEventListener('drop', async (e) => {
    const td = dropCell(e);
    if (!td || !f.teacher) return;
    e.preventDefault();
    $$('.tt-over', root).forEach((x) => x.classList.remove('tt-over'));
    const [kind, a, b] = String(e.dataTransfer.getData('text/plain')).split(':');
    try {
      if (kind === 'unit') await ttPlaceUnit(f.teacher, td.dataset.day, Number(td.dataset.p), a);
      else if (kind === 'slot') await ttMoveSlot(f.teacher, { day: a, p: Number(b) }, { day: td.dataset.day, p: Number(td.dataset.p) });
    } catch (err) { /* reported */ }
  });
  bindActions(root, {
    mode: (t) => { f.mode = t.dataset.mode; timetableRefresh(); },
    chip: (t) => { UI.ttPick = UI.ttPick === t.dataset.chip ? '' : t.dataset.chip; timetableRefresh(); },
    tcolors: () => openTeacherColors(f.teacher),
    slot: async (t) => {
      if (!f.teacher) return;
      if (UI.ttPick && canEditAs(f.teacher, 'timetable')) { try { await ttPlaceUnit(f.teacher, t.dataset.day, Number(t.dataset.p), UI.ttPick); } catch (e) { /* reported */ } return; }
      const cell = t.closest('td');
      if (cell && cell.classList.contains('tt-empty')) { toast('Drag a subject from the list onto this slot, or tap a subject first and then tap the slot.', 'info', 3500); return; }
      openSlotPicker(f.teacher, t.dataset.day, Number(t.dataset.p));
    },
    print: () => { if (!f.teacher) { toast('Choose a teacher first.', 'info'); return; } printHtml(timetableSheetHtml([f.teacher]), { orientation: 'landscape' }); },
    bulk: () => openBulkPrint(),
    clearall: () => clearTeacherTimetable(f.teacher)
  });
}

function timetableRefresh() {
  const root = $('#view-timetable');
  const f = UI.f.timetable;
  const teachers = ttTeachers();
  $$('[data-act="mode"]', root).forEach((b) => { const on = b.dataset.mode === f.mode; b.classList.toggle('btn-primary', on); b.setAttribute('aria-selected', String(on)); });
  $('#tt-edit', root).hidden = f.mode !== 'edit';
  $('#tt-compare', root).hidden = f.mode !== 'compare';
  if (f.mode === 'compare') { ttCompareRefresh(teachers); return; }

  const scope = !isAdmin() && UI.teacher ? coordTeachers('Timetable') : null;
  const lock = scope && scope.length <= 1 ? scope[0] : '';
  if (scope && !scope.includes(f.teacher)) f.teacher = scope[0];
  fillSelect($('#tt-teacher', root), (scope || teachers).map((t) => ({ value: t, label: t })), f.teacher, scope ? null : 'Choose a teacher');
  $('#tt-teacher', root).disabled = !!lock;
  $('#tt-help', root).textContent = '';
  const gridEl = $('#tt-grid', root), checkEl = $('#tt-check', root);
  if (!f.teacher) {
    $('#tt-summary', root).textContent = `${teachers.length} teachers`;
    gridEl.innerHTML = `<div class="start-prompt"><h2>Choose a teacher</h2></div>`;
    checkEl.innerHTML = '';
    $('#tt-check-sum', root).textContent = '';
    $$('[data-act="print"],[data-act="clearall"]', root).forEach((b) => { b.disabled = true; });
    $('#tt-tray', root).innerHTML = '';
    return;
  }
  $$('[data-act="print"],[data-act="clearall"]', root).forEach((b) => { b.disabled = false; });
  const code = f.teacher;
  const map = slotsOfTeacher(S.timetable, code);
  const lessons = Object.values(map).filter((s) => (s.Entries || []).length).length;
  $('#tt-summary', root).innerHTML = `<b>${esc(fullName(code))}</b> &middot; ${lessons} lesson(s) placed`;
  gridEl.innerHTML = ttGridHtml(code, { editable: canEditAs(code, 'timetable') });
  $('#tt-tray', root).innerHTML = canEditAs(code, 'timetable') ? ttTrayHtml(code) : '';

  /* the assigned subjects, with whether each is in the timetable yet */
  const units = ttUnits(code);
  const placed = {};
  Object.values(map).forEach((s) => (s.Entries || []).forEach((e) => { (placed[e.AssignmentId] ||= []).push(slotKey(s.Day, s.Period)); }));
  const done = units.filter((u) => (placed[u.a.id] || []).length).length;
  $('#tt-check-sum', root).innerHTML = units.length
    ? `${done} of ${units.length} inserted ${done === units.length ? badge('All placed', 'ok') : badge(`${units.length - done} not placed yet`, 'warn')}`
    : '';
  const orphans = Object.values(map).flatMap((s) => (s.Entries || []).filter((e) => e.AssignmentId && !units.some((u) => u.a.id === e.AssignmentId)).map((e) => `${slotKey(s.Day, s.Period)} ${subjectName(e.SubjectID)} ${ttWho(e)}`));
  checkEl.innerHTML = `<table class="data"><thead><tr><th>Subject</th><th>Class / block</th><th>Venue</th><th class="num">Students</th><th class="num">Periods</th><th>Placed in</th><th>Status</th></tr></thead><tbody>
    ${units.map(({ a, e }) => {
      const at = placed[a.id] || [];
      return `<tr class="${at.length ? '' : 'row-warn'}"><td><b>${esc(subjectName(e.SubjectID))}</b></td><td>${esc(ttWhoLong(e))}</td>
        <td>${esc(e.Venue ? ttVenueLabel(e.Venue) || e.Venue : '-')}</td><td class="num">${assignmentStudentCount(a)}</td><td class="num">${at.length}</td>
        <td>${at.map((k) => `<span class="chip">${esc(k)}</span>`).join(' ') || '<span class="muted">-</span>'}</td>
        <td>${at.length ? badge('In timetable', 'ok') : badge('Not placed', 'warn')}</td></tr>`;
    }).join('') || `<tr><td colspan="7" class="empty">${esc(code)} has no subjects assigned yet. ${UI.teacher ? 'Add them in the My subjects tab.' : 'Assign them in the Subjects tab.'}</td></tr>`}</tbody></table>
    ${orphans.length ? `<p class="text-warn small">Placed in the timetable but no longer assigned: ${esc(orphans.join('; '))}. Open the slot to remove it.</p>` : ''}`;
}

/* ---------- fill a slot ---------- */

function openSlotPicker(code, day, period) {
  requireAs(code, 'timetable');
  const info = periodInfo(day, period);
  const dayName = (TT_DAYS.find((d) => d.id === day) || {}).name || day;
  const id = slotDocId(code, day, period);
  const existing = S.timetable.find((s) => s._id === id);
  const have = new Map(((existing && existing.Entries) || []).map((e) => [e.AssignmentId, e]));
  const units = ttUnits(code);
  const placedCount = {};
  S.timetable.filter((s) => s.TeacherCode === code).forEach((s) => (s.Entries || []).forEach((e) => { placedCount[e.AssignmentId] = (placedCount[e.AssignmentId] || 0) + 1; }));
  const orphan = [...have.values()].filter((e) => !units.some((u) => u.a.id === e.AssignmentId));
  const others = S.timetable.filter((s) => s.Day === day && s.Period === period && s.TeacherCode !== code);
  const rowHtml = (key, label, sub, venue, checked, extra = '') => `<div class="tt-pick-row ${checked ? 'on' : ''}" data-key="${esc(key)}">
      <label class="check tt-pick-main"><input type="checkbox" data-pick="${esc(key)}" ${checked ? 'checked' : ''}> <span><b>${label}</b><small class="muted"> ${sub}</small></span></label>
      <select class="cell-input tt-venue" data-venue="${esc(key)}" aria-label="Venue">${options(assignVenueOptions(venue), venue, { blank: 'No venue' })}</select>${extra}
      <div class="tt-warn small text-warn" data-warn="${esc(key)}"></div></div>`;
  const body = `
    <p class="muted">${esc(dayName)} &middot; period ${period} &middot; ${esc(timeSpan(info))} (${info.mins} min)</p>
    ${units.length || orphan.length ? `` : ''}
    <div id="tt-picks">
      ${units.map(({ a, e }) => {
        const cur = have.get(a.id);
        const n = placedCount[a.id] || 0;
        return rowHtml(a.id, `${esc(subjectName(e.SubjectID))} - ${esc(e.Class ? e.Class : ttWhoLong(e))}`, `${n ? `in ${n} period(s)` : 'not placed yet'}`, cur ? cur.Venue : e.Venue, !!cur);
      }).join('')}
      ${orphan.map((e) => rowHtml(e.AssignmentId, `${esc(subjectName(e.SubjectID))} - ${esc(ttWho(e))}`, '(assignment no longer exists - untick to remove)', e.Venue, true)).join('')}
      ${units.length || orphan.length ? '' : `<p class="empty">${esc(fullName(code))} has no subjects assigned yet. ${UI.teacher ? 'Add them in the My subjects tab first.' : 'Assign them in the Subjects tab first.'}</p>`}
    </div>
    <p class="muted small">The slot takes the colour of its subject (the admin can change subject colours in Settings).</p>`;
  const m = openModal({
    title: `${fullName(code)} - ${day} period ${period}`, wide: true, body,
    footer: [
      { label: 'Cancel' },
      ...(existing ? [{ label: 'Clear slot', kind: 'danger', onClick: async () => { await ttClearSlot(code, id, day, period); toast('Slot cleared.', 'success'); } }] : []),
      {
        label: 'Save slot', kind: 'primary',
        onClick: async () => {
          const entries = [];
          $$('.tt-pick-row', m.el).forEach((r) => {
            const key = r.dataset.key;
            if (!$('[data-pick]', r).checked) return;
            const venue = $('[data-venue]', r).value;
            const u = units.find((x) => x.a.id === key);
            const base = u ? u.e : have.get(key);
            if (base) entries.push({ ...base, AssignmentId: key, Venue: venue });
          });
          if (!entries.length) {
            if (existing) { await ttClearSlot(code, id, day, period); toast('Slot cleared.', 'success'); }
            return;
          }
          await saveAs('timetable', code, id, { TeacherCode: code, Day: day, Period: period, Entries: entries, Color: slotColorOf({ Entries: entries }) });
          toast(`${day} period ${period} saved.`, 'success');
        }
      }
    ],
    onOpen: (api) => {
      const root = api.el;
      const check = () => {
        $$('.tt-pick-row', root).forEach((r) => {
          const on = $('[data-pick]', r).checked;
          r.classList.toggle('on', on);
          const v = $('[data-venue]', r).value;
          const clash = on && v ? others.filter((s) => (s.Entries || []).some((e) => e.Venue === v)).map((s) => s.TeacherCode) : [];
          $('[data-warn]', r).textContent = clash.length ? `${ttVenueLabel(v) || v} is also used by ${uniq(clash).join(', ')} in this period.` : '';
        });
      };
      root.addEventListener('change', check);
      check();
    }
  });
  return m;
}

/** The subject list above the grid: every subject the teacher teaches, in its own colour. Drag it onto a slot. */
function ttTrayHtml(code) {
  const units = ttUnits(code);
  if (!units.length) return '';
  const placed = {};
  S.timetable.filter((s) => s.TeacherCode === code).forEach((s) => (s.Entries || []).forEach((e) => { placed[e.AssignmentId] = (placed[e.AssignmentId] || 0) + 1; }));
  if (UI.ttPick && !units.some((u) => u.a.id === UI.ttPick)) UI.ttPick = '';
  const chips = units.map(({ a, e }) => {
    const c = subjectColor(e.SubjectID, code, e.Grade);
    return `<button type="button" class="tt-chip ${UI.ttPick === a.id ? 'on' : ''}" draggable="true" data-act="chip" data-chip="${esc(a.id)}" style="background:${c};color:${textOn(c)}" title="${esc(subjectName(e.SubjectID) + ' - ' + ttWhoLong(e))}"><b>${esc(subjectName(e.SubjectID))}</b> ${esc(ttWho(e))}<small>${placed[a.id] || 0}x</small></button>`;
  }).join('');
  const mine = isAdmin() || (!!UI.teacher && UI.teacher.code === code);
  return `<div class="tt-tray"><div class="tt-tray-h"><b>Subjects</b><span class="muted small">${UI.ttPick ? 'Tap slots to place the chosen subject. Tap it again to stop.' : 'Drag onto a slot, or tap a subject and then the slots.'}</span>${mine ? '<button type="button" class="btn btn-sm tt-colours" data-act="tcolors">Colours</button>' : ''}</div><div class="tt-chips">${chips}</div></div>`;
}

/** Saves one teacher's own subject colours (map: "ISL|10" -> "#aabbcc"). The admin writes the settings row; a teacher uses a checked database function. */
async function saveTeacherColors(code, map) {
  if (isAdmin()) {
    const cur = { ...teacherColorDoc() };
    delete cur._id;
    if (Object.keys(map).length) cur[code] = map; else delete cur[code];
    await saveDoc('settings', 'tcolors', cur);
  } else {
    if (!UI.teacher || UI.teacher.code !== code) throw new Error('You can only change your own colours.');
    await store.tcolorsSave(map, UI.teacher.code, UI.teacher.pass);
  }
}

/** Each teacher picks a colour per subject and grade. Only that teacher's own timetable changes. */
function openTeacherColors(code) {
  if (!code) { toast('Choose a teacher first.', 'info'); return null; }
  if (!(isAdmin() || (UI.teacher && UI.teacher.code === code))) { toast('You can only change your own colours.', 'error'); return null; }
  const seen = new Map();
  ttUnits(code).forEach(({ e }) => { const k = tcKey(e.SubjectID, e.Grade); if (!seen.has(k)) seen.set(k, { key: k, sid: e.SubjectID, grade: Number(e.Grade) || '' }); });
  const list = [...seen.values()];
  if (!list.length) { toast('No subjects assigned yet.', 'info'); return null; }
  const pending = {};
  const rowHtml = (r) => {
    const c = subjectColor(r.sid, code, r.grade);
    return `<div class="scolor" data-tr="${esc(r.key)}"><input type="color" class="color-input" data-tck="${esc(r.key)}" value="${esc(c)}" aria-label="Colour for ${esc(subjectName(r.sid))}${r.grade ? ' grade ' + r.grade : ''}"><span><b>${esc(r.sid)}</b> ${esc(subjectName(r.sid))}${r.grade ? ` <small class="muted">Grade ${r.grade}</small>` : ''}</span><button type="button" class="btn btn-sm" data-tcreset="${esc(r.key)}">Use default</button></div>`;
  };
  const m = openModal({
    title: `Subject colours - ${fullName(code)}`,
    body: `<p class="muted small">Pick a colour for each subject and grade. It only changes how your own timetable looks. Nobody else's timetable changes.</p><div class="scolor-grid" id="tc-list">${list.map(rowHtml).join('')}</div>`,
    footer: [
      { label: 'Use default for all', onClick: async (api) => {
        list.forEach((r) => { pending[r.key] = null; const i = $(`[data-tck="${CSS.escape(r.key)}"]`, api.body); if (i) i.value = subjectColor(r.sid); });
        return false;
      } },
      { label: 'Cancel' },
      { label: 'Save', kind: 'primary', onClick: async () => {
        const next = { ...(teacherColorDoc()[code] || {}) };
        Object.entries(pending).forEach(([k, v]) => { if (v) next[k] = v; else delete next[k]; });
        await saveTeacherColors(code, next);
        toast('Colours saved.', 'success', 1600);
      } }
    ],
    onOpen: (api) => {
      api.body.addEventListener('input', (e) => { const k = e.target.dataset && e.target.dataset.tck; if (k) pending[k] = e.target.value; });
      api.body.addEventListener('click', (e) => {
        const b = e.target.closest('[data-tcreset]');
        if (!b) return;
        const r = list.find((x) => x.key === b.dataset.tcreset);
        pending[r.key] = null;
        const i = $(`[data-tck="${CSS.escape(r.key)}"]`, api.body);
        if (i) i.value = subjectColor(r.sid);
      });
    }
  });
  return m;
}

/** Adds one assigned subject to a slot (the slot takes the subject colour). */
async function ttPlaceUnit(code, day, period, aid) {
  const u = ttUnits(code).find((x) => x.a.id === aid);
  if (!u) return;
  requireAs(code, 'timetable');
  const id = slotDocId(code, day, period);
  const ex = S.timetable.find((x) => x._id === id);
  const entries = [...((ex && ex.Entries) || [])];
  if (entries.some((e) => e.AssignmentId === aid)) { toast('Already in this slot.', 'info', 1800); return; }
  entries.push({ ...u.e, AssignmentId: aid });
  const v = u.e.Venue;
  const clash = v ? S.timetable.filter((s) => s.Day === day && s.Period === period && s.TeacherCode !== code && (s.Entries || []).some((e) => e.Venue === v)).map((s) => s.TeacherCode) : [];
  await saveAs('timetable', code, id, { TeacherCode: code, Day: day, Period: period, Entries: entries, Color: slotColorOf({ Entries: entries }) });
  toast(clash.length ? `Placed, but ${ttVenueLabel(v) || v} is also used by ${uniq(clash).join(', ')} then.` : `${subjectName(u.e.SubjectID)} ${ttWho(u.e)}: ${day} period ${period}`, clash.length ? 'info' : 'success', clash.length ? 5000 : 1600);
}

/** Moves the lessons of one slot to another slot (added to what is already there). */
async function ttMoveSlot(code, from, to) {
  if (from.day === to.day && from.p === to.p) return;
  requireAs(code, 'timetable');
  const src = S.timetable.find((x) => x._id === slotDocId(code, from.day, from.p));
  if (!src || !(src.Entries || []).length) return;
  const tid = slotDocId(code, to.day, to.p);
  const dst = S.timetable.find((x) => x._id === tid);
  const entries = [...((dst && dst.Entries) || [])];
  (src.Entries || []).forEach((e) => { if (!entries.some((x) => x.AssignmentId === e.AssignmentId)) entries.push(e); });
  await saveAs('timetable', code, tid, { TeacherCode: code, Day: to.day, Period: to.p, Entries: entries, Color: slotColorOf({ Entries: entries }) });
  await ttClearSlot(code, src._id, from.day, from.p);
  toast(`Moved to ${to.day} period ${to.p}.`, 'success', 1600);
}

const ttClearSlot = (code, id, day, period) => removeAs('timetable', code, id, { TeacherCode: code, Day: day, Period: period, Entries: [] });

async function clearTeacherTimetable(code) {
  if (!code) return;
  const mine = S.timetable.filter((s) => s.TeacherCode === code);
  if (!mine.length) { toast('This timetable is already empty.', 'info'); return; }
  const ok = await confirmDialog(`Clear all ${mine.length} filled slot(s) of <b>${esc(fullName(code))}</b>? The teaching assignments stay.`, { danger: true, okLabel: 'Clear timetable' });
  if (!ok) return;
  try {
    await writeAs(code, () => store.batch(mine.map((s) => (isAdmin()
      ? { type: 'delete', col: COL.timetable, id: s._id }
      : { type: 'set', col: COL.timetable, id: s._id, data: { TeacherCode: code, Day: s.Day, Period: s.Period, Entries: [], ...passFor(code) } }))), 'timetable');
    logActivity('timetable.clear', `Cleared the whole timetable (${mine.length} slot(s))${isAdmin() ? ' of ' + code : ''}`, { teacher: code });
    toast('Timetable cleared.', 'success');
  } catch (e) { /* reported */ }
}

/* ---------- bulk print ---------- */

function openBulkPrint() {
  const teachers = ttTeachers();
  const count = (code) => Object.values(slotsOfTeacher(S.timetable, code)).filter((s) => (s.Entries || []).length).length;
  const m = openModal({
    title: 'Print timetables', wide: true,
    body: `<div class="toolbar"><button type="button" class="btn btn-sm" data-sel="all">Select all</button><button type="button" class="btn btn-sm" data-sel="filled">Only with lessons</button><button type="button" class="btn btn-sm" data-sel="none">None</button><span class="spacer"></span><span class="muted" id="bp-n"></span></div>
      <div class="check-grid check-wrap tt-bulk">${teachers.map((t) => `<label class="check" title="${esc(fullName(t))}"><input type="checkbox" data-bp="${esc(t)}" ${UI.f.timetable.bulk.includes(t) ? 'checked' : ''}> <b>${esc(t)}</b> <small class="muted">${count(t)}</small></label>`).join('')}</div>`,
    footer: [
      { label: 'Cancel' },
      {
        label: 'Print selected', kind: 'primary',
        onClick: () => {
          const sel = $$('[data-bp]:checked', m.el).map((i) => i.dataset.bp);
          if (!sel.length) { toast('Tick at least one teacher.', 'error'); return false; }
          UI.f.timetable.bulk = sel;
          setTimeout(() => printHtml(timetableSheetHtml(sel), { orientation: 'landscape' }), 50);
          return true;
        }
      }
    ],
    onOpen: (api) => {
      const root = api.el;
      const n = () => { $('#bp-n', root).textContent = `${$$('[data-bp]:checked', root).length} selected`; };
      root.addEventListener('change', n);
      root.addEventListener('click', (e) => {
        const b = e.target.closest('[data-sel]');
        if (!b) return;
        $$('[data-bp]', root).forEach((i) => { i.checked = b.dataset.sel === 'all' || (b.dataset.sel === 'filled' && count(i.dataset.bp) > 0); });
        n();
      });
      n();
    }
  });
  return m;
}

/* ---------- compare up to five teachers ---------- */

function ttCompareRefresh(teachers) {
  const root = $('#view-timetable');
  const f = UI.f.timetable;
  f.compare = f.compare.filter((c) => teachers.includes(c));
  const full = f.compare.length >= 5;
  $('#tt-pick', root).innerHTML = teachers.map((t) => `<label class="check" title="${esc(fullName(t))}"><input type="checkbox" data-cmp="${esc(t)}" ${f.compare.includes(t) ? 'checked' : ''} ${full && !f.compare.includes(t) ? 'disabled' : ''}> <b>${esc(t)}</b></label>`).join('');
  $('#tt-onlyfree', root).checked = f.cmpOnlyFree;
  const codes = f.compare;
  const out = $('#tt-cmp-grid', root), list = $('#tt-cmp-list', root);
  if (codes.length < 2) {
    $('#tt-cmp-sum', root).textContent = `${codes.length} of 5 chosen`;
    out.innerHTML = `<div class="start-prompt"><h2>Choose two to five teachers</h2></div>`;
    list.innerHTML = '';
    return;
  }
  const res = compareTimetables(S.timetable, codes);
  const empty = codes.filter((c) => !S.timetable.some((s) => s.TeacherCode === c && (s.Entries || []).length));
  const allFree = Object.entries(res).filter(([, r]) => r.all).map(([k]) => k);
  $('#tt-cmp-sum', root).innerHTML = `${codes.length} of 5 chosen &middot; <b>${allFree.length}</b> slot(s) where everyone is free`;
  const head = TT_PERIOD_NUMBERS.map((n) => { const i = periodInfo('Mo', n); return `<th scope="col"><div class="tt-pn">${n}</div><div class="tt-pt">${esc(timeSpan(i))}</div></th>`; }).join('');
  const rows = TT_DAYS.map((d) => `<tr><th scope="row" class="tt-day"><span class="tt-day-s">${d.id}</span><span class="tt-day-f">${d.name}</span></th>${TT_PERIOD_NUMBERS.map((n) => {
    const info = periodInfo(d.id, n);
    if (info.kind === 'none') return '<td class="tt-cell tt-none"></td>';
    if (info.kind === 'break') return '<td class="tt-cell tt-break"><span class="tt-brk">Break</span></td>';
    const r = res[slotKey(d.id, n)];
    const dim = f.cmpOnlyFree && !r.all;
    const own = `<span class="tt-own">${esc(timeSpan(info))}</span>`;
    if (r.all) return `<td class="tt-cell tt-allfree"><span class="tt-free-t">All free</span>${d.id === 'Fr' ? own : ''}</td>`;
    return `<td class="tt-cell tt-part ${dim ? 'tt-dim' : ''}"><span class="tt-free-n">${r.free.length} / ${codes.length} free</span><span class="tt-busy">busy: ${esc(r.busy.join(', '))}</span>${d.id === 'Fr' ? own : ''}</td>`;
  }).join('')}</tr>`).join('');
  out.innerHTML = `<table class="tt-grid tt-cmp"><thead><tr><th class="tt-corner"></th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
  list.innerHTML = `${empty.length ? `<p class="text-warn small">${esc(empty.join(', '))} ${empty.length === 1 ? 'has' : 'have'} no lessons placed yet, so ${empty.length === 1 ? 'counts' : 'count'} as free everywhere.</p>` : ''}
    <h3 class="tt-h3">Slots where all ${codes.length} teachers are free</h3>
    <div>${allFree.map((k) => { const d = TT_DAYS.find((x) => x.id === k.slice(0, 2)); const n = Number(k.slice(2)); const i = periodInfo(d.id, n); return `<span class="chip chip-free" title="${esc(d.name)} ${esc(timeSpan(i))}">${esc(d.id)} P${n} <small>${esc(timeSpan(i))}</small></span>`; }).join(' ') || '<span class="muted">No slot is free for all of them.</span>'}</div>`;
}

VIEWS.timetable = { build: timetableBuild, refresh: timetableRefresh };

/* =====================================================================
   10. Printable sheets and CSV exports
   ===================================================================== */

const SCHOOL = 'IISM';
const printedOn = () => new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const byClassName = (a, b) => natCompare(a.Class, b.Class) || natCompare(a.Name, b.Name);

function sheetHead(title, subtitle) {
  return `<header class="sheet-head"><div><div class="sheet-school">${SCHOOL}</div><h1>${esc(title)}</h1>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div><div class="sheet-date">Printed ${esc(printedOn())}</div></header>`;
}

function simpleTable(headers, rows, { numbered = false, emptyText = 'Nothing to show.' } = {}) {
  const head = (numbered ? '<th class="num">#</th>' : '') + headers.map((h) => `<th>${esc(h)}</th>`).join('');
  const body = rows.map((r, i) => `<tr>${numbered ? `<td class="num">${i + 1}</td>` : ''}${r.map((v) => `<td>${v === null || v === undefined ? '' : v}</td>`).join('')}</tr>`).join('')
    || `<tr><td colspan="${headers.length + (numbered ? 1 : 0)}" class="empty">${esc(emptyText)}</td></tr>`;
  return `<table class="sheet-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/* ---------- student lists ---------- */

/**
 * Split a name list into sections so every class (or, when a subject is chosen without a group,
 * every group) gets its own header, count and numbering.
 */
function listSections(list, { subject = '', group = '', flat = false } = {}) {
  if (flat) return [{ key: '', label: '', students: list }];
  const byGroup = !!subject && !group && subjectIsGroupBased(subject);
  const map = new Map();
  list.forEach((s) => {
    const key = byGroup ? String((s.EnrolledSubjects || {})[subject] ?? '') : String(s.Class || '');
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(s);
  });
  const keys = [...map.keys()].sort(natCompare);
  if (!keys.length) return [{ key: '', label: '', students: [] }];
  return keys.map((k) => ({ key: k, label: byGroup ? `${subject} - ${blockLabel(subject, k, '')}` : `Class ${k || '?'}`, students: map.get(k) }));
}

/**
 * The teacher line printed on top of a name list: the subject teacher(s) for a subject, group or teacher list,
 * or the homeroom teacher when the list is of one class.
 */
function sectionTeacherLine(students, opts = {}) {
  if (opts.teacher) return `Teacher: ${fullName(opts.teacher)}`;
  if (opts.subject) {
    const codes = uniq(students.flatMap((st) => teacherCodesFor(st, opts.subject)));
    return codes.length ? `Teacher: ${codes.map(fullName).join(', ')}` : '';
  }
  const classes = uniq(students.map((st) => st.Class));
  return classes.length === 1 ? homeroomLine(classes[0]) : '';
}
/** Invigilator names, printed below a name list: full names with a signature box. */
function invigilationBlockHtml(codes) {
  const list = uniq(codes || []).sort(natCompare);
  const rows = list.length
    ? list.map((k) => [esc(fullName(k)), esc(k), ''])
    : [['', '', ''], ['', '', '']];
  return `<div class="sheet-inv"><h2>Invigilation</h2>${simpleTable(['Invigilator', 'Code', 'Signature'], rows)}</div>`;
}

function studentListSheet(list, title, subtitle, opts = {}) {
  const extra = opts.extra;
  const headers = ['StudentID', 'Name', 'Gender', 'Class', ...(extra ? [extra.header] : []), 'Signature'];
  const sections = listSections(list, opts);
  return sections.map((sec) => {
    const rows = sec.students.map((st) => [esc(st.StudentID), esc(st.Name), esc(st.Gender), esc(st.Class), ...(extra ? [esc(extra.map[st.StudentID] || '')] : []), '']);
    const tl = sectionTeacherLine(sec.students, opts);
    return `<section class="sheet">${sheetHead(title, [subtitle, sec.label].filter(Boolean).join(' - '))}${tl ? `<p class="sheet-teacher">${esc(tl)}</p>` : ''}<p class="sheet-meta">${sec.students.length} student(s)${sections.length > 1 ? ` in ${esc(sec.label)} (${list.length} in total)` : ''}</p>${simpleTable(headers, rows, { numbered: true, emptyText: 'No students match.' })}${opts.invigilators ? invigilationBlockHtml(opts.invigilators) : ''}</section>`;
  }).join('');
}
/* ---------- teacher sheet ---------- */

function teacherUnits(code) {
  const c = ctx();
  const w = workload()[code];
  if (!w) return [];
  const venues = {};
  S.assignments.filter((a) => a.TeacherCode === code && a.Venue).forEach((a) => {
    const cls = normalizeClassId(a.Class, Object.keys(c.classById));
    venues[a.Group ? `${a.SubjectID}|G${a.Grade}|${a.Group}` : `${a.SubjectID}|C${cls}`] = a.Venue;
  });
  return [...w.units.entries()].map(([key, u]) => ({ label: u.label, students: u.students.size, venue: venues[key] || '' })).sort((a, b) => natCompare(a.label, b.label));
}

function teacherSheetHtml(code) {
  const c = ctx();
  const st = c.staffByCode[code] || { Name: code, Role: '' };
  const w = workload()[code];
  const units = teacherUnits(code);
  const hr = homeroomClassesOf(code).map((x) => x.ClassID);
  const teach = simpleTable(seesStudents() ? ['Subject / group', 'Students', 'Venue'] : ['Subject / group', 'Venue'], units.map((u) => (seesStudents() ? [esc(u.label), u.students, esc(u.venue)] : [esc(u.label), esc(u.venue)])), { emptyText: 'No teaching allocation recorded.' });
  return `<section class="sheet">${sheetHead(`${st.Name} (${code})`, `${st.Role}${hr.length ? ' - Homeroom ' + hr.join(', ') : ''}`)}
    <p class="sheet-meta">${seesStudents() ? `${w ? w.students.size : 0} unique students &middot; ` : ''}${units.length} subject/block units &middot; ${w ? w.classes.size : 0} classes</p>
    <h2>Teaching allocation</h2>${teach}</section>`;
}

/** Exam invigilation schedule of one teacher (printed from the Exams tab). */
function invigilationSheetHtml(code) {
  const c = ctx();
  const st = c.staffByCode[code] || { Name: code, Role: '' };
  const duties = examsForInvigilator(c, code);
  const inv = simpleTable(['Date', 'Time', 'Exam', 'Grade', 'Venue', 'Students'], duties.map((e) => [esc(fmtDate(e.Date)), `${esc(e.StartTime)} - ${esc(e.EndTime)}`, esc(examLabel(e)), esc(e.Grade),
    esc(examVenueText(e, c)), (e.AssignedStudentIDs || []).length]), { emptyText: 'No invigilation duties.' });
  return `<section class="sheet">${sheetHead(`Invigilation - ${st.Name} (${code})`, st.Role || '')}
    <p class="sheet-meta">${duties.length} duty(ies)</p>${inv}</section>`;
}
/* ---------- student subject list + exam slip ---------- */

function studentSubjectRows(sid) {
  const c = ctx();
  const st = c.studentById[sid];
  if (!st) return [];
  const ev = c.evals[sid];
  const order = SUBJECT_ORDER();
  return Object.keys(st.EnrolledSubjects || {}).sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99)).map((n) => {
    const g = st.EnrolledSubjects[n];
    const sub = c.subjectByName[n];
    return { name: n, id: sub ? sub.SubjectID : '', group: shownGroup(st, n), teachers: teachersFor(c, st, n, g), core: ev.req.core.includes(n), extra: ev.extras.includes(n), notOffered: ev.notOffered.includes(n) };
  });
}

function studentInfoLine(st, ev) {
  return [`ID ${st.StudentID}`, `Class ${st.Class}`, `Grade ${st.Grade}`, ev.req.stream || st.Stream || '', st.IntensiveEnglish ? 'Intensive English' : ''].filter(Boolean).join(' - ');
}

function studentSubjectSheetHtml(sid) {
  const c = ctx();
  const st = c.studentById[sid];
  if (!st) return '';
  const ev = c.evals[sid];
  const rows = studentSubjectRows(sid).map((r) => [esc(r.id), esc(r.name) + (r.extra ? ' <span class="tag-extra">Extra</span>' : ''), esc(r.teachers.map(fullName).join(', '))]);
  const missing = !ev.hasException && ev.missing.length ? `<p class="sheet-warn">Still to be chosen: ${esc(ev.missing.map(missingLabel).join('; '))}</p>` : '';
  const hr = homeroomLine(st.Class);
  return `<section class="sheet">${sheetHead(`Subject list - ${st.Name}`, studentInfoLine(st, ev))}
    ${hr ? `<p class="sheet-teacher">${esc(hr)}</p>` : ''}
    <p class="sheet-meta">${ev.count} subject(s)${ev.extras.length ? `, including ${ev.extras.length} extra` : ''}</p>
    ${simpleTable(['ID', 'Subject', 'Teacher'], rows, { numbered: true, emptyText: 'No subjects enrolled.' })}${missing}</section>`;
}
function slipHtml(sid) {
  const c = ctx();
  const st = c.studentById[sid];
  if (!st) return '';
  const exams = examsForStudent(c, sid);
  const shortDate = (iso) => { const d = new Date(iso + 'T00:00:00'); return Number.isNaN(d.getTime()) ? esc(iso) : esc(d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })); };
  const rows = exams.map((e) => {
    const inv = (e.InvigilatorTeacherCodes || []).map(fullName).join(', ');
    return [`${shortDate(e.Date)}<div class="slip-inv">${esc(e.StartTime)}-${esc(e.EndTime)}</div>`, esc(examLabel(e)),
      esc(((id) => (c.venueById[id] || {}).Name || id || '')(examVenueOf(e, c, sid))) + (inv ? `<div class="slip-inv">Invigilator: ${esc(inv)}</div>` : '')];
  });
  return `<article class="slip">
    <div class="slip-head"><span class="sheet-school">${SCHOOL}</span><span>Personal exam slip</span></div>
    <h3>${esc(st.Name)}</h3><p class="slip-meta">${esc(studentInfoLine(st, c.evals[sid]))}</p>
    ${simpleTable(['Date and time', 'Paper', 'Venue and invigilator'], rows, { emptyText: 'No exams scheduled yet.' })}
  </article>`;
}

function slipPagesHtml(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 4) out.push(`<section class="slip-page">${ids.slice(i, i + 4).map(slipHtml).join('')}</section>`);
  return out.join('') || '<p>No students.</p>';
}

/* =====================================================================
   11. Exports view
   ===================================================================== */

const EX = { list: { cls: '', grade: '', subject: '', group: '', sorts: defaultSorts() }, teacher: '', student: '', batch: { kind: 'class', value: '' } };
const PREVIEW_LIMIT = 300;

function resolveStudent(val) {
  const v = String(val || '').trim();
  if (!v) return null;
  const c = ctx();
  return c.studentById[v] || c.studentById[v.toUpperCase()] || S.students.find((s) => s.Name.toLowerCase() === v.toLowerCase()) || null;
}

function exportList() {
  const f = EX.list;
  const grouped = !!f.subject && subjectIsGroupBased(f.subject);
  const group = grouped ? f.group : '';
  const list = filterStudents({ cls: f.cls, grade: f.grade, subject: f.subject, group, stream: '', status: '', q: '', sorts: f.sorts });
  const bits = [];
  if (f.cls) bits.push('Class ' + f.cls);
  if (f.grade) bits.push('Grade ' + f.grade);
  if (f.subject) bits.push(f.subject + (group ? ' group ' + group : ''));
  return { list, subject: f.subject, group, cls: f.cls, flat: !f.sorts.length || f.sorts[0].key !== 'class', title: 'Student list', subtitle: bits.join(' - ') || 'All students' };
}
function batchStudentIds() {
  const c = ctx();
  const { kind, value } = EX.batch;
  if (!value) return [];
  const list = kind === 'grade' ? S.students.filter((x) => String(x.Grade) === String(value)) : (c.studentsByClass[value] || []);
  return list.slice().sort(byClassName).map((x) => x.StudentID);
}
function exportsBuild() {
  const root = $('#view-exports');
  root.innerHTML = `
    <section class="panel admin-only" id="xz">
      <div class="panel-head"><h2>Download everything</h2></div>
      <p class="muted small">One Excel file with a sheet for every list. The JSON backup is the file used to restore the data. The free Supabase plan has no automatic backup, so download both now and then.</p>
      <div class="btn-row"><button class="btn btn-primary" data-act="xz-all">Download all (Excel)</button><button class="btn" data-act="xz-json">Backup (JSON)</button></div>
    </section>

    <section class="panel" id="xa">
      <div class="panel-head"><h2>Student name lists</h2></div>
      <div class="form-grid">
        <div><label class="lbl" for="xa-cls">Class</label><select id="xa-cls" class="cell-input"></select></div>
        <div><label class="lbl" for="xa-grade">Grade</label><select id="xa-grade" class="cell-input"></select></div>
        <div><label class="lbl" for="xa-subject">Subject</label><select id="xa-subject" class="cell-input"></select></div>
        <div><label class="lbl" for="xa-group">Block</label><select id="xa-group" class="cell-input"></select></div>
        <div class="full"><span class="lbl">Order of the names</span><div id="xa-sorts" class="sort-box"></div></div>
      </div>
      <div class="btn-row"><button class="btn btn-primary" data-act="xa-print">Preview and print</button><span class="muted" id="xa-info"></span></div>
      <div class="preview" id="xa-prev"></div>
    </section>

    <section class="panel" id="xb">
      <div class="panel-head"><h2>Teacher schedule</h2></div>
      <div class="form-grid"><div><label class="lbl" for="xb-teacher">Teacher</label><select id="xb-teacher" class="cell-input"></select></div></div>
      <div class="btn-row"><button class="btn btn-primary" data-act="xb-print">Print / PDF</button><button class="btn" data-act="xb-all">Print all teachers</button></div>
      <div class="preview" id="xb-prev"></div>
    </section>

    <section class="panel" id="xc">
      <div class="panel-head"><h2>Student subject list</h2></div>
      <div class="form-grid">
        <div class="full"><label class="lbl" for="xc-student">Student (ID or name)</label><input id="xc-student" class="cell-input" list="dl-xc" placeholder="e.g. IS0000" autocomplete="off"><datalist id="dl-xc"></datalist></div>
      </div>
      <div class="btn-row"><button class="btn btn-primary" data-act="xc-subjects">Print subject list</button></div>
      <div class="preview" id="xc-prev"></div>
      <h3>Print for a whole class or grade</h3>
      <div class="form-grid">
        <div><label class="lbl" for="xc-kind">Scope</label><select id="xc-kind" class="cell-input"><option value="class">Class</option><option value="grade">Grade</option></select></div>
        <div><label class="lbl" for="xc-value">Choose</label><select id="xc-value" class="cell-input"></select></div>
      </div>
      <div class="btn-row"><button class="btn" data-act="xc-bsubjects">Print subject lists</button><span class="muted" id="xc-binfo"></span></div>
    </section>`;

  const f = EX.list;
  [['#xa-cls', 'cls'], ['#xa-grade', 'grade'], ['#xa-subject', 'subject'], ['#xa-group', 'group']].forEach(([id, k]) =>
    $(id, root).addEventListener('change', (e) => { f[k] = e.target.value; if (k === 'subject') f.group = ''; exportsRefresh(); }));
  sortBuilder($('#xa-sorts', root), f.sorts, () => exportsRefresh());
  $('#xb-teacher', root).addEventListener('change', (e) => { EX.teacher = e.target.value; exportsRefresh(); });
  $('#xc-student', root).addEventListener('input', debounce((e) => { EX.student = e.target.value; exportsRefresh(); }, 150));
  $('#xc-kind', root).addEventListener('change', (e) => { EX.batch.kind = e.target.value; EX.batch.value = ''; exportsRefresh(); });
  $('#xc-value', root).addEventListener('change', (e) => { EX.batch.value = e.target.value; exportsRefresh(); });

  bindActions(root, {
    'xz-all': () => downloadAll(),
    'xz-json': () => downloadBackup(),
    'xa-print': () => { const x = exportList(); previewStudentList(x.list, x.title, x.subtitle, { subject: x.subject, group: x.group, flat: x.flat }); },
    'xb-print': () => { if (EX.teacher) printHtml(teacherSheetHtml(EX.teacher)); else toast('Choose a teacher first.', 'error'); },
    'xb-all': () => {
      const W = workload();
      const codes = S.staff.map((x) => x.TeacherCode).filter((k) => W[k] && W[k].units.size);
      if (!codes.length) { toast('No teaching data yet.', 'info'); return; }
      printHtml(codes.map(teacherSheetHtml).join(''));
    },
    'xc-subjects': () => { const x = resolveStudent(EX.student); if (x) printHtml(studentSubjectSheetHtml(x.StudentID)); else toast('Enter a valid StudentID first.', 'error'); },
    'xc-bsubjects': () => { const ids = batchStudentIds(); if (ids.length) printHtml(ids.map(studentSubjectSheetHtml).join('')); else toast('Choose a class or grade with students.', 'error'); }
  });
}
function exportsRefresh() {
  const f = EX.list;
  if (UI.exportsPreset) {
    const p = UI.exportsPreset; UI.exportsPreset = null;
    if (p.student) { EX.student = p.student; setTimeout(() => $('#xc') && $('#xc').scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }
  }
  /* A */
  fillSelect($('#xa-cls'), S.classes.map((x) => x.ClassID), f.cls, 'All classes');
  fillSelect($('#xa-grade'), GRADES.map(String), f.grade, 'All grades');
  fillSelect($('#xa-subject'), S.subjects.map((x) => x.Name), f.subject, 'All subjects');
  const grouped = !!f.subject && subjectIsGroupBased(f.subject);
  fillSelect($('#xa-group'), grouped ? blockChoices(f.subject, '', '') : [], grouped ? f.group : '', grouped ? 'All blocks' : 'Block (block subjects)');
  $('#xa-group').disabled = !grouped;
  const x = exportList();
  $('#xa-info').textContent = `${x.list.length} student(s) - ${x.subtitle}`;
  $('#xa-prev').innerHTML = studentListSheet(x.list.slice(0, PREVIEW_LIMIT), x.title, x.subtitle, { subject: x.subject, group: x.group, flat: x.flat }) + (x.list.length > PREVIEW_LIMIT ? `<p class="muted small">First ${PREVIEW_LIMIT} of ${x.list.length}.</p>` : '');

  /* B */
  fillSelect($('#xb-teacher'), teacherOptions(S.staff), EX.teacher, 'Choose a teacher');
  $('#xb-prev').innerHTML = EX.teacher ? teacherSheetHtml(EX.teacher) : '<p class="muted">Choose a teacher to preview the sheet.</p>';

  /* C */
  const dl = $('#dl-xc');
  if (dl.dataset.n !== String(S.students.length)) { dl.innerHTML = S.students.map((st) => `<option value="${esc(st.StudentID)}">${esc(st.Name)} (${esc(st.Class)})</option>`).join(''); dl.dataset.n = String(S.students.length); }
  if ($('#xc-student') !== document.activeElement) $('#xc-student').value = EX.student;
  const st = resolveStudent(EX.student);
  $('#xc-prev').innerHTML = st ? studentSubjectSheetHtml(st.StudentID) : '<p class="muted">Enter a StudentID to preview the subject list.</p>';
  $('#xc-kind').value = EX.batch.kind;
  const bopts = EX.batch.kind === 'class' ? S.classes.map((x2) => x2.ClassID) : GRADES.map(String);
  fillSelect($('#xc-value'), bopts, EX.batch.value, 'Choose');
  const n = batchStudentIds().length;
  $('#xc-binfo').textContent = EX.batch.value ? `${n} student(s) in scope` : '';
}
VIEWS.exports = { build: exportsBuild, refresh: exportsRefresh };

/* =====================================================================
   12. Audit and cross-check
   ===================================================================== */

const AUDIT_MODES = [
  ['all', 'All issues'], ['missing', 'Missing required subjects'], ['extra', 'Taking extra subjects'], ['exception', 'Manual exceptions'], ['notoffered', 'Subject not offered to grade/class'], ['notie', 'IE subjects, not an IE student'], ['nostream', 'No stream set']
];
const AUD = { A: { kind: 'subject', value: '' }, B: { kind: 'subject', value: '' }, sort: 'class' };
const KIND_LABEL = { teacher: 'Teacher', subject: 'Subject', group: 'Subject + Block', class: 'Class', exam: 'Exam' };

function auditRows() {
  const f = UI.f.audit;
  const c = ctx();
  const rows = S.students.filter((s) => (!f.cls || s.Class === f.cls) && (!f.grade || String(s.Grade) === f.grade)).filter((s) => {
    const i = c.evals[s.StudentID].issues;
    switch (f.mode) {
      case 'missing': return i.missing;
      case 'extra': return i.extra;
      case 'exception': return i.exception;
      case 'notoffered': return i.notOffered;
      case 'notie': return ctx().evals[s.StudentID].notIE.length > 0;
      case 'nostream': return i.noStream;
      default: return i.missing || i.extra || i.exception || i.noStream || i.ieConflict || i.notOffered;
    }
  });
  return sortStudents(rows, f.sort);
}

function auditDetail(s) {
  const ev = ctx().evals[s.StudentID];
  const parts = [];
  if (ev.issues.noStream) parts.push('No stream set for this class');
  if (ev.missing.length) parts.push(`${ev.hasException ? 'Waived' : 'Missing'}: ${ev.missing.map(missingLabel).join('; ')}`);
  if (ev.extras.length) parts.push(`Extra: ${ev.extras.join(', ')}`);
  if (ev.ieConflicts.length) parts.push(`IE conflict: ${ev.ieConflicts.join(', ')}`);
  if (ev.notIE.length) parts.push(`Not an IE student but enrolled in: ${ev.notIE.join(', ')}`);
  if (ev.notOffered.length) parts.push(`Not offered to this grade/class: ${ev.notOffered.join(', ')}`);
  if (ev.hasException) parts.push('Approved exception');
  if (ev.hasNotes) parts.push(`Note: ${s.SubjectOverrideNotes}`);
  return parts;
}

function auditBuild() {
  const root = $('#view-audit');
  root.innerHTML = `
    <section class="panel" id="au-health">
      <div class="panel-head"><h2>Enrollment health report</h2><span class="panel-sub">Check every student against the curriculum rules</span></div>
      <div class="btn-row" id="au-modes" role="group" aria-label="Report type"></div>
      <div class="toolbar">
        <select id="au-cls" class="cell-input" aria-label="Class"></select>
        <select id="au-grade" class="cell-input" aria-label="Grade"></select>
        <select id="au-sort" class="cell-input" aria-label="Sort names">${sortOptionsHtml(UI.f.audit.sort)}</select>
        <span class="muted" id="au-summary"></span><span class="spacer"></span>
        <button class="btn" data-act="au-print">Print / PDF</button>
      </div>
      <div class="table-wrap" id="au-table"></div>
    </section>

    <section class="panel" id="au-compare">
      <div class="panel-head"><h2>Two-list comparison</h2><span class="panel-sub">See who is in both lists, and who is in only one</span></div>
      <div class="compare-grid">
        <div class="compare-pick"><h3>List A</h3><select id="cmp-A-kind" class="cell-input" aria-label="List A type"></select><select id="cmp-A-value" class="cell-input" aria-label="List A value"></select></div>
        <div class="compare-pick"><h3>List B</h3><select id="cmp-B-kind" class="cell-input" aria-label="List B type"></select><select id="cmp-B-value" class="cell-input" aria-label="List B value"></select></div>
      </div>
      <div class="toolbar"><select id="cmp-sort" class="cell-input" aria-label="Sort names">${sortOptionsHtml('class')}</select></div>
      <div id="cmp-result"></div>
    </section>`;
  const f = UI.f.audit;
  $('#au-cls', root).addEventListener('change', (e) => { f.cls = e.target.value; auditRefresh(); });
  $('#au-grade', root).addEventListener('change', (e) => { f.grade = e.target.value; auditRefresh(); });
  $('#au-sort', root).addEventListener('change', (e) => { f.sort = e.target.value; auditRefresh(); });
  $('#cmp-sort', root).addEventListener('change', (e) => { AUD.sort = e.target.value; auditRefresh(); });
  ['A', 'B'].forEach((k) => {
    $(`#cmp-${k}-kind`, root).addEventListener('change', (e) => { AUD[k].kind = e.target.value; AUD[k].value = ''; auditRefresh(); });
    $(`#cmp-${k}-value`, root).addEventListener('change', (e) => { AUD[k].value = e.target.value; auditRefresh(); });
  });
  bindActions(root, {
    mode: (t) => { f.mode = t.dataset.mode; f.all = false; auditRefresh(); },
    'au-all': () => { f.all = true; auditRefresh(); },
    'au-print': () => {
      const rows = auditRows();
      const c = ctx();
      printHtml(`<section class="sheet">${sheetHead('Enrollment health report', `${AUDIT_MODES.find((m) => m[0] === f.mode)[1]}${f.cls ? ' - Class ' + f.cls : ''}${f.grade ? ' - Grade ' + f.grade : ''}`)}
        <p class="sheet-meta">${rows.length} student(s)</p>
        ${simpleTable(['StudentID', 'Name', 'Class', 'Subjects', 'Details'], rows.map((s) => [esc(s.StudentID), esc(s.Name), esc(s.Class), c.evals[s.StudentID].count, esc(auditDetail(s).join(' | '))]), { numbered: true, emptyText: 'No students found.' })}</section>`);
    },
    open: (t) => openStudentEditor(t.dataset.id),
    'cmp-print': () => comparePrint()
  });
}

function compareOptions(kind) {
  const c = ctx();
  switch (kind) {
    case 'teacher': return teacherOptions(S.staff.filter((s) => isTeachingRole(s.Role) || workload()[s.TeacherCode]));
    case 'subject': return S.subjects.map((s) => ({ value: s.Name, label: s.Name }));
    case 'group': return S.subjects.filter((s) => subjectIsGroupBased(s.Name)).flatMap((s) => blockChoices(s.Name, '', '').map((g) => ({ value: `${s.Name}||${g.value}`, label: `${s.Name} - ${g.label}` })));
    case 'class': return S.classes.map((x) => ({ value: x.ClassID, label: x.ClassID }));
    case 'exam': return [...S.exams].sort(compareExams).map((e) => ({ value: e.ExamID, label: `${examLabel(e)} - G${e.Grade} - ${e.Date}` }));
    default: return [];
  }
}

function listIds(def) {
  if (!def.value) return null;
  if (def.kind === 'exam') return new Set((ctx().examById[def.value] || {}).AssignedStudentIDs || []);
  return new Set(studentsInList(ctx(), def));
}

function listLabel(def) {
  const o = compareOptions(def.kind).find((x) => x.value === def.value);
  return `${KIND_LABEL[def.kind]}: ${o ? o.label : def.value}`;
}

function compareSets() {
  const a = listIds(AUD.A), b = listIds(AUD.B);
  if (!a || !b) return null;
  const c = ctx();
  const sortIds = (ids) => sortStudents(ids.map((id) => c.studentById[id]).filter(Boolean), AUD.sort);
  return {
    a: sortIds([...a]), b: sortIds([...b]),
    both: sortIds([...a].filter((x) => b.has(x))),
    onlyA: sortIds([...a].filter((x) => !b.has(x))),
    onlyB: sortIds([...b].filter((x) => !a.has(x)))
  };
}

function comparePrint() {
  const r = compareSets();
  if (!r) return;
  const sec = (title, list) => `<h2>${esc(title)} (${list.length})</h2>${simpleTable(['StudentID', 'Name', 'Class'], list.map((s) => [esc(s.StudentID), esc(s.Name), esc(s.Class)]), { numbered: true, emptyText: 'None.' })}`;
  printHtml(`<section class="sheet">${sheetHead('Two-list comparison', `A = ${listLabel(AUD.A)}  |  B = ${listLabel(AUD.B)}`)}
    <p class="sheet-meta">A: ${r.a.length} &middot; B: ${r.b.length} &middot; both: ${r.both.length} &middot; A only: ${r.onlyA.length} &middot; B only: ${r.onlyB.length}</p>
    ${sec('In both lists', r.both)}${sec('List A only', r.onlyA)}${sec('List B only', r.onlyB)}</section>`);
}

function auditRefresh() {
  const f = UI.f.audit;
  const c = ctx();
  /* health */
  const counts = {};
  AUDIT_MODES.forEach(([m]) => { const keep = f.mode; f.mode = m; counts[m] = auditRows().length; f.mode = keep; });
  $('#au-modes').innerHTML = AUDIT_MODES.map(([m, label]) => `<button class="btn ${f.mode === m ? 'btn-primary' : ''}" data-act="mode" data-mode="${m}" aria-pressed="${f.mode === m}">${esc(label)} <span class="badge">${counts[m]}</span></button>`).join('');
  fillSelect($('#au-cls'), S.classes.map((x) => x.ClassID), f.cls, 'All classes');
  fillSelect($('#au-grade'), GRADES.map(String), f.grade, 'All grades');
  const rows = auditRows();
  $('#au-summary').textContent = `${rows.length} student(s)`;
  $('#au-table').innerHTML = `<table class="data"><thead><tr><th>Student</th><th>Class</th><th>Stream</th><th class="num">Subjects</th><th>Details</th><th class="admin-only"></th></tr></thead><tbody>
    ${(f.all ? rows : rows.slice(0, 200)).map((s) => {
      const ev = c.evals[s.StudentID];
      const chips = [
        ev.issues.noStream ? badge('No stream', 'warn') : '',
        ev.missing.length ? badge(ev.hasException ? `${ev.missing.length} waived` : `Missing ${ev.missing.length}`, ev.hasException ? 'exc' : 'bad') : '',
        ev.extras.length ? badge(`+${ev.extras.length} Extra`, 'extra') : '',
        ev.hasException ? badge('Exception', 'exc') : '',
        ev.ieConflicts.length ? badge('IE conflict', 'warn') : ''
      ].join(' ');
      return `<tr><td><b>${esc(s.Name)}</b> <small class="muted">${esc(s.StudentID)}</small></td><td>${esc(s.Class)}</td><td>${esc(ev.req.stream || s.Stream || '')}</td><td class="num">${ev.count}${ev.req.standard ? ' / ' + ev.req.standard : ''}</td>
        <td>${chips}<div class="muted small">${esc(auditDetail(s).join(' | '))}</div></td>
        <td class="actions admin-only"><button class="btn btn-sm" data-act="open" data-id="${esc(s.StudentID)}">Open</button></td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">No students in this report. Everything checks out.</td></tr>'}</tbody></table>
    ${rows.length > 200 && !f.all ? `<div class="btn-row"><span class="muted">Showing the first 200 of ${rows.length}. Print includes all.</span><button class="btn btn-sm" data-act="au-all">Show all</button></div>` : ''}`;

  /* compare */
  ['A', 'B'].forEach((k) => {
    if (!examOn() && AUD[k].kind === 'exam') { AUD[k].kind = 'subject'; AUD[k].value = ''; }
    fillSelect($(`#cmp-${k}-kind`), Object.entries(KIND_LABEL).filter(([v]) => v !== 'exam' || examOn()).map(([v, l]) => ({ value: v, label: l })), AUD[k].kind, null);
    fillSelect($(`#cmp-${k}-value`), compareOptions(AUD[k].kind), AUD[k].value, 'Choose');
  });
  const r = compareSets();
  if (!r) { $('#cmp-result').innerHTML = '<p class="muted">Choose a value in both lists to compare.</p>'; return; }
  const listBox = (title, list, cls) => `<details class="cmp-box ${cls}" ${list.length && list.length <= 60 ? 'open' : ''}><summary><b>${list.length}</b> ${esc(title)}</summary>
    <table class="mini-table"><tbody>${list.map((s) => `<tr><td>${esc(s.StudentID)}</td><td>${esc(s.Name)}</td><td>${esc(s.Class)}</td></tr>`).join('') || '<tr><td class="muted">None</td></tr>'}</tbody></table></details>`;
  $('#cmp-result').innerHTML = `
    <div class="cards">
      <div class="card"><div class="card-n">${r.a.length}</div><div class="card-l">List A total</div></div>
      <div class="card"><div class="card-n">${r.b.length}</div><div class="card-l">List B total</div></div>
      <div class="card"><div class="card-n">${r.both.length}</div><div class="card-l">In both</div></div>
      <div class="card"><div class="card-n">${r.onlyA.length}</div><div class="card-l">A only</div></div>
      <div class="card"><div class="card-n">${r.onlyB.length}</div><div class="card-l">B only</div></div>
    </div>
    <p class="muted small">A = ${esc(listLabel(AUD.A))}<br>B = ${esc(listLabel(AUD.B))}</p>
    <div class="btn-row"><button class="btn" data-act="cmp-print">Print / PDF</button></div>
    <div class="compare-lists">${listBox('students in both lists', r.both, 'cmp-both')}${listBox('students in List A only', r.onlyA, 'cmp-a')}${listBox('students in List B only', r.onlyB, 'cmp-b')}</div>`;
}

VIEWS.audit = { build: auditBuild, refresh: auditRefresh };

/* =====================================================================
   13. Bootstrap
   ===================================================================== */

async function loadDemoData() {
  try {
    const { SAMPLE, buildSampleExams } = await import('./sample-data.js');
    const ops = [];
    const add = (key, list, idOf) => list.forEach((d) => { const data = { ...d }; delete data.id; ops.push({ type: 'set', col: COL[key], id: docId(idOf(d)), data }); });
    add('staff', SAMPLE.staff, (d) => d.TeacherCode);
    add('classes', SAMPLE.classes, (d) => d.ClassID);
    add('subjects', SAMPLE.subjects, (d) => d.SubjectID);
    add('students', SAMPLE.students, (d) => d.StudentID);
    add('assignments', SAMPLE.teaching_assignments, (d) => d.id);
    add('venues', SAMPLE.venues, (d) => d.VenueID);
    add('exams', buildSampleExams(), (d) => d.ExamID);
    add('calendar', SAMPLE.calendar_events || [], (d) => d.EventID);
    await store.batch(ops);
  } catch (e) {
    console.error(e);
    toast('Could not load sample-data.js for the demo.', 'error');
  }
}

/* =====================================================================
   Installable app (PWA) and phone / tablet table layout
   ===================================================================== */

let deferredInstall = null;

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function initPwa() {
  const btn = $('#btn-install');
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isStandalone()) document.body.classList.add('is-standalone');

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Service worker not registered:', e));
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    if (btn && !isStandalone()) btn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    if (btn) btn.hidden = true;
    toast('Edu Studio is installed.', 'success');
  });
  // iPhone and iPad have no install prompt: show the button and explain the manual steps.
  if (ios && !isStandalone() && btn) btn.hidden = false;

  if (btn) {
    btn.addEventListener('click', async () => {
      if (deferredInstall) {
        deferredInstall.prompt();
        try { await deferredInstall.userChoice; } catch (e) { /* ignored */ }
        deferredInstall = null;
        btn.hidden = true;
        return;
      }
      openModal({
        title: 'Install on this device',
        body: ios
          ? '<ol><li>Tap the <b>Share</b> button in Safari.</li><li>Choose <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. The IISM icon then opens the app full screen.</li></ol>'
          : '<p>Open the browser menu and choose <b>Install app</b> or <b>Add to Home screen</b>.</p>',
        footer: [{ label: 'Close' }]
      });
    });
  }
}

/** Copies each column heading onto its cells so tables can turn into stacked cards on phones. */
function labelTables(root = document) {
  $$('table.data', root).forEach((tbl) => {
    if (tbl.dataset.lbl === String(tbl.rows.length)) return;
    const heads = [...tbl.querySelectorAll('thead th')].map((th) => (th.textContent || '').replace(/\s+/g, ' ').trim());
    tbl.querySelectorAll('tbody tr').forEach((tr) => {
      const cells = [...tr.children];
      if (cells.length === 1 && cells[0].colSpan > 1) return;
      cells.forEach((td, i) => { if (heads[i]) td.setAttribute('data-label', heads[i]); });
    });
    tbl.dataset.lbl = String(tbl.rows.length);
  });
}

/* ---------- click-to-sort column headers on every list ---------- */

const SORT_STATE = {};   // container id -> { label, dir }
const SORTABLE_IN = new Set(['dash-work', 'cl-table', 'sj-table', 'sf-table', 'as-table', 'tc-table', 'vn-table', 'au-table', 'tt-check']);

function sortCellValue(td) {
  if (!td) return '';
  const v = td.dataset.sort !== undefined ? td.dataset.sort : td.textContent;
  return String(v).replace(/\s+/g, ' ').trim();
}

function applySort(tbl, label, dir) {
  const heads = [...tbl.querySelectorAll('thead th')];
  const idx = heads.findIndex((th) => th.dataset.sortLabel === label);
  const body = tbl.tBodies[0];
  if (idx < 0 || !body) return;
  const rows = [...body.rows];
  if (rows.length < 2 || (rows.length === 1 && rows[0].cells.length === 1)) return;
  const pinned = rows.filter((r) => r.classList.contains('editing'));
  const rest = rows.filter((r) => !r.classList.contains('editing') && r.cells.length > idx);
  const isNum = (v) => /^-?\d+(\.\d+)?$/.test(v);
  rest.sort((ra, rb) => {
    const a = sortCellValue(ra.cells[idx]), b = sortCellValue(rb.cells[idx]);
    if (a === '' && b !== '') return 1;
    if (b === '' && a !== '') return -1;
    const r = isNum(a) && isNum(b) ? Number(a) - Number(b) : natCompare(a, b);
    return dir === 'desc' ? -r : r;
  });
  [...pinned, ...rest].forEach((r) => body.appendChild(r));
}

function enhanceSortable(root = document) {
  $$('table.data', root).forEach((tbl) => {
    if (tbl.dataset.sortable) return;
    const host = tbl.closest('[id]');
    if (!host || !SORTABLE_IN.has(host.id) || tbl.classList.contains('students-table')) return;
    tbl.dataset.sortable = '1';
    tbl.dataset.sortHost = host.id;
    [...tbl.querySelectorAll('thead th')].forEach((th) => {
      const label = (th.textContent || '').replace(/\s+/g, ' ').trim();
      if (!label || th.querySelector('input,button')) return;
      th.dataset.sortLabel = label;
      th.innerHTML = `<button type="button" class="sort-btn">${th.innerHTML}<span class="sort-ind" aria-hidden="true"></span></button>`;
    });
    const st = SORT_STATE[host.id];
    if (st) markSorted(tbl, st.label, st.dir);
    if (st) applySort(tbl, st.label, st.dir);
  });
}

function markSorted(tbl, label, dir) {
  $$('thead th', tbl).forEach((th) => {
    const on = th.dataset.sortLabel === label;
    th.setAttribute('aria-sort', on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none');
    const b = th.querySelector('.sort-btn');
    if (b) { b.classList.toggle('sorted-asc', on && dir === 'asc'); b.classList.toggle('sorted-desc', on && dir === 'desc'); }
  });
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('table.data[data-sortable] .sort-btn');
  if (!b) return;
  const th = b.closest('th'), tbl = b.closest('table');
  const key = tbl.dataset.sortHost, label = th.dataset.sortLabel;
  const prev = SORT_STATE[key];
  const dir = prev && prev.label === label && prev.dir === 'asc' ? 'desc' : 'asc';
  SORT_STATE[key] = { label, dir };
  markSorted(tbl, label, dir);
  applySort(tbl, label, dir);
});

function initResponsive() {
  let t = null;
  const run = () => { t = null; enhanceSortable(document.body); labelTables(document.body); };
  new MutationObserver(() => { if (!t) t = setTimeout(run, 30); })
    .observe(document.body, { childList: true, subtree: true });
  run();
}

/* =====================================================================
   Theme colour (per device)
   ===================================================================== */

function openThemePicker() {
  const T = window.IISMTheme;
  if (!T) { toast('Customise is not available in this browser.', 'error'); return null; }
  const school = () => { const a = appSettings(); return { f: a.Font || 'comfortaa', s: a.FontSize || 'm' }; };
  const curFont = () => T.getOwnFont() || school();
  const cur = T.get();
  const f0 = curFont();
  return openModal({
    title: 'Customise',
    body: `      <p class="muted small">These choices are for you only and are kept on this device.</p>
      <span class="lbl">Colour</span>
      <div class="swatch-row" role="radiogroup" aria-label="Preset colours">${T.PRESETS.map((p) => `<button type="button" class="swatch ${p.hex.toLowerCase() === cur.toLowerCase() ? 'on' : ''}" style="background:${p.hex}" data-hex="${p.hex}" title="${esc(p.name)}" aria-label="${esc(p.name)}"></button>`).join('')}</div>
      <div class="form-grid">
        <div><label class="lbl" for="th-custom">Any other colour</label><input type="color" id="th-custom" class="color-input" value="${esc(cur)}"></div>
        <div><label class="lbl" for="th-mode">Light or dark</label><select id="th-mode" class="cell-input"><option value="auto" ${T.getMode() === 'auto' ? 'selected' : ''}>Follow my device</option><option value="light" ${T.getMode() === 'light' ? 'selected' : ''}>Light</option><option value="dark" ${T.getMode() === 'dark' ? 'selected' : ''}>Dark</option></select></div>
        <div><label class="lbl" for="th-font">Font</label><select id="th-font" class="cell-input">${Object.entries(T.FONTS).map(([k, f]) => `<option value="${k}" ${f0.f === k ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>
        <div><label class="lbl" for="th-size">Text size</label><select id="th-size" class="cell-input">${Object.entries(T.SIZES).map(([k, f]) => `<option value="${k}" ${f0.s === k ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>
      </div>
      <p class="th-sample">The quick brown fox jumps over the lazy dog. 0123456789</p>`,
    footer: [
      { label: 'Reset everything', onClick: () => { T.set(T.DEFAULT); T.setMode('auto'); T.clearOwnFont(); const sf = school(); T.applyFont(sf.f, sf.s, false); toast('Back to the school defaults.', 'success', 1800); return true; } },
      { label: 'Done', kind: 'primary' }
    ],
    onOpen: (api) => {
      const root = api.el;
      root.addEventListener('click', (e) => {
        const b = e.target.closest('[data-hex]');
        if (!b) return;
        T.set(b.dataset.hex);
        $('#th-custom', root).value = b.dataset.hex;
        $$('.swatch', root).forEach((x) => x.classList.toggle('on', x === b));
      });
      $('#th-custom', root).addEventListener('input', (e) => { T.set(e.target.value); $$('.swatch', root).forEach((x) => x.classList.remove('on')); });
      $('#th-mode', root).addEventListener('change', (e) => T.setMode(e.target.value));
      const font = () => T.setOwnFont($('#th-font', root).value, $('#th-size', root).value);
      $('#th-font', root).addEventListener('change', font);
      $('#th-size', root).addEventListener('change', font);
    }
  });
}

/* =====================================================================
   Home gallery
   ===================================================================== */

const ICONS = {
  cocu: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8M10 17h4"/>',
  notices: '<path d="M4 10v4h3l7 4V6L7 10z"/><path d="M17 9a4 4 0 0 1 0 6"/>',
  students: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6"/>',
  staff: '<rect x="4" y="7" width="16" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M4 13h16"/>',
  teachers: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>',
  mysubjects: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/>',
  timetable: '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 10h18M9 5v15M15 5v15"/>',
  exams: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4v2h6V4M9 11h6M9 15h4"/>',
  dashboard: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  classes: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10M10 20v-5h4v5"/>',
  subjects: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  homeroom: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><circle cx="12" cy="13" r="2"/><path d="M9 20c0-2 1.3-3 3-3s3 1 3 3"/>',
  attendance: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4v2h6V4M8.5 13l2.2 2.2L15.5 10.5"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M8 14h2M12 14h2M16 14h.01M8 17.5h2"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  exports: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  audit: '<circle cx="11" cy="11" r="6"/><path d="M16 16l5 5"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10M10 20v-5h4v5"/>',
  relief: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3"/><path d="M18 3v4h-4M6 21v-4h4"/>',
  access: '<path d="M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  login: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'
};
const iconSvg = (k) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[k] || ''}</svg>`;

const gradeList = () => { const g = uniq(S.classes.map((c) => Number(c.Grade)).concat(S.students.map((s) => Number(s.Grade))).filter(Boolean)).sort((a, b) => a - b); return g.length ? g : [7, 8, 9, 10, 11]; };

function myTimetableCount() {
  if (!UI.teacher) return 0;
  return Object.values(slotsOfTeacher(S.timetable, UI.teacher.code)).filter((s) => (s.Entries || []).length).length;
}

function homeTileInfo(id) {
  const mine = UI.teacher ? S.assignments.filter((a) => a.TeacherCode === UI.teacher.code).length : 0;
  const info = {
    students: [`${S.students.length} students`],
    teachers: [`${teachingStaff().length} teachers`],
    staff: [`${otherStaff().length} staff`],
    mysubjects: [isAdmin() ? `${S.assignments.length} assignments` : `${mine} assigned to you`],
    timetable: isAdmin()
      ? [`${uniq(S.timetable.map((s) => s.TeacherCode)).length} teacher(s) placed`]
      : [`${myTimetableCount()} lesson(s) placed`],
    homeroom: [isAdmin() ? `${S.classes.length} classes` : homeroomClassesOf(UI.teacher && UI.teacher.code).map((x) => x.ClassID).join(', ')],
    activity: ['Who did what'],
    exams: [`${S.exams.length} exam papers`],
    dashboard: ['Overview'],
    classes: [`${S.classes.length} classes`],
    subjects: [`${S.subjects.length} subjects`],
    exports: ['Print lists'],
    audit: ['Health check'],
    settings: ['Tabs and logo']
  };
  return info[id] || [''];
}

function homeBuild() {
  const root = $('#view-home');
  root.innerHTML = '<div id="home-body"></div>';
  bindActions(root, {
    go: (t) => showTab(t.dataset.tab),
    login: () => openTeacherLogin()
  });
}
function homeRefresh() {
  const body = $('#home-body');
  const tabs = orderedTabs().filter((t) => t.id !== 'home' && !['attendance', 'calendar'].includes(t.id) && tabShown(t.id));
  const who = isAdmin() ? 'Admin' : UI.teacher ? fullName(UI.teacher.code) : '';
  const tile = (t) => { const [n] = homeTileInfo(t.id); return `<button type="button" class="tile ${t.who === 'admin' ? 'tile-admin' : ''}" data-act="go" data-tab="${t.id}">${iconSvg(t.id)}<span class="tile-title">${esc(tabLabel(t))}</span><span class="tile-n">${esc(n)}</span></button>`; };
  const pub = tabs.filter((t) => t.who !== 'admin');
  const adm = tabs.filter((t) => t.who === 'admin');
  body.innerHTML = `
    <div class="home-hero"><h2>${who ? `Welcome, ${esc(who)}` : 'Edu Studio'}</h2>
</div>
    <div class="tile-grid">${pub.map(tile).join('')}${!isAdmin() && !UI.teacher ? `<button type="button" class="tile tile-login" data-act="login">${iconSvg('login')}<span class="tile-title">Teacher sign in</span></button>${studentPageOn() ? `<a class="tile tile-login" href="student.html">${iconSvg('login')}<span class="tile-title">Student sign in</span></a>` : ''}` : ''}</div>
    ${adm.length ? `<h3 class="home-h">Administration</h3><div class="tile-grid tile-grid-sm">${adm.map(tile).join('')}</div>` : ''}`;
}
/* =====================================================================
   Settings (admin): show or hide tabs
   ===================================================================== */

function settingsBuild() {
  const root = $('#view-settings');
  root.innerHTML = '<div id="st-body"></div>';
  bindActions(root, {
    'logo-pick': () => $('#st-logo-file', root).click(),
    'tab-open': (t) => showTab(t.dataset.id),
    'scolor-reset': async (b) => {
      const cur = { ...subjectColorMap() };
      delete cur._id;
      if (b.dataset.id) delete cur[b.dataset.id]; else Object.keys(cur).forEach((k) => delete cur[k]);
      try { await saveDoc('settings', 'subjectcolors', cur); toast('Colour reset.', 'success', 1500); } catch (e) { /* reported */ }
    },
    'tab-reset': async () => { try { await saveTabSettings({ TabOrder: [] }); toast('Original order restored.', 'success', 1800); } catch (e) { /* reported */ } },
    'logo-clear': async () => { try { await saveDoc('settings', 'branding', { LogoDataUrl: '', SchoolName: brand().name, SchoolSub: brand().sub }); toast('Logo removed. The app icon is used instead.', 'success'); } catch (e) { /* reported */ } },
    'brand-save': async () => {
      const b = brand();
      try { await saveDoc('settings', 'branding', { LogoDataUrl: b.hasLogo ? b.logo : '', SchoolName: $('#st-name', root).value.trim() || DEFAULT_SCHOOL, SchoolSub: $('#st-sub', root).value.trim() }); toast('School name saved.', 'success'); } catch (e) { /* reported */ }
    }
  });
  root.addEventListener('change', async (e) => {
    if (e.target.id === 'st-logo-file') {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const url = await resizeLogo(file);
        const b = brand();
        await saveDoc('settings', 'branding', { LogoDataUrl: url, SchoolName: b.name, SchoolSub: b.sub });
        toast('Logo saved.', 'success');
      } catch (err) { if (!err || !err.handled) toast(err && err.message ? err.message : 'That image could not be used.', 'error'); }
      return;
    }
    if (e.target.id === 'st-font' || e.target.id === 'st-fsize') {
      const font = $('#st-font', root).value, size = $('#st-fsize', root).value;
      try { await saveTabSettings({ Font: font, FontSize: size }); applyAppearance(); toast('Default font saved.', 'success', 1800); } catch (err) { /* reported */ }
      return;
    }
    if (e.target.id === 'lk-on' || (e.target.dataset && e.target.dataset.lk)) {
      const Lock = { On: $('#lk-on', root).checked };
      LOCK_AREAS.forEach(([k]) => { Lock[k] = $(`[data-lk="${k}"]`, root).checked; });
      try { await saveTabSettings({ Lock }); logActivity('lock', Lock.On ? 'Changes locked: ' + LOCK_AREAS.filter(([k]) => Lock[k]).map(([, l]) => l).join(', ') : 'Changes unlocked'); toast(Lock.On ? 'Locked. Only the admin can change.' : 'Unlocked.', 'success', 2000); } catch (err) { /* reported */ }
      return;
    }
    if (e.target.id === 'st-mode') { window.IISMTheme.setMode(e.target.value); return; }
    if (e.target.dataset && e.target.dataset.scolor) {
      const cur = { ...subjectColorMap() };
      delete cur._id;
      cur[e.target.dataset.scolor] = e.target.value;
      try { await saveDoc('settings', 'subjectcolors', cur); toast('Colour saved.', 'success', 1500); } catch (err) { /* reported */ }
      return;
    }
    const cb = e.target.closest('[data-tabvis]');
    if (!cb) return;
    const mine = cb.dataset.who === 'me';
    const hidden = mine ? hiddenForAdmin() : hiddenTabs();
    if (cb.checked) hidden.delete(cb.dataset.tabvis); else hidden.add(cb.dataset.tabvis);
    try { await saveTabSettings(mine ? { HiddenAdmin: [...hidden].sort() } : { HiddenTabs: [...hidden].sort() }); toast('Saved.', 'success', 1800); } catch (err) { cb.checked = !cb.checked; }
  });
  enableTabDrag($('#view-settings'));
}

/** Drag a tab row by its handle (mouse, pen or finger) to change the order of the tabs. */
function enableTabDrag(root) {
  let drag = null;
  root.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.tab-handle');
    if (!h) return;
    const row = h.closest('.tab-row');
    const list = row && row.parentElement;
    if (!list) return;
    e.preventDefault();
    drag = { row, list, id: pointerId(e) };
    row.classList.add('dragging');
    try { h.setPointerCapture(e.pointerId); } catch (err) { /* ignored */ }
  });
  const pointerId = (e) => e.pointerId;
  root.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const rows = [...drag.list.children].filter((r) => r !== drag.row);
    const next = rows.find((r) => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
    if (next) { if (drag.row.nextElementSibling !== next) drag.list.insertBefore(drag.row, next); } else if (drag.list.lastElementChild !== drag.row) drag.list.appendChild(drag.row);
  });
  const end = async () => {
    if (!drag) return;
    const { row, list } = drag;
    drag = null;
    row.classList.remove('dragging');
    const ids = [...list.children].map((r) => r.dataset.id);
    const before = orderedTabs().filter((t) => t.id !== 'home').map((t) => t.id);
    if (ids.join() === before.join()) return;
    try { await saveTabSettings({ TabOrder: ids }); toast('Order saved.', 'success', 1500); } catch (e) { /* reported */ }
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
}

/** Shrinks the chosen picture to at most 300 px so it fits comfortably in one database document. */
function resizeLogo(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\//.test(file.type)) { reject(new Error('Choose an image file (PNG, JPG or SVG).')); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 300;
      const k = Math.min(1, max / Math.max(img.naturalWidth || max, img.naturalHeight || max));
      const w = Math.max(1, Math.round((img.naturalWidth || max) * k)), h = Math.max(1, Math.round((img.naturalHeight || max) * k));
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      let out = cv.toDataURL('image/png');
      if (out.length > 280000) out = cv.toDataURL('image/jpeg', 0.85);
      if (out.length > 290000) reject(new Error('That image is too detailed. Try a smaller or simpler logo.')); else resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That image could not be read.')); };
    img.src = url;
  });
}

function settingsRefresh() {
  const hidden = hiddenTabs();
  const mineHidden = hiddenForAdmin();
  const b = brand();
  const tl = orderedTabs().filter((t) => t.id !== 'home');
  const name = (t) => (t.id === 'timetable' ? 'Timetable (My timetable for teachers)' : t.id === 'mysubjects' ? 'My subjects (By teacher for admin)' : t.id === 'homeroom' ? 'My Homeroom (Homerooms for admin)' : t.label);
  const rows = tl.map((t) => `<div class="set-row tab-row" data-id="${t.id}">
    <span class="tab-handle" title="Drag to move" aria-label="Drag to move ${esc(t.label)}" role="img">&#8942;&#8942;</span>
    <button type="button" class="name-link tab-name" data-act="tab-open" data-id="${t.id}">${esc(name(t))}</button>
    <span class="tab-opts">
      ${t.id === 'settings' ? '<small class="muted">always shown</small>' : `<label class="check" title="Show this tab on your own tab bar"><input type="checkbox" data-tabvis="${t.id}" data-who="me" ${mineHidden.has(t.id) ? '' : 'checked'}> Me</label>`}
      ${t.hideable ? `<label class="check" title="Show this tab to teachers and visitors"><input type="checkbox" data-tabvis="${t.id}" data-who="all" ${hidden.has(t.id) ? '' : 'checked'}> Teachers</label>` : '<small class="muted">admin only</small>'}
    </span></div>`).join('');
  const app = appSettings();
  const scMap = subjectColorMap();
  const scRows = [...S.subjects].sort((x, y) => String(x.Name).localeCompare(String(y.Name))).map((s) => {
    const c = subjectColor(s.SubjectID);
    return `<div class="scolor"><input type="color" class="color-input" data-scolor="${esc(s.SubjectID)}" value="${esc(c)}" aria-label="Colour for ${esc(s.Name)}"><span>${esc(s.Name)}</span>${validColor(scMap[s.SubjectID]) ? `<button type="button" class="btn btn-sm" data-act="scolor-reset" data-id="${esc(s.SubjectID)}">Reset</button>` : ''}</div>`;
  }).join('') || '<p class="muted">No subjects yet.</p>';
  if (document.activeElement && (/^st-(name|sub)$/.test(document.activeElement.id) || (document.activeElement.dataset && document.activeElement.dataset.scolor))) return;   // do not wipe what is being typed
  const lk = lockCfg();
  const lockRows = LOCK_AREAS.map(([k, label, what]) => `<label class="check lk-row"><input type="checkbox" data-lk="${k}" ${lk[k] === false ? '' : 'checked'}> <b>${esc(label)}</b> <small class="muted">${esc(what)}</small></label>`).join('');
  $('#st-body').innerHTML = `
    <div class="panel lock-panel ${lk.On ? 'is-on' : ''}"><h2>Lock changes</h2>
      <p class="muted small">Use this after the teachers have filled in their subjects. While it is on, only you (admin) can change the ticked areas. Teachers can still look at everything.</p>
      <label class="check lk-master"><input type="checkbox" id="lk-on" ${lk.On ? 'checked' : ''}> <b>${lk.On ? 'Locked: only the admin can change' : 'Unlocked: teachers can change'}</b></label>
      <div class="lk-grid">${lockRows}</div></div>
    <div class="panel"><h2>Logo and name</h2>
      <div class="logo-card"><div class="logo-prev"><img src="${esc(b.logo)}" alt="Current logo"></div>
        <div class="logo-fields">
          <div class="btn-row"><button type="button" class="btn btn-primary" data-act="logo-pick">${b.hasLogo ? 'Replace logo' : 'Upload school logo'}</button>${b.hasLogo ? '<button type="button" class="btn btn-danger-ghost" data-act="logo-clear">Remove logo</button>' : ''}<input type="file" id="st-logo-file" accept="image/*" hidden></div>
          <label class="lbl" for="st-name">School name</label><input id="st-name" class="cell-input" value="${esc(b.name)}">
          <label class="lbl" for="st-sub">Line under the logo</label><input id="st-sub" class="cell-input" value="${esc(b.sub)}">
          <div><button type="button" class="btn" data-act="brand-save">Save name</button></div>
        </div></div></div>
    <div class="panel"><h2>Look</h2>
      <p class="muted small">This is the default font and size for everyone. Each person can choose their own with Customise in the side menu.</p>
      <div class="form-grid">
        <div><label class="lbl" for="st-font">Font</label><select id="st-font" class="cell-input">${Object.entries(window.IISMTheme.FONTS).map(([k, f]) => `<option value="${k}" ${(app.Font || 'comfortaa') === k ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>
        <div><label class="lbl" for="st-fsize">Text size</label><select id="st-fsize" class="cell-input">${Object.entries(window.IISMTheme.SIZES).map(([k, f]) => `<option value="${k}" ${(app.FontSize || 'm') === k ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>
        <div><label class="lbl" for="st-mode">Mode on this device</label><select id="st-mode" class="cell-input"><option value="auto" ${window.IISMTheme.getMode() === 'auto' ? 'selected' : ''}>Follow device</option><option value="light" ${window.IISMTheme.getMode() === 'light' ? 'selected' : ''}>Light</option><option value="dark" ${window.IISMTheme.getMode() === 'dark' ? 'selected' : ''}>Dark</option></select></div>
      </div></div>
    <details class="panel"><summary class="panel-head"><h2>Subject colours</h2><span class="panel-sub">Used on every timetable</span></summary>
      <div class="scolor-grid">${scRows}</div>
      <div class="btn-row"><button type="button" class="btn btn-sm" data-act="scolor-reset">Reset all colours</button></div></details>
    <div class="panel"><h2>Marks side app</h2>
      <p class="muted small">The Marks link in the side menu opens the separate Marks app. Switch it off here and the link disappears and the Marks page shows a short notice.</p>
      <div class="set-row"><span class="tab-name"><b>Marks</b></span><span class="tab-opts">
        <label class="check" title="Show the Marks link in your own menu"><input type="checkbox" data-tabvis="marks" data-who="me" ${mineHidden.has('marks') ? '' : 'checked'}> Me</label>
        <label class="check" title="Let teachers and visitors open Marks"><input type="checkbox" data-tabvis="marks" data-who="all" ${hidden.has('marks') ? '' : 'checked'}> Teachers</label></span></div></div>
    <div class="panel"><h2>Student page</h2>
      <p class="muted small">Students open it with their student ID and see only their own timetable, subjects and exams. Marks and attendance are never shown there. Exams follow the Teachers tick of the Exams tab below.</p>
      <div class="set-row"><span class="tab-name"><b>Student page</b></span><span class="tab-opts">
        <label class="check" title="Let students open their page"><input type="checkbox" data-tabvis="studentpage" data-who="all" ${hidden.has('studentpage') ? '' : 'checked'}> Open</label></span></div></div>
    <div class="panel"><h2>Tabs</h2>
      <p class="muted small">Drag a row to change the order. Me: show on your tab bar. Teachers: show to teachers and visitors. Click a name to open the tab even when it is hidden.</p>
      <div class="set-list" id="tab-list">${rows}</div>
      <div class="btn-row"><button type="button" class="btn btn-sm" data-act="tab-reset">Reset order</button></div></div>`;
}

/* =====================================================================
   My subjects (teachers add their own teaching assignments)
   ===================================================================== */

function mySubjectsBuild() {
  const root = $('#view-mysubjects');
  root.innerHTML = '<div id="ms-body"></div>';
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'ms-teacher') { UI.f.mysubjects.as = t.value; UI.f.mysubjects.open = ''; msRefresh(); }
    else if (t.dataset && t.dataset.msVenue) { msSetVenue(t.dataset.msVenue, t.value); }
    else if (t.id === 'ms-att-month') { UI.f.mysubjects.month = t.value; }
    else if (t.id === 'ms-att-dm') { UI.f.mysubjects.dateMode = t.value; }
  });
  bindActions(root, {
    login: () => openTeacherLogin(),
    add: () => openMsAdd(),
    open: (b) => { UI.f.mysubjects.open = b.dataset.id; msRefresh(); window.scrollTo(0, 0); },
    back: () => { UI.f.mysubjects.open = ''; msRefresh(); },
    students: (b) => openEnrolModal(b.dataset.id),
    remove: (b) => msRemove(b.dataset.id),
    view: (b) => openStudentCard(b.dataset.id),
    attpdf: (b) => msAttendance(b.dataset.id, 'pdf'),
    attxlsx: (b) => msAttendance(b.dataset.id, 'xlsx')
  });
}

const msLabel = (a) => (a.Class ? `Class ${a.Class}` : a.Group === WHOLE_GRADE_GROUP ? 'Whole grade' : 'Subject block');

/** The students who take one assignment (a class subject, a subject block, or a whole grade), boys first like the attendance sheet. */
function assignmentStudents(a) {
  const c = ctx();
  const sub = c.subjectById[a.SubjectID];
  if (!sub) return [];
  let list;
  if (a.Group === WHOLE_GRADE_GROUP) list = S.students.filter((s) => Number(s.Grade) === Number(a.Grade));
  else if (a.Group) list = S.students.filter((s) => (!a.Grade || Number(s.Grade) === Number(a.Grade)) && (s.EnrolledSubjects || {})[sub.Name] === a.Group);
  else {
    const cid = normalizeClassId(a.Class, Object.keys(c.classById));
    list = (c.studentsByClass[cid] || []).filter((s) => (s.EnrolledSubjects || {})[sub.Name] !== undefined);
  }
  const g = (s) => { const x = String(s.Gender || '').trim().toUpperCase().slice(0, 1); return x === 'M' ? 0 : x === 'F' ? 1 : 2; };
  return list.slice().sort((x, y) => g(x) - g(y) || natCompare(x.Name, y.Name));
}

function msRefresh() {
  const body = $('#ms-body');
  if (!body) return;
  if (!UI.teacher && !isAdmin()) {
    body.innerHTML = `<div class="start-prompt"><h2>Teacher sign in needed</h2><button type="button" class="btn btn-primary" data-act="login">Teacher sign in</button></div>`;
    return;
  }
  const f = UI.f.mysubjects;
  const code = isAdmin() ? f.as : (UI.teacher ? UI.teacher.code : '');
  const c = ctx();
  const picker = isAdmin() ? `<div class="panel"><label class="lbl" for="ms-teacher">Teacher</label><select id="ms-teacher" class="cell-input">${options(teacherOptions(), code, { blank: 'Choose a teacher' })}</select></div>` : '';
  const lockNote = '';
  if (isAdmin() && !code) { body.innerHTML = picker; return; }
  const mine = S.assignments.filter((a) => a.TeacherCode === code).sort((a, b) => natCompare(a.SubjectID, b.SubjectID) || natCompare(a.Grade, b.Grade) || natCompare(a.Class || a.Group, b.Class || b.Group));
  const open = f.open ? mine.find((a) => a.id === f.open) : null;
  if (f.open && !open) f.open = '';
  if (open) { body.innerHTML = lockNote + picker + msDetailHtml(open); return; }
  const classIds = Object.keys(c.classById);
  const tiles = mine.map((a) => {
    const n = assignmentStudentCount(a);
    const grade = a.Grade || gradeOfClass(normalizeClassId(a.Class, classIds)) || '';
    const venue = a.Venue ? venueLabelOf(a.Venue) : '';
    return `<button type="button" class="tile tile-sub" data-act="open" data-id="${esc(a.id)}"><span class="tile-title">${esc(subjectName(a.SubjectID))}</span><span class="tile-n">${esc(msLabel(a))}${grade ? ` &middot; Grade ${esc(grade)}` : ''}</span><span class="tile-n">${n} student${n === 1 ? '' : 's'}${venue ? ` &middot; ${esc(venue)}` : ''}</span></button>`;
  }).join('');
  body.innerHTML = `${lockNote}${picker}
    <div class="gal-head"><h2>${esc(fullName(code))} <small class="muted">${esc(code)}</small></h2><span class="spacer"></span>
      <button type="button" class="btn btn-primary" data-act="add">+ Add subject</button></div>
    ${tiles ? `<div class="tile-grid">${tiles}</div>` : '<p class="empty">No subjects yet. Use Add subject.</p>'}`;
}

const venueLabelOf = (id) => { const v = allVenues().find((x) => x.VenueID === id); return v ? v.Name : (id || ''); };

/** The opened subject: venue, a spreadsheet-like name list, and the attendance sheet buttons below. */
function msDetailHtml(a) {
  const c = ctx();
  const sub = c.subjectById[a.SubjectID];
  const f = UI.f.mysubjects;
  const list = assignmentStudents(a);
  const grouped = !!a.Group;
  const classes = uniq(list.map((s) => s.Class));
  const showClass = grouped || classes.length > 1;
  const whole = a.Group === WHOLE_GRADE_GROUP;
  const rows = list.map((s, i) => {
    const v = `data-act="view" data-id="${esc(s.StudentID)}"`;
    const ev = c.evals[s.StudentID];
    const tc = sub ? teacherCodesFor(s, sub.Name) : [];
    return `<tr><td class="num">${i + 1}</td><td ${v}><small>${esc(s.StudentID)}</small></td><td class="sticky-name"><button type="button" class="name-link" ${v}>${esc(s.Name)}</button>${s.IntensiveEnglish ? ' ' + badge('IE', 'ie') : ''}</td><td ${v}>${esc(s.Gender)}</td>${showClass ? `<td ${v}>${esc(s.Class)}</td>` : ''}<td ${v}>${ev && ev.extras && sub && ev.extras.includes(sub.Name) ? badge('Extra', 'extra') : ''}</td></tr>`;
  }).join('');
  const hr = !grouped && a.Class ? homeroomLine(normalizeClassId(a.Class, Object.keys(c.classById))) : '';
  return `<div class="panel">
    <div class="gal-head"><button type="button" class="btn btn-sm" data-act="back">&lsaquo; Back</button>
      <h2>${esc(sub ? sub.Name : subjectName(a.SubjectID))} <small class="muted">${esc(msLabel(a))} &middot; Grade ${esc(a.Grade || '')}</small></h2><span class="spacer"></span>
      ${whole ? '' : `<button type="button" class="btn btn-sm" data-act="students" data-id="${esc(a.id)}">Edit students</button>`}
      <button type="button" class="btn btn-sm btn-danger-ghost" data-act="remove" data-id="${esc(a.id)}">Remove subject</button></div>
    <div class="toolbar"><label class="lbl-inline" for="ms-venue-sel">Venue</label><select id="ms-venue-sel" class="cell-input" data-ms-venue="${esc(a.id)}">${options(assignVenueOptions(a.Venue || ''), a.Venue || '', { blank: 'Default' })}</select>
      <span class="muted">${list.length} student${list.length === 1 ? '' : 's'}${hr ? ' &middot; ' + esc(hr) : ''}</span></div>
    <div class="table-wrap sheet-scroll"><table class="data sj-table"><thead><tr><th class="num">#</th><th>ID</th><th class="sticky-name">Name</th><th>Sex</th>${showClass ? '<th>Class</th>' : ''}<th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${showClass ? 6 : 5}" class="empty">No students yet. Use Edit students.</td></tr>`}</tbody></table></div>
    <div class="att-panel"><h3>Attendance sheet</h3>
      <div class="toolbar"><label class="lbl-inline" for="ms-att-month">Month</label><input type="month" id="ms-att-month" class="cell-input" value="${esc(f.month)}">
        <select id="ms-att-dm" class="cell-input" aria-label="Date columns"><option value="blank" ${f.dateMode === 'blank' ? 'selected' : ''}>Blank date columns</option><option value="dates" ${f.dateMode === 'dates' ? 'selected' : ''}>Fill in the dates</option></select>
        <button type="button" class="btn btn-primary" data-act="attpdf" data-id="${esc(a.id)}" ${list.length ? '' : 'disabled'}>Print / save as PDF</button>
        <button type="button" class="btn" data-act="attxlsx" data-id="${esc(a.id)}" ${list.length ? '' : 'disabled'}>Download Excel</button></div></div>
  </div>`;
}

/** Attendance sheet (school template) of one of the teacher's subjects. */
async function msAttendance(id, kind) {
  const tools = FEATURE_API.attendanceTools;
  if (!tools) { toast('Attendance is not available.', 'error'); return; }
  const f = UI.f.mysubjects;
  tools.choose(id);
  if (f.month) tools.config.month = f.month;
  tools.config.dateMode = f.dateMode || 'blank';
  if (!tools.hasStudents()) { toast('There are no students to list.', 'error'); return; }
  try {
    if (kind === 'xlsx') await tools.xlsx();
    else { printHtml(tools.html(), { orientation: 'landscape' }); tools.log(); }
  } catch (e) { toast(e && e.message ? e.message : 'The sheet could not be made.', 'error'); }
}

/** The Add subject popup: grade, subject, whole class or subject block, venue and notes (PE, a whole-grade subject, needs only a venue). */
function openMsAdd() {
  if (lockedNow('Subjects')) return null;
  const code = isAdmin() ? UI.f.mysubjects.as : (UI.teacher && UI.teacher.code);
  if (!code) { toast(isAdmin() ? 'Choose a teacher.' : 'Sign in as a teacher first.', 'error'); return null; }
  const st = { grade: '', subject: '', mode: 'class', group: '' };
  const c = ctx();
  const classIds = Object.keys(c.classById);
  const draw = (root) => {
    const grades = gradeList();
    const subs = st.grade ? offeredSubjects(st.grade) : [];
    const sub = subs.find((x) => x.SubjectID === st.subject);
    let pick = '';
    if (sub) {
      if (st.mode === 'class') {
        pick = `<div class="full"><span class="lbl">Grade ${esc(st.grade)} classes</span><div class="check-grid check-wrap">${gradeClasses(st.grade).filter((cl) => classOffered(sub, cl.ClassID)).map((cl) => {
          const owner = S.assignments.find((a) => a.SubjectID === sub.SubjectID && a.Class && normalizeClassId(a.Class, classIds) === cl.ClassID);
          const own = owner && owner.TeacherCode === code;
          return `<label class="check ${owner ? 'muted' : ''}" title="${owner ? esc(`Taught by ${owner.TeacherCode}`) : ''}"><input type="checkbox" data-mscls="${esc(cl.ClassID)}" ${owner ? 'disabled' : ''} ${own ? 'checked' : ''}> ${esc(cl.ClassID)}${owner ? ` <small>(${own ? 'yours' : esc(owner.TeacherCode)})</small>` : ''}</label>`;
        }).join('') || '<span class="muted">No classes in this grade.</span>'}</div></div>`;
      } else if (st.mode === 'whole') {
        pick = `<div class="full note">Taught to every class of Grade ${esc(st.grade)} together. No students are enrolled.</div>`;
      } else {
        pick = `<div class="full note">${esc(sub.Name)} is a subject block: your students come from different classes of Grade ${esc(st.grade)}. After you add it, a name list opens and you choose the students by class. It is saved under your short name (${esc(code)}). A venue is required.</div>`;
      }
    }
    const keep = $('#ms-notes', root) ? $('#ms-notes', root).value : '';
    const keepV = $('#ms-venue', root) ? $('#ms-venue', root).value : '';
    root.innerHTML = `<div class="form-grid">
      <div><label class="lbl" for="ms-grade">Grade</label><select id="ms-grade" class="cell-input">${options(grades.map((g) => ({ value: g, label: `Grade ${g}` })), st.grade, { blank: 'Choose' })}</select></div>
      <div><label class="lbl" for="ms-subject">Subject</label><select id="ms-subject" class="cell-input" ${st.grade ? '' : 'disabled'}>${options(subs.map((x) => ({ value: x.SubjectID, label: x.Name })), st.subject, { blank: 'Choose' })}</select></div>
      ${sub ? `<div class="full"><span class="lbl">How it is taught</span> <span class="chip">${esc(MODE_LABEL[modeOf(sub, st.grade)])}</span></div>` : ''}
      ${sub ? `${pick}
      <div><label class="lbl" for="ms-venue">${st.mode === 'group' ? 'Venue (required)' : 'Venue (optional)'}</label><select id="ms-venue" class="cell-input">${options(assignVenueOptions(''), keepV, { blank: st.mode === 'group' ? 'Choose a venue' : 'Default (the class room)' })}</select></div>
      <div><label class="lbl" for="ms-notes">Notes</label><input id="ms-notes" class="cell-input" placeholder="optional" value="${esc(keep)}"></div>` : ''}
    </div>`;
  };
  const m = openModal({
    title: `Add subject - ${fullName(code)}`, wide: true,
    body: '<div id="ms-form"></div>',
    footer: [
      { label: 'Cancel' },
      { label: 'Add', kind: 'primary', onClick: async () => { const ok = await msAdd(code, st, m.el); return ok; } }
    ],
    onOpen: (api) => {
      const root = $('#ms-form', api.el);
      draw(root);
      api.el.addEventListener('change', (e) => {
        const t = e.target;
        if (t.id === 'ms-grade') { st.grade = t.value; st.subject = ''; draw(root); }
        else if (t.id === 'ms-subject') { st.subject = t.value; const sb = c.subjectById[t.value]; st.mode = sb ? ({ class: 'class', block: 'group', whole: 'whole' }[modeOf(sb, st.grade)]) : 'class'; draw(root); }
      });
      
    }
  });
  return m;
}

async function msAdd(code, st, modal) {
  const c = ctx();
  const sub = c.subjectById[st.subject];
  if (!sub) { toast('Choose a grade and a subject.', 'error'); return false; }
  const grade = Number(st.grade);
  const venue = $('#ms-venue', modal).value;
  const notes = $('#ms-notes', modal).value.trim();
  const items = [];
  if (st.mode === 'whole') {
    items.push({ TeacherCode: code, SubjectID: sub.SubjectID, Grade: grade, Class: '', Group: WHOLE_GRADE_GROUP, Venue: venue, Notes: notes });
  } else if (st.mode === 'class') {
    const picked = $$('[data-mscls]:checked:not(:disabled)', modal).map((i) => i.dataset.mscls);
    if (!picked.length) { toast('Tick at least one class.', 'error'); return false; }
    picked.forEach((cid) => items.push({ TeacherCode: code, SubjectID: sub.SubjectID, Grade: grade, Class: cid, Group: '', Venue: venue, Notes: notes }));
  } else {
    const group = String(code).toUpperCase();
    if (!venue) { toast('A subject block always needs a venue.', 'error'); return false; }
    items.push({ TeacherCode: code, SubjectID: sub.SubjectID, Grade: grade, Class: '', Group: group, Venue: venue, Notes: notes });
  }
  try {
    for (const data of items) await saveAs('assignments', code, assignmentDocId(data), data);
    const where = items.map((d) => d.Class ? d.Class : d.Group === WHOLE_GRADE_GROUP ? 'whole grade ' + d.Grade : 'block ' + d.Group).join(', ');
    let extraMsg = '';
    const whole = items[0].Group === WHOLE_GRADE_GROUP;
    const track = isTrackSubject(grade, sub.Name);
    if (st.mode === 'class' && !track) {
      const { ops, skipped } = classEnrolOps(sub, items.map((d) => d.Class));
      if (ops.length) await enrolStudents(code, ops, `${sub.Name} ${where}: ${ops.length} student(s) enrolled automatically`);
      extraMsg = ` ${ops.length} student(s) enrolled${skipped ? `, ${skipped} Intensive English skipped` : ''}.`;
    }
    toast(`${sub.Name} added: ${where}.${extraMsg}`, 'success', 5000);
    msRefresh();
    if (!whole && (st.mode === 'group' || track)) {
      const made = S.assignments.find((x) => x.id === docId(assignmentDocId(items[0])));
      if (made) setTimeout(() => openEnrolModal(made.id), 50);
    }
    return true;
  } catch (e) { return false; /* reported */ }
}

/**
 * A teacher enrols students in one of their OWN subjects. Only students of that subject's grade can be chosen
 * (a class subject: the students of that class). Students taken by another teacher's group, students of a class
 * with its own class teacher for this subject, and Intensive English students who cannot take the subject are shown but locked.
 */
/** The other choice of the same track (for example Iqra' for Quran) that a student already takes, or ''. */
function trackSibling(st, subName) {
  const c = ctx();
  const req = requirementsFor(Number(st.Grade), effectiveStream(st, c.classById[st.Class]), !!st.IntensiveEnglish, st.Class);
  const slot = req.slots.find((sl) => sl.options.includes(subName));
  if (!slot) return '';
  return slot.options.find((o) => o !== subName && (st.EnrolledSubjects || {})[o] !== undefined) || '';
}
/** True when the subject is one choice of a track or elective slot, so a student takes only one of them. */
const isTrackSubject = (grade, subName) => [STREAM.LOWER, ...getStreamNames()]
  .some((s) => requirementsFor(grade, s).slots.some((sl) => sl.options.includes(subName)));
/** Enrolment operations that put every student of the classes into a subject (skips students who already chose another track). */
function classEnrolOps(sub, classIdList) {
  const c = ctx();
  const group = defaultGroupFor(sub);
  const ops = [];
  let skipped = 0;
  classIdList.forEach((cid) => (c.studentsByClass[cid] || []).forEach((st) => {
    if ((st.EnrolledSubjects || {})[sub.Name] !== undefined) return;
    if (st.IntensiveEnglish && Number(st.Grade) <= 9 && IE_REMOVED.includes(sub.Name)) { skipped++; return; }
    if (!st.IntensiveEnglish && IE_SUBJECTS.includes(sub.Name)) return;
    if (!classOffered(sub, st.Class) || trackSibling(st, sub.Name)) return;
    ops.push({ id: st.StudentID, sub: sub.Name, group });
  }));
  return { ops, skipped };
}

function openEnrolModal(assignmentId) {
  const a = S.assignments.find((x) => x.id === assignmentId);
  const c = ctx();
  const sub = a && c.subjectById[a.SubjectID];
  if (!a || !sub) { toast('That subject was not found.', 'error'); return null; }
  requireAs(a.TeacherCode);
  const classIds = Object.keys(c.classById);
  const cid = a.Class ? normalizeClassId(a.Class, classIds) : '';
  const grade = Number(a.Grade) || gradeOfClass(cid);
  const group = a.Class ? defaultGroupFor(sub) : a.Group;
  const classTeacher = (cl) => S.assignments.find((x) => x.SubjectID === sub.SubjectID && !x.Group && x.Class && normalizeClassId(x.Class, classIds) === cl);
  const cand = S.students.filter((st) => Number(st.Grade) === grade && (!cid || st.Class === cid)).sort((x, y) => natCompare(x.Class, y.Class) || natCompare(x.Name, y.Name));
  const lock = (st) => {
    const cur = (st.EnrolledSubjects || {})[sub.Name];
    if (st.IntensiveEnglish && grade <= 9 && IE_REMOVED.includes(sub.Name)) return 'Intensive English student';
    if (!st.IntensiveEnglish && IE_SUBJECTS.includes(sub.Name)) return 'Not an Intensive English student';
    if (!classOffered(sub, st.Class)) return `${sub.Name} is not offered to ${st.Class}`;
    if (!cid) { const ct = classTeacher(st.Class); if (ct) return `Class teacher ${ct.TeacherCode}`; }
    if (cur !== undefined && cur !== group && !isAdmin()) return `Already in the block of ${blockLabel(sub.Name, cur, grade)}`;
    return '';
  };
  const rows = cand.map((st) => { const locked = lock(st); const on = (st.EnrolledSubjects || {})[sub.Name] === group; return { st, locked, on, sib: !locked && !on ? trackSibling(st, sub.Name) : '' }; });
  const classesIn = uniq(cand.map((x) => x.Class));
  const m = openModal({
    title: `Students - ${sub.Name} ${cid ? 'class ' + cid : 'Grade ' + grade + ' block ' + group}`, wide: true,
    body: `<div class="toolbar"><input type="search" id="en-q" class="cell-input grow" placeholder="Search name or ID" aria-label="Search students">
        ${classesIn.length > 1 ? `<select id="en-cls" class="cell-input" aria-label="Class">${options(classesIn, '', { blank: 'All classes' })}</select>` : ''}
        <button type="button" class="btn btn-sm" data-en="all">Tick shown</button><button type="button" class="btn btn-sm" data-en="none">Untick shown</button>
        <span class="muted" id="en-n"></span></div>
      <div class="en-list" id="en-list">${rows.map(({ st, locked, on, sib }) => `<label class="check en-row ${locked ? 'muted' : ''}" data-id="${esc(st.StudentID)}" data-cls="${esc(st.Class)}" data-s="${esc((st.Name + ' ' + st.StudentID).toLowerCase())}">
        <input type="checkbox" data-sid="${esc(st.StudentID)}" ${on ? 'checked' : ''} ${locked ? 'disabled' : ''}> <b>${esc(st.Name)}</b> <small class="muted">${esc(st.StudentID)} &middot; ${esc(st.Class)}${locked ? ' &middot; ' + esc(locked) : ''}${sib ? ` &middot; now in <b>${esc(sib)}</b>, tick to switch to ${esc(sub.Name)}` : ''}</small></label>`).join('') || '<p class="empty">There are no students in this grade.</p>'}</div>`,
    footer: [
      { label: 'Cancel' },
      {
        label: 'Save students', kind: 'primary',
        onClick: async () => {
          const ops = [];
          rows.forEach(({ st, locked, on, sib }) => {
            if (locked) return;
            const now = $(`[data-sid="${CSS.escape(st.StudentID)}"]`, m.el).checked;
            if (now && !on) ops.push({ id: st.StudentID, sub: sub.Name, group, ...(sib ? { replace: sib } : {}) });
            else if (!now && on) ops.push({ id: st.StudentID, sub: sub.Name, group: null });
          });
          if (!ops.length) { toast('No change to save.', 'info'); return true; }
          const switched = ops.filter((o) => o.replace).length;
          const added = ops.filter((o) => o.group).length - switched, removed = ops.length - ops.filter((o) => o.group).length;
          await enrolStudents(a.TeacherCode, ops, `${sub.Name} ${cid ? 'class ' + cid : 'Grade ' + grade + ' block ' + group}: ${added} added, ${switched} switched track, ${removed} removed`);
          toast(`${added} added${switched ? `, ${switched} switched track` : ''}, ${removed} removed.`, 'success');
          return true;
        }
      }
    ],
    onOpen: (api) => {
      const root = api.el;
      const shown = () => $$('.en-row', root).filter((r) => !r.hidden);
      const count = () => { $('#en-n', root).textContent = `${$$('[data-sid]:checked', root).length} ticked`; };
      const filter = () => {
        const q = $('#en-q', root).value.trim().toLowerCase();
        const cl = $('#en-cls', root) ? $('#en-cls', root).value : '';
        $$('.en-row', root).forEach((r) => { r.hidden = !!((q && !r.dataset.s.includes(q)) || (cl && r.dataset.cls !== cl)); });
      };
      root.addEventListener('input', (e) => { if (e.target.id === 'en-q') filter(); });
      root.addEventListener('change', (e) => { if (e.target.id === 'en-cls') filter(); count(); });
      root.addEventListener('click', (e) => {
        const b = e.target.closest('[data-en]');
        if (!b) return;
        shown().forEach((r) => { const i = $('input', r); if (!i.disabled) i.checked = b.dataset.en === 'all'; });
        count();
      });
      count();
    }
  });
  return m;
}

async function msSetVenue(id, venue) {
  const a = S.assignments.find((x) => x.id === id);
  if (!a || (!UI.teacher && !isAdmin())) return;
  const data = { TeacherCode: a.TeacherCode, SubjectID: a.SubjectID, Grade: a.Grade, Class: a.Class || '', Group: a.Group || '', Venue: venue, Notes: a.Notes || '' };
  try { await saveAs('assignments', a.TeacherCode, a.id, data); toast('Venue saved.', 'success', 1800); } catch (e) { /* reported */ }
}

async function msRemove(id) {
  const a = S.assignments.find((x) => x.id === id);
  if (!a) return;
  const ok = await confirmDialog(`Remove ${esc(subjectName(a.SubjectID))} ${esc(a.Class ? 'class ' + a.Class : a.Group === WHOLE_GRADE_GROUP ? 'whole grade' : 'group ' + a.Group)} from the subjects? Students stay enrolled.`, { danger: true, okLabel: 'Remove' });
  if (!ok) return;
  try {
    await removeAs('assignments', a.TeacherCode, a.id, { TeacherCode: a.TeacherCode, SubjectID: a.SubjectID, Grade: a.Grade, Class: a.Class || '', Group: a.Group || '', Venue: a.Venue || '', Notes: a.Notes || '', Removed: true });
    toast('Removed.', 'success');
    if (UI.built.has('mysubjects')) msRefresh();
    if (UI.built.has('subjects')) subjectsRefresh();
  } catch (e) { /* reported */ }
}

/* =====================================================================
   My Homeroom (the class name list with every subject, its problems, and subject changes)
   ===================================================================== */

/** The classes the person looking after can open: all classes for the admin, the homeroom classes for a homeroom teacher. */
const homeroomChoices = () => (isAdmin() ? S.classes.slice().sort((a, b) => natCompare(a.ClassID, b.ClassID)) : homeroomClassesOf(UI.teacher && UI.teacher.code));
/** True when the signed-in teacher is the homeroom teacher of the student's class. */
const isHomeroomOf = (st) => !!(st && UI.teacher && !isAdmin() && homeroomClassesOf(UI.teacher.code).some((cl) => cl.ClassID === st.Class));

function homeroomBuild() {
  const root = $('#view-homeroom');
  root.innerHTML = '<div id="hr-body"></div>';
  bindActions(root, {
    pick: (b) => { UI.f.homeroom.cls = b.dataset.cls; homeroomRefresh(); },
    view: (b) => openStudentCard(b.dataset.id),
    edit: (b) => openHomeroomEditor(b.dataset.id),
    fillcore: () => homeroomFillCore(),
    print: () => { const cid = UI.f.homeroom.cls; if (cid) printHtml(classSubjectSheetHtml(cid), { orientation: 'landscape' }); },
    login: () => openTeacherLogin()
  });
  root.addEventListener('change', (e) => { if (e.target.id === 'hr-cls') { UI.f.homeroom.cls = e.target.value; homeroomRefresh(); } });
}

function classProblems(cid) {
  const c = ctx();
  const list = (c.studentsByClass[cid] || []).slice().sort(byClassName);
  const cl = c.classById[cid];
  const missing = [];
  const noTeacher = new Map();
  let noStream = false;
  list.forEach((s) => {
    const ev = c.evals[s.StudentID];
    if (ev.issues.noStream) noStream = true;
    if (ev.issues.missing) missing.push({ st: s, labels: ev.missing.map((m) => m.label) });
    Object.keys(s.EnrolledSubjects || {}).forEach((n) => { if (!teacherCodesFor(s, n).length) noTeacher.set(n, (noTeacher.get(n) || 0) + 1); });
  });
  return { list, cl, missing, noTeacher, noStream };
}

function homeroomRefresh() {
  const body = $('#hr-body');
  if (!body) return;
  const choices = homeroomChoices();
  if (!choices.length) { body.innerHTML = '<p class="empty">No homeroom class is assigned to you.</p>'; return; }
  const f = UI.f.homeroom;
  if (!choices.some((x) => x.ClassID === f.cls)) f.cls = choices[0].ClassID;
  const cid = f.cls;
  const c = ctx();
  const { list, cl, missing, noTeacher, noStream } = classProblems(cid);
  const canEdit = isAdmin() || (UI.teacher && homeroomClassesOf(UI.teacher.code).some((x) => x.ClassID === cid));
  const picker = choices.length > 1
    ? (isAdmin()
      ? `<select id="hr-cls" class="cell-input" aria-label="Class">${options(choices.map((x) => ({ value: x.ClassID, label: x.ClassID })), cid)}</select>`
      : choices.map((x) => `<button type="button" class="btn btn-sm ${x.ClassID === cid ? 'btn-primary' : ''}" data-act="pick" data-cls="${esc(x.ClassID)}">${esc(x.ClassID)}</button>`).join(' '))
    : '';
  const probs = [];
  if (noStream) probs.push('This class has no stream yet, so the required subjects cannot be checked. Ask the admin to set it in Classes.');
  if (missing.length) probs.push(`${missing.length} student${missing.length === 1 ? '' : 's'} not fully assigned: ${missing.slice(0, 6).map((m) => `<button type="button" class="name-link" data-act="edit" data-id="${esc(m.st.StudentID)}">${esc(m.st.Name)}</button> (${esc(m.labels.join(', '))})`).join('; ')}${missing.length > 6 ? `; and ${missing.length - 6} more` : ''}.`);
  if (noTeacher.size) probs.push(`Subjects with no teacher yet: ${[...noTeacher].map(([n, k]) => `${esc(n)} (${k})`).join(', ')}.`);
  const cols = (() => {
    const base = subjectColumns(list);
    const have = new Set(base.map((x) => x.name));
    const order = SUBJECT_ORDER();
    list.forEach((s) => c.evals[s.StudentID].missing.filter((m) => m.type === 'core').forEach((m) => { if (!have.has(m.label)) { have.add(m.label); base.push({ name: m.label, id: (c.subjectByName[m.label] || {}).SubjectID || m.label }); } }));
    return base.sort((a, b) => (order[a.name] ?? 99) - (order[b.name] ?? 99));
  })();
  const rows = list.map((s, i) => {
    const ev = c.evals[s.StudentID];
    const v = `data-act="view" data-id="${esc(s.StudentID)}"`;
    const missingNames = new Set(ev.missing.filter((m) => m.type === 'core').map((m) => m.label));
    const cells = cols.map((col) => {
      if ((s.EnrolledSubjects || {})[col.name] === undefined) return missingNames.has(col.name) && !ev.hasException ? '<td class="sj-cell sj-miss" title="Not assigned yet">needed</td>' : '<td class="sj-cell"></td>';
      const t = teacherCodesFor(s, col.name);
      const extra = ev.extras.includes(col.name);
      return `<td class="sj-cell ${extra ? 'sj-extra' : ''}" ${v}>${t.length ? t.map((k) => `<span class="tcode" title="${esc(fullName(k))}">${esc(k)}</span>`).join(' ') : '<span class="chip-noteacher" title="No teacher mapped yet">?</span>'}${extra ? '<span class="sj-x" title="Extra subject">+</span>' : ''}</td>`;
    }).join('');
    const slotMiss = ev.missing.filter((m) => m.type === 'slot').map((m) => m.label);
    return `<tr class=""><td class="num">${i + 1}</td><td class="sticky-name"><button type="button" class="name-link" ${v}>${esc(s.Name)}</button>${s.IntensiveEnglish ? ' ' + badge('IE', 'ie') : ''}</td><td ${v}>${esc(s.Gender)}</td>${cells}
      <td class="sj-check" ${v}>${slotMiss.length && !ev.hasException ? `<span class="badge badge-bad">${esc(slotMiss.join(', '))}</span>` : ev.issues.missing || ev.issues.noStream ? '' : badge('OK', 'ok')}</td>
      <td class="actions">${canEdit ? `<button type="button" class="btn btn-sm" data-act="edit" data-id="${esc(s.StudentID)}">Subjects</button>` : ''}</td></tr>`;
  }).join('');
  body.innerHTML = `<div class="panel">
    <div class="gal-head"><h2>${esc(cid)} <small class="muted">${list.length} students${cl && (cl.Stream || '') ? ' &middot; ' + esc(cl.Stream) : ''}</small></h2><span class="spacer"></span>${picker}
      ${canEdit ? '<button type="button" class="btn btn-sm" data-act="fillcore">Add missing core subjects</button>' : ''}
      <button type="button" class="btn btn-sm" data-act="print">Print</button></div>
    ${homeroomLine(cid) ? `<p class="hr-line"><b>${esc(homeroomLine(cid))}</b></p>` : ''}
    ${probs.length ? `<div class="note note-warn"><b>To fix</b><ul>${probs.map((p) => `<li>${p}</li>`).join('')}</ul></div>` : '<div class="note">No problems found.</div>'}
    <div class="table-wrap sheet-scroll tbl-scroll"><table class="data sj-table"><thead><tr><th class="num">#</th><th class="sticky-name">Name</th><th>Sex</th>${cols.map((col) => `<th class="sj-head" title="${esc(col.name)}">${esc(col.id)}</th>`).join('')}<th>Check</th><th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${5 + cols.length}" class="empty">No students in this class.</td></tr>`}</tbody></table></div>
    <p class="muted small">Each subject shows the short name of its teacher. ? means no teacher yet, + an extra subject. Click a name for details, Subjects to change what the student takes.</p></div>`;
}

function classSubjectSheetHtml(cid) {
  const c = ctx();
  const list = (c.studentsByClass[cid] || []).slice().sort(byClassName);
  const cols = subjectColumns(list);
  const rows = list.map((s) => [esc(s.Name), esc(s.Gender), ...cols.map((col) => ((s.EnrolledSubjects || {})[col.name] === undefined ? '' : esc(teacherCodesFor(s, col.name).join(' ') || '?')))]);
  return `${sheetHead(`Class ${cid} - subjects and teachers`, homeroomLine(cid))}
    <p class="sheet-teacher"><b>${esc(homeroomLine(cid))}</b></p>
    ${simpleTable(['Name', 'Sex', ...cols.map((col) => col.id)], rows, { numbered: true, emptyText: 'No students.' })}`;
}

/** Fills the required core subjects that students of the class do not have yet. */
async function homeroomFillCore() {
  const cid = UI.f.homeroom.cls;
  const c = ctx();
  const ops = [];
  (c.studentsByClass[cid] || []).forEach((s) => {
    const ev = c.evals[s.StudentID];
    if (ev.hasException) return;
    ev.missing.filter((m) => m.type === 'core').forEach((m) => {
      const sub = c.subjectByName[m.label];
      if (sub && classOffered(sub, s.Class)) ops.push({ id: s.StudentID, sub: sub.Name, group: defaultGroupFor(sub) });
    });
  });
  if (!ops.length) { toast('No core subject is missing.', 'info'); return; }
  const ok = await confirmDialog(`Add <b>${ops.length}</b> missing core subject entr${ops.length === 1 ? 'y' : 'ies'} to class ${esc(cid)}?`, { okLabel: 'Add' });
  if (!ok) return;
  try {
    await enrolStudents(UI.teacher ? UI.teacher.code : '', ops, `Homeroom ${cid}: ${ops.length} core subject entries added`);
    toast(`${ops.length} added.`, 'success');
  } catch (e) { /* reported */ }
}

/** Popup for the homeroom teacher (or admin): tick core subjects, pick one option for each track, add or remove extras. */
function openHomeroomEditor(sid) {
  const c = ctx();
  const st = c.studentById[sid];
  if (!st) return null;
  const code = UI.teacher ? UI.teacher.code : '';
  if (!isAdmin() && !isHomeroomOf(st)) { toast('Only the homeroom teacher can change this.', 'error'); return null; }
  const grade = Number(st.Grade);
  const req = requirementsFor(grade, effectiveStream(st, c.classById[st.Class]), !!st.IntensiveEnglish, st.Class);
  const cur = { ...(st.EnrolledSubjects || {}) };
  const planned = new Set([...req.core, ...req.slots.flatMap((s) => s.options)]);
  const extras = Object.keys(cur).filter((n) => !planned.has(n));
  const offered = offeredSubjects(grade).filter((s) => subjectOfferedIn(s, grade, st.Class)).map((s) => s.Name).filter((n) => !planned.has(n) && !extras.includes(n));
  const groupSel = (name) => {
    if (!groupApplies(st, name)) return '';
    const codes = blockChoices(name, grade, cur[name] || '');
    const have = cur[name] || soleBlock(name, grade);
    return `<select class="cell-input hr-grp" data-grp="${esc(name)}" aria-label="Subject block of ${esc(name)}">${options(codes, have || (codes[0] || {}).value || '')}</select>`;
  };
  const row = (name, checked) => `<label class="check hr-sub"><input type="checkbox" data-sub="${esc(name)}" ${checked ? 'checked' : ''}> ${esc(name)}</label>${groupSel(name)}`;
  const body = `${homeroomLine(st.Class) ? `<p class="hr-line"><b>${esc(homeroomLine(st.Class))}</b></p>` : ''}
    <p class="muted">${esc(studentInfoLine(st, c.evals[sid]))}</p>
    ${req.mode === 'unassigned' ? '<div class="note note-warn">This class has no stream yet. Ask the admin to set it in Classes. You can still add extra subjects.</div>' : ''}
    ${req.core.length ? `<h3>Core subjects</h3><div class="hr-grid">${req.core.map((n) => row(n, cur[n] !== undefined)).join('')}</div>` : ''}
    ${req.slots.length ? `<h3>Choices (one each)</h3>${req.slots.map((sl) => {
      const on = sl.options.find((o) => cur[o] !== undefined) || '';
      return `<div class="hr-slot"><label class="lbl" for="hs-${esc(sl.id)}">${esc(sl.label)}</label><select id="hs-${esc(sl.id)}" class="cell-input" data-slot="${esc(sl.id)}">${options(sl.options, on, { blank: 'Not chosen' })}</select><span data-slotgrp="${esc(sl.id)}">${on ? groupSel(on) : ''}</span></div>`;
    }).join('')}` : ''}
    <h3>Extra subjects</h3><div class="hr-grid" id="hr-extras">${extras.map((n) => row(n, true)).join('') || '<span class="muted">None</span>'}</div>
    ${offered.length ? `<div class="hr-slot"><label class="lbl" for="hr-add">Add an extra subject</label><select id="hr-add" class="cell-input">${options(offered, '', { blank: 'Choose' })}</select></div>` : ''}`;
  const m = openModal({
    title: `Subjects - ${st.Name}`, wide: true, body,
    footer: [
      { label: 'Cancel' },
      {
        label: 'Save', kind: 'primary',
        onClick: async () => {
          const want = {};
          const groupOf = (name) => { const sel = $(`[data-grp="${CSS.escape(name)}"]`, m.el); return sel && sel.value ? sel.value : (cur[name] !== undefined && cur[name] !== '' ? cur[name] : defaultGroupFor(c.subjectByName[name] || {})); };
          $$('[data-sub]', m.el).forEach((i) => { if (i.checked) want[i.dataset.sub] = groupOf(i.dataset.sub); });
          req.slots.forEach((sl) => { const v = $(`[data-slot="${CSS.escape(sl.id)}"]`, m.el).value; if (v) want[v] = groupOf(v); });
          const add = $('#hr-add', m.el);
          if (add && add.value) want[add.value] = groupOf(add.value);
          const ops = [];
          Object.keys(cur).forEach((n) => { if (want[n] === undefined) ops.push({ id: sid, sub: n, group: null }); });
          Object.entries(want).forEach(([n, g]) => { if (cur[n] === undefined || String(cur[n]) !== String(g)) ops.push({ id: sid, sub: n, group: g }); });
          if (!ops.length) { toast('No change to save.', 'info'); return true; }
          await enrolStudents(code, ops, `Homeroom ${st.Class}: ${st.Name} - ${ops.filter((o) => o.group).length} set, ${ops.filter((o) => !o.group).length} removed`);
          toast('Saved.', 'success');
          return true;
        }
      }
    ],
    onOpen: (api) => {
      api.el.addEventListener('change', (e) => {
        const t = e.target;
        if (!t.dataset || !t.dataset.slot) return;
        const holder = $(`[data-slotgrp="${CSS.escape(t.dataset.slot)}"]`, api.el);
        if (holder) holder.innerHTML = t.value ? groupSel(t.value) : '';
      });
    }
  });
  return m;
}

VIEWS.home = { build: homeBuild, refresh: homeRefresh };
VIEWS.homeroom = { build: homeroomBuild, refresh: homeroomRefresh };
VIEWS.settings = { build: settingsBuild, refresh: settingsRefresh };
VIEWS.mysubjects = { build: mySubjectsBuild, refresh: msRefresh };

const FEATURE_API = {
  S, UI, COL, GRADES, VIEWS, store, IS_CONFIGURED,
  $, $$, esc, options, openModal, confirmDialog, toast, bindActions, download, slug, today, debounce,
  ctx, fullName, teacherName, subjectName, gradeClasses, gradeList, offeredSubjects, classOffered, subjectIsWholeGrade,
  natCompare, uniq, toCsv, normalizeClassId, isAdmin, saveDoc, removeDoc, runBatch, printHtml, brand, sheetBrandHead,
  ensureXLSX, loadScript, logActivity, showTab, requireAdmin, defaultGroupFor, assignmentStudentCount, WHOLE_GRADE_GROUP,
  docId, entryLabel, TT_DAYS, TT_PERIOD_NUMBERS, periodInfo, slotsOfTeacher, assignmentStudents, teachingStaff, homeroomClassesOf,
  coordCan, coordTeachers, coordRule, roleLevel, departments, departmentOf, subjectColor, textOn, confirmDialog,
  appSettings, isLocked, lockedNow, lockNoteHtml, LOCK_TEXT, openThemePicker, setSidebar, sidebarOpen, tabAllowed, tabLabel, renderTabs, openTeacherLogin,
  blockWho, blockLabel, blockChoices, soleBlock, subjectOfferedIn, openMicrosoftList,
  venueLabel: (id) => { const v = allVenues().find((x) => x.VenueID === id); return v ? v.Name : (id || ''); }
};
installFeatures(FEATURE_API);
installV7(FEATURE_API);
installV8(FEATURE_API);

/** Menu button, backdrop, light/dark button and the school-wide font. */
const MODE_ICONS = {
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>'
};
function updateModeButton() {
  const b = $('#btn-mode');
  if (!b || !window.IISMTheme) return;
  const dark = window.IISMTheme.isDark();
  b.querySelector('svg').innerHTML = dark ? MODE_ICONS.sun : MODE_ICONS.moon;
  b.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
}
/** Applies the school default font from Settings, unless this person chose their own in Customise. */
function applyAppearance() {
  const T = window.IISMTheme;
  if (!T) return;
  const a = appSettings();
  if (a.Font || a.FontSize) T.applyFont(a.Font || 'comfortaa', a.FontSize || 'm', true);
  const own = T.getOwnFont && T.getOwnFont();
  if (own) T.applyFont(own.f, own.s, false); /* a person's own choice wins over the school default */
}
function initChrome() {
  let saved = null;
  try { saved = localStorage.getItem('iism.sb'); } catch (e) { /* storage blocked */ }
  if (saved === '0') document.body.classList.add('sb-collapsed');
  $('#btn-menu').addEventListener('click', () => setSidebar(!sidebarOpen()));
  $('#sb-backdrop').addEventListener('click', () => setSidebar(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('sb-open')) setSidebar(false); });
  $('#btn-mode').addEventListener('click', () => { window.IISMTheme.toggleMode(); });
  document.addEventListener('iism-mode', updateModeButton);
  updateModeButton();
  $('.side-account').addEventListener('click', (e) => {
    if (e.target.closest('.side-link') && !window.matchMedia('(min-width: 1000px)').matches) setSidebar(false);
  });
}

function init() {
  $('#tabs').addEventListener('click', (e) => {
    const t = e.target.closest('.tab');
    if (!t) return;
    showTab(t.dataset.tab);
    if (!window.matchMedia('(min-width: 1000px)').matches) setSidebar(false);
  });
  initChrome();
  loadSavedTeacher();
  window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (VIEWS[h] && h !== UI.tab) showTab(h); });
  const banner = $('#demo-banner');
  if (!IS_CONFIGURED) {
    banner.hidden = false;
    banner.innerHTML = LOAD_ERROR ? esc(LOAD_ERROR) : '<b>Demo.</b> Add your Supabase values to supabase-config.js. Data stays in this tab only.';
  }
  initAuth();
  initPwa();
  initResponsive();
  startSync();
  renderAuth();
  // Everyone starts on Home (an old #students link or a saved shortcut no longer jumps to another tab).
  showTab('home');
  if (!IS_CONFIGURED) loadDemoData();
}

init();
