/* Edu Studio Marks - small hand-written SVG charts (no chart library needed) and "save as image". */

export const PALETTE = ['#0f5f5a', '#c9972b', '#1d5f96', '#b3261e', '#6b3fa0', '#1f7a46', '#b5560f', '#3d4f5c', '#b03a6b', '#5d6b1f'];
const FONT = 'system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '\u2026' : String(s));

const W = 640, H = 280, L = 40, R = 12, T = 14, B = 52;

function open(w = W, h = H) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="${FONT}" role="img">` +
    `<rect width="${w}" height="${h}" fill="#fff"/>`;
}

function axis(yMax, step, w = W, h = H, left = L, right = R, top = T, bottom = B, unit = '') {
  let s = '';
  const ph = h - top - bottom;
  for (let v = 0; v <= yMax + 1e-9; v += step) {
    const y = top + ph - (v / yMax) * ph;
    s += `<line x1="${left}" x2="${w - right}" y1="${y}" y2="${y}" stroke="#d6e0df" stroke-width="1"/>` +
      `<text x="${left - 5}" y="${y + 3.5}" font-size="10" fill="#4a5b5a" text-anchor="end">${v}${unit}</text>`;
  }
  return s;
}

/** Vertical bars, one value per label. opts: { max, line:{value,label}, unit } */
export function barChart(labels, values, opts = {}) {
  const max = opts.max || 100, step = opts.step || (max <= 10 ? 1 : max / 5);
  const n = labels.length;
  if (!n) return open() + '<text x="320" y="140" text-anchor="middle" font-size="13" fill="#4a5b5a">No data yet</text></svg>';
  const pw = W - L - R, ph = H - T - B, slot = pw / n, bw = Math.min(56, slot * 0.62);
  let s = open() + axis(max, step, W, H, L, R, T, B, opts.unit || '');
  labels.forEach((lab, i) => {
    const v = values[i];
    const x = L + slot * i + (slot - bw) / 2;
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      const h = Math.max(0, Math.min(1, v / max)) * ph;
      s += `<rect x="${x}" y="${T + ph - h}" width="${bw}" height="${h}" rx="3" fill="${(opts.colors && opts.colors[i]) || PALETTE[i % PALETTE.length]}"/>` +
        `<text x="${x + bw / 2}" y="${T + ph - h - 4}" font-size="11" font-weight="700" fill="#1b2a2a" text-anchor="middle">${Math.round(v * 10) / 10}${opts.unit || ''}</text>`;
    }
    const lx = x + bw / 2, ly = T + ph + 12;
    const lines = String(lab).length > 12 && String(lab).includes(' ') ? [String(lab).split(' ')[0], String(lab).split(' ').slice(1).join(' ')] : [String(lab)];
    lines.forEach((ln, k) => { s += `<text x="${lx}" y="${ly + k * 12}" font-size="10.5" fill="#1b2a2a" text-anchor="middle">${esc(clip(ln, Math.max(8, Math.floor(slot / 6.2))))}</text>`; });
  });
  if (opts.line && Number.isFinite(opts.line.value)) {
    const y = T + ph - (opts.line.value / max) * ph;
    s += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="#b3261e" stroke-width="1.4" stroke-dasharray="5 4"/>` +
      `<text x="${W - R - 2}" y="${y - 4}" font-size="10" fill="#b3261e" text-anchor="end">${esc(opts.line.label || '')}</text>`;
  }
  return s + '</svg>';
}

/** Grouped bars: cats on the x axis, several series. series: [{label, values[]}] */
export function groupedBar(cats, series, opts = {}) {
  const max = opts.max || Math.max(5, ...series.flatMap((s) => s.values.filter(Number.isFinite)));
  const niceMax = max <= 5 ? 5 : max <= 10 ? 10 : Math.ceil(max / 5) * 5;
  const step = niceMax <= 10 ? 1 : niceMax / 5;
  if (!cats.length || !series.length) return open() + '<text x="320" y="140" text-anchor="middle" font-size="13" fill="#4a5b5a">No data yet</text></svg>';
  const pw = W - L - R, ph = H - T - B, slot = pw / cats.length, inner = slot * 0.8, bw = inner / series.length;
  let s = open() + axis(niceMax, step);
  cats.forEach((c, i) => {
    series.forEach((se, k) => {
      const v = se.values[i] || 0;
      const h = (v / niceMax) * ph;
      const x = L + slot * i + (slot - inner) / 2 + bw * k;
      s += `<rect x="${x}" y="${T + ph - h}" width="${Math.max(1, bw - 2)}" height="${h}" rx="2" fill="${PALETTE[k % PALETTE.length]}"/>`;
      if (v && bw > 14) s += `<text x="${x + (bw - 2) / 2}" y="${T + ph - h - 3}" font-size="9" fill="#1b2a2a" text-anchor="middle">${v}</text>`;
    });
    s += `<text x="${L + slot * i + slot / 2}" y="${T + ph + 14}" font-size="11" font-weight="700" fill="#1b2a2a" text-anchor="middle">${esc(c)}</text>`;
  });
  return s + '</svg>';
}

