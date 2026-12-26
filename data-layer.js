/* =====================================================================
   data-layer.js  -  the app talks to Supabase ONLY through this file.
   It keeps the same simple "documents" the app has always used
   (Name, Role, EnrolledSubjects ...) and maps them to table columns.
   ===================================================================== */

import { supabase } from './supabase-config.js';

/* Table specs. f = [document field, column, type]
   types: s text, i integer, b boolean, o object (jsonb), a array (jsonb) */
const SPEC = {
  staff: { pk: 'teacher_code', idf: 'TeacherCode',
    f: [['Name', 'name', 's'], ['Role', 'role', 's']],
    priv: { table: 'staff_private', pk: 'teacher_code', f: [['TeacherID', 'teacher_id', 's']] } },
  classes: { pk: 'class_id', idf: 'ClassID',
    f: [['ClassName', 'class_name', 's'], ['Grade', 'grade', 'i'], ['Section', 'section', 's'], ['Stream', 'stream', 's'],
      ['HomeroomTeacherCode', 'homeroom_teacher_code', 's'], ['Capacity', 'capacity', 'i']] },
  subjects: { pk: 'subject_id', idf: 'SubjectID',
    f: [['Name', 'name', 's'], ['Groups', 'groups', 'o'], ['ExamPapers', 'exam_papers', 'a'], ['ExamPapersByGrade', 'exam_papers_by_grade', 'o'],
      ['OfferedGrades', 'offered_grades', 'a'], ['OfferedClasses', 'offered_classes', 'a'], ['WholeGrade', 'whole_grade', 'b']] },
  students: { pk: 'student_id', idf: 'StudentID',
    f: [['Name', 'name', 's'], ['Gender', 'gender', 's'], ['Class', 'class', 's'], ['Grade', 'grade', 'i'], ['Stream', 'stream', 's'],
      ['IntensiveEnglish', 'intensive_english', 'b'], ['EnrolledSubjects', 'enrolled_subjects', 'o'], ['SubjectOverrideNotes', 'subject_override_notes', 's'],
      ['ApprovedException', 'approved_exception', 'b'], ['SportHouse', 'sport_house', 's'], ['Club', 'club', 's'], ['Nationality', 'nationality', 's'], ['Props', 'props', 'o']],
    priv: { table: 'student_private', pk: 'student_id', f: [['BirthDate', 'birth_date', 's']] } },
  teaching_assignments: { pk: 'id', idf: null,
    f: [['TeacherCode', 'teacher_code', 's'], ['SubjectID', 'subject_id', 's'], ['Grade', 'grade', 'i'], ['Class', 'class', 's'], ['Group', 'group_code', 's'],
      ['Venue', 'venue', 's'], ['Notes', 'notes', 's'], ['Removed', 'removed', 'b']] },
  venues: { pk: 'venue_id', idf: 'VenueID',
    f: [['Name', 'name', 's'], ['SeatingCapacity', 'seating_capacity', 'i']] },
  exam_timetable: { pk: 'exam_id', idf: 'ExamID',
    f: [['SubjectID', 'subject_id', 's'], ['PaperName', 'paper_name', 's'], ['Grade', 'grade', 'i'], ['Date', 'exam_date', 's'], ['StartTime', 'start_time', 's'],
      ['EndTime', 'end_time', 's'], ['VenueID', 'venue_id', 's'], ['InvigilatorTeacherCodes', 'invigilator_teacher_codes', 'a'], ['AssignedStudentIDs', 'assigned_student_ids', 'a']] },
  timetable: { pk: 'id', idf: null,
    f: [['TeacherCode', 'teacher_code', 's'], ['Day', 'day', 's'], ['Period', 'period', 'i'], ['Entries', 'entries', 'a'], ['Color', 'color', 's']] },
  calendar_events: { pk: 'event_id', idf: 'EventID',
    f: [['Title', 'title', 's'], ['Start', 'start_date', 's'], ['End', 'end_date', 's'], ['AllDay', 'all_day', 'b'], ['StartTime', 'start_time', 's'],
      ['EndTime', 'end_time', 's'], ['Type', 'type', 's'], ['Color', 'color', 's'], ['Notes', 'notes', 's'], ['Holiday', 'holiday', 'b']] },
  relief: { pk: 'id', idf: null,
    f: [['Date', 'rel_date', 's'], ['Period', 'period', 'i'], ['AbsentCode', 'absent_code', 's'], ['ReliefCode', 'relief_code', 's'],
      ['Entries', 'entries', 'a'], ['Note', 'note', 's'], ['By', 'by_code', 's']] },
  activity_log: { pk: 'id', idf: null,
    f: [['Actor', 'actor', 's'], ['Role', 'role', 's'], ['Action', 'action', 's'], ['Summary', 'summary', 's'], ['At', 'at_time', 's'], ['TeacherCode', 'teacher_code', 's']],
    noExtra: true },
  settings: { pk: 'id', idf: null, f: [], json: true }
};

