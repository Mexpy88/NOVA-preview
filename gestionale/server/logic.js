// Regole di magazzino. Ogni funzione che cambia quantità riceve una transazione `t`.
export class AppError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
const fail = (m, s, x) => { throw new AppError(m, s, x); };

export const STATES = ['NUOVO', 'SCARICATO', 'USATO', 'DISMESSO', 'NON_CHIARO'];
const USABLE = `'NUOVO','SCARICATO','USATO'`; // stati che si possono dare a chi richiede
const OPEN = `'INVIATA','IN_PREPARAZIONE'`;

export const now = () => new Date().toISOString();
export const up = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
export const text = (v, max = 300) => String(v ?? '').trim().slice(0, max);
export const normCode = (v) => {
  const x = up(v).replace(/\s+/g, '');
  return /^0\d{17}$/.test(x) ? x.replace(/^0+(?=\d)/, '') : x; // SAP riempie i codici numerici di zeri
};
// Nei vecchi file capita di trovare 1002BD al posto di I002BD.
const alias = (code) => (/^1[A-Z0-9]/.test(code) ? `I${code.slice(1)}` : null);
export function int(v, label = 'La quantità', min = 1) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < min || n > 1e7) fail(`${label} non è valida.`);
  return n;
}
const state = (v) => { const s = up(v || 'NUOVO').replace(' ', '_'); return STATES.includes(s) ? s : fail('Stato merce non valido.'); };
const inList = (ids) => ids.map(() => '?').join(',');

export function todayRome(d = new Date()) { return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }); }
export function nextRounds(days, n = 4, from = todayRome()) {
  const out = [], d = new Date(`${from}T12:00:00Z`);
  for (let i = 0; i < 60 && out.length < n; i++, d.setUTCDate(d.getUTCDate() + 1)) if (days.includes(d.getUTCDay())) out.push(d.toISOString().slice(0, 10));
  return out;
}

/* ---------- notifiche ---------- */
export async function notify(t, ctx, who, title, body, link = '') {
  const users = await t.all(`SELECT id,caps,warehouse_ids FROM users WHERE active=1 AND id<>? AND (site_id IS NULL OR site_id=?)`, [ctx.user.id, ctx.site]);
  const rows = users.filter((u) => (who.user ? u.id === who.user : JSON.parse(u.caps).includes(who.cap)
    && (!who.warehouse || !u.warehouse_ids || JSON.parse(u.warehouse_ids).includes(who.warehouse))))
    .map((u) => [u.id, now(), title, body, link]);
  await t.insertMany('INSERT INTO notifications(user_id,ts,title,body,link)', rows);
}

/* ---------- articoli ---------- */
export async function findArticle(t, code) {
  const c = normCode(code);
  if (!c) return null;
  return (await t.one('SELECT * FROM articles WHERE code=?', [c])) || (alias(c) && t.one('SELECT * FROM articles WHERE code=?', [alias(c)])) || null;
}
export async function saveArticle(t, a) {
  const code = normCode(a.code);
  if (!code || code.length > 60) fail('Scrivi il codice articolo.');
  const box = a.box_qty ? int(a.box_qty, 'Il numero di pezzi per cartone', 0) : 0;
  const twin = await findArticle(t, code);
  if (twin && twin.id !== Number(a.id || 0)) fail(`Il codice ${twin.code} esiste già.`);
  if (a.id) {
    await t.run('UPDATE articles SET code=?,description=?,category=?,box_qty=? WHERE id=?', [code, text(a.description), text(a.category, 60), box, a.id]);
    return Number(a.id);
  }
  return (await t.run('INSERT INTO articles(code,description,category,box_qty) VALUES(?,?,?,?)', [code, text(a.description), text(a.category, 60), box])).id;
}

