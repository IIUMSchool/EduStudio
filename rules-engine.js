/* =====================================================================
   rules-engine.js
   Pure, DOM-free, database-free logic for the Edu Studio:
   curriculum rules, class-ID normalisation, enrolment validation,
   teacher resolution, workload, exam matching / conflict detection,
   and CSV helpers.  Safe to unit-test in Node.
   ===================================================================== */

/* ---------- Constants ---------- */

export const TEACHING_ROLES = ['TEACHER', 'TEACHER AL', 'COORDINATOR', 'HEAD OF IISM AL'];

export const STREAM = {
  LOWER: 'Lower',
  SCIENCE: 'Science',
  HUMANITIES: 'Humanities'
};
export const UPPER_STREAMS = [STREAM.SCIENCE, STREAM.HUMANITIES];

export const DEFAULT_CURRICULUM = {
  StreamGrades: [10, 11],
  Streams: [
    {
      name: 'Science',
      slots: [
        { id: 'language', label: 'Language', options: ['Arabic Foreign Language', 'Malay Non Native', 'French'] },
        { id: 'english', label: 'English', options: ['English First Language', 'English Second Language'] },
        { id: 'elective', label: 'Elective', options: ['Business Studies', 'Add Math', 'Art'] }
      ]
    },
    {
      name: 'Humanities',
      slots: [
        { id: 'language', label: 'Language', options: ['Arabic Foreign Language', 'Malay Non Native', 'French'] },
        { id: 'english', label: 'English', options: ['English First Language', 'English Second Language'] },
        { id: 'elective1', label: 'Elective Slot 1', options: ['Geography', 'Business Studies', 'Add Math', 'Art'] },
        { id: 'elective2', label: 'Elective Slot 2', options: ['History', 'Accounting'] }
      ]
    }
  ],
  LowerSlots: [
    { id: 'quran', label: 'Quran Track', options: ['Quran', "Iqra'", 'Tahfiz'] },
    { id: 'language', label: 'Language Track', options: ['Arabic Foreign Language', 'Malay Non Native', 'Malay Native', 'French'] },
    { id: 'english', label: 'English Track', options: ['English First Language', 'English Second Language'] }
  ]
};

const cloneJson = (v) => JSON.parse(JSON.stringify(v));
let CURRICULUM = cloneJson(DEFAULT_CURRICULUM);

function cleanSlots(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  return arr.map((sl, i) => {
    const label = String((sl && sl.label) || '').trim();
    const rawId = String((sl && sl.id) || '').trim() || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `slot_${i + 1}`;
    let id = rawId, k = 2;
    while (seen.has(id)) id = `${rawId}_${k++}`;
    seen.add(id);
    const options = uniq((Array.isArray(sl && sl.options) ? sl.options : []).map((o) => String(o || '').trim()).filter(Boolean));
    return { id, label: label || id, options };
  }).filter((sl) => sl.label);
}

/** Applies the admin's Stream / Curriculum setup (from settings row 'curriculum'). Falls back to built-in defaults when not set. */
export function setCurriculumConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') {
    CURRICULUM = cloneJson(DEFAULT_CURRICULUM);
    return;
  }
  const hasGrades = Array.isArray(cfg.StreamGrades);
  const StreamGrades = hasGrades
    ? uniq(cfg.StreamGrades.map(Number).filter((g) => g >= 7 && g <= 11)).sort((a, b) => a - b)
    : DEFAULT_CURRICULUM.StreamGrades.slice();
  const rawStreams = Array.isArray(cfg.Streams) && cfg.Streams.length ? cfg.Streams : DEFAULT_CURRICULUM.Streams;
  const seenNames = new Set();
  const Streams = rawStreams.map((st) => {
    const name = String((st && st.name) || '').trim();
    if (!name || seenNames.has(name.toLowerCase())) return null;
    seenNames.add(name.toLowerCase());
    return { name, slots: cleanSlots(st.slots) };
  }).filter(Boolean);
  const LowerSlots = Array.isArray(cfg.LowerSlots) ? cleanSlots(cfg.LowerSlots) : cloneJson(DEFAULT_CURRICULUM.LowerSlots);
  CURRICULUM = { StreamGrades, Streams: Streams.length ? Streams : cloneJson(DEFAULT_CURRICULUM.Streams), LowerSlots };
}

export const getCurriculumConfig = () => cloneJson(CURRICULUM);
export const getStreamGrades = () => CURRICULUM.StreamGrades.slice();
export const getStreams = () => CURRICULUM.Streams.map((s) => ({ name: s.name, slots: s.slots.map((sl) => ({ ...sl, options: sl.options.slice() })) }));
export const getStreamNames = () => CURRICULUM.Streams.map((s) => s.name);
export const isStreamedGrade = (grade) => CURRICULUM.StreamGrades.includes(Number(grade));

/** Maps any stored or typed stream label (including the older 'Humanities/Ghazali') to the current configured stream name. */
export function normStream(v) {
  const t = String(v || '').trim();
  if (!t) return '';
  if (/^lower$/i.test(t)) return STREAM.LOWER;
  const exact = CURRICULUM.Streams.find((s) => s.name.toLowerCase() === t.toLowerCase());
  if (exact) return exact.name;
  if (/humanit|ghazali/i.test(t)) {
    const h = CURRICULUM.Streams.find((s) => /humanit/i.test(s.name));
    if (h) return h.name;
    return STREAM.HUMANITIES;
  }
  if (/scien/i.test(t)) {
    const sc = CURRICULUM.Streams.find((s) => /scien/i.test(s.name));
    if (sc) return sc.name;
    return STREAM.SCIENCE;
  }
  return t;
}

/** The 27 subjects of the school sheet plus Physical Education (a whole-grade timetable subject), with their SubjectIDs. */
export const DEFAULT_SUBJECTS = [
  ['QUR', 'Quran'],
  ['IQR', "Iqra'"],
  ['THF', 'Tahfiz'],
  ['ISL', 'Islamic Studies'],
  ['IHS', 'Islamic History'],
  ['MAT', 'Mathematics'],
  ['SCI', 'Science'],
  ['ICT', 'ICT'],
  ['IEG', 'IE - Grammar'],
  ['IEL', 'IE - Listening'],
  ['IER', 'IE - Reading'],
  ['BIO', 'Biology'],
  ['CHE', 'Chemistry'],
  ['PHY', 'Physics'],
  ['EVM', 'Environmental Management'],
  ['GEO', 'Geography'],
  ['HIS', 'History'],
  ['ARA', 'Arabic Foreign Language'],
  ['MNN', 'Malay Non Native'],
  ['MNA', 'Malay Native'],
  ['FRE', 'French'],
  ['EFL', 'English First Language'],
  ['ESL', 'English Second Language'],
  ['BUS', 'Business Studies'],
  ['ACC', 'Accounting'],
  ['AMA', 'Add Math'],
  ['ART', 'Art'],
  ['PE', 'Physical Education']
];

