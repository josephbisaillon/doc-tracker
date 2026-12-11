'use strict';
// Due dates, "needs attention" and calendar events, computed on the server (used by the AI agent tools).
// Mirrors the logic in public/app.js.

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseD = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => iso(new Date());
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return iso(d); };
const addMonths = (s, n) => {
  const d = parseD(s); const day = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return iso(d);
};
const daysBetween = (a, b) => Math.round((parseD(b) - parseD(a)) / 86400000);

const FREQS = ['Once daily', 'Twice daily', 'Three times daily', 'Every other day', 'Weekly', 'Every 2 weeks',
  'Monthly', 'Every 3 months', 'Every 6 months', 'Yearly', 'Every N days', 'As needed'];
const DAILYISH = new Set(['Once daily', 'Twice daily', 'Three times daily', 'As needed']);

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
  if (!m.frequency || DAILYISH.has(m.frequency)) return null;
  if (m.lastGiven) return medStep(m, m.lastGiven);
  return m.startDate || null;
}
const careNext = (c) => (c.lastDone && Number(c.intervalDays) ? addDays(c.lastDone, Number(c.intervalDays)) : null);

function ageOf(b) {
  if (!b) return null;
  const months = daysBetween(b, today()) / 30.44;
  return months < 24 ? `${Math.floor(months)} months` : `${Math.floor(months / 12)} years`;
}

function currentVaccines(vaccines) {
  const latest = new Map();
  for (const v of vaccines) {
    const key = `${v.dogId}|${(v.name || '').toLowerCase()}`;
    const prev = latest.get(key);
    if (!prev || (v.dateGiven || '') > (prev.dateGiven || '')) latest.set(key, v);
  }
  return [...latest.values()];
}

function events(db, from, to, dogId = null) {
  const out = [];
  const mine = (x) => !dogId || x.dogId === dogId;
  const name = (id) => db.dogs.find((d) => d.id === id)?.name || '';
  const add = (date, kind, title, x, collection) => {
    if (date && date >= from && date <= to) out.push({ date, ...(x.time ? { time: x.time } : {}), kind, title, dog: name(x.dogId), collection, id: x.id });
  };
  for (const v of db.visits.filter(mine)) {
    add(v.date, 'vet', `${v.type && v.type !== 'Other' ? `${v.type}: ` : ''}${v.reason || 'Vet visit'}`, v, 'visits');
    if (v.followUp) add(v.followUp, 'vet', `Follow-up: ${v.reason || 'vet'}`, { ...v, time: '' }, 'visits');
  }
  for (const c of db.care.filter(mine)) add(careNext(c), 'care', `${c.name} due`, c, 'care');
  for (const m of db.meds.filter(mine).filter(medActive)) {
    add(m.refillDate, 'med', `Refill ${m.name}`, m, 'meds');
    add(m.endDate, 'med', `Last day: ${m.name}`, m, 'meds');
    let d = medNextDue(m);
    const step = d && medStep(m, d);
    if (d && step && daysBetween(d, step) >= 7) {
      for (let i = 0; d && d <= to && i < 2000; i++) {
        if (m.endDate && d > m.endDate) break;
        add(d, 'med', `${m.name}${m.dose ? ` (${m.dose})` : ''} dose`, m, 'meds');
        d = medStep(m, d);
      }
    }
  }
  for (const v of currentVaccines(db.vaccines.filter(mine))) add(v.expires, 'vaccine', `${v.name} vaccine due`, v, 'vaccines');
  const yearly = (base, cb) => {
    if (!base) return;
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
      const d = `${y}${base.slice(4)}`;
      if (d >= base) cb(d, y - Number(base.slice(0, 4)));
    }
  };
  for (const p of db.insurance.filter(mine)) yearly(p.renewalDate, (d) => add(d, 'insurance', `${p.provider || 'Insurance'} renews`, p, 'insurance'));
  for (const dog of db.dogs.filter((d) => !dogId || d.id === dogId)) {
    yearly(dog.birthday, (d, n) => n > 0 && add(d, 'birthday', `${dog.name} turns ${n}`, { id: dog.id, dogId: dog.id }, 'dogs'));
  }
  return out.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
}

// Overdue / due-today items, refills within a week, vaccines due within 30 days.
function needsAttention(db, dogId = null) {
  const t = today();
  const mine = (x) => !dogId || x.dogId === dogId;
  const name = (id) => db.dogs.find((d) => d.id === id)?.name || '';
  const out = [];
  for (const c of db.care.filter(mine)) {
    const n = careNext(c);
    if (n && n <= t) out.push({ dog: name(c.dogId), what: `${c.name}`, status: n === t ? 'due today' : `overdue since ${n}`, collection: 'care', id: c.id });
  }
  for (const m of db.meds.filter(mine).filter(medActive)) {
    const n = medNextDue(m);
    if (n && n <= t) out.push({ dog: name(m.dogId), what: `${m.name} dose`, status: n === t ? 'due today' : `overdue since ${n}`, collection: 'meds', id: m.id });
    if (m.refillDate && daysBetween(t, m.refillDate) <= 7) out.push({ dog: name(m.dogId), what: `Refill ${m.name}`, status: m.refillDate < t ? `was due ${m.refillDate}` : `due ${m.refillDate}`, collection: 'meds', id: m.id });
  }
  for (const v of currentVaccines(db.vaccines.filter(mine))) {
    if (v.expires && daysBetween(t, v.expires) <= 30) out.push({ dog: name(v.dogId), what: `${v.name} vaccine`, status: v.expires < t ? `expired ${v.expires}` : `due ${v.expires}`, collection: 'vaccines', id: v.id });
  }
  return out;
}

module.exports = {
  today, addDays, daysBetween, FREQS, medActive, medNextDue, careNext, ageOf, currentVaccines, events, needsAttention,
};