/* ---------- movimenti ---------- */
async function change(t, ctx, k, delta, type, ref = '', note = '') {
  const key = [k.warehouse_id, k.article_id, k.size, k.state, k.location, k.pallet];
  const cur = await t.one('SELECT id,qty FROM stock WHERE warehouse_id=? AND article_id=? AND size=? AND state=? AND location=? AND pallet=?', key);
  const balance = (cur?.qty || 0) + delta;
  if (balance < 0) fail(`In questa posizione ci sono solo ${cur?.qty || 0} pezzi.`, 409);
  if (cur) await t.run('UPDATE stock SET qty=?,updated_at=? WHERE id=?', [balance, now(), cur.id]);
  else await t.run('INSERT INTO stock(warehouse_id,article_id,size,state,location,pallet,qty,updated_at) VALUES(?,?,?,?,?,?,?,?)', [...key, balance, now()]);
  await t.run(`INSERT INTO movements(ts,user_id,type,article_id,size,state,warehouse_id,location,pallet,qty,balance,ref,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [now(), ctx.user.id, type, k.article_id, k.size, k.state, k.warehouse_id, k.location, k.pallet, delta, balance, ref, note]);
  return balance;
}

/** Pezzi nei depositi della sede che si possono promettere (posizioni segnalate escluse). */
async function physical(t, site, article, size) {
  return (await t.one(`SELECT COALESCE(SUM(s.qty),0) q FROM stock s JOIN warehouses w ON w.id=s.warehouse_id
    WHERE w.site_id=? AND w.area='DEPOSITO' AND w.active=1 AND s.blocked=0 AND s.state IN(${USABLE}) AND s.article_id=? AND s.size=?`, [site, article, size])).q;
}
const openReserved = async (t, site, article, size) => (await t.one(`SELECT COALESCE(SUM(l.reserved-l.prepared),0) q FROM request_lines l JOIN requests r ON r.id=l.request_id
    WHERE r.site_id=? AND r.status IN(${OPEN}) AND l.article_id=? AND l.size=?`, [site, article, size])).q;

/** Ridistribuisce i pezzi alle richieste aperte: chi ha chiesto prima viene servito prima. */
async function reallocate(t, ctx, article, size) {
  let pool = await physical(t, ctx.site, article, size);
  const lines = await t.all(`SELECT l.*,r.user_id FROM request_lines l JOIN requests r ON r.id=l.request_id
    WHERE r.site_id=? AND r.status IN(${OPEN}) AND l.article_id=? AND l.size=? ORDER BY l.id`, [ctx.site, article, size]);
  for (const l of lines) {
    const give = Math.min(Math.max(0, l.qty - l.prepared), pool);
    pool -= give;
    if (l.prepared + give !== l.reserved) await t.run('UPDATE request_lines SET reserved=? WHERE id=?', [l.prepared + give, l.id]);
  }
  return pool;
}
/** Dopo un arrivo in deposito: serve le richieste aperte e avvisa chi aspettava. */
async function arrived(t, ctx, pairs) {
  const seen = new Map(pairs.map((p) => [`${p.article_id}|${p.size}`, p]));
  for (const { article_id, size } of seen.values()) {
    const free = await reallocate(t, ctx, article_id, size);
    if (free <= 0) continue;
    const waiting = await t.all(`SELECT DISTINCT r.user_id,a.code FROM request_lines l JOIN requests r ON r.id=l.request_id JOIN articles a ON a.id=l.article_id
      WHERE r.site_id=? AND l.waiting=1 AND l.article_id=? AND l.size=?`, [ctx.site, article_id, size]);
    for (const w of waiting) await notify(t, ctx, { user: w.user_id }, 'È arrivato quello che aspettavi', `${w.code}${size ? ` taglia ${size}` : ''}: ora ce ne sono ${free} pezzi.`, `#/nuova-richiesta`);
  }
}

const place = (ctx, l) => {
  const w = ctx.mine(l.warehouse_id);
  const location = up(l.location);
  if (!location) fail('Scegli la posizione.');
  if (location.length > 60) fail('Il nome della posizione è troppo lungo.');
  return { w, warehouse_id: w.id, location, pallet: up(l.pallet).slice(0, 60) };
};
async function articleOf(t, id) { return (await t.one('SELECT * FROM articles WHERE id=?', [Number(id) || 0])) || fail('Articolo non trovato.', 404); }

export async function stockIn(t, ctx, b) {
  ctx.need('stock.in');
  if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 300) fail('Aggiungi almeno un articolo.');
  const { id } = await t.run('INSERT INTO receipts(site_id,user_id,created_at,doc,supplier,note,pieces) VALUES(?,?,?,?,?,?,0)', [ctx.site, ctx.user.id, now(), text(b.doc, 80), text(b.supplier, 120), text(b.note)]);
  let pieces = 0; const touched = [];
  for (const l of b.lines) {
    const a = await articleOf(t, l.article_id), p = place(ctx, l), qty = int(l.qty), size = up(l.size).slice(0, 30);
    await change(t, ctx, { ...p, article_id: a.id, size, state: state(l.state) }, qty, 'ENTRATA', `E${id}`, text(b.note));
    if (l.box_qty && !a.box_qty) await t.run('UPDATE articles SET box_qty=? WHERE id=?', [int(l.box_qty), a.id]);
    pieces += qty;
    if (p.w.area === 'DEPOSITO') touched.push({ article_id: a.id, size });
  }
  await t.run('UPDATE receipts SET pieces=? WHERE id=?', [pieces, id]);
  for (const p of b.photos || []) await savePhoto(t, ctx, p, id);
  await arrived(t, ctx, touched);
  return { id, pieces };
}

export async function savePhoto(t, ctx, dataUrl, receipt = null) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!m) fail('Foto non valida.');
  const data = Buffer.from(m[2], 'base64');
  if (data.length > 2_000_000) fail('Foto troppo grande.');
  return (await t.run('INSERT INTO photos(site_id,receipt_id,mime,data,created_at) VALUES(?,?,?,?,?)', [receipt ? ctx.site : null, receipt, m[1], data, now()])).id;
}

