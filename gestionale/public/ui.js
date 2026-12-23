// Mattoni dell'interfaccia: testo sicuro, icone, chiamate al server, schermate a comparsa.
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const out = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(out).join('') : v === false || v == null ? '' : esc(v));
export const html = (s, ...v) => new Raw(s.reduce((a, x, i) => a + out(v[i - 1]) + x));
export const raw = (s) => new Raw(s);
export const $ = (q, el = document) => el.querySelector(q);
export const num = (n) => Number(n || 0).toLocaleString('it-IT', { useGrouping: 'always' });
export const pz = (n) => `${num(n)} ${Number(n) === 1 ? 'pezzo' : 'pezzi'}`;
export const plural = (n, one, many) => `${num(n)} ${Number(n) === 1 ? one : many}`;
export const day = (s) => new Date(`${s}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
export const dayShort = (s) => new Date(`${s}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' });
export const when = (s) => new Date(s).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
export const size = (s) => (s ? `Taglia ${s}` : 'Senza taglia');

const P = {
  home: 'M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6', search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16.5 16.5L21 21', scan: 'M3 8V4h4M17 4h4v4M21 16v4h-4M7 20H3v-4M7 8v8M10.5 8v8M14 8v8M17 8v8',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', more: 'M4 6h16M4 12h16M4 18h16', in: 'M12 3v12M7 10l5 5 5-5M4 20h16', out: 'M12 15V3M7 8l5-5 5 5M4 20h16', move: 'M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4',
  count: 'M9 4h6v3H9zM9 5H5v16h14V5h-4M9 13l2 2 4-4', bell: 'M6 10a6 6 0 1112 0c0 5 2 6 2 7H4c0-1 2-2 2-7M10 20a2 2 0 004 0', back: 'M15 5l-7 7 7 7', plus: 'M12 5v14M5 12h14', check: 'M5 13l4 4L19 7', x: 'M6 6l12 12M18 6L6 18',
  cam: 'M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.5 3.5 0 100 7 3.5 3.5 0 000-7z', pin: 'M12 21s7-6.5 7-12a7 7 0 10-14 0c0 5.500 7 12 7 12zM12 6.500a2.500 2.500 0 100 5 2.500 2.500 0 000-5z', chart: 'M5 20V11M12 20V4M19 20v-6', file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  users: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c0-4 3-7 7-7s7 3 7 7M16 3a4 4 0 010 8M18 14c2.500 1 4 3.500 4 7', tag: 'M4 4h8l8 8-8 8-8-8zM8 8h.01', box: 'M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8', warn: 'M12 4l9 16H3zM12 10v4M12 17h.01', clock: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2', exit: 'M10 4H4v16h6M9 12h12M17 8l4 4-4 4', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', key: 'M8 11a4 4 0 100 8 4 4 0 000-8zM11 12l9-9M17 6l3 3', shelf: 'M4 3v18M20 3v18M4 9h16M4 17h16M8 5h4v4H8zM12 12h5v5h-5z', truck: 'M2 6h12v11H2zM14 10h4l4 4v3h-8M6 17a2 2 0 100 4 2 2 0 000-4zM17 17a2 2 0 100 4 2 2 0 000-4z', edit: 'M4 20l1-5L16 4l4 4L9 19zM13 7l4 4', print: 'M7 9V3h10v6M7 17H3V9h18v8h-4M7 14h10v7H7z',
};
export const ico = (n) => raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n]}"/></svg>`);

