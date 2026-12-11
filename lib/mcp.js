'use strict';
// MCP (Model Context Protocol) endpoint, so AI agents like Claude can read and update DogTracker.
// Streamable HTTP transport, stateless: each POST /mcp carries one JSON-RPC message and gets a JSON reply.
const domain = require('./domain');
const schema = require('./schema');

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const WRITABLE = ['dogs', 'meds', 'care', 'visits', 'vaccines', 'weights', 'records', 'insurance', 'contacts'];
const READABLE = [...WRITABLE, 'files'];

function createMcp({ S, version }) {
  // ---------------------------------------------------------------- helpers
  const db = () => S.items.all();
  const dogName = (all, id) => all.dogs.find((d) => d.id === id)?.name || '';

  function resolveDog(all, ref, { required = true } = {}) {
    if (!ref) {
      if (all.dogs.length === 1) return all.dogs[0];
      if (!required) return null;
      throw new Error(`Say which dog: ${all.dogs.map((d) => d.name).join(', ') || '(no dogs yet)'}.`);
    }
    const r = String(ref).trim().toLowerCase();
    const hit = all.dogs.find((d) => d.id === ref) || all.dogs.find((d) => d.name.toLowerCase() === r)
      || (all.dogs.filter((d) => d.name.toLowerCase().startsWith(r)).length === 1 && all.dogs.find((d) => d.name.toLowerCase().startsWith(r)));
    if (!hit) throw new Error(`No dog called "${ref}". Dogs: ${all.dogs.map((d) => d.name).join(', ') || '(none)'}.`);
    return hit;
  }

  function findByName(list, name, what) {
    const n = String(name || '').trim().toLowerCase();
    const exact = list.filter((x) => (x.name || '').toLowerCase() === n);
    const partial = exact.length ? exact : list.filter((x) => (x.name || '').toLowerCase().includes(n));
    if (partial.length === 1) return partial[0];
    if (!partial.length) throw new Error(`No ${what} matching "${name}". Options: ${list.map((x) => x.name).join(', ') || '(none)'}.`);
    throw new Error(`"${name}" matches several ${what}s: ${partial.map((x) => x.name).join(', ')}. Be more specific.`);
  }

  // Make records easier for an agent to read: add the dog's name, drop internal fields.
  const tidy = (all, x) => {
    const { authorId, ...rest } = x;
    return { ...(x.dogId ? { dog: dogName(all, x.dogId) } : {}), ...rest };
  };
  const byDateDesc = (a, b) => String(b.date || b.dateGiven || b.createdAt || '').localeCompare(String(a.date || a.dateGiven || a.createdAt || ''));

  function dogSummary(all, d) {
    const w = all.weights.filter((x) => x.dogId === d.id).sort(byDateDesc)[0];
    return {
      id: d.id, name: d.name, breed: d.breed || '', age: domain.ageOf(d.birthday), birthday: d.birthday || '',
      latestWeight: w ? `${w.weight} ${w.unit || 'lb'} on ${w.date}` : null,
      allergies: d.allergies || '',
      currentMeds: all.meds.filter((m) => m.dogId === d.id && domain.medActive(m)).map((m) => `${m.name}${m.dose ? ` ${m.dose}` : ''} (${m.frequency || '?'})`),
    };
  }

  // ---------------------------------------------------------------- tools
  const dogArg = { type: 'string', description: 'Dog name (or id). Optional if there is only one dog.' };
  const tools = [
    {
      name: 'get_overview',
      title: 'Overview',
      description: 'Start here. Every dog with age, latest weight and current meds; what needs attention now (overdue care, doses due, refills, expiring vaccines); and the next 30 days of events.',
      inputSchema: { type: 'object', properties: {} },
      readOnly: true,
      run() {
        const all = db();
        const t = domain.today();
        return {
          today: t,
          dogs: all.dogs.map((d) => dogSummary(all, d)),
          needsAttention: domain.needsAttention(all),
          next30Days: domain.events(all, domain.addDays(t, 1), domain.addDays(t, 30)),
        };
      },
    },
    {
      name: 'get_dog',
      title: 'Dog details',
      description: 'Everything about one dog: profile and care plan, current and past meds, care routines with next due dates, vaccines, recent and upcoming vet visits, weight history, insurance and recent health notes.',
      inputSchema: { type: 'object', properties: { dog: dogArg } },
      readOnly: true,
      run({ dog }) {
        const all = db();
        const d = resolveDog(all, dog);
        const mine = (x) => x.dogId === d.id;
        const t = domain.today();
        return {
          profile: d,
          age: domain.ageOf(d.birthday),
          currentMeds: all.meds.filter((m) => mine(m) && domain.medActive(m)).map((m) => ({ ...tidy(all, m), nextDoseDue: domain.medNextDue(m) })),
          pastMeds: all.meds.filter((m) => mine(m) && !domain.medActive(m)).map((m) => ({ id: m.id, name: m.name, dose: m.dose, startDate: m.startDate, endDate: m.endDate })),
          careRoutines: all.care.filter(mine).map((c) => ({ ...tidy(all, c), nextDue: domain.careNext(c) })),
          vaccines: domain.currentVaccines(all.vaccines.filter(mine)).map((v) => tidy(all, v)),
          upcomingVisits: all.visits.filter((v) => mine(v) && v.date >= t).sort((a, b) => a.date.localeCompare(b.date)).map((v) => tidy(all, v)),
          recentVisits: all.visits.filter((v) => mine(v) && v.date < t).sort(byDateDesc).slice(0, 5).map((v) => tidy(all, v)),
          weights: all.weights.filter(mine).sort(byDateDesc).slice(0, 12).map(({ id, date, weight, unit }) => ({ id, date, weight, unit: unit || 'lb' })),
          insurance: all.insurance.filter(mine).map((p) => tidy(all, p)),
          recentNotes: all.records.filter(mine).sort(byDateDesc).slice(0, 10).map((r) => tidy(all, r)),
          documents: all.files.filter((f) => mine(f) && f.category !== 'Profile photo').map(({ id, name, category, date }) => ({ id, name, category, date })),
        };
      },
    },
    {
      name: 'list_records',
      title: 'List records',
      description: 'List records of one type, newest first. Collections: dogs, meds, care, visits, vaccines, weights, records (health notes and sitter notes), insurance, contacts, files.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: { type: 'string', enum: READABLE },
          dog: dogArg,
          since: { type: 'string', description: 'Only records dated on or after this date (YYYY-MM-DD)' },
          limit: { type: 'number', description: 'Max results (default 50)' },
        },
        required: ['collection'],
      },
      readOnly: true,
      run({ collection, dog, since, limit = 50 }) {
        if (!READABLE.includes(collection)) throw new Error(`collection must be one of: ${READABLE.join(', ')}`);
        const all = db();
        const d = dog ? resolveDog(all, dog) : null;
        let list = all[collection].filter((x) => !d || x.dogId === d.id || (collection === 'dogs' && x.id === d.id));
        if (since) list = list.filter((x) => (x.date || x.dateGiven || x.createdAt || '') >= since);
        return { count: list.length, items: list.sort(byDateDesc).slice(0, Math.min(Number(limit) || 50, 500)).map((x) => tidy(all, x)) };
      },
    },
    {
      name: 'search',
      title: 'Search',
      description: 'Find records anywhere (meds, visit notes, diagnoses, contacts…) containing some text, e.g. "ear infection" or "Apoquel".',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      readOnly: true,
      run({ query }) {
        const q = String(query || '').toLowerCase().trim();
        if (!q) throw new Error('query is required');
        const all = db();
        const hits = [];
        for (const c of READABLE) {
          for (const x of all[c]) {
            if (JSON.stringify(x).toLowerCase().includes(q)) hits.push({ collection: c, ...tidy(all, x) });
          }
        }
        return { count: hits.length, results: hits.slice(0, 40) };
      },
    },
    {
      name: 'upcoming',
      title: 'Upcoming events',
      description: 'Calendar events in the next N days: vet appointments and follow-ups, care due dates, non-daily med doses, refills, vaccine due dates, insurance renewals, birthdays.',
      inputSchema: { type: 'object', properties: { days: { type: 'number', description: 'Days ahead (default 30, max 366)' }, dog: dogArg } },
      readOnly: true,
      run({ days = 30, dog }) {
        const all = db();
        const d = dog ? resolveDog(all, dog) : null;
        const t = domain.today();
        return { from: t, events: domain.events(all, t, domain.addDays(t, Math.min(Number(days) || 30, 366)), d?.id) };
      },
    },
    {
      name: 'log_care_done',
      title: 'Log care done',
      description: 'Mark a recurring care routine as done (e.g. nail trim, grooming, bath, flea & tick). Updates the next due date.',
      inputSchema: {
        type: 'object',
        properties: { dog: dogArg, routine: { type: 'string', description: 'Routine name, e.g. "nail trim"' }, date: { type: 'string', description: 'YYYY-MM-DD, default today' } },
        required: ['routine'],
      },
      run({ dog, routine, date }, actor) {
        const all = db();
        const d = resolveDog(all, dog);
        const c = findByName(all.care.filter((x) => x.dogId === d.id), routine, `care routine for ${d.name}`);
        const when = date ? schema.validate('care', { lastDone: date }, { partial: true }).lastDone : domain.today();
        const history = [...(c.history || []), ...(c.lastDone && c.lastDone !== when ? [c.lastDone] : [])].slice(-24);
        const updated = S.items.update('care', c.id, { lastDone: when, history, updatedBy: actor });
        return { ok: true, routine: c.name, dog: d.name, lastDone: when, nextDue: domain.careNext(updated) };
      },
    },
    {
      name: 'mark_med_given',
      title: 'Mark medication given',
      description: 'Record that a non-daily medication dose was given (e.g. monthly heartworm or flea pill). Updates the next dose date.',
      inputSchema: {
        type: 'object',
        properties: { dog: dogArg, medication: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD, default today' } },
        required: ['medication'],
      },
      run({ dog, medication, date }, actor) {
        const all = db();
        const d = resolveDog(all, dog);
        const m = findByName(all.meds.filter((x) => x.dogId === d.id && domain.medActive(x)), medication, `current medication for ${d.name}`);
        const when = date ? schema.validate('meds', { lastGiven: date }, { partial: true }).lastGiven : domain.today();
        const updated = S.items.update('meds', m.id, { lastGiven: when, updatedBy: actor });
        return { ok: true, medication: m.name, dog: d.name, lastGiven: when, nextDoseDue: domain.medNextDue(updated) };
      },
    },
    {
      name: 'create_record',
      title: 'Add a record',
      description: `Add a new record: a dog, medication, care routine, vet visit, vaccine, weigh-in, health note, insurance policy or contact. Put the values in "fields". Fields per collection (* = required; dates YYYY-MM-DD):\n${schema.describe()}`,
      inputSchema: {
        type: 'object',
        properties: {
          collection: { type: 'string', enum: WRITABLE },
          dog: { type: 'string', description: 'Dog name, instead of fields.dogId (not needed for dogs or contacts)' },
          fields: { type: 'object', description: 'Field values, see the list above', additionalProperties: true },
        },
        required: ['collection', 'fields'],
      },
      run({ collection, dog, fields = {} }, actor, actorId) {
        if (!WRITABLE.includes(collection)) throw new Error(`collection must be one of: ${WRITABLE.join(', ')}`);
        const all = db();
        const input = { ...fields };
        if ('dogId' in schema.FIELDS[collection]) input.dogId = resolveDog(all, dog || input.dogId).id;
        const clean = schema.validate(collection, input);
        if (collection === 'meds' && clean.active === undefined) clean.active = true;
        if (collection === 'weights' && !clean.unit) clean.unit = all.weights.at(-1)?.unit || 'lb';
        const created = S.items.insert(collection, { ...clean, createdBy: actor, authorId: actorId });
        return { ok: true, created: tidy(db(), created) };
      },
    },
    {
      name: 'update_record',
      title: 'Update a record',
      description: 'Change fields on an existing record (get its id from another tool). Only the fields you pass change; pass "" to clear one. See create_record for field names.',
      inputSchema: {
        type: 'object',
        properties: { collection: { type: 'string', enum: WRITABLE }, id: { type: 'string' }, fields: { type: 'object', additionalProperties: true } },
        required: ['collection', 'id', 'fields'],
      },
      run({ collection, id, fields = {} }, actor) {
        if (!WRITABLE.includes(collection)) throw new Error(`collection must be one of: ${WRITABLE.join(', ')}`);
        const all = db();
        if (!S.items.get(collection, id)) throw new Error(`No ${collection} record with id ${id}.`);
        const input = { ...fields };
        if (input.dogId !== undefined) input.dogId = resolveDog(all, input.dogId).id;
        const clean = schema.validate(collection, input, { partial: true });
        if (!Object.keys(clean).length) throw new Error('Nothing to change.');
        const updated = S.items.update(collection, id, { ...clean, updatedBy: actor });
        return { ok: true, updated: tidy(db(), updated) };
      },
    },
    {
      name: 'delete_record',
      title: 'Delete a record',
      description: 'Permanently delete one record (not a dog; delete dogs in the app). Confirm with the user first.',
      inputSchema: {
        type: 'object',
        properties: { collection: { type: 'string', enum: WRITABLE.filter((c) => c !== 'dogs') }, id: { type: 'string' } },
        required: ['collection', 'id'],
      },
      destructive: true,
      run({ collection, id }) {
        if (collection === 'dogs') throw new Error('Dogs can only be deleted in the app, since it removes all of their records.');
        if (!WRITABLE.includes(collection)) throw new Error(`collection must be one of: ${WRITABLE.join(', ')}`);
        const removed = S.items.remove(collection, id);
        if (!removed) throw new Error(`No ${collection} record with id ${id}.`);
        return { ok: true, deleted: { collection, id, ...(removed.name || removed.title || removed.reason ? { was: removed.name || removed.title || removed.reason } : {}) } };
      },
    },
  ];

  const toolsFor = (scope) => tools.filter((t) => scope === 'write' || t.readOnly);
  const describeTool = (t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: !!t.readOnly, destructiveHint: !!t.destructive, idempotentHint: !!t.readOnly, openWorldHint: false },
  });

  // ---------------------------------------------------------------- JSON-RPC
  function handleMessage(msg, ctx) {
    const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Invalid request');
    const isNotification = msg.id === undefined;

    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params?.protocolVersion;
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'dogtracker', title: 'DogTracker', version },
          instructions: `DogTracker holds this household's dog records: meds, vet visits, vaccines, weight, care routines, insurance, contacts and notes. `
            + `Call get_overview first. Refer to dogs by name. Dates are YYYY-MM-DD in the household's timezone; today is ${domain.today()}. `
            + (ctx.scope === 'write'
              ? 'You can add and change records. Confirm with the user before deleting anything.'
              : 'This connection is read-only.'),
        });
      }
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: toolsFor(ctx.scope).map(describeTool) });
      case 'tools/call': {
        const name = msg.params?.name;
        const tool = tools.find((t) => t.name === name);
        if (!tool) return fail(-32602, `Unknown tool: ${name}`);
        if (!tool.readOnly && ctx.scope !== 'write') {
          return reply({ isError: true, content: [{ type: 'text', text: 'This DogTracker token is read-only. Create a "Read & change" token in DogTracker (More → AI assistant access) to make changes.' }] });
        }
        try {
          const result = tool.run(msg.params?.arguments || {}, ctx.actor, ctx.actorId);
          return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] });
        } catch (err) {
          return reply({ isError: true, content: [{ type: 'text', text: err.message }] });
        }
      }
      default:
        if (isNotification) return null; // notifications/initialized etc.
        return fail(-32601, `Method not found: ${msg.method}`);
    }
  }

  // Returns [status, body|null].
  function handle(body, ctx) {
    if (Array.isArray(body)) {
      const replies = body.map((m) => handleMessage(m, ctx)).filter(Boolean);
      return replies.length ? [200, replies] : [202, null];
    }
    const r = handleMessage(body, ctx);
    return r ? [200, r] : [202, null];
  }

  return { handle, toolNames: tools.map((t) => t.name) };
}

module.exports = { createMcp };
