// Accesso al database. La stessa app funziona con un file locale (file:data/magazzino.db)
// oppure con un database cloud compatibile libSQL (libsql://...).
import { createClient } from '@libsql/client';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sites(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE)`,
  // area: DEPOSITO = magazzino che fornisce; REPARTO = chi richiede (es. file del corridoio)
  `CREATE TABLE IF NOT EXISTS warehouses(id INTEGER PRIMARY KEY AUTOINCREMENT, site_id INTEGER NOT NULL REFERENCES sites(id),
    name TEXT NOT NULL, area TEXT NOT NULL CHECK(area IN('DEPOSITO','REPARTO')), active INTEGER NOT NULL DEFAULT 1, UNIQUE(site_id,name))`,
  `CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    role TEXT NOT NULL, caps TEXT NOT NULL, site_id INTEGER REFERENCES sites(id), warehouse_ids TEXT, pin TEXT NOT NULL,
    must_change INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, failed INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS articles(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '', box_qty INTEGER NOT NULL DEFAULT 0, photo_id INTEGER, active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS barcodes(code TEXT PRIMARY KEY, article_id INTEGER NOT NULL REFERENCES articles(id), size TEXT NOT NULL DEFAULT '', qty INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS stock(id INTEGER PRIMARY KEY AUTOINCREMENT, warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    article_id INTEGER NOT NULL REFERENCES articles(id), size TEXT NOT NULL, state TEXT NOT NULL, location TEXT NOT NULL, pallet TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK(qty>=0), blocked INTEGER NOT NULL DEFAULT 0, counted_at TEXT, updated_at TEXT NOT NULL,
    UNIQUE(warehouse_id,article_id,size,state,location,pallet))`,
  `CREATE INDEX IF NOT EXISTS stock_article ON stock(article_id,size)`,
  `CREATE INDEX IF NOT EXISTS stock_place ON stock(warehouse_id,location)`,
  `CREATE TABLE IF NOT EXISTS minimums(warehouse_id INTEGER NOT NULL, article_id INTEGER NOT NULL, size TEXT NOT NULL, qty INTEGER NOT NULL, PRIMARY KEY(warehouse_id,article_id,size))`,
  // Registro: si aggiunge soltanto, non si modifica mai.
  `CREATE TABLE IF NOT EXISTS movements(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user_id INTEGER NOT NULL, type TEXT NOT NULL,
    article_id INTEGER NOT NULL, size TEXT NOT NULL, state TEXT NOT NULL, warehouse_id INTEGER NOT NULL, location TEXT NOT NULL, pallet TEXT NOT NULL,
    qty INTEGER NOT NULL, balance INTEGER NOT NULL, ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS mov_article ON movements(article_id,id)`,
  `CREATE INDEX IF NOT EXISTS mov_ts ON movements(ts)`,
  `CREATE TABLE IF NOT EXISTS receipts(id INTEGER PRIMARY KEY AUTOINCREMENT, site_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at TEXT NOT NULL,
    doc TEXT NOT NULL DEFAULT '', supplier TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', pieces INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS photos(id INTEGER PRIMARY KEY AUTOINCREMENT, site_id INTEGER, receipt_id INTEGER, mime TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS requests(id INTEGER PRIMARY KEY AUTOINCREMENT, site_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    for_date TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, ready_at TEXT, received_at TEXT, prepared_by INTEGER)`,
  `CREATE TABLE IF NOT EXISTS request_lines(id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL REFERENCES requests(id), article_id INTEGER NOT NULL,
    size TEXT NOT NULL, qty INTEGER NOT NULL, reserved INTEGER NOT NULL DEFAULT 0, prepared INTEGER NOT NULL DEFAULT 0, received INTEGER,
    free_at INTEGER NOT NULL DEFAULT 0, own_at INTEGER NOT NULL DEFAULT 0, not_found INTEGER NOT NULL DEFAULT 0, waiting INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS rl_req ON request_lines(request_id)`,
  `CREATE INDEX IF NOT EXISTS rl_art ON request_lines(article_id,size)`,
  `CREATE TABLE IF NOT EXISTS picks(id INTEGER PRIMARY KEY AUTOINCREMENT, line_id INTEGER NOT NULL, warehouse_id INTEGER NOT NULL, state TEXT NOT NULL,
    location TEXT NOT NULL, pallet TEXT NOT NULL, qty INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS checks(id INTEGER PRIMARY KEY AUTOINCREMENT, warehouse_id INTEGER NOT NULL, location TEXT NOT NULL, article_id INTEGER, reason TEXT NOT NULL,
    created_at TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS counts(id INTEGER PRIMARY KEY AUTOINCREMENT, warehouse_id INTEGER NOT NULL, location TEXT NOT NULL, user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL, status TEXT NOT NULL, lines TEXT NOT NULL, total INTEGER NOT NULL, wrong INTEGER NOT NULL, closed_by INTEGER, closed_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, ts TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, link TEXT NOT NULL DEFAULT '', read INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id,read)`,
  `CREATE TABLE IF NOT EXISTS imports(hash TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, warehouse_id INTEGER, rows INTEGER NOT NULL, user_id INTEGER NOT NULL, ts TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ops(id TEXT PRIMARY KEY, response TEXT NOT NULL, ts INTEGER NOT NULL)`,
];

const plain = (rs) => rs.rows.map((r) => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]])));

function api(exec, batch) {
  const all = async (sql, args = []) => plain(await exec({ sql, args }));
  return {
    all,
    one: async (sql, args) => (await all(sql, args))[0] ?? null,
    run: async (sql, args = []) => {
      const rs = await exec({ sql, args });
      return { id: Number(rs.lastInsertRowid ?? 0), changes: rs.rowsAffected };
    },
    // INSERT di molte righe con pochi viaggi verso il database.
    insertMany: async (head, rows, tail = '', chunk = 200) => {
      const stmts = [];
      for (let i = 0; i < rows.length; i += chunk) {
        const part = rows.slice(i, i + chunk);
        const marks = part.map((r) => `(${r.map(() => '?').join(',')})`).join(',');
        stmts.push({ sql: `${head} VALUES ${marks} ${tail}`, args: part.flat() });
      }
      if (stmts.length) await batch(stmts);
    },
  };
}

export async function openDb(url, authToken) {
  if (url.startsWith('file:')) mkdirSync(dirname(url.slice(5)) || '.', { recursive: true });
  const client = createClient({ url, authToken, intMode: 'number' });
  if (url.startsWith('file:')) await client.execute('PRAGMA journal_mode=WAL');
  await client.batch(SCHEMA, 'write');

  let tail = Promise.resolve();
  const queue = (fn) => { const job = tail.then(fn); tail = job.catch(() => {}); return job; };
  const direct = api((s) => client.execute(s), (s) => client.batch(s, 'write'));
  return {
    all: direct.all, one: direct.one,
    run: (...a) => queue(() => direct.run(...a)),
    // Le operazioni che cambiano le quantità passano una alla volta: due persone
    // non possono prelevare gli stessi pezzi.
    tx(fn) {
      return queue(async () => {
        const t = await client.transaction('write');
        try {
          const out = await fn(api((s) => t.execute(s), (s) => t.batch(s)));
          await t.commit();
          return out;
        } catch (e) {
          try { await t.rollback(); } catch { /* transazione già chiusa */ }
          throw e;
        } finally { t.close(); }
      });
    },
    close: () => client.close(),
  };
}