async function bucket(t, ctx, id) {
  const s = await t.one('SELECT s.*,w.area FROM stock s JOIN warehouses w ON w.id=s.warehouse_id WHERE s.id=?', [Number(id) || 0]);
  if (!s) fail('Questa posizione non esiste più. Aggiorna la pagina.', 404);
  ctx.mine(s.warehouse_id);
  return s;
}
/** Impedisce di portare via senza accorgersene pezzi già promessi a una richiesta. */
async function guardReserved(t, ctx, s, qty, force) {
  if (s.area !== 'DEPOSITO' || s.blocked || !['NUOVO', 'SCARICATO', 'USATO'].includes(s.state) || force) return;
  const reserved = await openReserved(t, ctx.site, s.article_id, s.size), left = (await physical(t, ctx.site, s.article_id, s.size)) - qty;
  if (left < reserved) fail(`${reserved} pezzi sono prenotati per una richiesta. Vuoi prenderli lo stesso?`, 409, { reserved: true });
}
export async function stockOut(t, ctx, b) {
  ctx.need('stock.out');
  const s = await bucket(t, ctx, b.stock_id), qty = int(b.qty);
  await guardReserved(t, ctx, s, qty, b.force);
  const balance = await change(t, ctx, s, -qty, 'PRELIEVO', '', text(b.reason));
  if (s.area === 'DEPOSITO') await reallocate(t, ctx, s.article_id, s.size);
  return { balance };
}
export async function stockMove(t, ctx, b) {
  ctx.need('stock.move');
  const s = await bucket(t, ctx, b.stock_id), qty = int(b.qty), to = place(ctx, b);
  if (to.warehouse_id === s.warehouse_id && to.location === s.location && to.pallet === s.pallet) fail('La merce è già in questa posizione.');
  if (to.w.area !== 'DEPOSITO') await guardReserved(t, ctx, s, qty, b.force);
  await change(t, ctx, s, -qty, 'SPOSTAMENTO', '', `verso ${to.w.name} ${to.location}`);
  await change(t, ctx, { ...s, ...to }, qty, 'SPOSTAMENTO', '', `da ${s.location}`);
  if (to.w.area === 'DEPOSITO') await arrived(t, ctx, [s]);
  else if (s.area === 'DEPOSITO') await reallocate(t, ctx, s.article_id, s.size);
  return { ok: true };
}

/* ---------- inventario ---------- */
export async function saveCount(t, ctx, b) {
  ctx.need('count.do');
  const p = place(ctx, b);
  const rows = await t.all('SELECT * FROM stock WHERE warehouse_id=? AND location=? AND qty>0', [p.warehouse_id, p.location]);
  const byId = new Map(rows.map((r) => [r.id, r])), lines = [];
  for (const l of b.lines || []) {
    const found = int(l.found, 'La quantità contata', 0);
    if (l.stock_id) {
      const r = byId.get(Number(l.stock_id));
      if (!r) fail('La posizione è cambiata mentre contavi. Riapri e conta di nuovo.', 409);
      byId.delete(r.id);
      lines.push({ article_id: r.article_id, size: r.size, state: r.state, pallet: r.pallet, expected: r.qty, found });
    } else {
      const a = await articleOf(t, l.article_id), k = { article_id: a.id, size: up(l.size), state: state(l.state), pallet: up(l.pallet) };
      const same = (r) => ['article_id', 'size', 'state', 'pallet'].every((f) => r[f] === k[f]);
      if (rows.some(same) || lines.some(same)) fail(`${a.code} è già nella lista di questa posizione.`);
      if (found) lines.push({ ...k, expected: 0, found });
    }
  }
  if (byId.size) fail(`Mancano ancora ${byId.size} articoli da contare.`);
  const wrong = lines.filter((l) => l.found !== l.expected).length;
  const { id } = await t.run('INSERT INTO counts(warehouse_id,location,user_id,created_at,status,lines,total,wrong) VALUES(?,?,?,?,?,?,?,?)',
    [p.warehouse_id, p.location, ctx.user.id, now(), 'DA_APPROVARE', JSON.stringify(lines), lines.length, wrong]);
  if (!wrong || ctx.can('count.approve')) { await applyCount(t, ctx, id); return { id, wrong, applied: true }; }
  await notify(t, ctx, { cap: 'count.approve', warehouse: p.warehouse_id }, 'Inventario da approvare', `${p.w.name} · ${p.location}: ${wrong} differenze.`, '#/approva');
  return { id, wrong, applied: false };
}
export async function applyCount(t, ctx, id) {
  const c = await t.one('SELECT * FROM counts WHERE id=?', [Number(id)]);
  if (!c) fail('Conteggio non trovato.', 404);
  const w = ctx.mine(c.warehouse_id);
  if (c.wrong) ctx.need('count.approve');
  if (c.status !== 'DA_APPROVARE') fail('Questo conteggio è già stato chiuso.', 409);
  const touched = [];
  for (const l of JSON.parse(c.lines)) {
    const k = { ...l, warehouse_id: c.warehouse_id, location: c.location }, delta = l.found - l.expected;
    if (delta) {
      // Se nel frattempo qualcuno ha prelevato, si applica la differenza senza scendere sotto zero.
      const cur = await t.one('SELECT qty FROM stock WHERE warehouse_id=? AND article_id=? AND size=? AND state=? AND location=? AND pallet=?', [k.warehouse_id, k.article_id, k.size, k.state, k.location, k.pallet]);
      const safe = Math.max(delta, -(cur?.qty || 0));
      if (safe) await change(t, ctx, k, safe, 'INVENTARIO', `C${id}`);
    }
    touched.push(l);
  }
  await t.run('UPDATE stock SET counted_at=?,blocked=0 WHERE warehouse_id=? AND location=?', [now(), c.warehouse_id, c.location]);
  await t.run('UPDATE checks SET done=1 WHERE warehouse_id=? AND location=?', [c.warehouse_id, c.location]);
  await t.run(`UPDATE counts SET status='APPLICATO',closed_by=?,closed_at=? WHERE id=?`, [ctx.user.id, now(), id]);
  if (w.area === 'DEPOSITO') await arrived(t, ctx, touched);
  return { ok: true };
}
export async function rejectCount(t, ctx, id) {
  ctx.need('count.approve');
  const c = await t.one(`SELECT * FROM counts WHERE id=? AND status='DA_APPROVARE'`, [Number(id)]);
  if (!c) fail('Conteggio già chiuso.', 409);
  ctx.mine(c.warehouse_id);
  await t.run(`UPDATE counts SET status='DA_RIFARE',closed_by=?,closed_at=? WHERE id=?`, [ctx.user.id, now(), id]);
  await addCheck(t, c.warehouse_id, c.location, null, 'Da ricontare');
  await notify(t, ctx, { user: c.user_id }, 'Conta di nuovo', `La posizione ${c.location} va ricontata.`, '#/inventario');
  return { ok: true };
}
async function addCheck(t, wh, location, article, reason) {
  if (await t.one('SELECT id FROM checks WHERE warehouse_id=? AND location=? AND done=0', [wh, location])) return;
  await t.run('INSERT INTO checks(warehouse_id,location,article_id,reason,created_at) VALUES(?,?,?,?,?)', [wh, location, article, reason, now()]);
}

