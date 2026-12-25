/* =====================================================================
   importer.js
   CSV / Excel bulk-import logic (DOM-free, database-free).
   Works with a SheetJS workbook (XLSX.read(...)) so a whole multi-sheet
   school workbook - or a single CSV - can be imported in one click.

   parseWorkbook(XLSX, wb)           -> parsed tables
   buildImportPlan(parsed, existing) -> { ops, deletes, summary, warnings }
   ===================================================================== */

import {
  DEFAULT_SUBJECTS, STREAM, loose, docId, uniq, natCompare, normalizeClassId, gradeOfClass, sectionOfClass,
  normalizeGroupCode, parseDateLoose, enrolmentFromString, defaultGroupFor, subjectGradeState, gradeStateLabel, subjectFieldsFromStates,
  getStreamNames, isStreamedGrade, normStream, WHOLE_GRADE_GROUP, WHOLE_GRADE_SUBJECTS
} from './rules-engine.js';

/* ---------- Header aliases ---------- */

const ALIASES = {
  name: 'Name', fullname: 'Name', studentname: 'Name', teachername: 'Name', staffname: 'Name',
  teacherid: 'TeacherID', staffid: 'TeacherID',
  role: 'Role', position: 'Role',
  teachercode: 'TeacherCode', code: 'TeacherCode', staffcode: 'TeacherCode',
  studentid: 'StudentID', id: 'StudentID', studentno: 'StudentID',
  gender: 'Gender', sex: 'Gender',
  class: 'Class', classid: 'ClassID', classname: 'Class',
  birthdate: 'BirthDate', dob: 'BirthDate', dateofbirth: 'BirthDate',
  grade: 'Grade', year: 'Grade',
  stream: 'Stream', section: 'Section',
  intensiveenglish: 'IntensiveEnglish', ie: 'IntensiveEnglish',
  enrolledsubjects: 'EnrolledSubjects', enrolments: 'EnrolledSubjects', enrollments: 'EnrolledSubjects', subjects: 'EnrolledSubjects',
  subjectoverridenotes: 'SubjectOverrideNotes', notes: 'Notes', note: 'Notes',
  approvedexception: 'ApprovedException', exception: 'ApprovedException',
  sporthouse: 'SportHouse', house: 'SportHouse', sportshouse: 'SportHouse', club: 'Club', clubs: 'Club', nationality: 'Nationality', citizenship: 'Nationality',
  trsname: 'HomeroomName', homeroomteacher: 'HomeroomName', homeroom: 'HomeroomName', classteacher: 'HomeroomName', teacher: 'HomeroomName',
  homeroomteachercode: 'HomeroomTeacherCode',
  capacity: 'Capacity', seatingcapacity: 'SeatingCapacity',
  subjectid: 'SubjectID', subject: 'Subject',
  group: 'Group', venue: 'Venue', venueid: 'VenueID',
  groups: 'Groups', exampapers: 'ExamPapers', papers: 'ExamPapers',
  examid: 'ExamID', papername: 'PaperName', paper: 'PaperName',
  date: 'Date', starttime: 'StartTime', endtime: 'EndTime',
  invigilatorteachercodes: 'InvigilatorTeacherCodes', invigilators: 'InvigilatorTeacherCodes',
  assignedstudentids: 'AssignedStudentIDs'
};

const canonHeader = (h) => ALIASES[loose(h)] || String(h ?? '').trim();

const asBool = (v) => {
  if (typeof v === 'boolean') return v;
  const s = String(v ?? '').trim().toLowerCase();
  return ['true', 'yes', 'y', '1', 'x', 'ie'].includes(s);
};

const splitList = (v) =>
  String(v ?? '').split(/[;,|]/).map((s) => s.trim()).filter(Boolean);

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());

/* ---------- The Excel template (download it, fill it in, import it again) ---------- */

