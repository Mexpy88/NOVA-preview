import { html, raw, $, ico, num, pz, plural, day, dayShort, when, size as sizeLabel, toast, net, get, post, sheet, topSheet, closeAll, CANCEL, steps, choose, confirmBox, askText, askQty, takePhoto, script } from './ui.js';
import { camera, listenGun } from './scan.js';

let S = null; // sessione: utente, permessi, magazzini
const app = $('#app');
const can = (c) => S.caps.includes(c);
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* memoria piena o bloccata */ } } };
const draftKey = (n) => `sm:${n}:${S.user.id}:${S.site}`;
const mine = (area) => S.warehouses.filter((w) => w.mine && (!area || w.area === area));
const whName = (id) => S.warehouses.find((w) => w.id === Number(id))?.name || '';
const isRequester = () => can('request.create') && mine('REPARTO').length > 0;
const STATE = { NUOVO: 'Nuovo', SCARICATO: 'Scaricato', USATO: 'Usato', DISMESSO: 'Dismesso', NON_CHIARO: 'Non chiaro' };
const STATUS = { INVIATA: ['Da preparare', 'wait'], IN_PREPARAZIONE: ['In preparazione', 'work'], PRONTA: ['Pronta da ritirare', 'ok'], RICEVUTA: ['Consegnata', 'done'], CHIUSA: ['Non disponibile', 'bad'], ANNULLATA: ['Annullata', 'done'] };
const MOVE = { ENTRATA: 'Entrata', PRELIEVO: 'Prelievo', SPOSTAMENTO: 'Spostamento', INVENTARIO: 'Inventario', RICHIESTA: 'Preparato per richiesta', RICEVUTO: 'Ricevuto', ANNULLO: 'Rimesso a posto', IMPORT: 'Importazione' };
const badge = (s) => html`<span class="badge ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
const go = (h) => { if (location.hash === h) render(); else location.hash = h; };
const today = () => new Date().toLocaleDateString('sv-SE');
const place = (p) => `${p.location}${p.pallet ? ` · bancale ${p.pallet}` : ''}`;

/* ================= domande riutilizzabili ================= */
const thumb = (a) => (a.photo_id ? html`<img class="thumb" src="/api/photo?id=${a.photo_id}&site=${S.site}" alt="" loading="lazy">` : html`<span class="thumb">${ico('box')}</span>`);

/** Trova un articolo: scansione, ricerca o creazione. Restituisce { article, size, qty }. */
function pickArticle(title, { tone, create = false } = {}) {
  let timer, seq = 0;
  const found = async (code) => { const r = await resolve(code, { create }); if (r) topSheet().close(r); };
  return sheet({
    title, tone,
    body: html`<button class="btn big scanbtn" data-do="cam">${ico('scan')} Scansiona il codice</button>
      <label class="field"><span>Oppure cerca per nome o codice</span><input type="search" autocomplete="off" enterkeyhint="search"></label><div class="results"></div>
      ${create && html`<button class="btn soft" data-do="new">${ico('plus')} Articolo mai visto prima</button>`}`,
    onscan: (c) => guard(() => found(c)),
    setup(el) {
      const inp = $('input', el), box = $('.results', el);
      const run = async () => { const n = ++seq, q = inp.value.trim(); if (q.length < 2) { box.innerHTML = ''; return; } const list = await get('search', { q, limit: 30 }); if (n !== seq) return; box.innerHTML = list.length ? html`${list.map((a) => html`<button class="item" data-do="use" data-id="${a.id}">${thumb(a)}<span><b>${a.code}</b><small>${a.description}</small></span><em>${num(a.deposit + a.own)}</em></button>`)}` : html`<p class="empty">Nessun articolo trovato.</p>`; };
      inp.oninput = () => { clearTimeout(timer); timer = setTimeout(() => run().catch(fail), 180); };
      inp.onkeydown = (e) => { if (e.key === 'Enter' && inp.value.trim()) { e.preventDefault(); const c = inp.value.trim(); guard(async () => { const r = await get('scan', { code: c }); if (r.type === 'article') topSheet().close({ article: await get('article', { id: r.article.id }), size: r.size || null, qty: r.qty }); else await run(); }); } };
      if (matchMedia('(pointer:fine)').matches) inp.focus();
    },
    acts: {
      cam: async () => found(await camera()),
      use: async (d) => { const s = topSheet(); s.close({ article: await get('article', { id: d.id }), size: null, qty: 0 }); },
      new: async () => { const s = topSheet(), id = await articleForm({ code: $('input[type=search]', s.el).value.trim() }); s.close({ article: await get('article', { id }), size: null, qty: 0 }); },
    },
  });
}
/** Traduce un codice scansionato in un articolo; se è nuovo lo impara. */
async function resolve(code, { create } = {}) {
  const r = await get('scan', { code });
  if (r.type === 'article') return { article: await get('article', { id: r.article.id }), size: r.size || null, qty: r.qty };
  if (r.type !== 'unknown') { toast('Questo è un codice di posizione, non di un articolo.', true); return null; }
  if (!can('article.edit') && !can('stock.in')) { toast('Codice sconosciuto. Cerca per nome.', true); return null; }
  const ok = await choose('Codice mai visto', [{ label: 'Dimmi di che articolo è', sub: 'Lo imparo e la prossima volta lo riconosco', value: true, icon: 'tag', tone: 'strong' }, { label: 'Lascia stare', value: false, icon: 'x' }], { text: html`Ho letto <b>${r.code}</b>` });
  if (!ok) return null;
  const a = await steps([
    async (o) => { o.p = await pickArticle('Di quale articolo è?', { create }); },
    async (o) => { o.size = await pickSize(o.p.article, 'Che taglia è?'); },
    async (o) => { o.q = await askQty('Quanti pezzi ci sono in una confezione con questo codice?', { value: 1, ok: 'Impara il codice' }); },
  ]);
  await post('barcode', { code: r.code, article_id: a.p.article.id, size: a.size, qty: a.q.qty });
  toast('Codice imparato');
  return { article: a.p.article, size: a.size, qty: a.q.qty };
}
const SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'];
async function pickSize(a, title = 'Che taglia?', { tone, info } = {}) {
  const known = a.used_sizes.length ? a.used_sizes : [...SIZES, ''];
  return sheet({
    title, tone,
    body: html`${artLine(a)}<div class="sizes">${known.map((s) => { const z = a.sizes.find((x) => x.size === s); return html`<button data-do="s" data-s="${s}"><b>${s || 'Senza taglia'}</b>${info && html`<small>${info(z || { free: 0, own: 0, deposit: 0 })}</small>`}</button>`; })}</div>
      <button class="btn soft" data-do="other">Un’altra taglia</button>${!known.includes('') && html`<button class="btn soft" data-do="s" data-s="">Senza taglia</button>`}`,
    acts: { s: (d) => topSheet().close(d.s), other: async () => { const s = topSheet(); s.close((await askText('Scrivi la taglia', { tone })).toUpperCase()); } },
  });
}
const artLine = (a) => html`<div class="artline">${thumb(a)}<span><b>${a.code}</b><small>${a.description}</small></span></div>`;

/** Dove si mette: magazzino, posizione, bancale. Propone prima i posti dove l'articolo c'è già. */
async function askPlace(title, { tone, article, warehouses = mine(), size } = {}) {
  if (!warehouses.length) throw new Error('Non hai un magazzino assegnato.');
  let wh = warehouses[0].id;
  const last = store.get(draftKey('wh'));
  if (warehouses.some((w) => w.id === last)) wh = last;
  if (warehouses.length > 1) wh = await choose('In quale magazzino?', warehouses.map((w) => ({ label: w.name, value: w.id, icon: 'shelf' })), { tone });
  store.set(draftKey('wh'), wh);
  const locs = await get('locations', { wh }), here = (article?.places || []).filter((p) => p.warehouse_id === wh).sort((a, b) => (b.size === size) - (a.size === size));
  const seen = new Set(), hint = here.filter((p) => { const k = place(p); return !seen.has(k) && seen.add(k); }).slice(0, 5);
  const byCode = async (code) => {
    const r = await get('scan', { code });
    if (r.type === 'location') { if (!warehouses.some((w) => w.id === r.warehouse_id)) throw new Error('Questa posizione è di un altro magazzino.'); topSheet().close({ warehouse_id: r.warehouse_id, location: r.location, pallet: '' }); }
    else if (r.type === 'pallet') $('[name=pallet]', topSheet().el).value = r.pallet;
    else toast('Questo non è il codice di una posizione.', true);
  };
  return sheet({
    title, tone, onscan: (c) => guard(() => byCode(c)),
    body: html`<button class="btn big scanbtn" data-do="cam">${ico('scan')} Scansiona lo scaffale</button>
      ${hint.length > 0 && html`<p class="label">C’è già qui</p><div class="choices">${hint.map((p) => html`<button class="choice" data-do="use" data-l="${p.location}" data-p="${p.pallet}">${ico('pin')}<span><b>${place(p)}</b><small>${sizeLabel(p.size)}, ${pz(p.qty)}</small></span></button>`)}</div>`}
      <form><label class="field"><span>Fila / scaffale in ${whName(wh)}</span><input name="location" list="locs" autocomplete="off" autocapitalize="characters" required placeholder="Es. R9"></label><datalist id="locs">${locs.map((l) => html`<option value="${l.location}">`)}</datalist>
      <label class="field"><span>Bancale (se c’è)</span><input name="pallet" autocomplete="off" autocapitalize="characters"></label><button class="btn big">Mettilo qui</button></form>`,
    setup: (el, close) => { $('form', el).onsubmit = (e) => { e.preventDefault(); const f = e.target; close({ warehouse_id: wh, location: f.elements.location.value.trim().toUpperCase(), pallet: f.elements.pallet.value.trim().toUpperCase() }); }; },
    acts: { cam: async () => byCode(await camera('Inquadra lo scaffale')), use: (d) => topSheet().close({ warehouse_id: wh, location: d.l, pallet: d.p }) },
  });
}
/** Da dove si prende. */
async function pickBucket(a, title, { tone, size } = {}) {
  let list = a.places.filter((p) => mine().some((w) => w.id === p.warehouse_id));
  if (size) list = list.filter((p) => p.size === size);
  if (!list.length) throw new Error(`Non risulta nessun pezzo di ${a.code}${size ? ` taglia ${size}` : ''} nei tuoi magazzini.`);
  if (list.length === 1) return list[0];
  return choose(title, list.map((p) => ({ label: `${sizeLabel(p.size)} · ${p.location}`, sub: [whName(p.warehouse_id), p.pallet && `bancale ${p.pallet}`, STATE[p.state]].filter(Boolean).join(' · '), right: num(p.qty), value: p, icon: 'pin' })), { tone, text: artLine(a) });
}
async function withReserve(path, body) {
  try { return await post(path, body); }
  catch (e) { if (!e.reserved || !(await confirmBox('Attenzione: sono prenotati', e.message, 'Sì, prendili lo stesso', 'out'))) throw e.reserved ? CANCEL : e; return post(path, { ...body, force: true }); }
}

/* ================= operazioni ================= */
async function doOut(start) {
  const a = await steps([
    async (o) => { if (start) { o.p = start; return false; } o.p = await pickArticle('Cosa prendi?', { tone: 'out' }); },
    async (o) => { o.b = o.p.bucket || await pickBucket(o.p.article, 'Da dove lo prendi?', { tone: 'out', size: o.p.size }); return !o.p.bucket; },
    async (o) => { o.q = await askQty('Quanti ne prendi?', { tone: 'out', max: o.b.qty, box: o.p.article.box_qty, cartons: true, hint: html`<b>${o.p.article.code}</b> ${sizeLabel(o.b.size)} da ${place(o.b)}` }); },
    async (o) => { o.r = await choose('Per chi è?', [...['Spedizioni', 'Lavaggio', 'Produzione', 'Controllo qualità', 'Reso o scarto'].map((x) => ({ label: x, value: x })), { label: 'Altro', value: '' }], { tone: 'out' }); if (!o.r) o.r = await askText('Scrivi per chi è', { tone: 'out' }); },
  ]);
  await withReserve('out', { stock_id: a.b.id, qty: a.q.qty, reason: a.r });
  toast(`Prelevati ${pz(a.q.qty)}`); render();
}
async function doMove(start) {
  const a = await steps([
    async (o) => { if (start) { o.p = start; return false; } o.p = await pickArticle('Cosa sposti?', { tone: 'move' }); },
    async (o) => { o.b = o.p.bucket || await pickBucket(o.p.article, 'Da dove?', { tone: 'move', size: o.p.size }); return !o.p.bucket; },
    async (o) => { o.q = await askQty('Quanti ne sposti?', { tone: 'move', max: o.b.qty, value: o.b.qty, box: o.p.article.box_qty, cartons: true, hint: html`<b>${o.p.article.code}</b> ${sizeLabel(o.b.size)} da ${place(o.b)}` }); },
    async (o) => { o.to = await askPlace('Dove lo metti?', { tone: 'move' }); },
  ]);
  await withReserve('move', { stock_id: a.b.id, qty: a.q.qty, ...a.to });
  toast(`Spostati ${pz(a.q.qty)} in ${a.to.location}`); render();
}
async function doCount(start) {
  const p = start || await askPlace('Quale scaffale conti?', { tone: 'count' });
  go(`#/conta/${p.warehouse_id}/${encodeURIComponent(p.location)}`);
}
/** Il pulsante centrale: inquadri qualsiasi cosa e l'app sa cosa fare. */
async function doScan(code) {
  const r = await get('scan', { code: code || await camera() });
  if (r.type === 'location') return go(`#/posizione/${r.warehouse_id}/${encodeURIComponent(r.location)}`);
  if (r.type === 'pallet') return go(`#/bancale/${r.warehouse_id}/${encodeURIComponent(r.pallet)}`);
  if (r.type === 'article') return go(`#/articolo/${r.article.id}`);
  const x = await resolve(r.code, { create: can('stock.in') });
  if (x) go(`#/articolo/${x.article.id}`);
}
async function articleForm(a = {}) {
  return sheet({
    title: a.id ? 'Correggi articolo' : 'Articolo nuovo',
    body: html`<form><label class="field"><span>Codice</span><input name="code" value="${a.code}" required autocapitalize="characters" autocomplete="off"></label>
      <label class="field"><span>Descrizione</span><input name="description" value="${a.description}" autocomplete="off"></label>
      <label class="field"><span>Tipologia</span><input name="category" value="${a.category}" placeholder="Es. Casacche" autocomplete="off"></label>
      <label class="field"><span>Pezzi per cartone (se lo sai)</span><input name="box_qty" type="number" min="0" inputmode="numeric" value="${a.box_qty || ''}"></label><button class="btn big">Salva</button></form>`,
    setup: (el, close) => { const f = $('form', el); (a.code ? f.description : f.code).focus(); f.onsubmit = (e) => { e.preventDefault(); guard(async () => { const r = await post('article', { id: a.id, code: f.code.value, description: f.description.value, category: f.category.value, box_qty: f.box_qty.value }); close(r.id); }); }; },
  });
}