/** Group code used by a "whole grade" assignment (for example PE: every class of the grade together). */
export const WHOLE_GRADE_GROUP = 'ALL';
export const WHOLE_GRADE_SUBJECTS = ['Physical Education'];

export const IE_SUBJECTS = ['IE - Grammar', 'IE - Listening', 'IE - Reading'];
export const IE_REMOVED = ['History', 'Arabic Foreign Language', 'Islamic History', 'English First Language', 'English Second Language'];

const LOWER_CORE = ['Islamic Studies', 'Islamic History', 'Mathematics', 'Science', 'ICT', 'Geography', 'History', 'Art'];
const UPPER_CORE_ALL = ['Quran', 'Islamic Studies', 'Mathematics', 'ICT'];
const LEGACY_STREAM_CORE = {
  Biology: 'Science',
  Chemistry: 'Science',
  Physics: 'Science',
  'Environmental Management': 'Humanities'
};

/* ---------- Small helpers ---------- */

/** Loose key: lower-case, alphanumerics only. */
export const loose = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Safe document ID. */
export const docId = (s) => String(s ?? '').trim().replace(/\//g, '_').replace(/^\.+$/, '_');

export const uniq = (arr) => [...new Set(arr)];

export const natCompare = (a, b) =>
  String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });

export function isTeachingRole(role) {
  return TEACHING_ROLES.includes(String(role || '').trim().toUpperCase());
}

/* ---------- Class-ID normalisation ---------- */

/**
 * Normalise any class label to the canonical ClassID used in the class list.
 * "10AG" -> "10G", "10 ag" -> "10G", "10-IK" -> "10IK".
 * `knownIds` (optional iterable) lets us pick whichever variant really exists.
 */
export function normalizeClassId(raw, knownIds) {
  let s = String(raw ?? '').toUpperCase().replace(/[\s\-_/.]/g, '');
  if (!s) return '';
  const known = knownIds ? new Set(knownIds) : null;
  if (known && known.has(s)) return s;
  const m = s.match(/^(\d{1,2})([A-Z]+)$/);
  if (!m) return s;
  const [, g, sec] = m;
  const variants = [s];
  if (sec.length > 1 && sec[0] === 'A') variants.push(g + sec.slice(1)); // 10AG -> 10G
  variants.push(g + 'A' + sec); // 10G -> 10AG (to match an "A"-style class list)
  if (known) {
    for (const v of variants) if (known.has(v)) return v;
  }
  // No class list to consult: canonical form drops the "Al-" A prefix on single-letter sections.
  if (/^A[A-Z]$/.test(sec)) return g + sec.slice(1);
  return s;
}

export function gradeOfClass(classId) {
  const m = String(classId ?? '').match(/^(\d{1,2})/);
  return m ? Number(m[1]) : null;
}

export function sectionOfClass(classId) {
  const m = String(classId ?? '').match(/^\d{1,2}(.*)$/);
  return m ? m[1] : '';
}

/* ---------- Group codes ---------- */

const QURAN_FAMILY = ['Quran'];

/** Normalise a group code: 1 -> "01"; for Quran 1 -> "Q1"; "q2" -> "Q2". */
export function normalizeGroupCode(subjectName, v) {
  if (v === null || v === undefined) return '';
  let s = String(v).trim();
  if (!s) return '';
  if (/^\d+(\.0+)?$/.test(s)) {
    const n = parseInt(s, 10);
    return QURAN_FAMILY.includes(subjectName) ? 'Q' + n : String(n).padStart(2, '0');
  }
  return s.toUpperCase();
}

/** Default group code used by auto-assign for a subject. */
export function defaultGroupFor(subject) {
  const keys = Object.keys((subject && subject.Groups) || {});
  if (keys.includes('01')) return '01';
  if (subject && QURAN_FAMILY.includes(subject.Name)) return keys.includes('Q1') ? 'Q1' : (keys[0] || 'Q1');
  return keys[0] || '01';
}

/* ---------- Curriculum requirements ---------- */

/**
 * Subject Setup is the single source of truth for which subjects exist, which grades/classes they are offered to,
 * and whether each subject is Core (all students), Core for a specific stream ('stream:<Name>'), Optional ('choice'), or Not offered ('none').
 * buildContext() populates these lookup tables from state.subjects and state.settings; requirementsFor() reads them directly.
 */
let SUBJECT_LIST = [];
let HAS_SUBJECT_LIST = false;
let SUBJ_NAME = {};
let SUBJ_BY_NAME = {};
const hasOwnList = (sub) => !!sub && Array.isArray(sub.OfferedGrades) && (sub.OfferedGrades.length > 0 || sub.OfferedSet === true);
const hasOwnGradeSetup = (sub, grade) => !!sub && sub.GradeSetup && typeof sub.GradeSetup === 'object' && Object.prototype.hasOwnProperty.call(sub.GradeSetup, String(grade));

/** The subject name for a SubjectID (the app shows names, never codes). */
export const nameOfSubject = (id) => SUBJ_NAME[id] || id || '';

export function setCoreOverrides(subjects, settings) {
  if (settings !== undefined) {
    const cur = Array.isArray(settings) ? settings.find((d) => d && d._id === 'curriculum') : settings;
    setCurriculumConfig(cur || null);
  }
  const list = Array.isArray(subjects) ? subjects : [];
  SUBJECT_LIST = list;
  HAS_SUBJECT_LIST = list.length > 0;
  SUBJ_NAME = {}; SUBJ_BY_NAME = {};
  list.forEach((s) => {
    SUBJ_NAME[s.SubjectID] = s.Name;
    SUBJ_BY_NAME[s.Name] = s;
  });
}

/** Legacy built-in state for a subject in a grade (used only for subjects that have not been saved with GradeSetup yet). */
export function baseCoreStateFor(sub, grade) {
  if (!sub) return 'none';
  grade = Number(grade);
  const name = sub.Name;
  if (!isStreamedGrade(grade)) {
    if (grade >= 7 && grade <= 9) {
      if (LOWER_CORE.includes(name)) return 'core';
      if (IE_SUBJECTS.includes(name)) return 'choice';
      if (CURRICULUM.LowerSlots.some((sl) => sl.options.includes(name))) return 'choice';
      if (WHOLE_GRADE_SUBJECTS.includes(name)) return 'choice';
      return 'none';
    }
    return 'none';
  }
  if (UPPER_CORE_ALL.includes(name)) return 'core';
  const legacyStream = LEGACY_STREAM_CORE[name];
  if (legacyStream) {
    const match = CURRICULUM.Streams.find((s) => s.name.toLowerCase() === legacyStream.toLowerCase());
    if (match) return `stream:${match.name}`;
  }
  if (CURRICULUM.Streams.some((st) => st.slots.some((sl) => sl.options.includes(name)))) return 'choice';
  if (WHOLE_GRADE_SUBJECTS.includes(name)) return 'choice';
  return 'none';
}