const T_GRADES = [7, 8, 9, 10, 11];
const MODE_TEXT = { '': 'Automatic', class: 'Whole class', block: 'Subject block', whole: 'Whole grade' };
/** One entry per sheet. cols: [heading, field, what to write, example]. The sheet name decides what is imported. */
export const TEMPLATE = [
  { sheet: 'Students', kind: 'students', cols: [
    ['Student ID', 'StudentID', 'Needed. Decides which student is changed.', 'IS1234'], ['Name', 'Name', 'Needed for a new student.', 'Aisyah Ahmad'], ['Gender', 'Gender', 'M or F', 'F'],
    ['Class', 'Class', 'Needed for a new student.', '7AF'], ['Stream', 'Stream', 'Grades 10 and 11 only.', 'Science'], ['Birth date', 'BirthDate', 'A date', '2013-05-21'],
    ['Nationality', 'Nationality', '', 'Malaysian'], ['Sport house', 'SportHouse', '', 'Red'], ['Club', 'Club', '', 'Debate'], ['Sports / games', 'p:Sports / games', '', 'Badminton'],
    ['Uniform body', 'p:Uniform body', '', 'Scout'], ['Elite club', 'p:Elite club', '', ''], ['Intensive English', 'IntensiveEnglish', 'Yes or No', 'No']] },
  { sheet: 'Teachers and staff', kind: 'staff', cols: [
    ['Short name', 'TeacherCode', 'Needed. The short name shown in the app.', 'Aini'], ['Full name', 'Name', 'Needed for a new person.', 'Aini Hassan'], ['Role', 'Role', 'TEACHER, COORDINATOR, CLERK...', 'TEACHER'], ['Teacher ID', 'TeacherID', '', 'IIS0001']] },
  { sheet: 'Classes', kind: 'classes', cols: [
    ['Class', 'ClassID', 'Needed.', '7AF'], ['Homeroom teacher', 'HomeroomName', 'Short name of the teacher', 'Aini'], ['Stream', 'Stream', 'Grades 10 and 11 only.', 'Science'], ['Capacity', 'Capacity', 'A number', '28']] },
  { sheet: 'Subjects', kind: 'subjects', cols: [
    ['Subject', 'Name', 'Needed.', 'Mathematics'], ['How it is taught', 'ModeText', 'Automatic, Whole class, Subject block or Whole grade', 'Whole class'],
    ...T_GRADES.map((g) => [`Grade ${g}`, `g${g}`, g >= 10 ? 'Core, Core (Science), Core (Humanities), Optional or Not offered' : 'Core, Optional or Not offered', 'Core'])] },
  { sheet: 'Teaching', kind: 'assignments', cols: [
    ['Teacher', 'TeacherCode', 'Needed. Short name', 'Aini'], ['Subject', 'SubjectID', 'Needed. Name of the subject', 'Mathematics'], ['Grade', 'Grade', 'Needed when Class is empty', '7'],
    ['Class', 'Class', 'Leave empty for a subject block or a whole grade', '7AF'], ['Venue', 'Venue', 'Needed for a subject block', 'Lab 1']] },
  { sheet: 'Student subjects', kind: 'matrix', cols: [
    ['Student ID', 'StudentID', 'Needed.', 'IS1234'], ['Name', 'Name', 'Only to help you read the sheet.', 'Aisyah Ahmad'], ['Class', 'Class', 'Only to help you read the sheet.', '7AF']] },
  { sheet: 'Venues', kind: 'venues', cols: [['Venue', 'VenueID', 'Needed.', 'Lab 1'], ['Seats', 'SeatingCapacity', 'A number', '30']] }
];

/** The sheets of the template as rows. With state, they hold today's data, ready to edit; without, only the headings. */
export function templateSheets(state, withData) {
  const subjects = state.subjects.slice().sort((a, b) => natCompare(a.Name, b.Name));
  const blockTeacher = (sub, grade, code) => (state.assignments.find((a) => a.SubjectID === sub.SubjectID && Number(a.Grade) === Number(grade) && a.Group === code) || {}).TeacherCode;
  const nameOf = Object.fromEntries(subjects.map((s) => [s.SubjectID, s.Name]));
  const value = {
    students: (s, f) => (f === 'IntensiveEnglish' ? (s.IntensiveEnglish ? 'Yes' : 'No') : f === 'Stream' ? (isStreamedGrade(s.Grade) ? s.Stream : '') : f.startsWith('p:') ? (s.Props || {})[f.slice(2)] : s[f]),
    staff: (s, f) => s[f],
    classes: (c, f) => (f === 'HomeroomName' ? c.HomeroomTeacherCode : f === 'Stream' ? (isStreamedGrade(c.Grade) ? c.Stream : '') : c[f]),
    subjects: (s, f) => (f === 'ModeText' ? MODE_TEXT[s.Mode || ''] : /^g\d+$/.test(f) ? gradeStateLabel(subjectGradeState(s, Number(f.slice(1)))) : s[f]),
    assignments: (a, f) => (f === 'SubjectID' ? nameOf[a.SubjectID] || a.SubjectID : a[f]),
    matrix: (s, f) => s[f],
    venues: (v, f) => v[f]
  };
  const byClass = (a, b) => natCompare(a.Class, b.Class) || natCompare(a.Name, b.Name);
  const rows = { students: state.students.slice().sort(byClass), staff: state.staff, classes: state.classes, subjects, assignments: state.assignments, matrix: state.students.slice().sort(byClass), venues: state.venues };
  const how = [['How to fill this in'], ['1. Fill in only the sheets you need. Leave the others as they are.'], ['2. Keep the headings and the sheet names.'],
    ['3. An empty cell changes nothing. A row you leave out is not deleted.'], ['4. In the app, open Import and choose this file. You see every change before it is saved.'], [],
    ['Sheet', 'Column', 'What to write', 'Example']];
  TEMPLATE.forEach((t) => t.cols.forEach(([h, , what, eg]) => how.push([t.sheet, h, what, eg])));
  how.push(['Student subjects', 'One column for each subject', 'x when the student takes it. For a subject block, the short name of the teacher. Empty when not taken.', 'x']);
  const out = [{ name: 'How to', rows: how }];
  TEMPLATE.forEach((t) => {
    const head = t.cols.map((c) => c[0]);
    if (t.kind === 'matrix') head.push(...subjects.map((s) => s.Name));
    const body = !withData ? [] : rows[t.kind].map((d) => {
      const line = t.cols.map(([, f]) => value[t.kind](d, f) ?? '');
      if (t.kind === 'matrix') subjects.forEach((s) => { const code = (d.EnrolledSubjects || {})[s.Name]; line.push(code === undefined ? '' : blockTeacher(s, d.Grade, code) || 'x'); });
      return line;
    });
    out.push({ name: t.sheet, rows: [head, ...body] });
  });
  return out;
}

