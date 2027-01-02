// Optional Firebase Google Sign-In + Offline-first Firestore Cloud Sync controller.
// - Zero overhead for Guest (Local-only) or offline users: Firebase SDK is dynamically imported
//   from gstatic CDN only when configured and online.
// - Stores 1 compact document per user at `users/{uid}/sync/main` using Smart Merge so playing
//   on iPhone + Mac never overwrites either device's progress.
// - Debounces auto-sync (15s) to stay well within Firebase Spark Free tier quotas.

import { FIREBASE_CONFIG, isFirebaseConfigured } from './firebase-config.js';
import { mergeSyncPayloads, stripUndefined } from './sync-merge.js';

const FIREBASE_SDK_VER = '11.6.0';
const SYNC_DIRTY_KEY = 'hsk-vocab-sync-dirty';
const SYNC_LAST_AT_KEY = 'hsk-vocab-sync-last-at';
const SYNC_DEBOUNCE_MS = 15000;

function readKey(k){
  try { return localStorage.getItem(k); } catch (e) { return null; }
}
function writeKey(k, v){
  try {
    if (v === null || v === undefined) localStorage.removeItem(k);
    else localStorage.setItem(k, String(v));
  } catch (e) {}
}

export function createCloudSyncController(deps){
  let sdk = null;
  let app = null;
  let auth = null;
  let db = null;
  let currentUser = null;
  let syncState = isFirebaseConfigured() ? 'signed-out' : 'unconfigured';
  // states: 'unconfigured' | 'signed-out' | 'connecting' | 'syncing' | 'synced' | 'offline-queued' | 'error'
  let statusNote = '';
  let debounceTimer = null;
  let isSyncing = false;
  let initialized = false;
  let sdkPromise = null;
  let authListenerAttached = false;

  function emit(){
    if (typeof deps.onStatusChange === 'function') {
      deps.onStatusChange({
        configured: isFirebaseConfigured(),
        state: syncState,
        user: currentUser ? {
          uid: currentUser.uid,
          email: currentUser.email || '',
          displayName: currentUser.displayName || '',
          photoURL: currentUser.photoURL || '',
        } : null,
        dirty: readKey(SYNC_DIRTY_KEY) === '1',
        lastSyncedAt: Number(readKey(SYNC_LAST_AT_KEY)) || 0,
        note: statusNote,
      });
    }
  }

  async function ensureSdk(){
    if (sdk && auth && db) return true;
    if (!isFirebaseConfigured()) {
      syncState = 'unconfigured';
      emit();
      return false;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      syncState = currentUser ? 'offline-queued' : 'signed-out';
      statusNote = 'Offline — will connect when back online.';
      emit();
      return false;
    }
    if (sdkPromise) return sdkPromise;
    sdkPromise = (async () => {
      try {
        const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VER}`;
        const [appMod, authMod, fsMod] = await Promise.all([
          import(`${base}/firebase-app.js`),
          import(`${base}/firebase-auth.js`),
          import(`${base}/firebase-firestore.js`),
        ]);
        sdk = { appMod, authMod, fsMod };
        app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);
        auth = authMod.getAuth(app);
        db = fsMod.getFirestore(app);
        return true;
      } catch (err) {
        syncState = 'error';
        statusNote = 'Could not load Firebase SDK (check internet connection).';
        emit();
        return false;
      } finally {
        sdkPromise = null;
      }
    })();
    return sdkPromise;
  }

  function userDocRef(uid){
    return sdk.fsMod.doc(db, 'users', uid, 'sync', 'main');
  }

  async function syncNow({ forcePull = true } = {}){
    if (!currentUser) return { ok: false, reason: 'signed-out' };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      syncState = 'offline-queued';
      statusNote = 'Offline — changes saved locally and queued for sync.';
      emit();
      return { ok: false, reason: 'offline' };
    }
    if (isSyncing) return { ok: false, reason: 'busy' };
    const ready = await ensureSdk();
    if (!ready) return { ok: false, reason: 'sdk-unavailable' };

    clearTimeout(debounceTimer);
    debounceTimer = null;
    isSyncing = true;
    syncState = 'syncing';
    statusNote = '';
    emit();

    try {
      const ref = userDocRef(currentUser.uid);
      const localPayload = {
        ...deps.buildLocalPayload(),
        updatedAt: Date.now(),
      };

      let finalPayload = stripUndefined(localPayload);
      if (forcePull) {
        const snap = await sdk.fsMod.getDoc(ref);
        if (snap.exists()) {
          const remoteData = snap.data();
          finalPayload = mergeSyncPayloads(localPayload, remoteData, Date.now());
          deps.applyMergedPayload(finalPayload);
        }
      }

      await sdk.fsMod.setDoc(ref, finalPayload, { merge: false });
      writeKey(SYNC_DIRTY_KEY, null);
      writeKey(SYNC_LAST_AT_KEY, Date.now());
      syncState = 'synced';
      statusNote = '';
      emit();
      return { ok: true };
    } catch (err) {
      syncState = 'error';
      const code = (err && err.code) || '';
      statusNote = code === 'permission-denied'
        ? 'Firestore permission denied — check Security Rules in Firebase Console.'
        : 'Sync failed — your progress is safely stored locally.';
      emit();
      return { ok: false, error: err };
    } finally {
      isSyncing = false;
    }
  }

  function scheduleSync(){
    if (!isFirebaseConfigured()) return;
    writeKey(SYNC_DIRTY_KEY, '1');
    if (!currentUser) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      syncState = 'offline-queued';
      emit();
      return;
    }
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      syncNow({ forcePull: false });
    }, SYNC_DEBOUNCE_MS);
  }

  async function init(){
    if (initialized) return;
    initialized = true;
    emit();
    if (!isFirebaseConfigured()) return;

    window.addEventListener('online', () => {
      if (currentUser && readKey(SYNC_DIRTY_KEY) === '1') {
        syncNow({ forcePull: true });
      } else if (!authListenerAttached) {
        connectAuthListener();
      }
    });
    window.addEventListener('offline', () => {
      if (currentUser) {
        syncState = 'offline-queued';
        emit();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && currentUser && readKey(SYNC_DIRTY_KEY) === '1') {
        syncNow({ forcePull: false });
      }
    });

    await connectAuthListener();
  }

  function attachAuthListener(){
    if (authListenerAttached || !sdk || !auth) return;
    authListenerAttached = true;
    sdk.authMod.onAuthStateChanged(auth, async (user) => {
      currentUser = user || null;
      if (currentUser) {
        await syncNow({ forcePull: true });
      } else {
        clearTimeout(debounceTimer);
        debounceTimer = null;
        if (syncState !== 'connecting') {
          syncState = 'signed-out';
          statusNote = '';
          emit();
        }
      }
    });
  }

  async function connectAuthListener(){
    const ready = await ensureSdk();
    if (!ready) return;

    // Handle redirect return cleanly (e.g. if iOS Safari fell back to signInWithRedirect)
    try {
      await sdk.authMod.getRedirectResult(auth);
    } catch (err) {
      syncState = 'error';
      statusNote = 'Google sign-in could not complete — please try again.';
      emit();
    }

    attachAuthListener();
  }

  async function signInWithGoogle(){
    if (!isFirebaseConfigured()) {
      syncState = 'unconfigured';
      statusNote = 'Add your Firebase config in js/firebase-config.js first.';
      emit();
      return { ok: false };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      syncState = 'error';
      statusNote = 'Connect to the internet to sign in with Google.';
      emit();
      return { ok: false };
    }
    syncState = 'connecting';
    statusNote = '';
    emit();

    const ready = await ensureSdk();
    if (!ready) return { ok: false };
    attachAuthListener();

    const provider = new sdk.authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      await sdk.authMod.signInWithPopup(auth, provider);
      return { ok: true };
    } catch (err) {
      const code = (err && err.code) || '';
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        try {
          await sdk.authMod.signInWithRedirect(auth, provider);
          return { ok: true, redirected: true };
        } catch (redirErr) {
          syncState = 'error';
          statusNote = 'Sign-in redirect failed — try opening in Safari or Chrome.';
          emit();
          return { ok: false };
        }
      }
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        syncState = currentUser ? 'synced' : 'signed-out';
        statusNote = '';
        emit();
        return { ok: false, cancelled: true };
      }
      syncState = 'error';
      statusNote = code === 'auth/unauthorized-domain'
        ? 'Domain not authorized — add this domain in Firebase Auth → Authorized domains.'
        : `Google sign-in failed (${code || 'error'}).`;
      emit();
      return { ok: false };
    }
  }

  async function signOutUser(){
    if (!auth || !sdk) return;
    clearTimeout(debounceTimer);
    debounceTimer = null;
    try {
      // Flush pending local changes before signing out if online
      if (currentUser && readKey(SYNC_DIRTY_KEY) === '1' && navigator.onLine !== false) {
        await syncNow({ forcePull: false });
      }
      await sdk.authMod.signOut(auth);
    } catch (err) {
      syncState = 'error';
      statusNote = 'Could not sign out — please try again.';
      emit();
    }
  }

  async function deleteCloudAccount(){
    if (!currentUser || !auth || !sdk) return { ok: false };
    clearTimeout(debounceTimer);
    debounceTimer = null;
    syncState = 'syncing';
    statusNote = 'Deleting cloud data…';
    emit();

    const uid = currentUser.uid;
    try {
      await sdk.fsMod.deleteDoc(userDocRef(uid));
      try {
        await sdk.authMod.deleteUser(currentUser);
      } catch (delErr) {
        if (delErr && delErr.code === 'auth/requires-recent-login') {
          const provider = new sdk.authMod.GoogleAuthProvider();
          await sdk.authMod.reauthenticateWithPopup(currentUser, provider);
          await sdk.authMod.deleteUser(currentUser);
        } else {
          throw delErr;
        }
      }
      writeKey(SYNC_DIRTY_KEY, null);
      writeKey(SYNC_LAST_AT_KEY, null);
      currentUser = null;
      syncState = 'signed-out';
      statusNote = 'Cloud data and account deleted (local copy kept on this device).';
      emit();
      return { ok: true };
    } catch (err) {
      syncState = 'error';
      statusNote = 'Could not delete account right now — please try again.';
      emit();
      return { ok: false };
    }
  }

  return {
    init,
    signInWithGoogle,
    signOutUser,
    syncNow,
    scheduleSync,
    deleteCloudAccount,
  };
}