/** Tables that update live. The others load once and refresh on the Refresh button. */
const LIVE = ['students', 'teaching_assignments', 'timetable', 'exam_timetable', 'settings', 'relief'];
/** Tables that only signed-in staff can read (the database enforces it too: see update-v12.sql and update-v18.sql). */
const PRIVATE = new Set(['students', 'relief']);
/** Private tables that signed-in teachers and staff also get live (their Microsoft sign-in may read them directly). */
const STAFF_LIVE = new Set(['relief']);
/** Tables that visitors read without the student IDs in them (the function exam_list in update-v14.sql leaves them out). */
const LIMITED = new Set(['exam_timetable']);
const PAGE = 1000;
const IGNORE = new Set(['TeacherPass', 'LoginCode', 'EnrolBy', 'id']);
const ONE = (v) => JSON.parse(JSON.stringify(v));

/* ---------- value conversion ---------- */
function rd(v, t) {
  if (t === 's') return v == null ? '' : String(v);
  if (t === 'i') return v == null ? null : Number(v);
  if (t === 'b') return !!v;
  if (t === 'o') return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  return Array.isArray(v) ? v : [];
}
function wr(v, t) {
  if (t === 's') return v == null ? '' : String(v);
  if (t === 'i') { if (v === '' || v == null) return null; const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : null; }
  if (t === 'b') return !!v;
  if (t === 'o') return v && typeof v === 'object' && !Array.isArray(v) ? ONE(v) : {};
  return Array.isArray(v) ? ONE(v) : [];
}

const knownFields = (table) => {
  const sp = SPEC[table];
  return new Set([...sp.f.map((x) => x[0]), ...(sp.priv ? sp.priv.f.map((x) => x[0]) : []), ...(sp.idf ? [sp.idf] : [])]);
};
const extrasOf = (table, doc) => {
  const k = knownFields(table), out = {};
  Object.keys(doc || {}).forEach((key) => { if (!k.has(key) && !key.startsWith('_') && !IGNORE.has(key) && doc[key] !== undefined) out[key] = doc[key]; });
  return out;
};

export function fromRow(table, row) {
  const sp = SPEC[table];
  if (sp.json) return { ...(row.data || {}), _id: row.id };
  const d = sp.noExtra ? {} : { ...(row.extra || {}) };
  sp.f.forEach(([F, c, t]) => { d[F] = rd(row[c], t); });
  if (sp.idf) d[sp.idf] = row[sp.pk];
  d._id = row[sp.pk];
  if (table === 'teaching_assignments') d._marksOk = row.marks_ok !== false;   // set only by the database (update-v18.sql), so never sent back
  return d;
}

/** Normalised copy of a document as the database would return it (used to update the local copy after a save). */
function normDoc(table, doc, full) {
  const sp = SPEC[table];
  if (sp.json) return ONE(Object.fromEntries(Object.entries(doc).filter(([k, v]) => !k.startsWith('_') && v !== undefined)));
  const out = {};
  sp.f.forEach(([F, , t]) => { if (F in doc) out[F] = rd(wr(doc[F], t), t); else if (full) out[F] = rd(null, t); });
  if (sp.priv) sp.priv.f.forEach(([F, , t]) => { if (F in doc) out[F] = rd(wr(doc[F], t), t); });
  if (!sp.noExtra) Object.assign(out, ONE(extrasOf(table, doc)));
  return out;
}

/** Row for the main table, plus the private row (admin only). */
function toRow(table, id, doc, full, cur) {
  const sp = SPEC[table];
  if (sp.json) {
    const data = full ? normDoc(table, doc, true) : { ...normDoc(table, cur || {}, true), ...normDoc(table, doc, false) };
    return { row: { id, data }, priv: null };
  }
  const row = { [sp.pk]: id };
  sp.f.forEach(([F, c, t]) => { if (F in doc) row[c] = wr(doc[F], t); else if (full) row[c] = wr(null, t); });
  if (!sp.noExtra) {
    const ex = extrasOf(table, doc);
    if (full) row.extra = ONE(ex);
    else if (Object.keys(ex).length) row.extra = { ...extrasOf(table, cur || {}), ...ONE(ex) };
  }
  let priv = null;
  if (sp.priv) {
    const p = { [sp.priv.pk]: id };
    let any = false;
    sp.priv.f.forEach(([F, c, t]) => { if (F in doc) { p[c] = wr(doc[F], t); any = true; } });
    if (any) priv = p;
  }
  return { row, priv };
}

