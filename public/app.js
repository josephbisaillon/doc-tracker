'use strict';
/* DogTracker front end — vanilla JS, no build step. */

// ---------------------------------------------------------------- helpers
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseD = (s) => { if (!s) return null; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => iso(new Date());
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return iso(d); };
const addMonths = (s, n) => {
  const d = parseD(s); const day = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return iso(d);
};
const daysBetween = (a, b) => Math.round((parseD(b) - parseD(a)) / 86400000);
const daysUntil = (s) => daysBetween(today(), s);
const fmtD = (s, opts = { month: 'short', day: 'numeric', year: 'numeric' }) => (s ? parseD(s).toLocaleDateString(undefined, opts) : '');
const fmtShort = (s) => fmtD(s, { month: 'short', day: 'numeric' });
function rel(s) {
  const n = daysUntil(s);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}
function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
function ageOf(b) {
  if (!b) return '';
  const months = (new Date().getFullYear() - parseD(b).getFullYear()) * 12 + new Date().getMonth() - parseD(b).getMonth() - (new Date().getDate() < parseD(b).getDate() ? 1 : 0);
  if (months < 0) return '';
  if (months < 24) return `${months} mo`;
  return `${Math.floor(months / 12)} yrs`;
}
const money = (v) => (v === '' || v == null ? '' : Number(v).toLocaleString(undefined, { style: 'currency', currency: 'USD' }));

