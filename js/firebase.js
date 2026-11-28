// Inizializzazione Firebase (SDK modulare da CDN, nessun build necessario)
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithPopup, signInWithRedirect, GoogleAuthProvider,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, updateProfile
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, getDoc, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot,
  writeBatch, serverTimestamp, query, where, getDocs, arrayUnion, arrayRemove
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
  initializeAppCheck, ReCaptchaEnterpriseProvider
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app-check.js';
import { firebaseConfig, appCheckSiteKey } from './firebase-config.js';

export const configured = !String(firebaseConfig.apiKey).includes('INCOLLA_QUI');

let app = null, auth = null, db = null;
if (configured) {
  app = initializeApp(firebaseConfig);
  // App Check: le richieste a Firestore e Auth portano un token che prova che arrivano da questa app.
  // Va inizializzato prima di usare gli altri servizi. Senza chiave l'app funziona come prima.
  if (appCheckSiteKey) {
    // Solo in sviluppo locale: stampa in console un token di debug da registrare in Firebase → App Check.
    if (['localhost', '127.0.0.1'].includes(location.hostname)) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey), isTokenAutoRefreshEnabled: true });
  }
  auth = getAuth(app);
  auth.languageCode = 'it';
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  });
}

export {
  auth, db,
  onAuthStateChanged, signInWithPopup, signInWithRedirect, GoogleAuthProvider,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, updateProfile,
  doc, collection, getDoc, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot,
  writeBatch, serverTimestamp, query, where, getDocs, arrayUnion, arrayRemove
};
