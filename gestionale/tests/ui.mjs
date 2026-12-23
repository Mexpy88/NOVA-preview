// Percorso completo nel browser, con due persone collegate insieme. SHOTS=cartella salva le schermate.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import XLSX from 'xlsx';
import { createApp } from '../server/index.js';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const dir = mkdtempSync(join(tmpdir(), 'soma-ui-')), shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const book = (name, sheet, rows) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheet); const p = join(dir, name); writeFileSync(p, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })); return p; };
const sap = book('sap.xlsx', 'Sheet1', [['Materiale', 'Testo breve materiale', 'Gruppo merci', 'Codice EAN'], ['I002BD', 'CASACCA BIANCA SCOLLO V', 'Casacche', '8001234567890'], ['I010PV', 'PANTALONE VERDE SALA', 'Pantaloni', ''], ['I044CM', 'CAMICE MEDICO UOMO', 'Camici', ''], ['I099ZC', 'ZOCCOLO SANITARIO', 'Calzature', '']]);
const master = book('MASTER.xlsx', 'MAGAZZINO', [['Aggiornato a dicembre'], ['SCAFFALE / FILA', 'BANCALE ', 'ARTICOLO', 'TAGLIA', 'NUOVO', 'SCARICATO', 'USATO', 'NOTE'], ['R9', 'B1', 'I002BD', 'S', 53, 0, 0, ''], ['R9', 'B1', 'I002BD', 'M', 120, 10, 0, ''], ['R10', '', '1010PV', 'L', '1.250', '', '', ''], ['R11', 'B4', 'I044CM', 'M', 40, 0, 6, ''], ['R12', '', 'I044CM', 'L', 'boh', 0, 0, ''], ['R12', '', 'I044CM', 'XL', 0, 0, 0, '']]);
const shoes = book('SCARPE.xlsx', 'Foglio1', [['Codice', 'Descrizione', 'Posizione', '38', '39', '40', '41'], ['I099ZC', 'Zoccolo', 'S1', 5, 6, '', 8]]);
const cor = book('CORRIDOIO.xlsx', 'File', [['Articolo', 'Taglia', 'Fila', 'Qta'], ['I002BD', 'M', '3', 40]]);

const app = await createApp({ dbUrl: `file:${join(dir, 'ui.db')}`, setupCode: '424242' });
await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${app.server.address().port}/`;
const browser = await chromium.launch(), errors = [];
const person = async (opt) => { const c = await browser.newContext({ ...opt, locale: 'it-IT', timezoneId: 'Europe/Rome' }), p = await c.newPage(); p.setDefaultTimeout(5000); p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/40[0139]/.test(m.text())) errors.push(m.text()); }); await p.goto(url); return p; };
const shot = async (p, n) => { if (shots) { await p.waitForTimeout(150); await p.screenshot({ path: join(shots, `${n}.png`) }); } };
const tap = (p, name) => p.getByRole('button', { name }).last().click();
const link = (p, name) => p.getByRole('link', { name }).first().click();
const keys = async (p, n) => { for (const k of String(n)) await p.locator('.keypad button', { hasText: k }).click(); };
const toast = (p, t) => p.locator('#toast.on', { hasText: t }).waitFor();
const fits = async (p, n) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${n}: la pagina non deve scorrere di lato`);