/** Reads a sheet that has a template name: headings become the field names above. */
function templateRows(t, rows) {
  const fields = Object.fromEntries(t.cols.map(([h, f]) => [loose(h), f]));
  const heads = (rows[0] || []).map((h) => fields[loose(h)] || str(h));
  if (!heads.includes(t.cols[0][1])) return null;   // an older file that only shares the sheet name
  const objs = [];
  rows.slice(1).forEach((r, i) => {
    if (!r || r.every((c) => c === null || str(c) === '')) return;
    const o = { Row: i + 2 };
    heads.forEach((h, c) => { if (h) o[h] = r[c] ?? null; });
    objs.push(o);
  });
  return { heads, objs };
}

/** The saved fields for "Core", "Optional", "Core (Science)"... typed in the Subjects sheet. */
function stateFromText(text, grade) {
  const t = str(text).toLowerCase();
  if (!t) return null;
  if (/^(not offered|no|none|-)$/.test(t)) return 'none';
  if (/^(optional|choice)$/.test(t)) return 'choice';
  if (/^core( \(all\))?$/.test(t)) return 'core';
  const m = t.match(/^core \((.+)\)$/);
  const name = m && isStreamedGrade(grade) && getStreamNames().find((s) => s.toLowerCase() === normStream(m[1]).toLowerCase() || s.toLowerCase() === m[1]);
  return name ? `stream:${name}` : undefined;
}

/* ---------- Teacher resolution ---------- */

/**
 * Resolve any reference (TeacherCode, nickname, full name, "Mu'az") to a TeacherCode.
 * Returns '' when nothing (or more than one thing) matches.
 */
export function resolveTeacherCode(raw, staff) {
  const n = loose(raw);
  if (!n) return '';
  const codes = staff.map((s) => ({ code: s.TeacherCode, k: loose(s.TeacherCode), name: loose(s.Name), tokens: String(s.Name || '').split(/\s+/).map(loose) }));
  let hit = codes.filter((c) => c.k === n);
  if (hit.length === 1) return hit[0].code;
  hit = codes.filter((c) => c.name === n);
  if (hit.length === 1) return hit[0].code;
  hit = codes.filter((c) => c.k.length >= 3 && (n.startsWith(c.k) || (n.length >= 3 && c.k.startsWith(n))));
  if (hit.length === 1) return hit[0].code;
  hit = codes.filter((c) => c.tokens.includes(n));
  if (hit.length === 1) return hit[0].code;
  return '';
}

/* ---------- Workbook parsing ---------- */

function sheetRows(XLSX, ws, blankrows = false) {
  return XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: true, blankrows });
}

const KNOWN_SUBJECT_NAMES = new Set(DEFAULT_SUBJECTS.map(([, n]) => n));

function findHeaderRow(rows, mustHave) {
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const keys = (rows[i] || []).map((c) => loose(c));
    if (mustHave.every((m) => keys.includes(m))) return i;
  }
  return -1;
}

function rowsToObjects(rows, headerIdx) {
  const headers = (rows[headerIdx] || []).map(canonHeader);
  const out = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    if (r.every((c) => c === null || c === '')) continue;
    const o = {};
    headers.forEach((h, c) => { if (h) o[h] = r[c] ?? null; });
    out.push(o);
  }
  return { headers, rows: out };
}

/** Decide what a table contains. */
export function detectKind(headers, sheetName = '') {
  const set = new Set(headers.map((h) => loose(h)));
  const subjCols = headers.filter((h) => KNOWN_SUBJECT_NAMES.has(String(h).trim())).length;
  if (set.has('studentid') && subjCols >= 3) return 'matrix';
  if (set.has('studentid')) return 'students';
  if (set.has('examid')) return 'exams';
  if (set.has('venueid')) return 'venues';
  if (set.has('teachercode') && set.has('subjectid')) return 'assignments';
  if (set.has('teachercode')) return 'staff';
  if (set.has('classid') || (set.has('grade') && (set.has('stream') || set.has('section')))) return 'classes';
  const sn = loose(sheetName);
  if (set.has('name') && (sn.startsWith('subject') || set.size <= 4) && !set.has('role')) return 'subjects';
  return 'unknown';
}

/**
 * Parse every sheet of a SheetJS workbook.
 * `forceKind` lets the UI override detection for single-sheet CSVs.
 */
