// PWA installation prompt (Chrome/Edge/Android + iOS/macOS Safari guide) and live Offline banner.

export function isStandalonePwa(win = window, nav = navigator){
  try {
    return !!(
      (win.matchMedia && win.matchMedia('(display-mode: standalone)').matches)
      || nav.standalone === true
    );
  } catch (e) {
    return false;
  }
}

export function detectInstallPlatform(ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '')){
  const s = String(ua || '');
  const isIOS = /iPad|iPhone|iPod/.test(s) || (/Macintosh/.test(s) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
  if (isIOS) return 'ios';
  const isSafari = /Safari/.test(s) && !/Chrome|Chromium|Edg|OPR|Firefox/.test(s);
  if (isSafari && /Macintosh/.test(s)) return 'macos-safari';
  return 'chromium';
}

export function setupPwaController(){
  let deferredPrompt = null;
  const installBtns = Array.from(document.querySelectorAll('[data-pwa-install]'));
  const modal = document.getElementById('pwaInstallModal');
  const modalBody = document.getElementById('pwaInstallGuideBody');
  const modalCloseBtn = document.getElementById('pwaInstallCloseBtn');
  const offlineBanner = document.getElementById('offlineBanner');

  function syncInstallButtons(){
    const installed = isStandalonePwa();
    installBtns.forEach((btn) => btn.classList.toggle('hidden', installed));
  }

  function openGuideModal(){
    if (!modal || !modalBody) return;
    const platform = detectInstallPlatform();
    if (platform === 'ios') {
      modalBody.innerHTML = '<ol class="pwa-guide-steps">'
        + '<li>Tap the <b>Share</b> button at the bottom of Safari.</li>'
        + '<li>Scroll down and tap <b>Add to Home Screen</b>.</li>'
        + '<li>Tap <b>Add</b> — HanZi Quiz will open full-screen offline like a native app!</li>'
        + '</ol>';
    } else if (platform === 'macos-safari') {
      modalBody.innerHTML = '<ol class="pwa-guide-steps">'
        + '<li>In Safari\'s top menu bar, click <b>File → Add to Dock…</b></li>'
        + '<li>Click <b>Add</b> — HanZi Quiz will appear in your macOS Dock with the fox icon!</li>'
        + '</ol>';
    } else {
      modalBody.innerHTML = '<ol class="pwa-guide-steps">'
        + '<li>Click the <b>Install</b> icon in your browser\'s address bar (or menu → <b>Save and share → Install page as app</b>).</li>'
        + '<li>HanZi Quiz will open in its own window and work offline!</li>'
        + '</ol>';
    }
    modal.classList.remove('hidden');
  }

  function closeGuideModal(){
    if (modal) modal.classList.add('hidden');
  }

  installBtns.forEach((btn) => {
    btn.onclick = async () => {
      if (deferredPrompt) {
        try {
          deferredPrompt.prompt();
          await deferredPrompt.userChoice;
        } catch (e) {}
        deferredPrompt = null;
        syncInstallButtons();
      } else {
        openGuideModal();
      }
    };
  });

  if (modalCloseBtn) modalCloseBtn.onclick = closeGuideModal;
  if (modal) {
    modal.onclick = (e) => { if (e.target === modal) closeGuideModal(); };
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    syncInstallButtons();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    syncInstallButtons();
  });

  function syncOnlineStatus(){
    if (!offlineBanner) return;
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    offlineBanner.classList.toggle('hidden', online);
  }
  window.addEventListener('online', syncOnlineStatus);
  window.addEventListener('offline', syncOnlineStatus);

  syncInstallButtons();
  syncOnlineStatus();

  return { syncInstallButtons, syncOnlineStatus, closeGuideModal };
}
