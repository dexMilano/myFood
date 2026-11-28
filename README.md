# Frigo & Freezer

Webapp (PWA) per gestire frigo e freezer di casa: ripiani, scadenze, tipologie di alimenti e lista della spesa condivisa.
Nessun build: HTML + CSS + JavaScript puro. Dati e login su Firebase, hosting su GitHub Pages.

## Funzioni (versione 1)

- Frigo e freezer con ripiani personalizzabili (aggiungi, rinomina, riordina dalle impostazioni)
- Prodotti con quantità, unità, ripiano, tipologia, scadenza e note
- Tipologie di alimenti (piatti pronti, carne, pesce, dolci, formaggi…) assegnabili a dispositivi diversi
- Avvisi di scadenza dentro l'app (scaduti e in scadenza entro N giorni, configurabile)
- Scorciatoia 🛒 sui prodotti scaduti: aggiunge alla spesa e, se vuoi, lo toglie dal frigo
- Lista della spesa condivisa in tempo reale; dalla lista puoi spostare il prodotto acquistato nel frigo (📦)
- Una famiglia, accessi multipli con codice invito; login Google ed email/password
- Installabile sul telefono (PWA) e utilizzabile anche con connessione debole

## 1. Creare il progetto Firebase

1. Vai su <https://console.firebase.google.com> → **Aggiungi progetto** (Analytics non serve).
2. **Build → Authentication → Inizia**. Abilita i provider **Google** e **Email/password**.
3. **Build → Firestore Database → Crea database**. Scegli una regione europea (es. `eur3` o `europe-west`), modalità **produzione**.
4. Scheda **Regole** di Firestore: incolla il contenuto di `firestore.rules` e premi **Pubblica**.
5. **Impostazioni progetto (ingranaggio) → Le tue app → `</>` Web**. Registra l'app e copia l'oggetto `firebaseConfig`.
6. Incolla i valori in `js/firebase-config.js`. Non sono segreti: la protezione dei dati è nelle regole Firestore.

## 2. Pubblicare su GitHub Pages

1. Crea un repository su GitHub e carica il contenuto di questa cartella nella radice.
2. **Settings → Pages → Build and deployment**: Source = *Deploy from a branch*, Branch = `main`, cartella `/ (root)`.
3. Dopo un minuto l'app è su `https://TUOUTENTE.github.io/NOMEREPO/`.
4. **Importante**: in Firebase → Authentication → **Impostazioni → Domini autorizzati** aggiungi `TUOUTENTE.github.io`, altrimenti il login Google fallisce.

## 3. Primo utilizzo

1. Apri l'app e accedi. Scegli **Crea una nuova famiglia**: vengono creati *Frigo* e *Freezer* con ripiani e tipologie di partenza.
2. Vai in **Impostazioni → Famiglia** e copia il codice invito.
3. Tua moglie accede dal suo telefono e sceglie **Entra con un codice**. Da lì vedete gli stessi dati in tempo reale.
4. Sul telefono: menu del browser → **Aggiungi a schermata Home** per installarla.

## Struttura dei dati (Firestore)

```
users/{uid}                      → { familyId, joinCode, displayName, email }
invites/{codice}                 → { familyId }
families/{familyId}              → { name, ownerUid, inviteCode, warnDays }
  devices/{id}                   → { name, type: fridge|freezer, order, shelves: [{id, name}] }
  categories/{id}                → { emoji, name, deviceIds: [] }   (vuoto = tutti i dispositivi)
  items/{id}                     → { name, qty, unit, deviceId, shelfId, categoryId, expiry, notes }
  shopping/{id}                  → { name, qty, done, addedBy }
```

## Note e limiti noti

- Una sola famiglia per utente. Il modello dati è già pronto per più luoghi (basta aggiungere un livello sopra `devices`).
- Avvisi solo dentro l'app: niente notifiche push (richiederebbero un invio lato server).
- Chi conosce il codice invito può entrare nella famiglia: non condividerlo pubblicamente.
- Prova in locale con un server statico, ad es. `python3 -m http.server 8000` e apri `http://localhost:8000`
  (aggiungi `localhost` ai domini autorizzati di Firebase, di solito c'è già).
- Dopo aver modificato i file e fatto un nuovo deploy, la PWA può mostrare per un attimo la versione precedente: ricarica una volta.