/** Lines over a list of x labels (values 0-100, null = gap). series: [{label, values[]}] */
export function lineChart(xLabels, series, opts = {}) {
  const max = 100;
  if (!xLabels.length || !series.length) return open() + '<text x="320" y="140" text-anchor="middle" font-size="13" fill="#4a5b5a">No data yet</text></svg>';
  const pw = W - L - R - 10, ph = H - T - B;
  const xAt = (i) => L + 10 + (xLabels.length === 1 ? pw / 2 : (pw * i) / (xLabels.length - 1));
  let s = open() + axis(max, 20, W, H, L, R, T, B, '');
  xLabels.forEach((lab, i) => {
    const parts = String(lab).length > 11 && String(lab).includes(' ') ? [String(lab).slice(0, String(lab).lastIndexOf(' ')), String(lab).slice(String(lab).lastIndexOf(' ') + 1)] : [String(lab)];
    parts.forEach((p, k) => { s += `<text x="${xAt(i)}" y="${T + ph + 14 + k * 12}" font-size="10" fill="#1b2a2a" text-anchor="middle">${esc(clip(p, 14))}</text>`; });
  });
  series.forEach((se, k) => {
    const col = PALETTE[k % PALETTE.length];
    let d = '', pen = false;
    se.values.forEach((v, i) => {
      if (v === null || v === undefined || !Number.isFinite(v)) { pen = false; return; }
      const y = T + ph - (v / max) * ph;
      d += `${pen ? 'L' : 'M'}${xAt(i)} ${y} `; pen = true;
    });
    if (d) s += `<path d="${d}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round"/>`;
    se.values.forEach((v, i) => {
      if (v === null || v === undefined || !Number.isFinite(v)) return;
      const y = T + ph - (v / max) * ph;
      s += `<circle cx="${xAt(i)}" cy="${y}" r="3.6" fill="${col}"/><text x="${xAt(i)}" y="${y - 7}" font-size="9" fill="#1b2a2a" text-anchor="middle">${Math.round(v)}</text>`;
    });
  });
  if (opts.passLine !== undefined) {
    const y = T + ph - (opts.passLine / max) * ph;
    s += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="#b3261e" stroke-width="1.2" stroke-dasharray="5 4"/>`;
  }
  return s + '</svg>';
}

/** Two bars per subject (student vs average) - used on the slip. */
export function compareBars(labels, a, b, labelA, labelB, showB = true) {
  const w = 640, h = 230, left = 34, bottom = 46, top = 22;
  const n = labels.length;
  if (!n) return '';
  const pw = w - left - 10, ph = h - top - bottom, slot = pw / n, bw = Math.min(26, slot * 0.34);
  let s = open(w, h) + axis(100, 25, w, h, left, 10, top, bottom);
  s += `<rect x="${left + 4}" y="4" width="9" height="9" fill="${PALETTE[0]}"/><text x="${left + 17}" y="12" font-size="10" fill="#1b2a2a">${esc(labelA)}</text>`;
  if (showB) s += `<rect x="${left + 100}" y="4" width="9" height="9" fill="${PALETTE[1]}"/><text x="${left + 113}" y="12" font-size="10" fill="#1b2a2a">${esc(labelB)}</text>`;
  labels.forEach((lab, i) => {
    const cx = left + slot * i + slot / 2;
    const bars = showB ? [[a[i], PALETTE[0], -bw], [b[i], PALETTE[1], 0]] : [[a[i], PALETTE[0], -bw / 2]];
    bars.forEach(([v, col, dx]) => {
      if (v === null || v === undefined || !Number.isFinite(v)) return;
      const bh = (Math.min(100, v) / 100) * ph;
      s += `<rect x="${cx + dx}" y="${top + ph - bh}" width="${bw}" height="${bh}" rx="2" fill="${col}"/>` +
        `<text x="${cx + dx + bw / 2}" y="${top + ph - bh - 3}" font-size="9" fill="#1b2a2a" text-anchor="middle">${Math.round(v)}</text>`;
    });
    const words = String(lab).split(' ');
    const l1 = words.length > 1 ? words.slice(0, Math.ceil(words.length / 2)).join(' ') : words[0];
    const l2 = words.length > 1 ? words.slice(Math.ceil(words.length / 2)).join(' ') : '';
    const mx = Math.max(7, Math.floor(slot / 5.4));
    s += `<text x="${cx}" y="${top + ph + 12}" font-size="9" fill="#1b2a2a" text-anchor="middle">${esc(clip(l1, mx))}</text>`;
    if (l2) s += `<text x="${cx}" y="${top + ph + 23}" font-size="9" fill="#1b2a2a" text-anchor="middle">${esc(clip(l2, mx))}</text>`;
  });
  return s + '</svg>';
}

/** Turn an <svg> element into a PNG file download. */
export function downloadSvgAsPng(svgEl, filename = 'chart.png') {
  const xml = new XMLSerializer().serializeToString(svgEl);
  const vb = svgEl.viewBox.baseVal;
  const w = vb && vb.width ? vb.width : 640, h = vb && vb.height ? vb.height : 280;
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = w * 2; c.height = h * 2;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    c.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    }, 'image/png');
  };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
}