// ---------------------------------------------------------------- icons
const NAV_ICONS = {
  home: 'house', calendar: 'calendar-days', care: 'list-checks', meds: 'pill',
  health: 'heart-pulse', more: 'ellipsis', plan: 'clipboard-list',
};
const KIND_ICONS = { vet: 'stethoscope', care: 'list-checks', med: 'pill', vaccine: 'syringe', insurance: 'shield-check', birthday: 'cake' };
// Lucide icons (bundled in icons.js).
const icon = (n, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${window.LUCIDE[NAV_ICONS[n] || n] || ''}</svg>`;
const kindIcon = (kind) => `<span class="kind-icon k-${kind}">${icon(KIND_ICONS[kind])}</span>`;

const NAV = [
  ['home', 'Home'], ['calendar', 'Calendar'], ['care', 'Care'],
  ['meds', 'Meds'], ['health', 'Health'], ['more', 'More'],
];

// ---------------------------------------------------------------- state + api
const state = {
  db: null,
  me: null,
  users: [],
  dogId: localStorage.getItem('dogId') || 'all',
  calMonth: today().slice(0, 7),
  calSel: today(),
  healthTab: 'visits',
};
const isAdmin = () => state.me?.role === 'admin';

async function request(method, url, body, raw = false) {
  const r = await fetch(url, {
    method,
    headers: raw || body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && j.code === 'signed_out') { state.me = null; state.db = null; showLogin(); }
  if (r.status === 403 && j.code === 'access_window') { await boot(); }
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status, code: j.code });
  return j;
}
const find = (col, id) => state.db[col].find((x) => x.id === id);
async function createItem(col, item) { const x = await request('POST', `/api/${col}`, item); state.db[col].push(x); return x; }
async function updateItem(col, id, patch) {
  const x = await request('PUT', `/api/${col}/${id}`, patch);
  const L = state.db[col]; L[L.findIndex((i) => i.id === id)] = x; return x;
}
async function deleteItem(col, id) {
  await request('DELETE', `/api/${col}/${id}`);
  if (col === 'dogs') state.db = await request('GET', '/api/db');
  else state.db[col] = state.db[col].filter((i) => i.id !== id);
}
async function uploadFile(file, meta) {
  const qs = new URLSearchParams({ name: file.name || 'photo.jpg', ...meta });
  const x = await request('POST', `/api/upload?${qs}`, file, true);
  state.db.files.push(x);
  return x;
}

// ---------------------------------------------------------------- dogs + scope
const DOG_COLORS = ['#e08a3c', '#2f7d6b', '#7c5cc4', '#d14d72', '#3b82c4', '#a1802a'];
const dogs = () => state.db.dogs;
const dogColor = (id) => DOG_COLORS[Math.max(0, dogs().findIndex((d) => d.id === id)) % DOG_COLORS.length];
const dogName = (id) => find('dogs', id)?.name || '';
const multiDog = () => state.dogId === 'all' && dogs().length > 1;
const inScope = (x) => state.dogId === 'all' || x.dogId === state.dogId;
const scoped = (col) => state.db[col].filter(inScope);
const scopedDogs = () => dogs().filter((d) => state.dogId === 'all' || d.id === state.dogId);
const defaultDog = () => (state.dogId !== 'all' ? state.dogId : dogs().length === 1 ? dogs()[0].id : '');
const dogTag = (id) => (multiDog() && id ? `<span class="dog-tag" style="--c:${dogColor(id)}">${esc(dogName(id))}</span>` : '');
function avatar(d, cls = '') {
  if (d.photo) return `<img class="avatar ${cls}" src="/uploads/${esc(d.photo)}" alt="">`;
  return `<span class="avatar ${cls}" style="--c:${dogColor(d.id)}">${esc((d.name || '?')[0].toUpperCase())}</span>`;
}

// ---------------------------------------------------------------- domain logic
const FREQS = ['Once daily', 'Twice daily', 'Three times daily', 'Every other day', 'Weekly', 'Every 2 weeks',
  'Monthly', 'Every 3 months', 'Every 6 months', 'Yearly', 'Every N days', 'As needed'];
const DAILYISH = new Set(['Once daily', 'Twice daily', 'Three times daily', 'As needed']);
const isScheduledFreq = (f) => !!f && !DAILYISH.has(f);

function medStep(m, s) {
  switch (m.frequency) {
    case 'Every other day': return addDays(s, 2);
    case 'Weekly': return addDays(s, 7);
    case 'Every 2 weeks': return addDays(s, 14);
    case 'Monthly': return addMonths(s, 1);
    case 'Every 3 months': return addMonths(s, 3);
    case 'Every 6 months': return addMonths(s, 6);
    case 'Yearly': return addMonths(s, 12);
    case 'Every N days': return addDays(s, Math.max(1, Number(m.everyDays) || 1));
    default: return null;
  }
}
const medActive = (m) => m.active !== false && (!m.endDate || m.endDate >= today());
function medNextDue(m) {
  if (!isScheduledFreq(m.frequency)) return null;
  if (m.lastGiven) return medStep(m, m.lastGiven);
  return m.startDate || null;
}
const careNext = (c) => (c.lastDone && Number(c.intervalDays) ? addDays(c.lastDone, Number(c.intervalDays)) : null);

function statusPill(due, soonDays = 7) {
  if (!due) return '<span class="pill">Not logged yet</span>';
  const n = daysUntil(due);
  if (n < 0) return `<span class="pill over">Overdue ${-n}d</span>`;
  if (n === 0) return '<span class="pill soon">Due today</span>';
  if (n <= soonDays) return `<span class="pill soon">Due ${rel(due)}</span>`;
  return `<span class="pill ok">${rel(due).replace(/^in /, 'In ')}</span>`;
}

// Latest vaccine record per dog + vaccine name.
function currentVaccines() {
  const latest = new Map();
  for (const v of scoped('vaccines')) {
    const key = `${v.dogId}|${(v.name || '').toLowerCase()}`;
    const prev = latest.get(key);
    if (!prev || (v.dateGiven || '') > (prev.dateGiven || '')) latest.set(key, v);
  }
  return [...latest.values()];
}

// Everything that belongs on a calendar between two ISO dates (inclusive).
function eventsBetween(from, to) {
  const out = [];
  const add = (date, kind, title, x, col) => {
    if (date && date >= from && date <= to) out.push({ date, kind, title, dogId: x.dogId || '', col, id: x.id, time: x.time || '' });
  };
  for (const v of scoped('visits')) {
    add(v.date, 'vet', `${v.type && v.type !== 'Other' ? `${v.type}: ` : ''}${v.reason || 'Vet visit'}`, v, 'visits');
    if (v.followUp) add(v.followUp, 'vet', `Follow-up: ${v.reason || 'vet'}`, { ...v, time: '' }, 'visits');
  }
  for (const c of scoped('care')) add(careNext(c), 'care', `${c.name} due`, c, 'care');
  for (const m of scoped('meds').filter(medActive)) {
    add(m.refillDate, 'med', `Refill ${m.name}`, m, 'meds');
    add(m.endDate, 'med', `Last day: ${m.name}`, m, 'meds');
    let d = medNextDue(m);
    const step = d && medStep(m, d);
    if (d && step && daysBetween(d, step) >= 7) { // only weekly-or-less-often doses go on the calendar
      for (let i = 0; d && d <= to && i < 2000; i++) {
        if (m.endDate && d > m.endDate) break;
        add(d, 'med', `${m.name}${m.dose ? ` · ${m.dose}` : ''}`, m, 'meds');
        d = medStep(m, d);
      }
    }
  }
  for (const v of currentVaccines()) add(v.expires, 'vaccine', `${v.name} vaccine due`, v, 'vaccines');
  const yearly = (base, cb) => {
    if (!base) return;
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
      const d = `${y}${base.slice(4)}`;
      if (d >= base) cb(d, y - Number(base.slice(0, 4)));
    }
  };
  for (const p of scoped('insurance')) yearly(p.renewalDate, (d) => add(d, 'insurance', `${p.provider || 'Insurance'} renews`, p, 'insurance'));
  for (const dog of scopedDogs()) {
    yearly(dog.birthday, (d, n) => n > 0 && add(d, 'birthday', `${dog.name} turns ${n}`, { id: dog.id, dogId: dog.id }, 'dogs'));
  }
  return out.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

// ---------------------------------------------------------------- form schemas
const DOG_FIELD = { k: 'dogId', label: 'Dog', type: 'dog', req: true };
const CARE_PRESETS = [
  ['Nail trim', 21], ['Grooming', 56], ['Bath', 30], ['Flea & tick', 30], ['Heartworm prevention', 30],
  ['Ear cleaning', 14], ['Anal glands', 60], ['Dental cleaning', 365], ['Annual exam', 365],
];
const SCHEMAS = {
  dogs: { title: 'Dog', fields: [
    { k: 'photo', label: 'Photo', type: 'photo', full: true },
    { k: 'name', label: 'Name', req: true },
    { k: 'breed', label: 'Breed' },
    { k: 'birthday', label: 'Birthday', type: 'date', help: 'A best guess is fine' },
    { k: 'sex', label: 'Sex', type: 'select', options: ['', 'Female', 'Male'] },
    { k: 'fixed', label: 'Spayed / neutered', type: 'select', options: ['', 'Yes', 'No'] },
    { k: 'color', label: 'Color / markings' },
    { k: 'microchip', label: 'Microchip #' },
    { k: 'license', label: 'License / tag #' },
    { k: 'allergies', label: 'Allergies', type: 'textarea', full: true },
    { k: 'notes', label: 'Notes (family only)', type: 'textarea', full: true },
    { type: 'heading', label: 'Care plan', help: 'Shown to sitters you invite. Write it like you\'re leaving a note for them.' },
    { k: 'diet', label: 'Food & feeding', type: 'textarea', full: true, placeholder: 'e.g. 1 cup Purina Pro Plan at 7am and 6pm. Food is in the pantry bin.' },
    { k: 'exercise', label: 'Walks & potty', type: 'textarea', full: true, placeholder: 'e.g. 3 walks a day, pulls on leash, use the harness.' },
    { k: 'behavior', label: 'Behavior & quirks', type: 'textarea', full: true, placeholder: 'Scared of thunder, not good with cats, knows sit/stay/leave it…' },
    { k: 'sitterNotes', label: 'Anything else for a sitter', type: 'textarea', full: true, placeholder: 'Bedtime routine, favorite toy, where they sleep…' },
  ] },
  settings: { title: 'House notes for sitters', fields: [
    { k: 'sitterNotes', label: 'House notes', type: 'textarea', full: true, help: 'Shown to every sitter.', placeholder: 'Door code, Wi-Fi, where leashes, food and meds are kept, house rules…' },
    { k: 'emergencyPlan', label: 'In an emergency', type: 'textarea', full: true, placeholder: 'Go to the emergency vet listed below. OK to spend up to $1,000; call us after.' },
  ] },
  sitterNote: { title: 'Note', fields: [
    DOG_FIELD,
    { k: 'title', label: 'Quick update', req: true, full: true, placeholder: 'e.g. Ate all dinner, great walk, gave evening meds' },
    { k: 'details', label: 'More details', type: 'textarea', full: true },
  ] },
  meds: { title: 'Medication', fields: [
    DOG_FIELD,
    { k: 'name', label: 'Medication', req: true, placeholder: 'e.g. Apoquel' },
    { k: 'dose', label: 'Dose', placeholder: 'e.g. 16 mg · 1 tablet' },
    { k: 'frequency', label: 'How often', type: 'select', options: FREQS, def: 'Once daily' },
    { k: 'everyDays', label: 'Every how many days?', type: 'number', showIf: (v) => v.frequency === 'Every N days' },
    { k: 'startDate', label: 'Started', type: 'date', def: today },
    { k: 'lastGiven', label: 'Last given', type: 'date', showIf: (v) => isScheduledFreq(v.frequency), help: 'Used to work out the next dose' },
    { k: 'endDate', label: 'Ends', type: 'date', help: 'Leave blank if ongoing' },
    { k: 'reason', label: 'What it\'s for' },
    { k: 'prescribedBy', label: 'Prescribed by' },
    { k: 'pharmacy', label: 'Pharmacy' },
    { k: 'refillDate', label: 'Next refill', type: 'date' },
    { k: 'refillsLeft', label: 'Refills left', type: 'number' },
    { k: 'instructions', label: 'Instructions', type: 'textarea', full: true, placeholder: 'Give with food, etc.' },
    { k: 'active', label: 'Currently taking', type: 'checkbox', def: true, full: true },
  ] },
  care: { title: 'Care routine', fields: [
    DOG_FIELD,
    { k: 'name', label: 'What', req: true, list: CARE_PRESETS.map((p) => p[0]), placeholder: 'e.g. Nail trim' },
    { k: 'intervalDays', label: 'Repeat every (days)', type: 'number', req: true, help: '7 = weekly · 21 = 3 weeks · 30 = monthly · 365 = yearly' },
    { k: 'lastDone', label: 'Last done', type: 'date' },
    { k: 'notes', label: 'Notes', type: 'textarea', full: true },
  ] },
  visits: { title: 'Vet visit', fields: [
    DOG_FIELD,
    { k: 'date', label: 'Date', type: 'date', req: true, def: today },
    { k: 'time', label: 'Time', type: 'time' },
    { k: 'type', label: 'Type', type: 'select', options: ['Checkup', 'Sick visit', 'Emergency', 'Dental', 'Surgery', 'Specialist', 'Follow-up', 'Other'], def: 'Checkup' },
    { k: 'reason', label: 'Reason', req: true, placeholder: 'e.g. Annual exam' },
    { k: 'clinic', label: 'Clinic', listFrom: 'clinics' },
    { k: 'vet', label: 'Vet' },
    { k: 'notes', label: 'Diagnosis / notes', type: 'textarea', full: true },
    { k: 'cost', label: 'Cost ($)', type: 'number', step: '0.01' },
    { k: 'followUp', label: 'Follow-up date', type: 'date' },
  ] },
  vaccines: { title: 'Vaccine', fields: [
    DOG_FIELD,
    { k: 'name', label: 'Vaccine', req: true, list: ['Rabies', 'DHPP', 'Bordetella', 'Leptospirosis', 'Lyme', 'Canine influenza'] },
    { k: 'dateGiven', label: 'Date given', type: 'date', def: today },
    { k: 'expires', label: 'Next due / expires', type: 'date' },
    { k: 'clinic', label: 'Clinic', listFrom: 'clinics' },
    { k: 'notes', label: 'Notes', type: 'textarea', full: true },
  ] },
  weights: { title: 'Weight', fields: [
    DOG_FIELD,
    { k: 'date', label: 'Date', type: 'date', req: true, def: today },
    { k: 'weight', label: 'Weight', type: 'number', step: '0.1', req: true },
    { k: 'unit', label: 'Unit', type: 'select', options: ['lb', 'kg'], def: () => state.db.weights.at(-1)?.unit || 'lb' },
    { k: 'notes', label: 'Notes', type: 'textarea', full: true },
  ] },
  records: { title: 'Health note', fields: [
    DOG_FIELD,
    { k: 'date', label: 'Date', type: 'date', def: today },
    { k: 'type', label: 'Type', type: 'select', options: ['Note', 'Diagnosis', 'Surgery', 'Injury', 'Allergy', 'Lab work', 'Behavior', 'Diet change', 'Sitter note'], def: 'Note' },
    { k: 'title', label: 'Title', req: true, full: true },
    { k: 'details', label: 'Details', type: 'textarea', full: true },
  ] },
  insurance: { title: 'Insurance policy', fields: [
    DOG_FIELD,
    { k: 'provider', label: 'Provider', req: true },
    { k: 'plan', label: 'Plan' },
    { k: 'policyNumber', label: 'Policy #' },
    { k: 'premium', label: 'Monthly premium ($)', type: 'number', step: '0.01' },
    { k: 'deductible', label: 'Deductible ($)', type: 'number', step: '0.01' },
    { k: 'reimbursement', label: 'Reimbursement (%)', type: 'number' },
    { k: 'annualLimit', label: 'Annual limit' },
    { k: 'renewalDate', label: 'Renewal date', type: 'date' },
    { k: 'phone', label: 'Claims phone', type: 'tel' },
    { k: 'website', label: 'Website / portal', type: 'url', placeholder: 'https://' },
    { k: 'claimsInfo', label: 'How to file a claim', type: 'textarea', full: true },
    { k: 'notes', label: 'Notes (exclusions, waiting periods…)', type: 'textarea', full: true },
  ] },
  contacts: { title: 'Contact', fields: [
    { k: 'name', label: 'Name', req: true },
    { k: 'role', label: 'Type', type: 'select', options: ['Vet', 'Emergency vet', 'Specialist', 'Groomer', 'Pharmacy', 'Boarding / daycare', 'Trainer', 'Walker / sitter', 'Other'], def: 'Vet' },
    { k: 'phone', label: 'Phone', type: 'tel' },
    { k: 'email', label: 'Email', type: 'email' },
    { k: 'address', label: 'Address', full: true },
    { k: 'website', label: 'Website', type: 'url', placeholder: 'https://' },
    { k: 'notes', label: 'Notes', type: 'textarea', full: true },
  ] },
};

// ---------------------------------------------------------------- sheet + forms
const sheet = $('#sheet');
function openSheet(html) { sheet.innerHTML = html; if (!sheet.open) sheet.showModal(); }
function closeSheet() { if (sheet.open) sheet.close(); }
sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });

function listOptions(f) {
  if (f.list) return f.list;
  if (f.listFrom === 'clinics') {
    const names = state.db.contacts.filter((c) => /vet|specialist/i.test(c.role || '')).map((c) => c.name);
    for (const v of state.db.visits) if (v.clinic) names.push(v.clinic);
    return [...new Set(names)];
  }
  return null;
}

function fieldHtml(f, v) {
  const val = v[f.k] ?? '';
  const id = `f_${f.k}`;
  const req = f.req ? 'required' : '';
  let input;
  switch (f.type) {
    case 'heading':
      return `<div class="field full form-heading"><h3>${esc(f.label)}</h3>${f.help ? `<div class="help">${esc(f.help)}</div>` : ''}</div>`;
    case 'dog': {
      const ds = dogs();
      if (ds.length <= 1) return `<input type="hidden" name="dogId" value="${esc(val || ds[0]?.id || '')}">`;
      input = `<select id="${id}" name="dogId" required><option value="">Choose a dog…</option>${ds.map((d) => `<option value="${d.id}" ${d.id === val ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>`;
      break;
    }
    case 'textarea':
      input = `<textarea id="${id}" name="${f.k}" rows="3" placeholder="${esc(f.placeholder || '')}" ${req}>${esc(val)}</textarea>`;
      break;
    case 'select':
      input = `<select id="${id}" name="${f.k}" ${req}>${f.options.map((o) => `<option value="${esc(o)}" ${o === val ? 'selected' : ''}>${o ? esc(o) : '—'}</option>`).join('')}</select>`;
      break;
    case 'checkbox':
      return `<div class="field ${f.full ? 'full' : ''}" data-field="${f.k}"><label class="check"><input type="checkbox" name="${f.k}" ${val ? 'checked' : ''}> ${esc(f.label)}</label></div>`;
    case 'photo':
      return `<div class="field full" data-field="photo"><label>Photo</label><div class="photo-field">
        ${v.photo ? `<img class="avatar lg" src="/uploads/${esc(v.photo)}" alt="">` : `<span class="avatar lg" style="--c:var(--accent)">${v.name ? esc(v.name[0]) : icon('dog')}</span>`}
        <input type="file" name="photoFile" accept="image/*"></div></div>`;
    default: {
      const opts = listOptions(f);
      const listAttr = opts ? `list="${id}_list"` : '';
      input = `<input id="${id}" name="${f.k}" type="${f.type || 'text'}" value="${esc(val)}" ${f.step ? `step="${f.step}"` : ''}
        ${f.type === 'number' ? 'inputmode="decimal"' : ''} placeholder="${esc(f.placeholder || '')}" ${listAttr} ${req} autocomplete="off">`;
      if (opts) input += `<datalist id="${id}_list">${opts.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`;
    }
  }
  return `<div class="field ${f.full || f.type === 'textarea' ? 'full' : ''}" data-field="${f.k}">
    <label for="${id}">${esc(f.label)}${f.req ? '' : ' <span class="muted small">(optional)</span>'}</label>${input}
    ${f.help ? `<div class="help">${esc(f.help)}</div>` : ''}</div>`;
}

function readForm(form, schema) {
  const v = {};
  for (const f of schema.fields) {
    if (f.type === 'photo') continue;
    const el = form.elements[f.k];
    if (!el) continue;
    if (f.type === 'checkbox') v[f.k] = el.checked;
    else if (f.type === 'number') v[f.k] = el.value === '' ? '' : Number(el.value);
    else v[f.k] = el.value.trim();
  }
  return v;
}