/* ================= pagine ================= */
const head = (title, back = '#/', extra) => html`<header class="phead">${back && html`<a class="iconbtn" href="${back}" aria-label="Indietro">${ico('back')}</a>`}<h1>${title}</h1>${extra}</header>`;
const task = (href, icon, title, sub, tone = '') => html`<a class="task ${tone}" href="${href}">${ico(icon)}<span><b>${title}</b><small>${sub}</small></span></a>`;
const reqTask = (r) => {
  const n = plural(r.lines, 'articolo', 'articoli');
  if (r.status === 'PRONTA') return isRequester() ? task(`#/richiesta/${r.id}`, 'truck', 'Il tuo materiale è pronto', `${n}, ${pz(r.prepared)}. Tocca quando l’hai ritirato`, 'ok') : task(`#/richiesta/${r.id}`, 'truck', `Pronta per ${r.user}`, 'Aspetta il ritiro');
  if (can('request.prepare')) return task(`#/richiesta/${r.id}`, 'list', `Prepara per ${r.user}`, `${day(r.for_date)} · ${n}, ${pz(r.qty)}${r.reserved < r.qty ? ` · ne mancano ${num(r.qty - r.reserved)}` : ''}`, 'warm');
  return task(`#/richiesta/${r.id}`, 'clock', `Richiesta per ${day(r.for_date)}`, `${n} · ${STATUS[r.status][0]}`);
};

