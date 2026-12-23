// Lettura e scrittura dei file Excel, direttamente nel browser.
import { script } from './ui.js';

const norm = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
export const FIELDS = {
  code: { label: 'Codice articolo', names: ['CODICE SAP', 'CODICE ARTICOLO', 'COD ARTICOLO', 'ARTICOLO', 'CODICE', 'MATERIALE', 'CODICE MATERIALE', 'NUMERO MATERIALE', 'MATERIAL', 'MATERIAL NUMBER'] },
  description: { label: 'Descrizione', names: ['DESCRIZIONE', 'DESCRIZIONE ARTICOLO', 'DESCRIZIONE MATERIALE', 'TESTO BREVE MATERIALE', 'TESTO BREVE', 'DEFINIZIONE', 'MATERIAL DESCRIPTION'] },
  category: { label: 'Tipologia', names: ['TIPOLOGIA', 'CATEGORIA', 'GRUPPO MERCI', 'GRUPPO MERCE', 'GRUPPO', 'TIPO', 'MATERIAL GROUP'] },
  size: { label: 'Taglia', names: ['TAGLIA', 'VARIANTE', 'SIZE', 'TG'] },
  qty: { label: 'Quantità', names: ['QUANTITA', 'QTA', 'Q TA', 'GIACENZA', 'PEZZI', 'PZ', 'STOCK', 'QUANTITY', 'UTILIZZO LIBERO', 'A UTILIZZO LIBERO', 'TOTALE'] },
  state: { label: 'Stato merce', names: ['STATO', 'STATO MERCE'] },
  location: { label: 'Posizione (fila / scaffale)', names: ['SCAFFALE FILA', 'FILA SCAFFALE', 'POSIZIONE', 'UBICAZIONE', 'LOCAZIONE', 'FILA'] },
  shelf: { label: 'Scaffale (se separato)', names: ['SCAFFALE'] },
  pallet: { label: 'Bancale', names: ['BANCALE', 'PALLET', 'CARRELLO', 'BANCALE CARRELLO'] },
  barcode: { label: 'Codice a barre', names: ['CODICE A BARRE', 'BARCODE', 'EAN', 'EAN UPC', 'CODICE EAN', 'GTIN', 'EAN13'] },
  box_qty: { label: 'Pezzi per cartone', names: ['PEZZI PER CARTONE', 'PZ CARTONE', 'PEZZI CARTONE', 'PZ PER CARTONE'] },
};
const STATES = { NUOVO: 'NUOVO', SCARICATO: 'SCARICATO', USATO: 'USATO', DISMESSO: 'DISMESSO', 'NON CHIARO': 'NON_CHIARO' };
const isSize = (h) => /^(X{0,4}S|M|X{0,5}L|[2-8]XL|[2-8]XS|UNICA|TU)$/.test(h) || (/^\d{2}$/.test(h) && +h >= 34 && +h <= 74);