function applyShowIf(form, schema) {
  const v = readForm(form, schema);
  for (const f of schema.fields) {
    if (!f.showIf) continue;
    const wrap = form.querySelector(`[data-field="${f.k}"]`);
    if (wrap) wrap.hidden = !f.showIf(v);
  }
}

function sheetFrame(title, body, foot) {
  return `<div class="sheet-body">
    <div class="sheet-head"><h2>${title}</h2><button type="button" class="icon-btn" data-act="close" aria-label="Close">${icon('x')}</button></div>
    <div class="sheet-scroll">${body}</div>
    ${foot ? `<div class="sheet-foot">${foot}</div>` : ''}</div>`;
}

function openForm(col, item = null, defaults = {}, schemaKey = col) {
  const schema = SCHEMAS[schemaKey];
  if (!['dogs', 'contacts', 'settings'].includes(col) && !dogs().length) {
    toast('Add a dog first');
    return openForm('dogs');
  }
  const base = {};
  for (const f of schema.fields) if (f.def !== undefined) base[f.k] = typeof f.def === 'function' ? f.def() : f.def;
  if (schema.fields.includes(DOG_FIELD)) base.dogId = defaultDog();
  const v = item ? { ...item } : { ...base, ...defaults };
  const title = `${item ? 'Edit' : 'Add'} ${schema.title.toLowerCase()}`;

  openSheet(`<form id="form" class="sheet-body" style="max-height:inherit">${sheetFrame(title,
    `<div class="fields">${schema.fields.map((f) => fieldHtml(f, v)).join('')}</div>`,
    `${item && col !== 'settings' && (isAdmin() || item.authorId === state.me?.id) ? `<button type="button" class="btn ghost danger" data-act="del" data-col="${col}" data-id="${item.id}">Delete</button>` : ''}
     <span class="spacer"></span>
     <button type="button" class="btn ghost" data-act="close">Cancel</button>
     <button type="submit" class="btn primary">Save</button>`)}</form>`);

  const form = $('#form');
  applyShowIf(form, schema);
  form.addEventListener('change', () => applyShowIf(form, schema));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const data = readForm(form, schema);
      const photo = form.elements.photoFile?.files[0];
      if (photo) data.photo = (await uploadFile(photo, { dogId: item?.id || '', category: 'Profile photo' })).stored;
      const saved = item ? await updateItem(col, item.id, data) : await createItem(col, data);
      if (col === 'dogs' && !item) {
        state.dogId = saved.id; localStorage.setItem('dogId', saved.id);
        const pf = state.db.files.find((f) => f.stored === saved.photo);
        if (pf) await updateItem('files', pf.id, { dogId: saved.id });
      }
      closeSheet();
      toast('Saved');
      render();
    } catch (err) {
      toast(err.message, { error: true });
      btn.disabled = false;
    }
  });
}

function openQuickAdd() {
  if (!dogs().length) return openForm('dogs');
  const items = [
    ['visits', 'Vet visit', 'stethoscope'], ['weights', 'Weight', 'weight'], ['meds', 'Medication', 'pill'],
    ['records', 'Health note', 'notebook-pen'], ['vaccines', 'Vaccine', 'syringe'], ['care', 'Care routine', 'list-checks'],
    ['upload', 'Document / photo', 'paperclip'], ['insurance', 'Insurance', 'shield-check'], ['contacts', 'Contact', 'phone'],
  ];
  openSheet(sheetFrame('Add…', `<div class="action-grid">${items.map(([c, label, k]) =>
    `<button type="button" data-act="${c === 'upload' ? 'upload' : 'add'}" data-col="${c}"><span class="qa-icon">${icon(k)}</span>${label}</button>`).join('')}</div>`));
}

