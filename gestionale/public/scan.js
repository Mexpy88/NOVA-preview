// Fotocamera (codici a barre, QR, DataMatrix) e pistole lettore collegate come tastiera.
import { html, sheet, ico, $, script, toast, topSheet } from './ui.js';

let ready;
const engine = () => (ready ??= script('/vendor/zxing.js').then(() => window.ZXingWASM.prepareZXingModule({ overrides: { locateFile: () => '/vendor/zxing.wasm' }, fireImmediately: true })).catch((e) => { ready = null; throw e; }));
const read = async (img, hard) => { await engine(); const r = await window.ZXingWASM.readBarcodes(img, { tryHarder: hard, maxNumberOfSymbols: 1 }); return r.find((x) => x.isValid && x.text)?.text; };

export function camera(title = 'Inquadra il codice') {
  return sheet({
    title, cls: 'camera',
    body: html`<div class="view"><video playsinline muted></video><i class="frame"></i><p>Accendo la fotocamera…</p></div>
      <div class="row"><label class="btn soft">${ico('cam')} Usa una foto<input type="file" accept="image/*" capture="environment" hidden></label><button class="btn soft" data-do="torch" hidden>Luce</button></div>
      <form class="inline"><input name="c" placeholder="Oppure scrivi il codice" aria-label="Codice" autocomplete="off"><button class="btn">OK</button></form>`,
    onscan: (c) => topSheet().close(c),
    setup(el, close, s) {
      let stream, stop = false; const video = $('video', el), msg = $('.view p', el);
      const found = (t) => { navigator.vibrate?.(60); close(t); };
      $('form', el).onsubmit = (e) => { e.preventDefault(); const v = e.target.c.value.trim(); if (v) close(v); };
      $('input[type=file]', el).onchange = async (e) => {
        try { const t = e.target.files[0] && (await read(e.target.files[0], true)); if (t) found(t); else toast('Non vedo nessun codice in questa foto. Avvicinati e riprova.', true); } catch (x) { toast(x.message, true); }
        e.target.value = '';
      };
      (async () => {
        if (!navigator.mediaDevices?.getUserMedia) { msg.textContent = 'Qui la ripresa dal vivo non è disponibile: usa una foto.'; return; }
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
          if (stop) return stream.getTracks().forEach((t) => t.stop());
          video.srcObject = stream; await video.play(); await engine(); msg.textContent = '';
          const track = stream.getVideoTracks()[0], torch = $('[data-do=torch]', el);
          if (track.getCapabilities?.().torch) { let on = false; torch.hidden = false; s.acts.torch = () => track.applyConstraints({ advanced: [{ torch: (on = !on) }] }); }
          const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true });
          for (let n = 0; !stop; n++) {
            const w = video.videoWidth, h = video.videoHeight;
            if (w) { const k = Math.min(1, 1280 / w); c.width = w * k; c.height = h * k; g.drawImage(video, 0, 0, c.width, c.height); const t = await read(g.getImageData(0, 0, c.width, c.height), n % 3 === 2); if (t && !stop) return found(t); }
            await new Promise((r) => setTimeout(r, 90));
          }
        } catch (e) { if (!stop) msg.textContent = e.name === 'NotAllowedError' ? 'La fotocamera è bloccata. Dai il permesso nelle impostazioni del telefono, oppure usa una foto.' : 'Non riesco ad accendere la fotocamera: usa una foto.'; }
      })();
      return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
    },
  });
}

/** Le pistole lettore scrivono velocissime e chiudono con Invio. */
export function listenGun(onscan) {
  let buf = '', last = 0;
  addEventListener('keydown', (e) => {
    const top = topSheet(), typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = performance.now();
    if (t - last > 60) buf = '';
    last = t;
    if (e.key === 'Enter' && buf.length >= 4) { e.preventDefault(); const c = buf; buf = ''; return top ? top.onscan?.(c) : onscan(c); }
    if (e.key.length === 1) buf += e.key;
    if (e.key === 'Escape' && top) return top.cancel();
    top?.onkey?.(e);
  });
}