/**
 * The effective state of a subject in a grade:
 * 'none' (Not offered), 'core' (Core for all students), 'stream:<StreamName>' (Core for one stream), or 'choice' (Optional).
 * Uses the admin's GradeSetup directly when set; otherwise migrates cleanly from OfferedGrades / CoreOn / CoreOff + legacy defaults.
 */
export function subjectGradeState(sub, grade) {
  if (!sub) return 'none';
  grade = Number(grade);
  const gKey = String(grade);
  if (hasOwnGradeSetup(sub, grade)) {
    const v = String(sub.GradeSetup[gKey] || 'none');
    if (v === 'none' || v === 'core' || v === 'choice') return v;
    if (v.startsWith('stream:')) {
      const sName = normStream(v.slice(7));
      if (isStreamedGrade(grade) && CURRICULUM.Streams.some((s) => s.name === sName)) return `stream:${sName}`;
      return 'choice';
    }
    return 'choice';
  }
  // Legacy fallback for existing subjects not yet saved with GradeSetup
  const known = DEFAULT_SUBJECTS.some(([, n]) => n === sub.Name);
  const offered = hasOwnList(sub) ? sub.OfferedGrades.map(Number).includes(grade) : null;
  if (offered === false) return 'none';
  const coreOn = Array.isArray(sub.CoreOn) && sub.CoreOn.map(Number).includes(grade);
  const coreOff = Array.isArray(sub.CoreOff) && sub.CoreOff.map(Number).includes(grade);
  if (coreOn) return 'core';
  const base = baseCoreStateFor(sub, grade);
  if (coreOff) return offered === true || base !== 'none' ? 'choice' : 'none';
  if (base !== 'none') return base;
  if (offered === true) return 'choice';
  return known ? 'none' : 'choice';
}

/** The subject fields that record a table of grade states (explicit GradeSetup plus synced legacy fields). */
export function subjectFieldsFromStates(sub, states, grades = [7, 8, 9, 10, 11]) {
  const GradeSetup = {};
  const OfferedGrades = [];
  const CoreOn = [], CoreOff = [];
  grades.forEach((g) => {
    const want = states[g] || 'none';
    GradeSetup[String(g)] = want;
    if (want !== 'none') OfferedGrades.push(g);
    const base = baseCoreStateFor(sub, g);
    if (want === 'core' && base !== 'core') CoreOn.push(g);
    else if ((want === 'choice' || want === 'none') && (base === 'core' || base.startsWith('stream:'))) CoreOff.push(g);
  });
  return { GradeSetup, OfferedGrades, OfferedSet: true, CoreOn, CoreOff };
}

/** Human-readable label for a grade state value ('none' | 'core' | 'stream:<Name>' | 'choice'). */
export function gradeStateLabel(state) {
  if (state === 'none') return 'Not offered';
  if (state === 'core') return 'Core';
  if (state && state.startsWith('stream:')) return `Core (${state.slice(7)})`;
  return 'Optional';
}

/**
 * True when a subject can be taken by a student of this grade (and class).
 * Uses Subject Setup as the single source of truth. If a subject was deleted from Subject Setup, returns false.
 */
export function subjectOfferedIn(sub, grade, classId) {
  if (!sub) return !HAS_SUBJECT_LIST;
  grade = Number(grade);
  if (subjectGradeState(sub, grade) === 'none') return false;
  if (classId && Array.isArray(sub.OfferedClasses) && sub.OfferedClasses.length && !sub.OfferedClasses.includes(classId)) return false;
  return true;
}

/**
 * Return the requirement set for a student.
 * { mode: 'lower'|'stream'|'unassigned'|'none',
 *   stream: string, core: [subject...], slots: [{id,label,options:[...]}], standard: n, ie: bool }
 */
export function requirementsFor(grade, stream, ie = false, classId = '') {
  grade = Number(grade);
  if (!(grade >= 7 && grade <= 11)) {
    return { mode: 'none', stream: '', core: [], slots: [], standard: 0, ie: false };
  }
  const streamed = isStreamedGrade(grade);
  const normSt = streamed ? normStream(stream) : STREAM.LOWER;
  let streamObj = null;
  if (streamed) {
    streamObj = CURRICULUM.Streams.find((s) => s.name === normSt) || null;
    if (!streamObj) {
      return { mode: 'unassigned', stream: '', core: [], slots: [], standard: 0, ie: false };
    }
  }
  const useIE = !!ie && !streamed && grade >= 7 && grade <= 9;
  const order = DEFAULT_SUBJECTS.map(([, n]) => n);
  const sortNames = (arr) => arr.sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || natCompare(a, b);
  });

  let core = [];
  if (HAS_SUBJECT_LIST) {
    SUBJECT_LIST.forEach((sub) => {
      if (!subjectOfferedIn(sub, grade, classId)) return;
      const st = subjectGradeState(sub, grade);
      if (st === 'core' || (streamed && st === `stream:${streamObj.name}`)) {
        core.push(sub.Name);
      }
    });
  } else {
    // Fallback when rules-engine is called without a loaded subject list (e.g. standalone unit tests)
    if (!streamed) core = [...LOWER_CORE];
    else {
      core = [...UPPER_CORE_ALL];
      Object.entries(LEGACY_STREAM_CORE).forEach(([subName, stName]) => {
        if (stName.toLowerCase() === streamObj.name.toLowerCase()) core.push(subName);
      });
    }
  }

  let slots = (streamed ? streamObj.slots : CURRICULUM.LowerSlots).map((sl) => ({
    id: sl.id,
    label: sl.label,
    options: sl.options.slice()
  }));

  if (useIE) {
    core = core.filter((n) => !IE_REMOVED.includes(n));
    IE_SUBJECTS.forEach((n) => {
      if (core.includes(n)) return;
      if (!HAS_SUBJECT_LIST || (SUBJ_BY_NAME[n] && subjectOfferedIn(SUBJ_BY_NAME[n], grade, classId))) {
        core.push(n);
      }
    });
    slots = slots
      .filter((sl) => sl.id !== 'english')
      .map((sl) => ({ ...sl, options: sl.options.filter((o) => !IE_REMOVED.includes(o)) }));
  }

  core = sortNames(uniq(core));
  const coreSet = new Set(core);
  slots = slots
    .map((sl) => ({
      ...sl,
      options: sl.options.filter((o) => {
        if (coreSet.has(o)) return false;
        if (HAS_SUBJECT_LIST) return !!SUBJ_BY_NAME[o] && subjectOfferedIn(SUBJ_BY_NAME[o], grade, classId);
        return true;
      })
    }))
    .filter((sl) => sl.options.length > 0);

  const mode = !streamed ? 'lower' : (streamObj.name === STREAM.SCIENCE ? 'science' : streamObj.name === STREAM.HUMANITIES ? 'humanities' : 'stream');
  return { mode, stream: streamed ? streamObj.name : STREAM.LOWER, core, slots, standard: core.length + slots.length, ie: useIE };
}

