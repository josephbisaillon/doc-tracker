'use strict';
// Field definitions for each collection: used to validate writes from AI agents and to describe the data to them.
const { FREQS } = require('./domain');

const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const date = (description) => ({ type: 'date', description: `${description} (YYYY-MM-DD)` });
const num = (description) => ({ type: 'number', description });
const req = (f) => ({ ...f, required: true });
const DOG = req({ type: 'dog', description: 'Dog id (or pass "dog" by name)' });

const FIELDS = {
  dogs: {
    name: req(s('Name')), breed: s('Breed'), birthday: date('Birthday'),
    sex: s('Sex', { enum: ['', 'Female', 'Male'] }), fixed: s('Spayed/neutered', { enum: ['', 'Yes', 'No'] }),
    color: s('Color / markings'), microchip: s('Microchip number'), license: s('License / tag number'),
    allergies: s('Allergies'), notes: s('Family-only notes (hidden from sitters)'),
    diet: s('Care plan: food & feeding'), exercise: s('Care plan: walks & potty'),
    behavior: s('Care plan: behavior & quirks'), sitterNotes: s('Care plan: anything else for a sitter'),
  },
  meds: {
    dogId: DOG, name: req(s('Medication name')), dose: s('Dose, e.g. "16 mg" or "1 chew"'),
    frequency: s('How often', { enum: FREQS }), everyDays: num('Interval in days when frequency is "Every N days"'),
    startDate: date('Start date'), lastGiven: date('Last dose given (for non-daily meds)'), endDate: date('End date, blank if ongoing'),
    reason: s('What it is for'), prescribedBy: s('Prescribing vet'), pharmacy: s('Pharmacy'),
    refillDate: date('Next refill date'), refillsLeft: num('Refills left'), instructions: s('Instructions'),
    active: { type: 'boolean', description: 'Currently taking (false = past medication)' },
  },
  care: {
    dogId: DOG, name: req(s('Routine, e.g. "Nail trim", "Grooming", "Flea & tick"')),
    intervalDays: req(num('Repeat every N days (21 = 3 weeks, 30 = monthly)')), lastDone: date('Last done'), notes: s('Notes'),
  },
  visits: {
    dogId: DOG, date: req(date('Visit date')), time: s('Time, 24h HH:MM'),
    type: s('Visit type', { enum: ['Checkup', 'Sick visit', 'Emergency', 'Dental', 'Surgery', 'Specialist', 'Follow-up', 'Other'] }),
    reason: req(s('Reason for the visit')), clinic: s('Clinic'), vet: s('Vet'), notes: s('Diagnosis / notes'),
    cost: num('Cost in dollars'), followUp: date('Follow-up date'),
  },
  vaccines: {
    dogId: DOG, name: req(s('Vaccine, e.g. Rabies, DHPP, Bordetella, Leptospirosis, Lyme, Canine influenza')),
    dateGiven: date('Date given'), expires: date('Next due / expiry'), clinic: s('Clinic'), notes: s('Notes'),
  },
  weights: {
    dogId: DOG, date: req(date('Weigh-in date')), weight: req(num('Weight')), unit: s('Unit', { enum: ['lb', 'kg'] }), notes: s('Notes'),
  },
  records: {
    dogId: DOG, date: date('Date'),
    type: s('Record type', { enum: ['Note', 'Diagnosis', 'Surgery', 'Injury', 'Allergy', 'Lab work', 'Behavior', 'Diet change', 'Sitter note'] }),
    title: req(s('Short title')), details: s('Details'),
  },
  insurance: {
    dogId: DOG, provider: req(s('Insurance company')), plan: s('Plan'), policyNumber: s('Policy number'),
    premium: num('Monthly premium ($)'), deductible: num('Deductible ($)'), reimbursement: num('Reimbursement %'),
    annualLimit: s('Annual limit'), renewalDate: date('Renewal date'), phone: s('Claims phone'), website: s('Website'),
    claimsInfo: s('How to file a claim'), notes: s('Notes'),
  },
  contacts: {
    name: req(s('Name')),
    role: s('Type', { enum: ['Vet', 'Emergency vet', 'Specialist', 'Groomer', 'Pharmacy', 'Boarding / daycare', 'Trainer', 'Walker / sitter', 'Other'] }),
    phone: s('Phone'), email: s('Email'), address: s('Address'), website: s('Website'), notes: s('Notes'),
  },
};

// Validate and coerce fields. Throws an Error listing every problem, so an agent can fix its call.
function validate(collection, input, { partial = false } = {}) {
  const spec = FIELDS[collection];
  if (!spec) throw new Error(`Unknown collection "${collection}". Use one of: ${Object.keys(FIELDS).join(', ')}.`);
  const out = {};
  const problems = [];
  for (const [key, raw] of Object.entries(input || {})) {
    const f = spec[key];
    if (!f) { problems.push(`"${key}" is not a field of ${collection}. Fields: ${Object.keys(spec).join(', ')}`); continue; }
    if (raw === null || raw === '') { out[key] = ''; continue; }
    switch (f.type) {
      case 'number': {
        const n = Number(raw);
        if (!Number.isFinite(n)) problems.push(`${key} must be a number`); else out[key] = n;
        break;
      }
      case 'boolean':
        if (typeof raw === 'boolean') out[key] = raw;
        else if (raw === 'true' || raw === 'false') out[key] = raw === 'true';
        else problems.push(`${key} must be true or false`);
        break;
      case 'date':
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw)) || Number.isNaN(Date.parse(raw))) problems.push(`${key} must be a date like 2026-12-31`);
        else out[key] = String(raw);
        break;
      default: {
        let v = String(raw).trim();
        if (key === 'time') v = v.replace(/^(\d):/, '0$1:'); // "9:00" -> "09:00"
        if (f.enum && !f.enum.includes(v)) {
          const match = f.enum.find((e) => e.toLowerCase() === v.toLowerCase());
          if (match) out[key] = match; else problems.push(`${key} must be one of: ${f.enum.filter(Boolean).join(', ')}`);
        } else if (key === 'time' && !/^\d{2}:\d{2}$/.test(v)) problems.push('time must be HH:MM (24-hour)');
        else out[key] = v.slice(0, 5000);
      }
    }
  }
  if (!partial) {
    for (const [key, f] of Object.entries(spec)) {
      if (f.required && (out[key] === undefined || out[key] === '')) problems.push(`${key} is required`);
    }
  }
  if (problems.length) throw new Error(`Invalid ${collection} fields: ${problems.join('; ')}`);
  return out;
}

// Short human/agent-readable description of every collection's fields.
function describe() {
  return Object.entries(FIELDS).map(([c, spec]) => `${c}: ${Object.entries(spec).map(([k, f]) =>
    `${k}${f.required ? '*' : ''}${f.type === 'date' ? ' (date)' : f.type === 'number' ? ' (number)' : f.type === 'boolean' ? ' (true/false)' : ''}${f.enum ? ` [${f.enum.filter(Boolean).join('|')}]` : ''}`).join(', ')}`).join('\n');
}

module.exports = { FIELDS, validate, describe };