/* ---------- richieste ---------- */
export async function createRequest(t, ctx, b) {
  ctx.need('request.create');
  const w = ctx.mine(b.warehouse_id);
  if (w.area !== 'REPARTO') fail('Scegli il magazzino che riceve il materiale.');
  if (!/^\d{4}-\d\d-\d\d$/.test(b.for_date || '') || b.for_date < todayRome()) fail('Scegli il giorno.');
  const merged = new Map();
  for (const l of b.lines || []) {
    const a = await articleOf(t, l.article_id), size = up(l.size), k = `${a.id}|${size}`, qty = int(l.qty);
    if (l.box_qty && !a.box_qty) await t.run('UPDATE articles SET box_qty=? WHERE id=?', [int(l.box_qty), a.id]);
    merged.set(k, { a, size, qty: qty + (merged.get(k)?.qty || 0) });
  }
  if (!merged.size || merged.size > 200) fail('Aggiungi almeno un articolo.');
  const { id } = await t.run(`INSERT INTO requests(site_id,warehouse_id,user_id,for_date,status,note,created_at) VALUES(?,?,?,?,'INVIATA',?,?)`, [ctx.site, w.id, ctx.user.id, b.for_date, text(b.note), now()]);
  let short = 0;
  for (const { a, size, qty } of merged.values()) {
    const free = Math.max(0, (await physical(t, ctx.site, a.id, size)) - (await openReserved(t, ctx.site, a.id, size)));
    const own = (await t.one('SELECT COALESCE(SUM(qty),0) q FROM stock WHERE warehouse_id=? AND article_id=? AND size=?', [w.id, a.id, size])).q;
    if (free < qty) short++;
    // La nuova richiesta prende il posto di quella che era in attesa.
    await t.run(`UPDATE request_lines SET waiting=0 WHERE article_id=? AND size=? AND request_id IN(SELECT id FROM requests WHERE warehouse_id=?)`, [a.id, size, w.id]);
    await t.run('INSERT INTO request_lines(request_id,article_id,size,qty,reserved,free_at,own_at) VALUES(?,?,?,?,?,?,?)', [id, a.id, size, qty, Math.min(qty, free), free, own]);
  }
  await notify(t, ctx, { cap: 'request.prepare' }, 'Nuova richiesta', `${ctx.user.name} chiede ${merged.size} articoli${short ? `, ${short} non disponibili per intero` : ''}.`, `#/richiesta/${id}`);
  return { id, short };
}
async function requestOf(t, ctx, id, statuses) {
  const r = await t.one('SELECT * FROM requests WHERE id=? AND site_id=?', [Number(id) || 0, ctx.site]);
  if (!r) fail('Richiesta non trovata.', 404);
  if (statuses && !statuses.includes(r.status)) fail('Questa richiesta è già cambiata. Aggiorna la pagina.', 409);
  return r;
}
async function lineOf(t, r, id) { return (await t.one('SELECT * FROM request_lines WHERE id=? AND request_id=?', [Number(id) || 0, r.id])) || fail('Riga non trovata.', 404); }