const views = {
  async ''() {
    const h = await get('home');
    unread(h.unread);
    const tiles = [can('stock.in') && ['in', 'Entrata', 'È arrivata merce'], can('stock.out') && ['out', 'Prelievo', 'Prendo della merce'], can('stock.move') && ['move', 'Sposta', 'Cambio posto'], can('count.do') && ['count', 'Conta', 'Inventario']].filter(Boolean);
    const guide = h.empty && can('import');
    const waiting = isRequester() ? h.waiting.filter((w) => w.free > 0) : [];
    const tasks = [
      ...h.requests.filter((r) => r.status === 'PRONTA' || can('request.prepare') || isRequester()).map(reqTask),
      waiting.length > 0 && task('#/nuova-richiesta', 'truck', 'È arrivato quello che aspettavi', waiting.slice(0, 3).map((w) => `${w.code} ${w.size}`).join(', '), 'ok'),
      h.approvals > 0 && task('#/approva', 'check', plural(h.approvals, 'inventario da approvare', 'inventari da approvare'), 'Ci sono differenze da controllare', 'warm'),
      ...h.checks.slice(0, 5).map((k) => task(`#/conta/${k.warehouse_id}/${encodeURIComponent(k.location)}`, 'count', `Controlla ${k.location}`, `${k.warehouse} · ${k.reason}`, 'warm')),
      h.low.length > 0 && task('#/scorte', 'warn', plural(h.low.length, 'articolo sta finendo', 'articoli stanno finendo'), h.low.slice(0, 3).map((l) => `${l.code} ${l.size}`).join(', '), 'warm'),
    ].filter(Boolean);
    return html`<header class="hello"><div><p>${S.sites.find((s) => s.id === S.site).name}</p><h1>Ciao ${S.user.name}</h1></div>${S.sites.length > 1 && html`<button class="btn soft slim" data-do="site">Cambia sede</button>`}</header>
      ${can('stock.view') && html`<a class="searchbar" href="#/cerca">${ico('search')} Cerca un articolo</a>`}
      ${isRequester() && html`<a class="hero" href="#/nuova-richiesta">${ico('plus')}<span><b>Chiedi materiale</b><small>Prossimo giro: ${day(h.rounds[0])}</small></span></a>`}
      ${tiles.length > 0 && html`<div class="tiles">${tiles.map(([k, t, s]) => html`<button class="tile ${k}" data-do="op" data-k="${k}">${ico(k)}<span><b>${t}</b><small>${s}</small></span></button>`)}</div>`}
      ${guide ? html`<h2>Comincia da qui</h2><div class="tasks">${task('#/importa', 'file', '1. Importa gli articoli da SAP', 'Il file con l’elenco di tutti gli articoli')}${task('#/importa', 'shelf', '2. Importa le giacenze', 'Il vostro Excel master e il file del corridoio')}${can('admin') && task('#/persone', 'users', '3. Aggiungi le persone', 'Ognuno entra con il suo PIN')}</div>`
    : html`<h2>Da fare adesso</h2>${tasks.length ? html`<div class="tasks">${tasks}</div>` : html`<p class="empty">${ico('check')} Tutto a posto. ${can('request.prepare') || isRequester() ? `Prossimo giro: ${day(h.rounds[0])}.` : ''}</p>`}`}
      ${!tiles.length && can('reports') && html`<div class="tasks">${task('#/report', 'chart', 'Come sta andando', 'Richieste, mancanze e inventari')}</div>`}`;
  },

  async cerca() {
    setTimeout(() => { const i = $('#q'); if (!i) return; i.focus(); i.oninput = () => { clearTimeout(i.t); i.t = setTimeout(() => findList(i.value).catch(fail), 180); }; i.onkeydown = (e) => { if (e.key === 'Enter' && i.value.trim()) guard(async () => { const r = await get('scan', { code: i.value.trim() }); if (r.type !== 'unknown') await doScan(i.value.trim()); }); }; findList(i.value).catch(fail); });
    return html`${head('Cerca')}<div class="inline"><input id="q" type="search" placeholder="Nome o codice" aria-label="Cerca un articolo" autocomplete="off" value="${sessionStorage.q || ''}"><button class="btn" data-do="scan" aria-label="Scansiona">${ico('scan')}</button></div><div id="found"></div>`;
  },
  async articolo(id) {
    const a = await get('article', { id }), ok = (p) => mine().some((w) => w.id === p.warehouse_id);
    const groups = S.warehouses.map((w) => [w, a.places.filter((p) => p.warehouse_id === w.id)]).filter(([, l]) => l.length);
    page.article = a;
    return html`${head(a.code, '#/cerca', can('article.edit') && html`<button class="iconbtn" data-do="editArticle" aria-label="Correggi">${ico('edit')}</button>`)}
      <div class="arthead">${thumb(a)}<div><p>${a.description || 'Senza descrizione'}</p>${a.category && html`<small>${a.category}</small>`}${can('article.edit') && html`<button class="link" data-do="photo">${a.photo_id ? 'Cambia foto' : 'Aggiungi foto'}</button>`}</div></div>
      <div class="acts">${[can('stock.in') && ['in', 'Entrata'], can('stock.out') && ['out', 'Prelievo'], can('stock.move') && ['move', 'Sposta']].filter(Boolean).map(([k, t]) => html`<button class="tile mini ${k}" data-do="op" data-k="${k}" data-article="1">${ico(k)}<b>${t}</b></button>`)}</div>
      ${a.sizes.some((z) => z.deposit || z.own) ? html`<table class="table"><thead><tr><th>Taglia</th><th>In deposito</th><th>Liberi</th><th>Corridoio</th></tr></thead><tbody>${a.sizes.map((z) => html`<tr><th>${z.size || '–'}</th><td>${num(z.deposit)}</td><td class="${z.free ? 'good' : ''}">${num(z.free)}</td><td>${num(z.own)}</td></tr>`)}</tbody></table>` : html`<p class="empty">Non c’è nessun pezzo.</p>`}
      ${groups.map(([w, l]) => html`<h2>${w.name}</h2><div class="list">${l.map((p) => html`<${raw(ok(p) && (can('stock.out') || can('stock.move')) ? 'button' : 'div')} class="item" data-do="bucket" data-id="${p.id}"><span><b>${place(p)}</b><small>${sizeLabel(p.size)} · ${STATE[p.state]}${p.blocked ? ' · da controllare' : ''}</small></span><em>${num(p.qty)}</em></${raw(ok(p) && (can('stock.out') || can('stock.move')) ? 'button' : 'div')}>`)}</div>`)}
      <div class="tasks minor">${(can('article.edit') || can('request.create')) && mine().length > 0 && html`<button class="task" data-do="minimum">${ico('warn')}<span><b>Avvisami quando sta finendo</b><small>${a.minimums.length ? a.minimums.map((m) => `${m.warehouse} ${m.size || ''}: sotto ${m.qty}`).join(', ') : 'Nessun avviso impostato'}</small></span></button>`}
      ${(can('article.edit') || can('stock.in')) && html`<button class="task" data-do="addCode">${ico('scan')}<span><b>Collega un codice a barre</b><small>${a.codes.length ? a.codes.map((c) => `${c.code}${c.size ? ` (${c.size})` : ''}`).join(', ') : 'Nessun codice collegato'}</small></span></button>`}
      ${can('reports') && task(`#/movimenti/${a.id}`, 'clock', 'Storia', 'Chi l’ha mosso e quando')}<button class="task" data-do="artLabel">${ico('print')}<span><b>Stampa etichetta QR</b><small>Da attaccare al cartone</small></span></button></div>`;
  },
  async posizione(wh, loc) { return placeView(await get('stock', { wh, loc }), loc, whName(wh), { warehouse_id: Number(wh), location: loc }); },
  async bancale(wh, pallet) { return placeView(await get('stock', { wh, pallet }), `Bancale ${pallet}`, whName(wh)); },

  async entrata() {
    const d = store.get(draftKey('in'), { lines: [], doc: '', supplier: '' });
    page.draft = d; page.photos ??= [];
    return html`${head('Entrata merci')}<div class="tonebar in"></div>
      ${d.lines.length ? html`<div class="list">${d.lines.map((l, i) => html`<div class="item"><span><b>${l.code} ${l.size && `· ${l.size}`}</b><small>${l.location ? `${whName(l.warehouse_id)}, ${place(l)}` : 'Scegli dove metterlo'}${l.state !== 'NUOVO' ? ` · ${STATE[l.state]}` : ''}</small>${!(l.article_id && l.qty && l.location) && html`<button class="link" data-do="inFix" data-i="${i}">Completa</button>`}</span><em>${num(l.qty)}</em><button class="iconbtn" data-do="inDel" data-i="${i}" aria-label="Togli ${l.code}">${ico('trash')}</button></div>`)}</div>` : html`<p class="lead">Aggiungi la merce arrivata, un articolo alla volta.</p>`}
      <button class="btn big in" data-do="inAdd">${ico('plus')} ${d.lines.length ? 'Aggiungi un altro articolo' : 'Aggiungi articolo'}</button>
      ${S.ai && html`<button class="btn soft" data-do="inRead">${ico('cam')} Leggi la bolla da una foto</button>`}
      <h2>Bolla <small>(se c’è)</small></h2><div class="two"><label class="field"><span>Numero</span><input data-draft="doc" value="${d.doc}" autocomplete="off"></label><label class="field"><span>Fornitore</span><input data-draft="supplier" value="${d.supplier}" autocomplete="off"></label></div>
      <div class="photos">${page.photos.map((p, i) => html`<button data-do="inPhotoDel" data-i="${i}" aria-label="Togli la foto"><img src="${p}" alt="Foto ${i + 1}"></button>`)}<button class="addphoto" data-do="inPhoto">${ico('cam')}<small>Foto</small></button></div>
      ${d.lines.length > 0 && html`<div class="dock"><button class="btn big strong" data-do="inSave">${ico('check')} Ho finito: ${pz(d.lines.reduce((n, l) => n + l.qty, 0))}</button></div>`}`;
  },

  async 'nuova-richiesta'() {
    const wh = mine('REPARTO')[0], h = await get('home'), d = store.get(draftKey('req'), { lines: [], date: '' });
    if (!wh) return html`${head('Chiedi materiale')}<p class="empty">Non hai un magazzino che riceve materiale.</p>`;
    if (!h.rounds.includes(d.date)) d.date = h.rounds[0];
    const ids = [...new Set(d.lines.map((l) => l.article_id))], fresh = new Map(await Promise.all(ids.map(async (id) => [id, await get('article', { id })])));
    for (const l of d.lines) { const z = fresh.get(l.article_id)?.sizes.find((x) => x.size === l.size); l.free = z?.free || 0; l.own = z?.own || 0; }
    const sug = (await get('suggest')).filter((s) => !d.lines.some((l) => l.article_id === s.article_id && l.size === s.size));
    page.draft = d; page.sug = sug; page.wh = wh;
    return html`${head('Chiedi materiale')}
      <p class="label">Per quando ti serve?</p><div class="chips">${h.rounds.slice(0, 3).map((r) => html`<button class="chip ${r === d.date ? 'on' : ''}" data-do="reqDate" data-d="${r}">${dayShort(r)}</button>`)}</div>
      ${d.lines.length > 0 && html`<h2>La tua richiesta</h2><div class="list">${d.lines.map((l, i) => html`<div class="item"><span><b>${l.code} ${l.size && `· ${l.size}`}</b>${l.free >= l.qty ? html`<small class="good">Disponibile</small>` : l.free ? html`<small class="warn">Adesso ce ne sono solo ${num(l.free)}</small>` : html`<small class="bad">Adesso non c’è: ti avviso quando arriva</small>`}</span><button class="qtybtn" data-do="reqQty" data-i="${i}" aria-label="Cambia quantità">${num(l.qty)}</button><button class="iconbtn" data-do="reqDel" data-i="${i}" aria-label="Togli ${l.code}">${ico('trash')}</button></div>`)}</div>`}
      <button class="btn big" data-do="reqAdd">${ico('plus')} Aggiungi articolo</button>
      ${sug.length > 0 && html`<h2>Forse ti serve anche</h2><div class="list">${sug.map((s, i) => html`<button class="item" data-do="reqSug" data-i="${i}">${ico('plus')}<span><b>${s.code} ${s.size && `· ${s.size}`}</b><small>${s.why}</small></span><em>${num(Math.min(s.qty, s.free))}</em></button>`)}</div>`}
      ${d.lines.length > 0 && html`<div class="dock"><button class="btn big strong" data-do="reqSend">${ico('check')} Invia richiesta</button></div>`}`;
  },
  async richieste() {
    const l = await get('requests'), open = l.filter((r) => ['INVIATA', 'IN_PREPARAZIONE', 'PRONTA'].includes(r.status)).sort((a, b) => a.for_date.localeCompare(b.for_date) || a.id - b.id), old = l.filter((r) => !open.includes(r));
    const row = (r) => html`<a class="item" href="#/richiesta/${r.id}"><span><b>${r.user} · ${day(r.for_date)}</b><small>N. ${r.id} · ${plural(r.lines, 'articolo', 'articoli')}, ${['INVIATA', 'IN_PREPARAZIONE'].includes(r.status) ? pz(r.qty) : `${num(r.prepared)} di ${pz(r.qty)}`}</small></span>${badge(r.status)}</a>`;
    return html`${head('Richieste')}${isRequester() && html`<a class="btn big" href="#/nuova-richiesta">${ico('plus')} Chiedi materiale</a>`}
      ${open.length ? html`<h2>Aperte</h2><div class="list">${open.map(row)}</div>` : html`<p class="empty">Nessuna richiesta aperta.</p>`}${old.length > 0 && html`<h2>Finite</h2><div class="list">${old.map(row)}</div>`}`;
  },
  async richiesta(id) {
    const r = await get('request', { id }); page.req = r;
    const live = ['INVIATA', 'IN_PREPARAZIONE'].includes(r.status), prep = live && can('request.prepare'), take = r.status === 'PRONTA' && can('request.create') && mine().some((w) => w.id === r.warehouse_id);
    const cancel = (live || r.status === 'PRONTA') && (can('request.prepare') || (r.status === 'INVIATA' && isRequester()));
    if (take && page.take?.id !== r.id) page.take = { id: r.id, lines: Object.fromEntries(r.lines.filter((l) => l.prepared).map((l) => [l.id, { qty: l.prepared, location: l.last_place }])) };
    const line = (l) => {
      const need = l.qty - l.prepared, left = Math.max(0, l.reserved - l.prepared), t = take && page.take.lines[l.id];
      const info = html`<div class="lhead">${thumb(l)}<span><b>${l.code} ${l.size && `· ${l.size}`}</b><small>${l.description}</small></span><em>${prep || !live ? html`${num(l.prepared)}<small>/${num(l.qty)}</small>` : num(l.qty)}</em></div>`;
      if (prep) return html`<div class="card ${need ? '' : 'complete'}">${info}${need > 0 && (left > 0 ? l.places.map((p) => { const n = Math.min(left, p.qty); return html`<div class="pickrow"><button class="btn out" data-do="pick" data-line="${l.id}" data-stock="${p.id}" ${mine().some((w) => w.id === p.warehouse_id) ? '' : 'disabled'}><span><b>Prendi ${num(n)}</b> da ${place(p)}<small>${p.warehouse} · ce ne sono ${num(p.qty)}${p.state !== 'NUOVO' ? ` · ${STATE[p.state]}` : ''}</small></span></button><button class="btn soft" data-do="nope" data-line="${l.id}" data-stock="${p.id}">Non c’è</button></div>`; }) : html`<p class="note bad">${l.places.length ? 'I pezzi rimasti sono di un’altra richiesta' : 'Finito'}: ne mancano ${num(need)}.</p>`)}${l.prepared > 0 && html`<button class="link" data-do="unpick" data-line="${l.id}">Ho sbagliato, rimetti a posto</button>`}</div>`;
      if (t) return html`<div class="card">${info}<div class="takerow"><button class="btn soft" data-do="takeQty" data-line="${l.id}"><small>Ricevuti</small><b>${num(t.qty)}</b></button><button class="btn soft ${t.location || !t.qty ? '' : 'missing'}" data-do="takePlace" data-line="${l.id}"><small>Lo metto in</small><b>${t.location || 'Scegli'}</b></button></div></div>`;
      const st = live ? (l.reserved >= l.qty ? html`<p class="note good">Prenotato per te</p>` : l.reserved ? html`<p class="note warn">Prenotati ${num(l.reserved)}, ne mancano ${num(l.qty - l.reserved)}</p>` : html`<p class="note bad">Adesso non c’è</p>`)
        : r.status !== 'ANNULLATA' && l.prepared < l.qty ? html`<p class="note warn">${l.not_found ? 'Non trovato sullo scaffale' : 'Non ce n’erano abbastanza'}${l.waiting && isRequester() ? html` · ti avviso quando arriva <button class="link" data-do="stopWait" data-id="${l.id}">Non mi serve più</button>` : ''}</p>` : l.received != null && l.received !== l.prepared ? html`<p class="note bad">Ricevuti ${num(l.received)}</p>` : '';
      return html`<div class="card">${info}${st}</div>`;
    };
    const missing = r.lines.filter((l) => l.prepared < l.qty).length;
    return html`${head(`Richiesta ${r.id}`, '#/richieste')}<p class="reqinfo">${badge(r.status)} <b>${r.user}</b> per ${day(r.for_date)}</p>${r.note && html`<p class="lead">“${r.note}”</p>`}
      ${prep && html`<p class="hint">Gli scaffali sono già in ordine di giro.</p>`}<div class="cards">${r.lines.map(line)}</div>
      ${cancel && html`<button class="link danger" data-do="cancelReq">Annulla la richiesta</button>`}
      ${prep && html`<div class="dock"><button class="btn big ${missing ? '' : 'strong'}" data-do="readyReq" data-missing="${missing}">${ico('check')} ${missing ? 'Chiudi così' : 'È tutto pronto'}</button></div>`}
      ${take && html`<div class="dock"><button class="btn big strong" data-do="takeAll">${ico('check')} Ho ricevuto tutto questo</button></div>`}`;
  },

  async inventario() {
    const [h, locs] = await Promise.all([get('home'), get('locations')]), ids = mine().map((w) => w.id), first = new Set(h.checks.map((k) => `${k.warehouse_id}|${k.location}`));
    const old = locs.filter((l) => ids.includes(l.warehouse_id) && l.items && !first.has(`${l.warehouse_id}|${l.location}`)).sort((a, b) => a.counted.localeCompare(b.counted)).slice(0, 10);
    return html`${head('Conta')}<div class="tonebar count"></div><p class="lead">Pochi scaffali al giorno e l’inventario è sempre a posto.</p>
      <button class="btn big count" data-do="countAny">${ico('scan')} Scegli uno scaffale</button>
      ${h.approvals > 0 && html`<div class="tasks">${task('#/approva', 'check', plural(h.approvals, 'inventario da approvare', 'inventari da approvare'), 'Ci sono differenze', 'warm')}</div>`}
      ${h.checks.length > 0 && html`<h2>Da controllare subito</h2><div class="tasks">${h.checks.map((k) => task(`#/conta/${k.warehouse_id}/${encodeURIComponent(k.location)}`, 'warn', k.location, `${k.warehouse} · ${k.reason}`, 'warm'))}</div>`}
      ${old.length > 0 && html`<h2>Consigliati oggi</h2><div class="tasks">${old.map((l) => task(`#/conta/${l.warehouse_id}/${encodeURIComponent(l.location)}`, 'shelf', l.location, `${whName(l.warehouse_id)} · ${plural(l.items, 'articolo', 'articoli')} · ${l.counted ? `contato il ${when(l.counted).slice(0, 8)}` : 'mai contato'}`))}</div>`}`;
  },
  async conta(wh, loc) {
    const k = `${wh}|${loc}`;
    if (page.count?.k !== k) page.count = { k, found: {}, extra: [], rows: await get('stock', { wh, loc }) };
    const c = page.count, left = c.rows.filter((r) => c.found[r.id] == null).length;
    return html`${head(loc, '#/inventario')}<div class="tonebar count"></div><p class="lead">${whName(wh)}. Conta e scrivi quanti ne vedi.</p>
      <div class="list">${c.rows.map((r) => html`<button class="item ${c.found[r.id] != null ? 'done' : ''}" data-do="countRow" data-id="${r.id}"><span><b>${r.code} ${r.size && `· ${r.size}`}</b><small>${[r.pallet && `Bancale ${r.pallet}`, r.state !== 'NUOVO' && STATE[r.state], r.description].filter(Boolean).join(' · ')}</small></span><em>${c.found[r.id] != null ? num(c.found[r.id]) : 'Conta'}</em></button>`)}${c.extra.map((x, i) => html`<div class="item done"><span><b>${x.code} ${x.size && `· ${x.size}`}</b><small>Aggiunto da te</small></span><em>${num(x.found)}</em><button class="iconbtn" data-do="extraDel" data-i="${i}" aria-label="Togli">${ico('trash')}</button></div>`)}</div>
      ${!c.rows.length && !c.extra.length && html`<p class="empty">Qui non risulta niente.</p>`}
      <button class="btn soft" data-do="countExtra">${ico('plus')} C’è anche altro qui</button>
      <div class="dock"><button class="btn big strong" data-do="countSave" ${left ? 'disabled' : ''}>${left ? plural(left, 'articolo da contare', 'articoli da contare') : html`${ico('check')} Ho finito`}</button></div>`;
  },
  async approva() {
    const l = await get('counts');
    return html`${head('Approva inventari', '#/inventario')}${l.length ? l.map((c) => html`<div class="card"><div class="lhead"><span><b>${c.location}</b><small>${c.warehouse} · contato da ${c.user}, ${when(c.created_at)}</small></span></div><table class="table"><thead><tr><th>Articolo</th><th>Prima</th><th>Contati</th><th>Diff.</th></tr></thead><tbody>${c.lines.filter((x) => x.found !== x.expected).map((x) => html`<tr><th>${x.code} ${x.size}</th><td>${num(x.expected)}</td><td>${num(x.found)}</td><td class="${x.found < x.expected ? 'bad' : 'good'}">${x.found > x.expected ? '+' : ''}${num(x.found - x.expected)}</td></tr>`)}</tbody></table><div class="two"><button class="btn soft" data-do="countNo" data-id="${c.id}">Ricontare</button><button class="btn strong" data-do="countYes" data-id="${c.id}">${ico('check')} Va bene</button></div></div>`) : html`<p class="empty">${ico('check')} Niente da approvare.</p>`}`;
  },
  async scorte() {
    const h = await get('home');
    return html`${head('Sta finendo')}${h.low.length ? html`<div class="list">${h.low.map((l) => html`<a class="item" href="#/articolo/${l.article_id}"><span><b>${l.code} ${l.size && `· ${l.size}`}</b><small>${l.warehouse} · minimo ${num(l.min)}</small></span><em class="bad">${num(l.qty)}</em></a>`)}</div>` : html`<p class="empty">Le scorte vanno bene.</p>`}`;
  },

  async altro() {
    const l = [
      can('reports') && ['#/report', 'chart', 'Come sta andando', 'Richieste, mancanze e inventari'], can('reports') && ['#/movimenti', 'clock', 'Storia', 'Chi ha fatto cosa'], can('reports') && ['#/bolle', 'file', 'Bolle ed entrate', 'Con le foto'],
      can('stock.view') && ['#/magazzini', 'shelf', 'Magazzini', 'Cosa c’è su ogni scaffale'], can('stock.view') && ['#/etichette', 'print', 'Etichette QR', 'Per scaffali'], can('import') && ['#/importa', 'file', 'Importa da Excel', 'Articoli SAP e giacenze'],
      can('admin') && ['#/persone', 'users', 'Persone e permessi', 'Chi entra e cosa può fare'], can('admin') && ['#/impostazioni', 'edit', 'Sedi, magazzini e giorni', 'Impostazioni'],
    ].filter(Boolean);
    return html`${head('Altro')}<div class="tasks">${l.map(([a, b, c, d]) => task(a, b, c, d))}${can('stock.view') && html`<button class="task" data-do="xlsStock">${ico('in')}<span><b>Scarica giacenze in Excel</b><small>Aggiornate a questo momento</small></span></button>`}<button class="task" data-do="myPin">${ico('key')}<span><b>Cambia il mio PIN</b><small>${S.user.username}</small></span></button><button class="task" data-do="logout">${ico('exit')}<span><b>Esci</b><small>Per far entrare un’altra persona</small></span></button></div>`;
  },
  async avvisi() {
    const l = await get('notifications'); if (l.some((n) => !n.read)) post('read').then(() => unread(0)).catch(() => {});
    return html`${head('Avvisi')}${l.length ? html`<div class="tasks">${l.map((n) => task(n.link || '#/', 'bell', n.title, `${n.body} · ${when(n.ts)}`, n.read ? '' : 'warm'))}</div>` : html`<p class="empty">Nessun avviso.</p>`}`;
  },
  async magazzini() {
    const l = await get('locations');
    return html`${head('Magazzini', '#/altro')}${S.warehouses.map((w) => { const x = l.filter((p) => p.warehouse_id === w.id && p.items); return html`<h2>${w.name} <small>${pz(x.reduce((n, p) => n + p.qty, 0))}</small></h2>${x.length ? html`<div class="shelves">${x.map((p) => html`<a href="#/posizione/${w.id}/${encodeURIComponent(p.location)}" class="${p.blocked ? 'warn' : ''}"><b>${p.location}</b><small>${num(p.qty)}</small></a>`)}</div>` : html`<p class="empty">Vuoto.</p>`}`; })}`;
  },
  async report(days = '30') {
    const from = days === '0' ? '' : new Date(Date.now() - days * 864e5).toISOString().slice(0, 10), r = await get('report', { from }), pc = (a, b) => (b ? Math.round((a / b) * 100) : 0);
    const acc = r.counts.total ? pc(r.counts.total - r.counts.wrong, r.counts.total) : null;
    const why = [['Il sistema diceva che c’era, ma sullo scaffale no', r.why.not_found, 'Contare quello scaffale'], ['Finito in deposito', r.why.sold_out, 'Riordinare prima'], ['C’era, ma non è stato preparato tutto', r.why.other, '']].filter((x) => x[1]);
    return html`${head('Come sta andando', '#/altro')}<div class="chips">${[['7', '7 giorni'], ['30', '30 giorni'], ['90', '3 mesi'], ['0', 'Sempre']].map(([d, t]) => html`<a class="chip ${d === days ? 'on' : ''}" href="#/report/${d}">${t}</a>`)}</div>
      ${r.lines ? html`<div class="big"><b>${pc(r.full, r.lines)}%</b><span>degli articoli chiesti è stato consegnato per intero (${num(r.full)} su ${num(r.lines)})</span></div><div class="bar" role="img" aria-label="Consegnati ${r.full}, in parte ${r.partial}, niente ${r.none}"><i class="ok" style="flex:${r.full}"></i><i class="part" style="flex:${r.partial}"></i><i class="no" style="flex:${r.none}"></i></div><p class="legend"><span class="ok">Tutto ${num(r.full)}</span><span class="part">In parte ${num(r.partial)}</span><span class="no">Niente ${num(r.none)}</span></p>` : html`<p class="empty">Nessuna richiesta chiusa in questo periodo.</p>`}
      ${why.length > 0 && html`<h2>Perché mancava</h2><div class="list">${why.map(([a, b, c]) => html`<div class="item"><span><b>${a}</b><small>${c}</small></span><em>${num(b)}</em></div>`)}</div>`}
      ${r.why.had > 0 && html`<p class="note warn">${plural(r.why.had, 'volta è stato chiesto', 'volte è stato chiesto')} materiale che in corridoio c’era già in quantità sufficiente.</p>`}
      ${r.top.length > 0 && html`<h2>Manca più spesso</h2><div class="list">${r.top.map((t) => html`<div class="item"><span><b>${t.code} ${t.size && `· ${t.size}`}</b><small>${t.description}</small></span><em>${plural(t.times, 'volta', 'volte')}</em></div>`)}</div>`}
      <h2>Inventario</h2>${acc == null ? html`<p class="empty">Nessuno scaffale contato in questo periodo.</p>` : html`<div class="big"><b>${acc}%</b><span>delle quantità contate era giusto (${plural(r.counts.n, 'scaffale contato', 'scaffali contati')})</span></div>`}
      <h2>Quanta merce c’è</h2><div class="list">${r.stock.map((w) => html`<div class="item"><span><b>${w.warehouse}</b><small>${plural(w.articles, 'articolo', 'articoli')}</small></span><em>${num(w.qty)}</em></div>`)}</div>
      ${r.still.length > 0 && html`<h2>Fermi da oltre 6 mesi</h2><div class="list">${r.still.map((a) => html`<a class="item" href="#/articolo/${a.id}"><span><b>${a.code}</b><small>${a.description}</small></span><em>${num(a.qty)}</em></a>`)}</div>`}`;
  },
  async movimenti(article) {
    const load = async (q) => { const l = await get('movements', { q, article, import: article ? 1 : '' }); const el = $('#moves'); if (el) el.innerHTML = l.length ? html`<div class="list">${l.map((m) => html`<a class="item" href="#/articolo/${m.article_id}"><span><b>${m.code} ${m.size && `· ${m.size}`}</b><small>${MOVE[m.type]} · ${m.warehouse}, ${place(m)}${m.note && m.type !== 'SPOSTAMENTO' ? ` · ${m.note}` : ''}</small><small>${m.user}, ${when(m.ts)}</small></span><em class="${m.qty < 0 ? '' : 'good'}">${m.qty > 0 ? '+' : ''}${num(m.qty)}</em></a>`)}</div>${l.length === 200 && html`<p class="hint">Vedi gli ultimi 200. Per averli tutti scarica l’Excel.</p>`}` : html`<p class="empty">Nessun movimento.</p>`; };
    setTimeout(() => { const i = $('#mq'); if (i) i.oninput = () => { clearTimeout(i.t); i.t = setTimeout(() => load(i.value).catch(fail), 250); }; load('').catch(fail); });
    return html`${head('Storia', article ? `#/articolo/${article}` : '#/altro', html`<button class="btn soft slim" data-do="xlsMoves">Excel</button>`)}${!article && html`<input id="mq" type="search" placeholder="Articolo, persona o scaffale" aria-label="Cerca nella storia">`}<div id="moves"></div>`;
  },
  async bolle() {
    const l = await get('receipts');
    return html`${head('Bolle ed entrate', '#/altro')}${l.length ? html`<div class="cards">${l.map((r) => html`<div class="card"><div class="lhead"><span><b>${r.doc ? `Bolla ${r.doc}` : `Entrata ${r.id}`}</b><small>${[r.supplier, r.user, when(r.created_at)].filter(Boolean).join(' · ')}</small></span><em>${num(r.pieces)}</em></div>${r.photos.length > 0 && html`<div class="photos">${r.photos.map((p) => html`<a href="/api/photo?id=${p}&site=${S.site}" target="_blank" rel="noopener"><img src="/api/photo?id=${p}&site=${S.site}" alt="Foto della bolla" loading="lazy"></a>`)}</div>`}</div>`)}</div>` : html`<p class="empty">Nessuna entrata registrata.</p>`}`;
  },
  async etichette() {
    const l = await get('locations'); page.locs = l;
    return html`${head('Etichette QR', '#/altro')}<p class="lead">Stampale e attaccale agli scaffali: basterà inquadrarle per vedere o contare cosa c’è.</p>${S.warehouses.map((w) => { const n = l.filter((x) => x.warehouse_id === w.id).length; return html`<div class="card"><div class="lhead"><span><b>${w.name}</b><small>${plural(n, 'posizione', 'posizioni')}</small></span></div><div class="two"><button class="btn soft" data-do="labelOne" data-wh="${w.id}">Una sola</button><button class="btn" data-do="labelAll" data-wh="${w.id}" ${n ? '' : 'disabled'}>${ico('print')} Tutte</button></div></div>`; })}`;
  },
  async importa() {
    const done = await get('imports');
    return html`${head('Importa da Excel', '#/altro')}<p class="lead">Si fa una volta sola. Poi le quantità si aggiornano da sole lavorando.</p>
      <div class="tasks"><button class="task" data-do="impArticles">${ico('file')}<span><b>1. Articoli da SAP</b><small>Codici, descrizioni e codici a barre. Puoi rifarlo quando vuoi: non tocca le quantità</small></span></button><button class="task" data-do="impStock">${ico('shelf')}<span><b>2. Giacenze</b><small>Un file alla volta, anche di tipologie diverse, scegliendo il magazzino</small></span></button></div>
      ${done.length > 0 && html`<h2>Già importati</h2><div class="list">${done.map((i) => html`<div class="item"><span><b>${i.name}</b><small>${i.warehouse} · ${i.user}, ${when(i.ts)}</small></span><em>${num(i.rows)}<small> righe</small></em></div>`)}</div>`}`;
  },
  async persone() {
    const l = await get('users'); page.users = l; page.places = await get('places');
    return html`${head('Persone e permessi', '#/altro')}<button class="btn big" data-do="person">${ico('plus')} Aggiungi una persona</button><div class="list">${l.map((u) => html`<button class="item ${u.active ? '' : 'off'}" data-do="person" data-id="${u.id}"><span><b>${u.name}</b><small>${S.labels.roles[u.role]?.label || u.role} · ${u.site_id ? page.places.sites.find((s) => s.id === u.site_id)?.name : 'Tutte le sedi'}${u.active ? '' : ' · disattivato'}</small></span>${ico('edit')}</button>`)}</div>`;
  },
  async impostazioni() {
    const p = await get('places'); page.places = p;
    const D = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
    return html`${head('Impostazioni', '#/altro')}<h2>Giorni delle richieste</h2><div class="chips">${[1, 2, 3, 4, 5, 6].map((d) => html`<button class="chip ${p.days.includes(d) ? 'on' : ''}" data-do="toggleDay" data-d="${d}" aria-pressed="${p.days.includes(d)}">${D[d]}</button>`)}</div>
      ${p.sites.map((s) => html`<h2>${s.name}</h2><div class="list">${p.warehouses.filter((w) => w.site_id === s.id).map((w) => html`<button class="item ${w.active ? '' : 'off'}" data-do="wh" data-id="${w.id}"><span><b>${w.name}</b><small>${w.area === 'DEPOSITO' ? 'Fornisce il materiale' : 'Riceve il materiale'}${w.active ? '' : ' · chiuso'}</small></span>${ico('edit')}</button>`)}</div><button class="btn soft" data-do="whNew" data-site="${s.id}">${ico('plus')} Magazzino in ${s.name}</button>`)}<button class="btn soft" data-do="siteNew">${ico('plus')} Nuova sede</button>`;
  },
};
function placeView(rows, title, sub, target) {
  page.rows = rows;
  return html`${head(title, '#/magazzini')}<p class="lead">${sub} · ${pz(rows.reduce((n, r) => n + r.qty, 0))}</p>
    ${target && can('count.do') && mine().some((w) => w.id === target.warehouse_id) && html`<a class="btn count" href="#/conta/${target.warehouse_id}/${encodeURIComponent(target.location)}">${ico('count')} Conta questo scaffale</a>`}
    ${rows.length ? html`<div class="list">${rows.map((p) => html`<button class="item" data-do="bucket" data-id="${p.id}"><span><b>${p.code} ${p.size && `· ${p.size}`}</b><small>${[p.description, p.pallet && `bancale ${p.pallet}`, p.state !== 'NUOVO' && STATE[p.state]].filter(Boolean).join(' · ')}</small></span><em>${num(p.qty)}</em></button>`)}</div>` : html`<p class="empty">Qui non c’è niente.</p>`}`;
}
async function findList(q) {
  sessionStorage.q = q; const n = (findList.n = (findList.n || 0) + 1), l = await get('search', { q, limit: 60 }), el = $('#found');
  if (!el || n !== findList.n) return;
  el.innerHTML = l.length ? html`<div class="list">${l.map((a) => html`<a class="item" href="#/articolo/${a.id}">${thumb(a)}<span><b>${a.code}</b><small>${a.description}</small><small>${a.sizes.filter((z) => z.deposit + z.own).slice(0, 8).map((z) => `${z.size || 'pz'} ${num(z.deposit + z.own)}`).join('  ')}</small></span><em class="${a.deposit + a.own ? '' : 'bad'}">${num(a.deposit + a.own)}</em></a>`)}</div>` : html`<p class="empty">Nessun articolo trovato.</p>`;
}