export function parseWorkbook(XLSX, wb, forceKind) {
  const parsed = {
    staff: [], students: [], classes: [], subjects: [], assignments: [], venues: [], exams: [],
    matrices: [], warnings: [], sheets: []
  };
  for (const sheetName of wb.SheetNames) {
    const rows = sheetRows(XLSX, wb.Sheets[sheetName]);
    if (!rows.length) continue;

    const tpl = (!forceKind || forceKind === 'auto') && TEMPLATE.find((t) => loose(t.sheet) === loose(sheetName));
    if (!tpl && loose(sheetName) === 'howto') continue;
    const read = tpl && templateRows(tpl, sheetRows(XLSX, wb.Sheets[sheetName], true));
    if (read) {
      if (!read.objs.length) continue;
      parsed.sheets.push({ name: sheetName, kind: tpl.kind, rows: read.objs.length });
      if (tpl.kind === 'matrix') parsed.matrices.push({ sheet: sheetName, grade: null, groupMaps: {}, template: true, subjectColumns: read.heads.slice(tpl.cols.length).filter(Boolean), rows: read.objs, rawHeaders: read.heads });
      else parsed[tpl.kind].push(...read.objs);
      continue;
    }

    // Matrix sheets (e.g. "Grade 10") have a group row above the real header row.
    let hdrIdx = findHeaderRow(rows, ['studentid', 'name']);
    if (hdrIdx < 0) hdrIdx = findHeaderRow(rows, ['teachercode']);
    if (hdrIdx < 0) hdrIdx = 0;
    const { headers, rows: objs } = rowsToObjects(rows, hdrIdx);
    const kind = forceKind && forceKind !== 'auto' ? forceKind : detectKind(headers, sheetName);
    parsed.sheets.push({ name: sheetName, kind, rows: objs.length });

    switch (kind) {
      case 'staff': parsed.staff.push(...objs); break;
      case 'students': parsed.students.push(...objs); break;
      case 'classes': parsed.classes.push(...objs); break;
      case 'assignments': parsed.assignments.push(...objs); break;
      case 'venues': parsed.venues.push(...objs); break;
      case 'exams': parsed.exams.push(...objs); break;
      case 'subjects': parsed.subjects.push(...objs); break;
      case 'matrix': {
        const groupRow = hdrIdx > 0 ? rows[hdrIdx - 1] : [];
        const rawHeaders = rows[hdrIdx];
        const groupMaps = {}; // subject -> { code: rawTeacher }
        rawHeaders.forEach((h, c) => {
          const name = str(h);
          if (!KNOWN_SUBJECT_NAMES.has(name)) return;
          const cell = groupRow && groupRow[c];
          if (!cell) return;
          String(cell).split(/\r?\n/).forEach((line) => {
            const m = line.match(/^\s*([A-Za-z0-9]+)\s*[-:\u2013]\s*(.+?)\s*$/);
            if (m) (groupMaps[name] ||= {})[normalizeGroupCode(name, m[1])] = m[2];
          });
        });
        const gm = sheetName.match(/(\d{1,2})/);
        parsed.matrices.push({ sheet: sheetName, grade: gm ? Number(gm[1]) : null, groupMaps, subjectColumns: rawHeaders.map(str).filter((h) => KNOWN_SUBJECT_NAMES.has(h)), rows: objs, rawHeaders: rawHeaders.map(str) });
        break;
      }
      default:
        parsed.warnings.push(`Sheet "${sheetName}" skipped - could not tell what it contains.`);
    }
  }
  return parsed;
}

/** Matrix rows keep the original subject column names (not aliased) - rebuild them. */
function matrixEnrolments(m, row, blockOf) {
  const enrol = {};
  for (const sname of m.subjectColumns) {
    const v = row[sname];
    if (v === null || v === undefined || String(v).trim() === '') continue;
    if (blockOf) { enrol[sname] = blockOf(sname, str(v), row); continue; }
    let g = normalizeGroupCode(sname, v);
    if (['Y', 'X', 'YES', 'TRUE', '1'].includes(g)) g = normalizeGroupCode(sname, 1);
    if (g) enrol[sname] = g;
  }
  return enrol;
}

/* ---------- Plan builder ---------- */

const DEFAULT_ID_BY_NAME = Object.fromEntries(DEFAULT_SUBJECTS.map(([id, n]) => [n, id]));

function makeSubjectId(name, taken) {
  if (DEFAULT_ID_BY_NAME[name] && !taken.has(DEFAULT_ID_BY_NAME[name])) return DEFAULT_ID_BY_NAME[name];
  const base = name.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 3) || 'SUB';
  let id = base, i = 2;
  while (taken.has(id)) id = base + i++;
  return id;
}

/**
 * Turn parsed tables into database operations.
 * existing = { staff, students, classes, subjects, assignments, venues, exams } (arrays of docs)
 * options  = { replace: bool }  (delete docs of imported collections that are not in the file)
 */