export async function pick(t, ctx, id, b) {
  ctx.need('request.prepare');
  const r = await requestOf(t, ctx, id, ['INVIATA', 'IN_PREPARAZIONE']), l = await lineOf(t, r, b.line_id), s = await bucket(t, ctx, b.stock_id), qty = int(b.qty);
  if (s.area !== 'DEPOSITO' || s.article_id !== l.article_id || s.size !== l.size) fail('Questo articolo non corrisponde alla richiesta.');
  if (l.prepared + qty > l.qty) fail(`Ne servono ancora solo ${l.qty - l.prepared}.`);
  // I pezzi promessi ad altri che hanno chiesto prima restano a loro.
  const usable = !s.blocked && ['NUOVO', 'SCARICATO', 'USATO'].includes(s.state);
  if (usable && l.prepared + qty > l.reserved) {
    const free = (await physical(t, ctx.site, l.article_id, l.size)) - (await openReserved(t, ctx.site, l.article_id, l.size));
    if (l.prepared + qty - l.reserved > free) fail('Questi pezzi sono già prenotati per un’altra richiesta.', 409);
  }
  await change(t, ctx, s, -qty, 'RICHIESTA', `R${r.id}`);
  await t.run('INSERT INTO picks(line_id,warehouse_id,state,location,pallet,qty) VALUES(?,?,?,?,?,?)', [l.id, s.warehouse_id, s.state, s.location, s.pallet, qty]);
  await t.run('UPDATE request_lines SET prepared=prepared+?,reserved=MAX(reserved,prepared+?) WHERE id=?', [qty, qty, l.id]);
  await t.run(`UPDATE requests SET status='IN_PREPARAZIONE',prepared_by=? WHERE id=?`, [ctx.user.id, r.id]);
  await reallocate(t, ctx, l.article_id, l.size);
  return { ok: true };
}
async function undoPicks(t, ctx, r, l, type) {
  for (const p of await t.all('SELECT * FROM picks WHERE line_id=?', [l.id])) await change(t, ctx, { ...p, article_id: l.article_id, size: l.size }, p.qty, type, `R${r.id}`);
  await t.run('DELETE FROM picks WHERE line_id=?', [l.id]);
  await t.run('UPDATE request_lines SET prepared=0,reserved=0 WHERE id=?', [l.id]);
}
export async function unpick(t, ctx, id, b) {
  ctx.need('request.prepare');
  const r = await requestOf(t, ctx, id, ['IN_PREPARAZIONE']), l = await lineOf(t, r, b.line_id);
  await undoPicks(t, ctx, r, l, 'ANNULLO');
  await reallocate(t, ctx, l.article_id, l.size);
  return { ok: true };
}
/** Il sistema dice che c'è, lo scaffale dice di no: si blocca la posizione e la si mette da contare. */
export async function notFound(t, ctx, id, b) {
  ctx.need('request.prepare');
  const r = await requestOf(t, ctx, id, ['INVIATA', 'IN_PREPARAZIONE']), l = await lineOf(t, r, b.line_id), s = await bucket(t, ctx, b.stock_id);
  if (s.article_id !== l.article_id || s.size !== l.size) fail('Posizione non valida.');
  await t.run('UPDATE stock SET blocked=1 WHERE id=?', [s.id]);
  await t.run('UPDATE request_lines SET not_found=1 WHERE id=?', [l.id]);
  await addCheck(t, s.warehouse_id, s.location, s.article_id, 'Merce non trovata');
  await reallocate(t, ctx, l.article_id, l.size);
  return { ok: true };
}
export async function ready(t, ctx, id) {
  ctx.need('request.prepare');
  const r = await requestOf(t, ctx, id, ['INVIATA', 'IN_PREPARAZIONE']);
  const lines = await t.all('SELECT * FROM request_lines WHERE request_id=?', [r.id]);
  const any = lines.some((l) => l.prepared > 0), short = lines.filter((l) => l.prepared < l.qty).length;
  await t.run('UPDATE request_lines SET waiting=CASE WHEN prepared<qty THEN 1 ELSE 0 END,reserved=prepared,received=CASE WHEN ? THEN NULL ELSE 0 END WHERE request_id=?', [any ? 1 : 0, r.id]);
  await t.run('UPDATE requests SET status=?,ready_at=?,prepared_by=? WHERE id=?', [any ? 'PRONTA' : 'CHIUSA', now(), ctx.user.id, r.id]);
  for (const l of lines) await reallocate(t, ctx, l.article_id, l.size);
  await notify(t, ctx, { user: r.user_id }, any ? 'Il materiale è pronto' : 'Materiale non disponibile',
    any ? `Richiesta ${r.id}: puoi ritirarlo.${short ? ` ${short} articoli mancano: ti avviso quando arrivano.` : ''}` : `Richiesta ${r.id}: non c'è niente al momento. Ti avviso quando arriva.`, `#/richiesta/${r.id}`);
  return { ok: true, any };
}
export async function receive(t, ctx, id, b) {
  ctx.need('request.create');
  const r = await requestOf(t, ctx, id, ['PRONTA']);
  const w = ctx.mine(r.warehouse_id);
  const lines = await t.all('SELECT * FROM request_lines WHERE request_id=? AND prepared>0', [r.id]);
  let diff = 0;
  for (const l of lines) {
    const x = (b.lines || []).find((i) => Number(i.line_id) === l.id);
    if (!x) fail('Controlla tutti gli articoli prima di confermare.');
    let left = int(x.qty, 'La quantità ricevuta', 0);
    if (left > l.prepared) fail(`Ne sono stati preparati solo ${l.prepared}.`);
    if (left < l.prepared) diff++;
    await t.run('UPDATE request_lines SET received=? WHERE id=?', [left, l.id]);
    if (!left) continue;
    const p = place(ctx, { warehouse_id: w.id, location: x.location });
    for (const k of await t.all('SELECT * FROM picks WHERE line_id=? ORDER BY id', [l.id])) {
      const q = Math.min(k.qty, left);
      if (q) await change(t, ctx, { ...p, article_id: l.article_id, size: l.size, state: k.state }, q, 'RICEVUTO', `R${r.id}`);
      left -= q;
    }
  }
  await t.run(`UPDATE requests SET status='RICEVUTA',received_at=? WHERE id=?`, [now(), r.id]);
  await notify(t, ctx, r.prepared_by ? { user: r.prepared_by } : { cap: 'request.prepare' }, diff ? 'Consegna con differenze' : 'Consegna confermata',
    diff ? `Richiesta ${r.id}: ${diff} articoli hanno una quantità diversa.` : `Richiesta ${r.id} ricevuta da ${ctx.user.name}.`, `#/richiesta/${r.id}`);
  return { ok: true, diff };
}
export async function cancelRequest(t, ctx, id) {
  const r = await requestOf(t, ctx, id, ['INVIATA', 'IN_PREPARAZIONE', 'PRONTA']);
  const owner = ctx.can('request.create') && ctx.scope(r.warehouse_id);
  if (!(owner && r.status === 'INVIATA') && !ctx.can('request.prepare')) fail('Il magazzino ha già iniziato a prepararla: chiedi a loro di annullarla.', 403);
  const lines = await t.all('SELECT * FROM request_lines WHERE request_id=?', [r.id]);
  for (const l of lines) await undoPicks(t, ctx, r, l, 'ANNULLO');
  await t.run(`UPDATE request_lines SET waiting=0 WHERE request_id=?`, [r.id]);
  await t.run(`UPDATE requests SET status='ANNULLATA' WHERE id=?`, [r.id]);
  await arrived(t, ctx, lines);
  await notify(t, ctx, r.user_id === ctx.user.id ? { cap: 'request.prepare' } : { user: r.user_id }, 'Richiesta annullata', `La richiesta ${r.id} è stata annullata da ${ctx.user.name}.`, `#/richiesta/${r.id}`);
  return { ok: true };
}