const hashOf = (bytes) => { // impronta del file: serve solo a riconoscere un doppio invio
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (const x of bytes) { a = Math.imul(a ^ x, 2654435761); b = Math.imul(b ^ x, 1597334677); }
  return `${bytes.length}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
};
export async function openFile(file) {
  await script('/vendor/xlsx.js');
  const buf = new Uint8Array(await file.arrayBuffer());
  let wb;
  try { wb = window.XLSX.read(buf, { type: 'array', dense: true }); } catch { throw new Error('Non riesco ad aprire questo file. Salvalo come .xlsx e riprova.'); }
  const sheets = wb.SheetNames.map((name) => { const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true, blankrows: true }); return { name, rows, ...detect(rows) }; }).filter((s) => s.rows.length > 1);
  if (!sheets.length) throw new Error('Il file è vuoto.');
  const best = sheets.find((s) => norm(s.name) === 'MAGAZZINO' && s.map.code >= 0) || [...sheets].sort((a, b) => b.score - a.score)[0];
  return { name: file.name, hash: hashOf(buf), sheets, sheet: best };
}
export function detect(rows) {
  let best = { header: 0, score: -1, map: {} };
  for (let r = 0; r < Math.min(30, rows.length); r++) {
    const h = (rows[r] || []).map(norm), map = {};
    for (const [k, f] of Object.entries(FIELDS)) map[k] = f.names.map((n) => h.indexOf(n)).find((i) => i >= 0) ?? -1;
    map.states = h.flatMap((x, i) => (STATES[x] ? [[i, STATES[x]]] : []));
    map.sizes = h.flatMap((x, i) => (isSize(x) ? [[i, x]] : []));
    if (map.sizes.length < 2 || map.size >= 0) map.sizes = [];
    if (map.shelf >= 0 && map.location < 0) { map.location = map.shelf; map.shelf = -1; }
    const score = (map.code >= 0 ? 6 : 0) + Object.keys(FIELDS).filter((k) => k !== 'code' && map[k] >= 0).length + map.states.length + map.sizes.length;
    if (score > best.score) best = { header: r, score, map };
  }
  return best;
}
/** Trasforma il foglio in righe pronte; quelle con quantità illeggibile finiscono in `bad`. */
export function extract(sheet, kind) {
  const { rows, header, map } = sheet, good = [], bad = [];
  const at = (row, k) => (map[k] >= 0 ? row[map[k]] ?? '' : '');
  for (let r = header + 1; r < rows.length; r++) {
    const row = rows[r] || [], code = String(at(row, 'code')).trim();
    if (!code) continue;
    const base = { row: r + 1, code, description: String(at(row, 'description')).trim(), category: String(at(row, 'category')).trim(), size: String(at(row, 'size')).trim() };
    if (kind === 'articles') { good.push({ ...base, barcode: String(at(row, 'barcode')).trim(), box_qty: Number(at(row, 'box_qty')) || 0 }); continue; }
    base.location = [at(row, 'location'), at(row, 'shelf')].map((x) => String(x).trim()).filter(Boolean).join('/'); base.pallet = String(at(row, 'pallet')).trim();
    const cells = map.states.length ? map.states.map(([i, s]) => [row[i], { state: s }]) : map.sizes.length ? map.sizes.map(([i, s]) => [row[i], { size: s }]) : [[at(row, 'qty'), {}]];
    let any = false;
    for (const [v, extra] of cells) {
      const n = parse(v);
      if (n === 0) continue;
      const st = norm(at(row, 'state')), state = extra.state || (st ? STATES[st] : 'NUOVO');
      any = true;
      if (!Number.isSafeInteger(n) || n < 0) bad.push({ row: r + 1, code, why: `quantità “${v}”` });
      else if (!state) bad.push({ row: r + 1, code, why: `stato “${at(row, 'state')}”` });
      else good.push({ ...base, ...extra, state, qty: n });
    }
    if (!any) good.push({ ...base, state: 'NUOVO', qty: 0 }); // articolo esaurito: resta in anagrafica
  }
  return { good, bad };
}
const parse = (v) => {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').trim();
  if (!s) return 0;
  // SAP esporta anche "1.250", "1.250,000" oppure "12,000"
  return /^-?\d{1,3}(\.\d{3})*(,\d+)?-?$/.test(s) || /^-?\d+(,\d+)?-?$/.test(s) ? Number(s.replace(/\./g, '').replace(',', '.').replace(/^(.*)-$/, '-$1')) : NaN;
};
export const columns = (sheet) => { const h = sheet.rows[sheet.header] || [], n = Math.max(...sheet.rows.slice(0, 50).map((r) => r?.length || 0)); return Array.from({ length: n }, (_, i) => String(h[i] ?? '').trim() || `Colonna ${window.XLSX.utils.encode_col(i)}`); };

async function save(name, sheets) {
  await script('/vendor/xlsx.js');
  const wb = window.XLSX.utils.book_new();
  for (const [title, head, rows] of sheets) {
    const ws = window.XLSX.utils.aoa_to_sheet([head, ...rows]);
    ws['!cols'] = head.map((h, i) => ({ wch: Math.min(45, Math.max(h.length, ...rows.slice(0, 300).map((r) => String(r[i] ?? '').length)) + 2) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    window.XLSX.utils.book_append_sheet(wb, ws, title);
  }
  window.XLSX.writeFile(wb, name);
}
export function exportStock(rows, date) {
  const m = new Map();
  for (const s of rows) { const k = [s.warehouse, s.location, s.pallet, s.code, s.size].join('|'); const x = m.get(k) || { ...s, q: {} }; x.q[s.state] = s.qty; m.set(k, x); }
  const st = Object.values(STATES);
  return save(`Giacenze ${date}.xlsx`, [['MAGAZZINO', ['MAGAZZINO', 'SCAFFALE / FILA', 'BANCALE', 'ARTICOLO', 'TAGLIA', 'DESCRIZIONE', ...st.map((s) => s.replace('_', ' '))], [...m.values()].map((x) => [x.warehouse, x.location, x.pallet, x.code, x.size, x.description, ...st.map((s) => x.q[s] || 0)])]]);
}
export const exportMoves = (rows, date) => save(`Movimenti ${date}.xlsx`, [['MOVIMENTI', ['DATA', 'CHI', 'COSA', 'ARTICOLO', 'DESCRIZIONE', 'TAGLIA', 'STATO', 'MAGAZZINO', 'POSIZIONE', 'BANCALE', 'PEZZI', 'RIMASTI', 'NOTE'], rows.map((m) => [new Date(m.ts).toLocaleString('it-IT'), m.user, m.type, m.code, m.description, m.size, m.state, m.warehouse, m.location, m.pallet, m.qty, m.balance, [m.ref, m.note].filter(Boolean).join(' ')])]]);
