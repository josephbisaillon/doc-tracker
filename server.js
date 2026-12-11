'use strict';
// DogTracker server: SQLite storage, email magic-link sign-in, family + sitter access.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./lib/db');
const mailer = require('./lib/mailer');
const { createMcp } = require('./lib/mcp');

// ------------------------------------------------------------------ config
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const APP_URL = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const SECURE_COOKIES = APP_URL.startsWith('https://');
// TESTING ONLY: these emails are signed in the moment they're entered, with no link. Never set this on a real deployment.
const DEV_AUTO_LOGIN = (process.env.DEV_AUTO_LOGIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
if (DEV_AUTO_LOGIN.length && SECURE_COOKIES) {
  console.error('Refusing to start: DEV_AUTO_LOGIN_EMAILS is for local testing and must not be set when APP_URL is https://.');
  process.exit(1);
}
const SESSION_DAYS = Number(process.env.SESSION_DAYS) || 60;
const LOGIN_LINK_MINUTES = 15;
const INVITE_LINK_DAYS = 7;
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP) || 14;
const MAX_UPLOAD = 25 * 1024 * 1024;
const COOKIE = 'dt_session';

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });
const S = store.open(DATA_DIR);

// Owners named in ADMIN_EMAILS always exist and are admins.
for (const email of ADMIN_EMAILS) {
  const u = S.users.byEmail(email);
  if (!u) S.users.create({ email, role: 'admin' });
  else if (u.role !== 'admin') S.users.update(u.id, { role: 'admin' });
}
if (!S.users.adminCount()) {
  console.warn('WARNING: no admin users. Set ADMIN_EMAILS=you@example.com (comma-separate several) and restart.');
}

// One-time import of the original JSON-file database, if present.
const LEGACY = path.join(DATA_DIR, 'db.json');
if (fs.existsSync(LEGACY) && S.items.count() === 0) {
  S.items.replaceAll(JSON.parse(fs.readFileSync(LEGACY, 'utf8')));
  fs.renameSync(LEGACY, `${LEGACY}.migrated`);
  console.log('Imported data/db.json into SQLite.');
}

// ------------------------------------------------------------------ helpers
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const pad = (n) => String(n).padStart(2, '0');
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const isEmail = (s) => typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;
const isDate = (s) => s === '' || s == null || /^\d{4}-\d{2}-\d{2}$/.test(s);
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