/* ================= azioni ================= */
async function inLine(seed) {
  const a = await steps([
    async (o) => { if (seed) { o.p = seed; return false; } o.p = await pickArticle('Cosa è arrivato?', { tone: 'in', create: true }); },
    async (o) => { if (o.p.size != null) { o.size = o.p.size; return false; } o.size = await pickSize(o.p.article, 'Che taglia?', { tone: 'in' }); },
    async (o) => { o.q = await askQty('Quanti pezzi?', { tone: 'in', value: o.p.qty || '', box: o.p.article.box_qty, cartons: true, ok: 'Avanti', hint: html`<b>${o.p.article.code}</b> ${sizeLabel(o.size)}` }); },
    async (o) => { o.to = await askPlace('Dove lo metti?', { tone: 'in', article: o.p.article, size: o.size }); },
  ]);
  return { article_id: a.p.article.id, code: a.p.article.code, size: a.size, qty: a.q.qty, box_qty: a.q.box_qty, state: 'NUOVO', ...a.to };
}
async function reqLine() {
  const a = await steps([
    async (o) => { o.p = await pickArticle('Cosa ti serve?'); },
    async (o) => { if (o.p.size != null) { o.size = o.p.size; return false; } o.size = await pickSize(o.p.article, 'Che taglia?', { info: (z) => (z.free ? `${num(z.free)} liberi` : 'finito') }); },
    async (o) => {
      const z = o.p.article.sizes.find((x) => x.size === o.size) || { free: 0, own: 0 };
      const where = o.p.article.places.filter((p) => p.warehouse_id === page.wh.id && p.size === o.size).map((p) => p.location);
      if (z.own > 0 && !(await confirmBox(`Ne hai già ${num(z.own)}`, html`Sono in ${page.wh.name}, posizione <b>${where.slice(0, 4).join(', ')}</b>. Ti servono lo stesso?`, 'Sì, chiedine altri', 'base', 'No, uso quelli'))) throw CANCEL_ALL;
      o.z = z; o.q = await askQty('Quanti te ne servono?', { box: o.p.article.box_qty, cartons: true, ok: 'Aggiungi', hint: html`<b>${o.p.article.code}</b> ${sizeLabel(o.size)} · ${z.free ? html`<b class="good">${num(z.free)} disponibili</b>` : html`<b class="bad">adesso non c’è</b>`}` });
      if (z.free > 0 && o.q.qty > z.free) o.q.qty = await choose(`Ce ne sono solo ${num(z.free)}`, [{ label: `Prendi quelli: ${num(z.free)}`, value: z.free, icon: 'check', tone: 'strong' }, { label: `Chiedi tutti: ${num(o.q.qty)}`, sub: 'Ti avviso quando arriva il resto', value: o.q.qty, icon: 'clock' }]);
    },
  ]);
  return { article_id: a.p.article.id, code: a.p.article.code, size: a.size, qty: a.q.qty, box_qty: a.q.box_qty };
}
const CANCEL_ALL = new Error('annulla');
const saveIn = () => store.set(draftKey('in'), page.draft);
const saveReq = () => store.set(draftKey('req'), page.draft);
const byId = (l, id) => l.find((x) => x.id === Number(id));
const addReq = (l) => { const same = page.draft.lines.find((x) => x.article_id === l.article_id && x.size === l.size); if (same) same.qty += l.qty; else page.draft.lines.push(l); saveReq(); return render(); };

