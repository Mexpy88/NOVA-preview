// Lettura automatica di bolle ed etichette da foto. Facoltativa: si attiva solo se
// sono impostate ANTHROPIC_API_KEY e AI_MODEL. Il risultato va sempre confermato da una persona.
import Anthropic from '@anthropic-ai/sdk';
import { AppError } from './logic.js';

export const aiReady = () => !!(process.env.ANTHROPIC_API_KEY && process.env.AI_MODEL);
let client;

const line = {
  type: 'object', additionalProperties: false, required: ['code', 'description', 'size', 'quantity'],
  properties: { code: { type: 'string' }, description: { type: 'string' }, size: { type: 'string' }, quantity: { type: 'integer' } },
};
const schema = {
  type: 'object', additionalProperties: false, required: ['document_number', 'supplier', 'lines'],
  properties: { document_number: { type: 'string' }, supplier: { type: 'string' }, lines: { type: 'array', items: line } },
};
const PROMPT = `Questa è la foto di un documento di trasporto o dell'etichetta di un cartone di vestiario da lavoro.
Riporta numero documento, fornitore e una riga per ogni articolo e taglia, con la quantità in pezzi.
Copia i codici esattamente come sono scritti. Se un dato non si legge o non c'è, lascia la stringa vuota e usa 0 per la quantità: non indovinare.
Se gli articoli hanno le taglie in colonna, crea una riga per ogni taglia con quantità maggiore di zero.`;

export async function readDocument(photos) {
  if (!aiReady()) throw new AppError('La lettura automatica non è attiva.', 503);
  if (!Array.isArray(photos) || !photos.length || photos.length > 4) throw new AppError('Aggiungi da 1 a 4 foto.');
  const images = photos.map((p) => {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(p));
    if (!m) throw new AppError('Foto non valida.');
    return { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } };
  });
  client ??= new Anthropic({ timeout: 90_000, maxRetries: 1 });
  try {
    const res = await client.messages.create({
      model: process.env.AI_MODEL, max_tokens: 16000,
      output_config: { format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content: [...images, { type: 'text', text: PROMPT }] }],
    });
    if (res.stop_reason !== 'end_turn') throw new AppError('Non sono riuscito a leggere la foto. Riprova più da vicino.', 502);
    return JSON.parse(res.content.find((c) => c.type === 'text').text);
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e instanceof Anthropic.RateLimitError) throw new AppError('Troppe foto insieme: riprova tra un minuto.', 503);
    console.error('Lettura foto:', e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : e);
    throw new AppError('La lettura automatica non funziona in questo momento. Inserisci a mano.', 502);
  }
}