function openUpload() {
  if (!dogs().length) return openForm('dogs');
  const cats = ['Vet record', 'Lab results', 'Vaccine certificate', 'Prescription', 'Invoice / receipt', 'Insurance', 'Photo', 'Other'];
  const dogSel = dogs().length > 1
    ? `<div class="field"><label>Dog</label><select name="dogId" required><option value="">Choose a dog…</option>${dogs().map((d) => `<option value="${d.id}" ${d.id === defaultDog() ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>`
    : `<input type="hidden" name="dogId" value="${dogs()[0].id}">`;
  openSheet(`<form id="upForm" class="sheet-body" style="max-height:inherit">${sheetFrame('Add document',
    `<div class="fields">
      <div class="field full"><label>File</label><input type="file" name="file" required accept="image/*,application/pdf,.doc,.docx,.txt"><div class="help">Take a photo of paperwork or pick a PDF. Max 25 MB.</div></div>
      ${dogSel}
      <div class="field"><label>Category</label><select name="category">${cats.map((c) => `<option>${c}</option>`).join('')}</select></div>
      <div class="field"><label>Date</label><input type="date" name="date" value="${today()}"></div>
      <div class="field full"><label>Notes <span class="muted small">(optional)</span></label><input name="notes"></div>
    </div>`,
    `<span class="spacer"></span><button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary" type="submit">Upload</button>`)}</form>`);
  const form = $('#upForm');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true; btn.textContent = 'Uploading…';
    try {
      const el = form.elements;
      await uploadFile(el.file.files[0], { dogId: el.dogId.value, category: el.category.value, date: el.date.value, notes: el.notes.value.trim() });
      closeSheet(); toast('Uploaded');
      state.healthTab = 'docs';
      location.hash === '#/health' ? render() : (location.hash = '#/health');
    } catch (err) { toast(err.message, { error: true }); btn.disabled = false; btn.textContent = 'Upload'; }
  });
}

// ---------------------------------------------------------------- toast
let toastTimer;
function toast(msg, { error = false, undo = null } = {}) {
  const t = $('#toast');
  t.className = `toast show${error ? ' err' : ''}`;
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
  if (undo) t.querySelector('button').onclick = async () => { t.className = 'toast'; await undo(); render(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, undo ? 5000 : 2200);
}

// ---------------------------------------------------------------- shared renderers
function eventRow(ev) {
  return `<div class="list-item" data-act="edit" data-col="${ev.col}" data-id="${ev.id}">
    ${kindIcon(ev.kind)}
    <div class="grow"><div>${esc(ev.title)}</div>${dogTag(ev.dogId)}</div>
    <div class="when">${ev.time ? `${fmtTime(ev.time)} · ` : ''}${daysUntil(ev.date) <= 6 && daysUntil(ev.date) >= 0 ? rel(ev.date) : fmtShort(ev.date)}</div>
  </div>`;
}
const emptyBox = (text, btn = '') => `<div class="empty">${text}${btn ? `<div>${btn}</div>` : ''}</div>`;
const addBtn = (col, label, preset) => `<button class="btn primary sm" data-act="add" data-col="${col}" ${preset ? `data-preset='${esc(JSON.stringify(preset))}'` : ''}>${icon('plus')}${label}</button>`;

function medLine(m) {
  return `${esc(m.name)}${m.dose ? ` <span class="muted">· ${esc(m.dose)}</span>` : ''} <span class="muted small">· ${esc((m.frequency || '').toLowerCase())}</span>`;
}

function latestWeight(dogId) {
  return state.db.weights.filter((w) => w.dogId === dogId).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
}

// ---------------------------------------------------------------- views
function viewWelcome() {
  return `<div class="card" style="text-align:center;padding:32px 20px;margin-top:20px">
    <img src="/icon.svg" alt="" style="width:64px;height:64px;border-radius:16px">
    <h1 style="margin-top:14px">Welcome to DogTracker</h1>
    <p class="muted">One place for meds, vet visits, weight, grooming, insurance and everything else about your dogs.</p>
    <button class="btn primary" data-act="add" data-col="dogs">${icon('plus')}Add your first dog</button>
  </div>`;
}

function viewHome() {
  if (!dogs().length) return viewWelcome();
  const t = today();

  // Things that need doing now.
  const attention = [];
  for (const c of scoped('care')) {
    const n = careNext(c);
    if (n && n <= t) attention.push({ sort: n, html: attnRow('care', c, `${c.name}`, n <= t && n !== t ? `Overdue · was due ${fmtShort(n)}` : 'Due today', `<button class="btn sm done" data-act="care-done" data-id="${c.id}">${icon('check')}Done</button>`) });
  }
  for (const m of scoped('meds').filter(medActive)) {
    const n = medNextDue(m);
    if (n && n <= t) attention.push({ sort: n, html: attnRow('med', m, `${m.name}${m.dose ? ` · ${m.dose}` : ''}`, n === t ? 'Dose due today' : `Dose was due ${fmtShort(n)}`, `<button class="btn sm done" data-act="med-given" data-id="${m.id}">${icon('check')}Given</button>`, 'meds') });
    if (m.refillDate && daysUntil(m.refillDate) <= 7) attention.push({ sort: m.refillDate, html: attnRow('med', m, `Refill ${m.name}`, daysUntil(m.refillDate) < 0 ? `Was due ${fmtShort(m.refillDate)}` : `Refill ${rel(m.refillDate)}`, '', 'meds') });
  }
  for (const v of currentVaccines()) {
    if (v.expires && daysUntil(v.expires) <= 30) attention.push({ sort: v.expires, html: attnRow('vaccine', v, `${v.name} vaccine`, daysUntil(v.expires) < 0 ? `Expired ${fmtShort(v.expires)}` : `Due ${rel(v.expires)}`, '', 'vaccines') });
  }
  attention.sort((a, b) => a.sort.localeCompare(b.sort));

  const upcoming = eventsBetween(addDays(t, 1), addDays(t, 30)).slice(0, 12);

  const dogCards = scopedDogs().map((d) => {
    const w = latestWeight(d.id);
    const meds = state.db.meds.filter((m) => m.dogId === d.id && medActive(m));
    const nextVisit = state.db.visits.filter((v) => v.dogId === d.id && v.date >= t).sort((a, b) => a.date.localeCompare(b.date))[0];
    const lastVisit = state.db.visits.filter((v) => v.dogId === d.id && v.date < t).sort((a, b) => b.date.localeCompare(a.date))[0];
    return `<div class="card">
      <div class="card-row tap" data-act="edit" data-col="dogs" data-id="${d.id}">
        ${avatar(d, 'lg')}
        <div class="grow"><h2>${esc(d.name)}</h2><div class="card-sub">${[d.breed, ageOf(d.birthday), d.sex].filter(Boolean).map(esc).join(' · ')}</div></div>
      </div>
      <dl class="kv">
        <dt>Weight</dt><dd>${w ? `${esc(w.weight)} ${esc(w.unit || 'lb')} <span class="muted small">· ${fmtShort(w.date)}</span>` : '<span class="muted">—</span>'}</dd>
        <dt>Next vet</dt><dd>${nextVisit ? `${fmtShort(nextVisit.date)}${nextVisit.time ? ` ${fmtTime(nextVisit.time)}` : ''} · ${esc(nextVisit.reason)}` : '<span class="muted">None scheduled</span>'}</dd>
        <dt>Last vet</dt><dd>${lastVisit ? `${fmtShort(lastVisit.date)} · ${esc(lastVisit.reason)}` : '<span class="muted">—</span>'}</dd>
        ${d.allergies ? `<dt>Allergies</dt><dd>${esc(d.allergies)}</dd>` : ''}
      </dl>
      <div style="margin-top:10px"><div class="small muted" style="font-weight:700">CURRENT MEDS</div>
        ${meds.length ? meds.map((m) => `<div class="tap" data-act="edit" data-col="meds" data-id="${m.id}" style="padding:4px 0">${medLine(m)}</div>`).join('') : '<div class="muted small">None</div>'}
      </div>
    </div>`;
  }).join('');

  return `
    <div class="home-cols">
      <div>
        <div class="section">
          <h2>Needs attention</h2>
          ${attention.length ? `<div class="stack">${attention.map((a) => a.html).join('')}</div>` : `<div class="card muted row">${icon('check')} All caught up.</div>`}
        </div>
        <div class="section">
          <h2>Next 30 days <a class="small" href="#/calendar">Calendar →</a></h2>
          ${upcoming.length ? `<div class="stack">${upcoming.map(eventRow).join('')}</div>` : emptyBox('Nothing coming up.', addBtn('visits', 'Vet visit'))}
        </div>
      </div>
      <div>
        <div class="section"><h2>${multiDog() ? 'Your dogs' : 'At a glance'}</h2><div class="stack">${dogCards}</div></div>
        <div class="section">
          <h2>Quick log</h2>
          <div class="preset-chips">
            <button class="btn sm" data-act="add" data-col="weights">${icon('weight')}Weight</button>
            <button class="btn sm" data-act="add" data-col="visits">${icon('stethoscope')}Vet visit</button>
            <button class="btn sm" data-act="add" data-col="records">${icon('notebook-pen')}Note</button>
            <button class="btn sm" data-act="upload">${icon('paperclip')}Document</button>
          </div>
        </div>
      </div>
    </div>`;
}

function attnRow(kind, x, title, sub, action, col = kind) {
  const c = col === 'med' ? 'meds' : col === 'vaccine' ? 'vaccines' : col;
  return `<div class="list-item" data-act="edit" data-col="${c}" data-id="${x.id}">
    ${kindIcon(kind)}
    <div class="grow"><div>${esc(title)}</div><div class="small" style="color:var(--danger)">${esc(sub)}</div>${dogTag(x.dogId)}</div>
    ${action}
  </div>`;
}

function viewCalendar() {
  const [y, m] = state.calMonth.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const gridStart = addDays(iso(first), -first.getDay());
  const gridEnd = addDays(gridStart, 41);
  const evs = eventsBetween(gridStart, gridEnd);
  const byDate = {};
  for (const e of evs) (byDate[e.date] ||= []).push(e);
  const t = today();
  const sel = state.calSel;

  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = addDays(gridStart, i);
    const list = byDate[d] || [];
    const cls = ['cal-day', d.slice(0, 7) !== state.calMonth && 'out', d === t && 'today', d === sel && 'sel'].filter(Boolean).join(' ');
    cells += `<button type="button" class="${cls}" data-act="cal-day" data-date="${d}" aria-label="${fmtD(d)}, ${list.length} items">
      <span class="num">${Number(d.slice(8))}</span>
      <span class="dots">${list.slice(0, 4).map((e) => `<span class="kind-dot k-${e.kind}"></span>`).join('')}</span>
      <span class="labels">${list.slice(0, 3).map((e) => `<span class="k-${e.kind}">${esc(e.title)}</span>`).join('')}${list.length > 3 ? `<span class="more">+${list.length - 3} more</span>` : ''}</span>
    </button>`;
    if (i === 34 && addDays(gridStart, 35).slice(0, 7) !== state.calMonth) break; // 5-week months
  }

  const selEvents = eventsBetween(sel, sel);
  const monthName = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const legend = [['vet', 'Vet'], ['care', 'Care'], ['med', 'Meds'], ['vaccine', 'Vaccines'], ['insurance', 'Insurance'], ['birthday', 'Birthdays']]
    .map(([k, l]) => `<span><span class="kind-dot k-${k}"></span>${l}</span>`).join('');

  return `<div class="cal-wrap">
    <div>
      <div class="cal-head">
        <h1>${monthName}</h1>
        <button class="btn sm" data-act="cal-today">Today</button>
        <button class="icon-btn" data-act="cal-move" data-n="-1" aria-label="Previous month">${icon('chevron-left')}</button>
        <button class="icon-btn" data-act="cal-move" data-n="1" aria-label="Next month">${icon('chevron-right')}</button>
      </div>
      <div class="cal-grid">
        ${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => `<div class="cal-dow">${d}</div>`).join('')}
        ${cells}
      </div>
      <div class="legend">${legend}</div>
    </div>
    <div class="cal-agenda section">
      <h2>${fmtD(sel, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
      ${selEvents.length ? `<div class="stack">${selEvents.map(eventRow).join('')}</div>` : '<div class="muted" style="padding:6px 0 10px">Nothing on this day.</div>'}
      <div class="preset-chips">${addBtn('visits', 'Appointment', { date: sel })}</div>
    </div>
  </div>`;
}

function viewCare() {
  const items = scoped('care').sort((a, b) => (careNext(a) || '0').localeCompare(careNext(b) || '0'));
  const existing = new Set(scoped('care').map((c) => c.name.toLowerCase()));
  const presets = CARE_PRESETS.filter(([n]) => multiDog() || !existing.has(n.toLowerCase()));
  const cards = items.map((c) => {
    const n = careNext(c);
    const hist = (c.history || []).slice(-3).reverse();
    return `<div class="card tap" data-act="edit" data-col="care" data-id="${c.id}">
      <div class="card-row">
        <div class="grow">
          <div class="card-title">${esc(c.name)}</div>
          ${dogTag(c.dogId)}
          <div class="card-sub">${c.lastDone ? `Last: ${fmtShort(c.lastDone)} (${rel(c.lastDone)})` : 'Never logged'} · every ${esc(c.intervalDays)} days</div>
          ${hist.length ? `<div class="small muted">Before: ${hist.map(fmtShort).join(', ')}</div>` : ''}
          <div style="margin-top:6px">${statusPill(n)}</div>
        </div>
        <button class="btn done" data-act="care-done" data-id="${c.id}">${icon('check')}Done</button>
      </div>
    </div>`;
  }).join('');
  return `<div class="page-head"><h1>Care</h1>${addBtn('care', 'Routine')}</div>
    <p class="muted small" style="margin-top:-8px">Recurring things like nail trims and grooming. Tap <b>Done</b> when it happens and the next due date updates itself.</p>
    ${items.length ? `<div class="grid two">${cards}</div>` : emptyBox('No routines yet. Start with one of these:')}
    ${presets.length ? `<div class="section"><h3 class="muted small">QUICK ADD</h3><div class="preset-chips">${presets.map(([n, d]) => `<button class="btn sm" data-act="add" data-col="care" data-preset='${esc(JSON.stringify({ name: n, intervalDays: d }))}'>${icon('plus')}${n}</button>`).join('')}</div></div>` : ''}`;
}

function viewMeds() {
  const all = scoped('meds');
  const active = all.filter(medActive).sort((a, b) => a.name.localeCompare(b.name));
  const past = all.filter((m) => !medActive(m)).sort((a, b) => (b.endDate || '').localeCompare(a.endDate || ''));
  const card = (m) => {
    const next = medActive(m) ? medNextDue(m) : null;
    return `<div class="card tap" data-act="edit" data-col="meds" data-id="${m.id}">
      <div class="card-row">
        <div class="grow">
          <div class="card-title">${esc(m.name)}${m.dose ? ` <span class="muted" style="font-weight:500">· ${esc(m.dose)}</span>` : ''}</div>
          ${dogTag(m.dogId)}
          <div class="card-sub">${esc(m.frequency || '')}${m.frequency === 'Every N days' ? ` (${esc(m.everyDays)})` : ''}${m.reason ? ` · for ${esc(m.reason)}` : ''}</div>
          ${next ? `<div style="margin-top:6px">${statusPill(next, 3)} <span class="small muted">next dose ${fmtShort(next)}</span></div>` : ''}
        </div>
        ${next ? `<button class="btn done" data-act="med-given" data-id="${m.id}">${icon('check')}Given</button>` : ''}
      </div>
      <dl class="kv">
        ${m.startDate ? `<dt>Started</dt><dd>${fmtD(m.startDate)}</dd>` : ''}
        ${m.endDate ? `<dt>Ends</dt><dd>${fmtD(m.endDate)}</dd>` : ''}
        ${m.refillDate ? `<dt>Refill</dt><dd>${fmtD(m.refillDate)}${m.refillsLeft !== '' && m.refillsLeft != null ? ` · ${esc(m.refillsLeft)} left` : ''}</dd>` : ''}
        ${m.prescribedBy ? `<dt>Prescriber</dt><dd>${esc(m.prescribedBy)}</dd>` : ''}
        ${m.pharmacy ? `<dt>Pharmacy</dt><dd>${esc(m.pharmacy)}</dd>` : ''}
      </dl>
      ${m.instructions ? `<div class="notes">${esc(m.instructions)}</div>` : ''}
    </div>`;
  };
  return `<div class="page-head"><h1>Medications</h1>${addBtn('meds', 'Medication')}</div>
    ${active.length ? `<div class="grid two">${active.map(card).join('')}</div>` : emptyBox('No current medications.')}
    ${past.length ? `<details class="section"><summary>Past medications (${past.length})</summary><div class="grid two">${past.map(card).join('')}</div></details>` : ''}`;
}

function viewHealth() {
  const tabs = [['visits', 'Vet visits'], ['vaccines', 'Vaccines'], ['weight', 'Weight'], ['history', 'History'], ['docs', 'Documents']];
  const body = { visits: healthVisits, vaccines: healthVaccines, weight: healthWeight, history: healthHistory, docs: healthDocs }[state.healthTab]();
  return `<div class="page-head"><h1>Health</h1></div>
    <div class="tabs">${tabs.map(([k, l]) => `<button class="${state.healthTab === k ? 'active' : ''}" data-act="tab" data-tab="${k}">${l}</button>`).join('')}</div>
    ${body}`;
}

function healthVisits() {
  const t = today();
  const all = scoped('visits');
  const upcoming = all.filter((v) => v.date >= t).sort((a, b) => a.date.localeCompare(b.date));
  const past = all.filter((v) => v.date < t).sort((a, b) => b.date.localeCompare(a.date));
  const card = (v) => `<div class="card tap" data-act="edit" data-col="visits" data-id="${v.id}">
    <div class="card-row"><div class="grow">
      <div class="small muted">${fmtD(v.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}${v.time ? ` · ${fmtTime(v.time)}` : ''}</div>
      <div class="card-title">${esc(v.reason)}</div>
      ${dogTag(v.dogId)}
      <div class="card-sub">${[v.type, v.clinic, v.vet].filter(Boolean).map(esc).join(' · ')}</div>
    </div>${v.cost !== '' && v.cost != null ? `<div class="muted">${money(v.cost)}</div>` : ''}</div>
    ${v.notes ? `<div class="notes">${esc(v.notes)}</div>` : ''}
    ${v.followUp ? `<div class="small" style="margin-top:6px">Follow-up: ${fmtD(v.followUp)}</div>` : ''}
  </div>`;
  const yearCost = past.filter((v) => v.date.slice(0, 4) === t.slice(0, 4)).reduce((s, v) => s + (Number(v.cost) || 0), 0);
  return `<div class="row" style="margin-bottom:12px"><span class="muted small">${yearCost ? `Spent at the vet this year: <b>${money(yearCost)}</b>` : ''}</span><span class="spacer"></span>${addBtn('visits', 'Visit')}</div>
    ${upcoming.length ? `<h3 class="muted small" style="margin-bottom:8px">UPCOMING</h3><div class="grid two">${upcoming.map(card).join('')}</div>` : ''}
    <h3 class="muted small" style="margin:18px 0 8px">PAST</h3>
    ${past.length ? `<div class="grid two">${past.map(card).join('')}</div>` : emptyBox('No visits logged yet.')}`;
}

function healthVaccines() {
  const current = currentVaccines().sort((a, b) => (a.expires || '9').localeCompare(b.expires || '9'));
  const currentIds = new Set(current.map((v) => v.id));
  const older = scoped('vaccines').filter((v) => !currentIds.has(v.id)).sort((a, b) => (b.dateGiven || '').localeCompare(a.dateGiven || ''));
  const row = (v, showStatus) => `<div class="list-item" data-act="edit" data-col="vaccines" data-id="${v.id}">
    ${kindIcon('vaccine')}
    <div class="grow"><div class="card-title">${esc(v.name)}</div>${dogTag(v.dogId)}
      <div class="small muted">Given ${v.dateGiven ? fmtD(v.dateGiven) : '—'}${v.expires ? ` · due ${fmtD(v.expires)}` : ''}</div></div>
    ${showStatus && v.expires ? statusPill(v.expires, 30) : ''}
  </div>`;
  return `<div class="row" style="margin-bottom:12px"><span class="spacer"></span>${addBtn('vaccines', 'Vaccine')}</div>
    ${current.length ? `<div class="stack">${current.map((v) => row(v, true)).join('')}</div>` : emptyBox('No vaccines logged yet. Your vet\'s records or invoice will list them.')}
    ${older.length ? `<details class="section"><summary>Earlier records (${older.length})</summary><div class="stack">${older.map((v) => row(v, false)).join('')}</div></details>` : ''}`;
}

const toUnit = (w, from, to) => (from === to ? w : to === 'kg' ? w / 2.20462 : w * 2.20462);
function weightChart(entries) {
  if (entries.length < 2) return '';
  const unit = entries.at(-1).unit || 'lb';
  const pts = entries.map((e) => ({ t: parseD(e.date).getTime(), w: toUnit(Number(e.weight), e.unit || 'lb', unit) }));
  const W = 320, H = 140, L = 34, R = 10, T = 10, B = 22;
  let lo = Math.min(...pts.map((p) => p.w)), hi = Math.max(...pts.map((p) => p.w));
  const padW = Math.max((hi - lo) * 0.15, 1); lo -= padW; hi += padW;
  const t0 = pts[0].t, t1 = pts.at(-1).t || t0 + 1;
  const x = (t) => L + ((t - t0) / Math.max(t1 - t0, 1)) * (W - L - R);
  const y = (w) => T + (1 - (w - lo) / (hi - lo)) * (H - T - B);
  const line = pts.map((p) => `${x(p.t).toFixed(1)},${y(p.w).toFixed(1)}`).join(' ');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight over time">
    <line class="grid-line" x1="${L}" x2="${W - R}" y1="${y(hi - padW)}" y2="${y(hi - padW)}"/>
    <line class="grid-line" x1="${L}" x2="${W - R}" y1="${y(lo + padW)}" y2="${y(lo + padW)}"/>
    <text x="2" y="${y(hi - padW) + 3}">${(hi - padW).toFixed(1)}</text>
    <text x="2" y="${y(lo + padW) + 3}">${(lo + padW).toFixed(1)}</text>
    <polyline class="line" points="${line}"/>
    ${pts.map((p) => `<circle class="pt" r="3" cx="${x(p.t).toFixed(1)}" cy="${y(p.w).toFixed(1)}"/>`).join('')}
    <text x="${L}" y="${H - 6}">${fmtD(entries[0].date, { month: 'short', year: '2-digit' })}</text>
    <text x="${W - R}" y="${H - 6}" text-anchor="end">${fmtD(entries.at(-1).date, { month: 'short', year: '2-digit' })}</text>
  </svg>`;
}

function healthWeight() {
  const sections = scopedDogs().map((d) => {
    const entries = state.db.weights.filter((w) => w.dogId === d.id).sort((a, b) => a.date.localeCompare(b.date));
    const last = entries.at(-1), prev = entries.at(-2);
    let change = '';
    if (last && prev) {
      const diff = Number(last.weight) - toUnit(Number(prev.weight), prev.unit || 'lb', last.unit || 'lb');
      change = `<span class="muted small">${diff >= 0 ? '+' : ''}${diff.toFixed(1)} ${esc(last.unit || 'lb')} since ${fmtShort(prev.date)}</span>`;
    }
    return `<div class="card">
      <div class="row">${multiDog() ? avatar(d) : ''}<div class="grow">${multiDog() ? `<div class="card-title">${esc(d.name)}</div>` : ''}
        <div class="stat">${last ? `${esc(last.weight)} ${esc(last.unit || 'lb')}` : '—'}</div>${change}</div>
        ${addBtn('weights', 'Weigh-in', { dogId: d.id })}</div>
      ${weightChart(entries)}
      ${entries.length ? `<details style="margin-top:6px"><summary>All entries (${entries.length})</summary><div class="stack">${entries.slice().reverse().map((w) =>
        `<div class="list-item" data-act="edit" data-col="weights" data-id="${w.id}"><div class="grow">${esc(w.weight)} ${esc(w.unit || 'lb')}${w.notes ? ` <span class="muted small">· ${esc(w.notes)}</span>` : ''}</div><div class="when">${fmtD(w.date)}</div></div>`).join('')}</div></details>` : '<div class="muted small" style="margin-top:8px">No weigh-ins yet.</div>'}
    </div>`;
  });
  return `<div class="grid two">${sections.join('')}</div>`;
}

function healthHistory() {
  const items = scoped('records').sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return `<div class="row" style="margin-bottom:12px"><span class="muted small">Diagnoses, surgeries, allergies, anything worth remembering.</span><span class="spacer"></span>${addBtn('records', 'Note')}</div>
    ${items.length ? `<div class="stack">${items.map((r) => `<div class="card tap" data-act="edit" data-col="records" data-id="${r.id}">
      <div class="row"><span class="pill">${esc(r.type || 'Note')}</span><span class="small muted">${fmtD(r.date)}</span><span class="spacer"></span>${dogTag(r.dogId)}</div>
      <div class="card-title" style="margin-top:6px">${esc(r.title)}</div>
      ${r.details ? `<div class="notes">${esc(r.details)}</div>` : ''}</div>`).join('')}</div>` : emptyBox('Nothing here yet.')}`;
}

function healthDocs() {
  const files = scoped('files').filter((f) => f.category !== 'Profile photo').sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const size = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.ceil(n / 1e3)} KB`);
  return `<div class="row" style="margin-bottom:12px"><span class="muted small">Vet records, lab results, receipts, certificates.</span><span class="spacer"></span><button class="btn primary sm" data-act="upload">${icon('upload')}Upload</button></div>
    ${files.length ? `<div class="stack">${files.map((f) => `<div class="list-item">
      <span class="file-icon">${icon(/\.(png|jpe?g|gif|webp|heic)$/i.test(f.stored) ? 'image' : /\.pdf$/i.test(f.stored) ? 'file-text' : 'paperclip')}</span>
      <div class="grow"><a href="/uploads/${esc(f.stored)}" target="_blank" rel="noopener" style="font-weight:600;overflow-wrap:anywhere">${esc(f.name)}</a>
        <div class="small muted">${esc(f.category)} · ${fmtD(f.date)} · ${size(f.size)}</div>${f.notes ? `<div class="small">${esc(f.notes)}</div>` : ''}${dogTag(f.dogId)}</div>
      <button class="icon-btn" data-act="del" data-col="files" data-id="${f.id}" aria-label="Delete ${esc(f.name)}">${icon('trash-2')}</button>
    </div>`).join('')}</div>` : emptyBox('No documents yet. Snap a photo of the vet paperwork and keep it here.')}`;
}

function viewMore() {
  const pol = scoped('insurance');
  const contacts = state.db.contacts.slice().sort((a, b) => (a.role || '').localeCompare(b.role || '') || a.name.localeCompare(b.name));
  const link = (url) => (url ? `<a href="${esc(/^https?:\/\//i.test(url) ? url : `https://${url}`)}" target="_blank" rel="noopener">${esc(url.replace(/^https?:\/\//, ''))}</a>` : '');
  return `
    <div class="section" style="margin-top:0">
      <h2>Dogs ${addBtn('dogs', 'Dog')}</h2>
      ${dogs().length ? `<div class="grid two">${dogs().map((d) => `<div class="card tap" data-act="edit" data-col="dogs" data-id="${d.id}">
        <div class="card-row">${avatar(d, 'lg')}<div class="grow"><div class="card-title">${esc(d.name)}</div><div class="card-sub">${[d.breed, ageOf(d.birthday)].filter(Boolean).map(esc).join(' · ')}</div></div></div>
        <dl class="kv">
          ${d.birthday ? `<dt>Birthday</dt><dd>${fmtD(d.birthday)}</dd>` : ''}
          ${d.sex ? `<dt>Sex</dt><dd>${esc(d.sex)}${d.fixed === 'Yes' ? (d.sex === 'Female' ? ', spayed' : ', neutered') : ''}</dd>` : ''}
          ${d.color ? `<dt>Color</dt><dd>${esc(d.color)}</dd>` : ''}
          ${d.microchip ? `<dt>Microchip</dt><dd>${esc(d.microchip)}</dd>` : ''}
          ${d.license ? `<dt>License</dt><dd>${esc(d.license)}</dd>` : ''}
          ${d.diet ? `<dt>Diet</dt><dd>${esc(d.diet)}</dd>` : ''}
          ${d.allergies ? `<dt>Allergies</dt><dd>${esc(d.allergies)}</dd>` : ''}
        </dl>${d.notes ? `<div class="notes">${esc(d.notes)}</div>` : ''}</div>`).join('')}</div>` : emptyBox('No dogs yet.')}
    </div>

    ${peopleSection()}

    ${aiSection()}

    <div class="section">
      <h2>Insurance ${addBtn('insurance', 'Policy')}</h2>
      ${pol.length ? `<div class="grid two">${pol.map((p) => `<div class="card tap" data-act="edit" data-col="insurance" data-id="${p.id}">
        <div class="card-title">${esc(p.provider)}${p.plan ? ` <span class="muted" style="font-weight:500">· ${esc(p.plan)}</span>` : ''}</div>${dogTag(p.dogId)}
        <dl class="kv">
          ${p.policyNumber ? `<dt>Policy #</dt><dd>${esc(p.policyNumber)}</dd>` : ''}
          ${p.premium !== '' && p.premium != null ? `<dt>Premium</dt><dd>${money(p.premium)}/mo</dd>` : ''}
          ${p.deductible !== '' && p.deductible != null ? `<dt>Deductible</dt><dd>${money(p.deductible)}</dd>` : ''}
          ${p.reimbursement !== '' && p.reimbursement != null ? `<dt>Reimburses</dt><dd>${esc(p.reimbursement)}%</dd>` : ''}
          ${p.annualLimit ? `<dt>Annual limit</dt><dd>${esc(p.annualLimit)}</dd>` : ''}
          ${p.renewalDate ? `<dt>Renews</dt><dd>${fmtD(p.renewalDate)}</dd>` : ''}
          ${p.phone ? `<dt>Claims</dt><dd><a href="tel:${esc(p.phone)}">${esc(p.phone)}</a></dd>` : ''}
          ${p.website ? `<dt>Website</dt><dd>${link(p.website)}</dd>` : ''}
        </dl>
        ${p.claimsInfo ? `<div class="notes"><b>Filing a claim:</b> ${esc(p.claimsInfo)}</div>` : ''}
        ${p.notes ? `<div class="notes muted">${esc(p.notes)}</div>` : ''}</div>`).join('')}</div>` : emptyBox('No policies saved.')}
    </div>

    <div class="section">
      <h2>Contacts ${addBtn('contacts', 'Contact')}</h2>
      ${contacts.length ? `<div class="grid two">${contacts.map((c) => `<div class="card tap" data-act="edit" data-col="contacts" data-id="${c.id}">
        <div class="row"><div class="grow"><div class="card-title">${esc(c.name)}</div><div class="card-sub">${esc(c.role || '')}</div></div>
          ${c.phone ? `<a class="btn sm" href="tel:${esc(c.phone)}">${icon('phone')}Call</a>` : ''}</div>
        <dl class="kv">
          ${c.phone ? `<dt>Phone</dt><dd>${esc(c.phone)}</dd>` : ''}
          ${c.email ? `<dt>Email</dt><dd><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></dd>` : ''}
          ${c.address ? `<dt>Address</dt><dd><a href="https://maps.google.com/?q=${encodeURIComponent(c.address)}" target="_blank" rel="noopener">${esc(c.address)}</a></dd>` : ''}
          ${c.website ? `<dt>Web</dt><dd>${link(c.website)}</dd>` : ''}
        </dl>${c.notes ? `<div class="notes">${esc(c.notes)}</div>` : ''}</div>`).join('')}</div>` : emptyBox('Save your vet, the emergency clinic, groomer and so on.')}
    </div>

    <div class="section">
      <h2>Backup</h2>
      <div class="card">
        <p class="muted small" style="margin-top:0">Everything is stored in a SQLite database on your server, which also saves an automatic daily copy (the last 14 days). You can download your own copy too.</p>
        <div class="row" style="flex-wrap:wrap">
          <button class="btn" data-act="export">⬇️ Download backup</button>
          <button class="btn ghost" data-act="import">Restore from backup…</button>
        </div>
        <p class="muted small" style="margin-bottom:0">Downloads include all records but not uploaded files, which live in the <code>uploads</code> folder of the data volume.</p>
      </div>
    </div>

    <div class="section">
      <h2>Account</h2>
      <div class="card row"><div class="grow" style="overflow-wrap:anywhere">Signed in as <b>${esc(state.me.email)}</b></div><button class="btn" data-act="logout">Sign out</button></div>
    </div>`;
}

// ---------------------------------------------------------------- care plan (what sitters see)
const nl = (s) => esc(s).replace(/\n/g, '<br>');
const accessText = (u) => [u.accessStart && `from ${fmtD(u.accessStart)}`, u.accessEnd && `through ${fmtD(u.accessEnd)}`].filter(Boolean).join(' ');

function viewPlan() {
  const sitter = !isAdmin();
  const t = today();
  const settings = state.db.settings[0] || {};
  const planDogs = sitter ? dogs() : scopedDogs();
  const names = planDogs.map((d) => d.name).join(' & ');

  const intro = sitter
    ? `<div class="card plan-hero"><h1>Hi${state.me.name ? ` ${esc(state.me.name)}` : ''}!</h1>
        <p>Thanks for looking after ${esc(names || 'the dogs')}. Everything you need is on this page.</p>
        ${state.me.accessEnd || state.me.accessStart ? `<div class="small muted">Your access: ${esc(accessText(state.me))}</div>` : ''}</div>`
    : `<div class="page-head"><h1>Care plan</h1><button class="btn primary sm" data-act="invite">${icon('user-plus')}Invite a sitter</button></div>
       <p class="muted small" style="margin-top:-8px">This is exactly what a sitter sees. Edit the care plan in each dog's profile, and the house notes below.</p>`;

  const section = (ic, title, body) => (body ? `<div class="plan-block"><h3>${icon(ic)}${title}</h3><div>${body}</div></div>` : '');

  const dogCards = planDogs.map((d) => {
    const meds = state.db.meds.filter((m) => m.dogId === d.id && medActive(m));
    const care = state.db.care.filter((c) => c.dogId === d.id).filter((c) => { const n = careNext(c); return !n || daysUntil(n) <= 14; });
    const visits = state.db.visits.filter((v) => v.dogId === d.id && v.date >= t).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3);
    const ins = state.db.insurance.filter((p) => p.dogId === d.id);
    const docs = state.db.files.filter((f) => f.dogId === d.id && f.category !== 'Profile photo');

    const medHtml = meds.map((m) => {
      const next = medNextDue(m);
      return `<div class="plan-item"><div class="grow"><b>${esc(m.name)}</b>${m.dose ? ` · ${esc(m.dose)}` : ''}
        <div class="small muted">${esc(m.frequency || '')}${m.reason ? ` · for ${esc(m.reason)}` : ''}</div>
        ${m.instructions ? `<div class="small">${nl(m.instructions)}</div>` : ''}
        ${next ? `<div style="margin-top:4px">${statusPill(next, 2)}</div>` : ''}</div>
        ${next ? `<button class="btn sm done" data-act="med-given" data-id="${m.id}">${icon('check')}Given</button>` : ''}</div>`;
    }).join('');
    const careHtml = care.map((c) => `<div class="plan-item"><div class="grow"><b>${esc(c.name)}</b>
        <div class="small muted">${c.lastDone ? `Last done ${fmtShort(c.lastDone)}` : ''}</div>${c.notes ? `<div class="small">${nl(c.notes)}</div>` : ''}
        <div style="margin-top:4px">${statusPill(careNext(c))}</div></div>
        <button class="btn sm done" data-act="care-done" data-id="${c.id}">${icon('check')}Done</button></div>`).join('');

    return `<div class="card plan-dog">
      <div class="card-row">${avatar(d, 'lg')}<div class="grow"><h2>${esc(d.name)}</h2>
        <div class="card-sub">${[d.breed, ageOf(d.birthday), d.sex, d.color].filter(Boolean).map(esc).join(' · ')}</div></div>
        ${sitter ? '' : `<button class="btn sm" data-act="edit" data-col="dogs" data-id="${d.id}">Edit</button>`}</div>
      ${d.allergies ? `<div class="alert">${icon('triangle-alert')}<div><b>Allergies:</b> ${nl(d.allergies)}</div></div>` : ''}
      ${section('utensils', 'Food & feeding', d.diet && nl(d.diet))}
      ${section('footprints', 'Walks & potty', d.exercise && nl(d.exercise))}
      ${section('dog', 'Behavior & quirks', d.behavior && nl(d.behavior))}
      ${section('pill', 'Medications', medHtml)}
      ${section('scissors', 'Care coming up', careHtml)}
      ${section('stethoscope', 'Vet appointments', visits.map((v) => `<div>${fmtD(v.date, { weekday: 'short', month: 'short', day: 'numeric' })}${v.time ? ` at ${fmtTime(v.time)}` : ''}: <b>${esc(v.reason)}</b>${v.clinic ? ` · ${esc(v.clinic)}` : ''}</div>`).join(''))}
      ${section('notebook-pen', 'Other notes', d.sitterNotes && nl(d.sitterNotes))}
      ${section('tag', 'ID & insurance', [
        d.microchip && `Microchip: <b>${esc(d.microchip)}</b>`,
        d.license && `License: ${esc(d.license)}`,
        ...ins.map((p) => `${esc(p.provider)}${p.policyNumber ? ` · policy <b>${esc(p.policyNumber)}</b>` : ''}${p.phone ? ` · <a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : ''}`),
      ].filter(Boolean).map((x) => `<div>${x}</div>`).join(''))}
      ${section('paperclip', 'Documents', docs.map((f) => `<div><a href="/uploads/${esc(f.stored)}" target="_blank" rel="noopener">${esc(f.name)}</a> <span class="small muted">${esc(f.category)}</span></div>`).join(''))}
    </div>`;
  }).join('');

  const vetFirst = (c) => (/emergency/i.test(c.role) ? 0 : /vet|specialist/i.test(c.role) ? 1 : 2);
  const contacts = state.db.contacts.slice().sort((a, b) => vetFirst(a) - vetFirst(b));
  const contactHtml = contacts.map((c) => `<div class="plan-item"><div class="grow"><b>${esc(c.name)}</b> <span class="small muted">${esc(c.role || '')}</span>
      ${c.address ? `<div class="small"><a href="https://maps.google.com/?q=${encodeURIComponent(c.address)}" target="_blank" rel="noopener">${esc(c.address)}</a></div>` : ''}
      ${c.notes ? `<div class="small muted">${esc(c.notes)}</div>` : ''}</div>
      ${c.phone ? `<a class="btn sm" href="tel:${esc(c.phone)}">${icon('phone')}Call</a>` : ''}</div>`).join('');

  const notes = state.db.records.filter((r) => r.type === 'Sitter note' && planDogs.some((d) => d.id === r.dogId))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, 20);
  const notesHtml = notes.map((r) => `<div class="list-item" ${isAdmin() || r.authorId === state.me.id ? `data-act="edit" data-col="records" data-schema="${isAdmin() ? 'records' : 'sitterNote'}" data-id="${r.id}"` : ''}>
      <div class="grow"><div>${esc(r.title)}</div>${r.details ? `<div class="small muted">${esc(r.details)}</div>` : ''}
      <div class="small muted">${esc(r.createdBy || '')}${planDogs.length > 1 ? ` · ${esc(dogName(r.dogId))}` : ''}</div></div>
      <div class="when">${r.createdAt ? new Date(r.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}</div></div>`).join('');

  return `${intro}
    <div class="plan-cols">
      <div class="stack">${dogCards || emptyBox('No dogs to show.')}</div>
      <div class="stack">
        <div class="card"><div class="row"><h2 class="grow card-h">${icon('house')}House notes</h2>${sitter ? '' : `<button class="btn sm" data-act="edit-settings">Edit</button>`}</div>
          ${settings.sitterNotes ? `<div class="notes">${nl(settings.sitterNotes)}</div>` : `<div class="muted small" style="margin-top:6px">${sitter ? 'None.' : 'Add the door code, Wi-Fi, where things are kept…'}</div>`}
          ${settings.emergencyPlan ? `<div class="alert danger" style="margin-top:12px">${icon('siren')}<div><b>In an emergency:</b><br>${nl(settings.emergencyPlan)}</div></div>` : ''}
        </div>
        <div class="card"><h2 class="card-h">${icon('phone')}Contacts</h2>${contactHtml ? `<div class="stack" style="margin-top:8px">${contactHtml}</div>` : '<div class="muted small">None yet.</div>'}</div>
        <div class="card"><div class="row"><h2 class="grow card-h">${icon('message-square')}Updates</h2><button class="btn primary sm" data-act="add" data-col="records" data-schema="sitterNote">${icon('plus')}Leave a note</button></div>
          <p class="small muted" style="margin:4px 0 8px">${sitter ? 'Let the family know how things are going.' : 'Notes your sitters leave show up here and in Health → History.'}</p>
          ${notesHtml ? `<div class="stack">${notesHtml}</div>` : ''}</div>
        ${sitter ? `<div class="row small muted" style="justify-content:center;gap:12px">Signed in as ${esc(state.me.email)} <button class="btn sm ghost" data-act="logout">Sign out</button></div>` : ''}
      </div>
    </div>`;
}

// ---------------------------------------------------------------- people & access
function userStatusPill(u) {
  if (u.role === 'admin') return '<span class="pill ok">Full access</span>';
  if (u.status === 'upcoming') return `<span class="pill soon">Starts ${fmtShort(u.accessStart)}</span>`;
  if (u.status === 'expired') return '<span class="pill">Ended</span>';
  return '<span class="pill ok">Sitting now</span>';
}

function peopleSection() {
  const users = state.users;
  const row = (u) => `<div class="list-item" data-act="edit-user" data-id="${u.id}">
    <span class="avatar" style="--c:${u.role === 'admin' ? 'var(--primary)' : 'var(--accent)'}">${esc((u.name || u.email)[0].toUpperCase())}</span>
    <div class="grow"><div style="font-weight:600;overflow-wrap:anywhere">${esc(u.name || u.email)}${u.id === state.me.id ? ' <span class="muted small">(you)</span>' : ''}</div>
      <div class="small muted" style="overflow-wrap:anywhere">${u.name ? `${esc(u.email)} · ` : ''}${u.role === 'admin' ? 'Family' : `Sitter for ${esc(u.dogIds.map(dogName).filter(Boolean).join(' & ') || '—')}`}${u.role === 'sitter' && accessText(u) ? ` · ${esc(accessText(u))}` : ''}</div>
      <div class="small muted">${u.lastLoginAt ? `Last signed in ${new Date(u.lastLoginAt).toLocaleDateString()}` : 'Hasn\'t signed in yet'}</div></div>
    ${userStatusPill(u)}</div>`;
  return `<div class="section">
    <h2>People & access <span class="row" style="gap:6px"><a class="btn sm" href="#/plan">View care plan</a><button class="btn primary sm" data-act="invite">${icon('user-plus')}Invite</button></span></h2>
    <p class="muted small" style="margin-top:-4px">Family members see and edit everything. Sitters only see the care plan for the dogs you pick, between the dates you set.</p>
    <div class="stack">${users.map(row).join('')}</div>
  </div>`;
}

function openUserForm(user = null, defaults = {}) {
  const u = user || { role: 'sitter', dogIds: dogs().map((d) => d.id), accessStart: today(), accessEnd: '', ...defaults };
  const self = user && user.id === state.me.id;
  openSheet(`<form id="userForm" class="sheet-body" style="max-height:inherit">${sheetFrame(user ? 'Edit access' : 'Invite someone',
    `<div class="fields">
      <div class="field"><label for="u_email">Email</label><input id="u_email" name="email" type="email" required autocomplete="off" value="${esc(u.email || '')}"></div>
      <div class="field"><label for="u_name">Name <span class="muted small">(optional)</span></label><input id="u_name" name="name" value="${esc(u.name || '')}" placeholder="e.g. Jamie"></div>
      <div class="field full"><label>Access</label>
        <div class="role-pick">
          <label class="role-opt"><input type="radio" name="role" value="sitter" ${u.role === 'sitter' ? 'checked' : ''} ${self ? 'disabled' : ''}><span><b>Sitter</b><br><span class="small muted">Sees the care plan only, for the dates below</span></span></label>
          <label class="role-opt"><input type="radio" name="role" value="admin" ${u.role === 'admin' ? 'checked' : ''}><span><b>Family</b><br><span class="small muted">Sees and edits everything, can invite others</span></span></label>
        </div></div>
      <div class="field full" data-sitter><label>Dogs</label><div class="preset-chips" style="margin-top:0">
        ${dogs().map((d) => `<label class="check chip-check"><input type="checkbox" name="dogIds" value="${d.id}" ${u.dogIds.includes(d.id) ? 'checked' : ''}> ${esc(d.name)}</label>`).join('')}</div></div>
      <div class="field" data-sitter><label for="u_start">Access starts</label><input id="u_start" type="date" name="accessStart" value="${esc(u.accessStart || '')}"><div class="help">Blank = right away</div></div>
      <div class="field" data-sitter><label for="u_end">Access ends</label><input id="u_end" type="date" name="accessEnd" value="${esc(u.accessEnd || '')}"><div class="help">Last day they can sign in. Blank = no end</div></div>
      ${!state.me.mailEnabled ? '<div class="field full"><div class="alert">Email isn\'t set up on the server yet, so invite links are written to the server log instead of being sent. See the README.</div></div>' : ''}
    </div>`,
    `${user && !self ? '<button type="button" class="btn ghost danger" data-act="del-user">Remove</button>' : ''}
     ${user ? '<button type="button" class="btn ghost" data-act="resend-invite">Send link</button>' : ''}
     <span class="spacer"></span>
     <button type="submit" class="btn primary">${user ? 'Save' : 'Send invite'}</button>`)}</form>`);
  const form = $('#userForm');
  const sync = () => { const sitter = form.elements.role.value === 'sitter'; form.querySelectorAll('[data-sitter]').forEach((el) => { el.hidden = !sitter; }); };
  sync();
  form.addEventListener('change', sync);
  form.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'del-user') {
      e.stopPropagation();
      if (!confirm(`Remove ${user.name || user.email}? They'll be signed out and lose access.`)) return;
      try { await request('DELETE', `/api/users/${user.id}`); state.users = state.users.filter((x) => x.id !== user.id); closeSheet(); toast('Removed'); render(); } catch (err) { toast(err.message, { error: true }); }
    }
    if (act === 'resend-invite') {
      e.stopPropagation();
      try { await request('POST', `/api/users/${user.id}/invite`); toast(`Sign-in link sent to ${user.email}`); } catch (err) { toast(err.message, { error: true }); }
    }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const el = form.elements;
    const body = {
      email: el.email.value.trim(),
      name: el.name.value.trim(),
      role: self ? 'admin' : el.role.value,
      dogIds: [...form.querySelectorAll('input[name=dogIds]:checked')].map((x) => x.value),
      accessStart: el.accessStart.value,
      accessEnd: el.accessEnd.value,
    };
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (user) {
        const saved = await request('PUT', `/api/users/${user.id}`, body);
        state.users = state.users.map((x) => (x.id === saved.id ? saved : x));
        if (saved.id === state.me.id) state.me = { ...state.me, ...saved };
        toast('Saved');
      } else {
        state.users.push(await request('POST', '/api/users', body));
        toast(`Invite sent to ${body.email}`);
      }
      closeSheet(); render();
    } catch (err) { toast(err.message, { error: true }); btn.disabled = false; }
  });
}

// ---------------------------------------------------------------- AI assistant access (API tokens + MCP)
function aiSection() {
  const list = state.tokens || [];
  return `<div class="section">
    <h2>AI assistant access <button class="btn primary sm" data-act="new-token">${icon('plus')}Connect an assistant</button></h2>
    <p class="muted small" style="margin-top:-4px">Let an AI agent (Claude Code, Claude Desktop or any MCP client) read your dogs' records and, if you allow it, log things for you, like "mark Biscuit's heartworm given".</p>
    ${list.length ? `<div class="stack">${list.map((t) => `<div class="list-item">
      <span class="qa-icon">${icon('message-square')}</span>
      <div class="grow"><div style="font-weight:600">${esc(t.name)}</div>
        <div class="small muted">…${esc(t.hint)} · created ${new Date(t.createdAt).toLocaleDateString()} by ${esc(t.createdBy || '')} · ${t.lastUsedAt ? `last used ${new Date(t.lastUsedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'never used'}</div></div>
      <span class="pill ${t.scope === 'write' ? 'soon' : 'ok'}">${t.scope === 'write' ? 'Read & change' : 'Read only'}</span>
      <button class="icon-btn" data-act="revoke-token" data-id="${t.id}" aria-label="Revoke ${esc(t.name)}">${icon('trash-2')}</button>
    </div>`).join('')}</div>` : ''}
  </div>`;
}

function openTokenForm() {
  openSheet(`<form id="tokenForm" class="sheet-body" style="max-height:inherit">${sheetFrame('Connect an AI assistant',
    `<div class="fields">
      <div class="field full"><label for="t_name">Name</label><input id="t_name" name="name" required placeholder="e.g. Claude on my laptop" autocomplete="off"></div>
      <div class="field full"><label>What can it do?</label><div class="role-pick">
        <label class="role-opt"><input type="radio" name="scope" value="read" checked><span><b>Read only</b><br><span class="small muted">Answer questions: what's due, med history, vet notes</span></span></label>
        <label class="role-opt"><input type="radio" name="scope" value="write"><span><b>Read & change</b><br><span class="small muted">Also log meds, care, weights and visits, and edit records</span></span></label>
      </div></div>
    </div>`,
    `<span class="spacer"></span><button type="button" class="btn ghost" data-act="close">Cancel</button><button type="submit" class="btn primary">Create token</button>`)}</form>`);
  $('#tokenForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const el = e.target.elements;
    try {
      const t = await request('POST', '/api/tokens', { name: el.name.value.trim(), scope: el.scope.value });
      state.tokens = [t, ...(state.tokens || [])];
      showTokenSetup(t);
      render();
    } catch (err) { toast(err.message, { error: true }); }
  });
}

function showTokenSetup(t) {
  const url = `${location.origin}/mcp`;
  const claudeCode = `claude mcp add --transport http dogtracker ${url} --header "Authorization: Bearer ${t.token}"`;
  const desktop = JSON.stringify({ mcpServers: { dogtracker: {
    command: 'npx',
    args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${AUTH_HEADER}'],
    env: { AUTH_HEADER: `Bearer ${t.token}` },
  } } }, null, 2);
  const block = (title, text, help = '') => `<div class="field full"><label>${title}</label>
    <div class="code-wrap"><pre class="code">${esc(text)}</pre><button type="button" class="btn sm" data-copy="${esc(text)}">Copy</button></div>
    ${help ? `<div class="help">${help}</div>` : ''}</div>`;
  openSheet(sheetFrame('Token created',
    `<div class="alert">${icon('triangle-alert')}<div>Copy this now. It won't be shown again. Anyone with it can ${t.scope === 'write' ? 'read and change' : 'read'} your dogs' records, so keep it private. You can revoke it any time.</div></div>
    <div class="fields" style="margin-top:14px">
      ${block('Token', t.token)}
      ${block('Claude Code: run this in a terminal', claudeCode)}
      ${block('Claude Desktop: add to claude_desktop_config.json', desktop, 'Settings → Developer → Edit Config. Needs Node.js installed. Restart Claude Desktop afterwards.')}
      ${block('Other MCP clients', `URL: ${url}\nHeader: Authorization: Bearer ${t.token}`, 'Streamable HTTP transport. The REST API at /api/… also accepts this header.')}
    </div>`,
    '<span class="spacer"></span><button type="button" class="btn primary" data-act="close">Done</button>'));
}

// ---------------------------------------------------------------- sign in
function showLogin() {
  document.body.className = 'logged-out';
  closeSheet();
  $('#main').innerHTML = `<div class="login-wrap"><div class="card login-card">
    <img src="/icon.svg" alt="" class="login-logo">
    <h1>DogTracker</h1>
    <div id="loginBody">
      <p class="muted">Enter your email and we'll send you a link to sign in. No password needed.</p>
      <form id="loginForm" class="stack">
        <div class="field"><label for="loginEmail" class="sr-only">Email</label>
          <input id="loginEmail" type="email" name="email" required autocomplete="email" inputmode="email" placeholder="you@example.com"></div>
        <button class="btn primary" type="submit">Email me a sign-in link</button>
      </form>
    </div>
  </div></div>`;
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = e.target.elements.email.value.trim();
    const btn = e.target.querySelector('button');
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      const r = await request('POST', '/api/auth/request', { email });
      if (r.signedIn) { await boot(); return; } // test mode: signed in straight away
      $('#loginBody').innerHTML = `<div class="login-mark">${icon('mail-check')}</div>
        <p><b>Check your email.</b></p>
        <p class="muted">If <b>${esc(email)}</b> has access, a sign-in link is on its way. It works for 15 minutes. Open it on this device.</p>
        <button class="btn ghost" data-act="login-again">Use a different email</button>`;
    } catch (err) {
      toast(err.message, { error: true });
      btn.disabled = false; btn.textContent = 'Email me a sign-in link';
    }
  });
}

function showAccessMessage() {
  const u = state.me;
  document.body.className = 'logged-out';
  $('#main').innerHTML = `<div class="login-wrap"><div class="card login-card">
    <img src="/icon.svg" alt="" class="login-logo">
    <h1>${u.status === 'upcoming' ? 'See you soon!' : 'Thanks for your help!'}</h1>
    <p class="muted">${u.status === 'upcoming'
      ? `Your access to the care plan starts on <b>${fmtD(u.accessStart)}</b>. Come back then.`
      : `Your access to the care plan ended on <b>${fmtD(u.accessEnd)}</b>. If you're sitting again, ask the family to extend it.`}</p>
    <button class="btn ghost" data-act="logout">Sign out</button>
  </div></div>`;
}

// ---------------------------------------------------------------- shell rendering
function route() { return (location.hash.replace(/^#\/?/, '').split('/')[0]) || 'home'; }

function navItems() {
  if (!isAdmin()) return [['plan', 'Care plan']];
  return NAV;
}

function renderChrome() {
  const r = route();
  const link = ([k, l]) => `<a href="#/${k}" class="${r === k ? 'active' : ''}">${icon(k)}<span>${l}</span></a>`;
  $('#tabbar').innerHTML = navItems().map(link).join('');
  $('#sideNav').innerHTML = isAdmin()
    ? [...NAV.slice(0, 5), ['plan', 'Care plan'], NAV[5]].map(link).join('')
    : `${navItems().map(link).join('')}<a href="#" data-act="logout">${icon('more')}<span>Sign out</span></a>`;
  const ds = dogs();
  const showSwitch = isAdmin() && ds.length;
  $('#dogSwitch').innerHTML = showSwitch
    ? `${ds.length > 1 ? `<button class="chip text-only ${state.dogId === 'all' ? 'active' : ''}" data-act="dog" data-id="all">All dogs</button>` : ''}
       ${ds.map((d) => `<button class="chip ${state.dogId === d.id ? 'active' : ''}" data-act="dog" data-id="${d.id}">${avatar(d)}${esc(d.name)}</button>`).join('')}
       <button class="chip text-only" data-act="add" data-col="dogs" aria-label="Add dog">${icon('plus')}</button>`
    : '';
  $('#dogSwitch').hidden = !showSwitch;
}

function render() {
  if (!state.db || !state.me) return;
  document.body.className = isAdmin() ? 'role-admin' : 'role-sitter';
  const ds = dogs();
  if (state.dogId !== 'all' && !ds.some((d) => d.id === state.dogId)) state.dogId = 'all';
  if (ds.length === 1) state.dogId = ds[0].id;
  if (!isAdmin() && route() !== 'plan') { location.replace('#/plan'); return; }
  renderChrome();
  const views = { home: viewHome, calendar: viewCalendar, care: viewCare, meds: viewMeds, health: viewHealth, more: viewMore, plan: viewPlan };
  const v = views[route()] || viewHome;
  $('#main').innerHTML = ds.length || route() === 'more' || !isAdmin() ? v() : viewWelcome();
  document.title = `DogTracker · ${route() === 'plan' ? 'Care plan' : NAV.find(([k]) => k === route())?.[1] || 'Home'}`;
}

async function signOut() {
  await request('POST', '/api/auth/logout').catch(() => {});
  state.me = null; state.db = null; state.users = [];
  history.replaceState(null, '', '/');
  showLogin();
}

// ---------------------------------------------------------------- events
document.addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy) {
    try { await navigator.clipboard.writeText(copy.dataset.copy); toast('Copied'); } catch {
      const pre = copy.parentElement.querySelector('pre');
      getSelection().selectAllChildren(pre); toast('Press Ctrl+C / ⌘C to copy');
    }
    return;
  }
  const el = e.target.closest('[data-act]');
  if (e.target.closest('a[href]') && !el?.matches('a')) return; // let links (tel:, mailto:, nav) work normally
  if (!el) return;
  const { act, col, id } = el.dataset;
  try {
    switch (act) {
      case 'close': closeSheet(); break;
      case 'quick': openQuickAdd(); break;
      case 'upload': openUpload(); break;
      case 'add': openForm(col, null, el.dataset.preset ? JSON.parse(el.dataset.preset) : {}, el.dataset.schema || col); break;
      case 'edit': if (find(col, id)) openForm(col, find(col, id), {}, el.dataset.schema || col); break;
      case 'edit-settings': {
        const s = state.db.settings[0];
        openForm('settings', s || null);
        break;
      }
      case 'invite': openUserForm(); break;
      case 'new-token': openTokenForm(); break;
      case 'revoke-token': {
        const t = state.tokens.find((x) => x.id === id);
        if (!confirm(`Revoke "${t?.name}"? Any assistant using it loses access immediately.`)) return;
        await request('DELETE', `/api/tokens/${id}`);
        state.tokens = state.tokens.filter((x) => x.id !== id);
        toast('Token revoked'); render();
        break;
      }
      case 'edit-user': openUserForm(state.users.find((u) => u.id === id)); break;
      case 'logout': e.preventDefault(); await signOut(); break;
      case 'login-again': showLogin(); break;
      case 'del': {
        const item = find(col, id);
        const msg = col === 'dogs'
          ? `Delete ${item?.name} and ALL of their records, meds, visits and documents? This can't be undone.`
          : 'Delete this? This can\'t be undone.';
        if (!confirm(msg)) return;
        await deleteItem(col, id);
        closeSheet(); toast('Deleted'); render();
        break;
      }
      case 'dog': state.dogId = id; localStorage.setItem('dogId', id); render(); break;
      case 'care-done': {
        const c = find('care', id);
        const before = { lastDone: c.lastDone || '', history: c.history || [] };
        if (c.lastDone === today()) { toast(`${c.name} already logged today`); break; }
        await updateItem('care', id, { lastDone: today(), history: [...before.history, ...(c.lastDone ? [c.lastDone] : [])].slice(-24) });
        toast(`${c.name} logged`, { undo: () => updateItem('care', id, before) });
        render();
        break;
      }
      case 'med-given': {
        const m = find('meds', id);
        const before = { lastGiven: m.lastGiven || '' };
        await updateItem('meds', id, { lastGiven: today() });
        toast(`${m.name} marked given`, { undo: () => updateItem('meds', id, before) });
        render();
        break;
      }
      case 'cal-day': {
        state.calSel = el.dataset.date;
        state.calMonth = state.calSel.slice(0, 7);
        render();
        if (window.innerWidth < 900) document.querySelector('.cal-agenda')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      }
      case 'cal-move': {
        state.calMonth = addMonths(`${state.calMonth}-01`, Number(el.dataset.n)).slice(0, 7);
        state.calSel = `${state.calMonth}-01`;
        render();
        break;
      }
      case 'cal-today': state.calMonth = today().slice(0, 7); state.calSel = today(); render(); break;
      case 'tab': state.healthTab = el.dataset.tab; render(); break;
      case 'export': location.href = '/api/export'; break;
      case 'import': $('#importFile').click(); break;
    }
  } catch (err) {
    if (err.status !== 401) toast(err.message, { error: true });
  }
});

