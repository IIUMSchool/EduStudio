/* Edu Studio - the Customise box, and keeping each person's look with them.
   The choices are private: the database only gives them back to the person who made them. */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const T = window.IISMTheme;

let who = null, link = null, timer = 0, touched = false;

/**
 * Call after every sign-in or sign-out. id = who is signed in ('' = nobody); api = { get, save }, or nothing on the demo data.
 * The saved look is shown on whatever device they use, and the default look comes back when they sign out.
 */
export function followLook(id, api) {
  if (id === who) return;
  const first = who === null;
  flush();
  who = id; link = id && api ? api : null; touched = false;
  if (!id) {
    // the page also starts signed out for a moment, so the look is only dropped after a real sign-out
    if (!first && T.owner()) { T.setChoices({}); T.owner(''); }
    return;
  }
  if (T.owner() && T.owner() !== id) T.setChoices({});   // someone else used this device before
  const mine = T.owner() === id;
  T.owner(id);
  if (!link) return;
  const now = link;
  now.get().then((saved) => {
    if (now !== link || touched) return;
    if (saved) T.setChoices(saved);
    else if (!mine && Object.keys(T.choices()).length) save();   // chosen before signing in
  }).catch((e) => console.warn('Look not loaded', e));   // update-v17.sql not run yet, or offline: the copy on this device is used
}

function save() { touched = true; clearTimeout(timer); timer = setTimeout(flush, 700); }
function flush() {
  if (!timer) return;
  clearTimeout(timer); timer = 0;
  if (link) link.save(T.choices()).catch((e) => console.warn('Look not saved', e));
}
document.addEventListener('iism-look', () => { if (link) save(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

/** school = { f, s }: the font everyone starts with. */
export function openLookPicker(openModal, school, signedIn) {
  const one = (r, s) => r.querySelector(s);
  const list = (o, sel) => Object.entries(o).map(([k, v]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(v.name || v)}</option>`).join('');
  const body = () => {
    const cur = T.get().toLowerCase(), f = T.getOwnFont() || school;
    return `<p class="muted small">${signedIn ? 'Only you see this look. It follows you to every device.' : 'Sign in to keep this look on every device.'}</p>
      <span class="lbl">Colour</span>
      <div class="swatch-row">${T.PRESETS.map((p) => `<button type="button" class="swatch${p.hex === cur ? ' on' : ''}" style="background:${p.hex}" data-hex="${p.hex}" title="${esc(p.name)}" aria-label="${esc(p.name)}"></button>`).join('')}</div>
      <div class="form-grid">
        <div><label class="lbl" for="th-custom">Any other colour</label><input type="color" id="th-custom" class="color-input" value="${esc(cur)}"></div>
        <div><label class="lbl" for="th-mode">Light or dark</label><select id="th-mode" class="cell-input">${list({ light: 'Light', dark: 'Dark', auto: 'Follow my device' }, T.getMode())}</select></div>
        <div><label class="lbl" for="th-font">Font</label><select id="th-font" class="cell-input">${list(T.FONTS, f.f)}</select></div>
        <div><label class="lbl" for="th-size">Text size</label><select id="th-size" class="cell-input">${list(T.SIZES, f.s)}</select></div>
      </div>`;
  };
  return openModal({
    title: 'Customise',
    body: body(),
    footer: [
      { label: 'Reset', onClick: (api) => { T.set(T.DEFAULT); T.setMode('light'); T.clearOwnFont(); T.applyFont(school.f, school.s, false); one((api && api.el) || document, '.modal-body').innerHTML = body(); return false; } },
      { label: 'Done', kind: 'primary' }
    ],
    onOpen: (api) => {
      const root = api.el;
      const mark = (hex) => root.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x.dataset.hex === hex));
      root.addEventListener('click', (e) => { const b = e.target.closest('[data-hex]'); if (b) { T.set(b.dataset.hex); one(root, '#th-custom').value = b.dataset.hex; mark(b.dataset.hex); } });
      root.addEventListener('input', (e) => { if (e.target.id === 'th-custom') { T.set(e.target.value); mark(e.target.value); } });
      root.addEventListener('change', (e) => {
        if (e.target.id === 'th-mode') T.setMode(e.target.value);
        else if (e.target.id === 'th-font' || e.target.id === 'th-size') T.setOwnFont(one(root, '#th-font').value, one(root, '#th-size').value);
      });
    }
  });
}
