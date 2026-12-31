// PWA installation prompt (Chrome/Edge/Android + iOS/Android/Mac/Windows guide) and live Offline banner.

const IOS_SHARE_SVG = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 8 5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>';

const PLATFORM_TABS = [
  { id: 'ios', label: 'iOS' },
  { id: 'android', label: 'Android' },
  { id: 'mac', label: 'Mac' },
  { id: 'windows', label: 'Windows' },
];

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

export function detectDeviceTab(ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '')){
  const s = String(ua || '');
  if (/iPad|iPhone|iPod/.test(s) || (/Macintosh/.test(s) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/Android/i.test(s)) return 'android';
  if (/Macintosh|Mac OS X/i.test(s)) return 'mac';
  return 'windows';
}

function buildPlatformGuideHTML(tabId, th){
  if (tabId === 'ios') {
    const shareBadge = `<span class="pwa-share-chip">${IOS_SHARE_SVG} ${th ? 'แชร์ (Share)' : 'Share'}</span>`;
    return th
      ? '<ol class="pwa-guide-steps">'
        + `<li>เปิดเว็บนี้ใน <b>Safari</b> แล้วแตะปุ่ม ${shareBadge} ที่แถบด้านล่าง (หรือมุมขวาบนหากใช้ Chrome)</li>`
        + '<li>เลื่อนลงแล้วแตะ <b>เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)</b></li>'
        + '<li>แตะ <b>เพิ่ม (Add)</b> — แอปจะขึ้นบนหน้าจอโฮมและใช้งานแบบเต็มจอออฟไลน์ได้ทันที</li>'
        + '</ol>'
        + '<p class="pwa-guide-note">หมายเหตุ: หากเปิดลิงก์จากใน LINE / Facebook แนะนำให้คัดลอกลิงก์ไปเปิดใน Safari ก่อนครับ</p>'
        + '<button type="button" class="outline-btn pwa-copy-link-btn" id="pwaCopyLinkBtn">🔗 คัดลอกลิงก์ไปเปิดใน Safari</button>'
      : '<ol class="pwa-guide-steps">'
        + `<li>Open this page in <b>Safari</b> and tap ${shareBadge} at the bottom bar (or top-right in Chrome on iOS).</li>`
        + '<li>Scroll down and tap <b>Add to Home Screen</b>.</li>'
        + '<li>Tap <b>Add</b> — HanZiFox will open full-screen offline like a native app!</li>'
        + '</ol>'
        + '<p class="pwa-guide-note">Tip: If you opened this inside an in-app browser (LINE/Facebook), copy the link and open it in Safari.</p>'
        + '<button type="button" class="outline-btn pwa-copy-link-btn" id="pwaCopyLinkBtn">🔗 Copy link for Safari</button>';
  }

  if (tabId === 'android') {
    return th
      ? '<ol class="pwa-guide-steps">'
        + '<li>เปิดเว็บนี้ใน <b>Chrome</b> (หรือ Edge / Samsung Internet)</li>'
        + '<li>แตะปุ่มเมนู <b>⋮</b> มุมขวาบนของเบราว์เซอร์</li>'
        + '<li>เลือก <b>ติดตั้งแอป (Install app)</b> หรือ <b>เพิ่มลงหน้าจอหลัก (Add to Home screen)</b> แล้วกด <b>ติดตั้ง</b></li>'
        + '</ol>'
        + '<p class="pwa-guide-note">ไอคอนน้องจิ้งจอกจะไปอยู่บนหน้าจอหลัก เปิดเต็มจอและเล่นออฟไลน์ได้ทันที</p>'
      : '<ol class="pwa-guide-steps">'
        + '<li>Open this page in <b>Chrome</b> (or Edge / Samsung Internet).</li>'
        + '<li>Tap the menu button <b>⋮</b> in the top-right corner.</li>'
        + '<li>Tap <b>Install app</b> (or <b>Add to Home screen</b>), then confirm <b>Install</b>.</li>'
        + '</ol>'
        + '<p class="pwa-guide-note">HanZiFox will appear on your Home Screen and work full-screen offline.</p>';
  }

  if (tabId === 'mac') {
    return th
      ? '<div class="pwa-guide-group">'
        + '<p class="pwa-guide-subhead">Safari (macOS Sonoma ขึ้นไป)</p>'
        + '<ol class="pwa-guide-steps">'
        + '<li>คลิกเมนูด้านบน <b>File → Add to Dock…</b></li>'
        + '<li>คลิก <b>Add</b> — ไอคอนน้องจิ้งจอกจะไปอยู่บน Dock ของ Mac ทันที</li>'
        + '</ol>'
        + '<p class="pwa-guide-subhead">Chrome / Edge บน Mac</p>'
        + '<ol class="pwa-guide-steps">'
        + '<li>คลิกไอคอน <b>Install (⬇)</b> ด้านขวาของแถบ URL หรือเมนู <b>⋮ → Cast, save, and share → Install page as app</b></li>'
        + '<li>คลิก <b>Install</b> เพื่อเปิดเป็นหน้าต่างแอปแยก</li>'
        + '</ol>'
        + '</div>'
      : '<div class="pwa-guide-group">'
        + '<p class="pwa-guide-subhead">Safari (macOS Sonoma+)</p>'
        + '<ol class="pwa-guide-steps">'
        + '<li>In the top menu bar, click <b>File → Add to Dock…</b></li>'
        + '<li>Click <b>Add</b> — HanZiFox appears in your Dock with the fox icon!</li>'
        + '</ol>'
        + '<p class="pwa-guide-subhead">Chrome / Edge on Mac</p>'
        + '<ol class="pwa-guide-steps">'
        + '<li>Click the <b>Install</b> icon in the right side of the address bar (or <b>⋮ → Cast, save, and share → Install page as app</b>).</li>'
        + '<li>Click <b>Install</b> to open as a standalone offline app window.</li>'
        + '</ol>'
        + '</div>';
  }

  // windows
  return th
    ? '<ol class="pwa-guide-steps">'
      + '<li>เปิดเว็บนี้ใน <b>Chrome</b> หรือ <b>Microsoft Edge</b></li>'
      + '<li>คลิกไอคอน <b>Install</b> ด้านขวาของแถบ URL (หรือเมนู <b>⋮ / ⋯ → Apps / Cast, save, and share → Install page as app</b>)</li>'
      + '<li>คลิก <b>Install</b> — แอปจะถูกเพิ่มลง Start Menu / Taskbar และใช้งานออฟไลน์ได้ทันที</li>'
      + '</ol>'
    : '<ol class="pwa-guide-steps">'
      + '<li>Open this page in <b>Chrome</b> or <b>Microsoft Edge</b>.</li>'
      + '<li>Click the <b>Install</b> icon on the right of the address bar (or menu <b>⋮ / ⋯ → Apps / Save and share → Install this site as an app</b>).</li>'
      + '<li>Click <b>Install</b> — HanZiFox will be added to your Start Menu / Desktop and work offline!</li>'
      + '</ol>';
}

export function setupPwaController(options = {}){
  let deferredPrompt = null;
  let activeTab = detectDeviceTab();
  const installBtns = Array.from(document.querySelectorAll('[data-pwa-install]'));
  const modal = document.getElementById('pwaInstallModal');
  const modalBody = document.getElementById('pwaInstallGuideBody');
  const modalCloseBtn = document.getElementById('pwaInstallCloseBtn');
  const offlineBanner = document.getElementById('offlineBanner');

  function syncInstallButtons(){
    const installed = isStandalonePwa();
    installBtns.forEach((btn) => btn.classList.toggle('hidden', installed));
  }

  function isThaiUI(){
    const lang = typeof options.getMeaningLang === 'function' ? options.getMeaningLang() : 'en';
    return lang === 'th' || lang === 'both';
  }

  function renderGuideContent(){
    if (!modalBody) return;
    const th = isThaiUI();
    const tabsHTML = '<div class="mode-switch pwa-platform-tabs" role="tablist">'
      + PLATFORM_TABS.map((t) => (
        `<button type="button" class="mode-switch-btn${t.id === activeTab ? ' active' : ''}" data-pwa-tab="${t.id}" role="tab" aria-selected="${t.id === activeTab}">${t.label}</button>`
      )).join('')
      + '</div>';
    modalBody.innerHTML = tabsHTML + buildPlatformGuideHTML(activeTab, th);

    modalBody.querySelectorAll('[data-pwa-tab]').forEach((btn) => {
      btn.onclick = () => {
        activeTab = btn.dataset.pwaTab;
        renderGuideContent();
      };
    });

    const copyBtn = modalBody.querySelector('#pwaCopyLinkBtn');
    if (copyBtn) {
      copyBtn.onclick = async () => {
        const url = window.location.href;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(url);
            copyBtn.textContent = th ? '✓ คัดลอกลิงก์แล้ว — วางใน Safari ได้เลย' : '✓ Link copied — paste in Safari';
            return;
          }
        } catch (e) {}
        window.prompt(th ? 'คัดลอกลิงก์นี้ไปเปิดใน Safari:' : 'Copy this link for Safari:', url);
      };
    }
  }

  function openGuideModal(){
    if (!modal || !modalBody) return;
    activeTab = detectDeviceTab();
    renderGuideContent();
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

  function syncStandaloneClass(){
    try {
      document.documentElement.classList.toggle('is-standalone', isStandalonePwa());
    } catch (e) {}
  }

  function syncOnlineStatus(){
    if (!offlineBanner) return;
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    offlineBanner.classList.toggle('hidden', online);
  }
  window.addEventListener('online', syncOnlineStatus);
  window.addEventListener('offline', syncOnlineStatus);
  if (typeof window !== 'undefined' && window.matchMedia) {
    try {
      const dm = window.matchMedia('(display-mode: standalone)');
      if (dm && typeof dm.addEventListener === 'function') dm.addEventListener('change', syncStandaloneClass);
      else if (dm && typeof dm.addListener === 'function') dm.addListener(syncStandaloneClass);
    } catch (e) {}
  }

  syncStandaloneClass();
  syncInstallButtons();
  syncOnlineStatus();

  return { syncInstallButtons, syncOnlineStatus, syncStandaloneClass, closeGuideModal };
}