class HttpError extends Error { constructor(status, message, code) { super(message); this.status = status; this.code = code; } }

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.heic': 'image/heic', '.pdf': 'application/pdf', '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
function sendHtml(res, status, html, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(html);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'File is too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req, limit = 5 * 1024 * 1024) {
  const buf = await readBody(req, limit);
  try { return JSON.parse(buf.toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Invalid JSON'); }
}

function clientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  return req.socket.remoteAddress || '';
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionCookie(value, maxAge) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE_COOKIES ? '; Secure' : ''}`;
}

// Reject cross-site writes (CSRF). Browsers always send Origin on cross-site POST/PUT/DELETE.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host || new URL(origin).origin === new URL(APP_URL).origin; } catch { return false; }
}

// Tiny in-memory rate limiter for sign-in emails.
const hits = new Map();
function rateLimited(key, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.every((t) => now - t > 3600000)) hits.delete(k); }, 600000).unref();

// ------------------------------------------------------------------ auth
function sitterStatus(user) {
  if (user.role !== 'sitter') return 'active';
  const t = localToday();
  if (user.accessStart && t < user.accessStart) return 'upcoming';
  if (user.accessEnd && t > user.accessEnd) return 'expired';
  return 'active';
}

function publicUser(u) {
  return { ...u, status: sitterStatus(u) };
}

// ------------------------------------------------------------------ API tokens (for AI agents and scripts)
const TOKEN_PREFIX = 'dt_';
function bearer(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  return m ? m[1] : null;
}
function tokenUser(raw) {
  if (!raw.startsWith(TOKEN_PREFIX)) return null;
  const t = S.tokens.byHash(sha256(raw));
  if (!t) return null;
  const user = S.users.get(t.userId);
  if (!user || user.role !== 'admin') return null; // tokens stop working if their owner loses full access
  if (!t.lastUsedAt || Date.now() - Date.parse(t.lastUsedAt) > 5 * 60000) S.tokens.touch(t.id);
  return { ...user, name: t.name, via: 'token', tokenScope: t.scope, tokenId: t.id };
}

async function handleTokens(req, res, parts, me) {
  if (me.role !== 'admin') throw new HttpError(403, 'Only family members can manage AI access.');
  const [, id] = parts;
  if (req.method === 'GET' && !id) return send(res, 200, S.tokens.all());
  if (req.method === 'POST' && !id) {
    const body = await readJson(req, 10000);
    const name = String(body.name || '').trim().slice(0, 60);
    if (!name) throw new HttpError(400, 'Give the token a name, like "Claude on my laptop".');
    const scope = body.scope === 'write' ? 'write' : 'read';
    const raw = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    const created = S.tokens.create({ userId: me.id, name, hash: sha256(raw), hint: raw.slice(-4), scope });
    return send(res, 201, { ...created, token: raw }); // the only time the full token is ever shown
  }
  if (req.method === 'DELETE' && id) {
    if (!S.tokens.remove(id)) throw new HttpError(404, 'Not found');
    return send(res, 200, { ok: true });
  }
  throw new HttpError(405, 'Method not allowed');
}

const MCP = createMcp({ S, version: require('./package.json').version });
async function handleMcp(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'This MCP endpoint is stateless: POST JSON-RPC messages to it.' }));
  }
  if (req.headers.origin && !sameOrigin(req)) throw new HttpError(403, 'Bad origin'); // DNS-rebinding protection
  const raw = bearer(req);
  const user = raw && tokenUser(raw);
  if (!user) {
    res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer realm="DogTracker"' });
    return res.end(JSON.stringify({ error: 'Missing or invalid token. Create one in DogTracker under More → AI assistant access.' }));
  }
  let body;
  try { body = await readJson(req, 1024 * 1024); } catch {
    return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  const [status, reply] = MCP.handle(body, { scope: user.tokenScope, actor: `${user.name} (AI)`, actorId: user.id });
  if (!reply) { res.writeHead(status); return res.end(); }
  return send(res, status, reply);
}

function currentUser(req) {
  const raw = bearer(req);
  if (raw) return tokenUser(raw);
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const hash = sha256(token);
  const s = S.auth.getSession(hash);
  if (!s || s.expires_at < Date.now()) return null;
  const user = S.users.get(s.user_id);
  if (!user) return null;
  // Slide the expiry forward when the session is past its halfway point.
  const full = SESSION_DAYS * 86400000;
  if (s.expires_at - Date.now() < full / 2) S.auth.extendSession(hash, Date.now() + full);
  user.sessionHash = hash;
  return user;
}

async function sendSignInEmail(user, { invitedBy = null } = {}) {
  const token = newToken();
  const ttl = invitedBy ? INVITE_LINK_DAYS * 86400000 : LOGIN_LINK_MINUTES * 60000;
  S.auth.addToken(sha256(token), user.id, Date.now() + ttl);
  const link = `${APP_URL}/auth/verify?token=${token}`;

  if (!invitedBy) {
    return mailer.send({
      to: user.email,
      subject: 'Your DogTracker sign-in link',
      heading: 'Sign in to DogTracker',
      intro: 'Tap the button below to sign in. No password needed.',
      button: 'Sign in',
      link,
      footer: `This link works once and expires in ${LOGIN_LINK_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`,
    });
  }
  const dogs = S.items.all().dogs;
  const names = user.role === 'sitter' ? dogs.filter((d) => user.dogIds.includes(d.id)).map((d) => d.name) : dogs.map((d) => d.name);
  const dogText = names.length ? names.join(' & ') : 'the dogs';
  const inviter = invitedBy.name || invitedBy.email;
  const dates = user.role === 'sitter' && (user.accessStart || user.accessEnd)
    ? ` You'll have access${user.accessStart ? ` from ${user.accessStart}` : ''}${user.accessEnd ? ` through ${user.accessEnd}` : ''}.`
    : '';
  return mailer.send({
    to: user.email,
    subject: user.role === 'sitter' ? `${inviter} shared ${dogText}'s care plan with you` : `${inviter} invited you to DogTracker`,
    heading: user.role === 'sitter' ? `You're looking after ${dogText}!` : 'Join DogTracker',
    intro: user.role === 'sitter'
      ? `${inviter} shared ${dogText}'s care plan with you: feeding, meds, routines, vet contacts and more.${dates}`
      : `${inviter} invited you to help manage ${dogText}'s meds, vet visits and records.`,
    button: user.role === 'sitter' ? 'Open the care plan' : 'Accept invite',
    link,
    footer: `This link expires in ${INVITE_LINK_DAYS} days. Afterwards, sign in any time at ${APP_URL} with this email address. No password needed.`,
  });
}

async function handleRequestLink(req, res) {
  const { email } = await readJson(req, 10000);
  const addr = String(email || '').trim().toLowerCase();
  if (!isEmail(addr)) throw new HttpError(400, 'Please enter a valid email address.');
  if (rateLimited(`ip:${clientIp(req)}`, 10, 15 * 60000) || rateLimited(`email:${addr}`, 3, 15 * 60000)) {
    throw new HttpError(429, 'Too many requests. Please wait a few minutes and try again.');
  }
  const user = S.users.byEmail(addr);
  if (user && DEV_AUTO_LOGIN.includes(addr) && sitterStatus(user) !== 'expired') {
    const session = newToken();
    S.auth.addSession(sha256(session), user.id, Date.now() + SESSION_DAYS * 86400000, String(req.headers['user-agent'] || '').slice(0, 200));
    S.users.touchLogin(user.id);
    console.warn(`DEV_AUTO_LOGIN: signed in ${addr} without a link.`);
    return send(res, 200, { ok: true, signedIn: true }, { 'Set-Cookie': sessionCookie(session, SESSION_DAYS * 86400) });
  }
  // Same response whether or not the address exists, so the form can't be used to discover accounts.
  if (user && sitterStatus(user) !== 'expired') {
    sendSignInEmail(user).catch((err) => console.error(`Failed to send sign-in email to ${addr}:`, err.message));
  } else {
    console.log(`Sign-in requested for ${addr}: ${user ? 'access has ended' : 'no such user'}, no email sent.`);
  }
  return send(res, 200, { ok: true });
}

function authPage(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="same-origin"><title>${escHtml(title)} · DogTracker</title><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/styles.css"></head>
  <body class="logged-out"><main class="login-wrap"><div class="card login-card"><img src="/icon.svg" alt="" class="login-logo">${body}</div></main></body></html>`;
}

function tokenState(token) {
  if (!token) return 'missing';
  const row = S.auth.getToken(sha256(token));
  if (!row) return 'invalid';
  if (row.used_at) return 'used';
  if (row.expires_at < Date.now()) return 'expired';
  return 'ok';
}

// GET shows a confirm button; POST signs in. Email security scanners follow GET links, so a GET must never use up the token.
async function handleVerify(req, res, url) {
  if (req.method === 'GET') {
    const token = url.searchParams.get('token') || '';
    if (tokenState(token) !== 'ok') {
      return sendHtml(res, 400, authPage('Link expired', `<h1>That link has expired</h1>
        <p class="muted">Sign-in links work once and only for a short time. Request a new one.</p>
        <a class="btn primary" href="/">Get a new link</a>`));
    }
    return sendHtml(res, 200, authPage('Sign in', `<h1>Sign in to DogTracker</h1>
      <p class="muted">Tap below to finish signing in on this device.</p>
      <form method="post" action="/auth/verify"><input type="hidden" name="token" value="${escHtml(token)}">
      <button class="btn primary" style="width:100%" type="submit">Continue</button></form>`));
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  if (!sameOrigin(req)) throw new HttpError(403, 'Bad origin');
  const token = new URLSearchParams((await readBody(req, 10000)).toString('utf8')).get('token') || '';
  const hash = sha256(token);
  const row = S.auth.getToken(hash);
  if (tokenState(token) !== 'ok' || !S.auth.consumeToken(hash)) {
    return sendHtml(res, 400, authPage('Link expired', `<h1>That link has expired</h1><p class="muted">Request a new one.</p><a class="btn primary" href="/">Get a new link</a>`));
  }
  const session = newToken();
  S.auth.addSession(sha256(session), row.user_id, Date.now() + SESSION_DAYS * 86400000, String(req.headers['user-agent'] || '').slice(0, 200));
  S.users.touchLogin(row.user_id);
  res.writeHead(303, { Location: '/', 'Set-Cookie': sessionCookie(session, SESSION_DAYS * 86400), 'Cache-Control': 'no-store' });
  return res.end();
}

// ------------------------------------------------------------------ people (admin only)
function cleanUserInput(body, existing = null) {
  const out = {};
  if (body.email !== undefined) {
    const email = String(body.email).trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const other = S.users.byEmail(email);
    if (other && other.id !== existing?.id) throw new HttpError(409, 'Someone with that email already has access.');
    out.email = email;
  }
  if (body.name !== undefined) out.name = String(body.name).trim().slice(0, 80);
  if (body.role !== undefined) {
    if (!['admin', 'sitter'].includes(body.role)) throw new HttpError(400, 'Invalid role');
    out.role = body.role;
  }
  if (body.dogIds !== undefined) {
    const valid = new Set(S.items.all().dogs.map((d) => d.id));
    out.dogIds = (Array.isArray(body.dogIds) ? body.dogIds : []).filter((id) => valid.has(id));
  }
  for (const k of ['accessStart', 'accessEnd']) {
    if (body[k] !== undefined) {
      if (!isDate(body[k])) throw new HttpError(400, 'Invalid date');
      out[k] = body[k] || '';
    }
  }
  const role = out.role || existing?.role;
  if (role === 'admin') { out.dogIds = []; out.accessStart = ''; out.accessEnd = ''; }
  if (role === 'sitter' && !(out.dogIds ?? existing?.dogIds ?? []).length) throw new HttpError(400, 'Pick at least one dog for the sitter.');
  const start = out.accessStart ?? existing?.accessStart; const end = out.accessEnd ?? existing?.accessEnd;
  if (start && end && end < start) throw new HttpError(400, 'Access must end after it starts.');
  return out;
}

async function handleUsers(req, res, parts, me) {
  if (me.role !== 'admin') throw new HttpError(403, 'Only family members can manage access.');
  const [, id, action] = parts; // ['users', id?, action?]

  if (req.method === 'GET' && !id) return send(res, 200, S.users.all().map(publicUser));

  if (req.method === 'POST' && !id) {
    const body = await readJson(req, 20000);
    const data = cleanUserInput({ role: 'sitter', ...body });
    if (!data.email) throw new HttpError(400, 'Email is required.');
    const user = S.users.create({ ...data, invitedBy: me.id });
    if (body.sendInvite !== false) await sendSignInEmail(user, { invitedBy: me });
    return send(res, 201, publicUser(user));
  }

  const user = id && S.users.get(id);
  if (!user) throw new HttpError(404, 'Not found');

  if (req.method === 'POST' && action === 'invite') {
    await sendSignInEmail(user, { invitedBy: me });
    return send(res, 200, { ok: true });
  }
  if (req.method === 'PUT') {
    const data = cleanUserInput(await readJson(req, 20000), user);
    if (user.role === 'admin' && data.role === 'sitter' && S.users.adminCount() <= 1) throw new HttpError(400, 'There must be at least one family member with full access.');
    if (user.id === me.id && data.role === 'sitter') throw new HttpError(400, 'You can\'t remove your own full access.');
    if (data.email && data.email !== user.email && ADMIN_EMAILS.includes(user.email)) throw new HttpError(400, 'This email is set in ADMIN_EMAILS on the server; change it there.');
    const updated = S.users.update(id, data);
    if (data.role && data.role !== user.role) S.auth.deleteUserSessions(id);
    return send(res, 200, publicUser(updated));
  }
  if (req.method === 'DELETE') {
    if (user.id === me.id) throw new HttpError(400, 'You can\'t remove yourself.');
    if (ADMIN_EMAILS.includes(user.email)) throw new HttpError(400, 'This person is set in ADMIN_EMAILS on the server; remove them there first.');
    if (user.role === 'admin' && S.users.adminCount() <= 1) throw new HttpError(400, 'There must be at least one family member with full access.');
    S.users.remove(id); // sessions + tokens cascade
    return send(res, 200, { ok: true });
  }
  throw new HttpError(405, 'Method not allowed');
}

// ------------------------------------------------------------------ data access rules
const SITTER_FILE_CATEGORIES = new Set(['Profile photo', 'Vaccine certificate', 'Insurance']);
const medIsCurrent = (m) => m.active !== false && (!m.endDate || m.endDate >= localToday());

// What a sitter is allowed to see: only their dogs, and only what's useful while dog-sitting.
function sitterView(user) {
  const all = S.items.all();
  const dogs = new Set(user.dogIds);
  const mine = (x) => dogs.has(x.dogId);
  const today = localToday();
  const settings = (all.settings[0] && [{ id: all.settings[0].id, sitterNotes: all.settings[0].sitterNotes || '', emergencyPlan: all.settings[0].emergencyPlan || '' }]) || [];
  return {
    dogs: all.dogs.filter((d) => dogs.has(d.id)).map(({ notes, ...publicFields }) => publicFields), // notes are family-only
    meds: all.meds.filter((m) => mine(m) && medIsCurrent(m)),
    care: all.care.filter(mine),
    visits: all.visits.filter((v) => mine(v) && v.date >= today),
    vaccines: all.vaccines.filter(mine),
    weights: [],
    records: all.records.filter((r) => mine(r) && r.type === 'Sitter note'),
    insurance: all.insurance.filter(mine),
    contacts: all.contacts,
    files: all.files.filter((f) => mine(f) && SITTER_FILE_CATEGORIES.has(f.category)),
    settings,
  };
}

function canSeeFile(user, file) {
  if (user.role === 'admin') return true;
  if (sitterStatus(user) !== 'active') return false;
  return user.dogIds.includes(file.dogId) && SITTER_FILE_CATEGORIES.has(file.category);
}

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));

async function handleData(req, res, url, parts, user) {
  const [collection, id] = parts;
  const admin = user.role === 'admin';

  if (req.method === 'GET' && collection === 'db') return send(res, 200, admin ? S.items.all() : sitterView(user));

  if (collection === 'export' && req.method === 'GET') {
    if (!admin) throw new HttpError(403, 'Not allowed');
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="dogtracker-backup-${localToday()}.json"`,
      'Cache-Control': 'no-store',
    });
    return res.end(JSON.stringify(S.items.all(), null, 2));
  }

  if (collection === 'import' && req.method === 'POST') {
    if (!admin) throw new HttpError(403, 'Not allowed');
    S.items.replaceAll(await readJson(req, 50 * 1024 * 1024));
    return send(res, 200, S.items.all());
  }

  if (collection === 'upload' && req.method === 'POST') {
    if (!admin) throw new HttpError(403, 'Not allowed');
    const name = (url.searchParams.get('name') || 'file').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120);
    const ext = path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, '');
    const fileId = crypto.randomBytes(8).toString('hex');
    const stored = fileId + ext;
    const buf = await readBody(req, MAX_UPLOAD);
    fs.writeFileSync(path.join(UPLOAD_DIR, stored), buf);
    const meta = S.items.insert('files', {
      dogId: url.searchParams.get('dogId') || '',
      name,
      category: url.searchParams.get('category') || 'Other',
      date: url.searchParams.get('date') || localToday(),
      notes: url.searchParams.get('notes') || '',
      stored,
      size: buf.length,
      createdBy: user.name || user.email,
    }, { id: fileId });
    return send(res, 201, meta);
  }

  if (!S.COLLECTIONS.includes(collection)) throw new HttpError(404, 'Unknown collection');

  // ---- create
  if (req.method === 'POST' && !id) {
    let item = await readJson(req);
    if (!admin) {
      // Sitters can only leave notes for the dogs they're looking after.
      if (collection !== 'records' || !user.dogIds.includes(item.dogId)) throw new HttpError(403, 'Not allowed');
      item = { dogId: item.dogId, date: localToday(), type: 'Sitter note', title: String(item.title || '').slice(0, 200), details: String(item.details || '').slice(0, 5000) };
    }
    if (collection === 'settings' && S.items.all().settings.length) throw new HttpError(409, 'Settings already exist');
    item.createdBy = user.name || user.email;
    item.authorId = user.id;
    return send(res, 201, S.items.insert(collection, item));
  }

  const existing = id && S.items.get(collection, id);
  if (!existing) throw new HttpError(404, 'Not found');

  // ---- update
  if (req.method === 'PUT') {
    let patch = await readJson(req);
    if (!admin) {
      const ownsDog = user.dogIds.includes(existing.dogId);
      if (collection === 'meds' && ownsDog) patch = pick(patch, ['lastGiven']);
      else if (collection === 'care' && ownsDog) patch = pick(patch, ['lastDone', 'history']);
      else if (collection === 'records' && existing.authorId === user.id) patch = pick(patch, ['title', 'details']);
      else throw new HttpError(403, 'Not allowed');
      patch.updatedBy = user.name || user.email;
    }
    return send(res, 200, S.items.update(collection, id, patch));
  }

  // ---- delete
  if (req.method === 'DELETE') {
    if (!admin && !(collection === 'records' && existing.authorId === user.id)) throw new HttpError(403, 'Not allowed');
    if (collection === 'dogs') {
      for (const f of S.items.removeDog(id)) fs.rm(path.join(UPLOAD_DIR, f.stored), { force: true }, () => {});
      if (existing.photo) fs.rm(path.join(UPLOAD_DIR, existing.photo), { force: true }, () => {});
    } else {
      S.items.remove(collection, id);
      if (collection === 'files' && existing.stored) fs.rm(path.join(UPLOAD_DIR, existing.stored), { force: true }, () => {});
    }
    return send(res, 200, { ok: true });
  }
  throw new HttpError(405, 'Method not allowed');
}

