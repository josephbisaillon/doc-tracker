'use strict';
// SQLite storage using Node's built-in node:sqlite (no native modules, no separate DB server).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const COLLECTIONS = [
  'dogs', 'meds', 'care', 'visits', 'vaccines', 'weights',
  'records', 'insurance', 'contacts', 'files', 'settings',
];

const newId = () => crypto.randomBytes(8).toString('hex');
const nowIso = () => new Date().toISOString();

function open(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'dogtracker.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    -- Dog data. Each record is a JSON document in a named collection.
    CREATE TABLE IF NOT EXISTS items (
      id          TEXT PRIMARY KEY,
      collection  TEXT NOT NULL,
      dog_id      TEXT,
      data        TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      updated_at  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_items_collection ON items(collection);
    CREATE INDEX IF NOT EXISTS idx_items_dog ON items(dog_id);

    CREATE TABLE IF NOT EXISTS users (
      id            TEXT PRIMARY KEY,
      email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name          TEXT NOT NULL DEFAULT '',
      role          TEXT NOT NULL CHECK (role IN ('admin', 'sitter')),
      dog_ids       TEXT NOT NULL DEFAULT '[]',   -- sitters: which dogs they can see
      access_start  TEXT,                          -- sitters: YYYY-MM-DD, inclusive
      access_end    TEXT,                          -- sitters: YYYY-MM-DD, inclusive
      invited_by    TEXT,
      created_at    TEXT NOT NULL,
      last_login_at TEXT
    );

    -- One-time sign-in links. Only a hash of the token is stored.
    CREATE TABLE IF NOT EXISTS login_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      used_at    INTEGER
    );

    -- Personal access tokens for AI agents / scripts. Only a hash is stored.
    CREATE TABLE IF NOT EXISTS api_tokens (
      id           TEXT PRIMARY KEY,
      user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name         TEXT NOT NULL,
      token_hash   TEXT NOT NULL UNIQUE,
      hint         TEXT NOT NULL,
      scope        TEXT NOT NULL CHECK (scope IN ('read', 'write')),
      created_at   TEXT NOT NULL,
      last_used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      user_agent TEXT
    );
  `);

  // ------------------------------------------------------------ items
  const rowToItem = (r) => ({
    ...JSON.parse(r.data),
    id: r.id,
    createdAt: r.created_at,
    ...(r.updated_at ? { updatedAt: r.updated_at } : {}),
  });

  const q = {
    all: db.prepare('SELECT * FROM items ORDER BY created_at'),
    get: db.prepare('SELECT * FROM items WHERE id = ? AND collection = ?'),
    getAny: db.prepare('SELECT * FROM items WHERE id = ?'),
    byField: db.prepare("SELECT * FROM items WHERE collection = 'files' AND json_extract(data, '$.stored') = ?"),
    insert: db.prepare('INSERT INTO items (id, collection, dog_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'),
    update: db.prepare('UPDATE items SET data = ?, dog_id = ?, updated_at = ? WHERE id = ?'),
    del: db.prepare('DELETE FROM items WHERE id = ?'),
    byDog: db.prepare('SELECT * FROM items WHERE dog_id = ?'),
    delByDog: db.prepare('DELETE FROM items WHERE dog_id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM items'),
  };

  function tx(fn) {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  function strip(data) {
    const { id, createdAt, updatedAt, ...rest } = data;
    return rest;
  }

  const items = {
    all() {
      const out = {};
      for (const c of COLLECTIONS) out[c] = [];
      for (const r of q.all.all()) if (out[r.collection]) out[r.collection].push(rowToItem(r));
      return out;
    },
    get(collection, id) {
      const r = q.get.get(id, collection);
      return r ? rowToItem(r) : null;
    },
    fileByStored(stored) {
      const r = q.byField.get(stored);
      return r ? rowToItem(r) : null;
    },
    insert(collection, data, { id = newId(), createdAt = nowIso() } = {}) {
      const clean = strip(data);
      q.insert.run(id, collection, clean.dogId || null, JSON.stringify(clean), createdAt, null);
      return items.get(collection, id);
    },
    update(collection, id, patch) {
      const cur = items.get(collection, id);
      if (!cur) return null;
      const next = { ...strip(cur), ...strip(patch) };
      q.update.run(JSON.stringify(next), next.dogId || null, nowIso(), id);
      return items.get(collection, id);
    },
    remove(collection, id) {
      const cur = items.get(collection, id);
      if (!cur) return null;
      q.del.run(id);
      return cur;
    },
    // Remove a dog and everything attached to it. Returns removed file records so the caller can delete files.
    removeDog(id) {
      return tx(() => {
        const attached = q.byDog.all(id).map(rowToItem);
        q.delByDog.run(id);
        q.del.run(id);
        for (const u of users.all()) {
          if (u.dogIds.includes(id)) users.update(u.id, { dogIds: u.dogIds.filter((d) => d !== id) });
        }
        return attached.filter((x) => x.stored);
      });
    },
    count: () => q.count.get().n,
    // Replace everything with a backup ({ dogs: [...], meds: [...], ... }).
    replaceAll(backup) {
      tx(() => {
        db.exec('DELETE FROM items');
        for (const c of COLLECTIONS) {
          for (const it of Array.isArray(backup[c]) ? backup[c] : []) {
            items.insert(c, it, { id: it.id || newId(), createdAt: it.createdAt || nowIso() });
          }
        }
      });
    },
  };

  // ------------------------------------------------------------ users
  const u = {
    all: db.prepare('SELECT * FROM users ORDER BY role, created_at'),
    byId: db.prepare('SELECT * FROM users WHERE id = ?'),
    byEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    insert: db.prepare(`INSERT INTO users (id, email, name, role, dog_ids, access_start, access_end, invited_by, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    update: db.prepare(`UPDATE users SET email = ?, name = ?, role = ?, dog_ids = ?, access_start = ?, access_end = ? WHERE id = ?`),
    del: db.prepare('DELETE FROM users WHERE id = ?'),
    touch: db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?'),
    adminCount: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'"),
  };
  const rowToUser = (r) => r && ({
    id: r.id,
    email: r.email,
    name: r.name,
    role: r.role,
    dogIds: JSON.parse(r.dog_ids || '[]'),
    accessStart: r.access_start || '',
    accessEnd: r.access_end || '',
    invitedBy: r.invited_by || '',
    createdAt: r.created_at,
    lastLoginAt: r.last_login_at || '',
  });
  const users = {
    all: () => u.all.all().map(rowToUser),
    get: (id) => rowToUser(u.byId.get(id)),
    byEmail: (email) => rowToUser(u.byEmail.get(String(email).trim())),
    create({ email, name = '', role, dogIds = [], accessStart = '', accessEnd = '', invitedBy = '' }) {
      const id = newId();
      u.insert.run(id, email.trim().toLowerCase(), name, role, JSON.stringify(dogIds), accessStart || null, accessEnd || null, invitedBy || null, nowIso());
      return users.get(id);
    },
    update(id, patch) {
      const cur = users.get(id);
      if (!cur) return null;
      const n = { ...cur, ...patch };
      u.update.run(n.email.trim().toLowerCase(), n.name, n.role, JSON.stringify(n.dogIds || []), n.accessStart || null, n.accessEnd || null, id);
      return users.get(id);
    },
    remove: (id) => u.del.run(id),
    touchLogin: (id) => u.touch.run(nowIso(), id),
    adminCount: () => u.adminCount.get().n,
  };

  // ------------------------------------------------------------ tokens + sessions
  const t = {
    insertToken: db.prepare('INSERT INTO login_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
    getToken: db.prepare('SELECT * FROM login_tokens WHERE token_hash = ?'),
    useToken: db.prepare('UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?)'),
    getSession: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
    extendSession: db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?'),
    delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    delUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    purge: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
    purgeTokens: db.prepare('DELETE FROM login_tokens WHERE expires_at < ?'),
  };
  const auth = {
    addToken: (hash, userId, expiresAt) => t.insertToken.run(hash, userId, expiresAt),
    getToken: (hash) => t.getToken.get(hash),
    // Returns true only for the first caller, so a link can never be used twice.
    consumeToken: (hash) => t.useToken.run(Date.now(), hash).changes === 1,
    addSession: (hash, userId, expiresAt, ua) => t.insertSession.run(hash, userId, expiresAt, Date.now(), ua || ''),
    getSession: (hash) => t.getSession.get(hash),
    extendSession: (hash, expiresAt) => t.extendSession.run(expiresAt, hash),
    deleteSession: (hash) => t.delSession.run(hash),
    deleteUserSessions: (userId) => t.delUserSessions.run(userId),
    purgeExpired() { const now = Date.now(); t.purge.run(now); t.purgeTokens.run(now - 86400000); },
  };

  // ------------------------------------------------------------ API tokens
  const k = {
    insert: db.prepare('INSERT INTO api_tokens (id, user_id, name, token_hash, hint, scope, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    all: db.prepare('SELECT t.*, u.email AS user_email, u.name AS user_name FROM api_tokens t JOIN users u ON u.id = t.user_id ORDER BY t.created_at DESC'),
    byHash: db.prepare('SELECT * FROM api_tokens WHERE token_hash = ?'),
    touch: db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?'),
    del: db.prepare('DELETE FROM api_tokens WHERE id = ?'),
  };
  const rowToToken = (r) => r && ({
    id: r.id, userId: r.user_id, name: r.name, hint: r.hint, scope: r.scope,
    createdAt: r.created_at, lastUsedAt: r.last_used_at || '',
    ...(r.user_email ? { createdBy: r.user_name || r.user_email } : {}),
  });
  const tokens = {
    create({ userId, name, hash, hint, scope }) {
      const id = newId();
      k.insert.run(id, userId, name, hash, hint, scope, nowIso());
      return tokens.all().find((t) => t.id === id);
    },
    all: () => k.all.all().map(rowToToken),
    byHash: (hash) => rowToToken(k.byHash.get(hash)),
    touch: (id) => k.touch.run(nowIso(), id),
    remove: (id) => k.del.run(id).changes === 1,
  };

  // Consistent snapshot of the whole database (safe while the app is running).
  function backupTo(file) {
    fs.rmSync(file, { force: true });
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  }

  return { db, items, users, auth, tokens, backupTo, COLLECTIONS };
}

module.exports = { open, COLLECTIONS };