$('#importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!confirm('Replace ALL current data with this backup?')) return;
  try {
    const text = await file.text();
    JSON.parse(text);
    state.db = await request('POST', '/api/import', text, true);
    toast('Backup restored'); render();
  } catch (err) { toast(`Could not restore: ${err.message}`, { error: true }); }
});

// Swipe left/right on the calendar to change months (mobile).
let touchX = null;
document.addEventListener('touchstart', (e) => { touchX = e.target.closest('.cal-grid') ? e.touches[0].clientX : null; }, { passive: true });
document.addEventListener('touchend', (e) => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  touchX = null;
  if (Math.abs(dx) > 60) {
    state.calMonth = addMonths(`${state.calMonth}-01`, dx < 0 ? 1 : -1).slice(0, 7);
    state.calSel = `${state.calMonth}-01`;
    render();
  }
});

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
// Pick up changes made on another device when you come back to the app.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || sheet.open || !state.me) return;
  try { state.db = await request('GET', '/api/db'); render(); } catch { /* handled in request() */ }
});

// Who's signed in, then load their data.
async function boot() {
  let me;
  try {
    me = await request('GET', '/api/me');
  } catch (err) {
    if (err.status !== 401) $('#main').innerHTML = `<div class="card">Couldn't reach the DogTracker server.<div class="muted small">${esc(err.message)}</div></div>`;
    return;
  }
  state.me = me;
  if (me.role === 'sitter' && me.status !== 'active') return showAccessMessage();
  try {
    const [db, users, tokens] = await Promise.all([
      request('GET', '/api/db'),
      me.role === 'admin' ? request('GET', '/api/users') : Promise.resolve([]),
      me.role === 'admin' ? request('GET', '/api/tokens') : Promise.resolve([]),
    ]);
    state.db = db;
    state.users = users;
    state.tokens = tokens;
    render();
  } catch (err) {
    if (err.status !== 401 && err.code !== 'access_window') toast(err.message, { error: true });
  }
}
boot();