// ------------------------------------------------------------------ static files
function serveStatic(res, file, headers = {}) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'Not found' });
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...headers });
    res.end(data);
  });
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
  ...(SECURE_COOKIES ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
};

// ------------------------------------------------------------------ router
const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname === '/auth/verify') return await handleVerify(req, res, url);

    if (url.pathname === '/mcp') return await handleMcp(req, res);

    if (url.pathname.startsWith('/api/')) {
      const parts = url.pathname.split('/').filter(Boolean).slice(1);
      // Cookie-authenticated writes must come from our own pages. Bearer tokens aren't sent automatically by browsers.
      if (req.method !== 'GET' && !bearer(req) && !sameOrigin(req)) throw new HttpError(403, 'Bad origin');

      if (parts[0] === 'auth' && parts[1] === 'request' && req.method === 'POST') return await handleRequestLink(req, res);
      if (parts[0] === 'auth' && parts[1] === 'logout' && req.method === 'POST') {
        const token = parseCookies(req)[COOKIE];
        if (token) S.auth.deleteSession(sha256(token));
        return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
      }

      const user = currentUser(req);
      if (!user) throw new HttpError(401, 'Please sign in.', 'signed_out');
      if (parts[0] === 'me') return send(res, 200, { ...publicUser(user), sessionHash: undefined, mailEnabled: mailer.enabled() });
      if (user.role === 'sitter' && sitterStatus(user) !== 'active') throw new HttpError(403, 'Your access isn\'t active right now.', 'access_window');
      if (user.via === 'token') {
        if (['users', 'tokens', 'import'].includes(parts[0])) throw new HttpError(403, 'API tokens can\'t manage people, tokens or restores. Sign in to the app for that.');
        if (req.method !== 'GET' && user.tokenScope !== 'write') throw new HttpError(403, 'This token is read-only.');
      }
      if (parts[0] === 'tokens') return await handleTokens(req, res, parts, user);
      if (parts[0] === 'users') return await handleUsers(req, res, parts, user);
      return await handleData(req, res, url, parts, user);
    }

    if (url.pathname.startsWith('/uploads/')) {
      const user = currentUser(req);
      if (!user) throw new HttpError(401, 'Please sign in.');
      const name = path.basename(decodeURIComponent(url.pathname));
      const meta = S.items.fileByStored(name);
      if (!meta || !canSeeFile(user, meta)) throw new HttpError(404, 'Not found');
      return serveStatic(res, path.join(UPLOAD_DIR, name), {
        'Content-Disposition': `inline; filename="${String(meta.name || name).replace(/[^\w.\- ]/g, '_')}"`,
        'Content-Security-Policy': 'sandbox',
        'Cache-Control': 'private, max-age=86400',
      });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Forbidden');
    return serveStatic(res, file);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: status >= 500 ? 'Something went wrong.' : err.message, code: err.code });
    else res.end();
  }
});