/**
 * Subjects the school offers to a grade, derived directly from Subject Setup (or defaults if no subject list is loaded).
 * Returns subject NAMES in the school's standard order.
 */
export function subjectsOfferedToGrade(grade) {
  grade = Number(grade);
  const order = DEFAULT_SUBJECTS.map(([, n]) => n);
  const sortNames = (arr) => arr.sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || natCompare(a, b);
  });
  if (HAS_SUBJECT_LIST) {
    return sortNames(SUBJECT_LIST.filter((sub) => subjectOfferedIn(sub, grade)).map((sub) => sub.Name));
  }
  const names = new Set();
  const take = (req) => { req.core.forEach((n) => names.add(n)); req.slots.forEach((sl) => sl.options.forEach((n) => names.add(n))); };
  if (!isStreamedGrade(grade)) {
    take(requirementsFor(grade, STREAM.LOWER, false));
    IE_SUBJECTS.forEach((n) => names.add(n));
  } else {
    CURRICULUM.Streams.forEach((st) => take(requirementsFor(grade, st.name)));
  }
  return sortNames([...names]);
}

/* ---------- Exam papers (different for every grade) ---------- */

/** Subjects that have no exam paper at all. */
export const NO_PAPER_SUBJECTS = ['Quran', "Iqra'", 'Tahfiz', 'Physical Education', 'PE'];
export const hasNoPaper = (sub) => !!sub && NO_PAPER_SUBJECTS.some((n) => loose(n) === loose(sub.Name));

/**
 * Exam papers of a subject in one grade.
 *  - Quran, Iqra' and Tahfiz: none (unless a paper was added on purpose).
 *  - Default: ONE paper, chosen automatically.
 *  - Extra papers are stored per grade in subject.ExamPapersByGrade = { "10": ["Paper 1", "Paper 2"] }.
 *  - Older data: a flat ExamPapers list with several papers is read as the Grade 10-11 papers.
 */
export function papersFor(sub, grade) {
  if (!sub) return [];
  const by = sub.ExamPapersByGrade || {};
  const own = by[String(Number(grade))];
  if (Array.isArray(own)) return own.filter(Boolean); // an empty list on purpose = no exam paper
  if (hasNoPaper(sub)) return [];
  const legacy = (sub.ExamPapers || []).filter(Boolean);
  if (legacy.length > 1 && Number(grade) >= 10) return legacy;
  return ['Paper 1'];
}

/* ---------- How a subject is taught: whole class, subject block, or whole grade ---------- */

export const SUBJECT_MODES = [['class', 'Whole class'], ['block', 'Subject block'], ['whole', 'Whole grade']];
/** Built-in default for one grade: whole grade (PE), subject block (a track or elective choice, Intensive English), else whole class. */
export function autoModeFor(sub, grade) {
  if (!sub) return 'class';
  if (sub.WholeGrade === true || WHOLE_GRADE_SUBJECTS.includes(sub.Name)) return 'whole';
  if (IE_SUBJECTS.includes(sub.Name)) return 'block';
  grade = Number(grade);
  const streams = isStreamedGrade(grade) ? getStreamNames() : [STREAM.LOWER];
  return streams.some((st) => requirementsFor(grade, st, false).slots.some((sl) => sl.options.includes(sub.Name))) ? 'block' : 'class';
}
/** The way a subject is taught in a grade: the admin's choice when there is one, otherwise the automatic default. */
export function subjectModeFor(sub, grade) {
  if (!sub) return 'class';
  if (sub.Mode === 'class' || sub.Mode === 'block' || sub.Mode === 'whole') return sub.Mode;
  return autoModeFor(sub, grade);
}
/** Where a subject stands in a grade: 'none', 'core', 'stream:<Name>', or 'choice'. */
export function coreStateFor(sub, grade) {
  return subjectGradeState(sub, grade);
}

/** Effective stream of a student (student's own value, else class value, else Lower for non-streamed grades). */
export function effectiveStream(student, classDoc) {
  const g = Number(student.Grade ?? gradeOfClass(student.Class));
  if (!isStreamedGrade(g)) return STREAM.LOWER;
  return normStream(student.Stream || (classDoc && classDoc.Stream) || '');
}

/**
 * Evaluate a student's enrolment against the curriculum rules.
 * Returns { req, enrolled[], count, missing[], extras[], hasException,
 *           hasNotes, issues: {missing, extra, exception, noStream, ieConflict} }
 */
export function evaluateStudent(student, classDoc) {
  const grade = Number(student.Grade ?? gradeOfClass(student.Class));
  const stream = effectiveStream(student, classDoc);
  const ie = !!student.IntensiveEnglish && !isStreamedGrade(grade) && grade >= 7 && grade <= 9;
  const req = requirementsFor(grade, stream, ie, student.Class || '');
  const enrolledMap = student.EnrolledSubjects || {};
  const enrolled = Object.keys(enrolledMap);
  const has = (s) => Object.prototype.hasOwnProperty.call(enrolledMap, s);
  const used = new Set();
  const missing = [];

  for (const c of req.core) {
    if (has(c)) used.add(c);
    else missing.push({ type: 'core', label: c, options: [c] });
  }
  for (const slot of req.slots) {
    const hits = slot.options.filter(has);
    if (hits.length) used.add(hits[0]);
    else missing.push({ type: 'slot', label: slot.label, options: slot.options });
  }
  const live = !(req.mode === 'unassigned' || req.mode === 'none');
  // subjects taken although they are not offered to this grade or class (or deleted from Subject setup)
  const notOffered = enrolled.filter((n) => !subjectOfferedIn(SUBJ_BY_NAME[n], grade, student.Class || ''));
  const extras = live ? enrolled.filter((s) => !used.has(s) && !notOffered.includes(s)) : [];
  const ieConflicts = ie ? enrolled.filter((s) => IE_REMOVED.includes(s)) : [];
  // Intensive English subjects taken by a student who is not in Intensive English (Grades 7-9)
  const notIE = !ie && !isStreamedGrade(grade) && grade >= 7 && grade <= 9 ? enrolled.filter((s) => IE_SUBJECTS.includes(s)) : [];
  const hasException = student.ApprovedException === true;
  const hasNotes = !!String(student.SubjectOverrideNotes || '').trim();
  const noStream = req.mode === 'unassigned';
  const missingFlag = !hasException && missing.length > 0 && !noStream;

  return {
    req,
    enrolled,
    count: enrolled.length,
    missing,
    extras,
    notOffered,
    notIE,
    ieConflicts,
    hasException,
    hasNotes,
    issues: {
      missing: missingFlag,
      extra: extras.length > 0,
      exception: hasException || hasNotes,
      noStream,
      ieConflict: ieConflicts.length > 0 || notIE.length > 0,
      notOffered: notOffered.length > 0
    }
  };
}

