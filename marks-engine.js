/* Edu Studio Marks - calculation helpers (no screen code, no database code).
   Raw marks in, percentages / weighted subject results / grades / class statistics out. */

export const DEFAULT_CONFIG = {
  Types: [{ name: 'Quiz', weight: 20 }, { name: 'Test', weight: 30 }, { name: 'Final', weight: 50 }],
  Terms: ['Term 1', 'Term 2', 'Term 3'],
  PassMark: 50,
  Bands: [
    { grade: 'A*', min: 90 }, { grade: 'A', min: 80 }, { grade: 'B', min: 70 }, { grade: 'C', min: 60 },
    { grade: 'D', min: 50 }, { grade: 'E', min: 40 }, { grade: 'U', min: 0 }
  ]
};

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

/** Fill gaps with defaults, clean numbers, sort bands high to low. */
export function normaliseConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const types = (Array.isArray(r.Types) && r.Types.length ? r.Types : DEFAULT_CONFIG.Types)
    .map((t) => ({ name: String(t.name || '').trim(), weight: Math.max(0, num(t.weight)) })).filter((t) => t.name);
  const terms = (Array.isArray(r.Terms) ? r.Terms : DEFAULT_CONFIG.Terms).map((t) => String(t).trim()).filter(Boolean);
  const bands = (Array.isArray(r.Bands) && r.Bands.length ? r.Bands : DEFAULT_CONFIG.Bands)
    .map((b) => ({ grade: String(b.grade || '').trim(), min: num(b.min) })).filter((b) => b.grade)
    .sort((a, b) => b.min - a.min);
  return { Types: types, Terms: terms, PassMark: num(r.PassMark, 50), Bands: bands };
}

/** score / max as a percentage, or null when there is nothing to count. */
export function pct(score, max) {
  if (score === null || score === undefined || score === '') return null;
  const s = Number(score), m = Number(max);
  if (!Number.isFinite(s) || !(m > 0)) return null;
  return (s / m) * 100;
}

/** Letter grade for a percentage using the editable bands. */
export function gradeFor(p, bands) {
  if (p === null || p === undefined || !Number.isFinite(p)) return '';
  const r = Math.round(p * 100) / 100;
  for (const b of bands) if (r >= b.min) return b.grade;
  return bands.length ? bands[bands.length - 1].grade : '';
}

export const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

/**
 * One student's result in one subject.
 * assessments: [{ id, type, max_mark }]   marks: Map or object lookup (aid) -> { score, absent }
 * Returns { percent, byType: { [type]: { pct, n } }, entered, total }
 * Weighted by the type weights, re-balanced over the types that actually have a mark.
 */
export function subjectResult(assessments, markOf, config) {
  const groups = new Map();
  let entered = 0;
  for (const a of assessments) {
    const m = markOf(a.id);
    if (!m || m.absent || m.score === null || m.score === undefined) continue;
    const p = pct(m.score, a.max_mark);
    if (p === null) continue;
    entered += 1;
    const key = (a.type || '').trim();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const byType = {};
  let wSum = 0, acc = 0;
  const all = [];
  for (const [type, arr] of groups) {
    const avg = mean(arr);
    byType[type] = { pct: avg, n: arr.length };
    all.push(...arr);
    const t = config.Types.find((x) => x.name.toLowerCase() === type.toLowerCase());
    const w = t ? t.weight : 0;
    wSum += w; acc += w * avg;
  }
  let percent = null;
  if (entered) percent = wSum > 0 ? acc / wSum : mean(all);
  return { percent, byType, entered, total: assessments.length };
}

/** Descriptive statistics over a list of percentages (nulls ignored). */
export function stats(values, passMark = 50) {
  const v = values.filter((x) => x !== null && x !== undefined && Number.isFinite(x)).sort((a, b) => a - b);
  const n = v.length;
  if (!n) return { n: 0, mean: null, median: null, min: null, max: null, sd: null, pass: 0, passRate: null };
  const m = v.reduce((a, b) => a + b, 0) / n;
  const med = n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / n);
  const pass = v.filter((x) => x >= passMark - 1e-9).length;
  return { n, mean: m, median: med, min: v[0], max: v[n - 1], sd, pass, passRate: (pass / n) * 100 };
}

/** { A: 3, B: 5, ... } in band order. */
export function distribution(percents, bands) {
  const out = {};
  for (const b of bands) out[b.grade] = 0;
  for (const p of percents) {
    const g = gradeFor(p, bands);
    if (g) out[g] = (out[g] || 0) + 1;
  }
  return out;
}

/** Rank with ties sharing a position: returns Map(id -> rank). */
export function rankMap(rows) {
  const sorted = rows.filter((r) => r.percent !== null).sort((a, b) => b.percent - a.percent);
  const m = new Map();
  let last = null, pos = 0;
  sorted.forEach((r, i) => {
    if (last === null || Math.abs(r.percent - last) > 1e-9) { pos = i + 1; last = r.percent; }
    m.set(r.id, pos);
  });
  return m;
}

export const fmt = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '' : (Math.round(v * 10 ** d) / 10 ** d).toFixed(d));

/** Parse what a teacher types in a mark cell: '' -> empty, 'ab' / 'a' / '-' -> absent, number -> score. */
export function parseCell(text, max) {
  const t = String(text ?? '').trim();
  if (t === '') return { score: null, absent: false };
  if (/^(ab|abs|absent|a|-)$/i.test(t)) return { score: null, absent: true };
  const n = Number(t.replace(',', '.'));
  if (!Number.isFinite(n)) return { error: 'Not a number' };
  if (n < 0 || n > max) return { error: `0 to ${max}` };
  return { score: n, absent: false };
}