export function buildImportPlan(parsed, existing, options = {}) {
  const warnings = [...parsed.warnings];
  const ops = []; // { col, id, data }
  const deletes = []; // { col, id }
  const touched = new Set();
  const gone = (list, key, id) => (list || []).find((x) => x[key] === id);
  const addOp = (col, id, data) => { ops.push({ col, id: docId(id), data }); touched.add(col); };

  /* staff */
  const staffMap = new Map(existing.staff.map((s) => [s.TeacherCode, s]));
  const importedStaffCodes = new Set();
  for (const r of parsed.staff) {
    const code = str(r.TeacherCode);
    if (!code) { warnings.push(`Staff row skipped - no TeacherCode (${str(r.Name)}).`); continue; }
    if (gone(existing.staffLeft, 'TeacherCode', code)) { warnings.push(`${code} has left the school, so the row was skipped. Bring them back in School year first.`); continue; }
    const prev = staffMap.get(code);
    if (!prev && !str(r.Name)) { warnings.push(`Staff ${code}: a new person needs a name. Skipped.`); continue; }
    // an empty cell never wipes what is saved
    const data = { TeacherCode: code, ...(prev ? {} : { Name: '', TeacherID: '', Role: 'TEACHER' }) };
    if (str(r.Name)) data.Name = str(r.Name);
    if (str(r.TeacherID)) data.TeacherID = str(r.TeacherID);
    if (str(r.Role)) data.Role = str(r.Role).toUpperCase();
    addOp('staff', code, data);
    importedStaffCodes.add(code);
    staffMap.set(code, { ...(staffMap.get(code) || {}), ...data });
  }
  const staffList = [...staffMap.values()];

  /* subjects */
  const subjByName = new Map(existing.subjects.map((s) => [s.Name, { ...s }]));
  const takenIds = new Set(existing.subjects.map((s) => s.SubjectID));
  const subjectNames = [];
  for (const r of parsed.subjects) if (str(r.Name)) subjectNames.push({ name: str(r.Name), id: str(r.SubjectID), row: r });
  for (const m of parsed.matrices) for (const n of m.subjectColumns) if (!subjectNames.find((x) => x.name === n)) subjectNames.push({ name: n, id: '' });
  if (!existing.subjects.length && !subjectNames.length && (parsed.students.length || parsed.matrices.length)) {
    // nothing to anchor subjects on - fall back to the school's standard subject list
    DEFAULT_SUBJECTS.forEach(([id, n]) => subjectNames.push({ name: n, id }));
  }
  for (const { name, id, row } of subjectNames) {
    let s = subjByName.get(name);
    if (!s) {
      const sid = id && !takenIds.has(id) ? id : makeSubjectId(name, takenIds);
      takenIds.add(sid);
      s = { SubjectID: sid, Name: name, Groups: {}, ExamPapers: ['Paper 1'] };
      if (name === 'Physical Education') { s.WholeGrade = true; s.OfferedGrades = [7, 8, 9, 10, 11]; }
    }
    if (row && row.ModeText !== undefined && str(row.ModeText)) {
      const mode = Object.keys(MODE_TEXT).find((k) => MODE_TEXT[k].toLowerCase() === str(row.ModeText).toLowerCase());
      if (mode === undefined) warnings.push(`Subjects row ${row.Row}: "${str(row.ModeText)}" is not a way of teaching. Kept as it was.`);
      else { s.Mode = mode; s.WholeGrade = mode === 'whole' || (mode === '' && WHOLE_GRADE_SUBJECTS.includes(name)); }
    }
    if (row && T_GRADES.some((g) => str(row[`g${g}`]))) {
      const states = {};
      T_GRADES.forEach((g) => {
        const now = subjectGradeState(s, g), v = stateFromText(row[`g${g}`], g);
        if (v === undefined) warnings.push(`Subjects row ${row.Row}, Grade ${g}: "${str(row[`g${g}`])}" was not understood. Kept as it was.`);
        states[g] = v || now;
      });
      if (T_GRADES.some((g) => states[g] !== subjectGradeState(s, g))) Object.assign(s, subjectFieldsFromStates(s, states));
    }
    if (row && row.Groups) s.Groups = { ...s.Groups, ...parseGroupsString(row.Groups) };
    if (row && row.ExamPapers) s.ExamPapers = splitList(row.ExamPapers);
    subjByName.set(name, s);
  }
  // group maps from matrix header rows
  for (const m of parsed.matrices) {
    for (const [sname, map] of Object.entries(m.groupMaps)) {
      const s = subjByName.get(sname);
      if (!s) continue;
      for (const [code, rawT] of Object.entries(map)) {
        const t = resolveTeacherCode(rawT, staffList);
        if (!t) { warnings.push(`Group ${code} of ${sname}: teacher "${rawT}" not found in staff list.`); continue; }
        s.Groups = { ...s.Groups, [code]: t };
      }
    }
  }
  const touchedSubjects = new Set(subjectNames.map((x) => x.name));
  for (const name of touchedSubjects) {
    const s = subjByName.get(name);
    addOp('subjects', s.SubjectID, { SubjectID: s.SubjectID, Name: s.Name, Groups: s.Groups || {}, ExamPapers: s.ExamPapers || ['Paper 1'], ExamPapersByGrade: s.ExamPapersByGrade || {},
      ...Object.fromEntries(['Mode', 'WholeGrade', 'GradeSetup', 'OfferedGrades', 'OfferedSet', 'CoreOn', 'CoreOff'].filter((k) => s[k] !== undefined).map((k) => [k, s[k]])) });
  }
  const subjList = [...subjByName.values()];
  const subjectIdByName = Object.fromEntries(subjList.map((s) => [s.Name, s.SubjectID]));
  const subjectIds = new Set(subjList.map((s) => s.SubjectID));

  /* classes */
  const classMap = new Map(existing.classes.map((c) => [c.ClassID, { ...c }]));
  const knownClassIds = () => [...classMap.keys()];
  for (const r of parsed.classes) {
    const gradeRaw = r.Grade !== null && r.Grade !== undefined && r.Grade !== '' ? Number(r.Grade) : null;
    let idRaw = str(r.ClassID);
    const streamCol = str(r.Stream);
    const streamIsName = getStreamNames().includes(normStream(streamCol)) || /science|humanit|ghazali|lower/i.test(streamCol);
    const section = str(r.Section) || (!streamIsName ? streamCol : '');
    if (!idRaw && gradeRaw && section) idRaw = `${gradeRaw}${section}`;
    const id = normalizeClassId(idRaw, knownClassIds());
    if (!id) { warnings.push('Class row skipped - no ClassID.'); continue; }
    const grade = gradeRaw || gradeOfClass(id);
    let stream = grade >= 7 && grade <= 9 ? STREAM.LOWER : '';
    if (streamIsName && isStreamedGrade(grade)) stream = normStream(streamCol);
    const prev = classMap.get(id) || {};
    let hr = str(r.HomeroomTeacherCode) || (r.HomeroomName ? resolveTeacherCode(r.HomeroomName, staffList) : '');
    if (!hr && r.HomeroomName) warnings.push(`Class ${id}: homeroom teacher "${str(r.HomeroomName)}" not found in staff list.`);
    const data = {
      ClassID: id, Grade: grade, Section: section || sectionOfClass(id),
      Stream: stream || prev.Stream || '',
      HomeroomTeacherCode: hr || prev.HomeroomTeacherCode || '',
      Capacity: r.Capacity !== null && r.Capacity !== undefined && r.Capacity !== '' ? Number(r.Capacity) : (prev.Capacity ?? null)
    };
    classMap.set(id, { ...prev, ...data });
    addOp('classes', id, data);
  }

  const studentMap = new Map(existing.students.map((s) => [s.StudentID, s]));
  const studentMapGet = (id) => studentMap.get(id);

  /* who teaches what */
  const classIds = knownClassIds();
  const oldAssign = new Map(existing.assignments.map((a) => [a.id, a]));
  const blocks = existing.assignments.map((a) => ({ ...a }));
  parsed.assignments.forEach((r, i) => {
    const at = `Teaching row ${r.Row || i + 2}`;
    const t = resolveTeacherCode(r.TeacherCode, staffList);
    if (!t) { warnings.push(`${at}: teacher "${str(r.TeacherCode)}" is not in the staff list. Skipped.`); return; }
    const typed = str(r.SubjectID) || str(r.Subject);
    const sub = subjList.find((s) => s.SubjectID === typed) || subjList.find((s) => loose(s.Name) === loose(typed));
    if (!sub) { warnings.push(`${at}: subject "${typed}" was not found. Skipped.`); return; }
    const cls = str(r.Class) ? normalizeClassId(r.Class, classIds) : '';
    if (cls && !classMap.has(cls)) { warnings.push(`${at}: class "${str(r.Class)}" was not found. Skipped.`); return; }
    const grade = Number(r.Grade) || gradeOfClass(cls) || null;
    if (!grade) { warnings.push(`${at}: write a class or a grade. Skipped.`); return; }
    const before = blocks.find((a) => a.TeacherCode === t && a.SubjectID === sub.SubjectID && Number(a.Grade) === grade && !a.Class && a.Group);
    const whole = sub.Mode === 'whole' || (!sub.Mode && (sub.WholeGrade || WHOLE_GRADE_SUBJECTS.includes(sub.Name)));
    const group = str(r.Group) ? normalizeGroupCode(sub.Name, r.Group) : cls ? '' : before ? before.Group : whole ? WHOLE_GRADE_GROUP : t.toUpperCase();
    const data = { TeacherCode: t, SubjectID: sub.SubjectID, Grade: grade, Class: cls, Group: group, Venue: '', Notes: '' };
    const same = blocks.find((a) => a.TeacherCode === t && a.SubjectID === sub.SubjectID && Number(a.Grade) === grade && (a.Class || '') === cls && (a.Group || '') === group);
    const id = same ? same.id : assignmentDocId(data);
    const prev = oldAssign.get(id) || {};
    data.Venue = str(r.Venue) || prev.Venue || ''; data.Notes = str(r.Notes) || prev.Notes || '';
    if (!cls && group !== WHOLE_GRADE_GROUP && !data.Venue) warnings.push(`${at}: a subject block needs a venue. Add it later in Subjects.`);
    if (!same) blocks.push({ ...data, id });
    addOp('teaching_assignments', id, data);
  });
  /** The saved block code for what is typed in a Student subjects cell: x, or the teacher of the block. */
  const blockOf = (sname, text, row) => {
    const sub = subjByName.get(sname), old = studentMapGet(str(row.StudentID));
    const grade = gradeOfClass(str(row.Class) ? normalizeClassId(row.Class, classIds) : old && old.Class);
    const cur = ((old && old.EnrolledSubjects) || {})[sname];
    const mine = blocks.filter((a) => sub && a.SubjectID === sub.SubjectID && Number(a.Grade) === Number(grade) && a.Group && a.Group !== WHOLE_GRADE_GROUP);
    if (/^(x|y|yes|1|true|\/|\u2713)$/i.test(text)) return cur || (mine.length === 1 && !blocks.some((a) => a.SubjectID === sub.SubjectID && a.Class && a.Class === (old && old.Class)) ? mine[0].Group : defaultGroupFor(sub || { Name: sname }));
    const t = resolveTeacherCode(text, staffList), hit = mine.find((a) => a.TeacherCode === t) || mine.find((a) => a.Group === normalizeGroupCode(sname, text));
    if (hit) return hit.Group;
    warnings.push(`Student subjects row ${row.Row}, ${sname}: "${text}" has no block in Grade ${grade || '?'}. Enrolled without a teacher.`);
    return cur || defaultGroupFor(sub || { Name: sname });
  };

  /* students */
  const seen = new Set();
  const studentPatches = new Map(); // id -> data
  const upsertStudent = (r, enrol, helper) => {   // helper: Name and Class are only there to read the sheet
    const sid = str(r.StudentID);
    if (!sid) return;
    const was = gone(existing.leavers, 'StudentID', sid);
    if (was) { warnings.push(`${was.Name} (${sid}) ${was.Status === 'graduated' ? 'has graduated' : 'has left the school'}, so the row was skipped. Bring them back in School year first.`); return; }
    if (!enrol) { if (seen.has(sid)) warnings.push(`Student ID ${sid} is in the file twice. The last row is used.`); seen.add(sid); }
    const patch = studentPatches.get(sid) || {};
    patch.StudentID = sid;
    if (str(r.Name) && !helper) patch.Name = str(r.Name);
    if (str(r.Gender)) patch.Gender = str(r.Gender).toUpperCase().startsWith('F') ? 'F' : 'M';
    const cRaw = helper ? '' : str(r.Class) || str(r.ClassID);
    if (cRaw) {
      const cid = normalizeClassId(cRaw, knownClassIds());
      patch.Class = cid;
      patch.Grade = gradeOfClass(cid);
      if (!classMap.has(cid)) {
        const g = gradeOfClass(cid);
        classMap.set(cid, { ClassID: cid, Grade: g, Section: sectionOfClass(cid), Stream: g <= 9 ? STREAM.LOWER : '', HomeroomTeacherCode: '', Capacity: null });
        addOp('classes', cid, classMap.get(cid));
        warnings.push(`Class ${cid} was not in the class list - created automatically.`);
      }
    }
    if (r.BirthDate !== undefined && r.BirthDate !== null && r.BirthDate !== '') patch.BirthDate = parseDateLoose(r.BirthDate);
    if (r.IntensiveEnglish !== undefined && r.IntensiveEnglish !== null && r.IntensiveEnglish !== '') patch.IntensiveEnglish = asBool(r.IntensiveEnglish);
    if (r.ApprovedException !== undefined && r.ApprovedException !== null && r.ApprovedException !== '') patch.ApprovedException = asBool(r.ApprovedException);
    if (r.SubjectOverrideNotes !== undefined && r.SubjectOverrideNotes !== null) patch.SubjectOverrideNotes = str(r.SubjectOverrideNotes);
    ['SportHouse', 'Club', 'Nationality'].forEach((k) => { if (str(r[k])) patch[k] = str(r[k]); });
    TEMPLATE[0].cols.map((c) => c[1]).filter((f) => f.startsWith('p:') && str(r[f])).forEach((f) => { patch.Props = { ...((studentMap.get(sid) || {}).Props || {}), ...(patch.Props || {}), [f.slice(2)]: str(r[f]) }; });
    if (getStreamNames().includes(normStream(str(r.Stream)))) patch.Stream = normStream(str(r.Stream));
    if (enrol) patch.EnrolledSubjects = enrol;
    else if (r.EnrolledSubjects) patch.EnrolledSubjects = enrolmentFromString(r.EnrolledSubjects);
    studentPatches.set(sid, patch);
  };
  parsed.students.forEach((r) => upsertStudent(r, null));
  for (const m of parsed.matrices) {
    m.rows.forEach((r) => {
      if (!m.template) { upsertStudent(r, matrixEnrolments(m, r)); return; }
      const got = matrixEnrolments(m, r, blockOf);
      if (!Object.keys(got).length) return;   // an empty row changes nothing
      const old = (studentMap.get(str(r.StudentID)) || {}).EnrolledSubjects || {};
      const others = Object.fromEntries(Object.entries(old).filter(([k]) => !m.subjectColumns.includes(k)));
      upsertStudent(r, { ...others, ...got }, true);
    });
  }

  for (const [sid, patch] of studentPatches) {
    const prev = studentMap.get(sid);
    if (!prev && (!patch.Name || !patch.Class)) { warnings.push(`Student ${sid} is new, but has no ${patch.Name ? 'class' : 'name'}. Skipped.`); continue; }
    const cls = classMap.get(patch.Class || (prev && prev.Class));
    const grade = patch.Grade ?? (prev && prev.Grade) ?? (cls && cls.Grade) ?? null;
    let data;
    if (prev) {
      data = { ...patch };
    } else {
      data = {
        Name: '', Gender: 'M', Class: '', Grade: grade, Stream: '', IntensiveEnglish: false, BirthDate: '',
        EnrolledSubjects: {}, SubjectOverrideNotes: '', ApprovedException: false, ...patch
      };
    }
    // stream follows the class
    if (grade >= 7 && grade <= 9) data.Stream = STREAM.LOWER;
    else if (!data.Stream && cls && cls.Stream && !(prev && prev.Stream)) data.Stream = cls.Stream;
    // drop enrolment entries for unknown subjects (keep them but warn)
    if (data.EnrolledSubjects) {
      for (const k of Object.keys(data.EnrolledSubjects)) {
        if (!subjectIdByName[k]) warnings.push(`Student ${sid}: unknown subject "${k}" kept as typed.`);
      }
    }
    addOp('students', sid, data);
  }

  /* venues */
  for (const r of parsed.venues) {
    const id = str(r.VenueID);
    if (!id) continue;
    const prev = existing.venues.find((v) => v.VenueID === id) || {};
    addOp('venues', id, { VenueID: id, Name: str(r.Name) || prev.Name || id, SeatingCapacity: Number(r.SeatingCapacity ?? r.Capacity ?? 0) || prev.SeatingCapacity || null });
  }

  /* exams */
  for (const r of parsed.exams) {
    const id = str(r.ExamID);
    if (!id) continue;
    let sid = str(r.SubjectID);
    if (!subjectIds.has(sid) && subjectIdByName[sid]) sid = subjectIdByName[sid];
    addOp('exam_timetable', id, {
      ExamID: id, SubjectID: sid, PaperName: str(r.PaperName), Grade: Number(r.Grade) || null,
      Date: parseDateLoose(r.Date), StartTime: str(r.StartTime), EndTime: str(r.EndTime), VenueID: str(r.VenueID),
      InvigilatorTeacherCodes: splitList(r.InvigilatorTeacherCodes), AssignedStudentIDs: splitList(r.AssignedStudentIDs), Notes: str(r.Notes),
      ...(existing.exams.some((x) => x.ExamID === id) ? {} : { MatchClasses: [], MatchGroups: [], AutoMatch: true })
    });
  }

  /* replace mode */
  if (options.replace) {
    const sets = {};
    ops.forEach((o) => (sets[o.col] ||= new Set()).add(o.id));
    // people are never deleted by an import: their attendance would go with them (use Leaving instead)
    const ex = { classes: existing.classes, subjects: existing.subjects,
      teaching_assignments: existing.assignments, venues: existing.venues, exam_timetable: existing.exams };
    const idOf = { classes: (d) => d.ClassID, subjects: (d) => d.SubjectID,
      teaching_assignments: (d) => d.id, venues: (d) => d.VenueID, exam_timetable: (d) => d.ExamID };
    for (const col of touched) {
      for (const d of ex[col] || []) {
        const id = docId(idOf[col](d));
        if (!sets[col].has(id)) deletes.push({ col, id });
      }
    }
  }

  /* what really changes: rows that are already saved like this are left out */
  const was = {
    staff: new Map(existing.staff.map((d) => [docId(d.TeacherCode), d])), students: new Map(existing.students.map((d) => [docId(d.StudentID), d])),
    classes: new Map(existing.classes.map((d) => [docId(d.ClassID), d])), subjects: new Map(existing.subjects.map((d) => [docId(d.SubjectID), d])),
    teaching_assignments: new Map(existing.assignments.map((d) => [docId(d.id), d])), venues: new Map(existing.venues.map((d) => [docId(d.VenueID), d])), exam_timetable: new Map(existing.exams.map((d) => [docId(d.ExamID), d]))
  };
  const merged = new Map();   // the last row about one record wins, field by field
  ops.forEach((o) => { const k = o.col + '|' + o.id; const m = merged.get(k); if (m) Object.assign(m.data, o.data); else merged.set(k, o); });
  const items = [];
  const summary = {};
  for (const o of merged.values()) {
    const old = was[o.col].get(o.id);
    const count = (summary[o.col] ||= { added: 0, changed: 0, same: 0 });
    const fields = old ? Object.keys(o.data).filter((k) => plain(o.data[k]) !== plain(old[k])) : [];
    if (old && !fields.length) { count.same++; continue; }
    if (old) count.changed++; else count.added++;
    items.push({ ...o, isNew: !old, fields, old: old || {} });
  }
  const deleteSummary = {};
  deletes.forEach((o) => { deleteSummary[o.col] = (deleteSummary[o.col] || 0) + 1; });
  return { ops: items, deletes, summary, deleteSummary, warnings: uniq(warnings), sheets: parsed.sheets };
}

/** Same value or not, whatever the order of the keys. Empty, missing and false count as the same. */
function plain(v) {
  if (v === null || v === undefined || v === '' || v === false) return '';
  if (Array.isArray(v)) return v.length ? JSON.stringify(v.map(plain)) : '';
  if (typeof v === 'object') { const e = Object.keys(v).sort().map((k) => [k, plain(v[k])]).filter(([, x]) => x !== ''); return e.length ? JSON.stringify(e) : ''; }
  return String(v);
}

/** Deterministic document ID for a teaching assignment (makes re-imports idempotent). */
export function assignmentDocId(a) {
  return `${a.TeacherCode}_${a.SubjectID}_${a.Grade || 'x'}_${a.Class || 'g'}_${a.Group || 'c'}`.replace(/[^A-Za-z0-9_\-']/g, '-');
}

function parseGroupsString(v) {
  const out = {};
  String(v || '').split(/[;|\n]/).forEach((part) => {
    const m = part.match(/^\s*([A-Za-z0-9]+)\s*[-:=]\s*(.+?)\s*$/);
    if (m) out[m[1].toUpperCase()] = m[2];
  });
  return out;
}
