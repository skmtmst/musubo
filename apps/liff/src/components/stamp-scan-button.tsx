import { useState } from 'react';
import { visitStampDarkInk } from '@line-crm/shared';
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

/** この画面で QR を読み取れるか。 */
export const canScanStamp = (accountId: string) => Boolean(accountId) && liff.canScanCode();

/** カードと同じ地の色。文字は地の明るさで黒か白にし、明るい地は枠を付けて背景に紛れないようにする。色の無いカードは標準の緑。 */
function cardTint(color?: string) {
  if (!color) return { backgroundColor: 'var(--color-liff-primary)', borderColor: 'transparent', color: 'var(--liff-on-primary)' };
  const light = visitStampDarkInk(color);
  return { backgroundColor: color, borderColor: light ? 'var(--color-liff-line-strong)' : 'transparent', color: light ? 'var(--color-ink)' : 'var(--color-canvas)' };
}

/** お店の QR を、この画面から読み取る。押印は、QR を LINE のカメラで読んだ時と同じ画面で行う。 */
export default function StampScanButton({ accountId, color, open = (path: string) => window.location.assign(path) }: { accountId: string; color?: string; open?: (path: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!canScanStamp(accountId)) return null;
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
    <>
      {error ? <p role="alert" className="rounded-(--liff-radius) border border-liff-line-strong bg-canvas px-4 py-3 text-[13px] leading-5 text-danger shadow-(--liff-card-shadow)">{error}</p> : null}
      <Button variant="stamp-scan" style={cardTint(color)} disabled={busy} onClick={() => void scan()}><Icon name="scan-line" className="h-5 w-5" />QRコードをスキャン</Button>
    </>
  );
}