function wrapErr(e) {
  const msg = (e && e.message) || String(e);
  const err = new Error(msg);
  const denied = (e && (e.code === '42501' || e.status === 401 || e.status === 403)) || /row-level security|permission denied/i.test(msg);
  err.code = denied ? 'permission-denied' : ((e && e.code) || '');
  return err;
}

/* ---------- offline snapshot (staff-only tables are removed again when nobody is signed in) ---------- */
const IDB = 'iism-cache-v2';
const idb = () => new Promise((res, rej) => {
  if (!('indexedDB' in self)) { rej(new Error('no idb')); return; }
  const r = indexedDB.open(IDB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('t');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function idbGet(k) {
  try { const db = await idb(); return await new Promise((res) => { const q = db.transaction('t').objectStore('t').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); } catch (e) { return null; }
}
async function idbPut(k, v) {
  try { const db = await idb(); db.transaction('t', 'readwrite').objectStore('t').put(v, k); } catch (e) { /* ignored */ }
}

async function idbDel(k) {
  try { const db = await idb(); db.transaction('t', 'readwrite').objectStore('t').delete(k); } catch (e) { /* ignored */ }
}

/* ---------- the store ---------- */
export function makeSupabaseStore() {
  const cache = {}, listeners = {}, st = {};
  Object.keys(SPEC).forEach((t) => { cache[t] = new Map(); listeners[t] = new Set(); st[t] = { loaded: false, loading: null, at: 0 }; });
  let admin = false, teacher = null, channel = null, channelNo = 0, timers = {};
  const failed = new Set();   // error callbacks of the staff-only tables

  /** A past semester being looked at: { id, maps: { table: Map } }. It is shown in place of the normal tables, and nothing can be saved. */
  let past = null;
  const docs = (t) => [...((past && past.maps[t]) || cache[t]).values()].map((d) => ({ ...d }));
  const openOnly = () => { if (past) throw new Error('You are looking at a past semester. Go back to the current one to make changes.'); };
  const emit = (t, fromCache = false) => { listeners[t].forEach((cb) => { try { cb(docs(t), fromCache); } catch (e) { console.error(e); } }); };
  const later = (t) => { if (timers[t]) return; timers[t] = setTimeout(() => { timers[t] = null; emit(t, false); }, 40); };

  async function fetchAll(table, pk) {
    const out = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase.from(table).select('*').order(pk).range(from, from + PAGE - 1);
      if (error) throw wrapErr(error);
      out.push(...data);
      if (data.length < PAGE) break;
    }
    return out;
  }

  /** Who is reading: a change of person means the staff-only tables are read again (or emptied). */
  const reader = () => (admin ? 'admin' : teacher ? `${teacher.code}\u0000${teacher.pass}` : '');

  /** Teachers have no database account, so the student list comes from a function that checks their sign-in. */
  async function fetchStudents() {
    if (admin) return fetchAll('students', SPEC.students.pk);
    const out = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase.rpc('staff_students', { p_code: teacher.code, p_pass: teacher.pass }).order('student_id').range(from, from + PAGE - 1);
      if (error) {
        if (error.code === 'PGRST202') return fetchAll('students', SPEC.students.pk);   // update-v12.sql has not been run yet
        throw wrapErr(error);
      }
      out.push(...data);
      if (data.length < PAGE) break;
    }
    return out;
  }

  async function fetchExams() {
    if (admin) return fetchAll('exam_timetable', SPEC.exam_timetable.pk);
    const out = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase.rpc('exam_list', { p_code: teacher ? teacher.code : '', p_pass: teacher ? teacher.pass : '' }).order('exam_id').range(from, from + PAGE - 1);
      if (error) {
        if (error.code === 'PGRST202') return fetchAll('exam_timetable', SPEC.exam_timetable.pk);   // update-v14.sql has not been run yet
        throw wrapErr(error);
      }
      out.push(...data);
      if (data.length < PAGE) break;
    }
    return out;
  }

  /** Called after somebody signs in or out. */
  function readerChanged(before) {
    if (reader() === before) return;
    if (past) store.closeSemester();
    [...PRIVATE, ...LIMITED].forEach((t) => {
      if (!listeners[t].size) return;
      cache[t] = new Map();
      st[t].loaded = false;
      load(t, true).catch((e) => failed.forEach((f) => f(e)));
    });
  }

  async function loadPrivate(t) {
    const sp = SPEC[t];
    if (!sp.priv || !admin || !st[t].loaded) return;
    try {
      const rows = await fetchAll(sp.priv.table, sp.priv.pk);
      rows.forEach((r) => { const d = cache[t].get(r[sp.priv.pk]); if (d) sp.priv.f.forEach(([F, c, ty]) => { d[F] = rd(r[c], ty); }); });
      emit(t, false);
    } catch (e) { console.warn('private data not loaded', e); }
  }

  /** strict: also report a failed read when an older copy is already on screen (the Refresh button). */
  function load(t, force, strict) {
    const s = st[t];
    const key = PRIVATE.has(t) ? reader() : LIMITED.has(t) ? reader() || 'visitor' : 'all';
    if (!key) {   // a visitor: nothing to read, and nothing is left on this device
      s.key = key; s.loading = null; s.loaded = true; s.at = Date.now();
      cache[t] = new Map();
      idbDel(t);
      emit(t, false);
      return Promise.resolve();
    }
    if (s.loading && s.key === key && !strict) return s.loading;
    s.key = key;
    const run = (async () => {
      if (!s.loaded && !force) {
        const snap = await idbGet(t);
        if (s.key !== key) return;
        if (snap && snap.docs && snap.docs.length) {
          cache[t] = new Map(snap.docs.map((d) => [d._id, d]));
          s.loaded = true;
          emit(t, true);
        }
      }
      try {
        const rows = t === 'students' ? await fetchStudents() : t === 'exam_timetable' ? await fetchExams() : await fetchAll(t, SPEC[t].pk);
        if (s.key !== key) return;   // somebody signed in or out meanwhile
        const list = rows.map((r) => fromRow(t, r));
        idbPut(t, { docs: list, at: Date.now() });
        cache[t] = new Map(list.map((d) => [d._id, d]));
        s.loaded = true; s.at = Date.now();
        emit(t, false);
        if (admin) await loadPrivate(t);
      } catch (e) {
        if (s.key === key && (!s.loaded || strict)) throw e;
      }
    })().finally(() => { if (s.loading === run) s.loading = null; });
    s.loading = run;
    return run;
  }

  /** The live connection is closed when the page has been in the background for a while (saves the free database's memory and connections), and reopened with a fresh read on return. */
  let liveWanted = false, idleTimer = null;
  function stopLive() {
    if (!channel || !supabase) return;
    try { supabase.removeChannel(channel); } catch (e) { /* already closed */ }
    channel = null;
  }
  function startLive(resync) {
    if (channel || !supabase) return;
    channel = supabase.channel(`iism-live-${++channelNo}`);
    LIVE.filter((t) => admin || (teacher && STAFF_LIVE.has(t)) || !(PRIVATE.has(t) || LIMITED.has(t))).forEach((t) => {
      channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, (p) => {
        const sp = SPEC[t];
        if (p.eventType === 'DELETE') { cache[t].delete(p.old && p.old[sp.pk]); }
        else if (p.new) {
          const d = fromRow(t, p.new), cur = cache[t].get(d._id);
          if (cur && sp.priv) sp.priv.f.forEach(([F]) => { if (F in cur) d[F] = cur[F]; });
          cache[t].set(d._id, d);
        }
        later(t);
      });
    });
    let down = !!resync;
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED' && down) { down = false; LIVE.forEach((t) => { if (st[t].loaded) load(t, true).catch(() => {}); }); }
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') down = true;
    });
  }

  /* ----- applying a change to the local copy ----- */
  function applyLocal(op) {
    const t = op.col, sp = SPEC[t];
    if (!cache[t] || t === 'activity_log') return;
    if (op.type === 'delete') { cache[t].delete(op.id); return; }
    const cur = cache[t].get(op.id);
    const n = normDoc(t, op.data, op.type === 'set');
    const d = op.type === 'set' ? { ...n } : { ...(cur || fromRow(t, { [sp.pk]: op.id, ...(sp.json ? { data: {} } : {}) })), ...n };
    if (op.type === 'set' && cur && sp.priv) sp.priv.f.forEach(([F]) => { if (!(F in d) && F in cur) d[F] = cur[F]; });
    if (sp.idf) d[sp.idf] = op.id;
    d._id = op.id;
    if (cur && '_marksOk' in cur) d._marksOk = cur._marksOk;
    cache[t].set(op.id, d);
  }

  /* ----- sending changes ----- */
  async function upsert(table, rows, pk) {
    for (let i = 0; i < rows.length; i += 400) {
      const { error } = await supabase.from(table).upsert(rows.slice(i, i + 400), { onConflict: pk, defaultToNull: false });
      if (error) throw wrapErr(error);
    }
  }
  async function rpc(name, args) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw wrapErr(error);
    return data;
  }

  /** Teacher writes go through checked database functions. */
  async function teacherRun(t, run) {
    const groups = new Map();
    run.forEach((op) => {
      const pass = op.data.TeacherPass;
      const code = op.data.LoginCode || (t === 'activity_log' ? op.data.Actor : op.data.TeacherCode);
      const key = code + '\u0000' + pass;
      if (!groups.has(key)) groups.set(key, { code, pass, ops: [] });
      groups.get(key).ops.push(op);
    });
    for (const g of groups.values()) {
      const items = g.ops.map((o) => { const doc = { ...o.data }; delete doc.TeacherPass; delete doc.LoginCode; return { id: o.id, doc }; });
      if (t === 'teaching_assignments') await rpc('teacher_save_assignments', { p_code: g.code, p_pass: g.pass, p_items: items });
      else if (t === 'timetable') await rpc('teacher_save_slots', { p_code: g.code, p_pass: g.pass, p_items: items });
      else if (t === 'activity_log') for (const it of items) await rpc('teacher_log', { p_code: g.code, p_pass: g.pass, p_id: it.id, p_doc: it.doc });
      else throw wrapErr({ code: '42501', message: 'permission denied' });
    }
  }

  async function adminRun(t, type, run) {
    const sp = SPEC[t];
    if (type === 'delete') {
      for (let i = 0; i < run.length; i += 40) {
        const { error } = await supabase.from(t).delete().in(sp.pk, run.slice(i, i + 40).map((o) => o.id));
        if (error) throw wrapErr(error);
      }
      return;
    }
    const rows = [], privs = [];
    run.forEach((o) => {
      const r = toRow(t, o.id, o.data, type === 'set', cache[t] && cache[t].get(o.id));
      rows.push(r.row); if (r.priv) privs.push(r.priv);
    });
    await upsert(t, rows, sp.pk);
    if (privs.length) await upsert(sp.priv.table, privs, sp.priv.pk);
  }

  const signature = (t, o) => {
    const r = toRow(t, o.id, o.data, false, cache[t] && cache[t].get(o.id));
    return Object.keys(r.row).sort().join(',') + '|' + (r.priv ? Object.keys(r.priv).sort().join(',') : '');
  };

  const store = {
    mode: 'supabase',

    subscribe(t, cb, onErr) {
      listeners[t].add(cb);
      if (onErr && (PRIVATE.has(t) || LIMITED.has(t))) failed.add(onErr);
      if (st[t].loaded) queueMicrotask(() => { if (listeners[t].has(cb)) cb(docs(t), st[t].at === 0); });
      load(t, false).catch((e) => { if (onErr) onErr(e); });
      if (LIVE.includes(t)) { liveWanted = true; startLive(); }
      return () => listeners[t].delete(cb);
    },

    /** The signed-in teacher or staff member ({ code, pass }), or null after signing out. */
    setTeacher(t) {
      const before = reader();
      teacher = t && t.code && t.pass ? { code: t.code, pass: String(t.pass) } : null;
      readerChanged(before);
      if (!admin && reader() !== before && channel) { stopLive(); startLive(); }   // relief comes live only while somebody is signed in
    },

    setAdmin(flag) {
      const before = reader(), was = admin;
      admin = !!flag;
      readerChanged(before);
      if (was !== admin && channel) { stopLive(); startLive(); }   // only the admin gets student and exam changes live
      Object.keys(SPEC).forEach((t) => {
        const sp = SPEC[t];
        if (!sp.priv || !st[t].loaded || PRIVATE.has(t)) return;
        if (admin) loadPrivate(t);
        else { cache[t].forEach((d) => sp.priv.f.forEach(([F]) => { delete d[F]; })); emit(t, false); }
      });
    },

    /** Fails when anything could not be read, so the screen never says "Updated" on old data. */
    async refresh() {
      if (navigator.onLine === false) throw new Error('offline');
      const jobs = Object.keys(SPEC).filter((t) => (st[t].loaded || PRIVATE.has(t) || LIMITED.has(t)) && t !== 'activity_log').map((t) => load(t, true, true));
      await Promise.all(jobs);
    },
    /** Reload tables that do not update live, when they are older than maxAgeMs. */
    staleRefresh(maxAgeMs) {
      Object.keys(SPEC).forEach((t) => { if (st[t].loaded && t !== 'activity_log' && Date.now() - st[t].at > maxAgeMs) load(t, true).catch(() => {}); });
    },

    set(c, id, data) { return store.batch([{ type: 'set', col: c, id, data }]); },
    merge(c, id, data) { return store.batch([{ type: 'merge', col: c, id, data }]); },
    remove(c, id) { return store.batch([{ type: 'delete', col: c, id }]); },

    /** ops: [{type:'set'|'merge'|'delete', col, id, data}] */
    async batch(ops, onProgress) {
      if (ops.some((o) => o.col !== 'activity_log')) openOnly();
      const runs = [];
      ops.forEach((o) => {
        const teacher = o.type !== 'delete' && o.data && o.data.TeacherPass;
        const key = [o.col, o.type, teacher ? 'T' : 'A', o.type === 'merge' && !teacher ? signature(o.col, o) : ''].join('~');
        const last = runs[runs.length - 1];
        if (last && last.key === key) last.ops.push(o); else runs.push({ key, col: o.col, type: o.type, teacher: !!teacher, ops: [o] });
      });
      let done = 0;
      const touched = new Set();
      try {
        for (const r of runs) {
          if (r.teacher) await teacherRun(r.col, r.ops); else await adminRun(r.col, r.type, r.ops);
          r.ops.forEach((o) => { applyLocal(o); touched.add(o.col); });
          done += r.ops.length;
          if (onProgress) onProgress(done, ops.length);
        }
      } finally {
        touched.forEach((t) => { if (cache[t] && t !== 'activity_log') emit(t, false); });
      }
    },

    /** Teachers enrol students in their own subjects. ops: [{id, sub, group|null}] */
    async enrol(ops, by, pass) {
      openOnly();
      if (by) {
        for (let i = 0; i < ops.length; i += 200) {
          await rpc('teacher_enrol', { p_code: by, p_pass: pass, p_ops: ops.slice(i, i + 200).map((o) => ({ id: o.id, sub: o.sub, group: o.group, replace: o.replace || null })) });
        }
        ops.forEach((o) => {
          const d = cache.students.get(o.id);
          if (!d) return;
          const e = { ...(d.EnrolledSubjects || {}) };
          if (o.group == null) delete e[o.sub]; else e[o.sub] = o.group;
          if (o.replace) delete e[o.replace];
          d.EnrolledSubjects = e;
        });
        emit('students', false);
        return;
      }
      const merges = [];
      const per = new Map();
      ops.forEach((o) => {
        const base = per.get(o.id) || { ...((cache.students.get(o.id) || {}).EnrolledSubjects || {}) };
        if (o.group == null) delete base[o.sub]; else base[o.sub] = o.group;
        if (o.replace) delete base[o.replace];
        per.set(o.id, base);
      });
      per.forEach((e, id) => merges.push({ type: 'merge', col: 'students', id, data: { EnrolledSubjects: e } }));
      await store.batch(merges);
    },

    /* ----- relief (cover) records: always saved through checked database functions ----- */
    async reliefSave(items, by, pass) {
      openOnly();
      await rpc('relief_save', { p_code: by || '', p_pass: pass || '', p_items: items.map((it) => ({ id: it.id, doc: it.doc })) });
      items.forEach((it) => applyLocal({ type: 'set', col: 'relief', id: it.id, data: { ...it.doc, By: by || 'Admin' } }));
      emit('relief', false);
    },
    async reliefDelete(ids, by, pass) {
      openOnly();
      await rpc('relief_delete', { p_code: by || '', p_pass: pass || '', p_ids: ids });
      ids.forEach((id) => cache.relief.delete(id));
      emit('relief', false);
    },

    /* ----- attendance records (not public: read and written through checked database functions) ----- */
    async attSave(rows, by, pass) { openOnly(); return rpc('att_save', { p_code: by || '', p_pass: pass || '', p_rows: rows }); },
    attDay(date, ids, by, pass) { return rpc('att_day', { p_code: by || '', p_pass: pass || '', p_date: date, p_ids: ids }); },
    attOverview(date, by, pass) { return rpc('att_overview', { p_code: by || '', p_pass: pass || '', p_date: date }); },
    attRange(from, to, session, by, pass) { return rpc('att_range', { p_code: by || '', p_pass: pass || '', p_from: from, p_to: to, p_session: session }); },

    /* ----- semesters (update-v17.sql) ----- */
    /** Shows a past semester instead of the running one, for reading only. */
    async openSemester(id, by, pass) {
      const data = await rpc('semester_read', { p_code: by || '', p_pass: pass || '', p_id: id });
      const maps = {};
      Object.keys(data).forEach((t) => {
        if (!SPEC[t]) return;
        maps[t] = new Map(data[t].map((row) => { const d = fromRow(t, row); return [d._id, d]; }));
      });
      const old = maps.settings || new Map();
      maps.settings = new Map(cache.settings);   // today's logo and access, with the rules of that semester
      ['curriculum', 'marks'].forEach((k) => { if (old.has(k)) maps.settings.set(k, old.get(k)); else maps.settings.delete(k); });
      past = { id, maps };
      Object.keys(maps).forEach((t) => emit(t, false));
    },
    closeSemester() {
      if (!past) return;
      const tables = Object.keys(past.maps);
      past = null;
      tables.forEach((t) => emit(t, false));
    },
    pastSemester: () => (past ? past.id : ''),
    async semesterStart(p) { openOnly(); const r = await rpc('semester_start', { p }); await store.refresh(); return r; },
    async semesterUndo() { openOnly(); const r = await rpc('semester_undo', {}); await store.refresh(); return r; },
    async teacherReplace(p) { openOnly(); const r = await rpc('teacher_replace', { p }); await store.refresh(); return r; },

    /* ----- who may enter marks (update-v18.sql; admin only) ----- */
    async marksAllow(ids, ok) {
      openOnly();
      await rpc('marks_allow', { p_ids: ids, p_ok: ok });
      ids.forEach((id) => { const d = cache.teaching_assignments.get(id); if (d) cache.teaching_assignments.set(id, { ...d, _marksOk: ok }); });
      emit('teaching_assignments', false);
    },

    /* ----- personal look (colour, light or dark, font): only its owner can read it ----- */
    prefsGet(by, pass) { return rpc('prefs_get', { p_code: by || '', p_pass: pass || '' }); },
    prefsSave(data, by, pass) { return rpc('prefs_save', { p_code: by || '', p_pass: pass || '', p_data: data }); },

    /* ----- sports and COCU (house, club / society, sports, uniform body) ----- */
    async cocuSave(rows, by, pass) {
      openOnly();
      const n = await rpc('cocu_save', { p_code: by || '', p_pass: pass || '', p_rows: rows });
      rows.forEach((r) => {
        const cur = cache.students.get(r.id);
        if (!cur) return;
        cache.students.set(r.id, { ...cur, SportHouse: r.house, Club: r.club, Props: { ...(cur.Props || {}), 'Sports / games': r.sports, 'Uniform body': r.uniform, 'Elite club': r.elite || '' } });
      });
      emit('students', false);
      return n;
    },

    /* ----- a teacher's own subject colours (a checked database function; the admin writes the settings row directly) ----- */
    async tcolorsSave(map, by, pass) {
      openOnly();
      const n = await rpc('teacher_colors_save', { p_code: by || '', p_pass: pass || '', p_colors: map });
      const cur = cache.settings.get('tcolors') || { _id: 'tcolors' };
      cache.settings.set('tcolors', { ...cur, [by]: { ...map } });
      emit('settings', false);
      return n;
    },

    /* ----- feedback (teachers send through a checked function; only the admin reads) ----- */
    fbSubmit(message, page, by, pass) { return rpc('feedback_submit', { p_code: by || '', p_pass: pass || '', p_message: message, p_page: page || '' }); },
    async fbList() {
      const { data, error } = await supabase.from('feedback').select('*').order('created_at', { ascending: false }).limit(300);
      if (error) throw wrapErr(error);
      return data.map((r) => ({ id: r.id, by: r.by_code, message: r.message, page: r.page, status: r.status, at: r.created_at }));
    },
    async fbSet(id, status) {
      const { error } = await supabase.from('feedback').update({ status }).eq('id', id);
      if (error) throw wrapErr(error);
    },
    async fbDelete(id) {
      const { error } = await supabase.from('feedback').delete().eq('id', id);
      if (error) throw wrapErr(error);
    },

    /* ----- in-app notifications ----- */
    notifSend(n) { return rpc('notif_send', { p_code: '', p_pass: '', p_title: n.title, p_body: n.body || '', p_tab: n.tab || '', p_to: n.to || [], p_kind: n.kind || 'note' }); },
    notifList(by, pass) { return rpc('notif_list', { p_code: by || '', p_pass: pass || '' }); },
    notifRead(ids, by, pass) { return rpc('notif_read', { p_code: by || '', p_pass: pass || '', p_ids: ids }); },
    async notifSent() {
      const a = await supabase.from('notifications').select('*').order('created_at', { ascending: false }).limit(100);
      if (a.error) throw wrapErr(a.error);
      const ids = a.data.map((r) => r.id);
      const reads = {};
      if (ids.length) {
        const b = await supabase.from('notification_reads').select('notif_id').in('notif_id', ids).limit(5000);
        if (b.error) throw wrapErr(b.error);
        b.data.forEach((r) => { reads[r.notif_id] = (reads[r.notif_id] || 0) + 1; });
      }
      return a.data.map((r) => ({ id: r.id, title: r.title, body: r.body, tab: r.tab, kind: r.kind, all: r.to_all, to: r.to_codes || [], by: r.by_code, at: r.created_at, reads: reads[r.id] || 0 }));
    },
    async notifDelete(id) {
      const { error } = await supabase.from('notifications').delete().eq('id', id);
      if (error) throw wrapErr(error);
    },

    /** Newest rows first, never more than n. */
    async recent(t, field, n) {
      const sp = SPEC[t];
      const col = (sp.f.find((x) => x[0] === field) || [0, sp.pk])[1];
      const { data, error } = await supabase.from(t).select('*').order(col, { ascending: false }).limit(n);
      if (error) throw wrapErr(error);
      return data.map((r) => fromRow(t, r));
    },

    /* ----- sign-in ----- */
    async teacherLogin(code, pass) {
      const { data, error } = await supabase.rpc('teacher_login', { p_code: code, p_pass: pass });
      if (error) throw wrapErr(error);
      return data === true;
    },
    signInGoogle() {
      return supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } });
    },
    signInMicrosoft() {
      return supabase.auth.signInWithOAuth({ provider: 'azure', options: { scopes: 'email', redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } });
    },
    /** First Microsoft sign-in: links the account to a teacher code, checked with the TeacherID. Returns the code. */
    linkMicrosoft(code, pass) { return rpc('staff_microsoft_link', { p_code: code, p_pass: pass }); },
    async msList() {
      const { data, error } = await supabase.from('staff_logins').select('*').order('teacher_code');
      if (error) throw wrapErr(error);
      return data.map((r) => ({ code: r.teacher_code, email: r.email, at: r.linked_at }));
    },
    /** Admin: connects a school email to a teacher code. */
    async msAdd(code, email) {
      const { error } = await supabase.from('staff_logins').insert({ teacher_code: code, email });
      if (error) throw wrapErr(error);
    },
    async msRemove(code) {
      const { error } = await supabase.from('staff_logins').delete().eq('teacher_code', code);
      if (error) throw wrapErr(error);
    },
    signOut() { return supabase.auth.signOut(); },
    /** cb(user | null, isAdmin, ms) - ms: null, or { email, code } after a Microsoft sign-in (code is empty until linked; missing: the database part is not there yet) */
    onAuth(cb) {
      let last = null;
      supabase.auth.onAuthStateChange((event, session) => {
        setTimeout(async () => {
          const user = session ? session.user : null;
          const key = user ? user.id : '';
          if (key === last) return;
          last = key;
          let isAdmin = false;
          let unsure = false;
          if (user) {
            let res = await supabase.rpc('is_admin');
            if (res.error) { await new Promise((ok) => setTimeout(ok, 1500)); res = await supabase.rpc('is_admin'); }
            isAdmin = res.data === true;
            if (res.error) { unsure = true; if (last === key) last = null; }   // no answer: ask again at the next sign-in event
          }
          let ms = null;
          if (user && !isAdmin && ((user.app_metadata && user.app_metadata.providers) || []).includes('azure')) {
            const { data, error } = await supabase.rpc('staff_microsoft_me');
            if (error) ms = { email: '', code: '', missing: error.code === 'PGRST202', failed: true };
            else if (data && data.email) ms = { email: data.email, code: data.code || '', left: !!data.left };
          }
          store.setAdmin(isAdmin);
          cb(user, isAdmin, ms, unsure);
        }, 0);
      });
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stopLive, 90 * 1000);
      return;
    }
    clearTimeout(idleTimer);
    if (liveWanted && !channel) startLive(true);   // reopening reads the live tables again once it connects
    store.staleRefresh(15 * 60 * 1000);
  });
  return store;
}
