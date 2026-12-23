import ts from 'typescript';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

// index.ts はモジュール読み込み時に @line-crm/db の関数を掴む。QR は DB を
// 使わないので、読み込みが通るだけの空実装を置く。
vi.mock('@line-crm/db', () => ({
  getLineAccounts: vi.fn().mockResolvedValue([]),
  getTrafficPoolBySlug: vi.fn(),
  getTrafficPoolById: vi.fn(),
  getRandomPoolAccount: vi.fn(),
  getPoolAccounts: vi.fn(),
  resolveEntryRouteRef: vi.fn(async (_db: unknown, ref: string) => ref),
  getEntryRouteByRefCode: vi.fn(),
  getStaffByApiKey: vi.fn(),
  recoverStalledBroadcasts: vi.fn(),
  recoverStuckDeliveries: vi.fn(),
}));

import { qrHandler } from './index.js';
import { type Env } from './worker-env.js';

const REF_LINK = 'https://worker.example.com/r/spring-campaign-2026';

const app = new Hono<Env>();
app.get('/api/qr', qrHandler);

/** QR は公開口なので、DB も秘密値も無い env で通らなければならない。 */
async function call(query: string): Promise<Response> {
  return app.fetch(new Request(`https://worker.example.com/api/qr?${query}`), {} as Env['Bindings']);
}

function forbidOutboundFetch() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
    throw new Error('QR生成で外部へ通信してはいけない');
  });
}

let fetchSpy: ReturnType<typeof forbidOutboundFetch>;

beforeEach(() => {
  fetchSpy = forbidOutboundFetch();
});

afterEach(() => {
  fetchSpy.mockRestore();
});

