// Frigo & Freezer — webapp mono-famiglia con Firebase (Auth + Firestore)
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
  user: null, userDoc: undefined, family: null,
  devices: [], categories: [], items: [], shopping: [],
  view: 'home', deviceId: null, search: '', catFilter: '',
  authMode: 'login', authErr: '', busy: false, onbErr: ''
};
let unsubs = [];       // listener dei dati della famiglia
let unsubUser = null;  // listener del documento utente
let subscribedFid = null;

const fid = () => state.userDoc?.familyId;
const col = (name) => fb.collection(db, 'families', fid(), name);
const devById = (id) => state.devices.find((d) => d.id === id);
const catById = (id) => state.categories.find((c) => c.id === id);
const warnDays = () => Number(state.family?.warnDays ?? 3);
const userLabel = () => state.user?.displayName || (state.user?.email || '').split('@')[0] || 'Utente';
const catsForDevice = (devId) => state.categories.filter((c) => !c.deviceIds?.length || c.deviceIds.includes(devId));

/* ------------------------------------------------------------------- boot */
function boot() {
  if (!fb.configured) { render(); return; }
  fb.onAuthStateChanged(auth, (user) => {
    state.user = user;
    stopAll();
    state.userDoc = undefined;
    if (!user) { render(); return; }
    render();
    unsubUser = fb.onSnapshot(fb.doc(db, 'users', user.uid), (snap) => {
      if (snap.metadata.hasPendingWrites) return; // aspetta la conferma del server
      state.userDoc = snap.exists() ? snap.data() : null;
      if (state.userDoc?.familyId) subscribeFamily(state.userDoc.familyId);
      render();
    }, (err) => { console.error(err); toast('Errore di accesso ai dati'); });
  });
}

function stopAll() {
  unsubs.forEach((u) => u());
  unsubs = [];
  if (unsubUser) { unsubUser(); unsubUser = null; }
  subscribedFid = null;
  Object.assign(state, { family: null, devices: [], categories: [], items: [], shopping: [], deviceId: null });
}

function subscribeFamily(familyId) {
  if (subscribedFid === familyId) return;
  subscribedFid = familyId;
  unsubs.forEach((u) => u());
  unsubs = [];
  const err = (e) => { console.error(e); toast('Errore nel caricamento dei dati'); };
  const listen = (name, key, sorter) => fb.onSnapshot(fb.collection(db, 'families', familyId, name), (snap) => {
    state[key] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (sorter) state[key].sort(sorter);
    render();
  }, err);
  unsubs.push(
    fb.onSnapshot(fb.doc(db, 'families', familyId), (s) => { state.family = s.exists() ? { id: s.id, ...s.data() } : null; render(); }, err),
    listen('devices', 'devices', (a, b) => (a.order ?? 0) - (b.order ?? 0)),
    listen('categories', 'categories', (a, b) => a.name.localeCompare(b.name, 'it')),
    listen('items', 'items'),
    listen('shopping', 'shopping', (a, b) => (a.createdAt?.seconds ?? 9e9) - (b.createdAt?.seconds ?? 9e9))
  );
}

/* ----------------------------------------------------------------- render */
function render() {
  const active = document.activeElement;
  const focusInfo = active && active.id ? { id: active.id, s: active.selectionStart, e: active.selectionEnd } : null;
  const scrollY = window.scrollY;

  if (!fb.configured) $app.innerHTML = viewSetup();
  else if (!state.user) $app.innerHTML = viewAuth();
  else if (state.userDoc === undefined) $app.innerHTML = '<p class="loading">Caricamento…</p>';
  else if (!state.userDoc?.familyId) $app.innerHTML = viewOnboarding();
  else if (!state.family) $app.innerHTML = '<p class="loading">Caricamento famiglia…</p>';
  else $app.innerHTML = viewMain();

  window.scrollTo(0, scrollY);
  if (focusInfo) {
    const el = document.getElementById(focusInfo.id);
    if (el) { el.focus(); try { el.setSelectionRange(focusInfo.s, focusInfo.e); } catch (_) { /* input non testuale */ } }
  }
}

