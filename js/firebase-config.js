// Public Firebase Web App configuration for optional Google Sign-In & Cloud Sync.
// NOTE: Firebase client config values are intentionally public (not secrets); access control
// is enforced server-side by Firestore Security Rules (request.auth.uid == userId) and
// Firebase Auth Authorized Domains.

export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyD115SMe6eDkMoDA6oIQD5Xs_BLvwnGvMk',
  authDomain: 'hanzifox-6f9ec.firebaseapp.com',
  projectId: 'hanzifox-6f9ec',
  storageBucket: 'hanzifox-6f9ec.firebasestorage.app',
  messagingSenderId: '195323006332',
  appId: '1:195323006332:web:3f887bd565388c1ec628f9',
};

export const ADMIN_UIDS = [
  'PEEmh4B6NdaScIDZqWrePHb1Q682',
];

export function isAdminUid(uid, list = ADMIN_UIDS){
  return Boolean(uid && Array.isArray(list) && list.includes(uid));
}

export function isFirebaseConfigured(cfg = FIREBASE_CONFIG){
  return Boolean(
    cfg
    && typeof cfg.apiKey === 'string' && cfg.apiKey.trim().length > 10
    && typeof cfg.authDomain === 'string' && cfg.authDomain.trim().length > 3
    && typeof cfg.projectId === 'string' && cfg.projectId.trim().length > 2
    && typeof cfg.appId === 'string' && cfg.appId.trim().length > 5
  );
}