let toastTimer, toastAt = 0;
export function toast(msg, bad = false) {
  const t = $('#toast'); toastAt = Date.now(); t.textContent = msg; t.className = `on${bad ? ' bad' : ''}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, bad ? 6000 : 3200);
}

/* ---------- server ---------- */
export const net = { site: 0, onLogout() {} };
async function call(path, opt) {
  const r = await fetch(`/api/${path}`, { ...opt, headers: { 'x-site': net.site, ...opt?.headers } });
  const data = await r.json().catch(() => ({ error: 'Il server non risponde. Riprova tra poco.' }));
  if (!r.ok) {
    if (r.status === 401 && path !== 'login') net.onLogout();
    throw Object.assign(new Error(data.error || 'Qualcosa non ha funzionato.'), data, { known: r.status < 500 || !!data.error });
  }
  return data;
}
const offline = () => new Error('Non c’è rete. Controlla il Wi‑Fi e riprova.');
export async function get(path, params = {}) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''));
  try { return await call(`${path}?${q}`); } catch (e) { throw e.known ? e : offline(); }
}
export async function post(path, body = {}) {
  // Lo stesso numero di operazione viaggia in ogni tentativo: il server non la esegue due volte.
  const op = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  document.body.classList.add('busy');
  try {
    for (let i = 0; ; i++) {
      try { return await call(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-op': op }, body: JSON.stringify(body) }); }
      catch (e) { if (e.known) throw e; if (i === 2) throw offline(); await new Promise((r) => setTimeout(r, 900 * (i + 1))); }
    }
  } finally { document.body.classList.remove('busy'); }
}

/* ---------- schermate a comparsa ---------- */
export const CANCEL = Symbol('annullato');
const stack = [];
export const topSheet = () => stack.at(-1);
/** Apre una schermata e aspetta la risposta. `setup(el, close)` collega i comportamenti. */
export function sheet({ title, tone = 'base', body, setup, acts = {}, onscan, onkey, cls = '' }) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('section');
    el.className = `sheet ${tone} ${cls}`; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', title);
    el.innerHTML = html`<div class="panel"><header><button class="iconbtn" data-do="_close" aria-label="Indietro">${ico('back')}</button><h2>${title}</h2></header><div class="sbody">${body}</div></div>`;
    const prev = document.activeElement;
    const end = (fn) => (v) => { const i = stack.indexOf(s); if (i < 0) return; stack.splice(i, 1); s.cleanup?.(); el.remove(); prev?.isConnected && prev.focus?.({ preventScroll: true }); fn(v); };
    const s = { el, onscan, onkey, close: end(resolve), cancel: () => end(reject)(CANCEL), acts: { ...acts, _close: () => s.cancel() } };
    if (Date.now() - toastAt > 700) $('#toast').className = '';
    if (!stack.length && !history.state?.sheet) history.pushState({ sheet: 1 }, '');
    stack.push(s); $('#sheets').append(el);
    s.cleanup = setup?.(el, s.close, s);
    if (!el.contains(document.activeElement)) $('.iconbtn', el).focus({ preventScroll: true });
  });
}
addEventListener('popstate', () => { if (stack.length) { topSheet().cancel(); if (stack.length) history.pushState({ sheet: 1 }, ''); } });
export const closeAll = () => { while (stack.length) topSheet().cancel(); };

/** Esegue domande una dopo l'altra; "indietro" torna alla domanda precedente. */
export async function steps(list) {
  const a = {}, asked = [];
  for (let i = 0; i < list.length;) {
    try { const shown = await list[i](a); if (shown !== false) asked.push(i); i++; }
    catch (e) { if (e !== CANCEL || !asked.length) throw e; i = asked.pop(); }
  }
  return a;
}

export function choose(title, options, { tone, text, onscan } = {}) {
  return sheet({
    title, tone, onscan,
    body: html`${text && html`<p class="lead">${text}</p>`}<div class="choices">${options.map((o, i) => html`<button class="choice ${o.tone || ''}" data-do="pick" data-i="${i}" ${o.off ? 'disabled' : ''}>${o.icon && ico(o.icon)}<span><b>${o.label}</b>${o.sub && html`<small>${o.sub}</small>`}</span>${o.right != null && html`<em>${o.right}</em>`}</button>`)}</div>`,
    acts: { pick: (d) => topSheet().close(options[d.i].value) },
  });
}
export const confirmBox = (title, text, ok, tone = 'base', no = 'No, torna indietro') => choose(title, [{ label: ok, value: true, icon: 'check', tone: 'strong' }, { label: no, value: false, icon: 'x' }], { text, tone }).catch((e) => { if (e === CANCEL) return false; throw e; });

export function askText(title, { label = title, value = '', hint, ok = 'Avanti', tone, optional, type = 'text', list = [] } = {}) {
  return sheet({
    title, tone,
    body: html`<form><label class="field"><span>${label}</span><input name="v" type="${type}" value="${value}" autocomplete="off" autocapitalize="characters" ${optional ? '' : 'required'}></label>${hint && html`<p class="hint">${hint}</p>`}${list.length > 0 && html`<div class="chips">${list.map((x) => html`<button type="button" class="chip" data-do="use" data-v="${x}">${x}</button>`)}</div>`}<button class="btn big">${ok}</button></form>`,
    setup: (el, close) => { const f = $('form', el); f.v.focus(); f.onsubmit = (e) => { e.preventDefault(); close(f.v.value.trim()); }; },
    acts: { use: (d) => topSheet().close(d.v) },
  });
}

/** Tastierino grande. Restituisce { qty, box_qty } sempre in pezzi. */
export function askQty(title, { max, value = '', tone, hint, box = 0, cartons = false, zero = false, ok = 'Conferma' } = {}) {
  let v = String(value), per = box ? String(box) : '', unit = 'pz', field = 'v', fresh = true;
  const total = () => (unit === 'pz' ? Number(v || 0) : Number(v || 0) * Number(per || 0));
  return sheet({
    title, tone, cls: 'qty',
    body: html`${hint && html`<p class="lead">${hint}</p>`}
      ${cartons && html`<div class="seg"><button data-do="unit" data-u="pz" class="on">Pezzi</button><button data-do="unit" data-u="ct">Cartoni</button></div>`}
      <div class="qtybox"></div>
      <div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => html`<button data-do="key" data-k="${n}">${n}</button>`)}<button data-do="key" data-k="C" aria-label="Cancella tutto">C</button><button data-do="key" data-k="0">0</button><button data-do="key" data-k="<" aria-label="Cancella una cifra">${ico('back')}</button></div>
      ${max > 0 && html`<button class="btn soft" data-do="all">Tutti: ${num(max)}</button>`}
      <button class="btn big" data-do="ok">${ok}</button>`,
    setup(el, close, s) {
      const draw = () => {
        const over = max != null && total() > max;
        $('.qtybox', el).innerHTML = unit === 'pz' ? html`<output class="${over ? 'over' : ''}">${v || '0'}</output><small>${over ? `Massimo ${num(max)}` : 'pezzi'}</small>`
          : html`<div class="cart"><button data-do="field" data-f="v" class="${field === 'v' ? 'on' : ''}"><output>${v || '0'}</output><small>cartoni</small></button><span>×</span><button data-do="field" data-f="per" class="${field === 'per' ? 'on' : ''}"><output>${per || '?'}</output><small>pezzi per cartone</small></button></div><small class="${over ? 'over' : ''}">${over ? `Totale ${num(total())}: massimo ${num(max)}` : `Totale ${pz(total())}`}</small>`;
        $('[data-do=ok]', el).disabled = over || (!zero && !total()) || (zero && v === '');
      };
      const key = (k) => {
        const cur = field === 'v' ? v : per, base = fresh && /\d/.test(k) ? '' : cur;
        const n = k === 'C' ? '' : k === '<' ? base.slice(0, -1) : (base + k).replace(/^0+(?=\d)/, '').slice(0, 6);
        if (field === 'v') v = n; else per = n;
        fresh = false; draw();
      };
      const done = () => { if (!$('[data-do=ok]', el).disabled) close({ qty: total(), box_qty: unit === 'ct' ? Number(per) : 0 }); };
      s.acts.key = (d) => key(d.k); s.acts.ok = done;
      s.acts.all = () => { unit = 'pz'; v = String(max); draw(); };
      s.acts.field = (d) => { field = d.f; fresh = true; draw(); };
      s.acts.unit = (d, b) => { unit = d.u; field = 'v'; fresh = true; b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); draw(); };
      s.onkey = (e) => { if (/^\d$/.test(e.key)) key(e.key); else if (e.key === 'Backspace') key('<'); else if (e.key === 'Enter') { e.preventDefault(); done(); } };
      draw();
    },
  });
}

/** Foto dal telefono, rimpicciolita prima dell'invio. */
export function takePhoto() {
  return new Promise((resolve) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.setAttribute('capture', 'environment');
    i.oncancel = () => resolve(null);
    i.onchange = async () => {
      try {
        const b = await createImageBitmap(i.files[0]), k = Math.min(1, 1800 / Math.max(b.width, b.height)), c = document.createElement('canvas');
        c.width = b.width * k; c.height = b.height * k; c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.82));
      } catch { toast('Non riesco ad aprire questa foto.', true); resolve(null); }
    };
    i.click();
  });
}
export const script = (src) => new Promise((ok, no) => { if ($(`script[src="${src}"]`)?.dataset.ready) return ok(); const s = document.createElement('script'); s.src = src; s.onload = () => { s.dataset.ready = 1; ok(); }; s.onerror = () => { s.remove(); no(new Error('Non riesco a caricare un componente. Riprova.')); }; document.head.append(s); });
