// myFood — webapp per gestire frigo, freezer e dispense con Firebase (Auth + Firestore)
import * as fb from './firebase.js';

const { auth, db } = fb;
const $app = document.getElementById('app');
const $modal = document.getElementById('modal-root');
const $toast = document.getElementById('toast');

/* ------------------------------------------------------------------ utils */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = () => Math.random().toString(36).slice(2, 10);
const UNITS = ['pz', 'g', 'kg', 'ml', 'l', 'conf'];

function today0() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function daysLeft(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round((new Date(y, m - 1, d) - today0()) / 86400000);
}
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseISO = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const nz = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const keyOf = (name) => nz(name).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
const fmtDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

let toastTimer;
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), 2400);
}

/* ------------------------------------------------------------------ state */
const state = {
  user: null, userDoc: undefined, homeInfo: {}, currentHomeId: null, wantHome: null,
  get family() { return this.homeInfo[this.currentHomeId] || null; },
  devices: [], categories: [], items: [], shopping: [],
  view: 'home', deviceId: null, search: '', catFilter: '', sheetId: null,
  layout: (() => { try { return localStorage.getItem('myfood-layout') === 'list' ? 'list' : 'grid'; } catch (_) { return 'grid'; } })(),
  authMode: 'login', authErr: '', busy: false, onbErr: ''
};
let unsubs = [];       // listener dei dati della famiglia
let unsubUser = null;  // listener del documento utente
let subscribedFid = null;

const fid = () => state.currentHomeId;
const col = (name) => fb.collection(db, 'families', fid(), name);
const devById = (id) => state.devices.find((d) => d.id === id);
const catById = (id) => state.categories.find((c) => c.id === id);
// Soglia "in scadenza": preferenza personale dell'utente (in mancanza, valore storico della residenza)
const warnDays = () => Number(state.userDoc?.warnDays ?? state.family?.warnDays ?? 3);
const LIFE_UNITS = { d: 'giorni', w: 'settimane', m: 'mesi', y: 'anni' };
const lifeFor = (cat, type) => { const l = cat?.life?.[type]; return l && Number(l.n) > 0 && LIFE_UNITS[l.u] ? l : null; };
const lifeText = (l) => `${l.n} ${Number(l.n) === 1 ? { d: 'giorno', w: 'settimana', m: 'mese', y: 'anno' }[l.u] : LIFE_UNITS[l.u]}`;
function addLife(base, l) {
  const d = new Date(base);
  const n = Number(l.n);
  if (l.u === 'd') d.setDate(d.getDate() + n);
  else if (l.u === 'w') d.setDate(d.getDate() + 7 * n);
  else if (l.u === 'm') d.setMonth(d.getMonth() + n);
  else d.setFullYear(d.getFullYear() + n);
  return d;
}
const userLabel = () => state.user?.displayName || (state.user?.email || '').split('@')[0] || 'Utente';
const DEV = { fridge: { icon: '🧊', label: 'Frigo' }, freezer: { icon: '❄️', label: 'Freezer' }, pantry: { icon: '🚪', label: 'Dispensa' } };
const devIcon = (d) => (DEV[d.type] || DEV.fridge).icon;
const devLabel = (d) => (DEV[d.type] || DEV.fridge).label;
// Una tipologia vale per tipi di contenitore (frigo/freezer/dispensa), uguali in tutte le residenze. Vuoto = tutti.
const catTypes = (c) => c.types ?? (c.deviceIds?.length ? [...new Set(c.deviceIds.map((id) => devById(id)?.type).filter(Boolean))] : []);
const catsForDevice = (devId) => {
  const t = devById(devId)?.type;
  return state.categories.filter((c) => { const ty = catTypes(c); return !ty.length || ty.includes(t); });
};

/* ------------------------------------------------------------------- boot */
let homeUnsubs = {};   // listener dei documenti delle residenze dell'utente
let migrating = false;
let reconciledSig = '';
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignora */ } }
};

function boot() {
  if (!fb.configured) { render(); return; }
  fb.onAuthStateChanged(auth, (user) => {
    state.user = user;
    stopAll();
    state.userDoc = undefined;
    render();
    if (!user) return;
    unsubUser = fb.onSnapshot(fb.doc(db, 'users', user.uid), { includeMetadataChanges: true }, (snap) => {
      if (snap.metadata.hasPendingWrites) return; // aspetta la conferma del server
      state.userDoc = snap.exists() ? snap.data() : null;
      syncHomes();
      render();
    }, (err) => { console.error(err); toast('Errore di accesso ai dati'); });
  });
}

function stopData() {
  unsubs.forEach((u) => u());
  unsubs = [];
  subscribedFid = null;
  Object.assign(state, { devices: [], categories: [], items: [], shopping: [], deviceId: null, search: '', catFilter: '' });
}

function stopAll() {
  stopData();
  Object.values(homeUnsubs).forEach((u) => u());
  homeUnsubs = {};
  reconciledSig = '';
  if (unsubUser) { unsubUser(); unsubUser = null; }
  Object.assign(state, { homeInfo: {}, currentHomeId: null, wantHome: null });
}

// Allinea i listener alle residenze elencate nel profilo dell'utente
function syncHomes() {
  const d = state.userDoc || {};
  if (!d.homes && d.familyId) { migrateLegacy(d); return; }
  const ids = d.homes || [];
  Object.keys(homeUnsubs).filter((id) => !ids.includes(id)).forEach((id) => {
    homeUnsubs[id](); delete homeUnsubs[id]; delete state.homeInfo[id];
  });
  ids.filter((id) => !homeUnsubs[id]).forEach((id) => {
    homeUnsubs[id] = fb.onSnapshot(fb.doc(db, 'families', id), (snap) => {
      if (snap.exists()) state.homeInfo[id] = { id, ...snap.data() }; else delete state.homeInfo[id];
      render();
    }, (e) => { console.error(e); delete state.homeInfo[id]; render(); });
  });
  let cur = state.currentHomeId;
  if (state.wantHome && ids.includes(state.wantHome)) { cur = state.wantHome; state.wantHome = null; }
  else if (!ids.includes(cur)) { const saved = store.get('homeId'); cur = ids.includes(saved) ? saved : (ids[0] || null); }
  setCurrent(cur);
  const sig = ids.join(',');
  if (sig && sig !== reconciledSig) {
    reconciledSig = sig;
    applyDefaultLife(ids).then(() => reconcileCategories(ids)).catch((e) => console.warn('Allineamento tipologie non riuscito', e));
  }
}

function setCurrent(id) {
  if (id === state.currentHomeId && (id === null || subscribedFid === id)) return;
  stopData();
  state.currentHomeId = id;
  if (id) { store.set('homeId', id); subscribeData(id); }
}

function subscribeData(familyId) {
  subscribedFid = familyId;
  const err = (e) => { console.error(e); toast('Errore nel caricamento dei dati'); };
  const listen = (name, key, sorter) => fb.onSnapshot(fb.collection(db, 'families', familyId, name), (snap) => {
    if (subscribedFid !== familyId) return;
    state[key] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (sorter) state[key].sort(sorter);
    render();
  }, err);
  unsubs.push(
    listen('devices', 'devices', (a, b) => (a.order ?? 0) - (b.order ?? 0)),
    listen('categories', 'categories', (a, b) => a.name.localeCompare(b.name, 'it')),
    listen('items', 'items'),
    listen('shopping', 'shopping', (a, b) => (a.createdAt?.seconds ?? 9e9) - (b.createdAt?.seconds ?? 9e9))
  );
}

// Account creati con la prima versione: una sola famiglia in users/{uid}.familyId
async function migrateLegacy(d) {
  if (migrating) return;
  migrating = true;
  try {
    const uid = state.user.uid;
    await fb.setDoc(fb.doc(db, 'families', d.familyId, 'members', uid), { uid, joinCode: d.joinCode || '', displayName: userLabel() });
    await fb.setDoc(fb.doc(db, 'users', uid), { homes: fb.arrayUnion(d.familyId) }, { merge: true });
  } catch (e) { console.error(e); toast('Aggiornamento account non riuscito'); }
  migrating = false;
}

/* ----------------------------------------------------------------- render */
function render() {
  const active = document.activeElement;
  const focusInfo = active && active.id ? { id: active.id, s: active.selectionStart, e: active.selectionEnd } : null;
  const scrollY = window.scrollY;

  if (!fb.configured) $app.innerHTML = viewSetup();
  else if (!state.user) $app.innerHTML = viewAuth();
  else if (state.userDoc === undefined || (state.userDoc?.familyId && !state.userDoc?.homes)) $app.innerHTML = '<p class="loading">Caricamento…</p>';
  else if (!state.userDoc?.homes?.length) $app.innerHTML = viewOnboarding();
  else if (!state.family) $app.innerHTML = '<p class="loading">Caricamento residenza…</p>';
  else $app.innerHTML = viewMain();

  if (state.sheetId) {
    const m = $modal.querySelector('.modal');
    const it = state.items.find((i) => i.id === state.sheetId);
    if (!it) closeModal(); else if (m) m.innerHTML = sheetHtml(it);
  }
  window.scrollTo(0, scrollY);
  if (focusInfo) {
    const el = document.getElementById(focusInfo.id);
    if (el) { el.focus(); try { el.setSelectionRange(focusInfo.s, focusInfo.e); } catch (_) { /* input non testuale */ } }
  }
}

/* ------------------------------------------------------------ views: auth */
function viewSetup() {
  return `<div class="auth"><div class="logo">🧊</div><h1>myFood</h1>
    <div class="notice">Manca la configurazione di Firebase. Apri <b>js/firebase-config.js</b> e incolla i dati del tuo progetto
    (la guida è nel README).</div></div>`;
}

function viewAuth() {
  const reg = state.authMode === 'register';
  return `<div class="auth">
    <div class="logo">🧊</div><h1>myFood</h1>
    <p class="lead">Scadenze, ripiani e spesa, condivisi in famiglia.</p>
    <button class="btn google block" data-action="google">Continua con Google</button>
    ${navigator.standalone ? '<p class="muted small-text center" style="margin:8px 0 0">Se l\'accesso con Google non si apre, usa email e password.</p>' : ''}
    <div class="divider">oppure con email</div>
    <form data-form="auth">
      ${reg ? `<div class="field"><label for="a-name">Nome</label><input id="a-name" type="text" name="displayName" autocomplete="name" required></div>` : ''}
      <div class="field"><label for="a-email">Email</label><input id="a-email" type="email" name="email" autocomplete="email" required></div>
      <div class="field"><label for="a-pass">Password</label><input id="a-pass" type="password" name="password" minlength="6" autocomplete="${reg ? 'new-password' : 'current-password'}" required></div>
      <div class="err">${esc(state.authErr)}</div>
      <button class="btn block" ${state.busy ? 'disabled' : ''}>${reg ? 'Crea account' : 'Accedi'}</button>
    </form>
    <p class="center small-text"><button class="btn ghost" data-action="auth-toggle">${reg ? 'Ho già un account' : 'Non ho un account'}</button></p>
  </div>`;
}