const acts = {
  scan: () => doScan(),
  async op(d) {
    const seed = d.article ? { article: page.article, size: null, qty: 0 } : null;
    if (d.k === 'in') { if (seed) { const l = await inLine(seed), dr = store.get(draftKey('in'), { lines: [], doc: '', supplier: '' }); dr.lines.push(l); store.set(draftKey('in'), dr); } return go('#/entrata'); }
    if (d.k === 'out') return doOut(seed);
    if (d.k === 'move') return doMove(seed);
    return go('#/inventario');
  },
  async bucket(d) {
    const p = byId(page.article?.places || page.rows, d.id) || byId(page.rows || [], d.id);
    const own = mine().some((w) => w.id === p.warehouse_id), o = [own && can('stock.out') && { label: 'Preleva', value: 'out', icon: 'out', tone: 'out' }, own && can('stock.move') && { label: 'Sposta', value: 'move', icon: 'move', tone: 'move' }, own && can('count.do') && { label: 'Conta questo scaffale', value: 'count', icon: 'count', tone: 'count' }, !page.article && { label: 'Vedi articolo', value: 'see', icon: 'box' }].filter(Boolean);
    const k = await choose(`${p.location}: ${pz(p.qty)}`, o), article = page.article || await get('article', { id: p.article_id }), s = { article, size: p.size, bucket: p };
    if (k === 'out') return doOut(s); if (k === 'move') return doMove(s); if (k === 'count') return doCount(p); return go(`#/articolo/${p.article_id}`);
  },
  async editArticle() { await articleForm(page.article); toast('Salvato'); render(); },
  async photo() { const p = await takePhoto(); if (p) { await post('article', { ...page.article, photo: p }); toast('Foto salvata'); render(); } },
  async addCode() { const code = await camera(), a = page.article, s = await pickSize(a, 'Di che taglia è questo codice?'), q = await askQty('Quanti pezzi in ogni confezione?', { value: 1, ok: 'Collega' }); await post('barcode', { code, article_id: a.id, size: s, qty: q.qty }); toast('Codice collegato'); render(); },
  async minimum() {
    const a = page.article, w = mine().length > 1 ? await choose('In quale magazzino?', mine().map((x) => ({ label: x.name, value: x, icon: 'shelf' }))) : mine()[0], s = await pickSize(a), old = a.minimums.find((m) => m.warehouse_id === w.id && m.size === s);
    const q = await askQty('Avvisami quando sono meno di…', { value: old?.qty ?? '', zero: true, hint: 'Metti 0 per togliere l’avviso.', ok: 'Salva' });
    await post('minimum', { warehouse_id: w.id, article_id: a.id, size: s, qty: q.qty }); toast('Avviso salvato'); render();
  },
  async artLabel() { const a = page.article, s = await pickSize(a), q = await askQty('Quanti pezzi nel cartone?', { value: a.box_qty || '', zero: true, ok: 'Stampa' }); await printLabels([{ code: `SM:A:${encodeURIComponent(a.code)}:${encodeURIComponent(s)}:${q.qty}`, title: a.code, sub: [sizeLabel(s), q.qty ? pz(q.qty) : '', a.description].filter(Boolean).join(' · ') }]); },

  // entrata
  async inAdd() { page.draft.lines.push(await inLine()); saveIn(); await render(); },
  inDel(d) { page.draft.lines.splice(d.i, 1); saveIn(); render(); },
  async inFix(d) { const l = page.draft.lines[d.i], a = l.article_id ? await get('article', { id: l.article_id }) : null; const n = await inLine(a ? { article: a, size: l.size || null, qty: l.qty } : null); page.draft.lines[d.i] = n; saveIn(); render(); },
  async inPhoto() { if (page.photos.length >= 6) throw new Error('Bastano 6 foto.'); const p = await takePhoto(); if (p) { page.photos.push(p); render(); } },
  inPhotoDel(d) { page.photos.splice(d.i, 1); render(); },
  async inRead() {
    if (!page.photos.length) { const p = await takePhoto(); if (!p) return; page.photos.push(p); await render(); }
    toast('Leggo la bolla, ci vuole qualche secondo…');
    const r = await post('read-photo', { photos: page.photos.slice(0, 4) }), d = page.draft;
    if (!r.lines.length) throw new Error('Nella foto non trovo articoli. Riprova più da vicino.');
    d.doc ||= r.document_number; d.supplier ||= r.supplier;
    d.lines.push(...r.lines.map((l) => ({ article_id: l.article?.id, code: l.article?.code || l.code || l.description, size: l.size, qty: Math.max(0, l.quantity), state: 'NUOVO', location: '' })));
    saveIn(); await render(); toast(`Letti ${plural(r.lines.length, 'articolo', 'articoli')}: controlla e completa.`);
  },
  async inSave() {
    const d = page.draft; if (d.lines.some((l) => !l.article_id || !l.qty || !l.location)) throw new Error('Completa prima gli articoli segnati “Completa”.');
    const r = await post('in', { ...d, photos: page.photos }); store.set(draftKey('in'), null); page.photos = []; toast(`Entrata registrata: ${pz(r.pieces)}`); go('#/');
  },

  // richieste
  reqDate(d) { page.draft.date = d.d; saveReq(); render(); },
  async reqAdd() { try { await addReq(await reqLine()); } catch (e) { if (e !== CANCEL_ALL) throw e; } },
  reqSug(d) { const s = page.sug[d.i]; return addReq({ article_id: s.article_id, code: s.code, size: s.size, qty: Math.min(s.qty, s.free) }); },
  async reqQty(d) { const l = page.draft.lines[d.i]; l.qty = (await askQty('Quanti te ne servono?', { value: l.qty })).qty; saveReq(); render(); },
  reqDel(d) { page.draft.lines.splice(d.i, 1); saveReq(); render(); },
  async reqSend() { const d = page.draft, r = await post('request', { warehouse_id: page.wh.id, for_date: d.date, lines: d.lines }); store.set(draftKey('req'), null); toast('Richiesta inviata'); go(`#/richiesta/${r.id}`); },
  async pick(d) {
    const l = byId(page.req.lines, d.line), p = byId(l.places, d.stock), max = Math.min(l.reserved - l.prepared, p.qty);
    const q = await askQty('Quanti ne prendi?', { tone: 'out', value: max, max, box: l.box_qty, cartons: true, ok: 'Preso', hint: html`<b>${l.code}</b> ${sizeLabel(l.size)} da ${place(p)}` });
    await post('pick', { id: page.req.id, line_id: l.id, stock_id: p.id, qty: q.qty }); await render();
  },
  async nope(d) { const l = byId(page.req.lines, d.line), p = byId(l.places, d.stock); if (await confirmBox('Non c’è sullo scaffale?', html`Segno <b>${p.location}</b> come posizione da contare e cerco altrove.`, 'Sì, non c’è')) { await post('not-found', { id: page.req.id, line_id: l.id, stock_id: p.id }); await render(); } },
  async unpick(d) { await post('unpick', { id: page.req.id, line_id: Number(d.line) }); await render(); },
  async readyReq(d) { if (Number(d.missing) && !(await confirmBox('Manca qualcosa', `${plural(Number(d.missing), 'articolo non è completo', 'articoli non sono completi')}. ${page.req.user} riceverà un avviso quando arriva il resto.`, 'Sì, chiudi così'))) return; const r = await post('ready', { id: page.req.id }); toast(r.any ? `Fatto: ho avvisato ${page.req.user}` : `Ho avvisato ${page.req.user} che non c’è niente`); go('#/'); },
  async cancelReq() { if (await confirmBox('Annullare la richiesta?', 'La merce già preparata torna ai suoi scaffali.', 'Sì, annulla', 'out')) { await post('cancel', { id: page.req.id }); toast('Richiesta annullata'); go('#/richieste'); } },
  async takeQty(d) { const l = byId(page.req.lines, d.line), t = page.take.lines[l.id]; t.qty = (await askQty('Quanti ne hai ricevuti?', { value: t.qty, max: l.prepared, zero: true })).qty; render(); },
  async takePlace(d) { const p = await askPlace('Dove lo metti?', { warehouses: S.warehouses.filter((w) => w.id === page.req.warehouse_id) }); page.take.lines[d.line].location = p.location; for (const t of Object.values(page.take.lines)) t.location ||= p.location; render(); },
  async takeAll() { const l = Object.entries(page.take.lines); if (l.some(([, t]) => t.qty && !t.location)) throw new Error('Scegli dove metti ogni articolo.'); await post('receive', { id: page.req.id, lines: l.map(([id, t]) => ({ line_id: Number(id), ...t })) }); toast('Fatto. Il corridoio è aggiornato'); go('#/'); },
  async stopWait(d) { await post('stop-waiting', { id: Number(d.id) }); render(); },

  // inventario
  countAny: () => doCount(),
  async countRow(d) { const r = byId(page.count.rows, d.id), q = await askQty('Quanti ne vedi?', { tone: 'count', zero: true, value: page.count.found[r.id] ?? '', cartons: true, hint: html`<b>${r.code}</b> ${sizeLabel(r.size)}${r.pallet && ` · bancale ${r.pallet}`}` }); page.count.found[r.id] = q.qty; render(); },
  async countExtra() {
    const a = await steps([async (o) => { o.p = await pickArticle('Cosa hai trovato?', { tone: 'count' }); }, async (o) => { if (o.p.size != null) { o.size = o.p.size; return false; } o.size = await pickSize(o.p.article, 'Che taglia?', { tone: 'count' }); }, async (o) => { o.q = await askQty('Quanti ne vedi?', { tone: 'count' }); }]), c = page.count;
    const same = c.rows.find((r) => r.article_id === a.p.article.id && r.size === a.size && r.state === 'NUOVO' && !r.pallet);
    if (same) { c.found[same.id] = a.q.qty; toast('Era già in lista: ho aggiornato quello.'); } else c.extra.push({ article_id: a.p.article.id, code: a.p.article.code, size: a.size, found: a.q.qty });
    render();
  },
  extraDel(d) { page.count.extra.splice(d.i, 1); render(); },
  async countSave() {
    const c = page.count, [wh, ...loc] = c.k.split('|');
    try {
      const r = await post('count', { warehouse_id: Number(wh), location: loc.join('|'), lines: [...c.rows.map((x) => ({ stock_id: x.id, found: c.found[x.id] })), ...c.extra] });
      page.count = null; toast(!r.wrong ? 'Perfetto, tutto giusto!' : r.applied ? `Corrette ${plural(r.wrong, 'quantità', 'quantità')}` : 'Inviato alla responsabile per l’approvazione'); go('#/inventario');
    } catch (e) { if (e.known && /cambiata|Mancano/.test(e.message)) { page.count = null; await render(); } throw e; }
  },
  async countYes(d) { await post('count-approve', { id: Number(d.id) }); toast('Approvato'); render(); },
  async countNo(d) { await post('count-reject', { id: Number(d.id) }); toast('Chiesto un nuovo conteggio'); render(); },

  // altro
  async xlsStock() { const { exportStock } = await import('./excel.js'); await exportStock(await get('stock'), today()); toast('Excel scaricato'); },
  async xlsMoves() { const { exportMoves } = await import('./excel.js'); await exportMoves(await get('movements', { limit: 50000, q: $('#mq')?.value, article: location.hash.split('/')[2] }), today()); },
  async labelOne(d) { const loc = await askText('Nome dello scaffale', { ok: 'Stampa', hint: 'Es. R9 oppure FILA 3' }); await printLabels([locLabel(d.wh, loc.toUpperCase())]); },
  labelAll: (d) => printLabels(page.locs.filter((l) => l.warehouse_id === Number(d.wh)).map((l) => locLabel(d.wh, l.location))),
  impArticles: () => importFlow('articles'), impStock: () => importFlow('stock'),
  async site() { net.site = await choose('Quale sede?', S.sites.map((s) => ({ label: s.name, value: s.id, icon: 'pin' }))); store.set('sm:site', net.site); page = {}; await start(); },
  myPin: () => changePin(),
  async logout() { await post('logout'); closeAll(); S = null; events?.close(); start(); },
  person: (d) => personForm(byId(page.users, d.id)),
  async toggleDay(d) { const n = Number(d.d), l = page.places.days; await post('days', { days: l.includes(n) ? l.filter((x) => x !== n) : [...l, n] }); render(); },
  async siteNew() { await post('site', { name: await askText('Nome della sede', { ok: 'Crea' }) }); await reload(); },
  async whNew(d) { const name = await askText('Nome del magazzino'), area = await choose('Cosa fa questo magazzino?', [{ label: 'Fornisce il materiale', sub: 'Come la tessitura', value: 'DEPOSITO', icon: 'shelf' }, { label: 'Riceve il materiale', sub: 'Come le file del corridoio', value: 'REPARTO', icon: 'truck' }]); await post('warehouse', { site_id: Number(d.site), name, area }); await reload(); },
  async wh(d) { const w = byId(page.places.warehouses, d.id), k = await choose(w.name, [{ label: 'Cambia nome', value: 'n', icon: 'edit' }, w.active ? { label: 'Chiudi magazzino', sub: 'Solo se è vuoto', value: 'c', icon: 'x' } : { label: 'Riapri', value: 'o', icon: 'check' }]); await post('warehouse', { id: w.id, site_id: w.site_id, name: k === 'n' ? await askText('Nuovo nome', { value: w.name, ok: 'Salva' }) : w.name, active: k === 'n' ? !!w.active : k === 'o' }); await reload(); },
};
async function reload() { S = await get('boot'); await render(); }