/* ------------------------------------------------------------ views: auth */
function viewSetup() {
  return `<div class="auth"><div class="logo">🧊</div><h1>Frigo &amp; Freezer</h1>
    <div class="notice">Manca la configurazione di Firebase. Apri <b>js/firebase-config.js</b> e incolla i dati del tuo progetto
    (la guida è nel README).</div></div>`;
}

function viewAuth() {
  const reg = state.authMode === 'register';
  return `<div class="auth">
    <div class="logo">🧊</div><h1>Frigo &amp; Freezer</h1>
    <p class="lead">Scadenze, ripiani e spesa, condivisi in famiglia.</p>
    <button class="btn google block" data-action="google">Continua con Google</button>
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

function viewOnboarding() {
  return `<div class="auth">
    <div class="logo">🏠</div><h1>La tua famiglia</h1>
    <p class="lead">Ciao ${esc(userLabel())}! Crea la famiglia oppure entra in quella esistente con il codice invito.</p>
    <div class="err">${esc(state.onbErr)}</div>
    <div class="card">
      <h3>Crea una nuova famiglia</h3>
      <form data-form="create-family" style="margin-top:10px">
        <div class="field"><label for="f-name">Nome famiglia</label><input id="f-name" type="text" name="name" value="Casa nostra" required></div>
        <button class="btn block" ${state.busy ? 'disabled' : ''}>Crea (frigo e freezer pronti)</button>
      </form>
    </div>
    <div class="card">
      <h3>Entra con un codice</h3>
      <form data-form="join" style="margin-top:10px">
        <div class="field"><label for="j-code">Codice invito</label><input id="j-code" type="text" name="code" maxlength="8" autocapitalize="characters" placeholder="ABC123" required></div>
        <button class="btn secondary block" ${state.busy ? 'disabled' : ''}>Entra</button>
      </form>
    </div>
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
  const titles = { home: 'Panoramica', storage: 'Frigo e freezer', shopping: 'Lista della spesa', settings: 'Impostazioni' };
  const body = { home: viewHome, storage: viewStorage, shopping: viewShopping, settings: viewSettings }[state.view]();
  const nav = (v, ico, label, badge) => `<button class="${state.view === v ? 'active' : ''}" data-nav="${v}">
      <span class="ico">${ico}</span>${label}${badge ? `<span class="badge">${badge}</span>` : ''}</button>`;
  const pendingShop = state.shopping.filter((s) => !s.done).length;
  return `<div class="shell">
    <div class="topbar"><div><h1>${titles[state.view]}</h1><div class="sub">${esc(state.family.name)}</div></div></div>
    ${body}
  </div>
  ${(state.view === 'home' || state.view === 'storage') && state.devices.length ? '<button class="fab" data-action="item-new" aria-label="Aggiungi prodotto">+</button>' : ''}
  <nav class="nav"><div class="nav-inner">
    ${nav('home', '🏠', 'Home', expired.length || '')}
    ${nav('storage', '🧊', 'Dispensa')}
    ${nav('shopping', '🛒', 'Spesa', pendingShop || '')}
    ${nav('settings', '⚙️', 'Impostazioni')}
  </div></nav>`;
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

function itemRow(it, showLoc) {
  const cat = catById(it.categoryId);
  const dev = devById(it.deviceId);
  const shelf = dev?.shelves?.find((s) => s.id === it.shelfId);
  const d = daysLeft(it.expiry);
  const expired = d !== null && d < 0;
  const qty = it.qty ? `${it.qty} ${it.unit || ''}`.trim() : '';
  const meta = [qty, cat ? cat.name : '', showLoc && dev ? `${dev.name}${shelf ? ' · ' + shelf.name : ''}` : ''].filter(Boolean).join(' · ');
  return `<div class="item">
    <div class="emoji">${cat ? esc(cat.emoji) : '🍽️'}</div>
    <div class="main" data-action="item-edit" data-id="${esc(it.id)}">
      <div class="name">${esc(it.name)}</div><div class="meta">${esc(meta)}</div>
    </div>
    <div class="side">${expiryPill(it)}
      ${expired
        ? `<button class="btn small danger" data-action="item-expired" data-id="${esc(it.id)}">🛒 Alla spesa</button>`
        : `<button class="icon-btn" data-action="item-shop" data-id="${esc(it.id)}" title="Aggiungi alla spesa" aria-label="Aggiungi alla spesa">🛒</button>`}
    </div>
  </div>`;
}

function viewHome() {
  const { expired, soon } = alertItems();
  const block = (title, list) => list.length
    ? `<div class="section-title">${title}</div><div class="shelf-box" style="border-left-color:${title.startsWith('Scad') ? 'var(--bad)' : 'var(--warn)'}">${list.map((i) => itemRow(i, true)).join('')}</div>` : '';
  const perDevice = state.devices.map((d) => {
    const n = state.items.filter((i) => i.deviceId === d.id).length;
    return `<div class="stat" data-action="goto-device" data-id="${esc(d.id)}" style="cursor:pointer"><b>${d.type === 'freezer' ? '❄️' : '🧊'} ${n}</b><span>${esc(d.name)}</span></div>`;
  }).join('');
  return `<div class="stats">
      <div class="stat bad"><b>${expired.length}</b><span>scaduti</span></div>
      <div class="stat warn"><b>${soon.length}</b><span>in scadenza (≤ ${warnDays()} g)</span></div>
      <div class="stat"><b>${state.items.length}</b><span>prodotti totali</span></div>
    </div>
    ${perDevice ? `<div class="stats" style="grid-template-columns:repeat(${Math.min(state.devices.length, 3)},1fr)">${perDevice}</div>` : ''}
    ${block('Scaduti', expired)}${block('In scadenza', soon)}
    ${!expired.length && !soon.length ? '<div class="empty">✅ Niente da consumare con urgenza.</div>' : ''}`;
}

function viewStorage() {
  if (!state.devices.length) return '<div class="empty">Nessun dispositivo. Aggiungine uno da Impostazioni.</div>';
  if (!devById(state.deviceId)) state.deviceId = state.devices[0].id;
  const dev = devById(state.deviceId);
  const q = state.search.trim().toLowerCase();
  const cats = catsForDevice(dev.id);
  let items = state.items.filter((i) => i.deviceId === dev.id);
  if (q) items = items.filter((i) => i.name.toLowerCase().includes(q));
  if (state.catFilter) items = items.filter((i) => i.categoryId === state.catFilter);
  const byExp = (a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999') || a.name.localeCompare(b.name, 'it');
  const filtering = q || state.catFilter;

  const shelfIds = new Set((dev.shelves || []).map((s) => s.id));
  const groups = (dev.shelves || []).map((s) => ({ name: s.name, items: items.filter((i) => i.shelfId === s.id).sort(byExp) }));
  const loose = items.filter((i) => !shelfIds.has(i.shelfId)).sort(byExp);
  if (loose.length) groups.push({ name: 'Senza ripiano', items: loose });

  const cls = dev.type === 'freezer' ? 'freezer' : '';
  const shelvesHtml = groups.filter((g) => !filtering || g.items.length).map((g) => `
    <div class="shelf"><div class="shelf-head"><h3>${esc(g.name)}</h3><span class="count">${g.items.length} prodott${g.items.length === 1 ? 'o' : 'i'}</span></div>
    <div class="shelf-box ${cls}">${g.items.length ? g.items.map((i) => itemRow(i, false)).join('') : '<div class="empty">Vuoto</div>'}</div></div>`).join('');

  return `<div class="chips">${state.devices.map((d) =>
      `<button class="chip ${d.type === 'freezer' ? 'freezer' : ''} ${d.id === dev.id ? 'active' : ''}" data-action="set-device" data-id="${esc(d.id)}">${d.type === 'freezer' ? '❄️' : '🧊'} ${esc(d.name)}</button>`).join('')}</div>
    <div class="row" style="margin:4px 0 6px">
      <input id="search" type="search" placeholder="Cerca prodotto…" value="${esc(state.search)}" style="flex:2">
      <select id="catfilter" style="flex:1"><option value="">Tutte</option>${cats.map((c) => `<option value="${esc(c.id)}" ${c.id === state.catFilter ? 'selected' : ''}>${esc(c.emoji)} ${esc(c.name)}</option>`).join('')}</select>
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

function viewSettings() {
  const devs = state.devices.map((d) => `<div class="list-row"><span style="font-size:1.4rem">${d.type === 'freezer' ? '❄️' : '🧊'}</span>
      <div class="grow"><b>${esc(d.name)}</b><div class="muted small-text">${d.type === 'freezer' ? 'Freezer' : 'Frigo'} · ${(d.shelves || []).length} ripiani</div></div>
      <button class="btn small secondary" data-action="dev-edit" data-id="${esc(d.id)}">Modifica</button></div>`).join('');
  const cats = state.categories.map((c) => {
    const where = c.deviceIds?.length ? c.deviceIds.map((id) => devById(id)?.name).filter(Boolean).join(', ') : 'tutti i dispositivi';
    return `<div class="list-row"><span style="font-size:1.4rem">${esc(c.emoji)}</span>
      <div class="grow"><b>${esc(c.name)}</b><div class="muted small-text">${esc(where)}</div></div>
      <button class="btn small secondary" data-action="cat-edit" data-id="${esc(c.id)}">Modifica</button></div>`;
  }).join('');
  return `<div class="section-title">Dispositivi e ripiani</div>
    <div class="card">${devs || '<div class="muted">Nessun dispositivo</div>'}
      <button class="btn secondary block" style="margin-top:10px" data-action="dev-new">+ Aggiungi frigo o freezer</button></div>
    <div class="section-title">Tipologie di alimenti</div>
    <div class="card">${cats || '<div class="muted">Nessuna categoria</div>'}
      <button class="btn secondary block" style="margin-top:10px" data-action="cat-new">+ Aggiungi tipologia</button></div>
    <div class="section-title">Avvisi</div>
    <div class="card"><div class="field" style="margin:0"><label for="warn">Segnala i prodotti in scadenza entro (giorni)</label>
      <input id="warn" type="number" min="0" max="30" value="${warnDays()}"></div></div>
    <div class="section-title">Famiglia</div>
    <div class="card"><div class="muted small-text">Condividi questo codice con chi deve entrare in “${esc(state.family.name)}”:</div>
      <div class="code-box">${esc(state.family.inviteCode)}</div>
      <button class="btn secondary block" data-action="copy-code">Copia codice</button></div>
    <div class="section-title">Account</div>
    <div class="card"><div class="muted small-text" style="margin-bottom:10px">${esc(state.user.email || '')}</div>
      <button class="btn danger block" data-action="logout">Esci</button></div>`;
}

/* ---------------------------------------------------------------- modals */
function openModal(html) { $modal.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`; }
function closeModal() { $modal.innerHTML = ''; }

function itemModal(item = {}, opts = {}) {
  const isNew = !item.id;
  const devId = item.deviceId || (devById(state.deviceId) ? state.deviceId : state.devices[0]?.id);
  openModal(`<h2>${isNew ? 'Nuovo prodotto' : 'Modifica prodotto'}</h2>
    <form data-form="item" data-id="${esc(item.id || '')}" data-from-shop="${esc(opts.fromShopId || '')}">
      <div class="field"><label for="i-name">Nome</label><input id="i-name" type="text" name="name" value="${esc(item.name || '')}" required autocomplete="off"></div>
      <div class="row">
        <div class="field"><label for="i-qty">Quantità</label><input id="i-qty" type="number" name="qty" min="0" step="any" value="${esc(item.qty ?? 1)}"></div>
        <div class="field"><label for="i-unit">Unità</label><select id="i-unit" name="unit">${UNITS.map((u) => `<option ${u === (item.unit || 'pz') ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
      </div>
      <div class="field"><label for="i-dev">Dove</label><select id="i-dev" name="deviceId">${state.devices.map((d) => `<option value="${esc(d.id)}" ${d.id === devId ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
      <div class="row">
        <div class="field"><label for="i-shelf">Ripiano</label><select id="i-shelf" name="shelfId"></select></div>
        <div class="field"><label for="i-cat">Tipologia</label><select id="i-cat" name="categoryId"></select></div>
      </div>
      <div class="field"><label for="i-exp">Scadenza</label><input id="i-exp" type="date" name="expiry" value="${esc(item.expiry || '')}"></div>
      <div class="field"><label for="i-notes">Note</label><textarea id="i-notes" name="notes" rows="2">${esc(item.notes || '')}</textarea></div>
      <div class="btns">
        <button class="btn" style="flex:2">Salva</button>
        <button type="button" class="btn secondary" data-action="close">Annulla</button>
      </div>
      ${isNew ? '' : `<div class="btns" style="margin-top:10px">
        <button type="button" class="btn secondary" data-action="item-shop" data-id="${esc(item.id)}">🛒 Alla spesa</button>
        <button type="button" class="btn danger" data-action="item-delete" data-id="${esc(item.id)}">Elimina</button></div>`}
    </form>`);
  fillItemSelects($modal.querySelector('form'), item.shelfId, item.categoryId);
}

function fillItemSelects(form, selShelf, selCat) {
  const dev = devById(form.elements.deviceId.value);
  const shelf = form.elements.shelfId, cat = form.elements.categoryId;
  const prevShelf = selShelf ?? shelf.value, prevCat = selCat ?? cat.value;
  shelf.innerHTML = (dev?.shelves || []).map((s) => `<option value="${esc(s.id)}" ${s.id === prevShelf ? 'selected' : ''}>${esc(s.name)}</option>`).join('') || '<option value="">—</option>';
  cat.innerHTML = '<option value="">— nessuna —</option>' + catsForDevice(dev?.id).map((c) => `<option value="${esc(c.id)}" ${c.id === prevCat ? 'selected' : ''}>${esc(c.emoji)} ${esc(c.name)}</option>`).join('');
}

function shelfRow(s) {
  return `<div class="list-row" data-shelf="${esc(s.id)}"><input type="text" value="${esc(s.name)}" placeholder="Nome ripiano" aria-label="Nome ripiano">
    <button type="button" class="icon-btn" data-action="shelf-del" aria-label="Rimuovi ripiano">✕</button></div>`;
}

function deviceModal(dev) {
  const isNew = !dev;
  dev = dev || { name: '', type: 'fridge', shelves: [1, 2, 3].map((n) => ({ id: rid(), name: `Ripiano ${n}` })) };
  openModal(`<h2>${isNew ? 'Nuovo dispositivo' : 'Modifica dispositivo'}</h2>
    <form data-form="device" data-id="${esc(dev.id || '')}">
      <div class="field"><label for="d-name">Nome</label><input id="d-name" type="text" name="name" value="${esc(dev.name)}" required placeholder="es. Frigo cucina"></div>
      <div class="field"><label for="d-type">Tipo</label><select id="d-type" name="type">
        <option value="fridge" ${dev.type === 'fridge' ? 'selected' : ''}>Frigo</option>
        <option value="freezer" ${dev.type === 'freezer' ? 'selected' : ''}>Freezer</option></select></div>
      <div class="field"><label>Ripiani / cassetti (dall'alto verso il basso)</label>
        <div id="shelf-list">${(dev.shelves || []).map(shelfRow).join('')}</div>
        <button type="button" class="btn small secondary" data-action="shelf-add" style="align-self:flex-start">+ Ripiano</button></div>
      <div class="btns"><button class="btn" style="flex:2">Salva</button>
        <button type="button" class="btn secondary" data-action="close">Annulla</button></div>
      ${isNew ? '' : `<div class="btns" style="margin-top:10px"><button type="button" class="btn danger" data-action="dev-delete" data-id="${esc(dev.id)}">Elimina dispositivo</button></div>`}
    </form>`);
}

function categoryModal(cat) {
  const isNew = !cat;
  cat = cat || { emoji: '🍽️', name: '', deviceIds: [] };
  openModal(`<h2>${isNew ? 'Nuova tipologia' : 'Modifica tipologia'}</h2>
    <form data-form="category" data-id="${esc(cat.id || '')}">
      <div class="row"><div class="field" style="flex:1"><label for="c-emoji">Emoji</label><input id="c-emoji" type="text" name="emoji" value="${esc(cat.emoji)}" maxlength="4" required></div>
        <div class="field" style="flex:3"><label for="c-name">Nome</label><input id="c-name" type="text" name="name" value="${esc(cat.name)}" required placeholder="es. Formaggi"></div></div>
      <div class="field"><label>Disponibile per</label>
        <div class="check-grid">${state.devices.map((d) => `<label><input type="checkbox" name="deviceIds" value="${esc(d.id)}" ${cat.deviceIds?.includes(d.id) ? 'checked' : ''}> ${esc(d.name)}</label>`).join('')}</div>
        <span class="muted small-text">Nessuna selezione = tutti i dispositivi.</span></div>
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

async function createFamily(name) {
  const uid = state.user.uid;
  const code = genCode();
  const famRef = fb.doc(fb.collection(db, 'families'));
  await fb.setDoc(famRef, { name, ownerUid: uid, inviteCode: code, warnDays: 3, createdAt: fb.serverTimestamp() });
  await fb.setDoc(fb.doc(db, 'invites', code), { familyId: famRef.id, createdAt: fb.serverTimestamp() });
  await fb.setDoc(fb.doc(db, 'users', uid), { familyId: famRef.id, joinCode: code, displayName: userLabel(), email: state.user.email || '' });
  // dispositivi e tipologie di partenza
  const batch = fb.writeBatch(db);
  const base = (n) => fb.collection(db, 'families', famRef.id, n);
  const fr = fb.doc(base('devices')), fz = fb.doc(base('devices'));
  batch.set(fr, { name: 'Frigo', type: 'fridge', order: 0, shelves: ['Ripiano 1', 'Ripiano 2', 'Ripiano 3', 'Cassetto verdure'].map((n) => ({ id: rid(), name: n })) });
  batch.set(fz, { name: 'Freezer', type: 'freezer', order: 1, shelves: ['Cassetto 1', 'Cassetto 2', 'Cassetto 3'].map((n) => ({ id: rid(), name: n })) });
  const both = [fr.id, fz.id], onlyFr = [fr.id], onlyFz = [fz.id];
  [['🍱', 'Piatti pronti', both], ['🥩', 'Carne', both], ['🐟', 'Pesce', both], ['🍰', 'Dolci', both], ['🥬', 'Verdura', both],
    ['🧀', 'Formaggi', onlyFr], ['🥛', 'Latticini', onlyFr], ['🥤', 'Bevande', onlyFr], ['🍦', 'Gelati', onlyFz], ['📦', 'Altro', both]]
    .forEach(([emoji, n, deviceIds]) => batch.set(fb.doc(base('categories')), { emoji, name: n, deviceIds }));
  await batch.commit();
}

async function joinFamily(code) {
  code = code.trim().toUpperCase();
  const inv = await fb.getDoc(fb.doc(db, 'invites', code));
  if (!inv.exists()) throw new Error('Codice non valido.');
  await fb.setDoc(fb.doc(db, 'users', state.user.uid), {
    familyId: inv.data().familyId, joinCode: code, displayName: userLabel(), email: state.user.email || ''
  });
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
        catch (err) { if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') { state.authErr = authError(err); render(); } }
        break;
      case 'auth-toggle': state.authMode = state.authMode === 'login' ? 'register' : 'login'; state.authErr = ''; render(); break;
      case 'logout': await fb.signOut(auth); break;

      case 'set-device': state.deviceId = id; state.catFilter = ''; render(); break;
      case 'goto-device': state.deviceId = id; state.view = 'storage'; render(); break;

      case 'item-new': itemModal(); break;
      case 'item-edit': itemModal(state.items.find((i) => i.id === id)); break;
      case 'item-shop': { const it = state.items.find((i) => i.id === id); if (it) await addToShopping(it.name); break; }
      case 'item-expired': {
        const it = state.items.find((i) => i.id === id);
        if (!it) break;
        await addToShopping(it.name);
        if (confirm(`Aggiunto alla spesa.\nVuoi anche rimuovere "${it.name}" da frigo/freezer?`)) await fb.deleteDoc(fb.doc(col('items'), id));
        break;
      }
      case 'item-delete':
        if (confirm('Eliminare questo prodotto?')) { await fb.deleteDoc(fb.doc(col('items'), id)); closeModal(); toast('Eliminato'); }
        break;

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
      case 'dev-delete': {
        const n = state.items.filter((i) => i.deviceId === id).length;
        if (!confirm(`Eliminare il dispositivo${n ? ` e i suoi ${n} prodotti` : ''}?`)) break;
        const b = fb.writeBatch(db);
        state.items.filter((i) => i.deviceId === id).forEach((i) => b.delete(fb.doc(col('items'), i.id)));
        b.delete(fb.doc(col('devices'), id));
        await b.commit(); closeModal(); break;
      }
      case 'cat-new': categoryModal(); break;
      case 'cat-edit': categoryModal(catById(id)); break;
      case 'cat-delete':
        if (confirm('Eliminare la tipologia? I prodotti restano, senza tipologia.')) { await fb.deleteDoc(fb.doc(col('categories'), id)); closeModal(); }
        break;
      case 'copy-code':
        try { await navigator.clipboard.writeText(state.family.inviteCode); toast('Codice copiato'); } catch { toast(state.family.inviteCode); }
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
        try { await createFamily(fd.get('name').trim() || 'Casa nostra'); } catch (err) { console.error(err); state.onbErr = 'Impossibile creare la famiglia: ' + (err.message || err.code); }
        state.busy = false; render(); break;
      case 'join':
        state.busy = true; state.onbErr = ''; render();
        try { await joinFamily(fd.get('code')); } catch (err) { console.error(err); state.onbErr = err.message.startsWith('Codice') ? err.message : 'Impossibile entrare: ' + (err.message || err.code); }
        state.busy = false; render(); break;

      case 'shop-add':
        await addToShopping(fd.get('name'), (fd.get('qty') || '').trim());
        form.reset(); form.elements.name.focus(); break;

      case 'item': {
        const data = {
          name: fd.get('name').trim(), qty: Number(fd.get('qty')) || 0, unit: fd.get('unit'),
          deviceId: fd.get('deviceId'), shelfId: fd.get('shelfId') || '', categoryId: fd.get('categoryId') || '',
          expiry: fd.get('expiry') || '', notes: fd.get('notes').trim(), updatedAt: fb.serverTimestamp()
        };
        if (id) await fb.updateDoc(fb.doc(col('items'), id), data);
        else {
          await fb.addDoc(col('items'), { ...data, addedBy: userLabel(), createdAt: fb.serverTimestamp() });
          if (form.dataset.fromShop) await fb.deleteDoc(fb.doc(col('shopping'), form.dataset.fromShop));
        }
        state.deviceId = data.deviceId;
        closeModal(); toast('Salvato ✔️'); break;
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
        const data = { emoji: fd.get('emoji').trim(), name: fd.get('name').trim(), deviceIds: fd.getAll('deviceIds') };
        if (id) await fb.updateDoc(fb.doc(col('categories'), id), data);
        else await fb.addDoc(col('categories'), data);
        closeModal(); break;
      }
    }
  } catch (err) { console.error(err); toast('Operazione non riuscita: ' + (err.message || err.code)); }
}

function onInput(e) {
  const t = e.target;
  if (t.id === 'search') { state.search = t.value; render(); }
}

async function onChange(e) {
  const t = e.target;
  if (t.id === 'catfilter') { state.catFilter = t.value; render(); return; }
  if (t.id === 'warn') {
    const v = Math.max(0, Math.min(30, Number(t.value) || 0));
    try { await fb.updateDoc(fb.doc(db, 'families', fid()), { warnDays: v }); toast('Salvato'); } catch (err) { toast('Operazione non riuscita'); }
    return;
  }
  if (t.name === 'deviceId' && t.closest('form[data-form=item]')) fillItemSelects(t.closest('form'));
}

document.addEventListener('click', onClick);
document.addEventListener('submit', onSubmit);
document.addEventListener('input', onInput);
document.addEventListener('change', onChange);

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW non registrato', e));
}

boot();
