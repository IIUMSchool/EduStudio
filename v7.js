/* Edu Studio v7 - attendance that follows the timetable, relief (cover) planner, and the three access levels.
   Installed from app.js with installV7(api). Everything here is plain JavaScript, no build step. */

import { closedDates } from './features.js';

const pad2 = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parseIso = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const addDays = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };
const localToday = () => isoOf(new Date());
const DAY_IDS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const dayOfIso = (iso) => DAY_IDS[parseIso(iso).getDay()];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmtLong = (iso) => { const d = parseIso(iso); return `${DOW3[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`; };
const STATUS = { P: 'Present', A: 'Absent' };
/** Attendance is Present or Absent; older Late counts as Present and Excused as Absent. */
const normSt = (k) => (k === 'L' ? 'P' : k === 'E' ? 'A' : k);
const clone = (o) => JSON.parse(JSON.stringify(o));

export function installV7(api) {
  const {
    S, UI, VIEWS, $, $$, esc, options, openModal, toast, bindActions, ctx, fullName, natCompare, uniq, toCsv, isAdmin, printHtml, brand, sheetBrandHead,
    download, ensureXLSX, logActivity, showTab, saveDoc, confirmDialog, store, TT_DAYS, TT_PERIOD_NUMBERS, periodInfo, slotsOfTeacher, docId,
    assignmentStudents, teachingStaff, coordCan, coordTeachers, departments, departmentOf, subjectColor, textOn, homeroomClassesOf,
    entryLabel, subjectName, slug, normalizeClassId, lockedNow
  } = api;

  const accessConfig = () => S.settings.find((d) => d._id === 'access') || {};
  const signedIn = () => isAdmin() || !!UI.teacher;
  /** [code, MS_PASS] for the database functions. The admin signs in with Google, so both are empty. */
  const cred = () => (isAdmin() ? ['', ''] : UI.teacher ? [UI.teacher.code, UI.teacher.pass] : null);
  const errText = (e) => String((e && e.message) || e || 'Something went wrong').replace(/^.*?exception:\s*/i, '');
  const staffName = (code) => fullName(code) || code;
  const schoolDay = (iso) => TT_DAYS.some((d) => d.id === dayOfIso(iso));
  const timeOf = (day, n) => { const p = periodInfo(day, n); return p.start ? `${p.start}-${p.end}` : ''; };
  const classList = () => S.classes.map((c) => c.ClassID);

  /* ---------- who is acting ---------- */
  function actingList() {
    if (isAdmin()) return teachingStaff().map((s) => s.TeacherCode).sort(natCompare);
    if (!UI.teacher) return [];
    return coordTeachers('Attendance').sort(natCompare);
  }
  const canPick = () => isAdmin() || actingList().length > 1;

  /* ---------- lessons of one teacher on one date (timetable plus relief) ---------- */
  function assignmentOf(entry, ownerCode) {
    if (entry.AssignmentId) { const a = S.assignments.find((x) => (x.id || x._id) === entry.AssignmentId); if (a) return a; }
    const ids = classList();
    return S.assignments.find((a) => a.TeacherCode === ownerCode && a.SubjectID === entry.SubjectID
      && Number(a.Grade) === Number(entry.Grade) && (a.Class ? normalizeClassId(a.Class, ids) : '') === (entry.Class || '') && (a.Group || '') === (entry.Group || '')) || null;
  }
  const entryMatches = (e, a) => (e.AssignmentId ? e.AssignmentId === (a.id || a._id)
    : e.SubjectID === a.SubjectID && Number(e.Grade) === Number(a.Grade) && (e.Group || '') === (a.Group || ''));

  function lessonsFor(code, date) {
    const day = dayOfIso(date);
    const out = [];
    if (!schoolDay(date)) return out;
    const slots = slotsOfTeacher(S.timetable, code);
    TT_PERIOD_NUMBERS.forEach((n) => {
      const s = slots[day + n];
      if (!s || !(s.Entries || []).length || periodInfo(day, n).kind !== 'lesson') return;
      const cover = S.relief.find((r) => r.Date === date && Number(r.Period) === n && r.AbsentCode === code);
      s.Entries.forEach((e) => out.push({ p: n, e, owner: code, relief: null, coveredBy: cover ? cover.ReliefCode : '' }));
    });
    S.relief.filter((r) => r.Date === date && r.ReliefCode === code).forEach((r) => {
      (r.Entries || []).forEach((e) => out.push({ p: Number(r.Period), e, owner: r.AbsentCode, relief: r, coveredBy: '' }));
    });
    out.forEach((l) => { l.a = assignmentOf(l.e, l.owner); });
    return out.sort((x, y) => x.p - y.p || natCompare(x.e.SubjectID, y.e.SubjectID));
  }

  /* =====================================================================
     Attendance (take it, follow the day, monthly sheet, blank sheet)
     ===================================================================== */

  const V = {
    mode: 'take', date: localToday(), who: null, day: null, loading: false, err: '', onlyOpen: false,
    month: localToday().slice(0, 7), mLesson: '', mWho: null, mData: null, mKey: ''
  };
  const prevBuild = VIEWS.attendance;

  function defaultWho() {
    if (V.who !== null && (V.who === '' ? canPick() : actingList().includes(V.who) || (UI.teacher && V.who === UI.teacher.code))) return V.who;
    if (isAdmin()) return '';
    return UI.teacher ? UI.teacher.code : '';
  }

  function attBuild() {
    const root = $('#view-attendance');
    root.innerHTML = `
      <div class="seg" role="tablist" aria-label="Attendance sections">
        <button type="button" class="seg-btn" data-act="mode" data-m="take">Take attendance</button>
        <button type="button" class="seg-btn" data-act="mode" data-m="month">Monthly sheet</button>
        <button type="button" class="seg-btn" data-act="mode" data-m="blank">Blank sheet</button>
      </div>
      <div id="att-take"></div>
      <div id="att-month" hidden></div>
      <div id="att-blank" hidden></div>`;
    prevBuild.build();
    bindActions(root, {
      mode: (b) => { V.mode = b.dataset.m; attRefresh(); },
      prev: () => { V.date = isoOf(addDays(parseIso(V.date), -1)); loadDay(); },
      next: () => { V.date = isoOf(addDays(parseIso(V.date), 1)); loadDay(); },
      now: () => { V.date = localToday(); loadDay(); },
      reload: () => loadDay(true),
      mark: (b) => openLesson(Number(b.dataset.i)),
      hr: (b) => openHomeroom(b.dataset.cls),
      'go-tt': () => showTab('timetable'),
      login: () => $('#btn-teacher').click(),
      mpdf: () => monthExport('pdf'),
      mcsv: () => monthExport('csv'),
      mxlsx: () => monthExport('xlsx')
    });
    root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.id === 'v-date') { if (t.value) { V.date = t.value; loadDay(); } }
      else if (t.id === 'v-who') { V.who = t.value; V.day = null; loadDay(); }
      else if (t.id === 'v-open') { V.onlyOpen = t.checked; renderTake(); }
      else if (t.id === 'm-month') { V.month = t.value || V.month; V.mData = null; renderMonth(); }
      else if (t.id === 'm-who') { V.mWho = t.value; V.mLesson = ''; V.mData = null; renderMonth(); }
      else if (t.id === 'm-lesson') { V.mLesson = t.value; V.mData = null; renderMonth(); }
    });
  }

  function attRefresh() {
    const root = $('#view-attendance');
    if (!root || !$('#att-take', root)) return;
    $$('.seg-btn', root).forEach((b) => { const on = b.dataset.m === V.mode; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
    $('#att-take', root).hidden = V.mode !== 'take';
    $('#att-month', root).hidden = V.mode !== 'month';
    $('#att-blank', root).hidden = V.mode !== 'blank';
    if (V.mode === 'blank') { prevBuild.refresh(); return; }
    if (!signedIn()) {
      const msg = '<div class="start-prompt"><h2>Teacher sign in needed</h2><p>Sign in to take attendance for your classes.</p><button type="button" class="btn btn-primary" data-act="login">Teacher sign in</button></div>';
      $('#att-take', root).innerHTML = msg; $('#att-month', root).innerHTML = msg;
      return;
    }
    if (V.mode === 'month') { renderMonth(); return; }
    V.who = defaultWho();
    const key = dayKey();
    // the student list arrives a moment after signing in: read the day again once it is there
    if (!V.day || V.day.key !== key) loadDay(); else if (!V.loading && !V.day.had && S.students.length) loadDay(true); else renderTake();
  }

  /* ----- loading the day ----- */
  const homeroomsOf = (code) => homeroomClassesOf(code);
  function dayKey() { return `${V.date}|${V.who}`; }

  /** Student ids whose records are needed on this day. */
  function neededIds() {
    const ids = new Set();
    if (V.who === '') return [];
    lessonsFor(V.who, V.date).forEach((l) => { if (l.a) assignmentStudents(l.a).forEach((s) => ids.add(s.StudentID)); });
    homeroomsOf(V.who).forEach((cl) => (ctx().studentsByClass[cl.ClassID] || []).forEach((s) => ids.add(s.StudentID)));
    return [...ids];
  }

  async function loadDay(force) {
    const c = cred();
    if (!c) return;
    V.who = defaultWho();
    const key = dayKey();
    if (!force && V.day && V.day.key === key && V.day.fresh && Date.now() - V.day.fresh < 20000) { renderTake(); return; }
    V.loading = true; V.err = '';
    const had = S.students.length > 0;
    renderTake();
    try {
      let rows = [], overview = [];
      if (V.who === '') overview = await store.attOverview(V.date, c[0], c[1]);
      else { const ids = neededIds(); rows = ids.length ? await store.attDay(V.date, ids, c[0], c[1]) : []; }
      if (key !== dayKey()) return;
      V.day = { key, rows: (rows || []).map((r) => ({ ...r, p: Number(r.p) })), overview: overview || [], fresh: Date.now(), had };
    } catch (e) {
      V.err = errText(e);
      if (/function .*att_day|schema cache|does not exist/i.test(String(e && e.message))) V.err = 'Attendance is not set up yet. Run update-v7.sql once in Supabase.';
      V.day = { key, rows: [], overview: [], fresh: 0, had };
    } finally { V.loading = false; }
    renderTake();
  }

  /* ----- the "take attendance" screen ----- */
  function renderTake() {
    const root = $('#att-take');
    if (!root) return;
    const date = V.date, future = date > localToday();
    const who = V.who;
    const list = actingList();
    const picker = canPick() ? `<select id="v-who" class="cell-input" aria-label="Teacher">${isAdmin() || list.length > 1 ? `<option value="" ${who === '' ? 'selected' : ''}>Overview of all</option>` : ''}${options(list.map((k) => ({ value: k, label: k })), who)}</select>` : '';
    const closed = closedDates(api, date, date).has(date);
    const bar = `<div class="panel">
      <div class="toolbar">
        <button type="button" class="btn btn-sm" data-act="prev" aria-label="Previous day">&lsaquo;</button>
        <input type="date" id="v-date" class="cell-input" value="${esc(date)}" aria-label="Date">
        <button type="button" class="btn btn-sm" data-act="next" aria-label="Next day">&rsaquo;</button>
        <button type="button" class="btn btn-sm" data-act="now">Today</button>
        ${picker}<span class="spacer"></span>
        <button type="button" class="btn btn-sm" data-act="reload">Refresh</button>
      </div>
      <div class="att-date">${esc(fmtLong(date))}${date === localToday() ? ' &middot; today' : ''}</div>
      ${!schoolDay(date) ? '<p class="note-warn">No school on a weekend.</p>' : closed ? '<p class="note-warn">The school calendar marks this day as a holiday or break.</p>' : ''}
      ${future ? '<p class="note-warn">This day has not come yet. Attendance can only be taken for today or earlier days.</p>' : ''}
      ${V.err ? `<p class="alert alert-bad">${esc(V.err)}</p>` : ''}
    </div>`;
    if (who === '') { root.innerHTML = bar + overviewHtml(); return; }
    const lessons = lessonsFor(who, date);
    const rows = (V.day && V.day.rows) || [];
    const hrs = homeroomsOf(who);
    const cards = lessons.map((l, i) => lessonCard(l, i, rows, future)).join('');
    const hrCards = hrs.map((cl) => homeroomCard(cl, rows, future)).join('');
    let body;
    if (!schoolDay(date)) body = '';
    else if (!lessons.length && !hrs.length) {
      const anySlot = S.timetable.some((s) => s.TeacherCode === who && (s.Entries || []).length);
      body = `<div class="start-prompt"><h2>${anySlot ? 'No lessons on this day' : 'Fill in the timetable first'}</h2><p>${anySlot ? 'Attendance follows the timetable, so there is nothing to mark.' : 'Attendance follows the timetable. Add the lessons to the timetable and they appear here.'}</p>${anySlot || who !== (UI.teacher && UI.teacher.code) ? '' : '<button type="button" class="btn btn-primary" data-act="go-tt">Open timetable</button>'}</div>`;
    } else body = `${hrCards ? `<div class="les-grid">${hrCards}</div>` : ''}${cards ? `<div class="les-grid">${cards}</div>` : ''}`;
    root.innerHTML = bar + (V.loading ? '<p class="muted">Loading...</p>' : '') + body;
  }

  function markedOf(rows, session, period) {
    const r = rows.filter((x) => x.s === session && x.p === period);
    const n = { P: 0, A: 0 };
    r.forEach((x) => { const k = normSt(x.st); if (n[k] !== undefined) n[k]++; });
    return { count: r.length, n };
  }
  const countsText = (n) => [['P', 'present'], ['A', 'absent']].filter(([k]) => n[k]).map(([k, w]) => `${n[k]} ${w}`).join(' &middot; ');

  function lessonCard(l, idx, rows, future) {
    const day = dayOfIso(V.date);
    const a = l.a;
    const c = subjectColor(l.e.SubjectID, l.a && l.a.TeacherCode, l.e.Grade);
    const students = a ? assignmentStudents(a) : [];
    const m = a ? markedOf(rows, a.id || a._id, l.p) : { count: 0, n: {} };
    const label = `${esc(subjectName(l.e.SubjectID))} &middot; ${esc(l.e.Class || (l.e.Group ? `Gr ${l.e.Grade} ${api.blockWho(l.e)}` : `Gr ${l.e.Grade} (all)`))}`;
    let status, btn = '';
    if (l.coveredBy) status = `<span class="badge badge-ie">Relief: ${esc(l.coveredBy)}</span>`;
    else if (!a) status = '<span class="muted small">Not in My subjects</span>';
    else if (m.count) status = `<span class="badge badge-ok">Marked</span> <small>${countsText(m.n)}</small>`;
    else status = '<span class="badge badge-warn">Not marked</span>';
    if (!l.coveredBy && a && !future) btn = `<button type="button" class="btn btn-sm ${m.count ? '' : 'btn-primary'}" data-act="mark" data-i="${idx}">${m.count ? 'Edit' : 'Mark'}</button>`;
    return `<div class="les ${l.coveredBy ? 'les-off' : ''}" style="border-left-color:${c}">
      <div class="les-top"><span class="les-p" style="background:${c};color:${textOn(c)}">P${l.p}</span><small class="muted">${esc(timeOf(day, l.p))}</small></div>
      <div class="les-t">${label}</div>
      <div class="les-s muted small">${students.length} students${l.relief ? ` &middot; <b>relief for ${esc(l.relief.AbsentCode)}</b>` : ''}</div>
      <div class="les-f"><span>${status}</span>${btn}</div></div>`;
  }

  function homeroomCard(cl, rows, future) {
    const students = ctx().studentsByClass[cl.ClassID] || [];
    const m = markedOf(rows, 'HR:' + cl.ClassID, 0);
    const bySubject = new Set(rows.filter((r) => !String(r.s).startsWith('HR:') && students.some((s) => s.StudentID === r.i)).map((r) => r.s + '|' + r.p)).size;
    return `<div class="les les-hr">
      <div class="les-top"><span class="les-p les-p-hr">Homeroom</span></div>
      <div class="les-t">${esc(cl.ClassID)}</div>
      <div class="les-s muted small">${students.length} students &middot; ${bySubject} subject lesson(s) marked today</div>
      <div class="les-f"><span>${m.count ? `<span class="badge badge-ok">Day marked</span> <small>${countsText(m.n)}</small>` : '<span class="badge badge-warn">Day not marked</span>'}</span>
        ${future ? '' : `<button type="button" class="btn btn-sm ${m.count ? '' : 'btn-primary'}" data-act="hr" data-cls="${esc(cl.ClassID)}">${m.count ? 'Edit' : 'Open'}</button>`}</div></div>`;
  }

  /* ----- overview of every lesson (admin, coordinator) ----- */
  function overviewHtml() {
    if (V.loading && !V.day) return '';
    const ov = (V.day && V.day.overview) || [];
    const date = V.date;
    const codes = actingList();
    const rows = [];
    codes.forEach((code) => {
      lessonsFor(code, date).filter((l) => !l.relief).forEach((l) => {
        const a = l.a; const sess = a ? (a.id || a._id) : '';
        const o = ov.find((x) => Number(x.p) === l.p && x.s === sess);
        rows.push({ code, p: l.p, label: `${subjectName(l.e.SubjectID)} ${l.e.Class || (l.e.Group ? 'Gr ' + l.e.Grade + ' ' + api.blockWho(l.e) : 'Gr ' + l.e.Grade)}`, o, by: o ? o.by : '', cover: l.coveredBy });
      });
      homeroomsOf(code).forEach((cl) => {
        const o = ov.find((x) => Number(x.p) === 0 && x.s === 'HR:' + cl.ClassID);
        rows.push({ code, p: 0, label: `Homeroom ${cl.ClassID}`, o, by: o ? o.by : '' });
      });
    });
    rows.sort((x, y) => x.p - y.p || natCompare(x.code, y.code));
    const done = rows.filter((r) => r.o).length;
    const shown = V.onlyOpen ? rows.filter((r) => !r.o) : rows;
    const tr = shown.map((r) => {
      const p = r.o ? (r.o.P || 0) + (r.o.L || 0) : 0;
      const a = r.o ? (r.o.A || 0) + (r.o.E || 0) : 0;
      return `<tr><td class="num">${r.p ? 'P' + r.p : 'Day'}</td><td><b>${esc(r.code)}</b> <small class="muted">${esc(staffName(r.code))}</small></td><td>${esc(r.label)}</td>
      <td>${r.o ? `<span class="badge badge-ok">Marked</span>` : r.cover ? `<span class="badge badge-ie">Relief ${esc(r.cover)}</span>` : '<span class="badge badge-warn">Not yet</span>'}</td>
      <td>${r.o ? `${p} Present${a ? ` &middot; ${a} Absent` : ''}` : ''}</td><td>${r.o ? esc(r.by || '') : ''}</td></tr>`;
    }).join('');
    return `<div class="panel"><div class="toolbar"><b>${done} of ${rows.length} lessons marked</b><span class="spacer"></span>
      <label class="check"><input type="checkbox" id="v-open" ${V.onlyOpen ? 'checked' : ''}> Only not marked</label></div>
      <div class="table-wrap tbl-scroll"><table class="data"><thead><tr><th class="num">Period</th><th>Teacher</th><th>Lesson</th><th>Status</th><th>Count</th><th>Marked by</th></tr></thead>
      <tbody>${tr || '<tr><td colspan="6" class="empty">No lessons on this day.</td></tr>'}</tbody></table></div></div>`;
  }

  /* ----- prefill ----- */
  function prefillFor(sid, period, session, rows) {
    const earlier = rows.filter((r) => r.i === sid && !String(r.s).startsWith('HR:') && r.p < period && r.st);
    if (earlier.length) { earlier.sort((x, y) => y.p - x.p); return { st: normSt(earlier[0].st), from: `P${earlier[0].p}` }; }
    const hr = rows.find((r) => r.i === sid && String(r.s).startsWith('HR:') && r.st);
    if (hr) return { st: normSt(hr.st), from: 'Homeroom' };
    return null;
  }
  /** Homeroom day status worked out from the subject lessons of the day. */
  function deriveDay(sid, rows) {
    const r = rows.filter((x) => x.i === sid && !String(x.s).startsWith('HR:') && x.st);
    if (!r.length) return null;
    if (r.some((x) => normSt(x.st) === 'P')) return { st: 'P', from: 'subjects' };
    return { st: 'A', from: 'subjects' };
  }

  /* ----- mark one lesson ----- */
  function statusButtons(cur) {
    const shown = normSt(cur);
    return ['P', 'A'].map((k) => `<button type="button" class="st st-${k} st-wide ${shown === k ? 'on' : ''}" data-st="${k}" aria-pressed="${shown === k}" title="${STATUS[k]}">${STATUS[k]}</button>`).join('');
  }

  function openLesson(idx) {
    const date = V.date, who = V.who;
    const l = lessonsFor(who, date)[idx];
    if (!l || !l.a) return;
    const a = l.a, session = a.id || a._id, period = l.p;
    const students = assignmentStudents(a);
    const rows = (V.day && V.day.rows) || [];
    const saved = {};
    rows.filter((r) => r.s === session && r.p === period).forEach((r) => { saved[r.i] = normSt(r.st); });
    const st = {}, pre = {}, hint = {};
    students.forEach((s) => {
      if (saved[s.StudentID]) st[s.StudentID] = saved[s.StudentID];
      else { const p = prefillFor(s.StudentID, period, session, rows); if (p) { st[s.StudentID] = p.st; pre[s.StudentID] = true; hint[s.StudentID] = p.from; } }
    });
    const title = `${subjectName(l.e.SubjectID)} ${l.e.Class || ''} - P${period}`.replace(/\s+/g, ' ');
    const rowHtml = (s, i) => `<div class="mk-row ${pre[s.StudentID] ? 'pre' : ''}" data-i="${esc(s.StudentID)}">
      <div class="mk-name"><span class="mk-no">${i + 1}</span><span>${esc(s.Name)}<small class="mk-hint">${pre[s.StudentID] ? ` from ${esc(hint[s.StudentID])}` : ''}</small></span></div>
      <div class="mk-btns" role="group" aria-label="${esc(s.Name)}">${statusButtons(st[s.StudentID])}</div></div>`;
    const m = openModal({
      title, wide: true,
      body: `<div class="mk-head"><span class="muted small">${esc(fmtLong(date))} &middot; ${esc(subjectName(l.e.SubjectID))} &middot; ${students.length} students${l.relief ? ` &middot; relief for ${esc(l.relief.AbsentCode)}` : ''}</span></div>
        <div class="toolbar"><button type="button" class="btn btn-sm" data-t="all">All present</button><button type="button" class="btn btn-sm" data-t="rest">Rest present</button><button type="button" class="btn btn-sm" data-t="clear">Clear</button><span class="spacer"></span><span class="mk-sum small" id="mk-sum"></span></div>
        <p class="muted small mk-note">${Object.keys(pre).length ? 'Faint rows are copied from an earlier lesson today. Change anything that is different, then Save.' : 'Tick Present or Absent for each student.'}</p>
        <div class="mk-list" id="mk-list">${students.map(rowHtml).join('') || '<p class="empty">No students are enrolled in this subject yet.</p>'}</div>`,
      footer: [
        { label: 'Cancel' },
        {
          label: 'Save', kind: 'primary',
          onClick: async () => {
            const c = cred();
            const out = students.map((s) => ({ d: date, p: period, s: session, i: s.StudentID, st: st[s.StudentID] || '' }))
              .filter((r) => r.st || saved[r.i]);
            if (!out.length) { toast('Nothing to save yet.', 'info'); return false; }
            if (lockedNow('Attendance')) return false; try { await store.attSave(out, c[0], c[1]); } catch (e) { toast(errText(e), 'error', 8000); return false; }
            const left = students.filter((s) => !st[s.StudentID]).length;
            toast(left ? `Saved. ${left} student(s) still not marked.` : 'Attendance saved.', 'success');
            logActivity('attendance.mark', `${title} ${date}`);
            await loadDay(true);
            return true;
          }
        }
      ]
    });
    const sum = () => {
      const n = { P: 0, A: 0, none: 0 };
      students.forEach((s) => { const k = st[s.StudentID]; if (k) n[k]++; else n.none++; });
      $('#mk-sum', m.el).textContent = `Present ${n.P} - Absent ${n.A}${n.none ? ` - not marked ${n.none}` : ''}`;
    };
    const paintRow = (id) => {
      const row = $(`.mk-row[data-i="${CSS.escape(id)}"]`, m.el);
      if (!row) return;
      row.classList.toggle('pre', !!pre[id]);
      $$('.st', row).forEach((b) => { const on = b.dataset.st === st[id]; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      const h = $('.mk-hint', row); if (h) h.textContent = pre[id] ? ` from ${hint[id]}` : '';
    };
    m.el.addEventListener('click', (e) => {
      const b = e.target.closest('.st');
      if (b) {
        const id = b.closest('.mk-row').dataset.i;
        st[id] = st[id] === b.dataset.st && !pre[id] ? '' : b.dataset.st;
        pre[id] = false; paintRow(id); sum(); return;
      }
      const t = e.target.closest('[data-t]');
      if (!t) return;
      students.forEach((s) => {
        const id = s.StudentID;
        if (t.dataset.t === 'all') { st[id] = 'P'; pre[id] = false; }
        else if (t.dataset.t === 'rest') { if (!st[id] || pre[id]) { st[id] = st[id] && pre[id] ? st[id] : 'P'; pre[id] = false; } }
        else { st[id] = ''; pre[id] = false; }
        paintRow(id);
      });
      sum();
    });
    sum();
    return m;
  }

  /* ----- homeroom: whole-day status plus what each subject teacher marked ----- */
  function openHomeroom(cid) {
    const date = V.date;
    const students = (ctx().studentsByClass[cid] || []).slice().sort((x, y) => natCompare(x.Name, y.Name));
    const rows = (V.day && V.day.rows) || [];
    const session = 'HR:' + cid;
    const saved = {};
    rows.filter((r) => r.s === session).forEach((r) => { saved[r.i] = normSt(r.st); });
    const st = {}, pre = {}, hint = {};
    students.forEach((s) => {
      if (saved[s.StudentID]) st[s.StudentID] = saved[s.StudentID];
      else { const d = deriveDay(s.StudentID, rows); if (d) { st[s.StudentID] = d.st; pre[s.StudentID] = true; hint[s.StudentID] = d.from; } }
    });
    const chips = (sid) => {
      const r = rows.filter((x) => x.i === sid && !String(x.s).startsWith('HR:')).sort((x, y) => x.p - y.p);
      return r.map((x) => { const k = normSt(x.st); return `<span class="chp chp-${k}" title="Period ${x.p}: ${STATUS[k] || ''}">P${x.p} ${esc(k)}</span>`; }).join('') || '<span class="muted small">none yet</span>';
    };
    const rowHtml = (s, i) => `<div class="mk-row mk-row-hr ${pre[s.StudentID] ? 'pre' : ''}" data-i="${esc(s.StudentID)}">
      <div class="mk-name"><span class="mk-no">${i + 1}</span><span>${esc(s.Name)}<small class="mk-hint">${pre[s.StudentID] ? ` from ${esc(hint[s.StudentID])}` : ''}</small><span class="mk-chips">${chips(s.StudentID)}</span></span></div>
      <div class="mk-btns" role="group" aria-label="${esc(s.Name)}">${statusButtons(st[s.StudentID])}</div></div>`;
    const m = openModal({
      title: `Homeroom ${cid}`, wide: true,
      body: `<div class="mk-head"><span class="muted small">${esc(fmtLong(date))} &middot; ${students.length} students. The day status says whether the student came to school.</span></div>
        <div class="toolbar"><button type="button" class="btn btn-sm" data-t="all">All present</button><button type="button" class="btn btn-sm" data-t="rest">Rest present</button><button type="button" class="btn btn-sm" data-t="clear">Clear</button><span class="spacer"></span><span class="mk-sum small" id="mk-sum"></span></div>
        <p class="muted small mk-note">Chips show what each subject teacher marked today. Faint rows are worked out from them.</p>
        <div class="mk-list" id="mk-list">${students.map(rowHtml).join('')}</div>`,
      footer: [
        { label: 'Cancel' },
        {
          label: 'Save', kind: 'primary',
          onClick: async () => {
            const c = cred();
            const out = students.map((s) => ({ d: date, p: 0, s: session, i: s.StudentID, st: st[s.StudentID] || '' })).filter((r) => r.st || saved[r.i]);
            if (!out.length) { toast('Nothing to save yet.', 'info'); return false; }
            if (lockedNow('Attendance')) return false; try { await store.attSave(out, c[0], c[1]); } catch (e) { toast(errText(e), 'error', 8000); return false; }
            toast('Homeroom attendance saved.', 'success');
            logActivity('attendance.homeroom', `${cid} ${date}`);
            await loadDay(true);
            return true;
          }
        }
      ]
    });
    const sum = () => {
      const n = { P: 0, A: 0, none: 0 };
      students.forEach((s) => { const k = st[s.StudentID]; if (k) n[k]++; else n.none++; });
      $('#mk-sum', m.el).textContent = `Present ${n.P} - Absent ${n.A}${n.none ? ` - not marked ${n.none}` : ''}`;
    };
    const paintRow = (id) => {
      const row = $(`.mk-row[data-i="${CSS.escape(id)}"]`, m.el);
      if (!row) return;
      row.classList.toggle('pre', !!pre[id]);
      $$('.st', row).forEach((b) => { const on = b.dataset.st === st[id]; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      const h = $('.mk-hint', row); if (h) h.textContent = pre[id] ? ` from ${hint[id]}` : '';
    };
    m.el.addEventListener('click', (e) => {
      const b = e.target.closest('.st');
      if (b) {
        const id = b.closest('.mk-row').dataset.i;
        st[id] = st[id] === b.dataset.st && !pre[id] ? '' : b.dataset.st;
        pre[id] = false; paintRow(id); sum(); return;
      }
      const t = e.target.closest('[data-t]');
      if (!t) return;
      students.forEach((s) => {
        const id = s.StudentID;
        if (t.dataset.t === 'all') { st[id] = 'P'; pre[id] = false; }
        else if (t.dataset.t === 'rest') { if (!st[id] || pre[id]) { st[id] = st[id] && pre[id] ? st[id] : 'P'; pre[id] = false; } }
        else { st[id] = ''; pre[id] = false; }
        paintRow(id);
      });
      sum();
    });
    sum();
    return m;
  }

  /* =====================================================================
     Monthly sheet (PDF, CSV, Excel) in the school template
     ===================================================================== */

  function monthLessons(code) {
    const out = [];
    S.assignments.filter((a) => a.TeacherCode === code).sort((x, y) => natCompare(x.SubjectID, y.SubjectID) || natCompare(x.Grade, y.Grade) || natCompare(x.Class || x.Group, y.Class || y.Group)).forEach((a) => {
      const who = a.Class ? `Class ${a.Class}` : a.Group === api.WHOLE_GRADE_GROUP ? `Grade ${a.Grade} (whole grade)` : `Grade ${a.Grade} ${api.blockWho(a)}`;
      out.push({ value: a.id || a._id, label: `${subjectName(a.SubjectID)} - ${who}` });
    });
    homeroomsOf(code).forEach((cl) => out.push({ value: 'HR:' + cl.ClassID, label: `Homeroom ${cl.ClassID} (day attendance)` }));
    return out;
  }

  function monthWho() {
    if (V.mWho !== null) return V.mWho;
    return isAdmin() ? '' : (UI.teacher ? UI.teacher.code : '');
  }

  function renderMonth() {
    const root = $('#att-month');
    if (!root) return;
    const list = actingList();
    const who = monthWho();
    const picker = canPick() ? `<div><label class="lbl" for="m-who">Teacher</label><select id="m-who" class="cell-input">${options(list.map((k) => ({ value: k, label: k })), who, { blank: 'Choose a teacher' })}</select></div>` : '';
    const opts = who ? monthLessons(who) : [];
    if (!V.mLesson && opts.length) V.mLesson = opts[0].value;
    if (V.mLesson && !opts.some((o) => o.value === V.mLesson)) V.mLesson = opts.length ? opts[0].value : '';
    root.innerHTML = `<div class="panel"><h2>Monthly attendance sheet</h2>
      <div class="form-grid">${picker}
        <div><label class="lbl" for="m-lesson">Subject or homeroom</label><select id="m-lesson" class="cell-input">${options(opts, V.mLesson, { blank: opts.length ? null : 'Nothing to choose' })}</select></div>
        <div><label class="lbl" for="m-month">Month</label><input type="month" id="m-month" class="cell-input" value="${esc(V.month)}"></div></div>
      <div class="btn-row"><button type="button" class="btn btn-primary" data-act="mpdf">Print / save as PDF</button><button type="button" class="btn" data-act="mcsv">CSV</button><button type="button" class="btn" data-act="mxlsx">Excel</button></div>
      <p class="muted small">Dates come from the timetable (holidays removed). / means present, A means absent.</p></div>
      <div class="panel" id="m-prev"><p class="muted">Loading...</p></div>`;
    loadMonth().then(() => paintMonthPreview());
  }

  async function loadMonth() {
    const c = cred();
    const who = monthWho();
    if (!c || !V.mLesson || !who) { V.mData = null; return; }
    const key = `${who}|${V.mLesson}|${V.month}`;
    if (V.mData && V.mKey === key) return;
    const [y, m] = V.month.split('-').map(Number);
    const first = `${y}-${pad2(m)}-01`, last = isoOf(new Date(y, m, 0));
    try {
      const rows = await store.attRange(first, last, V.mLesson, c[0], c[1]);
      V.mData = { rows: rows || [], err: '' };
    } catch (e) { V.mData = { rows: [], err: errText(e) }; }
    V.mKey = key;
  }

  /** Everything the sheet needs: header text, students, date columns and the cells. */
  function monthModel() {
    const who = monthWho();
    const session = V.mLesson;
    if (!who || !session || !V.mData) return null;
    const [y, m] = V.month.split('-').map(Number);
    if (!y) return null;
    const first = `${y}-${pad2(m)}-01`, lastD = new Date(y, m, 0), last = isoOf(lastD);
    const closed = closedDates(api, first, last);
    const rows = V.mData.rows || [];
    const isHr = session.startsWith('HR:');
    const keys = new Map();
    const add = (d, p) => { keys.set(`${d}|${p}`, { d, p }); };
    let students = [], subjectText = '', gradeText = '', teacherCode = who;
    const c = ctx();
    if (isHr) {
      const cid = session.slice(3);
      students = (c.studentsByClass[cid] || []).slice();
      const rec = c.classById[cid] || {};
      subjectText = 'Homeroom'; gradeText = rec.ClassName ? `${rec.Grade} ${rec.ClassName}` : cid;
      for (let d = new Date(first.replace(/-/g, '/')); d <= lastD; d = addDays(d, 1)) {
        const iso = isoOf(d);
        if (schoolDay(iso) && !closed.has(iso)) add(iso, 0);
      }
    } else {
      const a = S.assignments.find((x) => (x.id || x._id) === session);
      if (!a) return null;
      teacherCode = a.TeacherCode;
      students = assignmentStudents(a).slice();
      const sub = c.subjectById[a.SubjectID];
      subjectText = sub ? sub.Name : a.SubjectID;
      const rec = a.Class ? c.classById[normalizeClassId(a.Class, classList())] : null;
      gradeText = a.Class ? (rec && rec.ClassName ? `${rec.Grade} ${rec.ClassName}` : a.Class) : a.Group === api.WHOLE_GRADE_GROUP ? `${a.Grade}` : `${a.Grade} (${api.blockWho(a)})`;
      const slots = slotsOfTeacher(S.timetable, teacherCode);
      for (let d = new Date(first.replace(/-/g, '/')); d <= lastD; d = addDays(d, 1)) {
        const iso = isoOf(d);
        if (!schoolDay(iso) || closed.has(iso)) continue;
        TT_PERIOD_NUMBERS.forEach((n) => {
          const s = slots[dayOfIso(iso) + n];
          if (s && (s.Entries || []).some((e) => entryMatches(e, a)) && periodInfo(dayOfIso(iso), n).kind === 'lesson') add(iso, n);
        });
      }
      S.relief.forEach((r) => {
        if (String(r.Date).slice(0, 7) !== V.month) return;
        if ((r.Entries || []).some((e) => entryMatches(e, a))) add(r.Date, Number(r.Period));
      });
    }
    rows.forEach((r) => add(String(r.d).slice(0, 10), Number(r.p)));
    const cols = [...keys.values()].sort((x, y2) => (x.d < y2.d ? -1 : x.d > y2.d ? 1 : x.p - y2.p));
    const perDay = {};
    cols.forEach((k) => { perDay[k.d] = (perDay[k.d] || 0) + 1; });
    cols.forEach((k) => { const d = parseIso(k.d); k.n = d.getDate(); k.w = DOW3[d.getDay()]; k.multi = perDay[k.d] > 1 && k.p > 0; });
    const grid = {};
    // somebody who has marks here but is no longer in this class or subject keeps their row
    const listed = new Set(students.map((s) => s.StudentID));
    uniq(rows.map((r) => r.i)).filter((id) => !listed.has(id)).forEach((id) => { const s = c.studentById[id] || S.leavers.find((x) => x.StudentID === id); if (s) students.push(s); });
    rows.forEach((r) => { (grid[r.i] ||= {})[`${String(r.d).slice(0, 10)}|${Number(r.p)}`] = normSt(r.st); });
    const g = (s) => { const x = String(s.Gender || '').trim().toUpperCase().slice(0, 1); return x === 'M' ? 0 : x === 'F' ? 1 : 2; };
    students.sort((x, y2) => g(x) - g(y2) || natCompare(x.Name, y2.Name));
    const cell = (sid, k) => { const v = (grid[sid] || {})[`${k.d}|${k.p}`]; return v === 'P' ? '/' : (v === 'A' ? 'A' : ''); };
    const absent = (sid) => cols.reduce((n, k) => { const v = (grid[sid] || {})[`${k.d}|${k.p}`]; return n + (v === 'A' ? 1 : 0); }, 0);
    const named = api.semesterNameOn && api.semesterNameOn(first.slice(0, 8) + '15');
    const semester = named ? named.toUpperCase() : m >= 7 ? `SEMESTER 1 ${y}-${y + 1}` : `SEMESTER 2 ${y - 1}-${y}`;
    return { students, cols, cell, absent, subjectText, gradeText, teacherName: fullName(teacherCode) || teacherCode, month: MONTHS[m - 1], monthTitle: `${MONTHS[m - 1]} ${y}`, semester, isHr, session };
  }

  const titleCase = (n) => String(n || '').toLocaleLowerCase().replace(/(^|[\s\-(/])(\p{L})/gu, (mm, a, b) => a + b.toLocaleUpperCase());
  const PER_PAGE = 30;

  function monthPages(M) {
    const total = Math.max(1, Math.ceil(M.students.length / PER_PAGE));
    return Array.from({ length: total }, (_, i) => ({ chunk: M.students.slice(i * PER_PAGE, (i + 1) * PER_PAGE), start: i * PER_PAGE }));
  }

  function sheetHtml(M, page) {
    const b = brand();
    const cols = M.cols.length ? M.cols : [{ n: '', w: '', d: '', p: 0 }];
    const dateW = Math.max(3.4, 145 / cols.length);
    const head = cols.map((k) => `<th class="att-d">${k.n !== '' ? `<span>${esc(k.n)}</span><small>${esc(k.w)}${k.multi ? ' p' + k.p : ''}</small>` : ''}</th>`).join('');
    const body = Array.from({ length: PER_PAGE }, (_, i) => {
      const s = page.chunk[i];
      const cells = cols.map((k) => { const v = s && k.d ? M.cell(s.StudentID, k) : ''; return `<td class="att-c ${v === 'A' ? 'att-x' : ''}">${esc(v)}</td>`; }).join('');
      return `<tr><td class="att-n">${page.start + i + 1}</td><td class="att-name">${s ? esc(titleCase(s.Name)) : ''}</td><td class="att-g">${s ? esc(String(s.Gender || '').trim().toUpperCase().slice(0, 1)) : ''}</td>${cells}<td class="att-tot-c">${s && M.cols.length ? M.absent(s.StudentID) || '' : ''}</td></tr>`;
    }).join('');
    return `<section class="sheet att-sheet">
      <header class="att-head"><div class="att-logo"><img src="${esc(b.logo)}" alt="School logo"></div>
        <div class="att-heads"><div>${esc(b.name)}</div><div>${esc(M.semester)} : ATTENDANCE SHEET</div></div><div></div></header>
      <div class="att-info"><span>Subject: ${esc(M.subjectText)}</span><span>Grade: ${esc(M.gradeText)}</span><span>Month: ${esc(M.month)}</span></div>
      <table class="att-table"><colgroup><col style="width:8mm"><col><col style="width:17mm">${cols.map(() => `<col style="width:${dateW.toFixed(2)}mm">`).join('')}<col style="width:23mm"></colgroup>
        <thead><tr><th>No.</th><th>Name</th><th>Gender</th>${head}<th class="att-tot">Total<br>Absence</th></tr></thead><tbody>${body}</tbody></table>
      <p class="att-legend">/ present &nbsp;&middot;&nbsp; A absent</p>
      <div class="att-sign">
        <div class="att-s1"><i>Prepared by:</i><div class="att-line">${esc(M.teacherName)}</div><span>${esc(M.subjectText)} Teacher</span></div>
        <div class="att-s2"><i>Checked by:</i><div class="att-line"></div><span>Coordinator</span></div>
        <div class="att-s3"><i>Verified by:</i><div class="att-line"></div><span>Academic Coordinator</span></div>
        <div class="att-s4"><i>Endorsed by:</i><div class="att-line"></div><span>Principal</span></div>
      </div></section>`;
  }

  function paintMonthPreview() {
    const box = $('#m-prev');
    if (!box) return;
    const M = monthModel();
    if (!V.mLesson) { box.innerHTML = '<p class="empty">Choose a subject or homeroom to see its sheet.</p>'; return; }
    if (V.mData && V.mData.err) { box.innerHTML = `<p class="alert alert-bad">${esc(V.mData.err)}</p>`; return; }
    if (!M) { box.innerHTML = '<p class="empty">Nothing to show for this choice.</p>'; return; }
    const pages = monthPages(M);
    const marked = M.cols.filter((k) => M.students.some((s) => M.cell(s.StudentID, k))).length;
    box.innerHTML = `<p class="muted small">${M.students.length} students, ${M.cols.length} date column(s), ${marked} with attendance recorded, ${pages.length} page(s). Preview of page 1.</p>
      <div class="att-scroll">${M.students.length ? sheetHtml(M, pages[0]) : '<p class="empty">No students are enrolled in this subject yet.</p>'}</div>`;
  }

  async function monthExport(kind) {
    await loadMonth();
    const M = monthModel();
    if (!M || !M.students.length) { toast('Choose a subject or homeroom with students first.', 'info'); return; }
    const name = `attendance-${slug(M.subjectText + ' ' + M.gradeText)}-${V.month}`;
    const header = ['No.', 'Name', 'Gender', ...M.cols.map((k) => `${k.n} ${k.w}${k.multi ? ' p' + k.p : ''}`), 'Total Absence'];
    const body = M.students.map((s, i) => [i + 1, titleCase(s.Name), String(s.Gender || '').trim().toUpperCase().slice(0, 1), ...M.cols.map((k) => M.cell(s.StudentID, k)), M.absent(s.StudentID)]);
    const b = brand();
    if (kind === 'pdf') {
      printHtml(monthPages(M).map((p) => sheetHtml(M, p)).join(''), { orientation: 'landscape' });
      logActivity('attendance.print', `${M.subjectText} ${M.gradeText} ${M.monthTitle}`);
    } else if (kind === 'csv') {
      const lines = [[M.semester + ' : ATTENDANCE SHEET'], [`Subject: ${M.subjectText}`, `Grade: ${M.gradeText}`, `Month: ${M.month}`, `Teacher: ${M.teacherName}`], [], header, ...body, [], ['/ present, A absent']];
      download(`${name}.csv`, toCsv([b.name], lines));
      logActivity('attendance.export', `CSV ${M.subjectText} ${M.gradeText} ${M.monthTitle}`);
    } else {
      let X;
      try { X = await ensureXLSX(); } catch (e) { toast('The Excel library could not be loaded. Check the internet connection.', 'error'); return; }
      const dc = M.cols.length;
      const aoa = [[b.name], [`${M.semester} : ATTENDANCE SHEET`], [], [`Subject: ${M.subjectText}`, '', `Grade: ${M.gradeText}`, ...Array.from({ length: dc }, () => ''), `Month: ${M.month}`], header, ...body];
      while (aoa.length < 5 + PER_PAGE) aoa.push([aoa.length - 4]);
      aoa.push([], ['Prepared by:', '', '', 'Checked by:', '', '', 'Verified by:', '', '', 'Endorsed by:'], [M.teacherName], [`${M.subjectText} Teacher`, '', '', 'Coordinator', '', '', 'Academic Coordinator', '', '', 'Principal'], [], ['/ present, A absent']);
      const ws = X.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [{ wch: 5 }, { wch: 38 }, { wch: 8 }, ...Array.from({ length: dc }, () => ({ wch: 4.6 })), { wch: 14 }];
      ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: dc + 3 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: dc + 3 } }];
      ws['!pageSetup'] = { orientation: 'landscape', paperSize: 9, fitToWidth: 1, fitToHeight: 1 };
      ws['!sheetPr'] = { pageSetUpPr: { fitToPage: true } };
      const wb = X.utils.book_new();
      X.utils.book_append_sheet(wb, ws, (`${M.subjectText} ${M.gradeText}`).replace(/[\\/?*[\]:]/g, '-').slice(0, 30) || 'Attendance');
      X.writeFile(wb, `${name}.xlsx`);
      logActivity('attendance.export', `Excel ${M.subjectText} ${M.gradeText} ${M.monthTitle}`);
    }
  }

  VIEWS.attendance = { build: attBuild, refresh: attRefresh };
  /* opening a past semester jumps to its last day; coming back jumps to today */
  document.addEventListener('iism-semester', (e) => {
    const end = e.detail && e.detail.to;
    V.date = end || localToday(); V.month = V.date.slice(0, 7); V.day = null; V.mData = null; V.mLesson = ''; V.who = null; V.mWho = null;
    if (UI.tab === 'attendance' && $('#att-take')) attRefresh();
  });

  /* =====================================================================
     Relief (cover) planner
     ===================================================================== */

  const R = { date: localToday(), absent: [], notes: {}, month: localToday().slice(0, 7) };
  const reliefId = (date, p, abs) => docId(`${date}_${p}_${abs}`);
  const reliefCan = () => isAdmin() || (UI.teacher && coordCan('Relief'));
  /** Relief records of the semester on screen. */
  const semRelief = () => { const x = api.semesterShown ? api.semesterShown() : {}; return S.relief.filter((r) => (!x.from || r.Date >= x.from) && (!x.to || r.Date <= x.to)); };
  const reliefScope = () => (isAdmin() ? teachingStaff().map((s) => s.TeacherCode) : coordTeachers('Relief')).sort(natCompare);

  function lessonNumbers(day) { return TT_PERIOD_NUMBERS.filter((n) => n >= 1 && periodInfo(day, n).kind === 'lesson'); }

  /** Everything about a teacher on one day: lessons from the timetable, relief already given, and what sits around a free period. */
  function dayLoad(code, date) {
    const day = dayOfIso(date);
    const slots = slotsOfTeacher(S.timetable, code);
    const busy = new Set();
    lessonNumbers(day).forEach((n) => { const s = slots[day + n]; if (s && (s.Entries || []).length) busy.add(n); });
    const rel = S.relief.filter((r) => r.Date === date && r.ReliefCode === code);
    const relPeriods = new Set(rel.map((r) => Number(r.Period)));
    return { busy, relPeriods, lessons: busy.size, reliefToday: relPeriods.size, hasTimetable: S.timetable.some((s) => s.TeacherCode === code && (s.Entries || []).length) };
  }

  function neighbours(day, n, load) {
    const nums = lessonNumbers(day);
    const taken = (k) => load.busy.has(k) || load.relPeriods.has(k);
    const before = nums.filter((k) => k < n).pop();
    const after = nums.find((k) => k > n);
    const has = (k) => k !== undefined && taken(k);
    const gap = (a, b) => periodInfo(day, Math.min(a, b) + 1).kind === 'break' && Math.abs(a - b) === 2;
    return {
      before: has(before) ? { p: before, brk: gap(before, n) } : null,
      after: has(after) ? { p: after, brk: gap(after, n) } : null
    };
  }

  function candidatesFor(date, n, absentSet, currentId) {
    const day = dayOfIso(date);
    const monthKey = date.slice(0, 7);
    return teachingStaff().map((s) => s.TeacherCode).filter((k) => !absentSet.has(k)).map((k) => {
      const load = dayLoad(k, date);
      if (load.busy.has(n)) return null;
      if (S.relief.some((r) => r.Date === date && Number(r.Period) === n && r.ReliefCode === k && r._id !== currentId)) return null;
      const nb = neighbours(day, n, load);
      const mine = semRelief().filter((r) => r.ReliefCode === k);
      return {
        code: k, load, nb, workload: load.lessons + load.reliefToday,
        month: mine.filter((r) => String(r.Date).slice(0, 7) === monthKey).length, total: mine.length
      };
    }).filter(Boolean).sort((x, y) => ((x.nb.before ? 1 : 0) + (x.nb.after ? 1 : 0)) - ((y.nb.before ? 1 : 0) + (y.nb.after ? 1 : 0)) || x.workload - y.workload || x.month - y.month || x.total - y.total || natCompare(x.code, y.code));
  }

  function reliefBuild() {
    const root = $('#view-relief');
    root.innerHTML = '<div id="rl-body"></div>';
    bindActions(root, {
      add: () => { const v = $('#rl-add', root).value; if (v && !R.absent.includes(v)) { R.absent.push(v); reliefRefresh(); } },
      drop: (b) => { R.absent = R.absent.filter((x) => x !== b.dataset.code); reliefRefresh(); },
      prev: () => { R.date = isoOf(addDays(parseIso(R.date), -1)); R.absent = []; reliefRefresh(); },
      next: () => { R.date = isoOf(addDays(parseIso(R.date), 1)); R.absent = []; reliefRefresh(); },
      now: () => { R.date = localToday(); R.absent = []; reliefRefresh(); },
      assign: (b) => reliefAssign(b.dataset.abs, Number(b.dataset.p), b.dataset.rel),
      unassign: (b) => reliefRemove([b.dataset.id]),
      delrec: (b) => reliefRemove([b.dataset.id], true),
      pdf: () => reliefPdf(),
      login: () => $('#btn-teacher').click()
    });
    root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.id === 'rl-date') { R.date = t.value || R.date; R.absent = []; reliefRefresh(); }
      else if (t.id === 'rl-month') { R.month = t.value || R.month; reliefRefresh(); }
    });
    root.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.note) R.notes[e.target.dataset.note] = e.target.value; });
  }

  async function reliefAssign(abs, p, rel) {
    const c = cred();
    if (!c) return;
    const date = R.date;
    const slots = slotsOfTeacher(S.timetable, abs);
    const slot = slots[dayOfIso(date) + p];
    if (!slot || !(slot.Entries || []).length) { toast('That lesson is not in the timetable.', 'error'); return; }
    const id = reliefId(date, p, abs);
    const old = S.relief.find((r) => r._id === id);   // changing the teacher keeps the note
    const note = R.notes[id] !== undefined ? R.notes[id] : (old && old.Note) || '';
    if (lockedNow('Relief')) return;
    try {
      await store.reliefSave([{ id, doc: { Date: date, Period: p, AbsentCode: abs, ReliefCode: rel, Entries: slot.Entries, Note: note.trim() } }], c[0], c[1]);
      toast(`${rel} covers period ${p} for ${abs}.`, 'success');
      logActivity('relief.assign', `${date} P${p}: ${rel} for ${abs}`);
    } catch (e) {
      let msg = errText(e);
      if (/schema cache|does not exist|relief_save/i.test(String(e && e.message))) msg = 'Relief is not set up yet. Run update-v7.sql once in Supabase.';
      toast(msg, 'error', 8000);
    }
  }

  /** The relief sheet of the chosen day as a printable A4 page: who is away, the lesson, and who covers it. */
  function reliefPdf() {
    const date = R.date, day = dayOfIso(date);
    const rows = [];
    const done = S.relief.filter((r) => r.Date === date);
    done.forEach((r) => rows.push({ p: Number(r.Period), abs: r.AbsentCode, entries: r.Entries || [], rel: r.ReliefCode, note: r.Note || '' }));
    R.absent.forEach((abs) => {
      const slots = slotsOfTeacher(S.timetable, abs);
      lessonNumbers(day).forEach((n) => {
        const slot = slots[day + n];
        if (!slot || !(slot.Entries || []).length) return;
        if (done.some((r) => Number(r.Period) === n && r.AbsentCode === abs)) return;
        rows.push({ p: n, abs, entries: slot.Entries, rel: '', note: '' });
      });
    });
    if (!rows.length) { toast('There is no relief on this day to export. Add an absent teacher or assign relief first.', 'error', 5000); return; }
    rows.sort((x, y) => x.p - y.p || natCompare(x.abs, y.abs));
    const body = rows.map((r) => {
      const venues = uniq(r.entries.map((e) => (e.Venue && e.Venue !== e.Class ? e.Venue : '')).filter(Boolean)).join(', ');
      return `<tr><td class="n">P${r.p}</td><td>${esc(timeOf(day, r.p))}</td><td><b>${esc(r.abs)}</b></td>
        <td>${esc(uniq(r.entries.map((e) => entryLabel(e))).join(', '))}</td><td>${esc(venues)}</td>
        <td>${r.rel ? `<b>${esc(r.rel)}</b>` : '<i>not covered yet</i>'}</td><td>${esc(r.note)}</td></tr>`;
    }).join('');
    printHtml(`<div class="co-print">${sheetBrandHead('<span class="ttp-teacher">Relief sheet</span>')}
      <p class="co-pmeta"><b>${esc(fmtLong(date))}</b> &middot; ${rows.length} lesson${rows.length === 1 ? '' : 's'} &middot; ${rows.filter((r) => r.rel).length} covered</p>
      <table class="co-ptable"><thead><tr><th class="n">Period</th><th>Time</th><th>Teacher away</th><th>Lesson</th><th>Venue</th><th>Relief teacher</th><th>Note</th></tr></thead><tbody>${body}</tbody></table></div>`, { orientation: 'landscape' });
    logActivity('relief.pdf', `Relief sheet printed for ${date}`);
  }

  async function reliefRemove(ids, ask) {
    const c = cred();
    if (!c) return;
    if (ask && !(await confirmDialog('Delete this relief record? The teacher loses this relief from the count.', { danger: true, okLabel: 'Delete' }))) return;
    if (lockedNow('Relief')) return;
    try { await store.reliefDelete(ids, c[0], c[1]); toast('Relief removed.', 'success', 1800); logActivity('relief.remove', ids.join(', ')); } catch (e) { toast(errText(e), 'error', 8000); }
  }

  function reliefRefresh() {
    const root = $('#rl-body');
    if (!root) return;
    if (!signedIn()) { root.innerHTML = '<div class="start-prompt"><h2>Sign in needed</h2><p>Relief is for coordinators and the admin.</p><button type="button" class="btn btn-primary" data-act="login">Teacher sign in</button></div>'; return; }
    if (!reliefCan()) { root.innerHTML = '<div class="start-prompt"><h2>No access</h2><p>The admin has not given you the relief permission.</p></div>'; return; }
    const date = R.date, day = dayOfIso(date);
    const scope = reliefScope();
    const withLessons = scope.filter((k) => dayLoad(k, date).lessons > 0 && !R.absent.includes(k));
    const chips = R.absent.map((k) => `<span class="rl-chip"><b>${esc(k)}</b> ${esc(staffName(k))}<button type="button" class="rl-x" data-act="drop" data-code="${esc(k)}" aria-label="Remove ${esc(k)}">&times;</button></span>`).join('');
    const head = `<div class="panel"><h2>Relief</h2>
      <div class="toolbar"><button type="button" class="btn btn-sm" data-act="prev" aria-label="Previous day">&lsaquo;</button><input type="date" id="rl-date" class="cell-input" value="${esc(date)}"><button type="button" class="btn btn-sm" data-act="next" aria-label="Next day">&rsaquo;</button><button type="button" class="btn btn-sm" data-act="now">Today</button><span class="rl-day">${esc(fmtLong(date))}</span><span class="spacer"></span><button type="button" class="btn btn-sm" data-act="pdf" title="Print or save the relief sheet of this day as PDF">Export PDF</button></div>
      ${!schoolDay(date) ? '<p class="note-warn">No school on a weekend.</p>' : ''}
      <div class="toolbar"><select id="rl-add" class="cell-input grow" aria-label="Absent teacher">${options(withLessons.map((k) => ({ value: k, label: `${k} (${dayLoad(k, date).lessons} lessons)` })), '', { blank: 'Choose the absent teacher' })}</select><button type="button" class="btn btn-primary" data-act="add">Add</button></div>
      <div class="rl-chips">${chips || '<span class="muted small">Add the teacher who is away. Their lessons appear below with the teachers who are free.</span>'}</div></div>`;
    const absentSet = new Set(R.absent);
    const blocks = R.absent.map((abs) => {
      const slots = slotsOfTeacher(S.timetable, abs);
      const nums = lessonNumbers(day).filter((n) => (slots[day + n] || {}).Entries && slots[day + n].Entries.length);
      if (!nums.length) return `<div class="panel"><h3>${esc(abs)} - ${esc(staffName(abs))}</h3><p class="muted">No lessons on ${esc(TT_DAYS.find((d) => d.id === day) ? TT_DAYS.find((d) => d.id === day).name : 'this day')}.</p></div>`;
      const cards = nums.map((n) => {
        const slot = slots[day + n];
        const id = reliefId(date, n, abs);
        const done = S.relief.find((r) => r._id === id);
        const subj = uniq(slot.Entries.map((e) => entryLabel(e))).join(', ');
        const col = subjectColor(slot.Entries[0].SubjectID);
        let inner;
        if (done) {
          inner = `<div class="rl-done"><span class="badge badge-ok">Covered by ${esc(done.ReliefCode)}</span> <span>${esc(staffName(done.ReliefCode))}</span>${done.Note ? ` <small class="muted">${esc(done.Note)}</small>` : ''}
            <button type="button" class="btn btn-sm btn-danger-ghost" data-act="unassign" data-id="${esc(id)}">Undo</button></div>
            <details class="rl-change"><summary>Change teacher</summary>${candTable(abs, n, absentSet, id)}</details>`;
        } else inner = `<input class="cell-input rl-note" data-note="${esc(id)}" placeholder="Note for the relief teacher (optional)" value="${esc(R.notes[id] || '')}" aria-label="Note">${candTable(abs, n, absentSet, id)}`;
        return `<div class="rl-card ${done ? 'done' : ''}" style="border-left-color:${col}"><div class="rl-ch"><span class="les-p" style="background:${col};color:${textOn(col)}">P${n}</span><small class="muted">${esc(timeOf(day, n))}</small><b>${esc(subj)}</b></div>${inner}</div>`;
      }).join('');
      return `<div class="panel"><h3>${esc(abs)} - ${esc(staffName(abs))} <small class="muted">${nums.length} lesson(s) to cover</small></h3>${cards}</div>`;
    }).join('');
    root.innerHTML = head + blocks + recordsHtml();
  }

  function candTable(abs, n, absentSet, id) {
    const date = R.date;
    const list = candidatesFor(date, n, absentSet, id);
    if (!list.length) return '<p class="muted">Nobody is free in this period.</p>';
    const rows = list.map((c, i) => {
      const flag = (x, word) => (x ? `<span class="badge badge-warn" title="${word} in period ${x.p}${x.brk ? ' (after the break)' : ''}">${word} P${x.p}${x.brk ? '*' : ''}</span>` : '');
      const near = c.nb.before || c.nb.after ? `${flag(c.nb.before, 'Before')} ${flag(c.nb.after, 'After')}` : '<span class="badge badge-ok">Clear</span>';
      const dept = departmentOf(c.code);
      return `<tr class="${i === 0 && !c.nb.before && !c.nb.after ? 'rl-best' : ''}"><td class="sticky-col"><b>${esc(c.code)}</b> <small class="muted">${esc(staffName(c.code))}</small>${dept ? `<small class="rl-dept">${esc(dept)}</small>` : ''}</td>
        <td class="num">${c.load.lessons}${c.load.reliefToday ? ` <small>+${c.load.reliefToday} relief</small>` : ''}${c.load.hasTimetable ? '' : ' <small class="muted">no timetable</small>'}</td>
        <td>${near}</td><td class="num">${c.month}</td><td class="num">${c.total}</td>
        <td><button type="button" class="btn btn-sm btn-primary" data-act="assign" data-abs="${esc(abs)}" data-p="${n}" data-rel="${esc(c.code)}">Assign</button></td></tr>`;
    }).join('');
    return `<div class="table-wrap tbl-scroll"><table class="data rl-table"><thead><tr><th class="sticky-col">Free teacher</th><th class="num">Lessons today</th><th>Class before / after</th><th class="num">Relief this month</th><th class="num">Relief total</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function recordsHtml() {
    const month = R.month;
    const recs = S.relief.filter((r) => String(r.Date).slice(0, 7) === month).sort((x, y) => (x.Date < y.Date ? 1 : x.Date > y.Date ? -1 : Number(y.Period) - Number(x.Period)));
    const by = {};
    semRelief().forEach((r) => { const o = (by[r.ReliefCode] ||= { m: 0, t: 0 }); o.t++; if (String(r.Date).slice(0, 7) === month) o.m++; });
    const sum = Object.entries(by).sort((x, y) => y[1].m - x[1].m || y[1].t - x[1].t || natCompare(x[0], y[0]))
      .map(([k, o]) => `<tr><td><b>${esc(k)}</b> <small class="muted">${esc(staffName(k))}</small></td><td class="num">${o.m}</td><td class="num">${o.t}</td></tr>`).join('');
    const list = recs.map((r) => `<tr><td>${esc(fmtLong(r.Date))}</td><td class="num">P${esc(r.Period)}</td><td>${esc(r.AbsentCode)}</td><td><b>${esc(r.ReliefCode)}</b></td>
      <td class="wrap">${esc(uniq((r.Entries || []).map((e) => entryLabel(e))).join(', '))}</td><td>${esc(r.By || '')}</td><td><button type="button" class="btn btn-sm btn-danger-ghost" data-act="delrec" data-id="${esc(r._id)}">Delete</button></td></tr>`).join('');
    return `<div class="panel"><div class="toolbar"><h2>Relief given</h2><span class="spacer"></span><label class="lbl" for="rl-month">Month</label><input type="month" id="rl-month" class="cell-input" value="${esc(month)}"></div>
      <div class="table-wrap tbl-scroll"><table class="data"><thead><tr><th class="sticky-col">Teacher</th><th class="num">This month</th><th class="num">This semester</th></tr></thead><tbody>${sum || '<tr><td colspan="3" class="empty">No relief recorded yet.</td></tr>'}</tbody></table></div>
      <h3>Records in ${esc(MONTHS[Number(month.slice(5, 7)) - 1] || '')} ${esc(month.slice(0, 4))}</h3>
      <div class="table-wrap tbl-scroll"><table class="data"><thead><tr><th>Date</th><th class="num">Period</th><th>Absent</th><th>Relief</th><th>Lesson</th><th>By</th><th></th></tr></thead><tbody>${list || '<tr><td colspan="7" class="empty">No relief this month.</td></tr>'}</tbody></table></div></div>`;
  }

  VIEWS.relief = { build: reliefBuild, refresh: reliefRefresh };

  /* =====================================================================
     Access: departments and coordinators (admin only)
     ===================================================================== */

  const AC = { draft: null, dirty: false };
  function accessDraft() {
    if (!AC.draft || !AC.dirty) {
      const cfg = accessConfig();
      AC.draft = clone({ Departments: departments(), Coordinators: cfg.Coordinators && typeof cfg.Coordinators === 'object' ? cfg.Coordinators : {}, TabOff: cfg.TabOff && typeof cfg.TabOff === 'object' ? cfg.TabOff : {}, TabOn: cfg.TabOn && typeof cfg.TabOn === 'object' ? cfg.TabOn : {} });
    }
    return AC.draft;
  }
  /** The columns of the access table. A column with perm is a coordinator permission; the others show or hide the tab for that teacher. */
  const AC_COLS = [
    { id: 'students', label: 'Students' }, { id: 'teachers', label: 'Teachers' }, { id: 'staff', label: 'Staff' }, { id: 'mysubjects', label: 'My subjects' },
    { id: 'timetable', label: 'Timetable' }, { id: 'attendance', label: 'Attendance' },
    { id: 'relief', label: 'Relief', perm: 'Relief' }, { id: 'cocu', label: 'Sports & COCU', perm: 'Cocu' },
    { id: 'calendar', label: 'Calendar' }, { id: 'exams', label: 'Exams' }
  ];
  /** Office and support staff start with the teaching tabs OFF; the admin switches them on one by one (TabOn). Teachers start with everything ON (TabOff lists what is hidden). */
  const STAFF_OPT_IN = ['mysubjects', 'timetable', 'attendance'];
  const acOn = (d, code, col, staff) => {
    if (col.perm) return !!(d.Coordinators[code] || {})[col.perm];
    if (staff && STAFF_OPT_IN.includes(col.id)) return (d.TabOn[code] || []).includes(col.id);
    return !(d.TabOff[code] || []).includes(col.id);
  };
  function acSet(d, code, col, on, staff) {
    if (col.perm) {
      if (!d.Coordinators[code]) d.Coordinators[code] = { Depts: [], Teachers: [], Attendance: false, Relief: false, Timetable: false, Cocu: false };
      d.Coordinators[code][col.perm] = on;
    } else if (staff && STAFF_OPT_IN.includes(col.id)) {
      const cur = (d.TabOn[code] || []).filter((x) => x !== col.id);
      d.TabOn[code] = on ? [...cur, col.id] : cur;
    } else {
      const cur = (d.TabOff[code] || []).filter((x) => x !== col.id);
      d.TabOff[code] = on ? cur : [...cur, col.id];
    }
  }
  function matrixTable(d, codes, staff, title) {
    const head = AC_COLS.map((c) => `<th class="ac-col"><label class="check"><input type="checkbox" data-allcol="${c.id}" aria-label="Tick all for ${esc(c.label)}"><span>${esc(c.label)}</span></label></th>`).join('');
    const rows = codes.map((k) => `<tr data-name="${esc((k + ' ' + staffName(k)).toLowerCase())}"><td class="sticky-col"><b>${esc(k)}</b> <small class="muted">${esc(staff ? (ctx().staffByCode[k] || {}).Role || '' : '')}</small></td>${AC_COLS.map((c) => `<td class="ac-cell"><input type="checkbox" data-mx="${esc(k)}" data-col="${c.id}" ${staff ? 'data-staff="1"' : ''} ${acOn(d, k, c, staff) ? 'checked' : ''} aria-label="${esc(k)} ${esc(c.label)}"></td>`).join('')}</tr>`).join('');
    return `<h3>${esc(title)} <small class="muted">${codes.length}</small></h3>
      <div class="table-wrap tbl-scroll ac-matrix"><table class="data"><thead><tr><th class="sticky-col">${staff ? 'Staff' : 'Teacher'}</th>${head}</tr></thead><tbody>${rows || `<tr><td colspan="${AC_COLS.length + 1}" class="empty">${staff ? 'No office or support staff yet. Add them in the Staff tab.' : 'No teachers yet.'}</td></tr>`}</tbody></table></div>`;
  }
  /** Marks entry: what a teacher adds alone waits here. Subjects given by the admin are allowed at once (the database checks it: update-v18.sql). */
  const marksRows = () => S.assignments.slice().sort((x, y) => natCompare(x.TeacherCode, y.TeacherCode) || natCompare(subjectName(x.SubjectID), subjectName(y.SubjectID)) || natCompare(x.Grade, y.Grade) || natCompare(x.Class, y.Class));
  async function marksAllow(ids, ok) {
    if (!ids.length) return;
    try { await store.marksAllow(ids, ok); toast(ok ? 'Marks allowed.' : 'Marks stopped. Marks already entered stay.', 'success', 2500); } catch (e) {
      const m = String((e && e.message) || e);
      toast(/schema cache|does not exist/i.test(m) ? 'The database is not ready for this yet. Run update-v18.sql once in Supabase.' : m, 'error', 7000);
    }
    accessRefresh(true);
  }
  function marksPanelHtml() {
    const all = marksRows(), wait = all.filter((a) => a._marksOk === false), ok = all.filter((a) => a._marksOk !== false);
    const table = (list, act, label, cls) => `<div class="table-wrap tbl-scroll"><table class="data"><thead><tr><th>Teacher</th><th>Subject</th><th class="num">Grade</th><th>Class</th><th></th></tr></thead><tbody>${list.map((a) =>
      `<tr><td><b>${esc(a.TeacherCode)}</b></td><td>${esc(subjectName(a.SubjectID))}</td><td class="num">${esc(a.Grade || '')}</td><td>${esc(a.Class || (a.Group === 'ALL' ? 'Whole grade' : 'Subject block'))}</td><td><button type="button" class="btn btn-sm ${cls}" data-act="${act}" data-id="${esc(a.id)}">${label}</button></td></tr>`).join('')}</tbody></table></div>`;
    return `<div class="panel" id="ac-marks"><div class="toolbar"><h2>Who can enter marks</h2><span class="spacer"></span>${wait.length > 1 ? '<button type="button" class="btn btn-sm" data-act="mk-all">Allow all</button>' : ''}
        <button type="button" class="btn btn-sm" data-act="mk-show">${AC.showAllowed ? 'Hide allowed' : `Show allowed (${ok.length})`}</button></div>
      <p class="muted small">A subject that a teacher adds waits here until you allow it. Subjects you add are allowed at once.</p>
      ${wait.length ? table(wait, 'mk-yes', 'Allow', 'btn-primary') : '<p class="muted">Nothing is waiting.</p>'}
      ${AC.showAllowed ? `<h3>Allowed</h3>${table(ok, 'mk-no', 'Stop', 'btn-danger-ghost')}` : ''}</div>`;
  }
  function accessMatrixHtml(d) {
    const codes = teachingStaff().map((s) => s.TeacherCode).sort(natCompare);
    const teacherSet = new Set(codes);
    const others = S.staff.filter((s) => !teacherSet.has(s.TeacherCode)).map((s) => s.TeacherCode).sort(natCompare);
    return `<div class="toolbar"><input id="ac-q" type="search" class="cell-input grow" placeholder="Search a teacher or staff member" aria-label="Search"></div>
      ${matrixTable(d, codes, false, 'Teachers')}
      ${matrixTable(d, others, true, 'Other staff (not teachers)')}
      <p class="muted small">Other staff sign in with Microsoft too: connect their school email under Microsoft accounts. My subjects, Timetable and Attendance are off for them until you tick them here.</p>`;
  }
  const newDeptId = () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
  const teacherOptions = (exclude) => teachingStaff().map((s) => s.TeacherCode).filter((k) => !exclude.includes(k)).sort(natCompare).map((k) => ({ value: k, label: k }));

  function accessBuild() {
    const root = $('#view-access');
    root.innerHTML = '<div id="ac-body"></div>';
    const touch = () => { AC.dirty = true; accessRefresh(true); };
    bindActions(root, {
      'dept-add': () => { accessDraft().Departments.push({ id: newDeptId(), name: 'New department', members: [] }); touch(); },
      'dept-del': (b) => { const d = accessDraft(); d.Departments = d.Departments.filter((x) => x.id !== b.dataset.id); Object.values(d.Coordinators).forEach((c) => { c.Depts = (c.Depts || []).filter((x) => x !== b.dataset.id); }); touch(); },
      'mem-add': (b) => { const sel = $(`[data-memsel="${b.dataset.id}"]`, root); const dep = accessDraft().Departments.find((x) => x.id === b.dataset.id); if (dep && sel.value && !dep.members.includes(sel.value)) { dep.members.push(sel.value); touch(); } },
      'mem-del': (b) => { const dep = accessDraft().Departments.find((x) => x.id === b.dataset.id); if (dep) { dep.members = dep.members.filter((x) => x !== b.dataset.code); touch(); } },
      'co-add': () => { const v = $('#ac-newco', root).value; if (v) { accessDraft().Coordinators[v] = { Depts: [], Teachers: [], Attendance: true, Relief: true, Timetable: false, Cocu: false }; touch(); } },
      'co-del': (b) => { delete accessDraft().Coordinators[b.dataset.code]; touch(); },
      'tea-add': (b) => { const sel = $(`[data-teasel="${b.dataset.code}"]`, root); const c = accessDraft().Coordinators[b.dataset.code]; if (c && sel.value && !(c.Teachers || []).includes(sel.value)) { c.Teachers = [...(c.Teachers || []), sel.value]; touch(); } },
      'tea-del': (b) => { const c = accessDraft().Coordinators[b.dataset.code]; if (c) { c.Teachers = (c.Teachers || []).filter((x) => x !== b.dataset.t); touch(); } },
      save: async () => {
        const d = accessDraft();
        const clean = {};
        Object.entries(d.Coordinators).forEach(([k, c]) => { clean[k] = { Depts: uniq(c.Depts || []), Teachers: uniq(c.Teachers || []), Attendance: !!c.Attendance, Relief: !!c.Relief, Timetable: !!c.Timetable, Cocu: !!c.Cocu }; });
        const deps = d.Departments.map((x) => ({ id: x.id, name: String(x.name || '').trim() || 'Department', members: uniq(x.members || []) }));
        Object.keys(clean).forEach((k) => { const c = clean[k]; if (!c.Attendance && !c.Relief && !c.Timetable && !c.Cocu && !c.Depts.length && !c.Teachers.length) delete clean[k]; });
        const off = {};
        Object.entries(d.TabOff || {}).forEach(([k, v]) => { const l = uniq(v || []); if (l.length) off[k] = l; });
        const on = {};
        Object.entries(d.TabOn || {}).forEach(([k, v]) => { const l = uniq(v || []); if (l.length) on[k] = l; });
        try { await saveDoc('settings', 'access', { Departments: deps, Coordinators: clean, TabOff: off, TabOn: on }); AC.dirty = false; toast('Access saved.', 'success'); logActivity('access.save', `${deps.length} departments, ${Object.keys(clean).length} coordinators`); accessRefresh(); } catch (e) { /* reported */ }
      },
      'mk-yes': (b) => marksAllow([b.dataset.id], true),
      'mk-no': (b) => marksAllow([b.dataset.id], false),
      'mk-all': () => marksAllow(marksRows().filter((a) => a._marksOk === false).map((a) => a.id), true),
      'mk-show': () => { AC.showAllowed = !AC.showAllowed; accessRefresh(true); },
      'ms-list': () => api.openMicrosoftList(),
      discard: () => { AC.dirty = false; accessRefresh(); }
    });
    root.addEventListener('input', (e) => {
      const t = e.target;
      if (t.id === 'ac-q') { const q = t.value.trim().toLowerCase(); $$('.ac-matrix tbody tr', root).forEach((r) => { r.hidden = !!q && !(r.dataset.name || '').includes(q); }); return; }
      if (t.dataset && t.dataset.dname) { const dep = accessDraft().Departments.find((x) => x.id === t.dataset.dname); if (dep) { dep.name = t.value; AC.dirty = true; $('#ac-bar', root).hidden = false; } }
    });
    root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset && t.dataset.mx) {
        const col = AC_COLS.find((x) => x.id === t.dataset.col);
        if (col) { acSet(accessDraft(), t.dataset.mx, col, t.checked, !!t.dataset.staff); AC.dirty = true; if (col.perm) accessRefresh(true); else $('#ac-bar', root).hidden = false; }
      } else if (t.dataset && t.dataset.allcol) {
        const col = AC_COLS.find((x) => x.id === t.dataset.allcol), d = accessDraft();
        const tbl = t.closest('table');
        $$('tr:not([hidden]) [data-mx][data-col="' + t.dataset.allcol + '"]', tbl).forEach((i) => { i.checked = t.checked; acSet(d, i.dataset.mx, col, t.checked, !!i.dataset.staff); });
        AC.dirty = true; $('#ac-bar', root).hidden = false;
      } else if (t.dataset && t.dataset.perm) { const c = accessDraft().Coordinators[t.dataset.code]; if (c) { c[t.dataset.perm] = t.checked; AC.dirty = true; accessRefresh(true); } }
      else if (t.dataset && t.dataset.codept) {
        const c = accessDraft().Coordinators[t.dataset.code];
        if (c) { c.Depts = t.checked ? uniq([...(c.Depts || []), t.dataset.codept]) : (c.Depts || []).filter((x) => x !== t.dataset.codept); AC.dirty = true; $('#ac-bar', root).hidden = false; }
      }
    });
  }

  function accessRefresh(force) {
    const root = $('#ac-body');
    if (!root) return;
    if (!force && AC.dirty && root.innerHTML) return;   // do not wipe what the admin is editing
    const d = accessDraft();
    const deptHtml = d.Departments.map((dep) => `<div class="ac-card">
      <div class="toolbar"><input class="cell-input grow" data-dname="${esc(dep.id)}" value="${esc(dep.name)}" aria-label="Department name"><button type="button" class="btn btn-sm btn-danger-ghost" data-act="dept-del" data-id="${esc(dep.id)}">Delete</button></div>
      <div class="rl-chips">${dep.members.map((k) => `<span class="rl-chip"><b>${esc(k)}</b> ${esc(staffName(k))}<button type="button" class="rl-x" data-act="mem-del" data-id="${esc(dep.id)}" data-code="${esc(k)}" aria-label="Remove ${esc(k)}">&times;</button></span>`).join('') || '<span class="muted small">No teachers yet.</span>'}</div>
      <div class="toolbar"><select class="cell-input grow" data-memsel="${esc(dep.id)}" aria-label="Teacher to add">${options(teacherOptions(dep.members), '', { blank: 'Choose a teacher' })}</select><button type="button" class="btn btn-sm" data-act="mem-add" data-id="${esc(dep.id)}">Add</button></div></div>`).join('');
    const cos = Object.entries(d.Coordinators).sort((x, y) => natCompare(x[0], y[0]));
    const coHtml = cos.map(([k, c]) => `<div class="ac-card">
      <div class="toolbar"><b>${esc(k)}</b> <span>${esc(staffName(k))}</span><span class="spacer"></span><button type="button" class="btn btn-sm btn-danger-ghost" data-act="co-del" data-code="${esc(k)}">Remove coordinator</button></div>
      <div class="check-grid check-wrap">
        <label class="check"><input type="checkbox" data-code="${esc(k)}" data-perm="Attendance" ${c.Attendance ? 'checked' : ''}> See and edit attendance</label>
        <label class="check"><input type="checkbox" data-code="${esc(k)}" data-perm="Relief" ${c.Relief ? 'checked' : ''}> Plan relief</label>
        <label class="check"><input type="checkbox" data-code="${esc(k)}" data-perm="Timetable" ${c.Timetable ? 'checked' : ''}> Edit timetables</label>
          <label class="check"><input type="checkbox" data-code="${esc(k)}" data-perm="Cocu" ${c.Cocu ? 'checked' : ''}> Edit sports and COCU</label></div>
      <span class="lbl">Departments they look after</span>
      <div class="check-grid check-wrap">${d.Departments.map((dep) => `<label class="check"><input type="checkbox" data-code="${esc(k)}" data-codept="${esc(dep.id)}" ${(c.Depts || []).includes(dep.id) ? 'checked' : ''}> ${esc(dep.name)}</label>`).join('') || '<span class="muted small">Add a department above first.</span>'}</div>
      <span class="lbl">Extra teachers</span>
      <div class="rl-chips">${(c.Teachers || []).map((t) => `<span class="rl-chip"><b>${esc(t)}</b> ${esc(staffName(t))}<button type="button" class="rl-x" data-act="tea-del" data-code="${esc(k)}" data-t="${esc(t)}" aria-label="Remove ${esc(t)}">&times;</button></span>`).join('') || '<span class="muted small">None.</span>'}</div>
      <div class="toolbar"><select class="cell-input grow" data-teasel="${esc(k)}" aria-label="Teacher to add">${options(teacherOptions(c.Teachers || []), '', { blank: 'Choose a teacher' })}</select><button type="button" class="btn btn-sm" data-act="tea-add" data-code="${esc(k)}">Add</button></div></div>`).join('');
    root.innerHTML = `
      <div class="toolbar"><button type="button" class="btn" data-act="ms-list">Microsoft accounts</button></div>
      ${marksPanelHtml()}
      <div class="panel"><h2>Who can open what</h2>
        <p class="muted small">Tick the tabs each teacher can open after signing in. Relief and Sports &amp; COCU also let them edit, for themselves and the departments or teachers you add below. An unticked tab is taken off that teacher's menu. It hides the page for them. It does not lock the school lists, which stay open to visitors. To stop edits for everyone, use Lock changes in Settings.</p>
        ${accessMatrixHtml(d)}</div>
      <div class="panel"><div class="toolbar"><h2>Departments</h2><span class="spacer"></span><button type="button" class="btn btn-sm" data-act="dept-add">+ Add department</button></div>
        <div class="ac-grid">${deptHtml || '<p class="muted">No departments yet.</p>'}</div></div>
      <div class="panel"><div class="toolbar"><h2>Coordinator scope</h2><span class="spacer"></span>
        <select id="ac-newco" class="cell-input" aria-label="Teacher to make coordinator">${options(teacherOptions(Object.keys(d.Coordinators)), '', { blank: 'Choose a teacher' })}</select><button type="button" class="btn btn-sm" data-act="co-add">Make coordinator</button></div>
        <div class="ac-grid">${coHtml || '<p class="muted">No coordinators yet.</p>'}</div></div>
      <div class="ac-bar" id="ac-bar" ${AC.dirty ? '' : 'hidden'}><span>Unsaved changes</span><span class="spacer"></span><button type="button" class="btn" data-act="discard">Discard</button><button type="button" class="btn btn-primary" data-act="save">Save changes</button></div>`;
  }

  VIEWS.access = { build: accessBuild, refresh: () => accessRefresh(false) };
}
