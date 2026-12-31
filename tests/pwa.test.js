import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isStandalonePwa, detectInstallPlatform, detectDeviceTab,
  parseBuildFromHtml, isNewerBuild,
} from '../js/pwa.js';

describe('PWA install & standalone detection helpers', () => {
  it('detects standalone display-mode and iOS navigator.standalone', () => {
    assert.equal(isStandalonePwa({ matchMedia: () => ({ matches: true }) }, {}), true);
    assert.equal(isStandalonePwa({ matchMedia: () => ({ matches: false }) }, { standalone: true }), true);
    assert.equal(isStandalonePwa({ matchMedia: () => ({ matches: false }) }, { standalone: false }), false);
  });

  it('classifies iOS, macOS Safari, and Chromium user agents', () => {
    assert.equal(
      detectInstallPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'),
      'ios'
    );
    assert.equal(
      detectInstallPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15'),
      'macos-safari'
    );
    assert.equal(
      detectInstallPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'),
      'chromium'
    );
  });

  it('maps user agents to the right default guide tab (iOS, Android, Mac, Windows)', () => {
    assert.equal(detectDeviceTab('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)'), 'ios');
    assert.equal(detectDeviceTab('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/124.0'), 'android');
    assert.equal(detectDeviceTab('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) Chrome/124.0'), 'mac');
    assert.equal(detectDeviceTab('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/124.0'), 'windows');
  });

  it('parses build numbers from index.html and detects newer releases safely', () => {
    assert.equal(parseBuildFromHtml('<script type="module" src="script.js?v=174"></script>'), '174');
    assert.equal(parseBuildFromHtml('<html>no script tag</html>'), null);
    assert.equal(isNewerBuild('174', '175'), true);
    assert.equal(isNewerBuild('174', '174'), false);
    assert.equal(isNewerBuild('174', '173'), false);
    assert.equal(isNewerBuild('?', '175'), false);
    assert.equal(isNewerBuild('174', null), false);
  });
});