/* ---------- etichette ---------- */
const locLabel = (wh, loc) => ({ code: `SM:L:${wh}:${encodeURIComponent(loc)}`, title: loc, sub: whName(wh) });
async function printLabels(list) {
  await script('/vendor/qrcode.js');
  $('#print').innerHTML = html`${list.map((l) => { const q = window.qrcode(0, 'M'); q.addData(l.code); q.make(); return html`<div class="qr">${raw(q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }))}<b>${l.title}</b><small>${l.sub}</small></div>`; })}`;
  window.print();
}

/* ---------- importazione ---------- */
async function importFlow(kind) {
  const file = await new Promise((r) => { const i = document.createElement('input'); i.type = 'file'; i.id = 'filepick'; i.accept = '.xlsx,.xls,.xlsm,.csv,.txt'; i.hidden = true; i.onchange = () => { r(i.files[0]); i.remove(); }; i.oncancel = () => { r(null); i.remove(); }; document.body.append(i); i.click(); });
  if (!file) return;
  const X = await import('./excel.js'); document.body.classList.add('busy');
  let f; try { f = await X.openFile(file); } finally { document.body.classList.remove('busy'); }
  const fields = kind === 'articles' ? ['code', 'description', 'category', 'barcode', 'size', 'box_qty'] : ['code', 'description', 'size', 'location', 'shelf', 'pallet', 'state', 'qty', 'category'];
  let wh = 0, replace = false, category = '';
  if (kind === 'stock') {
    if (!mine().length) throw new Error('Non hai un magazzino assegnato.');
    wh = await choose('Di quale magazzino è questo file?', mine().map((w) => ({ label: w.name, value: w.id, icon: 'shelf' })));
    const has = (await get('locations', { wh })).some((l) => l.qty);
    if (has) replace = await choose(`In ${whName(wh)} c’è già della merce`, [{ label: 'Aggiungi questo file', sub: 'È un’altra tipologia di merce', value: false, icon: 'plus' }, { label: 'Sostituisci tutto', sub: 'Vale solo quello che c’è in questo file', value: true, icon: 'warn', tone: 'out' }]);
  }
  const ok = await sheet({
    title: 'Controlla prima di importare',
    body: html`<div id="imp"></div>`,
    setup(el, close, s) {
      let res;
      const draw = () => {
        res = X.extract(f.sheet, kind); const c = X.columns(f.sheet), m = f.sheet.map, wide = m.states.length || m.sizes.length, pieces = res.good.reduce((n, r) => n + (r.qty || 0), 0);
        const noQty = kind === 'stock' && !wide && m.qty < 0, ready = m.code >= 0 && res.good.length && !noQty;
        $('#imp', el).innerHTML = html`<p class="lead"><b>${f.name}</b></p>
          ${f.sheets.length > 1 && html`<label class="field"><span>Foglio</span><select data-k="sheet">${f.sheets.map((x, i) => html`<option value="${i}" ${x === f.sheet ? 'selected' : ''}>${x.name}</option>`)}</select></label>`}
          <div class="big"><b>${num(kind === 'stock' ? pieces : new Set(res.good.map((r) => r.code)).size)}</b><span>${kind === 'stock' ? `pezzi in ${num(res.good.filter((r) => r.qty).length)} posizioni, da importare in ${whName(wh)}` : 'articoli trovati'}</span></div>
          ${m.code < 0 && html`<p class="note bad">Non trovo la colonna del codice articolo: scegliila qui sotto.</p>`}${noQty && html`<p class="note bad">Non trovo le quantità: scegli la colonna qui sotto.</p>`}
          ${res.bad.length > 0 && html`<p class="note bad"><b>${plural(res.bad.length, 'valore non si capisce e verrà saltato', 'valori non si capiscono e verranno saltati')}:</b> ${res.bad.slice(0, 5).map((b) => `riga ${b.row} (${b.code}), ${b.why}`).join('; ')}${res.bad.length > 5 ? '…' : ''}</p>`}
          ${res.good.length > 0 && html`<div class="scroll"><table class="table"><thead><tr><th>Articolo</th><th>Taglia</th>${kind === 'stock' ? html`<th>Dove</th><th>Pezzi</th>` : html`<th>Descrizione</th>`}</tr></thead><tbody>${(res.good.filter((r) => r.qty).length ? res.good.filter((r) => r.qty) : res.good).slice(0, 5).map((r) => html`<tr><th>${r.code}</th><td>${r.size || '–'}</td>${kind === 'stock' ? html`<td>${r.location || 'Da sistemare'}${r.pallet && ` · ${r.pallet}`}</td><td>${num(r.qty)}</td>` : html`<td>${r.description}</td>`}</tr>`)}</tbody></table></div>`}
          ${kind === 'stock' && html`<label class="field"><span>Tipologia di questo file (se manca nel foglio)</span><input data-k="category" value="${category}" placeholder="Es. Calzature"></label>`}
          <details ${ready ? '' : 'open'}><summary>Colonne riconosciute</summary>${wide > 0 && html`<p class="hint">Quantità lette dalle colonne: ${[...m.states, ...m.sizes].map(([, n]) => n).join(', ')}</p>`}${fields.filter((k) => !(k === 'qty' && wide)).map((k) => html`<label class="field"><span>${X.FIELDS[k].label}</span><select data-k="${k}"><option value="-1">Non c’è</option>${c.map((n, i) => html`<option value="${i}" ${m[k] === i ? 'selected' : ''}>${n}</option>`)}</select></label>`)}</details>
          <button class="btn big strong" data-do="ok" ${ready ? '' : 'disabled'}>${ico('check')} ${replace ? 'Sostituisci e importa' : 'Importa'}</button>`;
      };
      el.onchange = (e) => { const k = e.target.dataset.k; if (!k) return; if (k === 'category') { category = e.target.value; return; } if (k === 'sheet') f.sheet = f.sheets[e.target.value]; else f.sheet.map[k] = Number(e.target.value); draw(); };
      s.acts.ok = () => close(res); draw();
    },
  });
  if (kind === 'articles') {
    let n = 0; const all = ok.good;
    for (let i = 0; i < all.length; i += 4000) { n += (await post('import-articles', { rows: all.slice(i, i + 4000) })).articles; toast(`Importo… ${num(Math.min(all.length, i + 4000))} di ${num(all.length)}`); }
    toast(`Importati ${plural(new Set(all.map((r) => r.code)).size, 'articolo', 'articoli')}`);
  } else { const r = await post('import-stock', { warehouse_id: wh, replace, category, name: f.name, hash: f.hash, rows: ok.good }); toast(`Importati ${pz(r.pieces)} in ${whName(wh)}`); }
  render();
}