function homeForms() {
  return `<div class="card">
      <h3>Crea una nuova residenza</h3>
      <form data-form="create-family" style="margin-top:10px">
        <div class="field"><label for="f-name">Nome (es. Casa, Casa al mare)</label><input id="f-name" type="text" name="name" value="${state.userDoc?.homes?.length ? '' : 'Casa nostra'}" required></div>
        <button class="btn block" ${state.busy ? 'disabled' : ''}>Crea (con contenitori pronti)</button>
      </form>
    </div>
    <div class="card">
      <h3>Entra con un codice</h3>
      <form data-form="join" style="margin-top:10px">
        <div class="field"><label for="j-code">Codice invito</label><input id="j-code" type="text" name="code" maxlength="8" autocapitalize="characters" placeholder="ABC123" required></div>
        <button class="btn secondary block" ${state.busy ? 'disabled' : ''}>Entra</button>
      </form>
    </div>`;
}

function viewOnboarding() {
  return `<div class="auth">
    <div class="logo">🏠</div><h1>La tua residenza</h1>
    <p class="lead">Ciao ${esc(userLabel())}! Crea la tua prima residenza oppure entra in una esistente con il codice invito.</p>
    <div class="err">${esc(state.onbErr)}</div>
    ${homeForms()}
    <p class="center"><button class="btn ghost" data-action="logout">Esci</button></p>
  </div>`;
}

/* ------------------------------------------------------------- views: main */
function alertItems() {
  const w = warnDays();
  const withD = state.items.map((it) => ({ it, d: daysLeft(it.expiry) })).filter((x) => x.d !== null);
  const expired = withD.filter((x) => x.d < 0).sort((a, b) => a.d - b.d).map((x) => x.it);
  const soon = withD.filter((x) => x.d >= 0 && x.d <= w).sort((a, b) => a.d - b.d).map((x) => x.it);
  return { expired, soon };
}

function viewMain() {
  const { expired } = alertItems();
  const titles = { home: 'Residenza', homesettings: 'Gestione residenza', storage: 'Magazzino', shopping: 'Lista della spesa', settings: 'Impostazioni' };
  const body = { home: viewHome, homesettings: viewHomeSettings, storage: viewStorage, shopping: viewShopping, settings: viewSettings }[state.view]();
  const nav = (v, ico, label, badge) => `<button class="${state.view === v || (v === 'home' && state.view === 'homesettings') ? 'active' : ''}" data-nav="${v}">
      <span class="ico">${ico}</span>${label}${badge ? `<span class="badge">${badge}</span>` : ''}</button>`;
  const pendingShop = state.shopping.filter((s) => !s.done).length;
  return `<div class="shell">
    ${topbar(titles[state.view])}
    ${body}
  </div>
  ${(state.view === 'home' || state.view === 'storage') && state.devices.length ? '<button class="fab" data-action="item-new" aria-label="Aggiungi prodotto">+</button>' : ''}
  <nav class="nav"><div class="nav-inner">
    ${nav('home', '🏠', 'Residenza', expired.length || '')}
    ${nav('storage', '📦', 'Magazzino')}
    ${nav('shopping', '🛒', 'Spesa', pendingShop || '')}
    ${nav('settings', '⚙️', 'Impostazioni')}
  </div></nav>`;
}

function topbar(defaultTitle) {
  let kicker = '', title = defaultTitle, sub = state.family.name;
  if (state.view === 'home') { kicker = 'Residenza'; title = state.family.name; sub = ''; }
  if (state.view === 'storage') {
    const dev = devById(state.deviceId);
    kicker = `Magazzino · ${state.family.name}`; title = dev ? `${devIcon(dev)} ${dev.name}` : 'Magazzino'; sub = '';
  }
  return `<div class="topbar"><div>${kicker ? `<div class="kicker">${esc(kicker)}</div>` : ''}<h1>${esc(title)}</h1>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div></div>`;
}

function expiryPill(it) {
  const d = daysLeft(it.expiry);
  if (d === null) return '<span class="pill none">senza scadenza</span>';
  if (d < 0) return `<span class="pill bad">Scaduto${d === -1 ? ' ieri' : ` da ${-d} g`}</span>`;
  if (d === 0) return '<span class="pill bad">Scade oggi</span>';
  if (d === 1) return '<span class="pill warn">Domani</span>';
  if (d <= warnDays()) return `<span class="pill warn">Tra ${d} g</span>`;
  return `<span class="pill">${fmtDate(it.expiry)}</span>`;
}

const stepOf = (it) => (['g', 'ml'].includes(it.unit) ? 50 : 1);
const fmtNum = (n) => String(Math.round((Number(n) || 0) * 100) / 100).replace('.', ',');

function itemRow(it, showLoc, controls = false) {
  const cat = catById(it.categoryId);
  const dev = devById(it.deviceId);
  const shelf = dev?.shelves?.find((s) => s.id === it.shelfId);
  const d = daysLeft(it.expiry);
  const expired = d !== null && d < 0;
  const qty = it.qty ? `${fmtNum(it.qty)} ${it.unit || ''}`.trim() : '';
  const meta = [controls ? '' : qty, cat ? cat.name : '', showLoc && dev ? `${dev.name}${shelf ? ' · ' + shelf.name : ''}` : ''].filter(Boolean).join(' · ');
  const id = esc(it.id);
  const stepper = controls ? `<div class="stepper">
      <button type="button" data-action="qty-dec" data-id="${id}" aria-label="Diminuisci quantità">−</button>
      <span>${esc(qty || '0')}</span>
      <button type="button" data-action="qty-inc" data-id="${id}" aria-label="Aumenta quantità">+</button></div>` : '';
  return `<div class="item">
    <div class="emoji">${cat ? esc(cat.emoji) : '🍽️'}</div>
    <div class="mid">
      <div class="main" data-action="item-edit" data-id="${id}">
        <div class="name">${esc(it.name)}</div>${meta ? `<div class="meta">${esc(meta)}</div>` : ''}
      </div>${stepper}
    </div>
    <div class="side">${expiryPill(it)}
      <div class="acts">
        ${expired
          ? `<button class="icon-btn hot" data-action="item-expired" data-id="${id}" title="Scaduto: aggiungi alla spesa" aria-label="Scaduto: aggiungi alla spesa">🛒</button>`
          : `<button class="icon-btn" data-action="item-shop" data-id="${id}" title="Aggiungi alla spesa" aria-label="Aggiungi alla spesa">🛒</button>`}
        <button class="icon-btn" data-action="item-move" data-id="${id}" title="Sposta in un altro contenitore" aria-label="Sposta">➡️</button>
        <button class="icon-btn" data-action="item-eat" data-id="${id}" title="Consumato" aria-label="Consumato">😋</button>
        <button class="icon-btn" data-action="item-del-row" data-id="${id}" title="Buttato" aria-label="Buttato">🗑️</button>
      </div>
    </div>
  </div>`;
}

// Tessera compatta: sfondo rosso = scaduto, arancione = in scadenza; i dettagli stanno nella scheda
function tileState(it) {
  const d = daysLeft(it.expiry);
  if (d === null) return '';
  if (d < 0 || d === 0) return 'exp';
  return d <= warnDays() ? 'soon' : '';
}
function tileQty(it) {
  if (!(Number(it.qty) > 0)) return '';
  return !it.unit || it.unit === 'pz' ? `×${fmtNum(it.qty)}` : `${fmtNum(it.qty)} ${it.unit}`;
}
function itemTile(it) {
  const cat = catById(it.categoryId);
  const st = tileState(it);
  const label = `${it.name}${tileQty(it) ? ', ' + tileQty(it) : ''}${st === 'exp' ? ', scaduto' : st === 'soon' ? ', in scadenza' : ''}`;
  return `<button type="button" class="tile ${st}" data-action="item-open" data-id="${esc(it.id)}" aria-label="${esc(label)}">
    <span class="t-top"><span class="t-emoji">${cat ? esc(cat.emoji) : '🍽️'}</span><span class="t-qty">${esc(tileQty(it))}</span></span>
    <span class="t-name">${esc(it.name)}</span></button>`;
}

// Scheda del prodotto: dettagli e azioni (si aggiorna da sola quando il prodotto cambia)
function sheetHtml(it) {
  const cat = catById(it.categoryId), dev = devById(it.deviceId);
  const shelf = dev?.shelves?.find((x) => x.id === it.shelfId);
  const id = esc(it.id), st = tileState(it);
  const qty = Number(it.qty) > 0 ? `${fmtNum(it.qty)} ${it.unit || ''}`.trim() : '0';
  return `<div class="sheet-head ${st}"><div class="t-emoji big">${cat ? esc(cat.emoji) : '🍽️'}</div>
      <div class="grow"><h2>${esc(it.name)}</h2><div class="sheet-sub">${[cat?.name, dev ? dev.name + (shelf ? ' · ' + shelf.name : '') : ''].filter(Boolean).map(esc).join(' · ')}</div></div></div>
    <div class="sheet-rows">
      <div><span>Scadenza</span><b>${expiryPill(it)}${it.expiry ? ` <span class="muted small-text">${fmtDate(it.expiry)}</span>` : ''}</b></div>
      ${it.loaded ? `<div><span>Caricato il</span><b>${fmtDate(it.loaded)}</b></div>` : ''}
      <div><span>Quantità</span><div class="stepper">
        <button type="button" data-action="qty-dec" data-id="${id}" aria-label="Diminuisci quantità">−</button><span>${esc(qty)}</span>
        <button type="button" data-action="qty-inc" data-id="${id}" aria-label="Aumenta quantità">+</button></div></div>
      ${it.notes ? `<div><span>Note</span><b>${esc(it.notes)}</b></div>` : ''}
    </div>
    <div class="btns one-line" style="margin-top:12px">
      <button type="button" class="btn secondary" data-action="item-move" data-id="${id}">➡️ Sposta</button>
      <button type="button" class="btn secondary" data-action="item-eat" data-id="${id}">😋 Consuma</button>
      <button type="button" class="btn danger" data-action="item-del-row" data-id="${id}">🗑️ Butta</button></div>
    <div class="btns" style="margin-top:8px">
      <button type="button" class="btn ghost" data-action="item-shop" data-id="${id}">🛒 Alla spesa</button>
      <button type="button" class="btn ghost" data-action="item-edit" data-id="${id}">✏️ Modifica</button>
      <button type="button" class="btn ghost" data-action="close">Chiudi</button></div>`;
}
function itemSheet(it) {
  if (!it) return;
  openModal(sheetHtml(it));
  state.sheetId = it.id;
}

