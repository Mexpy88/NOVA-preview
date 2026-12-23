import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const kdf = promisify(scrypt);

export const CAPS = {
  'stock.view': 'Vedere le giacenze',
  'stock.in': 'Fare entrata merci',
  'stock.out': 'Fare prelievi',
  'stock.move': 'Spostare la merce',
  'count.do': "Fare l'inventario",
  'count.approve': "Approvare le differenze d'inventario",
  'request.create': 'Chiedere materiale',
  'request.prepare': 'Preparare le richieste',
  'article.edit': 'Modificare articoli e codici a barre',
  reports: 'Vedere report e storico',
  import: 'Importare file Excel',
  admin: 'Gestire utenti e magazzini',
};
const all = Object.keys(CAPS);
export const ROLES = {
  ADMIN: { label: 'Amministratore', hint: 'Può fare tutto', caps: all },
  RESPONSABILE: { label: 'Responsabile magazzino', hint: 'Gestisce il magazzino e approva gli inventari', caps: all.filter((c) => !['admin', 'request.create'].includes(c)) },
  MAGAZZINIERE: { label: 'Magazziniere', hint: 'Entrate, prelievi, inventario, richieste da preparare', caps: ['stock.view', 'stock.in', 'stock.out', 'stock.move', 'count.do', 'request.prepare', 'article.edit', 'reports'] },
  RICHIEDENTE: { label: 'Chi richiede', hint: 'Chiede materiale e gestisce solo il proprio magazzino', caps: ['stock.view', 'request.create', 'stock.in', 'stock.out', 'stock.move', 'count.do', 'count.approve', 'reports'] },
  SUPERVISORE: { label: 'Solo lettura', hint: 'Vede tutto ma non può cambiare nulla', caps: ['stock.view', 'reports'] },
};

export const sha = (s) => createHash('sha256').update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

export async function hashPin(pin) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await kdf(pin, salt, 32)).toString('hex')}`;
}
export async function checkPin(pin, stored) {
  // Se l'utente non esiste si fa comunque lo stesso lavoro, così il tempo non lo rivela.
  const [salt, hash] = (stored || `${'00'.repeat(16)}:${'00'.repeat(32)}`).split(':').map((x) => Buffer.from(x, 'hex'));
  return timingSafeEqual(await kdf(String(pin), salt, 32), hash) && !!stored;
}
export function pinProblem(pin) {
  if (!/^\d{6}$/.test(pin)) return 'Il PIN deve avere 6 numeri.';
  const d = [...pin].map(Number);
  const same = (k) => d.every((x, i) => !i || x - d[i - 1] === k);
  if (same(0) || same(1) || same(-1)) return 'PIN troppo facile: evita 111111 o 123456.';
  return '';
}