/** Human readable label of a missing item. */
export function missingLabel(m) {
  return m.type === 'core' ? `Core: ${m.label}` : `${m.label} (pick 1)`;
}

/**
 * Compute the enrolment map after applying auto-assign rules to one student
 * (core subjects + Intensive English exception). Never touches choice slots.
 * Returns { enrolled, added[], removed[] }.
 */
export function autoAssignEnrolment(student, classDoc, subjectByName, blockCodeFor) {
  const grade = Number(student.Grade ?? gradeOfClass(student.Class));
  const stream = effectiveStream(student, classDoc);
  const ie = !!student.IntensiveEnglish && !isStreamedGrade(grade) && grade >= 7 && grade <= 9;
  const req = requirementsFor(grade, stream, ie, student.Class || '');
  const enrolled = { ...(student.EnrolledSubjects || {}) };
  const added = [];
  const removed = [];
  if (ie) {
    for (const s of IE_REMOVED) {
      if (enrolled[s] !== undefined) { delete enrolled[s]; removed.push(s); }
    }
  } else if (!isStreamedGrade(grade) && grade >= 7 && grade <= 9) {
    // not in Intensive English: the Intensive English subjects do not belong to this student
    for (const s of IE_SUBJECTS) {
      if (enrolled[s] !== undefined) { delete enrolled[s]; removed.push(s); }
    }
  }
  // subjects that are not offered to this grade or class (or deleted from Subject setup) are taken off
  for (const n of Object.keys(enrolled)) {
    if (!subjectOfferedIn(SUBJ_BY_NAME[n], grade, student.Class || '')) { delete enrolled[n]; removed.push(n); }
  }
  for (const c of req.core) {
    if (enrolled[c] === undefined) {
      const sub = subjectByName && subjectByName[c] ? subjectByName[c] : { Name: c };
      const own = blockCodeFor ? blockCodeFor(c, grade, student) : '';
      enrolled[c] = own || defaultGroupFor(sub);
      added.push(c);
    }
  }
  return { enrolled, added, removed, req };
}

/* ---------- Derived context ---------- */

/**
 * Build lookup tables used by many views.
 * state = { staff, students, classes, subjects, assignments, venues, exams, settings }
 */
export function buildContext(state) {
  setCoreOverrides(state.subjects, state.settings);
  const staffByCode = {};
  state.staff.forEach((s) => { staffByCode[s.TeacherCode] = s; });
  const classById = {};
  state.classes.forEach((c) => { classById[c.ClassID] = c; });
  const subjectById = {};
  const subjectByName = {};
  state.subjects.forEach((s) => { subjectById[s.SubjectID] = s; subjectByName[s.Name] = s; });
  const studentById = {};
  state.students.forEach((s) => { studentById[s.StudentID] = s; });
  const studentsByClass0 = {};
  state.students.forEach((s) => { (studentsByClass0[s.Class] ||= []).push(s); });
  // Every class is also a venue. Its default capacity is the number of students in the class.
  // A venue saved with the same ID (to override the capacity or name) wins.
  const venueById = {};
  state.classes.forEach((cl) => {
    const n = (studentsByClass0[cl.ClassID] || []).length;
    venueById[cl.ClassID] = { VenueID: cl.ClassID, Name: `Class ${cl.ClassID}`, SeatingCapacity: n || Number(cl.Capacity) || 0, IsClass: true, Virtual: true };
  });
  state.venues.forEach((v) => { venueById[v.VenueID] = { ...v, IsClass: !!(classById[v.VenueID]), Virtual: false }; });
  const examById = {};
  state.exams.forEach((e) => { examById[e.ExamID] = e; });

  const evals = {};
  state.students.forEach((s) => { evals[s.StudentID] = evaluateStudent(s, classById[s.Class]); });

  // index assignments
  const groupAssign = {};  // `${sid}|${grade}|${group}` -> [assign]
  const classAssign = {};  // `${sid}|${class}` -> [assign]
  state.assignments.forEach((a) => {
    const cls = normalizeClassId(a.Class, Object.keys(classById));
    if (a.Group) {
      const k = `${a.SubjectID}|${Number(a.Grade)}|${a.Group}`;
      (groupAssign[k] ||= []).push(a);
    }
    if (cls) {
      const k = `${a.SubjectID}|${cls}`;
      (classAssign[k] ||= []).push(a);
    }
  });

  const ctx = {
    state, staffByCode, classById, subjectById, subjectByName, studentById, venueById, examById, evals,
    groupAssign, classAssign
  };
  ctx.studentsByClass = studentsByClass0;
  ctx.allVenues = Object.values(venueById).sort((a, b) => natCompare(a.IsClass ? 'zz' + a.VenueID : a.Name || a.VenueID, b.IsClass ? 'zz' + b.VenueID : b.Name || b.VenueID));
  return ctx;
}

/** TeacherCodes teaching `subjectName` (group `group`) to this student. */
export function teachersFor(ctx, student, subjectName, group) {
  const subj = ctx.subjectByName[subjectName];
  if (!subj) return [];
  const out = [];
  const grade = Number(student.Grade ?? gradeOfClass(student.Class));
  // A whole-class assignment is the default and always wins. Group teachers only apply
  // to students whose class has no whole-class assignment for this subject.
  const ca = (ctx.classAssign[`${subj.SubjectID}|${student.Class}`] || []).filter((a) => !a.Group);
  if (ca.length) return uniq(ca.map((a) => a.TeacherCode).filter(Boolean));
  const ga = ctx.groupAssign[`${subj.SubjectID}|${grade}|${group}`];
  if (ga && ga.length) ga.forEach((a) => out.push(a.TeacherCode));
  else if (subj.Groups && subj.Groups[group]) out.push(subj.Groups[group]);
  return uniq(out.filter(Boolean));
}

/**
 * Workload per TeacherCode: unique students, subject/group units, classes.
 * Returns { [code]: { students:Set, units:Map(key->{label,count,students:Set}), classes:Set, subjects:Set } }
 */
