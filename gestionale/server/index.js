import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { openDb } from './db.js';
import * as L from './logic.js';
import { CAPS, ROLES, sha, newToken, hashPin, checkPin, pinProblem } from './auth.js';
import { aiReady, readDocument } from './ai.js';

const { AppError, now, text, up, int } = L;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NM = join(ROOT, 'node_modules');
const VENDOR = {
  '/vendor/xlsx.js': join(NM, 'xlsx/dist/xlsx.full.min.js'),
  '/vendor/zxing.js': join(NM, 'zxing-wasm/dist/iife/reader/index.js'),
  '/vendor/zxing.wasm': join(NM, 'zxing-wasm/dist/reader/zxing_reader.wasm'),
  '/vendor/qrcode.js': join(NM, 'qrcode-generator/dist/qrcode.js'),
};
const PUBLIC = new Set(['/index.html', '/app.js', '/ui.js', '/scan.js', '/excel.js', '/style.css', '/sw.js', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png']);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json' };
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(self), microphone=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const SESSION_MS = 30 * 864e5;
const MAX_BODY = 25 * 1024 * 1024;

export async function createApp({ dbUrl, dbToken, setupCode }) {
  const db = await openDb(dbUrl, dbToken);
  const setup = setupCode || String(randomInt(100000, 1000000));
  const live = new Set(); // collegamenti aperti per gli aggiornamenti in tempo reale
  const hits = new Map();
  const running = new Map();

  const setting = async (k, d) => { const r = await db.one('SELECT value FROM settings WHERE key=?', [k]); return r ? JSON.parse(r.value) : d; };
  const limited = (key, max, ms) => {
    const t = Date.now(), h = hits.get(key);
    if (hits.size > 5000) hits.clear();
    if (!h || t - h.t > ms) { hits.set(key, { t, n: 1 }); return false; }
    return ++h.n > max;
  };
  const broadcast = (site) => { for (const c of live) if (!site || !c.site || c.site === site) c.res.write('data: change\n\n'); };

  async function context(req) {
    const token = /(?:^|;\s*)sm=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
    if (!token) return null;
    const u = await db.one('SELECT u.*,s.expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND u.active=1', [sha(token)]);
    if (!u || u.expires < Date.now()) return null;
    const caps = JSON.parse(u.caps), ids = u.warehouse_ids ? JSON.parse(u.warehouse_ids) : null;
    const sites = await db.all(u.site_id ? 'SELECT * FROM sites WHERE id=?' : 'SELECT * FROM sites ORDER BY id', u.site_id ? [u.site_id] : []);
    const asked = Number(req.headers['x-site'] || new URL(req.url, 'http://x').searchParams.get('site'));
    const site = (sites.find((s) => s.id === asked) || sites[0]).id;
    const warehouses = await db.all('SELECT * FROM warehouses WHERE site_id=? AND active=1 ORDER BY area,id', [site]);
    const ctx = {
      user: { id: u.id, name: u.name, username: u.username, role: u.role, must_change: !!u.must_change }, token: sha(token), caps, sites, site, warehouses,
      can: (c) => caps.includes(c),
      need(c) { if (!caps.includes(c)) throw new AppError('Non hai il permesso per questa operazione.', 403); },
      scope: (id) => !ids || ids.includes(Number(id)),
      mine(id) {
        const w = warehouses.find((x) => x.id === Number(id));
        if (!w) throw new AppError('Magazzino non trovato.', 404);
        if (!ctx.scope(id)) throw new AppError(`Non puoi modificare il magazzino ${w.name}.`, 403);
        return w;
      },
    };
    return ctx;
  }

  async function login(b, req) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
    if (limited(`l:${ip}`, 40, 10 * 60e3)) throw new AppError('Troppi tentativi. Riprova tra 10 minuti.', 429);
    const u = await db.one('SELECT * FROM users WHERE username=? AND active=1', [text(b.username, 40).toLowerCase()]);
    if (u && u.locked_until > Date.now()) throw new AppError(`Accesso bloccato per sicurezza. Riprova tra ${Math.ceil((u.locked_until - Date.now()) / 60e3)} minuti.`, 429);
    // Il tentativo si conta prima della verifica: molte richieste insieme non aggirano il blocco.
    if (u) await db.run('UPDATE users SET failed=failed+1,locked_until=CASE WHEN failed+1>=5 THEN ? ELSE 0 END WHERE id=?', [Date.now() + Math.min(60, 5 * 2 ** Math.max(0, u.failed - 4)) * 60e3, u.id]);
    if (!(await checkPin(b.pin, u?.pin))) throw new AppError('Nome o PIN sbagliato.', 401);
    await db.run('UPDATE users SET failed=0,locked_until=0 WHERE id=?', [u.id]);
    return session(u.id);
  }
  async function session(userId) {
    const token = newToken();
    await db.run('DELETE FROM sessions WHERE expires<?', [Date.now()]);
    await db.run('INSERT INTO sessions VALUES(?,?,?)', [sha(token), userId, Date.now() + SESSION_MS]);
    return token;
  }
  const checkUser = (b) => {
    const username = text(b.username, 40).toLowerCase(), name = text(b.name, 60);
    if (!/^[a-z0-9._-]{2,40}$/.test(username)) throw new AppError('Il nome per entrare può avere solo lettere e numeri, senza spazi.');
    if (!name) throw new AppError('Scrivi il nome.');
    return { username, name };
  };
  async function firstSetup(b) {
    if (limited('setup', 10, 10 * 60e3)) throw new AppError('Troppi tentativi. Riprova tra 10 minuti.', 429);
    const { username, name } = checkUser(b), bad = pinProblem(b.pin);
    if (sha(String(b.code)) !== sha(setup)) throw new AppError('Codice di attivazione sbagliato.', 403);
    if (bad) throw new AppError(bad);
    const pin = await hashPin(b.pin);
    return session(await db.tx(async (t) => {
      if (await t.one('SELECT 1 x FROM users LIMIT 1')) throw new AppError('Il gestionale è già attivo.', 409);
      const site = (await t.run('INSERT INTO sites(name) VALUES(?)', [text(b.site, 60) || 'Teramo'])).id;
      for (const [n, a] of [['Tessitura 1', 'DEPOSITO'], ['Tessitura 2', 'DEPOSITO'], ['Corridoio', 'REPARTO']]) await t.run('INSERT INTO warehouses(site_id,name,area) VALUES(?,?,?)', [site, n, a]);
      return (await t.run(`INSERT INTO users(username,name,role,caps,pin,must_change,created_at) VALUES(?,?,'ADMIN',?,?,0,?)`, [username, name, JSON.stringify(ROLES.ADMIN.caps), pin, now()])).id;
    }));
  }

  /* ---------- letture ---------- */
  const qs = (v) => `%${up(v).replace(/[\\%_]/g, '\\$&')}%`;
  const day = (v, d) => (/^\d{4}-\d\d-\d\d$/.test(v || '') ? v : d);
  const GET = {
    async home(c) {
      const days = await setting('request_days', [2, 4]);
      const out = { rounds: L.nextRounds(days), days };
      out.requests = c.can('request.prepare') || c.can('request.create') || c.can('reports')
        ? await db.all(`SELECT r.id,r.for_date,r.status,u.name user,COUNT(l.id) lines,SUM(l.qty) qty,SUM(l.prepared) prepared,SUM(l.reserved) reserved FROM requests r JOIN users u ON u.id=r.user_id JOIN request_lines l ON l.request_id=r.id
          WHERE r.site_id=? AND r.status IN('INVIATA','IN_PREPARAZIONE','PRONTA') GROUP BY r.id ORDER BY r.for_date,r.id`, [c.site]) : [];
      const mine = (rows) => rows.filter((r) => c.scope(r.warehouse_id));
      out.checks = c.can('count.do') ? mine(await db.all('SELECT k.*,w.name warehouse FROM checks k JOIN warehouses w ON w.id=k.warehouse_id WHERE k.done=0 AND w.site_id=? AND w.active=1 ORDER BY k.id', [c.site])) : [];
      out.approvals = c.can('count.approve') ? mine(await db.all(`SELECT k.id,k.warehouse_id FROM counts k JOIN warehouses w ON w.id=k.warehouse_id WHERE k.status='DA_APPROVARE' AND w.site_id=? AND w.active=1`, [c.site])).length : 0;
      out.waiting = c.can('request.create') || c.can('request.prepare') ? await waiting(c) : [];
      out.low = mine(await db.all(`SELECT * FROM (SELECT m.warehouse_id,w.name warehouse,m.article_id,a.code,a.description,m.size,m.qty min,COALESCE((SELECT SUM(qty) FROM stock s WHERE s.warehouse_id=m.warehouse_id AND s.article_id=m.article_id AND s.size=m.size),0) qty
        FROM minimums m JOIN warehouses w ON w.id=m.warehouse_id JOIN articles a ON a.id=m.article_id WHERE w.site_id=? AND w.active=1) WHERE qty<min ORDER BY code`, [c.site]));
      out.empty = !(await db.one('SELECT 1 x FROM articles LIMIT 1'));
      out.unread = (await db.one('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read=0', [c.user.id])).n;
      return out;
    },
    async search(c, q) { c.need('stock.view'); return L.search(db, c, q.get('q'), Math.min(200, Number(q.get('limit')) || 40)); },
    async scan(c, q) { c.need('stock.view'); return L.scan(db, c, q.get('code')); },
    async article(c, q) {
      c.need('stock.view');
      const [a] = await L.summaries(db, c, [Number(q.get('id')) || 0]);
      if (!a) throw new AppError('Articolo non trovato.', 404);
      a.places = await db.all(`SELECT s.*,w.name warehouse,w.area FROM stock s JOIN warehouses w ON w.id=s.warehouse_id WHERE w.site_id=? AND s.article_id=? AND s.qty>0 ORDER BY w.area,w.id,s.location,s.size`, [c.site, a.id]);
      a.codes = await db.all('SELECT * FROM barcodes WHERE article_id=?', [a.id]);
      a.minimums = await db.all('SELECT m.*,w.name warehouse FROM minimums m JOIN warehouses w ON w.id=m.warehouse_id WHERE w.site_id=? AND m.article_id=?', [c.site, a.id]);
      a.used_sizes = (await db.all('SELECT DISTINCT size FROM (SELECT size FROM stock WHERE article_id=? UNION SELECT size FROM barcodes WHERE article_id=? UNION SELECT size FROM request_lines WHERE article_id=?)', [a.id, a.id, a.id])).map((r) => r.size).sort((x, y) => L.sizeRank(x) - L.sizeRank(y) || x.localeCompare(y, 'it', { numeric: true }));
      if (a.used_sizes.length > 1 && !a.sizes.some((z) => z.size === '')) a.used_sizes = a.used_sizes.filter(Boolean);
      if (a.used_sizes.length === 1 && !a.used_sizes[0] && !a.sizes.length) a.used_sizes = []; // solo un codice a barre senza taglia: non sappiamo ancora nulla
      return a;
    },
    async stock(c, q) {
      c.need('stock.view');
      const w = ['w.site_id=?', 's.qty>0'], args = [c.site];
      if (q.get('wh')) { w.push('s.warehouse_id=?'); args.push(Number(q.get('wh'))); }
      if (q.get('loc') != null) { w.push('s.location=?'); args.push(up(q.get('loc'))); }
      if (q.get('pallet')) { w.push('s.pallet=?'); args.push(up(q.get('pallet'))); }
      const rows = await db.all(`SELECT s.*,a.code,a.description,a.category,w.name warehouse FROM stock s JOIN articles a ON a.id=s.article_id JOIN warehouses w ON w.id=s.warehouse_id WHERE ${w.join(' AND ')} ORDER BY w.id,s.location,s.pallet,a.code,s.size,s.state LIMIT 100000`, args);
      const group = (r) => `${r.warehouse_id}|${r.location}|${r.pallet}|${r.code}`; // taglie in ordine naturale: S, M, L
      return rows.sort((a, b) => (group(a) === group(b) ? L.sizeRank(a.size) - L.sizeRank(b.size) : 0));
    },
    async locations(c, q) {
      c.need('stock.view');
      const rows = await db.all(`SELECT s.warehouse_id,s.location,SUM(s.qty>0) items,SUM(s.qty) qty,MIN(CASE WHEN s.qty>0 THEN COALESCE(s.counted_at,'') END) counted,MAX(s.blocked) blocked FROM stock s JOIN warehouses w ON w.id=s.warehouse_id
        WHERE w.site_id=? ${q.get('wh') ? 'AND s.warehouse_id=?' : ''} GROUP BY 1,2 ORDER BY s.warehouse_id,s.location`, q.get('wh') ? [c.site, Number(q.get('wh'))] : [c.site]);
      return rows.sort((a, b) => a.warehouse_id - b.warehouse_id || a.location.localeCompare(b.location, 'it', { numeric: true })); // R9 prima di R10
    },
    async requests(c) {
      return db.all(`SELECT r.*,u.name user,COUNT(l.id) lines,SUM(l.qty) qty,SUM(l.prepared) prepared,SUM(l.reserved) reserved FROM requests r JOIN users u ON u.id=r.user_id JOIN request_lines l ON l.request_id=r.id WHERE r.site_id=? GROUP BY r.id ORDER BY r.id DESC LIMIT 200`, [c.site]);
    },
    async request(c, q) { return L.requestDetail(db, c, q.get('id')); },
    async suggest(c) {
      // Cosa conviene chiedere: sotto scorta, in attesa e articoli chiesti spesso ma ora quasi finiti in corridoio.
      c.need('request.create');
      const w = c.warehouses.find((x) => x.area === 'REPARTO' && c.scope(x.id));
      if (!w) return [];
      const low = (await GET.home(c)).low.filter((l) => l.warehouse_id === w.id).map((l) => ({ article_id: l.article_id, size: l.size, qty: l.min - l.qty, why: `In corridoio ne hai ${l.qty}, il minimo è ${l.min}` }));
      const wait = (await waiting(c)).filter((x) => x.free > 0 && x.warehouse_id === w.id).map((x) => ({ article_id: x.article_id, size: x.size, qty: Math.min(x.missing, x.free), why: 'Lo aspettavi: è arrivato' }));
      const often = (await db.all(`SELECT article_id,size,n,q,own FROM (SELECT l.article_id,l.size,COUNT(*) n,CAST(ROUND(AVG(l.qty)) AS INTEGER) q,COALESCE((SELECT SUM(qty) FROM stock s WHERE s.warehouse_id=? AND s.article_id=l.article_id AND s.size=l.size),0) own
        FROM request_lines l JOIN requests r ON r.id=l.request_id WHERE r.warehouse_id=? AND r.status<>'ANNULLATA' AND r.created_at>? GROUP BY 1,2) WHERE n>=2 AND own<q ORDER BY n DESC LIMIT 15`, [w.id, w.id, new Date(Date.now() - 60 * 864e5).toISOString()]))
        .map((x) => ({ article_id: x.article_id, size: x.size, qty: x.q, why: `Lo chiedi spesso, in corridoio ne hai ${x.own}` }));
      const seen = new Set(), list = [...wait, ...low, ...often].filter((x) => { const k = `${x.article_id}|${x.size}`; return !seen.has(k) && seen.add(k); });
      const s = await L.summaries(db, c, [...new Set(list.map((x) => x.article_id))]);
      return list.map((x) => { const a = s.find((y) => y.id === x.article_id), z = a.sizes.find((y) => y.size === x.size); return { ...x, code: a.code, description: a.description, box_qty: a.box_qty, free: z?.free || 0, own: z?.own || 0 }; }).filter((x) => x.free > 0);
    },
    async counts(c) {
      c.need('count.do');
      const rows = (await db.all(`SELECT k.*,u.name user,w.name warehouse FROM counts k JOIN users u ON u.id=k.user_id JOIN warehouses w ON w.id=k.warehouse_id WHERE w.site_id=? AND k.status='DA_APPROVARE' ORDER BY k.id`, [c.site])).filter((r) => c.scope(r.warehouse_id));
      const arts = new Map((await L.summaries(db, c, [...new Set(rows.flatMap((r) => JSON.parse(r.lines).map((l) => l.article_id)))])).map((a) => [a.id, a]));
      return rows.map((r) => ({ ...r, lines: JSON.parse(r.lines).map((l) => ({ ...l, code: arts.get(l.article_id)?.code, description: arts.get(l.article_id)?.description })) }));
    },
    async movements(c, q) {
      c.need('reports');
      const w = ['w.site_id=?', 'm.ts>=?', 'm.ts<?'], args = [c.site, day(q.get('from'), '2000-01-01'), `${day(q.get('to'), '2999-12-31')}T99`];
      if (q.get('q')) { w.push(`(a.code LIKE ? ESCAPE '\\' OR UPPER(a.description) LIKE ? ESCAPE '\\' OR UPPER(u.name) LIKE ? ESCAPE '\\' OR m.location LIKE ? ESCAPE '\\')`); args.push(...Array(4).fill(qs(q.get('q')))); }
      if (q.get('article')) { w.push('m.article_id=?'); args.push(Number(q.get('article'))); }
      if (!q.get('import')) w.push(`m.type<>'IMPORT'`);
      return db.all(`SELECT m.*,a.code,a.description,u.name user,w.name warehouse FROM movements m JOIN articles a ON a.id=m.article_id JOIN users u ON u.id=m.user_id JOIN warehouses w ON w.id=m.warehouse_id WHERE ${w.join(' AND ')} ORDER BY m.id DESC LIMIT ?`, [...args, Math.min(50000, Number(q.get('limit')) || 200)]);
    },
    async report(c, q) {
      c.need('reports');
      const from = day(q.get('from'), '2000-01-01');
      const lines = await db.all(`SELECT l.*,a.code,a.description FROM request_lines l JOIN requests r ON r.id=l.request_id JOIN articles a ON a.id=l.article_id WHERE r.site_id=? AND r.created_at>=? AND r.status IN('PRONTA','RICEVUTA','CHIUSA')`, [c.site, from]);
      const miss = lines.filter((l) => l.prepared < l.qty), top = new Map();
      for (const l of miss) { const k = `${l.code} ${l.size}`; const x = top.get(k) || { code: l.code, size: l.size, description: l.description, times: 0, pieces: 0 }; x.times++; x.pieces += l.qty - l.prepared; top.set(k, x); }
      const cnt = await db.one(`SELECT COALESCE(SUM(k.total),0) total,COALESCE(SUM(k.wrong),0) wrong,COUNT(*) n FROM counts k JOIN warehouses w ON w.id=k.warehouse_id WHERE w.site_id=? AND k.created_at>=? AND k.status='APPLICATO'`, [c.site, from]);
      return {
        lines: lines.length, full: lines.length - miss.length, partial: miss.filter((l) => l.prepared > 0).length, none: miss.filter((l) => !l.prepared).length,
        why: { not_found: miss.filter((l) => l.not_found).length, sold_out: miss.filter((l) => !l.not_found && l.free_at < l.qty).length, other: miss.filter((l) => !l.not_found && l.free_at >= l.qty).length, had: lines.filter((l) => l.own_at >= l.qty).length },
        top: [...top.values()].sort((a, b) => b.times - a.times || b.pieces - a.pieces).slice(0, 10), counts: cnt,
        stock: await db.all(`SELECT w.name warehouse,w.area,COALESCE(SUM(s.qty),0) qty,COUNT(DISTINCT CASE WHEN s.qty>0 THEN s.article_id END) articles FROM warehouses w LEFT JOIN stock s ON s.warehouse_id=w.id WHERE w.site_id=? AND w.active=1 GROUP BY w.id ORDER BY w.area,w.id`, [c.site]),
        still: await db.all(`SELECT a.id,a.code,a.description,SUM(s.qty) qty FROM stock s JOIN articles a ON a.id=s.article_id JOIN warehouses w ON w.id=s.warehouse_id WHERE w.site_id=? AND s.qty>0 GROUP BY a.id HAVING MAX(s.updated_at)<? ORDER BY qty DESC LIMIT 20`, [c.site, new Date(Date.now() - 180 * 864e5).toISOString()]),
      };
    },
    async receipts(c) {
      c.need('reports');
      const r = await db.all('SELECT r.*,u.name user FROM receipts r JOIN users u ON u.id=r.user_id WHERE r.site_id=? ORDER BY r.id DESC LIMIT 100', [c.site]);
      const p = await db.all('SELECT id,receipt_id FROM photos WHERE site_id=? AND receipt_id IS NOT NULL', [c.site]);
      return r.map((x) => ({ ...x, photos: p.filter((y) => y.receipt_id === x.id).map((y) => y.id) }));
    },
    async notifications(c) { return db.all('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50', [c.user.id]); },
    async imports(c) { c.need('import'); return db.all('SELECT i.name,i.kind,i.rows,i.ts,u.name user,w.name warehouse FROM imports i JOIN users u ON u.id=i.user_id LEFT JOIN warehouses w ON w.id=i.warehouse_id WHERE w.site_id=? ORDER BY i.ts DESC', [c.site]); },
    async users(c) {
      c.need('admin');
      return (await db.all('SELECT id,username,name,role,caps,site_id,warehouse_ids,active,must_change FROM users ORDER BY active DESC,name')).map((u) => ({ ...u, caps: JSON.parse(u.caps), warehouse_ids: u.warehouse_ids && JSON.parse(u.warehouse_ids) }));
    },
    async places(c) { c.need('admin'); return { sites: await db.all('SELECT * FROM sites ORDER BY id'), warehouses: await db.all('SELECT * FROM warehouses ORDER BY site_id,area,id'), days: await setting('request_days', [2, 4]) }; },
  };
  async function waiting(c) {
    const rows = await db.all(`SELECT l.id,l.article_id,l.size,l.qty-l.prepared missing,r.warehouse_id,r.user_id,u.name user,a.code,a.description FROM request_lines l JOIN requests r ON r.id=l.request_id JOIN users u ON u.id=r.user_id JOIN articles a ON a.id=l.article_id WHERE r.site_id=? AND l.waiting=1 ORDER BY l.id`, [c.site]);
    const s = await L.summaries(db, c, [...new Set(rows.map((r) => r.article_id))]);
    return rows.map((r) => ({ ...r, free: s.find((a) => a.id === r.article_id)?.sizes.find((z) => z.size === r.size)?.free || 0 }));
  }

  /* ---------- scritture (tutte dentro una transazione) ---------- */
  const POST = {
    in: L.stockIn, out: L.stockOut, move: L.stockMove, count: L.saveCount,
    'count-approve': (t, c, b) => L.applyCount(t, c, b.id), 'count-reject': (t, c, b) => L.rejectCount(t, c, b.id),
    request: L.createRequest, pick: (t, c, b) => L.pick(t, c, b.id, b), unpick: (t, c, b) => L.unpick(t, c, b.id, b), 'not-found': (t, c, b) => L.notFound(t, c, b.id, b),
    ready: (t, c, b) => L.ready(t, c, b.id), receive: (t, c, b) => L.receive(t, c, b.id, b), cancel: (t, c, b) => L.cancelRequest(t, c, b.id),
    async 'stop-waiting'(t, c, b) {
      c.need('request.create');
      const l = await t.one('SELECT r.warehouse_id FROM request_lines l JOIN requests r ON r.id=l.request_id WHERE l.id=?', [Number(b.id)]);
      if (l) { c.mine(l.warehouse_id); await t.run('UPDATE request_lines SET waiting=0 WHERE id=?', [Number(b.id)]); }
      return { ok: true };
    },
    async article(t, c, b) {
      // Chi fa entrata merci può creare un articolo nuovo; per correggere quelli esistenti serve il permesso.
      if (!c.can('article.edit') && !(c.can('stock.in') && !b.id)) c.need('article.edit');
      const id = await L.saveArticle(t, b);
      if (b.photo) await t.run('UPDATE articles SET photo_id=? WHERE id=?', [await L.savePhoto(t, c, b.photo), id]);
      return { id };
    },
    async barcode(t, c, b) {
      if (!c.can('article.edit')) c.need('stock.in');
      const code = text(b.code, 100);
      if (!code) throw new AppError('Codice a barre vuoto.');
      if (!(await t.one('SELECT 1 x FROM articles WHERE id=?', [Number(b.article_id)]))) throw new AppError('Articolo non trovato.', 404);
      if (await t.one('SELECT 1 x FROM barcodes WHERE code=?', [code])) c.need('article.edit'); // riassociare è una correzione
      await t.run('INSERT INTO barcodes VALUES(?,?,?,?) ON CONFLICT(code) DO UPDATE SET article_id=excluded.article_id,size=excluded.size,qty=excluded.qty', [code, Number(b.article_id), up(b.size), int(b.qty || 0, 'La quantità', 0)]);
      return { ok: true };
    },
    async 'barcode-delete'(t, c, b) { c.need('article.edit'); await t.run('DELETE FROM barcodes WHERE code=?', [String(b.code)]); return { ok: true }; },
    async minimum(t, c, b) {
      if (!c.can('article.edit')) c.need('request.create');
      const w = c.mine(b.warehouse_id), qty = int(b.qty, 'Il minimo', 0), k = [w.id, Number(b.article_id), up(b.size)];
      if (qty) await t.run('INSERT INTO minimums VALUES(?,?,?,?) ON CONFLICT(warehouse_id,article_id,size) DO UPDATE SET qty=excluded.qty', [...k, qty]);
      else await t.run('DELETE FROM minimums WHERE warehouse_id=? AND article_id=? AND size=?', k);
      return { ok: true };
    },
    async 'import-articles'(t, c, b) { c.need('import'); return L.importArticles(t, b); },
    async 'import-stock'(t, c, b) { c.need('import'); return L.importStock(t, c, b); },
    async read(t, c) { await t.run('UPDATE notifications SET read=1 WHERE user_id=?', [c.user.id]); return { ok: true }; },
    async user(t, c, b) {
      c.need('admin');
      const { username, name } = checkUser(b), old = b.id ? await t.one('SELECT * FROM users WHERE id=?', [Number(b.id)]) : null;
      if (b.id && !old) throw new AppError('Persona non trovata.', 404);
      if (!ROLES[b.role]) throw new AppError('Scegli il ruolo.');
      const caps = [...new Set(b.caps || [])].filter((x) => CAPS[x]), active = b.active === false ? 0 : 1;
      if (old && old.id === c.user.id && (!active || !caps.includes('admin'))) throw new AppError('Non puoi togliere a te stesso i permessi di amministratore.');
      const site = b.site_id ? Number(b.site_id) : null;
      if (site && !(await t.one('SELECT 1 x FROM sites WHERE id=?', [site]))) throw new AppError('Sede non trovata.');
      const whs = Array.isArray(b.warehouse_ids) ? JSON.stringify(b.warehouse_ids.map(Number)) : null;
      if ((await t.one('SELECT id FROM users WHERE username=?', [username]))?.id !== old?.id && (await t.one('SELECT id FROM users WHERE username=?', [username]))) throw new AppError('Questo nome per entrare è già usato.');
      let id = old?.id;
      if (b.pin || !old) {
        if (pinProblem(b.pin)) throw new AppError(pinProblem(b.pin));
        b.hash = await hashPin(b.pin);
      }
      if (old) {
        await t.run('UPDATE users SET username=?,name=?,role=?,caps=?,site_id=?,warehouse_ids=?,active=? WHERE id=?', [username, name, b.role, JSON.stringify(caps), site, whs, active, id]);
        if (b.hash) await t.run('UPDATE users SET pin=?,must_change=1,failed=0,locked_until=0 WHERE id=?', [b.hash, id]);
        if (b.hash || !active) await t.run('DELETE FROM sessions WHERE user_id=?', [id]);
      } else id = (await t.run('INSERT INTO users(username,name,role,caps,site_id,warehouse_ids,pin,created_at) VALUES(?,?,?,?,?,?,?,?)', [username, name, b.role, JSON.stringify(caps), site, whs, b.hash, now()])).id;
      return { id };
    },
    async pin(t, c, b) {
      const u = await t.one('SELECT pin FROM users WHERE id=?', [c.user.id]);
      if (!(await checkPin(b.old, u.pin))) throw new AppError('Il PIN attuale è sbagliato.', 403);
      if (pinProblem(b.pin)) throw new AppError(pinProblem(b.pin));
      if (b.old === b.pin) throw new AppError('Scegli un PIN diverso da quello di prima.');
      await t.run('UPDATE users SET pin=?,must_change=0 WHERE id=?', [await hashPin(b.pin), c.user.id]);
      await t.run('DELETE FROM sessions WHERE user_id=? AND token<>?', [c.user.id, c.token]);
      return { ok: true };
    },
    async site(t, c, b) {
      c.need('admin');
      const name = text(b.name, 60);
      if (!name) throw new AppError('Scrivi il nome della sede.');
      if (await t.one('SELECT 1 x FROM sites WHERE name=?', [name])) throw new AppError('Questa sede esiste già.');
      return { id: (await t.run('INSERT INTO sites(name) VALUES(?)', [name])).id };
    },
    async warehouse(t, c, b) {
      c.need('admin');
      const name = text(b.name, 60), site = Number(b.site_id);
      if (!name) throw new AppError('Scrivi il nome del magazzino.');
      if ((await t.one('SELECT id FROM warehouses WHERE site_id=? AND name=? AND id<>?', [site, name, Number(b.id || 0)]))) throw new AppError('Questo magazzino esiste già.');
      if (b.id) {
        if (b.active === false && (await t.one('SELECT 1 x FROM stock WHERE warehouse_id=? AND qty>0 LIMIT 1', [Number(b.id)]))) throw new AppError('Prima svuota il magazzino: contiene ancora merce.');
        await t.run('UPDATE warehouses SET name=?,active=? WHERE id=?', [name, b.active === false ? 0 : 1, Number(b.id)]);
        return { id: Number(b.id) };
      }
      if (!['DEPOSITO', 'REPARTO'].includes(b.area) || !(await t.one('SELECT 1 x FROM sites WHERE id=?', [site]))) throw new AppError('Dati del magazzino non validi.');
      return { id: (await t.run('INSERT INTO warehouses(site_id,name,area) VALUES(?,?,?)', [site, name, b.area])).id };
    },
    async days(t, c, b) {
      c.need('admin');
      const d = [...new Set((b.days || []).map(Number))].filter((x) => x >= 0 && x <= 6).sort();
      if (!d.length) throw new AppError('Scegli almeno un giorno.');
      await t.run(`INSERT INTO settings VALUES('request_days',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [JSON.stringify(d)]);
      return { ok: true };
    },
  };

  /* ---------- HTTP ---------- */
  const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY, ...headers }); res.end(JSON.stringify(body)); };
  const cookie = (req, token, age = SESSION_MS / 1000) => {
    const https = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
    return { 'Set-Cookie': `sm=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${https ? '; Secure' : ''}` };
  };
  async function body(req) {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new AppError('Formato non valido.', 415);
    const parts = []; let n = 0;
    for await (const p of req) { n += p.length; if (n > MAX_BODY) throw new AppError('File troppo grande.', 413); parts.push(p); }
    let b;
    try { b = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { throw new AppError('Dati non validi.'); }
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new AppError('Dati non validi.');
    return b;
  }
  async function file(res, path) {
    const p = path === '/' ? '/index.html' : path, full = VENDOR[p] || (PUBLIC.has(p) && join(ROOT, 'public', p));
    if (!full) return send(res, 404, { error: 'Pagina non trovata.' });
    const data = await readFile(full);
    res.writeHead(200, { 'Content-Type': MIME[extname(p)], 'Cache-Control': VENDOR[p] ? 'public, max-age=86400' : 'no-cache', ...SECURITY });
    res.end(data);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (!url.pathname.startsWith('/api/')) return req.method === 'GET' ? file(res, url.pathname) : send(res, 405, { error: 'No' });
    const name = url.pathname.slice(5), ctx = await context(req);

    if (req.method === 'GET') {
      if (name === 'boot') {
        if (!ctx) return send(res, 200, { user: null, setup: !(await db.one('SELECT 1 x FROM users LIMIT 1')) });
        return send(res, 200, { user: ctx.user, caps: ctx.caps, site: ctx.site, sites: ctx.sites, ai: aiReady(), labels: { caps: CAPS, roles: ROLES }, states: L.STATES, warehouses: ctx.warehouses.map((w) => ({ ...w, mine: ctx.scope(w.id) })) });
      }
      if (!ctx) throw new AppError('Devi entrare con il tuo PIN.', 401);
      if (name === 'events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', ...SECURITY });
        res.write(': ok\n\n');
        const c = { res, site: ctx.site }; live.add(c);
        return req.on('close', () => live.delete(c));
      }
      if (ctx.user.must_change) throw new AppError('Prima scegli il tuo PIN.', 403);
      if (name === 'photo') {
        ctx.need('stock.view');
        const p = await db.one('SELECT mime,data FROM photos WHERE id=? AND (site_id IS NULL OR site_id=?)', [Number(url.searchParams.get('id')), ctx.site]);
        if (!p) throw new AppError('Foto non trovata.', 404);
        res.writeHead(200, { 'Content-Type': p.mime, 'Cache-Control': 'private, max-age=86400', ...SECURITY });
        return res.end(Buffer.from(p.data));
      }
      if (!Object.hasOwn(GET, name)) throw new AppError('Non trovato.', 404);
      return send(res, 200, await GET[name](ctx, url.searchParams));
    }
    if (req.method !== 'POST') throw new AppError('Non consentito.', 405);
    const b = await body(req);
    if (name === 'setup') return send(res, 200, { ok: true }, cookie(req, await firstSetup(b)));
    if (name === 'login') return send(res, 200, { ok: true }, cookie(req, await login(b, req)));
    if (name === 'logout') { if (ctx) await db.run('DELETE FROM sessions WHERE token=?', [ctx.token]); return send(res, 200, { ok: true }, cookie(req, '', 0)); }
    if (!ctx) throw new AppError('Devi entrare con il tuo PIN.', 401);
    if (ctx.user.must_change && name !== 'pin') throw new AppError('Prima scegli il tuo PIN.', 403);
    if (name === 'pin' && limited(`p:${ctx.user.id}`, 8, 10 * 60e3)) throw new AppError('Troppi tentativi. Riprova tra 10 minuti.', 429);
    if (name === 'read-photo') {
      ctx.need('stock.in');
      if (limited(`ai:${ctx.user.id}`, 30, 3600e3)) throw new AppError('Hai letto molte foto: riprova tra un po’.', 429);
      const d = await readDocument(b.photos), lines = [];
      for (const l of d.lines) { const r = await L.scan(db, ctx, l.code); lines.push({ ...l, article: r.type === 'article' ? r.article : null, size: up(l.size) || (r.size ?? '') }); }
      return send(res, 200, { ...d, lines });
    }
    if (!Object.hasOwn(POST, name)) throw new AppError('Non trovato.', 404);

    // Se il telefono perde la rete e ripete l'invio, l'operazione non viene fatta due volte.
    const op = /^[\w-]{8,64}$/.test(req.headers['x-op'] || '') ? `${ctx.user.id}:${req.headers['x-op']}` : null;
    const work = () => db.tx(async (t) => {
      if (op) { const done = await t.one('SELECT response FROM ops WHERE id=?', [op]); if (done) return JSON.parse(done.response); }
      const out = await POST[name](t, ctx, b);
      if (op) await t.run('INSERT INTO ops VALUES(?,?,?)', [op, JSON.stringify(out), Date.now()]);
      return out;
    });
    let job = op && running.get(op);
    if (!job) { job = work(); if (op) { running.set(op, job); job.finally(() => running.delete(op)).catch(() => {}); } }
    const out = await job;
    send(res, 200, out);
    if (name !== 'read') broadcast(['user', 'site', 'warehouse', 'days'].includes(name) ? 0 : ctx.site);
  }

  const server = http.createServer((req, res) => handle(req, res).catch((e) => {
    if (!(e instanceof AppError)) console.error(new Date().toISOString(), req.method, req.url.split('?')[0], e);
    if (res.headersSent) return res.end();
    const known = e instanceof AppError;
    send(res, known ? e.status : 500, { error: known ? e.message : 'Qualcosa non ha funzionato. Riprova.', ...(known ? e.extra : {}) }, known && e.status === 413 ? { Connection: 'close' } : {});
  }));
  const beat = setInterval(() => { for (const c of live) c.res.write(': ok\n\n'); db.run('DELETE FROM ops WHERE ts<?', [Date.now() - 864e5]).catch(() => {}); }, 25000);
  beat.unref();
  const needsSetup = !(await db.one('SELECT 1 x FROM users LIMIT 1'));
  return { server, db, setup, needsSetup, stop() { clearInterval(beat); for (const c of live) c.res.end(); server.close(); server.closeAllConnections(); db.close(); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await createApp({ dbUrl: process.env.DATABASE_URL || `file:${join(ROOT, 'data', 'magazzino.db')}`, dbToken: process.env.DATABASE_TOKEN, setupCode: process.env.SETUP_CODE });
  const port = Number(process.env.PORT || 3000);
  app.server.listen(port, () => {
    console.log(`SOMA Magazzino attivo: http://localhost:${port}`);
    if (app.needsSetup) console.log(process.env.SETUP_CODE ? 'Primo avvio: usa il codice SETUP_CODE che hai impostato.' : `Primo avvio: codice di attivazione ${app.setup}`);
  });
}