/* ---------- persone ---------- */
async function personForm(u) {
  const { sites, warehouses } = page.places, roles = S.labels.roles;
  const role = await choose(u ? `Che ruolo ha ${u.name}?` : 'Che ruolo ha?', Object.entries(roles).map(([k, r]) => ({ label: r.label, sub: r.hint, value: k, icon: 'users', right: u?.role === k ? '✓' : null })));
  const caps = u?.role === role ? u.caps : roles[role].caps, site = u ? u.site_id : S.site;
  await sheet({
    title: u ? u.name : 'Nuova persona',
    body: html`<form><label class="field"><span>Nome</span><input name="name" value="${u?.name}" required autocomplete="off"></label><label class="field"><span>Nome per entrare (senza spazi)</span><input name="username" value="${u?.username}" required autocapitalize="none" autocomplete="off"></label>
      <label class="field"><span>${u ? 'Nuovo PIN (lascia vuoto per non cambiarlo)' : 'PIN provvisorio di 6 numeri'}</span><input name="pin" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" ${u ? '' : 'required'} autocomplete="off"></label><p class="hint">Al primo accesso ne sceglierà uno personale.</p>
      <label class="field"><span>Sede</span><select name="site"><option value="">Tutte le sedi</option>${sites.map((s) => html`<option value="${s.id}" ${s.id === site ? 'selected' : ''}>${s.name}</option>`)}</select></label>
      <fieldset><legend>In quali magazzini può lavorare?</legend><div id="whs"></div><p class="hint">Se non ne scegli nessuno, può lavorare in tutti. Vedere le giacenze è sempre possibile.</p></fieldset>
      <details><summary>Cosa può fare</summary>${Object.entries(S.labels.caps).map(([k, t]) => html`<label class="check"><input type="checkbox" name="cap" value="${k}" ${caps.includes(k) ? 'checked' : ''}> ${t}</label>`)}</details>
      ${u && html`<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Può entrare nell’app</label>`}<button class="btn big">Salva</button></form>`,
    setup(el, close) {
      const f = $('form', el), draw = () => { $('#whs', el).innerHTML = html`${warehouses.filter((w) => w.active && (!f.site.value || w.site_id === Number(f.site.value))).map((w) => html`<label class="check"><input type="checkbox" name="wh" value="${w.id}" ${u?.warehouse_ids?.includes(w.id) || (!u && role === 'RICHIEDENTE' && w.area === 'REPARTO') || (!u && ['RESPONSABILE', 'MAGAZZINIERE'].includes(role) && w.area === 'DEPOSITO') ? 'checked' : ''}> ${w.name}</label>`)}`; };
      f.site.onchange = draw; draw();
      f.onsubmit = (e) => { e.preventDefault(); const on = (n) => [...f.querySelectorAll(`[name=${n}]:checked`)].map((x) => x.value), w = on('wh').map(Number); guard(async () => { await post('user', { id: u?.id, name: f.name.value, username: f.username.value, pin: f.pin.value, role, caps: on('cap'), site_id: f.site.value ? Number(f.site.value) : null, warehouse_ids: w.length ? w : null, active: u ? f.active.checked : true }); close(); toast('Salvato'); await reload(); }); };
    },
  });
}
async function changePin(first) {
  await sheet({
    title: first ? 'Scegli il tuo PIN' : 'Cambia PIN',
    body: html`<form>${first && html`<p class="lead">Sei numeri che sai solo tu.</p>`}${['old', 'pin', 'again'].map((n, i) => html`<label class="field"><span>${['PIN attuale', 'PIN nuovo', 'Ripeti il PIN nuovo'][i]}</span><input name="${n}" type="password" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required autocomplete="${i ? 'new-password' : 'current-password'}"></label>`)}<button class="btn big">Salva</button></form>`,
    setup: (el, close) => { const f = $('form', el); f.old.focus(); f.onsubmit = (e) => { e.preventDefault(); guard(async () => { if (f.pin.value !== f.again.value) throw new Error('I due PIN nuovi non sono uguali.'); await post('pin', { old: f.old.value, pin: f.pin.value }); close(); toast('PIN cambiato'); }); }; },
  });
}