export function computeWorkload(ctx) {
  const W = {};
  const get = (c) => (W[c] ||= { students: new Set(), units: new Map(), classes: new Set(), subjects: new Set() });
  const unit = (code, key, label, subject) => {
    const w = get(code);
    if (!w.units.has(key)) w.units.set(key, { label, students: new Set(), subject });
    w.subjects.add(subject);
    return w.units.get(key);
  };

  // 1) Real enrolments
  for (const st of ctx.state.students) {
    const map = st.EnrolledSubjects || {};
    for (const [sname, group] of Object.entries(map)) {
      const subj = ctx.subjectByName[sname];
      if (!subj) continue;
      const teachers = teachersFor(ctx, st, sname, group);
      const viaClass = (ctx.classAssign[`${subj.SubjectID}|${st.Class}`] || []).some((a) => !a.Group);
      for (const t of teachers) {
        const w = get(t);
        const u = viaClass
          ? unit(t, `${subj.SubjectID}|C${st.Class}`, `${sname} - class ${st.Class}`, sname)
          : unit(t, `${subj.SubjectID}|G${st.Grade}|${group}`, `${sname} - G${st.Grade} block ${group}`, sname);
        u.students.add(st.StudentID);
        w.students.add(st.StudentID);
        w.classes.add(st.Class);
      }
    }
  }
  // 2) Declared assignments (even if no students yet)
  for (const a of ctx.state.assignments) {
    const subj = ctx.subjectById[a.SubjectID];
    if (!subj || !a.TeacherCode) continue;
    const cls = normalizeClassId(a.Class, Object.keys(ctx.classById));
    const label = a.Group
      ? `${subj.Name} - G${a.Grade} block ${a.Group}`
      : `${subj.Name} - class ${cls}`;
    const key = a.Group ? `${subj.SubjectID}|G${a.Grade}|${a.Group}` : `${subj.SubjectID}|C${cls}`;
    const w = get(a.TeacherCode);
    unit(a.TeacherCode, key, label, subj.Name);
    if (cls) w.classes.add(cls);
  }
  // 3) Mapped groups with no enrolments yet
  const liveGroups = new Set();
  for (const st of ctx.state.students) {
    for (const [sname, group] of Object.entries(st.EnrolledSubjects || {})) { const sb = ctx.subjectByName[sname]; if (sb) liveGroups.add(`${sb.SubjectID}|${group}`); }
  }
  for (const subj of ctx.state.subjects) {
    // a subject taught class by class has no groups: its old group-to-teacher map is only a fallback for students
    if (ctx.state.assignments.some((a) => a.SubjectID === subj.SubjectID && a.Class && !a.Group)) continue;
    for (const [group, t] of Object.entries(subj.Groups || {})) {
      if (!t || liveGroups.has(`${subj.SubjectID}|${group}`)) continue;
      const w = get(t);
      const exists = [...w.units.keys()].some((k) => k.startsWith(subj.SubjectID + '|') && k.endsWith('|' + group));
      if (!exists) unit(t, `${subj.SubjectID}|*|${group}`, `${subj.Name} - block ${group}`, subj.Name);
    }
  }
  // 4) Whole-class assignments count the class's enrolled students
  for (const a of ctx.state.assignments) {
    if (a.Group) continue;
    const subj = ctx.subjectById[a.SubjectID];
    if (!subj) continue;
    const cls = normalizeClassId(a.Class, Object.keys(ctx.classById));
    const w = get(a.TeacherCode);
    const u = w.units.get(`${subj.SubjectID}|C${cls}`);
    for (const st of ctx.studentsByClass[cls] || []) {
      if (st.EnrolledSubjects && st.EnrolledSubjects[subj.Name] !== undefined) {
        w.students.add(st.StudentID);
        if (u) u.students.add(st.StudentID);
      }
    }
    // A class unit already covered by a group unit of the same subject (same teacher) is not counted twice.
    if (u) {
      const ukey = `${subj.SubjectID}|C${cls}`;
      const covered = u.students.size > 0 && [...w.units.entries()].some(([k, x]) => k !== ukey && k.startsWith(subj.SubjectID + '|G') && [...u.students].every((id) => x.students.has(id)));
      if (covered) w.units.delete(ukey);
    }
  }
  return W;
}

/** Student IDs of a "list" definition used by the comparison tool and exports. */
export function studentsInList(ctx, def) {
  const st = ctx.state.students;
  const out = [];
  switch (def.kind) {
    case 'teacher':
      for (const s of st) {
        for (const [sn, g] of Object.entries(s.EnrolledSubjects || {})) {
          if (teachersFor(ctx, s, sn, g).includes(def.value)) { out.push(s.StudentID); break; }
        }
      }
      // whole-class assignments with no recorded enrolments are not counted
      break;
    case 'subject':
      for (const s of st) if (s.EnrolledSubjects && s.EnrolledSubjects[def.value] !== undefined) out.push(s.StudentID);
      break;
    case 'group': {
      const [sn, g] = def.value.split('||');
      for (const s of st) if (s.EnrolledSubjects && s.EnrolledSubjects[sn] === g) out.push(s.StudentID);
      break;
    }
    case 'class':
      for (const s of st) if (s.Class === def.value) out.push(s.StudentID);
      break;
    default: break;
  }
  return out;
}

/* ---------- Exams ---------- */

