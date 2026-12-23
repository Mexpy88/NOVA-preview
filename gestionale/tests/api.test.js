import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.js';
import { ROLES } from '../server/auth.js';
import { nextRounds } from '../server/logic.js';

// Con TEST_DATABASE_URL gli stessi test girano su un database libSQL remoto (vuoto).
const dir = mkdtempSync(join(tmpdir(), 'soma-'));
let app, base, W, A, day;
const as = {};
const client = () => {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(`${base}/api/${path}`, { method, headers: { cookie, 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0];
    return { status: r.status, ...{ data: await r.json() } };
  };
  const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[1]}: ${JSON.stringify(r.data)}`); return r.data; };
  return { call, get: (p) => ok('GET', p), post: (p, b, h) => ok('POST', p, b, h), no: async (p, b, status) => { const r = await call('POST', p, b); assert.equal(r.status, status, JSON.stringify(r.data)); return r.data; } };
};
const qty = async (wh, loc, id = A) => (await as.boss.get(`stock?wh=${wh}&loc=${loc}`)).filter((s) => s.article_id === id).reduce((n, s) => n + s.qty, 0);
const summary = async (id = A, size = 'M') => (await as.boss.get(`article?id=${id}`)).sizes.find((s) => s.size === size);
const add = (id, size, n, location, extra = {}) => as.boss.post('in', { lines: [{ article_id: id, size, qty: n, warehouse_id: W.t1, location, ...extra }] });

before(async () => {
  app = await createApp({ dbUrl: process.env.TEST_DATABASE_URL || `file:${join(dir, 't.db')}`, setupCode: '424242' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  as.boss = client();
  await as.boss.no('setup', { code: '1', username: 'capo', name: 'Capo', pin: '739154' }, 403);
  await as.boss.post('setup', { code: '424242', username: 'capo', name: 'Capo', pin: '739154', site: 'Teramo' });
  await client().no('setup', { code: '424242', username: 'altro', name: 'Altro', pin: '739154' }, 409);
  const boot = await as.boss.get('boot');
  const id = (n) => boot.warehouses.find((w) => w.name === n).id;
  W = { t1: id('Tessitura 1'), t2: id('Tessitura 2'), cor: id('Corridoio'), site: boot.site };
  const mk = async (username, role, warehouse_ids) => {
    await as.boss.post('user', { username, name: username.toUpperCase(), role, caps: ROLES[role].caps, site_id: W.site, warehouse_ids, pin: '582913' });
    const c = client(); await c.post('login', { username, pin: '582913' });
    assert.equal((await c.call('GET', 'home')).status, 403, 'al primo accesso si deve cambiare il PIN');
    await c.post('pin', { old: '582913', pin: '640275' });
    as[username] = c;
  };
  await mk('mag', 'MAGAZZINIERE', [W.t1, W.t2]);
  await mk('resp', 'RESPONSABILE', [W.t1, W.t2]);
  await mk('chiede', 'RICHIEDENTE', [W.cor]);
  await mk('guarda', 'SUPERVISORE', null);
  A = (await as.boss.post('article', { code: 'I002BD', description: 'Casacca bianca' })).id;
  day = (await as.boss.get('home')).rounds[0];
});
after(() => { app.stop(); rmSync(dir, { recursive: true, force: true }); });

test('i giri cadono di martedì e giovedì', () => {
  assert.deepEqual(nextRounds([2, 4], 3, '2026-12-23'), ['2026-12-24', '2026-12-29', '2026-12-31']);
});

test('entrata, prelievo, spostamento e mai sotto zero', async () => {
  await as.mag.post('in', { lines: [{ article_id: A, size: 'm', qty: 100, warehouse_id: W.t1, location: 'r9', pallet: 'b1' }] });
  const [s] = await as.boss.get(`stock?wh=${W.t1}&loc=R9`);
  assert.deepEqual([s.size, s.pallet, s.qty], ['M', 'B1', 100]);
  await as.mag.post('out', { stock_id: s.id, qty: 10, reason: 'Lavaggio' });
  await as.mag.no('out', { stock_id: s.id, qty: 91 }, 409);
  await as.mag.no('out', { stock_id: s.id, qty: -5 }, 400);
  await as.mag.no('out', { stock_id: s.id, qty: 1.5 }, 400);
  await as.mag.post('move', { stock_id: s.id, qty: 40, warehouse_id: W.t2, location: 'A1' });
  assert.equal(await qty(W.t1, 'R9'), 50); assert.equal(await qty(W.t2, 'A1'), 40);
  assert.equal((await as.boss.get('movements')).length, 4);
});

test('ognuno può fare solo quello che gli spetta', async () => {
  const [s] = await as.boss.get(`stock?wh=${W.t1}&loc=R9`);
  await as.chiede.no('out', { stock_id: s.id, qty: 1 }, 403);
  await as.chiede.no('in', { lines: [{ article_id: A, size: 'M', qty: 5, warehouse_id: W.t1, location: 'X' }] }, 403);
  await as.mag.no('in', { lines: [{ article_id: A, size: 'M', qty: 5, warehouse_id: W.cor, location: 'X' }] }, 403);
  await as.guarda.no('out', { stock_id: s.id, qty: 1 }, 403);
  await as.guarda.no('request', { warehouse_id: W.cor, for_date: day, lines: [{ article_id: A, size: 'M', qty: 1 }] }, 403);
  await as.mag.no('user', { username: 'x1', name: 'X', role: 'ADMIN', caps: ['admin'], pin: '582913' }, 403);
  await as.mag.no('import-stock', { warehouse_id: W.t1, hash: 'x', rows: [] }, 403);
  assert.equal((await as.guarda.call('GET', 'users')).status, 403);
  assert.equal((await client().call('GET', 'home')).status, 401);
});

test('richiesta completa: prenota, prepara, non trovato, consegna, corridoio', async () => {
  const r1 = await as.chiede.post('request', { warehouse_id: W.cor, for_date: day, lines: [{ article_id: A, size: 'M', qty: 80 }] });
  assert.equal(r1.short, 0);
  assert.equal((await summary()).free, 10, 'i pezzi promessi non sono più liberi');
  const r2 = await as.chiede.post('request', { warehouse_id: W.cor, for_date: day, lines: [{ article_id: A, size: 'M', qty: 30 }] });
  assert.equal(r2.short, 1);
  const [s1] = await as.boss.get(`stock?wh=${W.t1}&loc=R9`), [s2] = await as.boss.get(`stock?wh=${W.t2}&loc=A1`);
  assert.equal((await as.mag.no('out', { stock_id: s1.id, qty: 5 }, 409)).reserved, true);
  let d1 = await as.mag.get(`request?id=${r1.id}`), d2 = await as.mag.get(`request?id=${r2.id}`);
  assert.equal(d1.lines[0].places.length, 2);
  await as.mag.no('pick', { id: r2.id, line_id: d2.lines[0].id, stock_id: s1.id, qty: 20 }, 409);
  await as.mag.post('pick', { id: r1.id, line_id: d1.lines[0].id, stock_id: s1.id, qty: 50 });
  await as.mag.no('pick', { id: r1.id, line_id: d1.lines[0].id, stock_id: s2.id, qty: 31 }, 400);
  await as.mag.post('not-found', { id: r1.id, line_id: d1.lines[0].id, stock_id: s2.id });
  d1 = await as.mag.get(`request?id=${r1.id}`);
  assert.deepEqual([d1.lines[0].prepared, d1.lines[0].reserved, d1.lines[0].places.length], [50, 50, 0]);
  assert.equal((await as.mag.get('home')).checks[0].location, 'A1');
  await as.mag.post('ready', { id: r1.id });
  await as.chiede.no('receive', { id: r1.id, lines: [{ line_id: d1.lines[0].id, qty: 51, location: 'FILA 3' }] }, 400);
  const rec = await as.chiede.post('receive', { id: r1.id, lines: [{ line_id: d1.lines[0].id, qty: 48, location: 'fila 3' }] });
  assert.equal(rec.diff, 1);
  assert.equal(await qty(W.cor, 'FILA 3'), 48);
  await as.chiede.no('receive', { id: r1.id, lines: [{ line_id: d1.lines[0].id, qty: 48, location: 'FILA 3' }] }, 409);

  // Conta la posizione segnalata: c'erano 25 pezzi e non 40. La differenza la approva la responsabile.
  await as.mag.no('count', { warehouse_id: W.t2, location: 'A1', lines: [] }, 400);
  const c = await as.mag.post('count', { warehouse_id: W.t2, location: 'A1', lines: [{ stock_id: s2.id, found: 25 }] });
  assert.equal(c.applied, false); assert.equal(await qty(W.t2, 'A1'), 40);
  await as.mag.no('count-approve', { id: c.id }, 403);
  await as.resp.post('count-approve', { id: c.id });
  await as.resp.no('count-approve', { id: c.id }, 409);
  assert.equal(await qty(W.t2, 'A1'), 25);
  assert.equal((await as.mag.get('home')).checks.length, 0);
  d2 = await as.mag.get(`request?id=${r2.id}`);
  assert.equal(d2.lines[0].reserved, 25, 'i pezzi ritrovati vanno alla richiesta in attesa');

  // Annullare restituisce tutto alle posizioni di partenza.
  await as.mag.post('pick', { id: r2.id, line_id: d2.lines[0].id, stock_id: s2.id, qty: 25 });
  await as.chiede.no('cancel', { id: r2.id }, 403);
  await as.mag.post('cancel', { id: r2.id });
  assert.equal(await qty(W.t2, 'A1'), 25);
  assert.equal((await summary()).free, 25);
});

test('avvisa quando arriva quello che mancava', async () => {
  const id = (await as.boss.post('article', { code: 'NUOVO1' })).id;
  const r = await as.chiede.post('request', { warehouse_id: W.cor, for_date: day, lines: [{ article_id: id, size: 'L', qty: 10 }] });
  assert.equal(r.short, 1);
  assert.equal((await as.mag.post('ready', { id: r.id })).any, false);
  await as.chiede.post('read', {});
  await add(id, 'L', 30, 'B2');
  assert.match((await as.chiede.get('notifications'))[0].title, /arrivato/i);
  const sug = await as.chiede.get('suggest');
  assert.deepEqual(sug.map((s) => [s.code, s.qty]), [['I002BD', 25], ['NUOVO1', 10]], 'propone solo quanto è davvero disponibile');
  await as.chiede.post('request', { warehouse_id: W.cor, for_date: day, lines: [{ article_id: id, size: 'L', qty: 10 }] });
  assert.equal((await as.chiede.get('home')).waiting.filter((w) => w.article_id === id).length, 0);
});

test('invii ripetuti e prelievi contemporanei', async () => {
  const id = (await as.boss.post('article', { code: 'GARA' })).id;
  const b = { lines: [{ article_id: id, size: '', qty: 10, warehouse_id: W.t1, location: 'Z1' }] };
  await Promise.all([1, 2, 3].map(() => as.boss.post('in', b, { 'x-op': 'stessa-operazione' })));
  await as.boss.post('in', b, { 'x-op': 'stessa-operazione' });
  assert.equal(await qty(W.t1, 'Z1', id), 10);
  const [s] = await as.boss.get(`stock?wh=${W.t1}&loc=Z1`);
  const res = await Promise.all(Array.from({ length: 5 }, () => as.boss.call('POST', 'out', { stock_id: s.id, qty: 4 })));
  assert.equal(res.filter((r) => r.status === 200).length, 2);
  assert.equal(await qty(W.t1, 'Z1', id), 2);
});

test('codici a barre, etichette interne e GS1', async () => {
  await as.mag.post('barcode', { code: '8001234567890', article_id: A, size: 'M', qty: 25 });
  for (const c of ['8001234567890', '08001234567890', '0108001234567890', ']C10108001234567890']) {
    const r = await as.mag.get(`scan?code=${encodeURIComponent(c)}`);
    assert.deepEqual([r.type, r.article?.id, r.size, r.qty], ['article', A, 'M', 25], c);
  }
  assert.equal((await as.mag.get('scan?code=1002BD')).article.id, A);
  assert.deepEqual(await as.mag.get(`scan?code=${encodeURIComponent(`SM:L:${W.t1}:FILA%203`)}`), { type: 'location', warehouse_id: W.t1, location: 'FILA 3' });
  assert.equal((await as.mag.get('scan?code=999')).type, 'unknown');
});

test('importazione: aggiunge, non raddoppia, sostituisce', async () => {
  const rows = Array.from({ length: 9000 }, (_, i) => ({ row: i + 2, code: `IMP${i % 3000}`, size: ['S', 'M', 'L'][Math.floor(i / 3000)], state: 'NUOVO', qty: 5, location: `F${i % 50}`, pallet: '' }));
  const b = { warehouse_id: W.t2, hash: 'abc', name: 'Master.xlsx', rows };
  const r = await as.resp.post('import-stock', b);
  assert.deepEqual([r.positions, r.pieces, r.articles], [9000, 45000, 3000]);
  await as.resp.no('import-stock', b, 409);
  await as.resp.no('import-stock', { ...b, hash: 'neg', rows: [{ row: 7, code: 'X', qty: -3 }] }, 400);
  await as.resp.post('import-stock', { ...b, hash: 'def', rows: rows.slice(0, 1) });
  assert.equal((await as.boss.get('search?q=IMP0'))[0].deposit, 20);
  await as.resp.post('import-stock', { ...b, hash: 'ghi', replace: true, rows: rows.slice(0, 1) });
  assert.equal((await as.boss.get(`stock?wh=${W.t2}`)).reduce((n, s) => n + s.qty, 0), 5);
  const m = (await as.boss.get('movements?import=1&limit=50000')).filter((x) => x.warehouse_id === W.t2);
  assert.equal(m.reduce((n, x) => n + x.qty, 0), 5, 'il registro torna sempre con la giacenza');
  await as.resp.post('import-articles', { rows: [{ code: '000000000000123456', description: 'Da SAP', barcode: '4006381333931' }] });
  assert.equal((await as.boss.get('scan?code=4006381333931')).article.code, '123456');
});

test('giacenza e registro coincidono in ogni posizione', async () => {
  const bad = await app.db.all(`SELECT s.id FROM stock s WHERE s.qty<>(SELECT COALESCE(SUM(m.qty),0) FROM movements m WHERE m.warehouse_id=s.warehouse_id AND m.article_id=s.article_id AND m.size=s.size AND m.state=s.state AND m.location=s.location AND m.pallet=s.pallet)`);
  assert.equal(bad.length, 0);
});

test('il PIN sbagliato blocca, il PIN facile è rifiutato', async () => {
  const c = client();
  await as.boss.no('user', { username: 'facile', name: 'F', role: 'SUPERVISORE', caps: [], pin: '123456' }, 400);
  for (let i = 0; i < 5; i++) await c.no('login', { username: 'guarda', pin: '000000' }, 401);
  await c.no('login', { username: 'guarda', pin: '640275' }, 429);
});

test('sedi separate', async () => {
  const site = (await as.boss.post('site', { name: 'Ferrara' })).id;
  const wh = (await as.boss.post('warehouse', { site_id: site, name: 'Deposito', area: 'DEPOSITO' })).id;
  const r = await as.boss.call('GET', 'search?q=I002BD', null, { 'x-site': String(site) });
  assert.equal(r.data[0].deposit, 0);
  await as.mag.no('in', { lines: [{ article_id: A, size: 'M', qty: 5, warehouse_id: wh, location: 'X' }] }, 404);
  assert.equal((await as.mag.call('GET', 'boot', null, { 'x-site': String(site) })).data.site, W.site);
});

test('report e pagine pubbliche', async () => {
  const r = await as.guarda.get('report');
  assert.ok(r.lines >= 2 && r.why.not_found >= 1);
  assert.equal((await fetch(`${base}/vendor/zxing.wasm`)).status, 200);
  for (const p of ['/server/index.js', '/package.json', '/%2e%2e/package.json', '/data/magazzino.db']) assert.equal((await fetch(base + p)).status, 404, p);
});