/* ================= motore ================= */
let page = {}, events, dirty = false, seq = 0;
const fail = (e) => { if (e === CANCEL) return; console.warn(e); toast(e.message || 'Qualcosa non ha funzionato.', true); };
const guard = async (fn) => { try { return await fn(); } catch (e) { fail(e); } };
const unread = (n) => document.querySelectorAll('.bellcount').forEach((b) => { b.textContent = n || ''; b.hidden = !n; });

async function render() {
  if (!S?.user) return;
  const [name, ...args] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent), n = ++seq, key = location.hash;
  if (page.key !== key) page = { key, photos: name === 'entrata' ? page.photos : undefined };
  const same = $('#view')?.dataset.key === key;
  let body;
  try { body = await (views[name] || views[''])(...args); } catch (e) { if (n !== seq || !S?.user) return; body = html`${head('Attenzione')}<p class="empty">${e.message}</p><button class="btn" data-do="retry">Riprova</button>`; }
  if (n !== seq || !S?.user) return;
  dirty = false;
  const v = $('#view'), y = scrollY;
  v.innerHTML = body; v.dataset.key = key; scrollTo(0, same ? y : 0);
  document.querySelectorAll('.nav a').forEach((a) => a.toggleAttribute('aria-current', a.getAttribute('href') === `#/${name}`));
}
acts.retry = () => render();

function shell() {
  const link = (h, i, t) => html`<a href="${h}">${ico(i)}<span>${t}</span></a>`;
  app.innerHTML = html`<div class="shell"><nav class="nav" aria-label="Menu"><div class="brand"><img src="/icon.svg" alt=""><b>KERF HUB</b></div>${link('#/', 'home', 'Casa')}${can('stock.view') && link('#/cerca', 'search', 'Cerca')}${can('stock.view') && html`<button class="scanfab" data-do="scan">${ico('scan')}<span>Scansiona</span></button>`}${link('#/richieste', 'list', 'Richieste')}${link('#/altro', 'more', 'Altro')}</nav><a class="bell" href="#/avvisi" aria-label="Avvisi">${ico('bell')}<i class="bellcount" hidden></i></a><main id="view" tabindex="-1"></main></div>`;
}
function loginView(setup) {
  const last = store.get('sm:people', []);
  app.innerHTML = html`<main class="login"><img src="/icon.svg" alt=""><h1>KERF HUB</h1><p class="studio">KERFWORKS STUDIO</p>
    ${setup ? html`<p class="lead">Primo avvio: crea il tuo accesso da amministratore.</p><form><label class="field"><span>Codice di attivazione</span><input name="code" required autocomplete="off"></label><label class="field"><span>Il tuo nome</span><input name="name" required autocomplete="off"></label><label class="field"><span>Nome per entrare (senza spazi)</span><input name="username" required autocapitalize="none" autocomplete="username"></label><label class="field"><span>Sede</span><input name="site" value="Teramo" required></label><label class="field"><span>Scegli un PIN di 6 numeri</span><input name="pin" type="password" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required autocomplete="new-password"></label><button class="btn big">Attiva</button></form>`
    : html`<form>${last.length > 0 && html`<div class="people">${last.map((p) => html`<button type="button" data-do="who" data-u="${p.u}"><i>${p.n[0]}</i>${p.n}</button>`)}</div>`}<label class="field" id="ulabel"><span>Nome</span><input name="username" required autocapitalize="none" autocomplete="username"></label><label class="field"><span>PIN</span><input name="pin" class="pin" type="password" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required autocomplete="current-password"></label><button class="btn big">Entra</button></form>`}</main>`;
  const f = $('form', app);
  f.onsubmit = (e) => { e.preventDefault(); guard(async () => { await post(setup ? 'setup' : 'login', Object.fromEntries(new FormData(f))); await start(); }); };
  if (!setup) f.pin.oninput = () => { if (f.pin.value.length === 6 && f.username.value) f.requestSubmit(); };
}
acts.who = (d, b) => { const f = $('form', app); f.username.value = d.u; app.querySelectorAll('.people button').forEach((x) => x.classList.toggle('on', x === b)); f.pin.focus(); };

async function start() {
  net.site = store.get('sm:site', 0);
  let b;
  try { b = await get('boot'); } catch (e) { app.innerHTML = html`<main class="login"><p class="lead">${e.message}</p><button class="btn big" data-do="again">Riprova</button></main>`; return; }
  if (!b.user) { S = null; events?.close(); return loginView(b.setup); }
  S = b; net.site = b.site; page = {};
  store.set('sm:people', [{ u: b.user.username, n: b.user.name }, ...store.get('sm:people', []).filter((p) => p.u !== b.user.username)].slice(0, 4));
  if (b.user.must_change) { app.innerHTML = ''; try { await changePin(true); } catch { await post('logout').catch(() => {}); } return start(); }
  shell(); listen(); await render();
}
acts.again = () => start();
net.onLogout = () => { if (S) { S = null; closeAll(); start(); } };

function listen() {
  events?.close(); events = new EventSource(`/api/events?site=${S.site}`);
  let t; events.onmessage = () => { dirty = true; clearTimeout(t); t = setTimeout(refresh, 400); };
}
/** Se cambia qualcosa si aggiorna da solo, ma mai mentre una persona sta scrivendo o scegliendo. */
const refresh = () => { if (!dirty || !S || document.hidden || topSheet() || document.body.classList.contains('busy') || /INPUT|SELECT/.test(document.activeElement?.tagName)) return; if (location.hash.startsWith('#/conta/')) return; render(); };
setInterval(refresh, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S) { dirty = true; refresh(); } });

const working = new WeakSet();
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-do]'); if (!b || b.disabled || working.has(b)) return;
  const top = topSheet(); if (top && !top.el.contains(b)) return;
  const fn = (top?.acts || {})[b.dataset.do] || acts[b.dataset.do]; if (!fn) return;
  working.add(b); try { await guard(() => fn(b.dataset, b)); } finally { working.delete(b); }
});
document.addEventListener('input', (e) => { const k = e.target.dataset.draft; if (k && page.draft) { page.draft[k] = e.target.value; saveIn(); } });
addEventListener('hashchange', () => { closeAll(); render(); });
listenGun((c) => S && guard(async () => {
  // In preparazione la pistola seleziona direttamente la riga giusta.
  if (page.req && ['INVIATA', 'IN_PREPARAZIONE'].includes(page.req.status) && can('request.prepare')) {
    const r = await get('scan', { code: c }), l = r.type === 'article' && page.req.lines.find((x) => x.article_id === r.article.id && (!r.size || x.size === r.size) && x.prepared < x.qty && x.reserved > x.prepared && x.places.length);
    if (l) return acts.pick({ line: l.id, stock: l.places[0].id });
    if (r.type === 'article') { toast('Questo articolo non serve per questa richiesta.', true); return; }
  }
  await doScan(c);
}));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
start();