export const toMin = (hhmm) => {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

export function examsOverlap(a, b) {
  if (!a.Date || a.Date !== b.Date) return false;
  const as = toMin(a.StartTime), ae = toMin(a.EndTime), bs = toMin(b.StartTime), be = toMin(b.EndTime);
  if ([as, ae, bs, be].some(Number.isNaN)) return false;
  return as < be && bs < ae;
}

/** Students that should sit this exam, from live enrolments. */
export function matchStudentsForExam(exam, ctx) {
  const subj = ctx.subjectById[exam.SubjectID];
  if (!subj) return [];
  const classes = (exam.MatchClasses || []).map((c) => normalizeClassId(c, Object.keys(ctx.classById)));
  const groups = exam.MatchGroups || [];
  const out = [];
  for (const s of ctx.state.students) {
    if (exam.Grade && Number(s.Grade) !== Number(exam.Grade)) continue;
    const g = s.EnrolledSubjects ? s.EnrolledSubjects[subj.Name] : undefined;
    if (g === undefined) continue;
    if (classes.length && !classes.includes(s.Class)) continue;
    if (groups.length && !groups.includes(g)) continue;
    out.push(s.StudentID);
  }
  return out.sort(natCompare);
}

/* ---------- Exam venues: class rooms for whole-class subjects, up to 3 venues for a subject block ---------- */

export const MAX_EXAM_VENUES = 3;

/**
 * The venues of an exam, in order.
 *  - VenueMode 'class' (whole-class subject): every class sits in its own class room, taken from the students of the exam.
 *  - Otherwise: the chosen venues (VenueIDs, or the one older VenueID).
 */
export function examVenueIds(exam, ctx) {
  if (!exam) return [];
  if (exam.VenueMode === 'class' && ctx) {
    const set = new Set();
    (exam.AssignedStudentIDs || []).forEach((id) => { const st = ctx.studentById[id]; if (st && st.Class) set.add(st.Class); });
    const list = [...set].sort(natCompare);
    if (list.length) return list;
    return uniq((exam.MatchClasses || []).filter(Boolean)).sort(natCompare);
  }
  const ids = Array.isArray(exam.VenueIDs) && exam.VenueIDs.length ? exam.VenueIDs : [exam.VenueID];
  return uniq(ids.filter(Boolean)).slice(0, MAX_EXAM_VENUES);
}

/**
 * Where every student of an exam sits.
 * Class rooms: each student sits in the room of their own class.
 * Several chosen venues: students (class, then name) fill the first venue up to its seats, then the next; the last venue takes the rest.
 * Returns { ids: [venueId], of: {studentId: venueId}, count: {venueId: n} }.
 */
export function examSeating(exam, ctx) {
  const ids = examVenueIds(exam, ctx);
  const of = {}, count = {};
  ids.forEach((v) => { count[v] = 0; });
  if (!ids.length) return { ids, of, count };
  const list = (exam.AssignedStudentIDs || []).slice();
  if (exam.VenueMode === 'class') {
    list.forEach((id) => { const st = ctx.studentById[id]; const v = st && ids.includes(st.Class) ? st.Class : ids[0]; of[id] = v; count[v]++; });
    return { ids, of, count };
  }
  if (ids.length === 1) { list.forEach((id) => { of[id] = ids[0]; }); count[ids[0]] = list.length; return { ids, of, count }; }
  const ordered = list.sort((a, b) => {
    const x = ctx.studentById[a] || {}, y = ctx.studentById[b] || {};
    return natCompare(x.Class, y.Class) || natCompare(x.Name, y.Name) || natCompare(a, b);
  });
  let k = 0;
  ordered.forEach((id) => {
    while (k < ids.length - 1) {
      const cap = Number((ctx.venueById[ids[k]] || {}).SeatingCapacity) || 0;
      if (cap && count[ids[k]] >= cap) k++; else break;
    }
    of[id] = ids[k]; count[ids[k]]++;
  });
  return { ids, of, count };
}

/** The venue of one student in an exam ('' when none). */
export const examVenueOf = (exam, ctx, studentId) => examSeating(exam, ctx).of[studentId] || '';

/** Venue names of an exam as text, for lists and print-outs. */
export function examVenueText(exam, ctx) {
  return examVenueIds(exam, ctx).map((v) => (ctx.venueById[v] || {}).Name || v).join(', ');
}

/**
 * Detect scheduling problems.
 * Returns { byExam: {ExamID: [{type, severity, text}]}, all: [...] }
 */
export function findExamConflicts(ctx) {
  const exams = ctx.state.exams;
  const byExam = {};
  const all = [];
  const push = (exam, item) => {
    (byExam[exam.ExamID] ||= []).push(item);
    all.push({ ...item, examId: exam.ExamID });
  };
  const label = (e) => `${(ctx.subjectById[e.SubjectID] || {}).Name || e.SubjectID} ${e.PaperName || ''}`.trim();

  // capacity (single exam): every venue, each with the students who sit there
  const seat = {};
  for (const e of exams) {
    const sm = examSeating(e, ctx);
    seat[e.ExamID] = sm;
    if (!sm.ids.length) push(e, { type: 'venue', severity: 'warn', text: 'No venue selected.' });
    sm.ids.forEach((vid) => {
      const v = ctx.venueById[vid];
      const n = sm.count[vid] || 0;
      if (!v) push(e, { type: 'venue', severity: 'warn', text: `Venue ${vid} not found.` });
      else if (Number(v.SeatingCapacity) && n > Number(v.SeatingCapacity)) {
        push(e, { type: 'capacity', severity: 'error', text: `${n} students exceed ${v.Name} capacity (${v.SeatingCapacity}).` });
      }
    });
    if (toMin(e.EndTime) <= toMin(e.StartTime)) push(e, { type: 'time', severity: 'error', text: 'End time must be after start time.' });
    if (!(e.InvigilatorTeacherCodes || []).length) push(e, { type: 'invigilator', severity: 'info', text: 'No invigilator assigned.' });
  }

  // pairwise
  for (let i = 0; i < exams.length; i++) {
    for (let j = i + 1; j < exams.length; j++) {
      const a = exams[i], b = exams[j];
      if (!examsOverlap(a, b)) continue;
      // invigilators
      const shared = (a.InvigilatorTeacherCodes || []).filter((c) => (b.InvigilatorTeacherCodes || []).includes(c));
      for (const code of shared) {
        push(a, { type: 'invigilator', severity: 'error', text: `Invigilator ${code} also invigilates ${label(b)} (G${b.Grade}) at the same time.` });
        push(b, { type: 'invigilator', severity: 'error', text: `Invigilator ${code} also invigilates ${label(a)} (G${a.Grade}) at the same time.` });
      }
      // students
      const setA = new Set(a.AssignedStudentIDs || []);
      const both = (b.AssignedStudentIDs || []).filter((id) => setA.has(id));
      if (both.length) {
        const names = both.slice(0, 3).map((id) => (ctx.studentById[id] || {}).Name || id).join(', ');
        const more = both.length > 3 ? ` +${both.length - 3} more` : '';
        push(a, { type: 'student', severity: 'error', text: `${both.length} student(s) also sit ${label(b)} at the same time (${names}${more}).` });
        push(b, { type: 'student', severity: 'error', text: `${both.length} student(s) also sit ${label(a)} at the same time (${names}${more}).` });
      }
      // venue sharing: any venue both exams use at the same time
      const sa = seat[a.ExamID], sb = seat[b.ExamID];
      for (const vid of sa.ids.filter((x) => sb.ids.includes(x))) {
        const v = ctx.venueById[vid];
        const load = (sa.count[vid] || 0) + (sb.count[vid] || 0);
        const cap = v ? Number(v.SeatingCapacity) : 0;
        const over = cap && load > cap;
        const nm = v ? v.Name : vid;
        push(a, { type: 'venue', severity: over ? 'error' : 'warn', text: `Venue ${nm} shared with ${label(b)} - combined ${load}${cap ? ' / ' + cap : ''} seats.` });
        push(b, { type: 'venue', severity: over ? 'error' : 'warn', text: `Venue ${nm} shared with ${label(a)} - combined ${load}${cap ? ' / ' + cap : ''} seats.` });
      }
    }
  }
  return { byExam, all };
}

/** Conflicts for a draft exam (not yet saved), compared against saved exams. */
export function conflictsForDraft(ctx, draft) {
  const fake = { ...ctx, state: { ...ctx.state, exams: [...ctx.state.exams.filter((e) => e.ExamID !== draft.ExamID), draft] } };
  const r = findExamConflicts(fake);
  return r.byExam[draft.ExamID] || [];
}

/** Exams where a given student is seated. */
export function examsForStudent(ctx, studentId) {
  return ctx.state.exams
    .filter((e) => (e.AssignedStudentIDs || []).includes(studentId))
    .sort(compareExams);
}

export function examsForInvigilator(ctx, code) {
  return ctx.state.exams
    .filter((e) => (e.InvigilatorTeacherCodes || []).includes(code))
    .sort(compareExams);
}

export function compareExams(a, b) {
  return natCompare(a.Date, b.Date) || natCompare(a.StartTime, b.StartTime) || natCompare(a.SubjectID, b.SubjectID);
}

/* ---------- Dates ---------- */

export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtBirth(iso) {
  if (!iso) return '';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m && Number(m[1]) === 0) return '';
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso;
}

