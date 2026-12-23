# SOMA Magazzino

Gestionale condiviso per il magazzino del confezionato. Tutti lavorano sugli stessi dati, da telefono o PC,
ognuno con il proprio PIN. È un'app separata da SOMA HUB (`../index.html`), che resta com'è.

## Come risolve il problema del martedì e giovedì

1. Chi richiede vede i pezzi **davvero liberi** e quelli che ha già nel corridoio, prima di chiedere.
2. La richiesta **prenota** i pezzi: nessun altro li prende per sbaglio.
3. Chi prepara segue gli scaffali in ordine. Se la merce non c'è tocca **Non c'è**: la posizione si blocca e finisce tra quelle da contare.
4. Alla consegna il corridoio si aggiorna da solo.
5. Quello che manca resta in attesa: chi l'ha chiesto riceve un avviso nell'app quando arriva.

## Ruoli (ogni permesso si può cambiare persona per persona)

| Ruolo | Cosa fa |
|---|---|
| Amministratore | Tutto, comprese persone e magazzini |
| Responsabile magazzino | Tutto nel proprio magazzino, approva gli inventari, importa i file |
| Magazziniere | Entrate, prelievi, spostamenti, conteggi, prepara le richieste |
| Chi richiede | Chiede materiale e gestisce solo il proprio magazzino |
| Solo lettura | Vede giacenze e report, di una sede o di tutte |

## Provarlo su un PC

Serve [Node.js](https://nodejs.org) 20 o superiore.

```
cd gestionale
npm ci
npm start
```

Apri `http://localhost:3000`. Al primo avvio la finestra mostra un **codice di attivazione**: serve a creare l'amministratore.
I dati stanno in `gestionale/data/magazzino.db`, che non va mai caricato su GitHub.

## Metterlo online

Serve HTTPS (senza, la fotocamera dal vivo non parte) e un database che non si cancella.

Installazione guidata su Render: <https://render.com/deploy?repo=https://github.com/Mexpy88/NOVA-preview/tree/claude/wizardly-davinci-cw4j43> (usa `../render.yaml`).

A mano: nuovo *Web Service* da questo repository, *Root Directory* `gestionale`, *Build* `npm ci`, *Start* `npm start`,
una sola istanza e un disco montato in `/var/data`. Senza disco i dati si perdono a ogni riavvio.

| Variabile | A cosa serve |
|---|---|
| `DATABASE_URL` | `file:/var/data/magazzino.db` con il disco, oppure l'indirizzo `libsql://…` di un database cloud |
| `DATABASE_TOKEN` | Solo per il database cloud |
| `SETUP_CODE` | Codice di attivazione scelto da te per il primo avvio |
| `ANTHROPIC_API_KEY`, `AI_MODEL` | Facoltative: accendono "Leggi la bolla da una foto". Le foto vengono inviate ad Anthropic |

Il collegamento a un database cloud `libsql://` è previsto ma non è ancora stato provato.
Copia di sicurezza: Altro → Scarica giacenze in Excel, più una copia periodica del file del database.

## Prime cose da fare

1. **Altro → Importa → Articoli da SAP.**
2. **Altro → Importa → Giacenze**, un file alla volta, scegliendo il magazzino. Lo stesso file non entra due volte.
3. **Altro → Persone e permessi.**
4. **Altro → Etichette QR** da attaccare agli scaffali.

Regola usata: si possono dare a chi richiede gli stati Nuovo, Scaricato e Usato; Dismesso e Non chiaro no.

## Test

`npm test` prova le regole di magazzino; `npm run test:ui` prova l'app nel browser (richiede Playwright).