function viewHome() {
  const { expired, soon } = alertItems();
  const block = (title, list) => list.length
    ? `<div class="section-title">${title}</div><div class="shelf-box" style="border-left-color:${title.startsWith('Scad') ? 'var(--bad)' : 'var(--warn)'}">${list.map((i) => itemRow(i, true)).join('')}</div>` : '';
  const w = warnDays();
  const perDevice = state.devices.map((d) => {
    const its = state.items.filter((i) => i.deviceId === d.id);
    const days = its.map((i) => daysLeft(i.expiry)).filter((x) => x !== null);
    const nExp = days.filter((x) => x < 0).length;
    const nSoon = days.filter((x) => x >= 0 && x <= w).length;
    return `<div class="card dev-card" data-action="goto-device" data-id="${esc(d.id)}">
      <div class="dev-head"><span class="dev-ico">${devIcon(d)}</span><b>${esc(d.name)}</b><span class="muted small-text">${devLabel(d)}</span></div>
      <div class="dev-stats">
        <div><b>${its.length}</b><span>prodotti</span></div>
        <div class="${nSoon ? 'warn' : ''}"><b>${nSoon}</b><span>in scadenza</span></div>
        <div class="${nExp ? 'bad' : ''}"><b>${nExp}</b><span>scaduti</span></div>
      </div></div>`;
  }).join('');
  const homeChips = `<div class="chips">${(state.userDoc?.homes || []).map((id) =>
      `<button class="chip ${id === state.currentHomeId ? 'active' : ''}" data-action="home-switch" data-id="${esc(id)}">🏠 ${esc(state.homeInfo[id]?.name || '…')}</button>`).join('')}
      <button class="chip small" data-action="home-new">＋ Residenza</button></div>`;
  return `${homeChips}
    <div class="section-head"><h2>Contenitori</h2><button class="btn small secondary" data-action="home-settings">⚙️ Gestisci residenza</button></div>
    ${perDevice ? `<div class="dev-grid">${perDevice}</div>` : '<div class="empty">Nessun contenitore: aggiungilo da “Gestisci residenza”.</div>'}
    ${block('Scaduti', expired)}${block('In scadenza', soon)}
    ${!expired.length && !soon.length ? '<div class="empty">✅ Niente da consumare con urgenza.</div>' : ''}`;
}

function viewStorage() {
  if (!state.devices.length) return '<div class="empty">Nessun contenitore. Aggiungine uno da Residenza → Gestisci residenza.</div>';
  if (!devById(state.deviceId)) state.deviceId = state.devices[0].id;
  const dev = devById(state.deviceId);
  const q = state.search.trim().toLowerCase();
  const cats = catsForDevice(dev.id);
  let items = state.items.filter((i) => i.deviceId === dev.id);
  if (q) items = items.filter((i) => i.name.toLowerCase().includes(q));
  if (state.catFilter) items = items.filter((i) => i.categoryId === state.catFilter);
  const rank = (i) => (tileState(i) === 'exp' ? 0 : tileState(i) === 'soon' ? 1 : 2);
  const byExp = (a, b) => rank(a) - rank(b) || (a.expiry || '9999').localeCompare(b.expiry || '9999') || a.name.localeCompare(b.name, 'it');
  const filtering = q || state.catFilter;

  const shelfIds = new Set((dev.shelves || []).map((s) => s.id));
  const groups = (dev.shelves || []).map((s) => ({ name: s.name, items: items.filter((i) => i.shelfId === s.id).sort(byExp) }));
  const loose = items.filter((i) => !shelfIds.has(i.shelfId)).sort(byExp);
  if (loose.length) groups.push({ name: 'Senza ripiano', items: loose });

  const cls = dev.type === 'fridge' ? '' : dev.type;
  const shelvesHtml = groups.filter((g) => !filtering || g.items.length).map((g) => `
    <div class="shelf"><div class="shelf-head"><h3>${esc(g.name)}</h3><span class="count">${g.items.length} prodott${g.items.length === 1 ? 'o' : 'i'}</span></div>
    <div class="shelf-box ${cls}">${g.items.length
      ? (state.layout === 'grid' ? `<div class="tiles">${g.items.map(itemTile).join('')}</div>` : g.items.map((i) => itemRow(i, false, true)).join(''))
      : '<div class="empty">Vuoto</div>'}</div></div>`).join('');

  return `<div class="chips">${state.devices.map((d) =>
      `<button class="chip ${d.type} ${d.id === dev.id ? 'active' : ''}" data-action="set-device" data-id="${esc(d.id)}">${devIcon(d)} ${esc(d.name)}</button>`).join('')}</div>
    <div class="row" style="margin:4px 0 6px">
      <input id="search" type="search" placeholder="Cerca prodotto…" value="${esc(state.search)}" style="flex:2">
      <select id="catfilter" style="flex:1"><option value="">Tutte</option>${cats.map((c) => `<option value="${esc(c.id)}" ${c.id === state.catFilter ? 'selected' : ''}>${esc(c.emoji)} ${esc(c.name)}</option>`).join('')}</select>
      <div class="seg" role="group" aria-label="Vista">
        <button type="button" class="${state.layout === 'grid' ? 'active' : ''}" data-action="layout" data-l="grid" aria-label="Vista a tessere" title="Tessere">▦</button>
        <button type="button" class="${state.layout === 'list' ? 'active' : ''}" data-action="layout" data-l="list" aria-label="Vista a elenco" title="Elenco">☰</button></div>
    </div>
    ${shelvesHtml || '<div class="empty">Nessun risultato.</div>'}`;
}

function viewShopping() {
  const open = state.shopping.filter((s) => !s.done);
  const done = state.shopping.filter((s) => s.done);
  const row = (s) => `<div class="shop-item ${s.done ? 'done' : ''}">
      <input type="checkbox" data-action="shop-toggle" data-id="${esc(s.id)}" ${s.done ? 'checked' : ''} aria-label="Comprato">
      <div class="t">${esc(s.name)}${s.qty ? ` <span class="muted">· ${esc(s.qty)}</span>` : ''}
        ${s.addedBy ? `<div class="muted small-text">${esc(s.addedBy)}</div>` : ''}</div>
      ${s.done ? `<button class="icon-btn" data-action="shop-store" data-id="${esc(s.id)}" title="Metti in frigo/freezer" aria-label="Metti in frigo">📦</button>` : ''}
      <button class="icon-btn" data-action="shop-del" data-id="${esc(s.id)}" aria-label="Elimina">🗑️</button>
    </div>`;
  return `<form class="add-line" data-form="shop-add">
      <input type="text" name="name" placeholder="Aggiungi alla lista…" required autocomplete="off">
      <input type="text" name="qty" placeholder="Qtà">
      <button class="btn">+</button>
    </form>
    ${open.length ? `<div class="card" style="padding:0">${open.map(row).join('')}</div>` : '<div class="empty">🛒 Lista vuota.</div>'}
    ${done.length ? `<div class="section-title">Nel carrello</div><div class="card" style="padding:0">${done.map(row).join('')}</div>
      <button class="btn secondary block" data-action="shop-clear">Rimuovi i prodotti acquistati</button>` : ''}`;
}

function viewHomeSettings() {
  const devs = state.devices.map((d) => `<div class="list-row"><span style="font-size:1.4rem">${devIcon(d)}</span>
      <div class="grow"><b>${esc(d.name)}</b><div class="muted small-text">${devLabel(d)} · ${(d.shelves || []).length === 1 ? '1 ripiano' : (d.shelves || []).length + ' ripiani'}</div></div>
      <button class="btn small secondary" data-action="dev-edit" data-id="${esc(d.id)}">Modifica</button></div>`).join('');
  return `<button class="btn ghost" data-action="back-home" style="margin-left:-10px">← Residenza</button>
    <div class="section-title">Nome della residenza</div>
    <div class="card"><div class="field" style="margin:0"><label for="homename">Nome</label>
      <input id="homename" type="text" value="${esc(state.family.name)}"></div></div>
    <div class="section-title">Contenitori</div>
    <div class="card">${devs || '<div class="muted">Nessun contenitore</div>'}
      <button class="btn secondary block" style="margin-top:10px" data-action="dev-new">+ Aggiungi contenitore</button></div>
    <div class="section-title">Esporta / importa configurazione</div>
    <div class="card"><div class="muted small-text">File CSV con nome della residenza, contenitori con i loro ripiani e tipologie con le durate. I prodotti non sono inclusi. L'importazione aggiunge e aggiorna per nome, non cancella nulla.</div>
      <div class="btns" style="margin-top:10px"><button class="btn secondary" style="flex:1" data-action="csv-export">⬇️ Esporta CSV</button>
        <button class="btn secondary" style="flex:1" data-action="csv-import">⬆️ Importa CSV</button></div>
      <input id="csv-file" type="file" accept=".csv,text/csv,text/plain" hidden></div>
    <div class="section-title">Condividi questa residenza</div>
    <div class="card"><div class="muted small-text">Dai questo codice a chi deve entrare in “${esc(state.family.name)}”:</div>
      <div class="code-box">${esc(state.family.inviteCode)}</div>
      <div class="btns"><button class="btn secondary" style="flex:1" data-action="copy-code">Copia codice</button>
        <button class="btn secondary" style="flex:1" data-action="copy-link">Copia link app</button></div>
      <button class="btn block" style="margin-top:10px" data-action="share-invite">${navigator.share ? 'Invia invito completo…' : 'Copia invito completo'}</button>
      <div class="muted small-text" style="margin-top:8px">L'invito contiene il link all'app e il codice: chi lo usa entra solo in questa residenza.</div></div>`;
}

