/* Edu Studio - school year: semesters, students who leave or graduate, and replacing a teacher.
   Installed from app.js with installSchoolYear(api). The database part is in update-v17.sql.
   The normal tables always hold the running semester. Starting a new one keeps a copy of the old one, which can be opened for reading. */

import {
  STREAM, isStreamedGrade, gradeOfClass, sectionOfClass, requirementsFor, effectiveStream, autoAssignEnrolment, defaultGroupFor
} from './rules-engine.js';

const pad2 = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const shiftDay = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return isoOf(new Date(y, m - 1, d + n)); };
const niceDay = (iso) => (/^\d{4}-\d\d-\d\d$/.test(iso || '') ? new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const STATUS_LABEL = { left: 'Left', graduated: 'Graduated' };
const LAST_GRADE = 11;

/** The semester a date falls in when the admin has not named one: July to December is Semester 1. */
export function guessSemester(iso) {
  const [y, m] = iso.split('-').map(Number);
  const s1 = m >= 7, a = s1 ? y : y - 1;
  return { id: `s${s1 ? 1 : 2}-${a}`, name: `Semester ${s1 ? 1 : 2} ${a}-${a + 1}`, from: '', to: '' };
}
/** The semester after this one: Semester 1 2026-2027, Semester 2 2026-2027, Semester 1 2027-2028... */
export function nextSemester(cur, newYear) {
  const m = String(cur.name).match(/semester\s*([12])\D+(\d{4})/i);
  if (!m) return { id: '', name: '' };
  const n = m[1] === '1' && !newYear ? 2 : 1, y = Number(m[2]) + (n === 1 ? 1 : 0);
  return { id: `s${n}-${y}`, name: `Semester ${n} ${y}-${y + 1}` };
}

/** Subjects of a student in their new class: keeps what the new grade still takes, drops the rest and adds the core subjects. */
export function moveStudent(st, toClass, classById, subjectByName) {
  const grade = gradeOfClass(toClass), doc = classById[toClass];
  const stream = !isStreamedGrade(grade) ? STREAM.LOWER : ((doc && doc.Stream) || (isStreamedGrade(Number(st.Grade)) ? st.Stream : '') || '');
  const next = { ...st, Class: toClass, Grade: grade, Stream: stream };
  const ie = !!st.IntensiveEnglish && grade >= 7 && grade <= 9;
  const req = requirementsFor(grade, effectiveStream(next, doc), ie, toClass);
  const wanted = new Set([...req.core, ...req.slots.flatMap((s) => s.options)]);
  const kept = {};
  Object.keys(st.EnrolledSubjects || {}).forEach((n) => { if (wanted.has(n)) kept[n] = defaultGroupFor(subjectByName[n] || { Name: n }); });
  const { enrolled } = autoAssignEnrolment({ ...next, EnrolledSubjects: kept }, doc, subjectByName, null);
  return { class: toClass, grade, stream, enrolled };
}

export function installSchoolYear(api) {
  const {
    S, UI, VIEWS, COL, store, $, $$, esc, options, openModal, confirmDialog, toast, bindActions, ctx, natCompare, uniq, isAdmin, docId, today,
    saveDoc, runBatch, subjectName, blockWho, homeroomClassesOf, logActivity, requireAdmin
  } = api;

  /* ---------- which semester ---------- */
  const cfg = () => S.settings.find((d) => d._id === 'semesters') || {};
  const current = () => (cfg().Current && cfg().Current.id ? cfg().Current : guessSemester(today()));
  const past = () => (Array.isArray(cfg().Past) ? cfg().Past : []);
  const viewingId = () => (store.pastSemester ? store.pastSemester() : '');
  const viewing = () => past().find((s) => s.id === viewingId()) || null;
  const dbText = (e) => {
    const m = String((e && e.message) || e);
    return (e && e.code === 'PGRST202') || /schema cache|does not exist/i.test(m) ? 'The database is not ready for this yet. Run update-v17.sql once in Supabase.' : m;
  };
  /** The name of the semester a date is in, for printed sheets ('' when the admin has not set dates). */
  api.semesterNameOn = (iso) => { const s = [current(), ...past()].find((x) => x.from && x.from <= iso && (!x.to || iso <= x.to)); return s ? s.name : ''; };
  api.semesterShown = () => viewing() || current();

  let busy = false;
  async function openSemester(id) {
    if (busy || id === viewingId()) return;
    if (!id || id === current().id) { store.closeSemester(); drawPicker(); document.dispatchEvent(new CustomEvent('iism-semester', { detail: null })); return; }
    busy = true;
    try {
      await store.openSemester(id, ...cred());
      document.dispatchEvent(new CustomEvent('iism-semester', { detail: viewing() }));
    } catch (e) { toast(dbText(e), 'error', 7000); }
    busy = false;
    drawPicker();
  }
  const cred = () => (isAdmin() || !UI.teacher ? ['', ''] : [UI.teacher.code, UI.teacher.pass]);

  /** The picker in the side menu, and the bar on top while a past semester is open. */
  function drawPicker() {
    const box = $('#sem-box');
    if (!box) return;
    const signedIn = isAdmin() || !!UI.teacher;
    box.hidden = !signedIn || !S.settings.length;
    const cur = current(), v = viewing();
    const html = past().length
      ? `<label class="sr-only" for="sem-pick">Semester</label><select id="sem-pick" class="cell-input sem-pick">${options([{ value: cur.id, label: cur.name }, ...past().map((p) => ({ value: p.id, label: `${p.name} (past)` }))], v ? v.id : cur.id)}</select>`
      : `<span class="sem-name">${esc(cur.name)}</span>`;
    if (box.dataset.sig !== html) { box.innerHTML = html; box.dataset.sig = html; }
    const bar = $('#past-bar');
    bar.hidden = !v;
    if (v) bar.innerHTML = `<span><b>${esc(v.name)}</b> &middot; past semester, for reading only</span><button type="button" class="btn btn-sm" id="past-back">Back to ${esc(cur.name)}</button>`;
    document.body.classList.toggle('is-past', !!v);
  }
  document.addEventListener('change', (e) => { if (e.target.id === 'sem-pick') openSemester(e.target.value); });
  document.addEventListener('click', (e) => { if (e.target.id === 'past-back') openSemester(''); });
  ['iism-data', 'iism-auth'].forEach((n) => document.addEventListener(n, drawPicker));

  /* ---------- students who leave or graduate ---------- */
  function openLeave(ids, done) {
    requireAdmin();
    const list = ids.map((id) => S.students.find((s) => s.StudentID === id)).filter(Boolean);
    if (!list.length) return;
    const allLast = list.every((s) => Number(s.Grade) === LAST_GRADE);
    openModal({
      title: list.length === 1 ? list[0].Name : `${list.length} students`,
      body: `<p class="muted">They no longer appear in lists, and their student page closes. Attendance and marks are kept, and you can bring them back any time.</p>
        <div class="form-grid">
          <div><label class="lbl" for="lv-st">What happened</label><select id="lv-st" class="cell-input">${options([{ value: 'left', label: 'Left the school' }, { value: 'graduated', label: 'Graduated' }], allLast ? 'graduated' : 'left')}</select></div>
          <div><label class="lbl" for="lv-date">Last day</label><input type="date" id="lv-date" class="cell-input" value="${today()}"></div>
          <div class="full"><label class="lbl" for="lv-note">Note (optional)</label><input id="lv-note" class="cell-input" maxlength="200" placeholder="For example, new school"></div>
        </div>`,
      footer: [{ label: 'Cancel' }, {
        label: 'Save', kind: 'primary',
        onClick: async (m) => {
          const Status = $('#lv-st', m.el).value, StatusDate = $('#lv-date', m.el).value, StatusNote = $('#lv-note', m.el).value.trim();
          if (!StatusDate) { toast('Choose the last day.', 'error'); return false; }
          const gone = new Set(list.map((s) => s.StudentID));
          const ops = list.map((s) => ({ type: 'merge', col: COL.students, id: docId(s.StudentID), data: { Status, StatusDate, StatusNote } }));
          S.exams.filter((x) => (x.Date || '') > StatusDate && (x.AssignedStudentIDs || []).some((i) => gone.has(i)))   // seats in exams still to come
            .forEach((x) => ops.push({ type: 'merge', col: COL.exams, id: docId(x.ExamID), data: { AssignedStudentIDs: x.AssignedStudentIDs.filter((i) => !gone.has(i)) } }));
          await runBatch(ops);
          logActivity('student.leave', `${STATUS_LABEL[Status]}: ${list.map((s) => s.StudentID).join(', ')}`);
          toast(`${list.length === 1 ? list[0].Name : list.length + ' students'}: ${STATUS_LABEL[Status].toLowerCase()}. Find them in School year.`, 'success', 5000);
          if (done) done();
        }
      }]
    });
  }
  api.openLeave = openLeave;

  async function bringBack(kind, id) {
    const doc = (kind === 'students' ? S.leavers : S.staffLeft).find((x) => (x.StudentID || x.TeacherCode) === id);
    if (!doc) return;
    const ok = await confirmDialog(kind === 'students' ? `Bring <b>${esc(doc.Name)}</b> back to class ${esc(doc.Class || '?')}?` : `Bring <b>${esc(doc.Name)}</b> back? They can sign in again. Their subjects stay with whoever has them now.`, { okLabel: 'Bring back' });
    if (!ok) return;
    try {
      await runBatch([{ type: 'merge', col: COL[kind], id: docId(id), data: { Status: '', StatusDate: '', StatusNote: '' } }]);
      logActivity('back', `${id} is back`);
      toast(`${doc.Name} is back.`, 'success');
    } catch (e) { /* reported */ }
  }

  /* ---------- start a semester ---------- */
  function openStart() {
    requireAdmin();
    const cur = current(), next = nextSemester(cur);
    const c = ctx();
    const classes = S.classes.slice().sort((a, b) => natCompare(a.ClassID, b.ClassID));
    const up = (cl) => {   // same letters one grade higher, when that class exists
      const g = Number(cl.Grade || gradeOfClass(cl.ClassID));
      if (g >= LAST_GRADE) return 'graduated';
      const higher = classes.filter((x) => Number(x.Grade) === g + 1);
      const same = higher.find((x) => sectionOfClass(x.ClassID) === sectionOfClass(cl.ClassID));
      return same ? same.ClassID : higher.length === 1 ? higher[0].ClassID : '';
    };
    const used = classes.filter((cl) => (c.studentsByClass[cl.ClassID] || []).length);
    const except = new Map();   // student id -> class id | left | graduated
    const dests = (blank) => options([...classes.map((x) => ({ value: x.ClassID, label: x.ClassID })), { value: 'graduated', label: 'Graduated' }, { value: 'left', label: 'Left the school' }], '', { blank });
    const newYear = () => $('#ns-kind', m.el).value === 'year';
    const m = openModal({
      title: 'Start a new semester', wide: true,
      body: `
        <p class="muted">${esc(cur.name)} is closed and kept as it is. You can open it from the semester list any time.</p>
        <div class="form-grid">
          <div><label class="lbl" for="ns-kind">Students</label><select id="ns-kind" class="cell-input">${options([{ value: 'same', label: 'Stay in the same classes' }, { value: 'year', label: 'New school year: move up a grade' }], /semester 1/i.test(next.name) ? 'year' : 'same')}</select></div>
          <div><label class="lbl" for="ns-name">Name</label><input id="ns-name" class="cell-input" value="${esc(next.name)}" placeholder="Semester 1 2027-2028"></div>
          <div><label class="lbl" for="ns-from">First day</label><input type="date" id="ns-from" class="cell-input" value="${shiftDay(today(), 1)}"></div>
        </div>
        <h3>Start empty</h3>
        <div class="tick-list">
          <label class="check"><input type="checkbox" id="ns-exams" checked> Exam timetable</label>
          <label class="check"><input type="checkbox" id="ns-tt"> Teachers' timetables</label>
          <label class="check"><input type="checkbox" id="ns-sub"> Which teacher teaches what (this empties the timetables too)</label>
        </div>
        <div id="ns-up">
          <h3>Classes move to</h3>
          <div class="table-wrap"><table class="data"><thead><tr><th>Class now</th><th class="num">Students</th><th>Next class</th></tr></thead><tbody>
          ${used.map((cl) => `<tr><td><b>${esc(cl.ClassID)}</b></td><td class="num">${(c.studentsByClass[cl.ClassID] || []).length}</td>
            <td><select class="cell-input" data-up="${esc(cl.ClassID)}" aria-label="Next class of ${esc(cl.ClassID)}">${dests('Choose')}</select></td></tr>`).join('') || '<tr><td colspan="3" class="empty">No students yet.</td></tr>'}</tbody></table></div>
        </div>
        <h3>Students who go somewhere else <small class="muted">for example, repeating or leaving</small></h3>
        <div class="toolbar"><input id="ns-who" class="cell-input grow" list="ns-list" placeholder="Name or student ID" aria-label="Student"><datalist id="ns-list">${S.students.map((s) => `<option value="${esc(s.StudentID)}">${esc(s.Name)} ${esc(s.Class)}</option>`).join('')}</datalist>
          <select id="ns-to" class="cell-input" aria-label="Goes to">${dests('Goes to')}</select><button type="button" class="btn" id="ns-add">Add</button></div>
        <div id="ns-ex"></div>`,
      footer: [{ label: 'Cancel' }, { label: 'Continue', kind: 'primary', onClick: () => start() }],
      onOpen: (a) => {
        used.forEach((cl) => { $(`[data-up="${CSS.escape(cl.ClassID)}"]`, a.el).value = up(cl); });
      }
    });
    const sync = (first) => {
      const y = newYear();
      $('#ns-up', m.el).hidden = !y;
      if (first !== false) { $('#ns-sub', m.el).checked = y; }
      const tt = $('#ns-tt', m.el);
      if ($('#ns-sub', m.el).checked) { tt.checked = true; tt.disabled = true; } else tt.disabled = false;
      $('#ns-ex', m.el).innerHTML = [...except].map(([id, to]) => `<span class="chip chip-x">${esc((c.studentById[id] || {}).Name || id)}: ${esc(STATUS_LABEL[to] || to)} <button type="button" data-exdel="${esc(id)}" aria-label="Remove">&times;</button></span>`).join(' ');
    };
    m.el.addEventListener('change', (e) => { if (e.target.id === 'ns-kind') { const nm = $('#ns-name', m.el), as = (y) => nextSemester(cur, y).name; if (nm.value === as(!newYear())) nm.value = as(newYear()); if (!newYear()) $('#ns-tt', m.el).checked = false; sync(); } if (e.target.id === 'ns-sub') sync(false); });
    m.el.addEventListener('click', (e) => {
      const d = e.target.closest('[data-exdel]');
      if (d) { except.delete(d.dataset.exdel); sync(false); return; }
      if (e.target.id !== 'ns-add') return;
      const q = $('#ns-who', m.el).value.trim().toLowerCase(), to = $('#ns-to', m.el).value;
      const hits = S.students.filter((s) => s.StudentID.toLowerCase() === q || s.Name.toLowerCase() === q);
      const near = hits.length ? hits : q ? S.students.filter((s) => s.Name.toLowerCase().includes(q)) : [];
      if (near.length !== 1 || !to) { toast(!to ? 'Choose where the student goes.' : near.length ? 'More than one student fits. Use the student ID.' : 'Student not found.', 'error'); return; }
      except.set(near[0].StudentID, to);
      $('#ns-who', m.el).value = '';
      sync(false);
    });
    sync();

    /** Works out what happens to every student, asks once more, and starts. */
    async function start() {
      const name = $('#ns-name', m.el).value.trim(), from = $('#ns-from', m.el).value, y = newYear();
      if (!name || !from) { toast('Fill in the name and the first day.', 'error'); return false; }
      if (cur.from && from <= cur.from) { toast(`The first day must be after ${niceDay(cur.from)}.`, 'error'); return false; }
      const map = {};
      if (y) {
        for (const s of $$('[data-up]', m.el)) {
          if (!s.value) { toast(`Choose where ${s.dataset.up} goes.`, 'error'); s.focus(); return false; }
          map[s.dataset.up] = s.value;
        }
      }
      const lastDay = shiftDay(from, -1);
      const Students = [], count = { moved: 0, graduated: 0, left: 0, stay: 0 };
      S.students.forEach((st) => {
        const to = except.get(st.StudentID) || (y ? map[st.Class] : '');
        if (!to) { count.stay++; return; }
        if (STATUS_LABEL[to]) { Students.push({ id: st.StudentID, status: to, date: lastDay }); count[to]++; return; }
        if (to === st.Class) count.stay++; else count.moved++;
        if (to === st.Class && !y) return;
        Students.push({ id: st.StudentID, ...moveStudent(st, to, c.classById, c.subjectByName) });
      });
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const id = name === next.name ? next.id : slug;
      const taken = [cur, ...past()].some((p) => p.id === id || p.name.toLowerCase() === name.toLowerCase());
      if (taken) { toast('There is already a semester with that name.', 'error'); return false; }
      const clears = [['#ns-exams', 'exam timetable'], ['#ns-tt', 'timetables'], ['#ns-sub', 'teachers of each subject']].filter(([q]) => $(q, m.el).checked).map(([, t]) => t);
      const ok = await confirmDialog(`<b>${esc(name)}</b> starts on ${niceDay(from)}.<br>${[count.moved && `${count.moved} move to another class`, count.stay && `${count.stay} stay in their class`, count.graduated && `${count.graduated} graduate`, count.left && `${count.left} leave`].filter(Boolean).join(', ') || 'No students yet'}.<br>${clears.length ? `Starts empty: ${clears.join(', ')}.` : 'Nothing is emptied.'}<br><span class="muted">You can undo this until someone marks attendance or adds an assessment.</span>`, { title: 'Start it now?', okLabel: 'Start semester' });
      if (!ok) return false;
      try {
        await store.semesterStart({
          Close: { id: cur.id, name: cur.name, from: cur.from || '', to: lastDay }, Open: { id, name, from, to: '' }, Students,
          ClearExams: $('#ns-exams', m.el).checked, ClearTimetable: $('#ns-tt', m.el).checked, ClearSubjects: $('#ns-sub', m.el).checked
        });
      } catch (e) { toast(dbText(e), 'error', 9000); return false; }
      toast(`${name} has started.`, 'success', 5000);
      return true;
    }
  }

  async function undoStart() {
    const p = past()[0];
    if (!p || !(await confirmDialog(`Go back to <b>${esc(p.name)}</b>? Classes, subjects, timetables and exams return to how they were. Changes made since then are lost.`, { danger: true, okLabel: 'Go back' }))) return;
    try { const n = await store.semesterUndo(); toast(`Back to ${n}.`, 'success'); } catch (e) { toast(dbText(e), 'error', 9000); }
  }

  /* ---------- replace a teacher ---------- */
  function openReplace(code) {
    requireAdmin();
    const NEW = '__new__';
    let from = code || '';
    const teachers = () => S.staff.filter((s) => s.TeacherCode).sort((a, b) => natCompare(a.TeacherCode, b.TeacherCode));
    const others = () => teachers().filter((s) => s.TeacherCode !== from);
    const label = (a) => `${subjectName(a.SubjectID)} ${a.Class || `Grade ${a.Grade}${a.Group && a.Group !== 'ALL' ? ' ' + blockWho(a) : ''}`}`;
    const duties = () => ({
      hr: homeroomClassesOf(from).map((x) => x.ClassID),
      inv: S.exams.filter((x) => (x.Date || '') >= today() && (x.InvigilatorTeacherCodes || []).includes(from)).length
    });
    const m = openModal({
      title: 'Replace a teacher', wide: true,
      body: `
        <div class="form-grid">
          <div><label class="lbl" for="rp-from">Teacher who stops</label><select id="rp-from" class="cell-input">${options(teachers().map((s) => ({ value: s.TeacherCode, label: `${s.TeacherCode} - ${s.Name}` })), from, { blank: 'Choose' })}</select></div>
          <div><label class="lbl" for="rp-to">New teacher</label><select id="rp-to" class="cell-input"></select></div>
        </div>
        <div class="form-grid" id="rp-new" hidden>
          <div><label class="lbl" for="rp-code">Short name</label><input id="rp-code" class="cell-input" maxlength="20"></div>
          <div><label class="lbl" for="rp-name">Full name</label><input id="rp-name" class="cell-input"></div>
          <div><label class="lbl" for="rp-mail">School email (to sign in)</label><input id="rp-mail" type="email" class="cell-input"></div>
        </div>
        <div id="rp-body"></div>`,
      footer: [{ label: 'Cancel' }, { label: 'Replace', kind: 'primary', onClick: () => go() }]
    });
    const draw = () => {
      const to = $('#rp-to', m.el);
      const keep = to.value;
      to.innerHTML = options([{ value: NEW, label: '+ New teacher' }, ...others().map((s) => ({ value: s.TeacherCode, label: `${s.TeacherCode} - ${s.Name}` }))], keep, { blank: 'Choose' });
      $('#rp-new', m.el).hidden = to.value !== NEW;
      const body = $('#rp-body', m.el);
      if (!from) { body.innerHTML = ''; return; }
      const mine = S.assignments.filter((a) => a.TeacherCode === from).sort((a, b) => natCompare(label(a), label(b)));
      const d = duties();
      body.innerHTML = `
        <h3>Subjects</h3>
        ${mine.length ? `<p class="muted small">Students, timetable, attendance and assessments move along. Pick another teacher on a row to share the subjects out.</p>
        <div class="table-wrap"><table class="data"><tbody>${mine.map((a) => `<tr><td>${esc(label(a))}</td><td><select class="cell-input" data-mv="${esc(a.id)}" aria-label="Who takes ${esc(label(a))}">
          <option value="*">New teacher</option><option value="">Leave with ${esc(from)}</option>${options(others().map((s) => ({ value: s.TeacherCode, label: s.TeacherCode })), '')}</select></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No subjects this semester.</p>'}
        <h3>Also move</h3>
        <div class="tick-list">
          ${d.hr.length ? `<label class="check"><input type="checkbox" id="rp-hr" checked> Homeroom ${esc(d.hr.join(', '))}</label>` : ''}
          ${d.inv ? `<label class="check"><input type="checkbox" id="rp-inv" checked> Invigilation, ${d.inv} exam(s) to come</label>` : ''}
          <label class="check"><input type="checkbox" id="rp-acc" checked> Department, access and COCU roles</label>
        </div>
        <h3>${esc(from)}</h3>
        <div class="tick-list"><label class="check"><input type="checkbox" id="rp-leave" checked> Has left the school and can no longer sign in</label></div>`;
    };
    m.el.addEventListener('change', (e) => {
      if (e.target.id === 'rp-from') { from = e.target.value; draw(); }
      if (e.target.id === 'rp-to') $('#rp-new', m.el).hidden = e.target.value !== NEW;
    });
    draw();

    async function go() {
      const on = (id) => { const x = $(id, m.el); return !!x && x.checked; };
      if (!from) { toast('Choose the teacher who stops.', 'error'); return false; }
      let to = $('#rp-to', m.el).value, fresh = null;
      if (to === NEW) {
        const TeacherCode = $('#rp-code', m.el).value.trim(), Name = $('#rp-name', m.el).value.trim(), email = $('#rp-mail', m.el).value.trim().toLowerCase();
        if (!TeacherCode || !Name) { toast('Fill in the short name and full name.', 'error'); return false; }
        if ([...S.staff, ...S.staffLeft].some((s) => s.TeacherCode.toLowerCase() === TeacherCode.toLowerCase())) { toast(`The short name ${TeacherCode} is already used.`, 'error'); return false; }
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast('Check the school email.', 'error'); return false; }
        fresh = { TeacherCode, Name, email }; to = TeacherCode;
      }
      const moves = $$('[data-mv]', m.el).filter((s) => s.value).map((s) => ({ id: s.dataset.mv, to: s.value === '*' ? to : s.value }));
      const acc = on('#rp-acc'), hr = on('#rp-hr'), inv = on('#rp-inv'), leave = on('#rp-leave');
      if (!to && (moves.some((x) => !x.to) || hr || inv)) { toast('Choose the new teacher.', 'error'); return false; }
      const stay = $$('[data-mv]', m.el).filter((s) => !s.value).length;
      if (leave && stay && !(await confirmDialog(`${stay} subject(s) stay with ${esc(from)}, who can no longer sign in. Continue?`, { okLabel: 'Continue' }))) return false;
      if (!moves.length && !hr && !inv && !leave) { toast('Nothing to change.', 'info'); return false; }
      try {
        if (fresh) {
          await saveDoc('staff', fresh.TeacherCode, { TeacherCode: fresh.TeacherCode, Name: fresh.Name, Role: (ctx().staffByCode[from] || {}).Role || 'TEACHER', TeacherID: '' });
          if (fresh.email) { try { await store.msAdd(fresh.TeacherCode, fresh.email); } catch (e) { toast(`${fresh.TeacherCode} was added, but the email could not be connected. Do it in Access.`, 'error', 7000); } }
        }
        const r = await store.teacherReplace({
          From: from, Date: today(), Moves: moves, Homeroom: hr ? to : '', Invigilate: inv ? to : '', Leave: leave,
          Settings: acc && to ? movedSettings(from, to, moves) : {}
        });
        toast(`Moved ${r.subjects} subject(s), ${r.lessons} lesson(s) and ${r.attendance} attendance mark(s).${r.clashes ? ` ${r.clashes} lesson(s) clash in the new timetable: check it.` : ''}`, r.clashes ? 'info' : 'success', 9000);
      } catch (e) { if (!e || !e.handled) toast(dbText(e), 'error', 9000); return false; }
      return true;
    }
  }
  api.openReplace = openReplace;

  /** The settings rows that name the old teacher, with the new teacher in their place. */
  function movedSettings(from, to, moves) {
    const out = {};
    const copy = (id) => { const d = S.settings.find((x) => x._id === id); if (!d) return null; const o = JSON.parse(JSON.stringify(d)); delete o._id; return o; };
    const swap = (l) => uniq((l || []).map((x) => (x === from ? to : x)));
    const access = copy('access');
    if (access) {
      (access.Departments || []).forEach((d) => { d.members = swap(d.members); });
      Object.values(access.Coordinators || {}).forEach((c) => { c.Teachers = swap(c.Teachers); });
      ['Coordinators', 'TabOn', 'TabOff'].forEach((k) => { const o = access[k]; if (o && o[from]) { if (!o[to]) o[to] = o[from]; delete o[from]; } });
      out.access = access;
    }
    const cocu = copy('cocu');
    if (cocu) { Object.values(cocu).forEach((l) => { if (Array.isArray(l)) l.forEach((x) => { if (x && Array.isArray(x.t)) x.t = swap(x.t); }); }); out.cocu = cocu; }
    const col = copy('tcolors');
    if (col && col[from]) {
      moves.forEach((mv) => {
        const a = S.assignments.find((x) => x.id === mv.id), key = a && `${a.SubjectID}|${a.Grade}`;
        if (key && col[from][key]) col[mv.to] = { [key]: col[from][key], ...(col[mv.to] || {}) };
      });
      out.tcolors = col;
    }
    return out;
  }

  /* ---------- the School year tab (admin) ---------- */
  let q = '';
  function build() {
    const root = $('#view-schoolyear');
    root.innerHTML = '<div id="sy-body"></div>';
    bindActions(root, {
      start: openStart, undo: undoStart,
      open: (b) => openSemester(b.dataset.id),
      replace: () => openReplace(''),
      back: (b) => bringBack(b.dataset.kind, b.dataset.id),
      dates: openDates
    });
    root.addEventListener('input', (e) => { if (e.target.id === 'sy-q') { q = e.target.value; leaverRows(); } });
  }
  function leaverRows() {
    const t = $('#sy-left');
    if (!t) return;
    const k = q.trim().toLowerCase();
    const list = S.leavers.filter((s) => !k || `${s.Name} ${s.StudentID} ${s.Class}`.toLowerCase().includes(k)).sort((a, b) => String(b.StatusDate).localeCompare(String(a.StatusDate)) || natCompare(a.Name, b.Name));
    t.innerHTML = list.slice(0, 200).map((s) => `<tr><td>${esc(s.Name)}</td><td><small>${esc(s.StudentID)}</small></td><td>${esc(s.Class)}</td><td>${esc(STATUS_LABEL[s.Status] || s.Status)}</td><td>${esc(niceDay(s.StatusDate))}</td><td class="wrap"><small>${esc(s.StatusNote || '')}</small></td>
      <td class="actions"><button type="button" class="btn btn-sm" data-act="back" data-kind="students" data-id="${esc(s.StudentID)}">Bring back</button></td></tr>`).join('')
      || `<tr><td colspan="7" class="empty">${k ? 'No match.' : 'Nobody yet. Open a student and choose Leaving.'}</td></tr>`;
  }
  function refresh() {
    const body = $('#sy-body');
    if (document.activeElement && document.activeElement.id === 'sy-q') { leaverRows(); return; }
    const cur = current(), ps = past();
    body.innerHTML = `
      <div class="panel sem-card">
        <div><span class="lbl">Now</span><h2>${esc(cur.name)}</h2><p class="muted">${cur.from ? `From ${esc(niceDay(cur.from))}` : 'First day not set'}${cur.to ? ` to ${esc(niceDay(cur.to))}` : ''}</p></div>
        <div class="btn-row"><button type="button" class="btn" data-act="dates">Name and dates</button><button type="button" class="btn btn-primary" data-act="start">Start a new semester</button></div>
      </div>
      ${ps.length ? `<div class="panel"><h2>Past semesters</h2><div class="set-list">${ps.map((p, i) => `<div class="set-row"><span class="tab-name"><b>${esc(p.name)}</b> <small class="muted">${esc([niceDay(p.from), niceDay(p.to)].filter(Boolean).join(' to '))}</small></span>
        <span class="btn-row">${i === 0 ? '<button type="button" class="btn btn-sm" data-act="undo">Undo</button>' : ''}<button type="button" class="btn btn-sm" data-act="open" data-id="${esc(p.id)}">Open</button></span></div>`).join('')}</div></div>` : ''}
      <div class="panel"><div class="toolbar"><h2>Teachers</h2><span class="spacer"></span><button type="button" class="btn btn-primary" data-act="replace">Replace a teacher</button></div>
        ${S.staffLeft.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Left</th><th>Last day</th><th></th></tr></thead><tbody>${S.staffLeft.map((s) => `<tr><td><b>${esc(s.TeacherCode)}</b> ${esc(s.Name)}</td><td>${esc(niceDay(s.StatusDate))}</td>
          <td class="actions"><button type="button" class="btn btn-sm" data-act="back" data-kind="staff" data-id="${esc(s.TeacherCode)}">Bring back</button></td></tr>`).join('')}</tbody></table></div>` : ''}</div>
      <div class="panel"><div class="toolbar"><h2>Students who left or graduated <small class="muted">${S.leavers.length}</small></h2><span class="spacer"></span>${S.leavers.length ? `<input type="search" id="sy-q" class="cell-input" placeholder="Search" aria-label="Search students who left" value="${esc(q)}">` : ''}</div>
        <div class="table-wrap tbl-scroll"><table class="data"><thead><tr><th>Name</th><th>Student ID</th><th>Last class</th><th>Status</th><th>Last day</th><th>Note</th><th></th></tr></thead><tbody id="sy-left"></tbody></table></div></div>`;
    leaverRows();
  }
  function openDates() {
    const cur = current(), before = past()[0];
    openModal({
      title: 'Name and dates',
      body: `<div class="form-grid"><div class="full"><label class="lbl" for="sd-name">Name</label><input id="sd-name" class="cell-input" value="${esc(cur.name)}"></div>
        <div><label class="lbl" for="sd-from">First day</label><input type="date" id="sd-from" class="cell-input" value="${esc(cur.from || '')}"></div>
        <div><label class="lbl" for="sd-to">Last day (if known)</label><input type="date" id="sd-to" class="cell-input" value="${esc(cur.to || '')}"></div></div>`,
      footer: [{ label: 'Cancel' }, {
        label: 'Save', kind: 'primary',
        onClick: async (m) => {
          const name = $('#sd-name', m.el).value.trim(), from = $('#sd-from', m.el).value, to = $('#sd-to', m.el).value;
          if (!name || !from) { toast('Fill in the name and the first day.', 'error'); return false; }
          if ((to && to < from) || (before && from <= before.to)) { toast(to && to < from ? 'The last day is before the first day.' : `The first day must be after ${niceDay(before.to)}.`, 'error'); return false; }
          await saveDoc('settings', 'semesters', { Current: { id: cur.id, name, from, to }, Past: past() });
          toast('Saved.', 'success', 1800);
        }
      }]
    });
  }
  VIEWS.schoolyear = { build, refresh };
}