/* ---------- letture ---------- */
export async function summaries(t, ctx, ids) {
  if (!ids.length) return [];
  const arts = await t.all(`SELECT a.*,(SELECT COUNT(*) FROM barcodes b WHERE b.article_id=a.id) barcodes FROM articles a WHERE a.id IN(${inList(ids)})`, ids);
  const rows = await t.all(`SELECT s.article_id,s.size,w.area,SUM(s.qty) qty,SUM(CASE WHEN s.state IN(${USABLE}) AND s.blocked=0 THEN s.qty ELSE 0 END) good
    FROM stock s JOIN warehouses w ON w.id=s.warehouse_id WHERE w.site_id=? AND s.article_id IN(${inList(ids)}) GROUP BY 1,2,3`, [ctx.site, ...ids]);
  const res = await t.all(`SELECT l.article_id,l.size,SUM(l.reserved-l.prepared) q FROM request_lines l JOIN requests r ON r.id=l.request_id
    WHERE r.site_id=? AND r.status IN(${OPEN}) AND l.article_id IN(${inList(ids)}) GROUP BY 1,2`, [ctx.site, ...ids]);
  return arts.map((a) => {
    const sizes = new Map();
    for (const r of rows.filter((x) => x.article_id === a.id)) {
      const z = sizes.get(r.size) || { size: r.size, deposit: 0, free: 0, own: 0 };
      if (r.area === 'DEPOSITO') { z.deposit += r.qty; z.free += r.good; } else z.own += r.qty;
      sizes.set(r.size, z);
    }
    for (const r of res) if (r.article_id === a.id && sizes.has(r.size)) { const z = sizes.get(r.size); z.free = Math.max(0, z.free - r.q); }
    const list = [...sizes.values()].sort((x, y) => sizeRank(x.size) - sizeRank(y.size) || x.size.localeCompare(y.size, 'it', { numeric: true }));
    const sum = (f) => list.reduce((n, z) => n + z[f], 0);
    return { ...a, sizes: list, deposit: sum('deposit'), free: sum('free'), own: sum('own') };
  });
}
const ORDER = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', 'XXXL', '3XL', '4XL', '5XL', '6XL'];
export const sizeRank = (s) => { const i = ORDER.indexOf(s); return i < 0 ? 99 : i; };

