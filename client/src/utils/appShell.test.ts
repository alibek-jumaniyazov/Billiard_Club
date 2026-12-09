import { describe, expect, it } from 'vitest';
import { canPurchaseInApp, isAndroidShell, isPlayStoreBuild } from './appShell';

const WEBVIEW = 'Mozilla/5.0 (Linux; Android 14; SM-A146P; wv) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36';

describe('isAndroidShell', () => {
  it('recognises the installed Android app by its user-agent tag', () => {
    expect(
      isAndroidShell(
        'Mozilla/5.0 (Linux; Android 14; SM-A146P; wv) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36 BilliardClubAndroid/1.2.0',
      ),
    ).toBe(true);
  });

  it('treats an ordinary phone browser as the website', () => {
    expect(isAndroidShell('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36')).toBe(false);
    expect(isAndroidShell('Mozilla/5.0 (Linux; Android 14; wv) Chrome/140.0 BilliardClubAndroid/beta')).toBe(false);
  });
});

describe('isPlayStoreBuild / canPurchaseInApp', () => {
  it('Google Play AAB: store tag next to the shell tag hides in-app purchase', () => {
    const ua = `${WEBVIEW} BilliardClubAndroid/1.2.8 BilliardClubStore/play`;
    expect(isPlayStoreBuild(ua)).toBe(true);
    expect(canPurchaseInApp(ua)).toBe(false);
  });

  it('website APK, desktop and browsers keep the purchase flow', () => {
    expect(isPlayStoreBuild(`${WEBVIEW} BilliardClubAndroid/1.2.7`)).toBe(false);
    expect(canPurchaseInApp(`${WEBVIEW} BilliardClubAndroid/1.2.7`)).toBe(true);
    expect(canPurchaseInApp('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36')).toBe(true);
  });

  it('ignores the store tag without the Android shell or with a different value', () => {
    expect(isPlayStoreBuild(`${WEBVIEW} BilliardClubStore/play`)).toBe(false);
    expect(isPlayStoreBuild(`${WEBVIEW} BilliardClubAndroid/1.2.8 BilliardClubStore/playground`)).toBe(false);
    expect(isPlayStoreBuild(`${WEBVIEW} BilliardClubAndroid/1.2.8 XBilliardClubStore/play`)).toBe(false);
  });
});