function viewSettings() {
  const cats = state.categories.map((c) => {
    const ty = catTypes(c);
    const where = ty.length ? ty.map((t) => { const l = lifeFor(c, t); return (DEV[t]?.label || t) + (l ? ` ${lifeText(l)}` : ''); }).join(' · ') : 'tutti i contenitori';
    return `<div class="list-row"><span style="font-size:1.4rem">${esc(c.emoji)}</span>
      <div class="grow"><b>${esc(c.name)}</b><div class="muted small-text">${esc(where)}</div></div>
      <button class="btn small secondary" data-action="cat-edit" data-id="${esc(c.id)}">Modifica</button></div>`;
  }).join('');
  const homesList = (state.userDoc?.homes || []).map((id) => {
    const cur = id === state.currentHomeId;
    return `<div class="list-row"><span style="font-size:1.4rem">🏠</span>
      <div class="grow"><b>${esc(state.homeInfo[id]?.name || '…')}</b>${cur ? '<div class="muted small-text">Residenza attuale</div>' : ''}</div>
      <button class="btn small secondary" data-action="home-config" data-id="${esc(id)}">⚙️ Configura</button>
      <button class="icon-btn" data-action="home-leave" data-id="${esc(id)}" title="Rimuovi dalle mie residenze" aria-label="Rimuovi dalle mie residenze">🗑️</button></div>`;
  }).join('');
  return `<div class="section-title">Avvisi di scadenza</div>
    <div class="card"><div class="field" style="margin:0"><label for="warn">Segnala i prodotti in scadenza entro (giorni)</label>
      <input id="warn" type="number" min="0" max="30" value="${warnDays()}"></div>
      <div class="muted small-text" style="margin-top:6px">Vale per te, in tutte le residenze.</div></div>
    <div class="section-title">Tipologie di alimenti</div>
    <div class="card">${cats || '<div class="muted">Nessuna tipologia</div>'}
      <button class="btn secondary block" style="margin-top:10px" data-action="cat-new">+ Aggiungi tipologia</button></div>
    <div class="section-title">Le mie residenze</div>
    <div class="card">${homesList}
      <button class="btn secondary block" style="margin-top:10px" data-action="home-new">+ Nuova residenza o codice invito</button></div>
    <div class="section-title">Condividi l'app</div>
    <div class="card"><div class="muted small-text">Link da passare a chi deve aprire o installare l'app. Per entrare in una residenza serve anche il suo codice (Residenza → Gestisci residenza).</div>
      <div class="code-box small">${esc(appUrl())}</div>
      <div class="btns"><button class="btn secondary" style="flex:1" data-action="copy-link">Copia link</button>
        ${navigator.share ? '<button class="btn secondary" style="flex:1" data-action="share-link">Condividi…</button>' : ''}</div></div>
    <div class="section-title">Account</div>
    <div class="card"><div class="muted small-text" style="margin-bottom:10px">${esc(state.user.email || '')}</div>
      <button class="btn danger block" data-action="logout">Esci</button></div>`;
}