export async function search(t, ctx, q, limit = 40) {
  const words = up(q).split(' ').filter(Boolean).slice(0, 6);
  const where = words.map(() => `(a.code LIKE ? ESCAPE '\\' OR UPPER(a.description) LIKE ? ESCAPE '\\' OR UPPER(a.category) LIKE ? ESCAPE '\\')`).join(' AND ') || '1';
  const args = words.flatMap((w) => { const x = `%${w.replace(/[\\%_]/g, '\\$&')}%`; return [x, x, x]; });
  const ids = (await t.all(`SELECT a.id FROM articles a LEFT JOIN (SELECT s.article_id,SUM(s.qty) q FROM stock s JOIN warehouses w ON w.id=s.warehouse_id WHERE w.site_id=? GROUP BY 1) k ON k.article_id=a.id
    WHERE a.active=1 AND ${where} ORDER BY (a.code=?) DESC,(COALESCE(k.q,0)>0) DESC,a.code LIMIT ?`, [ctx.site, ...args, up(q), limit])).map((r) => r.id);
  const s = await summaries(t, ctx, ids);
  return ids.map((id) => s.find((x) => x.id === id));
}

/** Capisce cosa è stato scansionato: etichetta nostra, codice a barre, codice articolo o bancale. */
export async function scan(t, ctx, raw) {
  const code = String(raw || '').trim().replace(/^\]C1|^\]d2|^\]Q3/, '').slice(0, 300);
  const own = /^SM:([LPA]):(.*)$/s.exec(code);
  if (own) {
    const p = own[2].split(':').map(decodeURIComponent);
    if (own[1] === 'A') { const a = await findArticle(t, p[0]); if (a) return { type: 'article', article: a, size: up(p[1]), qty: Number(p[2]) || 0 }; }
    else {
      const w = ctx.warehouses.find((x) => x.id === Number(p[0]));
      if (w && own[1] === 'L') return { type: 'location', warehouse_id: w.id, location: up(p[1]) };
      if (w) return { type: 'pallet', warehouse_id: w.id, pallet: up(p[1]) };
    }
    return { type: 'unknown', code };
  }
  const gtin = /^(?:\(01\)|01)(\d{14})/.exec(code)?.[1];
  const tries = [code, ...(gtin ? [gtin, gtin.replace(/^0+/, '')] : []), ...(/^\d{8,14}$/.test(code) ? [code.padStart(14, '0'), code.replace(/^0+/, '')] : [])];
  const b = await t.one(`SELECT * FROM barcodes WHERE code IN(${inList(tries)})`, tries);
  if (b) return { type: 'article', article: await articleOf(t, b.article_id), size: b.size, qty: b.qty, barcode: b.code };
  const a = await findArticle(t, code);
  if (a) return { type: 'article', article: a, size: '', qty: 0 };
  const s = await t.one('SELECT s.warehouse_id FROM stock s JOIN warehouses w ON w.id=s.warehouse_id WHERE w.site_id=? AND s.pallet=? AND s.qty>0', [ctx.site, up(code)]);
  if (s) return { type: 'pallet', warehouse_id: s.warehouse_id, pallet: up(code) };
  const l = await t.one('SELECT s.warehouse_id FROM stock s JOIN warehouses w ON w.id=s.warehouse_id WHERE w.site_id=? AND s.location=? AND s.qty>0', [ctx.site, up(code)]);
  return l ? { type: 'location', warehouse_id: l.warehouse_id, location: up(code) } : { type: 'unknown', code: gtin || code };
}

export async function requestDetail(t, ctx, id) {
  const r = await t.one(`SELECT r.*,u.name user,w.name warehouse,p.name preparer FROM requests r JOIN users u ON u.id=r.user_id JOIN warehouses w ON w.id=r.warehouse_id LEFT JOIN users p ON p.id=r.prepared_by WHERE r.id=? AND r.site_id=?`, [Number(id) || 0, ctx.site]);
  if (!r) fail('Richiesta non trovata.', 404);
  const lines = await t.all('SELECT l.*,a.code,a.description,a.box_qty,a.photo_id FROM request_lines l JOIN articles a ON a.id=l.article_id WHERE request_id=? ORDER BY l.id', [r.id]);
  const live = ['INVIATA', 'IN_PREPARAZIONE'].includes(r.status);
  for (const l of lines) {
    l.places = live ? await t.all(`SELECT s.id,s.warehouse_id,w.name warehouse,s.location,s.pallet,s.state,s.qty FROM stock s JOIN warehouses w ON w.id=s.warehouse_id
      WHERE w.site_id=? AND w.area='DEPOSITO' AND w.active=1 AND s.blocked=0 AND s.qty>0 AND s.state IN(${USABLE}) AND s.article_id=? AND s.size=? ORDER BY w.id,s.location`, [ctx.site, l.article_id, l.size]) : [];
    l.last_place = r.status === 'PRONTA' ? (await t.one('SELECT location FROM stock WHERE warehouse_id=? AND article_id=? ORDER BY (size=?) DESC,qty DESC LIMIT 1', [r.warehouse_id, l.article_id, l.size]))?.location || '' : '';
  }
  // Giro unico: si visita ogni scaffale una volta sola.
  const first = (l) => (l.places[0] ? `${l.places[0].warehouse_id}|${l.places[0].location}` : '~');
  if (live) lines.sort((a, b) => first(a).localeCompare(first(b), 'it', { numeric: true }));
  return { ...r, lines };
}