// ------------------------------------------------------------------ housekeeping
function dailyBackup() {
  try {
    const file = path.join(BACKUP_DIR, `dogtracker-${localToday()}.db`);
    S.backupTo(file);
    const old = fs.readdirSync(BACKUP_DIR).filter((f) => /^dogtracker-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -BACKUP_KEEP);
    for (const f of old) fs.rmSync(path.join(BACKUP_DIR, f), { force: true });
    S.auth.purgeExpired();
  } catch (err) {
    console.error('Backup failed:', err.message);
  }
}
setTimeout(dailyBackup, 60000).unref();
setInterval(dailyBackup, 24 * 3600000).unref();

server.listen(PORT, HOST, () => {
  console.log(`DogTracker listening on http://${HOST}:${PORT}  (public URL: ${APP_URL})`);
  console.log(`Data: ${DATA_DIR}`);
  console.log(mailer.enabled() ? `Email: sending via ${process.env.SMTP_HOST}` : 'Email: SMTP not configured, sign-in links are printed here in the log.');
  if (DEV_AUTO_LOGIN.length) console.warn(`WARNING: test mode. These emails sign in with no link: ${DEV_AUTO_LOGIN.join(', ')}. Anyone who can reach this server can use them.`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { server.close(); try { S.db.close(); } catch { /* already closed */ } process.exit(0); });
}