describe('GET /api/qr — 流入refを外へ出さない', () => {
  it('QRを返す間、外部への通信を1回も行わない', async () => {
    for (const format of ['png', 'svg', 'jpg']) {
      const res = await call(`format=${format}&data=${encodeURIComponent(REF_LINK)}`);
      expect(res.status).toBe(200);
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('入力を断るときも外部へ通信しない', async () => {
    expect((await call('')).status).toBe(400);
    expect((await call(`size=9x9&data=${encodeURIComponent(REF_LINK)}`)).status).toBe(400);
    expect((await call(`data=${encodeURIComponent('あ'.repeat(700))}`)).status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('LIFF URL の ref を含む問い合わせでも外へ出さない', async () => {
    const liff = 'https://liff.line.me/1657412345-AbCdEfGh?ref=secret-ref-9182&pool=main';
    const res = await call(`size=240x240&data=${encodeURIComponent(liff)}`);
    expect(res.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('GET /api/qr — 既存の契約', () => {
  it('format ごとに Content-Type と中身の印が変わる', async () => {
    const png = await call(`data=${encodeURIComponent(REF_LINK)}`);
    expect(png.headers.get('Content-Type')).toBe('image/png');
    expect(Array.from(new Uint8Array(await png.arrayBuffer()).subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const svg = await call(`format=svg&data=${encodeURIComponent(REF_LINK)}`);
    expect(svg.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(await svg.text()).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);

    const jpg = await call(`format=jpg&data=${encodeURIComponent(REF_LINK)}`);
    expect(jpg.headers.get('Content-Type')).toBe('image/jpeg');
    expect(Array.from(new Uint8Array(await jpg.arrayBuffer()).subarray(0, 2))).toEqual([0xff, 0xd8]);
  });

  it('知らない format は png に丸める', async () => {
    const res = await call(`format=eps&data=${encodeURIComponent(REF_LINK)}`);
    expect(res.headers.get('Content-Type')).toBe('image/png');
  });

  it('download=1 で、実際に返す形式の拡張子を付けて保存させる', async () => {
    const res = await call(`format=svg&download=1&filename=${encodeURIComponent('../A店 referral')}&data=x`);
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="---A--referral.svg"');
  });

  it('download を付けなければ画面内に表示する', async () => {
    const res = await call('data=x');
    expect(res.headers.get('Content-Disposition')).toBeNull();
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400');
  });

  it('size は 64〜1024 の範囲だけ受ける', async () => {
    expect((await call(`size=64x64&data=${encodeURIComponent(REF_LINK)}`)).status).toBe(200);
    expect((await call(`size=1024x1024&data=${encodeURIComponent(REF_LINK)}`)).status).toBe(200);
    expect((await call('size=32x32&data=x')).status).toBe(400);
    expect((await call('size=2048x2048&data=x')).status).toBe(400);
    expect((await call('size=wide&data=x')).status).toBe(400);
  });

  it('data は UTF-8 で 2KiB まで', async () => {
    expect((await call(`size=1024x1024&data=${encodeURIComponent('a'.repeat(2048))}`)).status).toBe(200);
    expect((await call(`data=${encodeURIComponent('a'.repeat(2049))}`)).status).toBe(400);
    expect(await (await call(`data=${encodeURIComponent('a'.repeat(2049))}`)).text()).toBe('Data param too long');
  });

  it('data が無ければ 400', async () => {
    expect(await (await call('size=240x240')).text()).toBe('Missing data param');
  });
});

describe('GET /api/qr — 異常時の返し方', () => {
  it('小さすぎて読み取れない組み合わせは、理由を添えて 400 で断る', async () => {
    // 2KiB を 64px に詰めると、目には出るが読み取れない絵になる。
    const res = await call(`size=64x64&data=${encodeURIComponent('x'.repeat(2048))}`);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('64x64');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('作れる限界の組み合わせは通り、2MiB を超えない', async () => {
    for (const format of ['png', 'svg', 'jpg']) {
      const res = await call(`size=1024x1024&format=${format}&data=${encodeURIComponent('x'.repeat(2048))}`);
      expect(res.status).toBe(200);
      expect((await res.arrayBuffer()).byteLength).toBeLessThan(2 * 1024 * 1024);
    }
  });
});

describe('GET /api/qr — 公開口としての境界', () => {
  it('DB もアカウント設定も見ないので、空の env でも同じ絵を返す', async () => {
    const withoutEnv = await app.fetch(
      new Request(`https://worker.example.com/api/qr?data=${encodeURIComponent(REF_LINK)}`),
      {} as Env['Bindings'],
    );
    const withEnv = await app.fetch(
      new Request(`https://worker.example.com/api/qr?data=${encodeURIComponent(REF_LINK)}`),
      { DB: {} as D1Database, LIFF_URL: 'https://liff.line.me/other' } as Env['Bindings'],
    );
    expect(Array.from(new Uint8Array(await withoutEnv.arrayBuffer()))).toEqual(
      Array.from(new Uint8Array(await withEnv.arrayBuffer())),
    );
  });

  it('同時に来ても、それぞれの data の絵が混ざらない', async () => {
    const links = Array.from({ length: 12 }, (_, i) => `${REF_LINK}-${i}`);
    const formats = ['png', 'jpg', 'svg'];
    const parallel = await Promise.all(
      links.map((link, i) => call(`format=${formats[i % 3]}&data=${encodeURIComponent(link)}`).then((r) => r.arrayBuffer())),
    );
    const sequential: ArrayBuffer[] = [];
    for (const [i, link] of links.entries()) {
      sequential.push(await (await call(`format=${formats[i % 3]}&data=${encodeURIComponent(link)}`)).arrayBuffer());
    }
    for (let i = 0; i < links.length; i++) {
      expect(Array.from(new Uint8Array(parallel[i]))).toEqual(Array.from(new Uint8Array(sequential[i])));
    }
    // data が違えば絵も違う。取り違えが起きていない証拠。
    expect(new Set(parallel.map((b) => new Uint8Array(b).join(','))).size).toBe(links.length);
  });
});

/*
 * 呼び出し元が /api/qr へ渡せる大きさの上限。
 *
 * QR 生成の重さは「data の長さ」と「頼む画素数・形式」で決まる。大きい絵と
 * 長い data がそろったときだけ重くなるので、その組み合わせが呼び出し元から
 * 出てこないことを、思い込みではなく検査で押さえておく。
 *
 * 呼び出し箇所を数え上げているので、新しく増えたらこの試験が落ちる。
 */

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const read = (relative: string) => readFileSync(path.join(repoRoot, relative), 'utf8');

/**
 * /api/qr の URL を組み立てている箇所。
 *
 * bounded: data の長さがコード上の決まりで抑えられている呼び出し元。
 * 画素数や形式を選べるのはこちらだけ。
 * passthrough: 受け取ったクエリをそのまま QR に載せる呼び出し元。
 * data は /api/qr の 2KiB 上限までしか抑えられていないので、
 * 頼む絵の大きさが固定であることが効いてくる。
 */
const QR_CALL_SITES = [
  { file: 'apps/web/src/components/dashboard/qr-dialog.tsx', kind: 'bounded', fixedSize: null },
  // V8のQR小窓はDashboardQrDialogへ委譲し、URL生成とサイズ上限を共用する。
  // ★V8 流入と計測の詳細の「QRを保存」。data は同じく「土台のURL + /r/ + 合言葉」。
  { file: 'apps/web/src/v8/inflow-links/detail.tsx', kind: 'bounded', fixedSize: '320x320' },
  { file: 'apps/worker/src/index.ts', kind: 'passthrough', fixedSize: '240x240' },
  { file: 'apps/worker/src/routes/liff-oauth-start-handlers.ts', kind: 'passthrough', fixedSize: '240x240' },
] as const;

function sourceFilesUnder(directory: string): string[] {
  const found: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(path.join(repoRoot, current), { withFileTypes: true })) {
      const relative = `${current}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'dist') continue;
        walk(relative);
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        found.push(relative);
      }
    }
  };
  walk(directory);
  return found;
}

function hasQrEndpoint(source: string): boolean {
  // 対象の文字もエスケープもなければ、構文を読んでも対象のURLにはならない。
  // エスケープがある物はUnicodeやテンプレートも含めて従来どおり構文で調べる。
  if (!source.includes('/api/qr?') && !source.includes('\\')) return false;
  const tree=ts.createSourceFile('caller.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let found=false;
  const visit=(node:ts.Node):void=>{
    if((ts.isStringLiteralLike(node)||ts.isTemplateHead(node)||ts.isTemplateMiddle(node)||ts.isTemplateTail(node))&&node.text.includes('/api/qr?'))found=true;
    ts.forEachChild(node,visit);
  };
  visit(tree);return found;
}

describe('/api/qr を呼ぶ側が渡せる大きさ', () => {
  it('QRの実URLの式を拾い、説明のコメントは呼出し元に数えない',()=>{
    expect(hasQrEndpoint("const qr='/api/qr?size=240x240' ")).toBe(true);
    expect(hasQrEndpoint('const qr=`/api/qr?data=${value}`')).toBe(true);
    expect(hasQrEndpoint('// /api/qr?size=240x240')).toBe(false);
    expect(hasQrEndpoint(String.raw`const qr='\u002fapi/qr?data=x'`)).toBe(true);
    expect(hasQrEndpoint('const qr=`/api/\\u0071r?data=${value}`')).toBe(true);
    expect(hasQrEndpoint(String.raw`// /api/\u0071r?data=x`)).toBe(false);
  });
  it('QRのURLを組み立てている箇所は数え上げたものだけ', () => {
    // 増えたらここに足して、その呼び出し元の上限も下の検査へ入れる。
    const builders = [...sourceFilesUnder('apps/web/src'), ...sourceFilesUnder('apps/worker/src')].filter((file) =>
      hasQrEndpoint(read(file)),
    );
    expect(builders.sort()).toEqual(QR_CALL_SITES.map((site) => site.file).sort());
  }, 30_000);

  // 受け取ったクエリをそのまま載せる呼び出し元が 240x240 の PNG しか頼まないことは、
  // 実際に返す画面の HTML で見る（qr-endpoint-callers.test.ts）。

  it('画素数や形式を選べる呼び出し元が渡すdataは200バイト未満', () => {
    // 選べる側が渡すのは「土台のURL + /r/ + 流入経路の合言葉」だけ。
    // 合言葉は経路を作るときに 64 文字までに断る（qr-endpoint-callers.test.ts が口を叩いて確かめる）。
    const refCodeMax = 64;

    // 土台のURLは配備の設定で決まるので、実際に配っている値のうち長い方を使う。
    const bases = ['apps/worker/wrangler.toml', 'apps/worker/wrangler.staging.toml'].map((file) => {
      const matched = /WORKER_PUBLIC_URL = "([^"]+)"/.exec(read(file));
      expect(matched).not.toBeNull();
      return (matched as RegExpExecArray)[1];
    });
    const longestBase = bases.reduce((a, b) => (a.length >= b.length ? a : b));

    const worst = `${longestBase}/r/${'a'.repeat(refCodeMax)}`;
    expect(new TextEncoder().encode(worst).byteLength).toBeLessThan(200);
  });

  it('選べる側の最大のdataでも、1024pxのJPEGまで作れる', async () => {
    // 上の上限どおりの data で、いちばん重い頼み方が通ることを実際に確かめる。
    const worst = `https://nen-line-stg.skmtmst.workers.dev/r/${'a'.repeat(64)}`;
    const res = await call(`size=1024x1024&format=jpg&data=${encodeURIComponent(worst)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
