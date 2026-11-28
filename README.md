# Frigo & Freezer

Webapp (PWA) per gestire frigo e freezer di casa: ripiani, scadenze, tipologie di alimenti e lista della spesa condivisa.
Nessun build: HTML + CSS + JavaScript puro. Dati e login su Firebase, hosting su GitHub Pages.

## Funzioni (versione 1)

- Frigo, freezer e dispense (mobili) con ripiani personalizzabili, dalle impostazioni
- Più residenze per ogni utente (es. casa e casa al mare), ciascuna con i suoi dispositivi, cibi e spesa
- Prodotti con quantità, unità, ripiano, tipologia, scadenza e note
- Inserimento facilitato: l'app ricorda i prodotti già inseriti e propone nome, tipologia, posizione e scadenza abituale
- Sulla riga di ogni prodotto: − / + per la quantità (a zero chiede conferma di eliminazione) ed elimina
- Link dell'app e invito completo (link + codice residenza) da copiare o condividere dalle impostazioni
- Scadenza rapida con i pulsanti **+ Settimana** (7 giorni) e **+ Mese** (30 giorni); ogni tocco aggiunge altri giorni
- Tipologie di alimenti (piatti pronti, carne, pesce, dolci, formaggi…) assegnabili ai tipi di dispositivo (frigo, freezer, dispensa); la lista è la stessa in tutte le tue residenze
- Avvisi di scadenza dentro l'app (scaduti e in scadenza entro N giorni, configurabile)
- Scorciatoia 🛒 sui prodotti scaduti: aggiunge alla spesa e, se vuoi, lo toglie dal frigo
- Lista della spesa condivisa in tempo reale; dalla lista puoi spostare il prodotto acquistato nel frigo (📦)
- Ogni residenza è condivisa con altre persone tramite codice invito; login Google ed email/password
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

1. Apri l'app e accedi. Scegli **Crea una nuova residenza**: vengono creati *Frigo*, *Freezer* e *Dispensa* con ripiani e tipologie di partenza.
2. Vai in **Impostazioni → Condividi questa residenza** e copia il codice invito.
3. Tua moglie accede dal suo telefono e sceglie **Entra con un codice**. Da lì vedete gli stessi dati in tempo reale.
4. Altre case: da **Residenza** tocca **＋ Residenza** (o da Impostazioni) per crearne una nuova o entrare con un codice; le cambi con i pulsanti in alto.
5. Installazione, dove vuoi usarla:
   - **iPhone**: apri il sito in Safari → Condividi → **Aggiungi alla schermata Home**.
   - **Android**: Chrome → menu ⋮ → **Installa app** (o Aggiungi a schermata Home).
   - **PC**: dal browser usa l'icona di installazione nella barra degli indirizzi, oppure apri il sito direttamente: su schermi larghi il menu passa a sinistra.
   - Se sull'iPhone l'accesso con Google non parte dall'app installata, usa email e password (o accedi una volta da Safari).

## Protezione con App Check (consigliata)

App Check verifica che le richieste a Firestore e Auth arrivino davvero dalla tua app e non da script di estranei.

1. Google Cloud → **Fraud Defense**: crea una chiave reCAPTCHA Enterprise **web, basata su punteggio**, con dominio `TUOUTENTE.github.io`.
2. Firebase → **Sicurezza → App Check → App**: registra l'app web con il provider *reCAPTCHA Enterprise* e l'ID della chiave.
3. Metti l'ID della chiave in `appCheckSiteKey` dentro `js/firebase-config.js` (è pubblico) e pubblica il sito.
4. Ricarica l'app (Ctrl+F5), controlla in App Check che le richieste siano **verificate** e solo allora premi **Applica** su Cloud Firestore.

In locale (`localhost`) l'app stampa in console un token di debug: registralo in App Check → Gestisci token di debug.

## Struttura dei dati (Firestore)

```
users/{uid}                      → { homes: [familyId, …] }   (indice personale, non dà permessi)
invites/{codice}                 → { familyId }
families/{familyId}              → { name, ownerUid, inviteCode, warnDays }   (= una residenza)
  members/{uid}                  → { uid, joinCode, displayName }   (chi ha accesso)
  devices/{id}                   → { name, type: fridge|freezer|pantry, order, shelves: [{id, name}] }
  categories/{id}                → { emoji, name, deviceIds: [] }   (vuoto = tutti i dispositivi)
  items/{id}                     → { name, qty, unit, deviceId, shelfId, categoryId, expiry, notes }
  shopping/{id}                  → { name, qty, done, addedBy }
```

## Note e limiti noti

- Chi aveva già usato la prima versione viene migrato in automatico al primo accesso (serve aver pubblicato le nuove regole).
- Avvisi solo dentro l'app: niente notifiche push (richiederebbero un invio lato server).
- Chi conosce il codice invito può entrare nella famiglia: non condividerlo pubblicamente.
- Prova in locale con un server statico, ad es. `python3 -m http.server 8000` e apri `http://localhost:8000`
  (aggiungi `localhost` ai domini autorizzati di Firebase, di solito c'è già).
- Dopo aver modificato i file e fatto un nuovo deploy, la PWA può mostrare per un attimo la versione precedente: ricarica una volta.
