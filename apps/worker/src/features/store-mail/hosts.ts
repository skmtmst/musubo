import type { AccountEmailProvider } from '@line-crm/shared';
import { tracedFetch as fetch } from '@line-crm/shared/server';

export type MailHosts = { imap: string[]; smtp?: string };
export type HostLookup = MailHosts | 'google' | 'microsoft';

const KNOWN: Partial<Record<AccountEmailProvider, { imap: string; smtp: string }>> = {
  gmail: { imap: 'imap.gmail.com', smtp: 'smtp.gmail.com' },
  yahoo: { imap: 'imap.mail.yahoo.co.jp', smtp: 'smtp.mail.yahoo.co.jp' },
};
/** 受け取り口の名前と、読み書きする口の名前が違う会社。 */
const HOSTING: Array<{ mx: RegExp; imap: string; smtp: string }> = [
  { mx: /(?:^|\.)lolipop\.jp$/, imap: 'imap.lolipop.jp', smtp: 'smtp.lolipop.jp' },
  { mx: /(?:^|\.)heteml\.jp$/, imap: 'imap.heteml.jp', smtp: 'smtp.heteml.jp' },
  { mx: /(?:^|\.)muumuu-mail\.com$/, imap: 'imap4.muumuu-mail.com', smtp: 'smtp.muumuu-mail.com' },
];
const PRIVATE_SUFFIX = /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private|arpa|test|invalid|example|onion)$/;

/** インターネット上の名前だけを通す。番号の住所と、社内・手元の機械を指す名前には、つながない。 */
export function publicMailHost(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(host)) return null;
  return PRIVATE_SUFFIX.test(host) ? null : host;
}

async function resolve(name: string, type: 'MX' | 'A' | 'PTR'): Promise<string[]> {
  const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, {
    headers: { accept: 'application/dns-json' }, redirect: 'manual', signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  if (!response?.ok) return [];
  const body = await response.json<{ Answer?: Array<{ type: number; data: string }> }>().catch(() => null);
  const code = { MX: 15, A: 1, PTR: 12 }[type];
  return (body?.Answer ?? []).filter((row) => row.type === code && typeof row.data === 'string').slice(0, 5).map((row) => row.data);
}

/** メールアドレスのドメインから、読み書きする口の候補を探す。先に試す物から並べる。 */
export async function findMailHosts(provider: AccountEmailProvider, address: string): Promise<HostLookup> {
  const known = KNOWN[provider];
  if (known) return { imap: [known.imap], smtp: known.smtp };
  const domain = address.split('@')[1] ?? '';
  const [mx, addresses] = await Promise.all([resolve(domain, 'MX'), resolve(domain, 'A')]);
  const receivers = mx.map((row) => row.split(/\s+/).at(-1) ?? '').map((host) => host.toLowerCase().replace(/\.$/, ''));
  if (receivers.some((host) => /(?:^|\.)(?:google|googlemail)\.com$/.test(host))) return 'google';
  if (receivers.some((host) => /\.(?:protection\.outlook|olc\.protection\.outlook)\.com$/.test(host))) return 'microsoft';
  const hosting = HOSTING.find((row) => receivers.some((host) => row.mx.test(host)));
  if (hosting) return { imap: [hosting.imap], smtp: hosting.smtp };
  // 共用のサーバーは、証明書がサーバー自身の名前で出ている。番号から、その名前を引く。
  const ip = addresses.find((row) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(row));
  const own = ip ? await resolve(`${ip.split('.').reverse().join('.')}.in-addr.arpa`, 'PTR') : [];
  const names = [`imap.${domain}`, `mail.${domain}`, ...receivers, ...own, domain];
  return { imap: [...new Set(names.map(publicMailHost).filter((host): host is string => host !== null))].slice(0, 6) };
}