/* ---------- importazione ---------- */
export async function importArticles(t, b) {
  const rows = new Map(), codes = new Map();
  for (const r of b.rows || []) {
    const code = normCode(r.code);
    if (!code || code.length > 60) continue;
    const old = rows.get(code) || {};
    rows.set(code, { description: text(r.description) || old.description || '', category: text(r.category, 60) || old.category || '', box: Number.isSafeInteger(Number(r.box_qty)) ? Math.max(0, Number(r.box_qty)) : 0 });
    const bc = String(r.barcode ?? '').trim();
    if (bc && bc.length <= 100) codes.set(bc, [code, up(r.size)]);
  }
  await t.insertMany('INSERT INTO articles(code,description,category,box_qty)', [...rows].map(([c, r]) => [c, r.description, r.category, r.box]),
    `ON CONFLICT(code) DO UPDATE SET description=CASE WHEN excluded.description<>'' THEN excluded.description ELSE description END,
     category=CASE WHEN excluded.category<>'' THEN excluded.category ELSE category END, box_qty=CASE WHEN excluded.box_qty>0 THEN excluded.box_qty ELSE box_qty END`);
  if (codes.size) {
    const ids = await articleIds(t);
    await t.insertMany('INSERT INTO barcodes(code,article_id,size)', [...codes].map(([bc, [c, s]]) => [bc, ids.get(c), s]), 'ON CONFLICT(code) DO NOTHING');
  }
  return { articles: rows.size, barcodes: codes.size };
}
const articleIds = async (t) => new Map((await t.all('SELECT code,id FROM articles')).map((r) => [r.code, r.id]));

export async function importStock(t, ctx, b) {
  const w = ctx.mine(b.warehouse_id), hash = `${w.id}:${text(b.hash, 100)}`;
  if (await t.one('SELECT 1 x FROM imports WHERE hash=?', [hash])) fail('Questo file è già stato importato in questo magazzino.', 409);
  let ids = await articleIds(t);
  const known = (c) => (ids.has(c) ? c : alias(c) && ids.has(alias(c)) ? alias(c) : c);
  const want = new Map(), arts = new Map();
  (b.rows || []).forEach((r) => {
    const code = known(normCode(r.code));
    if (!code) return;
    const old = arts.get(code) || {};
    arts.set(code, { code, description: r.description || old.description, category: r.category || b.category || old.category });
    const qty = int(r.qty || 0, `Riga ${r.row}: la quantità`, 0);
    if (!qty) return;
    const k = [w.id, code, up(r.size).slice(0, 30), state(r.state), up(r.location).slice(0, 60) || 'DA SISTEMARE', up(r.pallet).slice(0, 60)];
    const key = JSON.stringify(k);
    want.set(key, { k, qty: qty + (want.get(key)?.qty || 0) });
  });
  if (!arts.size) fail('Nel file non ho trovato articoli.');
  await importArticles(t, { rows: [...arts.values()] });
  ids = await articleIds(t);
  const have = new Map((await t.all('SELECT s.*,a.code FROM stock s JOIN articles a ON a.id=s.article_id WHERE s.warehouse_id=?', [w.id])).map((s) => [JSON.stringify([w.id, s.code, s.size, s.state, s.location, s.pallet]), s.qty]));
  const stock = [], moves = [], ts = now(), ref = text(b.name, 120);
  const put = (key, k, qty, before) => {
    if (qty === before) return;
    const [wh, code, size, st, loc, pal] = k, id = ids.get(code);
    stock.push([wh, id, size, st, loc, pal, qty, ts]);
    moves.push([ts, ctx.user.id, 'IMPORT', id, size, st, wh, loc, pal, qty - before, qty, ref]);
  };
  for (const [key, { k, qty }] of want) put(key, k, b.replace ? qty : qty + (have.get(key) || 0), have.get(key) || 0);
  if (b.replace) for (const [key, qty] of have) if (!want.has(key)) put(key, JSON.parse(key), 0, qty);
  await t.insertMany('INSERT INTO stock(warehouse_id,article_id,size,state,location,pallet,qty,updated_at)', stock, 'ON CONFLICT(warehouse_id,article_id,size,state,location,pallet) DO UPDATE SET qty=excluded.qty,updated_at=excluded.updated_at');
  await t.insertMany('INSERT INTO movements(ts,user_id,type,article_id,size,state,warehouse_id,location,pallet,qty,balance,ref)', moves);
  const pieces = [...want.values()].reduce((n, x) => n + x.qty, 0);
  await t.run('INSERT INTO imports(hash,name,kind,warehouse_id,rows,user_id,ts) VALUES(?,?,?,?,?,?,?)', [hash, ref, 'GIACENZE', w.id, want.size, ctx.user.id, ts]);
  if (w.area === 'DEPOSITO') {
    const open = await t.all(`SELECT DISTINCT l.article_id,l.size FROM request_lines l JOIN requests r ON r.id=l.request_id WHERE r.site_id=? AND (r.status IN(${OPEN}) OR l.waiting=1)`, [ctx.site]);
    await arrived(t, ctx, open);
  }
  return { positions: want.size, pieces, articles: arts.size };
}