/* ---------------------------------------------------------------- modals */
function openModal(html) { state.sheetId = null; $modal.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`; }
function closeModal() { state.sheetId = null; $modal.innerHTML = ''; }

// Prodotti già inseriti in passato (memoria della residenza + prodotti presenti)
function knownProducts() {
  const map = new Map();
  Object.values(state.family?.catalog || {}).forEach((e) => map.set(keyOf(e.name), e));
  state.items.forEach((it) => {
    const k = keyOf(it.name);
    if (k && !map.has(k)) map.set(k, { name: it.name, qty: it.qty, unit: it.unit, categoryId: it.categoryId, deviceId: it.deviceId, shelfId: it.shelfId, uses: 1, last: 0 });
  });
  return [...map.values()];
}

function suggestionsFor(q) {
  const n = nz(q);
  const list = knownProducts().filter((e) => !n || nz(e.name).includes(n));
  const rank = (e) => (n && nz(e.name).startsWith(n) ? 1 : 0);
  return list.sort((a, b) => rank(b) - rank(a) || (b.uses || 0) - (a.uses || 0) || (b.last || 0) - (a.last || 0)).slice(0, 8);
}

function renderSuggestions() {
  const box = document.getElementById('sugg');
  const form = $modal.querySelector('form[data-form=item]');
  if (!box || !form || form.dataset.id) return;
  const q = form.querySelector('[name=name]').value;
  const list = suggestionsFor(q).filter((e) => nz(e.name) !== nz(q));
  box.innerHTML = list.length
    ? `<div class="muted small-text" style="width:100%">${q.trim() ? 'Hai già inserito:' : 'Usati spesso:'}</div>` + list.map((e) =>
      `<button type="button" class="chip small" data-action="sugg" data-key="${esc(keyOf(e.name))}">${esc(catById(e.categoryId)?.emoji || '🍽️')} ${esc(e.name)}</button>`).join('')
    : '';
}

function applySuggestion(key) {
  const e = knownProducts().find((x) => keyOf(x.name) === key);
  const form = $modal.querySelector('form[data-form=item]');
  if (!e || !form) return;
  form.querySelector('[name=name]').value = e.name;
  if (e.qty) form.querySelector('[name=qty]').value = e.qty;
  if (e.unit) form.querySelector('[name=unit]').value = e.unit;
  if (e.deviceId && devById(e.deviceId)) form.querySelector('[name=deviceId]').value = e.deviceId;
  fillItemSelects(form, e.shelfId, e.categoryId);
  const exp = form.querySelector('[name=expiry]');
  if (e.lifeDays && (!exp.value || exp.dataset.auto === '1')) {
    const d = form.elements.loaded.value ? parseISO(form.elements.loaded.value) : today0();
    d.setDate(d.getDate() + e.lifeDays); exp.value = isoOf(d); exp.dataset.auto = '1';
  } else autoExpiry(form);
  updateExpHint();
  renderSuggestions();
}

function updateExpHint() {
  const f = document.getElementById('i-exp'), h = document.getElementById('exp-hint');
  if (!f || !h) return;
  const d = daysLeft(f.value);
  h.textContent = d === null ? '' : d < 0 ? `Già scaduto da ${-d} g` : d === 0 ? 'Scade oggi' : d === 1 ? 'Scade domani' : `Tra ${d} giorni`;
}

async function rememberProduct(data) {
  const k = keyOf(data.name);
  if (!k) return;
  const prev = state.family?.catalog?.[k];
  const days = data.expiry ? Math.round((parseISO(data.expiry) - (data.loaded ? parseISO(data.loaded) : today0())) / 86400000) : null;
  const entry = {
    name: data.name, qty: data.qty, unit: data.unit, categoryId: data.categoryId, deviceId: data.deviceId, shelfId: data.shelfId,
    lifeDays: days !== null && days > 0 ? days : (prev?.lifeDays ?? null), uses: (prev?.uses || 0) + 1, last: Date.now()
  };
  try { await fb.updateDoc(fb.doc(db, 'families', fid()), { [`catalog.${k}`]: entry }); } catch (e) { console.warn('Memoria prodotti non aggiornata', e); }
}

function itemModal(item = {}, opts = {}) {
  const isNew = !item.id;
  const devId = item.deviceId || (devById(state.deviceId) ? state.deviceId : state.devices[0]?.id);
  openModal(`<h2>${isNew ? 'Nuovo prodotto' : 'Modifica prodotto'}</h2>
    <form data-form="item" data-id="${esc(item.id || '')}" data-from-shop="${esc(opts.fromShopId || '')}">
      <div class="row">
        <div class="field" style="flex:3"><label for="i-name">Nome</label><input id="i-name" type="text" name="name" value="${esc(item.name || '')}" required autocomplete="off" ${isNew ? 'autofocus' : ''}></div>
        <div class="field" style="flex:2"><label for="i-cat">Tipologia</label><select id="i-cat" name="categoryId"></select></div>
      </div>
      <div id="sugg" class="chips sugg"></div>
      <div class="row">
        <div class="field"><label for="i-qty">Quantità</label><input id="i-qty" type="number" name="qty" min="0" step="any" inputmode="decimal" value="${esc(item.qty ?? 1)}"></div>
        <div class="field"><label for="i-unit">Unità</label><select id="i-unit" name="unit">${UNITS.map((u) => `<option ${u === (item.unit || 'pz') ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
      </div>
      <div class="row">
        <div class="field"><label for="i-dev">Dove</label><select id="i-dev" name="deviceId">${state.devices.map((d) => `<option value="${esc(d.id)}" ${d.id === devId ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="i-shelf">Ripiano</label><select id="i-shelf" name="shelfId"></select></div>
      </div>
      <div class="row">
        <div class="field"><label for="i-loaded">Data di carico</label><input id="i-loaded" type="date" name="loaded" value="${esc(item.loaded || isoOf(today0()))}"></div>
        <div class="field"><label for="i-exp">Scadenza</label><input id="i-exp" type="date" name="expiry" value="${esc(item.expiry || '')}"></div>
      </div>
      <div class="field" style="margin-top:-6px">
        <div class="btns exp-btns">
          <button type="button" class="btn small secondary" data-action="exp-add" data-days="1">+ 1 giorno</button>
          <button type="button" class="btn small secondary" data-action="exp-add" data-days="7">+ Settimana</button>
          <button type="button" class="btn small secondary" data-action="exp-add" data-days="30">+ Mese</button>
          <button type="button" class="btn small ghost" data-action="exp-clear">Azzera</button>
          <span id="exp-hint" class="muted small-text"></span>
        </div></div>
      <div class="field"><label for="i-notes">Note</label><textarea id="i-notes" name="notes" rows="2">${esc(item.notes || '')}</textarea></div>
      <div class="btns">
        <button class="btn" style="flex:2">Salva</button>
        <button type="button" class="btn secondary" data-action="close">Annulla</button>
      </div>
      ${isNew ? '' : `<div class="btns" style="margin-top:10px">
        <button type="button" class="btn secondary" data-action="item-shop" data-id="${esc(item.id)}">🛒 Alla spesa</button>
        <button type="button" class="btn secondary" data-action="item-move" data-id="${esc(item.id)}">➡️ Sposta</button></div>
        <div class="btns" style="margin-top:10px">
        <button type="button" class="btn secondary" data-action="item-eat" data-id="${esc(item.id)}">😋 Consuma</button>
        <button type="button" class="btn danger" data-action="item-del-row" data-id="${esc(item.id)}">🗑️ Butta</button></div>
        <div class="btns" style="margin-top:6px"><button type="button" class="btn ghost" data-action="item-delete" data-id="${esc(item.id)}">Elimina senza registrare (inserito per errore)</button></div>`}
    </form>`);
  const form = $modal.querySelector('form');
  fillItemSelects(form, item.shelfId, item.categoryId);
  if (isNew) autoExpiry(form);
  updateExpHint();
  renderSuggestions();
}

// Nuovo prodotto: la scadenza si precompila con la durata della tipologia per il tipo di contenitore scelto
function autoExpiry(form) {
  if (form.dataset.id) return;
  const exp = form.elements.expiry;
  if (exp.value && exp.dataset.auto !== '1') return;
  const l = lifeFor(catById(form.elements.categoryId.value), devById(form.elements.deviceId.value)?.type);
  if (!l) { if (exp.dataset.auto === '1') { exp.value = ''; exp.dataset.auto = ''; } return; }
  exp.value = isoOf(addLife(form.elements.loaded.value ? parseISO(form.elements.loaded.value) : today0(), l));
  exp.dataset.auto = '1';
  updateExpHint();
}

/* ------------------------------------------------- consumato / buttato / sposta */
// Il prodotto (o una parte) esce dall'inventario. outcome: consumed | discarded | delete (nessuna registrazione).
// Se la quantità è inferiore a quella presente, il resto resta dov'è. Lo storico non blocca mai l'operazione.
const qtyText = (it, q) => `${fmtNum(q)} ${it.unit || ''}`.trim();
const QTY_MODES = {
  consumed: { title: 'Consumato 😋', ok: 'Segna come consumato', toast: 'Consumato 😋' },
  discarded: { title: 'Buttato 🗑️', ok: 'Segna come buttato', toast: 'Buttato 🗑️' },
  delete: { title: 'Elimina senza registrare', ok: 'Elimina', toast: 'Eliminato' }
};

async function removeItem(it, outcome, q = it.qty) {
  q = Number(q);
  const total = Number(it.qty) || 0;
  const all = !(total > 0) || q >= total;
  if (all) await fb.deleteDoc(fb.doc(col('items'), it.id));
  else await fb.updateDoc(fb.doc(col('items'), it.id), { qty: Math.round((total - q) * 100) / 100, updatedAt: fb.serverTimestamp() });
  if (outcome !== 'delete') {
    fb.addDoc(col('history'), {
      name: it.name, qty: all ? total : q, unit: it.unit || '', categoryId: it.categoryId || '', deviceId: it.deviceId || '',
      outcome, by: userLabel(), at: fb.serverTimestamp()
    }).catch((e) => console.warn('Storico non registrato', e));
  }
  toast(`${QTY_MODES[outcome].toast}${all ? '' : ` · ${qtyText(it, q)}`}`);
}

// Chiede quanta quantità è coinvolta (default: tutta). Con quantità 1 o meno basta una conferma.
function askRemove(it, mode) {
  const m = QTY_MODES[mode];
  if (!((Number(it.qty) || 0) > 1)) {
    const txt = { consumed: `Segnare "${it.name}" come consumato 😋?`, discarded: `Buttare "${it.name}"?`, delete: `Eliminare "${it.name}" senza registrarlo nello storico?` }[mode];
    if (!confirm(txt)) return;
    removeItem(it, mode).then(closeModal).catch((err) => { console.error(err); toast('Operazione non riuscita'); });
    return;
  }
  openModal(`<h2>${m.title}</h2>
    <form data-form="qtyact" data-id="${esc(it.id)}" data-mode="${mode}">
      <p class="muted" style="margin:0 0 10px">${esc(it.name)}: ci sono ${esc(qtyText(it, it.qty))}</p>
      <div class="field"><label for="q-qty">Quantità (${esc(it.unit || 'pz')})</label>
        <input id="q-qty" type="number" name="qty" min="0" max="${esc(it.qty)}" step="any" inputmode="decimal" value="${esc(it.qty)}" required></div>
      <div class="muted small-text">Se indichi meno di ${esc(fmtNum(it.qty))}, il resto resta dov'è.</div>
      <div class="btns" style="margin-top:12px"><button class="btn ${mode === 'discarded' ? 'danger' : ''}" style="flex:2">${m.ok}</button>
        <button type="button" class="btn secondary" data-action="close">Annulla</button></div>
    </form>`);
  const f = document.getElementById('q-qty'); f.focus(); f.select();
}

function moveModal(it) {
  const others = state.devices;
  openModal(`<h2>Sposta “${esc(it.name)}”</h2>
    <form data-form="move" data-id="${esc(it.id)}">
      <div class="row">
        <div class="field"><label for="m-dev">Contenitore</label><select id="m-dev" name="deviceId">${others.map((d) => `<option value="${esc(d.id)}" ${d.id === it.deviceId ? 'selected' : ''}>${devIcon(d)} ${esc(d.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="m-shelf">Ripiano</label><select id="m-shelf" name="shelfId"></select></div>
      </div>
      ${(Number(it.qty) || 0) > 1 ? `<div class="field"><label for="m-qty">Quantità da spostare (${esc(it.unit || 'pz')}) — ce ne sono ${esc(fmtNum(it.qty))}</label>
        <input id="m-qty" type="number" name="qty" min="0" max="${esc(it.qty)}" step="any" inputmode="decimal" value="${esc(it.qty)}" required>
        <span class="muted small-text">Se ne sposti meno, il resto resta dov'è.</span></div>` : ''}
      <label class="check-line" id="m-recalc-wrap" hidden><input type="checkbox" name="recalc" checked> <span id="m-recalc-text"></span></label>
      <div class="btns" style="margin-top:12px"><button class="btn" style="flex:2">Sposta</button>
        <button type="button" class="btn secondary" data-action="close">Annulla</button></div>
    </form>`);
  fillMoveForm($modal.querySelector('form'), it, true);
}

function fillMoveForm(form, it, first) {
  const dev = devById(form.elements.deviceId.value);
  const shelf = form.elements.shelfId;
  const keep = first && dev?.id === it.deviceId ? it.shelfId : '';
  shelf.innerHTML = (dev?.shelves || []).map((s) => `<option value="${esc(s.id)}" ${s.id === keep ? 'selected' : ''}>${esc(s.name)}</option>`).join('') || '<option value="">—</option>';
  const l = lifeFor(catById(it.categoryId), dev?.type);
  const wrap = document.getElementById('m-recalc-wrap');
  wrap.hidden = !l || dev?.id === it.deviceId;
  if (l) document.getElementById('m-recalc-text').textContent = `Aggiorna la scadenza a ${fmtDate(isoOf(addLife(today0(), l)))} (${lifeText(l)} da oggi in ${dev.name}); se la togli resta ${it.expiry ? fmtDate(it.expiry) : 'senza scadenza'}`;
}

function fillItemSelects(form, selShelf, selCat) {
  const dev = devById(form.elements.deviceId.value);
  const shelf = form.elements.shelfId, cat = form.elements.categoryId;
  const prevShelf = selShelf ?? shelf.value, prevCat = selCat ?? cat.value;
  shelf.innerHTML = (dev?.shelves || []).map((s) => `<option value="${esc(s.id)}" ${s.id === prevShelf ? 'selected' : ''}>${esc(s.name)}</option>`).join('') || '<option value="">—</option>';
  const opt = (c) => `<option value="${esc(c.id)}" ${c.id === prevCat ? 'selected' : ''}>${esc(c.emoji)} ${esc(c.name)}</option>`;
  const mine = catsForDevice(dev?.id), mineIds = new Set(mine.map((c) => c.id));
  const others = state.categories.filter((c) => !mineIds.has(c.id));
  cat.innerHTML = '<option value="">— nessuna —</option>' + mine.map(opt).join('')
    + (others.length ? `<optgroup label="Altre tipologie">${others.map(opt).join('')}</optgroup>` : '');
}

function shelfRow(s) {
  return `<div class="list-row" data-shelf="${esc(s.id)}"><input type="text" value="${esc(s.name)}" placeholder="Nome ripiano" aria-label="Nome ripiano">
    <button type="button" class="icon-btn" data-action="shelf-up" aria-label="Sposta su" title="Sposta su">▲</button>
    <button type="button" class="icon-btn" data-action="shelf-down" aria-label="Sposta giù" title="Sposta giù">▼</button>
    <button type="button" class="icon-btn" data-action="shelf-del" aria-label="Rimuovi ripiano">✕</button></div>`;
}

function deviceModal(dev) {
  const isNew = !dev;
  dev = dev || { name: '', type: 'fridge', shelves: [1, 2, 3].map((n) => ({ id: rid(), name: `Ripiano ${n}` })) };
  openModal(`<h2>${isNew ? 'Nuovo contenitore' : 'Modifica contenitore'}</h2>
    <form data-form="device" data-id="${esc(dev.id || '')}">
      <div class="field"><label for="d-name">Nome</label><input id="d-name" type="text" name="name" value="${esc(dev.name)}" required placeholder="es. Frigo cucina"></div>
      <div class="field"><label for="d-type">Tipo</label><select id="d-type" name="type">
        <option value="fridge" ${dev.type === 'fridge' ? 'selected' : ''}>Frigo</option>
        <option value="freezer" ${dev.type === 'freezer' ? 'selected' : ''}>Freezer</option>
        <option value="pantry" ${dev.type === 'pantry' ? 'selected' : ''}>Dispensa / mobile</option></select></div>
      <div class="field"><label>Ripiani / cassetti (dall'alto verso il basso, usa ▲▼ per riordinarli)</label>
        <div id="shelf-list">${(dev.shelves || []).map(shelfRow).join('')}</div>
        <button type="button" class="btn small secondary" data-action="shelf-add" style="align-self:flex-start">+ Ripiano</button></div>
      <div class="btns"><button class="btn" style="flex:2">Salva</button>
        <button type="button" class="btn secondary" data-action="close">Annulla</button></div>
      ${isNew ? '' : `<div class="btns" style="margin-top:10px"><button type="button" class="btn danger" data-action="dev-delete" data-id="${esc(dev.id)}">Elimina contenitore</button></div>`}
    </form>`);
}

function categoryModal(cat) {
  const isNew = !cat;
  cat = cat || { emoji: '🍽️', name: '' };
  const ty = isNew ? [] : catTypes(cat);
  openModal(`<h2>${isNew ? 'Nuova tipologia' : 'Modifica tipologia'}</h2>
    <form data-form="category" data-id="${esc(cat.id || '')}">
      <div class="row"><div class="field" style="flex:1"><label for="c-emoji">Emoji</label><input id="c-emoji" type="text" name="emoji" value="${esc(cat.emoji)}" maxlength="4" required></div>
        <div class="field" style="flex:3"><label for="c-name">Nome</label><input id="c-name" type="text" name="name" value="${esc(cat.name)}" required placeholder="es. Formaggi"></div></div>
      <div class="field"><label>Disponibile per e durata di conservazione</label>
        <div class="type-list">${Object.entries(DEV).map(([t, v]) => { const l = cat.life?.[t] || {}; return `<div class="type-row">
          <label><input type="checkbox" name="types" value="${t}" ${ty.includes(t) ? 'checked' : ''}> ${v.icon} ${v.label}</label>
          <span class="life"><input type="number" name="life_n_${t}" min="0" max="999" step="1" inputmode="numeric" placeholder="—" value="${l.n || ''}" aria-label="Durata in ${v.label}">
            <select name="life_u_${t}" aria-label="Unità di durata in ${v.label}">${Object.entries(LIFE_UNITS).map(([u, n]) => `<option value="${u}" ${(l.u || 'd') === u ? 'selected' : ''}>${n}</option>`).join('')}</select></span></div>`; }).join('')}</div>
        <span class="muted small-text">Spunta i contenitori in cui questa tipologia è ammessa; per ciascuno puoi indicare quanto dura (es. frigo 3 giorni, freezer 6 mesi): la scadenza dei nuovi prodotti si precompila da qui. Nessuna spunta = tutti i contenitori, senza durata. La lista è la stessa in tutte le tue residenze.</span></div>
      <div class="btns"><button class="btn" style="flex:2">Salva</button>
        <button type="button" class="btn secondary" data-action="close">Annulla</button></div>
      ${isNew ? '' : `<div class="btns" style="margin-top:10px"><button type="button" class="btn danger" data-action="cat-delete" data-id="${esc(cat.id)}">Elimina tipologia</button></div>`}
    </form>`);
}

/* --------------------------------------------------------------- actions */
function authError(e) {
  const map = {
    'auth/invalid-credential': 'Email o password errati.',
    'auth/wrong-password': 'Email o password errati.',
    'auth/user-not-found': 'Email o password errati.',
    'auth/email-already-in-use': 'Esiste già un account con questa email.',
    'auth/weak-password': 'La password deve avere almeno 6 caratteri.',
    'auth/invalid-email': 'Email non valida.',
    'auth/too-many-requests': 'Troppi tentativi, riprova tra poco.',
    'auth/network-request-failed': 'Nessuna connessione.',
    'auth/unauthorized-domain': 'Dominio non autorizzato: aggiungilo in Firebase → Authentication → Impostazioni.'
  };
  return map[e.code] || e.message || 'Errore sconosciuto.';
}

const appUrl = () => location.origin + location.pathname.replace(/index\.html$/, '');

async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { window.prompt('Copia da qui:', text); }
}

function inviteText() {
  return `Ti invito in "${state.family.name}" su myFood.\n1) Apri ${appUrl()}\n2) Accedi e scegli "Entra con un codice"\n3) Codice residenza: ${state.family.inviteCode}`;
}

async function shareText(title, text) {
  if (navigator.share) { try { await navigator.share({ title, text }); } catch { /* annullato */ } }
  else await copyText(text, 'Copiato negli appunti');
}

async function addToShopping(name, qty = '') {
  const exists = state.shopping.some((s) => !s.done && s.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (exists) { toast('È già nella lista'); return false; }
  await fb.addDoc(col('shopping'), { name: name.trim(), qty, done: false, addedBy: userLabel(), createdAt: fb.serverTimestamp() });
  toast('Aggiunto alla spesa 🛒');
  return true;
}

function genCode() {
  const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 6 }, () => a[Math.floor(Math.random() * a.length)]).join('');
}

// Durate di conservazione di partenza (valori indicativi): l'utente le corregge dalle Impostazioni.
// Valgono solo per i contenitori ammessi dalla tipologia.
const DEFAULT_LIFE = {
  'piatti pronti': { fridge: [3, 'd'], freezer: [3, 'm'] }, carne: { fridge: [3, 'd'], freezer: [6, 'm'] }, pesce: { fridge: [2, 'd'], freezer: [3, 'm'] },
  dolci: { fridge: [4, 'd'], freezer: [3, 'm'], pantry: [5, 'd'] }, verdura: { fridge: [5, 'd'], freezer: [8, 'm'] },
  formaggi: { fridge: [2, 'w'] }, latticini: { fridge: [1, 'w'] }, bevande: { fridge: [2, 'w'], pantry: [6, 'm'] }, gelati: { freezer: [3, 'm'] },
  'pasta e cereali': { pantry: [12, 'm'] }, conserve: { pantry: [2, 'y'] }, snack: { pantry: [3, 'm'] }
};
function defaultLife(name, types) {
  const d = DEFAULT_LIFE[nz(name)] || {};
  return Object.fromEntries(Object.entries(d).filter(([t]) => (types || []).includes(t)).map(([t, [n, u]]) => [t, { n, u }]));
}

const DEFAULT_CATS = [
  ['🍱', 'Piatti pronti', ['fridge', 'freezer']], ['🥩', 'Carne', ['fridge', 'freezer']], ['🐟', 'Pesce', ['fridge', 'freezer']],
  ['🍰', 'Dolci', ['fridge', 'freezer', 'pantry']], ['🥬', 'Verdura', ['fridge', 'freezer']], ['🧀', 'Formaggi', ['fridge']],
  ['🥛', 'Latticini', ['fridge']], ['🥤', 'Bevande', ['fridge', 'pantry']], ['🍦', 'Gelati', ['freezer']],
  ['🍝', 'Pasta e cereali', ['pantry']], ['🥫', 'Conserve', ['pantry']], ['🍪', 'Snack', ['pantry']], ['📦', 'Altro', []]
].map(([emoji, name, types]) => ({ emoji, name, types, life: defaultLife(name, types) }));

// Tipologie create prima che esistessero le durate (campo "life" assente): si inizializzano una volta, poi sono dell'utente
async function applyDefaultLife(ids) {
  const data = await loadAllCategories(ids);
  for (const h of Object.keys(data)) {
    for (const c of data[h].cats.filter((x) => x.life === undefined)) {
      const life = defaultLife(c.name, typesIn(c, data[h].devs));
      await fb.updateDoc(fb.doc(db, 'families', h, 'categories', c.id), { life });
    }
  }
}

// --- Tipologie comuni a tutte le residenze dell'utente (allineate per nome)
async function loadAllCategories(ids) {
  const out = {};
  await Promise.all(ids.map(async (h) => {
    try {
      const [cs, ds] = await Promise.all([fb.getDocs(fb.collection(db, 'families', h, 'categories')), fb.getDocs(fb.collection(db, 'families', h, 'devices'))]);
      out[h] = { cats: cs.docs.map((d) => ({ id: d.id, ...d.data() })), devs: ds.docs.map((d) => ({ id: d.id, ...d.data() })) };
    } catch (e) { console.warn('Residenza non raggiungibile', h, e); }
  }));
  return out;
}

const typesIn = (c, devs) => c.types ?? (c.deviceIds?.length ? [...new Set(c.deviceIds.map((id) => devs.find((d) => d.id === id)?.type).filter(Boolean))] : []);

async function createCategoryIn(h, v, takenIds) {
  const id = 'n_' + keyOf(v.name);
  const ref = takenIds?.has(id) ? fb.doc(fb.collection(db, 'families', h, 'categories')) : fb.doc(db, 'families', h, 'categories', id);
  await fb.setDoc(ref, { emoji: v.emoji, name: v.name, types: v.types, life: v.life || {} });
}

// Aggiunge a ogni residenza le tipologie che hanno le altre (confronto per nome)
async function reconcileCategories(ids) {
  if (ids.length < 2) return;
  const data = await loadAllCategories(ids);
  const homes = Object.keys(data);
  if (homes.length < 2) return;
  const union = new Map();
  homes.forEach((h) => data[h].cats.forEach((c) => {
    const k = nz(c.name);
    if (k && !union.has(k)) union.set(k, { emoji: c.emoji, name: c.name, types: typesIn(c, data[h].devs), life: c.life || {} });
  }));
  for (const h of homes) {
    const have = new Set(data[h].cats.map((c) => nz(c.name)));
    const taken = new Set(data[h].cats.map((c) => c.id));
    for (const [k, v] of union) if (!have.has(k)) await createCategoryIn(h, v, taken);
  }
}

async function saveCategoryEverywhere(vals, old, curId) {
  const ids = state.userDoc?.homes || [];
  const data = await loadAllCategories(ids);
  const lookup = nz(old?.name ?? vals.name);
  for (const h of Object.keys(data)) {
    const match = (h === state.currentHomeId && curId) ? data[h].cats.find((c) => c.id === curId) : data[h].cats.find((c) => nz(c.name) === lookup);
    // niente merge: così le durate tolte dal modulo vengono davvero cancellate
    if (match) await fb.setDoc(fb.doc(db, 'families', h, 'categories', match.id), { emoji: vals.emoji, name: vals.name, types: vals.types, life: vals.life || {} });
    else await createCategoryIn(h, vals, new Set(data[h].cats.map((c) => c.id)));
  }
}

async function deleteCategoryEverywhere(cat) {
  const data = await loadAllCategories(state.userDoc?.homes || []);
  for (const h of Object.keys(data)) {
    for (const c of data[h].cats.filter((x) => nz(x.name) === nz(cat.name))) await fb.deleteDoc(fb.doc(db, 'families', h, 'categories', c.id));
  }
}

async function createHome(name) {
  const uid = state.user.uid;
  const code = genCode();
  const famRef = fb.doc(fb.collection(db, 'families'));
  await fb.setDoc(famRef, { name, ownerUid: uid, inviteCode: code, warnDays: 3, createdAt: fb.serverTimestamp() });
  await fb.setDoc(fb.doc(db, 'invites', code), { familyId: famRef.id, createdAt: fb.serverTimestamp() });
  await fb.setDoc(fb.doc(db, 'families', famRef.id, 'members', uid), { uid, joinCode: code, displayName: userLabel() });
  // contenitori e tipologie di partenza
  const batch = fb.writeBatch(db);
  const base = (n) => fb.collection(db, 'families', famRef.id, n);
  const mk = (n, type, order, shelves) => {
    const r = fb.doc(base('devices'));
    batch.set(r, { name: n, type, order, shelves: shelves.map((x) => ({ id: rid(), name: x })) });
    return r.id;
  };
  const fr = mk('Frigo', 'fridge', 0, ['Ripiano 1', 'Ripiano 2', 'Ripiano 3', 'Cassetto verdure']);
  const fz = mk('Freezer', 'freezer', 1, ['Cassetto 1', 'Cassetto 2', 'Cassetto 3']);
  const pa = mk('Dispensa', 'pantry', 2, ['Ripiano 1', 'Ripiano 2', 'Ripiano 3']);
  // stesse tipologie delle altre residenze (o quelle di partenza se è la prima)
  const baseCats = state.categories.length
    ? state.categories.map((c) => ({ emoji: c.emoji, name: c.name, types: catTypes(c), life: c.life || {} }))
    : DEFAULT_CATS;
  baseCats.forEach((c) => batch.set(fb.doc(base('categories'), 'n_' + keyOf(c.name)), { emoji: c.emoji, name: c.name, types: c.types, life: c.life || {} }));
  await batch.commit();
  state.wantHome = famRef.id;
  await fb.setDoc(fb.doc(db, 'users', uid), { homes: fb.arrayUnion(famRef.id) }, { merge: true });
}

async function joinHome(code) {
  code = code.trim().toUpperCase();
  const inv = await fb.getDoc(fb.doc(db, 'invites', code));
  if (!inv.exists()) throw new Error('Codice non valido.');
  const familyId = inv.data().familyId;
  const uid = state.user.uid;
  await fb.setDoc(fb.doc(db, 'families', familyId, 'members', uid), { uid, joinCode: code, displayName: userLabel() });
  state.wantHome = familyId;
  await fb.setDoc(fb.doc(db, 'users', uid), { homes: fb.arrayUnion(familyId) }, { merge: true });
}

async function leaveHome(id) {
  const name = state.homeInfo[id]?.name || 'questa residenza';
  if (!confirm(`Rimuovere "${name}" dalle tue residenze?\nI dati restano agli altri membri; potrai rientrare con il codice invito.`)) return;
  const uid = state.user.uid;
  if (id === state.currentHomeId) stopData();
  if (homeUnsubs[id]) { homeUnsubs[id](); delete homeUnsubs[id]; }
  delete state.homeInfo[id];
  await fb.setDoc(fb.doc(db, 'users', uid), { homes: fb.arrayRemove(id) }, { merge: true });
  await fb.deleteDoc(fb.doc(db, 'families', id, 'members', uid));
}

/* ------------------------------------------------ CSV: configurazione residenza */
const CSV_HEAD = ['sezione', 'nome', 'tipo', 'ripiani', 'emoji', 'disponibile_per', 'durata_frigo', 'durata_freezer', 'durata_dispensa'];
const TYPE_KEYS = Object.keys(DEV);
const TYPE_ALIAS = { frigo: 'fridge', fridge: 'fridge', freezer: 'freezer', congelatore: 'freezer', dispensa: 'pantry', pantry: 'pantry' };

const csvCell = (v) => {
  let t = String(v ?? '');
  if (/^[=+\-@]/.test(t)) t = "'" + t; // evita che i fogli di calcolo lo leggano come formula
  return /[";\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
};
const lifeCode = (l) => (l ? `${l.n}${l.u}` : '');
const parseLife = (t) => { const m = String(t || '').trim().toLowerCase().match(/^(\d{1,3})\s*([dwmy])$/); return m ? { n: Number(m[1]), u: m[2] } : null; };

function configToCsv() {
  const rows = [CSV_HEAD, ['residenza', state.family.name]];
  state.devices.forEach((d) => rows.push(['contenitore', d.name, d.type, (d.shelves || []).map((x) => x.name).join('|')]));
  state.categories.forEach((c) => rows.push(['tipologia', c.name, '', '', c.emoji, catTypes(c).join('|'), ...TYPE_KEYS.map((t) => lifeCode(lifeFor(c, t) && c.life[t]))]));
  return '\ufeff' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

function exportConfig() {
  const blob = new Blob([configToCsv()], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `myFood-${keyOf(state.family.name) || 'residenza'}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('CSV esportato');
}

function parseCsv(text) {
  text = text.replace(/^\ufeff/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const delim = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; rows.push(row); row = []; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

async function importConfig(file) {
  if (file.size > 300000) throw new Error('File troppo grande per una configurazione.');
  const rows = parseCsv(await file.text());
  if (rows.length > 600) throw new Error('Troppe righe nel file.');
  const head = rows.shift()?.map((h) => nz(h)) || [];
  const idx = (n) => head.indexOf(n);
  if (idx('sezione') < 0 || idx('nome') < 0) throw new Error('Il file non sembra una configurazione myFood (mancano le colonne “sezione” e “nome”).');
  const get = (r, n) => { const v = (r[idx(n)] ?? '').trim(); return /^'[=+\-@]/.test(v) ? v.slice(1) : v; };
  let homeName = null; const devs = [], cats = [], skipped = [];
  rows.forEach((r, i) => {
    const sec = nz(get(r, 'sezione')), name = get(r, 'nome').slice(0, 60);
    if (!name) return;
    if (sec === 'residenza') homeName = name;
    else if (sec === 'contenitore') {
      const type = TYPE_ALIAS[nz(get(r, 'tipo'))];
      if (!type) { skipped.push(`riga ${i + 2}: tipo non valido`); return; }
      const shelves = get(r, 'ripiani').split('|').map((x) => x.trim().slice(0, 60)).filter(Boolean).slice(0, 40);
      devs.push({ name, type, shelves });
    } else if (sec === 'tipologia') {
      const types = get(r, 'disponibile_per').split('|').map((x) => TYPE_ALIAS[nz(x)]).filter(Boolean);
      const life = {};
      TYPE_KEYS.forEach((t) => { const l = parseLife(get(r, `durata_${nz(DEV[t].label)}`)); if (l && types.includes(t)) life[t] = l; });
      cats.push({ emoji: (get(r, 'emoji') || '🍽️').slice(0, 8), name, types: [...new Set(types)], life });
    } else skipped.push(`riga ${i + 2}: sezione sconosciuta`);
  });
  if (!devs.length && !cats.length && !homeName) throw new Error('Nessun dato riconosciuto nel file.');
  const msg = `Importare in "${state.family.name}":\n• ${devs.length} contenitori (esistenti aggiornati per nome)\n• ${cats.length} tipologie (valide in tutte le tue residenze)`
    + (homeName && homeName !== state.family.name ? `\n• nome residenza → "${homeName}"` : '')
    + (skipped.length ? `\n\nSaltate ${skipped.length} righe (${skipped.slice(0, 3).join('; ')})` : '') + '\n\nNon viene cancellato nulla. Procedere?';
  if (!confirm(msg)) return;
  if (homeName && homeName !== state.family.name) await fb.updateDoc(fb.doc(db, 'families', fid()), { name: homeName });
  let order = state.devices.length;
  for (const d of devs) {
    const ex = state.devices.find((x) => nz(x.name) === nz(d.name));
    if (ex) {
      // ripiani riconosciuti per nome: mantengono l'id, quindi i prodotti restano dove sono; quelli non nel file restano in coda
      const old = ex.shelves || [];
      const merged = d.shelves.map((n) => old.find((s) => nz(s.name) === nz(n)) || { id: rid(), name: n });
      old.forEach((s) => { if (!merged.some((m) => m.id === s.id)) merged.push(s); });
      await fb.updateDoc(fb.doc(col('devices'), ex.id), { type: d.type, shelves: merged });
    } else await fb.addDoc(col('devices'), { name: d.name, type: d.type, order: order++, shelves: d.shelves.map((n) => ({ id: rid(), name: n })) });
  }
  for (const c of cats) await saveCategoryEverywhere(c, null, null);
  toast('Configurazione importata ✔️');
}

function homeModal() {
  state.onbErr = '';
  openModal(`<h2>Nuova residenza</h2>${homeForms()}<button type="button" class="btn ghost block" data-action="close">Chiudi</button>`);
}

async function onClick(e) {
  const nav = e.target.closest('[data-nav]');
  if (nav) { state.view = nav.dataset.nav; render(); window.scrollTo(0, 0); return; }
  if (e.target.classList.contains('overlay')) { closeModal(); return; }
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const id = el.dataset.id;
  const a = el.dataset.action;
  try {
    switch (a) {
      case 'close': closeModal(); break;
      case 'google':
        state.authErr = '';
        try { await fb.signInWithPopup(auth, new fb.GoogleAuthProvider()); }
        catch (err) {
          if (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment') {
            try { await fb.signInWithRedirect(auth, new fb.GoogleAuthProvider()); return; } catch (e2) { err = e2; }
          }
          if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') { state.authErr = authError(err); render(); }
        }
        break;
      case 'auth-toggle': state.authMode = state.authMode === 'login' ? 'register' : 'login'; state.authErr = ''; render(); break;
      case 'logout': await fb.signOut(auth); break;

      case 'sugg': applySuggestion(el.dataset.key); break;
      case 'qty-inc': case 'qty-dec': {
        const it = state.items.find((i) => i.id === id);
        if (!it) break;
        const next = Math.round(((Number(it.qty) || 0) + (a === 'qty-inc' ? stepOf(it) : -stepOf(it))) * 100) / 100;
        if (next <= 0) {
          if (confirm(`La quantità arriva a zero.\nSegnare "${it.name}" come consumato 😋?`)) await removeItem(it, 'consumed');
          break;
        }
        await fb.updateDoc(fb.doc(col('items'), id), { qty: next, updatedAt: fb.serverTimestamp() });
        break;
      }
      case 'item-del-row': { const it = state.items.find((i) => i.id === id); if (it) askRemove(it, 'discarded'); break; }
      case 'item-eat': { const it = state.items.find((i) => i.id === id); if (it) askRemove(it, 'consumed'); break; }
      case 'item-move': { const it = state.items.find((i) => i.id === id); if (it) moveModal(it); break; }
      case 'copy-link': await copyText(appUrl(), 'Link copiato'); break;
      case 'share-link': await shareText('myFood', appUrl()); break;
      case 'share-invite': await shareText('Invito a myFood', inviteText()); break;
      case 'home-config': setCurrent(id); state.view = 'homesettings'; render(); window.scrollTo(0, 0); break;
      case 'exp-add': {
        const f = document.getElementById('i-exp');
        const lo = document.getElementById('i-loaded');
        const d = f.value ? parseISO(f.value) : (lo && lo.value ? parseISO(lo.value) : today0());
        d.setDate(d.getDate() + Number(el.dataset.days));
        f.value = isoOf(d); f.dataset.auto = ''; updateExpHint(); break;
      }
      case 'exp-clear': { const f = document.getElementById('i-exp'); f.value = ''; f.dataset.auto = ''; updateExpHint(); break; }
      case 'home-new': homeModal(); break;
      case 'home-settings': state.view = 'homesettings'; render(); window.scrollTo(0, 0); break;
      case 'back-home': state.view = 'home'; render(); window.scrollTo(0, 0); break;
      case 'home-switch': setCurrent(id); state.view = 'home'; render(); break;
      case 'home-leave': await leaveHome(id); break;
      case 'set-device': state.deviceId = id; state.catFilter = ''; render(); break;
      case 'goto-device': state.deviceId = id; state.view = 'storage'; render(); break;

      case 'item-new': itemModal(); break;
      case 'item-edit': itemModal(state.items.find((i) => i.id === id)); break;
      case 'item-open': itemSheet(state.items.find((i) => i.id === id)); break;
      case 'layout':
        state.layout = el.dataset.l === 'list' ? 'list' : 'grid';
        try { localStorage.setItem('myfood-layout', state.layout); } catch (_) { /* facoltativo */ }
        render(); break;
      case 'item-shop': { const it = state.items.find((i) => i.id === id); if (it) await addToShopping(it.name); break; }
      case 'item-expired': { const it = state.items.find((i) => i.id === id); if (it) await addToShopping(it.name); break; }
      case 'item-delete': { const it = state.items.find((i) => i.id === id); if (it) askRemove(it, 'delete'); break; }

      case 'shop-toggle': await fb.updateDoc(fb.doc(col('shopping'), id), { done: el.checked }); break;
      case 'shop-del': await fb.deleteDoc(fb.doc(col('shopping'), id)); break;
      case 'shop-clear': {
        const b = fb.writeBatch(db);
        state.shopping.filter((s) => s.done).forEach((s) => b.delete(fb.doc(col('shopping'), s.id)));
        await b.commit(); break;
      }
      case 'shop-store': { const s = state.shopping.find((x) => x.id === id); if (s) itemModal({ name: s.name }, { fromShopId: s.id }); break; }

      case 'dev-new': deviceModal(); break;
      case 'dev-edit': deviceModal(devById(id)); break;
      case 'shelf-add': document.getElementById('shelf-list').insertAdjacentHTML('beforeend', shelfRow({ id: rid(), name: '' })); break;
      case 'shelf-del': el.closest('[data-shelf]').remove(); break;
      case 'shelf-up': case 'shelf-down': {
        const row = el.closest('[data-shelf]');
        const other = a === 'shelf-up' ? row.previousElementSibling : row.nextElementSibling;
        if (other) { if (a === 'shelf-up') other.before(row); else other.after(row); row.querySelector(`[data-action=${a}]`).focus(); }
        break;
      }
      case 'csv-export': exportConfig(); break;
      case 'csv-import': document.getElementById('csv-file').click(); break;
      case 'dev-delete': {
        const n = state.items.filter((i) => i.deviceId === id).length;
        if (!confirm(`Eliminare il contenitore${n ? ` e i suoi ${n} prodotti` : ''}?`)) break;
        const b = fb.writeBatch(db);
        state.items.filter((i) => i.deviceId === id).forEach((i) => b.delete(fb.doc(col('items'), i.id)));
        b.delete(fb.doc(col('devices'), id));
        await b.commit(); closeModal(); break;
      }
      case 'cat-new': categoryModal(); break;
      case 'cat-edit': categoryModal(catById(id)); break;
      case 'cat-delete':
        if (confirm('Eliminare la tipologia da tutte le residenze? I prodotti restano, senza tipologia.')) { await deleteCategoryEverywhere(catById(id)); closeModal(); toast('Eliminata'); }
        break;
      case 'copy-code':
        await copyText(state.family.inviteCode, 'Codice copiato');
        break;
    }
  } catch (err) { console.error(err); toast('Operazione non riuscita: ' + (err.message || err.code)); }
}

async function onSubmit(e) {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const fd = new FormData(form);
  const id = form.dataset.id;
  try {
    switch (form.dataset.form) {
      case 'auth': {
        state.busy = true; state.authErr = ''; render();
        try {
          const email = fd.get('email').trim(), pass = fd.get('password');
          if (state.authMode === 'register') {
            const cred = await fb.createUserWithEmailAndPassword(auth, email, pass);
            await fb.updateProfile(cred.user, { displayName: fd.get('displayName').trim() });
          } else await fb.signInWithEmailAndPassword(auth, email, pass);
        } catch (err) { state.authErr = authError(err); }
        state.busy = false; render(); break;
      }
      case 'create-family':
        state.busy = true; state.onbErr = ''; render();
        try { await createHome(fd.get('name').trim() || 'Casa'); closeModal(); }
        catch (err) { console.error(err); state.onbErr = 'Impossibile creare la residenza: ' + (err.message || err.code); toast(state.onbErr); }
        state.busy = false; render(); break;
      case 'join':
        state.busy = true; state.onbErr = ''; render();
        try { await joinHome(fd.get('code')); closeModal(); }
        catch (err) { console.error(err); state.onbErr = err.message.startsWith('Codice') ? err.message : 'Impossibile entrare: ' + (err.message || err.code); toast(state.onbErr); }
        state.busy = false; render(); break;

      case 'shop-add':
        await addToShopping(fd.get('name'), (fd.get('qty') || '').trim());
        form.reset(); form.elements.name.focus(); break;

      case 'item': {
        const data = {
          name: fd.get('name').trim(), qty: Number(fd.get('qty')) || 0, unit: fd.get('unit'),
          deviceId: fd.get('deviceId'), shelfId: fd.get('shelfId') || '', categoryId: fd.get('categoryId') || '',
          loaded: fd.get('loaded') || '', expiry: fd.get('expiry') || '', notes: fd.get('notes').trim(), updatedAt: fb.serverTimestamp()
        };
        if (id) await fb.updateDoc(fb.doc(col('items'), id), data);
        else {
          await fb.addDoc(col('items'), { ...data, addedBy: userLabel(), createdAt: fb.serverTimestamp() });
          await rememberProduct(data);
          if (form.dataset.fromShop) await fb.deleteDoc(fb.doc(col('shopping'), form.dataset.fromShop));
        }
        state.deviceId = data.deviceId;
        closeModal(); toast('Salvato ✔️'); break;
      }
      case 'qtyact': {
        const it = state.items.find((i) => i.id === id);
        if (!it) break;
        const q = Number(fd.get('qty'));
        if (!(q > 0) || q > Number(it.qty)) { toast(`Indica una quantità tra 0 e ${fmtNum(it.qty)}`); break; }
        await removeItem(it, form.dataset.mode, q);
        closeModal(); break;
      }
      case 'move': {
        const it = state.items.find((i) => i.id === id);
        if (!it) break;
        const total = Number(it.qty) || 0;
        const q = fd.get('qty') === null ? total : Number(fd.get('qty'));
        if (!(q > 0) || q > total) { toast(`Indica una quantità tra 0 e ${fmtNum(total)}`); break; }
        const dest = { deviceId: fd.get('deviceId'), shelfId: fd.get('shelfId') || '' };
        const l = lifeFor(catById(it.categoryId), devById(dest.deviceId)?.type);
        const expiry = fd.get('recalc') && l && dest.deviceId !== it.deviceId ? isoOf(addLife(today0(), l)) : (it.expiry || '');
        const all = q >= total;
        if (all && dest.deviceId === it.deviceId && dest.shelfId === (it.shelfId || '') && expiry === (it.expiry || '')) { closeModal(); break; }
        // se a destinazione c'è già lo stesso prodotto (stesso ripiano, unità, tipologia, carico e scadenza) le quantità si sommano
        const twin = state.items.find((x) => x.id !== it.id && x.deviceId === dest.deviceId && (x.shelfId || '') === dest.shelfId && nz(x.name) === nz(it.name)
          && (x.unit || '') === (it.unit || '') && (x.categoryId || '') === (it.categoryId || '') && (x.expiry || '') === expiry && (x.loaded || '') === (it.loaded || ''));
        const b = fb.writeBatch(db);
        const now = fb.serverTimestamp();
        if (twin) b.update(fb.doc(col('items'), twin.id), { qty: Math.round(((Number(twin.qty) || 0) + q) * 100) / 100, updatedAt: now });
        else if (!all) {
          const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = it;
          b.set(fb.doc(col('items')), { ...rest, qty: q, ...dest, expiry, createdAt: now, updatedAt: now });
        }
        if (all) { if (twin) b.delete(fb.doc(col('items'), it.id)); else b.update(fb.doc(col('items'), it.id), { ...dest, expiry, updatedAt: now }); }
        else b.update(fb.doc(col('items'), it.id), { qty: Math.round((total - q) * 100) / 100, updatedAt: now });
        await b.commit();
        closeModal(); toast(`Spostato in ${devById(dest.deviceId)?.name || 'altro contenitore'}${all ? '' : ` · ${qtyText(it, q)}`}`); break;
      }
      case 'device': {
        const shelves = [...form.querySelectorAll('[data-shelf]')]
          .map((r) => ({ id: r.dataset.shelf, name: r.querySelector('input').value.trim() })).filter((s) => s.name);
        const data = { name: fd.get('name').trim(), type: fd.get('type'), shelves };
        if (id) await fb.updateDoc(fb.doc(col('devices'), id), data);
        else await fb.addDoc(col('devices'), { ...data, order: state.devices.length });
        closeModal(); break;
      }
      case 'category': {
        const types = fd.getAll('types');
        const life = {};
        types.forEach((t) => { const n = Math.round(Number(fd.get(`life_n_${t}`))); if (n > 0) life[t] = { n, u: fd.get(`life_u_${t}`) }; });
        const vals = { emoji: fd.get('emoji').trim(), name: fd.get('name').trim(), types, life };
        await saveCategoryEverywhere(vals, id ? catById(id) : null, id);
        closeModal(); toast('Tipologia salvata in tutte le residenze'); break;
      }
    }
  } catch (err) { console.error(err); toast('Operazione non riuscita: ' + (err.message || err.code)); }
}

function onInput(e) {
  const t = e.target;
  if (t.id === 'search') { state.search = t.value; render(); }
  if (t.id === 'i-name') renderSuggestions();
}

async function onChange(e) {
  const t = e.target;
  if (t.id === 'i-exp') { t.dataset.auto = ''; updateExpHint(); return; }
  if (t.id === 'i-loaded' || t.id === 'i-cat') { autoExpiry(t.closest('form')); return; }
  if (t.name === 'deviceId' && t.closest('form[data-form=move]')) { const f = t.closest('form'); fillMoveForm(f, state.items.find((i) => i.id === f.dataset.id)); return; }
  if (t.id === 'csv-file') {
    const f = t.files?.[0]; t.value = '';
    if (f) { try { await importConfig(f); } catch (err) { console.error(err); toast(err.message || 'Importazione non riuscita'); } }
    return;
  }
  if (t.id === 'catfilter') { state.catFilter = t.value; render(); return; }
  if (t.id === 'homename') {
    const v = t.value.trim();
    if (v) { try { await fb.updateDoc(fb.doc(db, 'families', fid()), { name: v }); toast('Salvato'); } catch (err) { toast('Operazione non riuscita'); } }
    return;
  }
  if (t.id === 'warn') {
    const v = Math.max(0, Math.min(30, Number(t.value) || 0));
    try { await fb.setDoc(fb.doc(db, 'users', state.user.uid), { warnDays: v }, { merge: true }); toast('Salvato'); } catch (err) { toast('Operazione non riuscita'); }
    return;
  }
  if (t.name === 'deviceId' && t.closest('form[data-form=item]')) { const f = t.closest('form'); fillItemSelects(f); autoExpiry(f); }
}

document.addEventListener('click', onClick);
document.addEventListener('submit', onSubmit);
document.addEventListener('input', onInput);
document.addEventListener('change', onChange);

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW non registrato', e));
}

boot();