try {
  const boss = await person({ viewport: { width: 1280, height: 860 } });
  await boss.getByLabel('Codice di attivazione').fill('424242');
  await boss.getByLabel('Il tuo nome').fill('Capo');
  await boss.getByLabel('Nome per entrare').fill('capo');
  await boss.getByLabel('Scegli un PIN').fill('739154');
  await tap(boss, 'Attiva');
  await boss.getByText('Comincia da qui').waitFor();
  await shot(boss, '01-inizio');

  // Importazioni: SAP, master con stati, file con taglie in colonna, corridoio
  const imp = async (btn, file, wh, more) => {
    await boss.goto(`${url}#/importa`);
    const pick = boss.waitForEvent('filechooser'); await tap(boss, btn); await (await pick).setFiles(file);
    if (wh) await tap(boss, wh); if (more) await tap(boss, more);
    await boss.getByText('Controlla prima di importare').waitFor();
  };
  await imp(/Articoli da SAP/, sap); await tap(boss, /^Importa$/); await toast(boss, 'Importati 4 articoli');
  await imp(/2. Giacenze/, master, 'Tessitura 1');
  await boss.getByText('riga 7 (I044CM)').waitFor(); await boss.getByText('1.479', { exact: true }).waitFor();
  await shot(boss, '02-importa'); await tap(boss, /^Importa$/); await toast(boss, 'Importati 1.479 pezzi');
  await imp(/2. Giacenze/, shoes, 'Tessitura 1', /Aggiungi questo file/); await tap(boss, /^Importa$/); await toast(boss, 'Importati 19 pezzi');
  await imp(/2. Giacenze/, cor, 'Corridoio'); await tap(boss, /^Importa$/); await toast(boss, 'Importati 40 pezzi');
  const pv = await app.db.all(`SELECT SUM(qty) q FROM stock s JOIN articles a ON a.id=s.article_id WHERE a.code='I010PV'`);
  assert.equal(pv[0].q, 1250, '1010PV va riconosciuto come I010PV');

  // Nuova persona dal modulo
  await boss.goto(`${url}#/persone`); await tap(boss, /Aggiungi una persona/); await tap(boss, /Chi richiede/);
  await boss.getByLabel('Nome', { exact: true }).fill('Rita'); await boss.getByLabel('Nome per entrare').fill('rita'); await boss.getByLabel(/PIN provvisorio/).fill('582913');
  assert.ok(await boss.getByLabel('Corridoio').isChecked());
  await shot(boss, '03-persona'); await tap(boss, 'Salva'); await toast(boss, 'Salvato');

  const rita = await person(devices['iPhone 13']);
  await rita.getByLabel('Nome').fill('rita'); await rita.getByLabel('PIN').fill('582913');
  await rita.getByLabel('PIN attuale').fill('582913'); await rita.getByLabel('PIN nuovo', { exact: true }).fill('640275'); await rita.getByLabel('Ripeti').fill('640275'); await tap(rita, 'Salva');
  await rita.getByText('Ciao Rita').waitFor(); await fits(rita, 'casa'); await shot(rita, '04-casa-richiedente');

  // Richiesta: avvisa che in corridoio ce n'è già
  await link(rita, /Chiedi materiale/);
  await tap(rita, /Aggiungi articolo/); await rita.getByRole('searchbox').fill('casacca'); await rita.locator('.results .item').first().click();
  await shot(rita, '05-taglia'); await rita.locator('.sizes button', { hasText: 'M' }).click();
  await rita.getByText('Ne hai già 40').waitFor(); await shot(rita, '06-gia-in-corridoio');
  await tap(rita, /No, uso quelli/); await rita.locator('.sheet').waitFor({ state: 'detached' });
  await tap(rita, /Aggiungi articolo/); await rita.getByRole('searchbox').fill('casacca'); await rita.locator('.results .item').first().click();
  await rita.locator('.sizes button', { hasText: 'S' }).first().click(); await rita.getByText('53 disponibili').waitFor(); await keys(rita, 60); await shot(rita, '07-quantita'); await tap(rita, 'Aggiungi');
  await tap(rita, /Chiedi tutti: 60/); await rita.getByText('Adesso ce ne sono solo 53').waitFor();
  await tap(rita, /Aggiungi articolo/); await rita.getByRole('searchbox').fill('I010'); await rita.locator('.results .item').first().click(); await rita.locator('.sizes button', { hasText: 'L' }).first().click();
  await tap(rita, 'Cartoni'); await keys(rita, 2); await rita.locator('.cart button').last().click(); await keys(rita, 25); await rita.getByText('Totale 50 pezzi').waitFor(); await tap(rita, 'Aggiungi');
  await rita.getByText('I010PV').waitFor(); await fits(rita, 'richiesta'); await shot(rita, '08-richiesta'); await tap(rita, /Invia richiesta/); await rita.getByText('Prenotati 53, ne mancano 7').waitFor();

  // Il magazzino la vede comparire da solo
  await boss.goto(`${url}#/`); await boss.getByText('Prepara per Rita').waitFor(); await shot(boss, '09-casa-magazzino'); await link(boss, /Prepara per Rita/);
  await shot(boss, '10-prepara');
  await tap(boss, /Prendi 50 da R10/); await tap(boss, 'Preso'); await boss.getByText('50/50').waitFor();
  // La pistola lettore apre la riga giusta (I002BD senza codice a barre dedicato: codice articolo)
  await boss.locator('#view').focus(); await boss.keyboard.type('I002BD'); await boss.keyboard.press('Enter');
  await boss.getByText('Quanti ne prendi?').waitFor(); await tap(boss, 'Preso'); await boss.getByText('53/60').waitFor();
  await tap(boss, /Chiudi così/); await tap(boss, /Sì, chiudi così/);

  // Rita riceve e il corridoio si aggiorna
  await rita.goto(`${url}#/`); await link(rita, /Il tuo materiale è pronto/); await rita.locator('.takerow .missing').first().click();
  await rita.getByLabel(/Fila/).fill('5'); await tap(rita, 'Mettilo qui'); await fits(rita, 'ricezione'); await shot(rita, '11-ricevi'); await tap(rita, /Ho ricevuto tutto/); await toast(rita, 'Il corridoio è aggiornato');
  assert.equal((await app.db.one(`SELECT SUM(qty) q FROM stock WHERE warehouse_id=3`)).q, 40 + 53 + 50);

  // Entrata dal telefono: fa scattare l'avviso a chi aspettava
  const tel = await person(devices['iPhone 13']);
  await tel.getByLabel('Nome').fill('capo'); await tel.getByLabel('PIN').fill('739154'); await tel.getByText('Ciao Capo').waitFor(); await fits(tel, 'casa'); await shot(tel, '12-casa-telefono');
  await tap(tel, /^Entrata/); await tap(tel, /Aggiungi articolo/); await shot(tel, '13-cosa-arrivato');
  await tel.getByRole('searchbox').fill('8001234567890'); await tel.keyboard.press('Enter');
  await tel.locator('.sizes button', { hasText: 'S' }).first().click(); await keys(tel, 30); await tap(tel, 'Avanti'); await tap(tel, 'Tessitura 1'); await shot(tel, '14-dove'); await tap(tel, /R9 · bancale B1/);
  await fits(tel, 'entrata'); await shot(tel, '15-entrata'); await tap(tel, /Ho finito: 30/); await toast(tel, 'Entrata registrata');
  await rita.goto(`${url}#/avvisi`); await rita.getByText('È arrivato quello che aspettavi').waitFor();
  await rita.goto(`${url}#/nuova-richiesta`); await rita.getByText('Lo aspettavi: è arrivato').waitFor(); await shot(rita, '16-suggerimenti');

  // Scansione: un QR letto da una foto porta allo scaffale
  const png = await boss.evaluate(async () => { await new Promise((r) => { const s = document.createElement('script'); s.src = '/vendor/qrcode.js'; s.onload = r; document.head.append(s); }); const q = window.qrcode(0, 'M'); q.addData('SM:L:1:R9'); q.make(); const c = document.createElement('canvas'), n = q.getModuleCount(), k = 8; c.width = c.height = (n + 8) * k; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000'; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) g.fillRect((x + 4) * k, (y + 4) * k, k, k); return c.toDataURL().split(',')[1]; });
  const qr = join(dir, 'qr.png'); writeFileSync(qr, Buffer.from(png, 'base64'));
  await tap(tel, 'Scansiona'); await tel.locator('.camera input[type=file]').setInputFiles(qr); await tel.getByRole('heading', { name: 'R9' }).waitFor(); await shot(tel, '17-scaffale');

  // Inventario alla cieca
  await link(tel, /Conta questo scaffale/); await tel.getByText('Conta e scrivi quanti ne vedi').waitFor(); await shot(tel, '18-conta');
  assert.ok(!(await tel.locator('#view').innerText()).includes('120'), 'la quantità attesa non si mostra');
  for (const [i, n] of [30, 119, 10].entries()) { await tel.locator('#view .list .item').nth(i).click(); await keys(tel, n); await tap(tel, 'Conferma'); await tel.locator('.sheet').waitFor({ state: 'detached' }); }
  await tap(tel, /Ho finito/); await toast(tel, 'Corrette 1');

  // Prelievo e pagine restanti
  await tel.goto(`${url}#/articolo/1`); await shot(tel, '19-articolo'); await tap(tel, /^Prelievo$/); await tel.locator('.choice', { hasText: 'Taglia S' }).first().click(); await keys(tel, 4); await tap(tel, 'Conferma'); await tap(tel, 'Spedizioni'); await toast(tel, 'Prelevati 4 pezzi');
  for (const h of ['cerca', 'richieste', 'altro', 'report', 'movimenti', 'bolle', 'magazzini', 'etichette', 'inventario', 'approva', 'scorte', 'persone', 'impostazioni', 'importa']) { await tel.goto(`${url}#/${h}`); await tel.locator(`#view[data-key="#/${h}"]`).waitFor(); await tel.waitForTimeout(120); assert.ok(!(await tel.locator('#view').innerText()).startsWith('Attenzione'), h); await fits(tel, h); if (['report', 'magazzini', 'altro', 'movimenti'].includes(h)) await shot(tel, `20-${h}`); }
  await boss.goto(`${url}#/report`); await boss.getByText('Come sta andando').waitFor(); await shot(boss, '21-report');

  // L'Excel esportato si può reimportare
  await boss.goto(`${url}#/altro`); const dl = boss.waitForEvent('download'); await tap(boss, /Scarica giacenze/); const f = await (await dl).path(); const back = XLSX.utils.sheet_to_json(XLSX.readFile(f).Sheets.MAGAZZINO);
  assert.equal(back.reduce((n, r) => n + r.NUOVO + r.SCARICATO + r.USATO + r.DISMESSO + r['NON CHIARO'], 0), (await app.db.one('SELECT SUM(qty) q FROM stock')).q);
  // Il tasto indietro del telefono chiude la domanda, non l'app
  await rita.goto(`${url}#/nuova-richiesta`); await tap(rita, /Aggiungi articolo/); await rita.goBack(); await rita.locator('.sheet').waitFor({ state: 'detached' }); assert.ok(rita.url().endsWith('#/nuova-richiesta'));
  assert.deepEqual(errors, []);
  console.log('Percorso completo nel browser: OK');
} catch (e) {
  if (shots) for (const [i, c] of browser.contexts().entries()) await c.pages()[0].screenshot({ path: join(shots, `errore-${i}.png`) });
  console.error(errors); throw e;
} finally { await browser.close(); app.stop(); rmSync(dir, { recursive: true, force: true }); }
