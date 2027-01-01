import { useState } from 'react';
import liff from '../lib/liff-runtime.js';
import { logFailure } from '../lib/user-message.js';
import Button from './ui/button/index.js';
import Icon from './ui/icon.js';

/** 読んだ文字が、このお店の来店スタンプの QR なら、押印の画面の住所を返す。ほかの QR は開かない。 */
export function stampQrPath(value: string, accountId: string): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'liff.line.me' || !/^\/[\w-]+\/visit-stamps\/qr\/?$/.test(url.pathname)) return null;
  const token = url.searchParams.get('token') ?? '';
  if (!/^[\w-]+$/.test(token) || url.searchParams.get('accountId') !== accountId) return null;
  const next = new URLSearchParams({ accountId, token });
  const liffId = url.searchParams.get('liffId') ?? '';
  if (/^[\w-]+$/.test(liffId)) next.set('liffId', liffId);
  return `/visit-stamps/qr?${next}`;
}

/** お店の QR を、この画面から読み取る。押印は、QR を LINE のカメラで読んだ時と同じ画面で行う。 */
export default function StampScanButton({ accountId, open = (path: string) => window.location.assign(path) }: { accountId: string; open?: (path: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!accountId || !liff.canScanCode()) return null;
  const scan = async () => {
    setBusy(true); setError('');
    try {
      const value = await liff.scanCode();
      // 読まずに閉じた時は、何も言わずに元の画面へ戻す。
      if (!value) return;
      const path = stampQrPath(value, accountId);
      if (path) open(path);
      else setError('このお店の来店スタンプのQRコードではありません。お店にあるQRコードを読み取ってください。');
    } catch (e) {
      logFailure('visit-stamps-scan', e);
      setError('カメラを開けませんでした。LINEのカメラでQRコードを読み取っても、スタンプがたまります。');
    } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-2">
      <Button variant="secondary" className="min-h-12" disabled={busy} onClick={() => void scan()}><Icon name="qr-code" className="h-5 w-5" />QRコードをスキャン</Button>
      {error ? <p role="alert" className="text-[13px] leading-5 text-danger">{error}</p> : null}
    </div>
  );
}
