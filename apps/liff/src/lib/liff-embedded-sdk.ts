import type bundledSdk from '@line/liff';

function sdk(): typeof bundledSdk {
  const current = (globalThis as typeof globalThis & { liff?: typeof bundledSdk }).liff;
  if (!current) throw new Error('LIFF SDK unavailable');
  return current;
}

// Worker のHTMLから読み込む本物のSDKを利用する。ページの先読み中はまだ呼び出さない。
export default {
  init: (config: Parameters<typeof bundledSdk.init>[0]) => sdk().init(config),
  isLoggedIn: () => sdk().isLoggedIn(),
  login: (config?: Parameters<typeof bundledSdk.login>[0]) => sdk().login(config),
  getProfile: () => sdk().getProfile(),
  getIDToken: () => sdk().getIDToken(),
  getAccessToken: () => sdk().getAccessToken(),
  closeWindow: () => sdk().closeWindow(),
};