/** Parse many date shapes to ISO yyyy-mm-dd ("" if unparsable). */
export function parseDateLoose(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = Math.round((v - 25569) * 86400 * 1000);
    return new Date(ms).toISOString().slice(0, 10);
  }
  if (v instanceof Date) {
    const y = v.getFullYear(), m = String(v.getMonth() + 1).padStart(2, '0'), d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m && Number(m[1]) === 0) return '';
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m && Number(m[3]) === 0) return '';
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}

/* ---------- CSV ---------- */

export function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** rows: array of arrays or array of objects (with headers). */
export function toCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const r of rows) {
    const arr = Array.isArray(r) ? r : headers.map((h) => r[h]);
    lines.push(arr.map(csvEscape).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

/** "Islamic Studies:01; Quran:Q1" <-> { "Islamic Studies": "01", Quran: "Q1" } */
export function enrolmentToString(map) {
  return Object.entries(map || {}).map(([k, v]) => `${k}:${v}`).join('; ');
}

export function enrolmentFromString(s) {
  const out = {};
  const str = String(s || '').trim();
  if (!str) return out;
  if (str.startsWith('{')) {
    try { return JSON.parse(str); } catch (e) { /* fall through */ }
  }
  for (const part of str.split(/[;|]/)) {
    const i = part.lastIndexOf(':');
    if (i < 1) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/* =====================================================================
   Teaching timetable (periods x days), modelled on the school's aSc
   teacher timetables: periods 0-9, Monday to Friday.
   ===================================================================== */

export const TT_DAYS = [
  { id: 'Mo', name: 'Monday' }, { id: 'Tu', name: 'Tuesday' }, { id: 'We', name: 'Wednesday' },
  { id: 'Th', name: 'Thursday' }, { id: 'Fr', name: 'Friday' }
];

/** Monday to Thursday period times. (student.js keeps a copy of both lists: change them together.) */
const TT_BASE = [
  ['08:30', '08:45'], ['08:45', '09:45'], ['09:45', '10:45'], ['10:45', '11:15'], ['11:15', '12:15'],
  ['12:15', '13:15'], ['13:15', '14:15'], ['14:15', '15:15'], ['15:15', '16:15'], ['16:15', '16:30']
];
/** Friday is a short day with 30-minute periods. */
const TT_FRIDAY = [
  ['08:30', '08:45'], ['09:15', '09:45'], ['09:45', '10:15'], ['10:15', '10:45'], ['10:45', '11:15'],
  ['11:15', '11:45'], ['11:45', '12:15'], ['12:15', '12:45'], null, null
];
export const TT_PERIOD_NUMBERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/**
 * Time, length and kind of one period on one day.
 * kind: 'lesson' (can be filled) | 'break' (Mon-Thu period 3, Fri period 4) | 'none' (no school, Friday 8-9)
 */
export function periodInfo(day, n) {
  const fri = day === 'Fr';
  const t = (fri ? TT_FRIDAY : TT_BASE)[n];
  if (!t) return { start: '', end: '', mins: 0, kind: 'none' };
  const mins = toMin(t[1]) - toMin(t[0]);
  const isBreak = fri ? n === 4 : n === 3;
  return { start: t[0], end: t[1], mins, kind: isBreak ? 'break' : 'lesson' };
}

export const slotDocId = (teacher, day, period) => docId(`${teacher}__${day}${period}`);

/** Stable key of a teaching assignment (the same value as its document id). */
export function entryFromAssignment(a, classIds) {
  const cls = a.Class ? normalizeClassId(a.Class, classIds) : '';
  return {
    AssignmentId: a.id || '', SubjectID: a.SubjectID, Grade: Number(a.Grade) || gradeOfClass(cls) || null,
    Class: cls, Group: a.Group || '', Venue: a.Venue || (cls || '')
  };
}

/** Short text for a timetable entry, e.g. "Islamic Studies - 10G" or "Mathematics - Gr 9 blk 01". */
export function entryLabel(e) {
  const who = e.Class ? e.Class : e.Group === WHOLE_GRADE_GROUP ? `Gr ${e.Grade || '?'} (all)` : `Gr ${e.Grade || '?'}${e.Group ? ' blk ' + e.Group : ''}`;
  return `${nameOfSubject(e.SubjectID)} - ${who}`;
}

/** Map `${Day}${Period}` -> slot doc for one teacher. */
export function slotsOfTeacher(slots, code) {
  const m = {};
  slots.forEach((s) => { if (s.TeacherCode === code) m[`${s.Day}${s.Period}`] = s; });
  return m;
}

/** Number of lessons (filled slots) per day. */
export function lessonsPerDay(slotMap) {
  const out = {};
  TT_DAYS.forEach((d) => { out[d.id] = 0; });
  Object.values(slotMap).forEach((s) => { if ((s.Entries || []).length) out[s.Day] = (out[s.Day] || 0) + 1; });
  return out;
}

/** Slots where 2+ different teachers use the same venue in the same period. */
export function timetableVenueClashes(slots) {
  const by = {};
  slots.forEach((s) => (s.Entries || []).forEach((e) => {
    if (!e.Venue) return;
    const k = `${s.Day}${s.Period}|${e.Venue}`;
    (by[k] ||= new Set()).add(s.TeacherCode);
  }));
  const out = [];
  Object.entries(by).forEach(([k, set]) => { if (set.size > 1) { const [slot, venue] = k.split('|'); out.push({ slot, venue, teachers: [...set].sort(natCompare) }); } });
  return out;
}

/**
 * Compare up to 5 teachers. Returns { 'Mo1': { free:[codes], busy:[codes], all: boolean } }
 * for every period that is a lesson period on that day.
 */
export function compareTimetables(slots, codes) {
  const maps = Object.fromEntries(codes.map((c) => [c, slotsOfTeacher(slots, c)]));
  const out = {};
  TT_DAYS.forEach((d) => TT_PERIOD_NUMBERS.forEach((n) => {
    if (periodInfo(d.id, n).kind !== 'lesson') return;
    const free = [], busy = [];
    codes.forEach((c) => { const s = maps[c][`${d.id}${n}`]; ((s && (s.Entries || []).length) ? busy : free).push(c); });
    out[`${d.id}${n}`] = { free, busy, all: codes.length > 0 && busy.length === 0 };
  }));
  return out;
}
