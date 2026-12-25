import { fileURLToPath } from 'node:url';
import { cleanup, render } from '@testing-library/react';
import { Window } from 'happy-dom';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { choiceWallet, sampleMilestoneCard } from './visit-stamp-milestone-fixtures.js';
import { STYLE_BROWSER_HOOK_TIMEOUT, styleBrowser } from '../test-utils/style-browser.js';

let view: Awaited<ReturnType<typeof styleBrowser>>;
let vite: ViteDevServer | undefined;
let moduleCss = '';
let MilestoneCardFaceComponent: typeof import('../components/visit-stamp-milestone-card.js').MilestoneCardFace;

beforeAll(async () => {
  view = await styleBrowser();
  const root = fileURLToPath(new URL('../../', import.meta.url));
  vite = await createServer({ root, server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  const loaded = (await vite.ssrLoadModule('/src/pages/visit-stamps.module.css')) as { default: Record<string, string> };
  const direct = await vite.transformRequest('/src/pages/visit-stamps.module.css?direct');
  moduleCss = direct?.code ?? '';
  vi.doMock('./visit-stamps.module.css', () => ({ default: loaded.default }));
  ({ MilestoneCardFace: MilestoneCardFaceComponent } = await import('../components/visit-stamp-milestone-card.js'));
}, STYLE_BROWSER_HOOK_TIMEOUT);

beforeEach(() => {
  const browser = new Window({ url: 'https://example.test/' });
  vi.stubGlobal('window', browser);
  vi.stubGlobal('document', browser.document);
  vi.stubGlobal('HTMLElement', browser.HTMLElement);
  vi.stubGlobal('navigator', browser.navigator);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await vite?.close();
  await view?.browser.close();
});

it('ゴールドの札と個数「12 / 20」の間を8pxあける', async () => {
  const goldCard = {
    ...sampleMilestoneCard,
    settings: { ...sampleMilestoneCard.settings, tier: 'gold' as const },
  };
  const rendered = render(<MilestoneCardFaceComponent card={goldCard} wallet={choiceWallet} />);
  await view.show(`<style>${moduleCss}</style>${rendered.container.innerHTML}`);
  const badgeBox = await view.page.getByText('ゴールド', { exact: true }).boundingBox();
  const countBox = await view.page.getByText('12 / 20', { exact: true }).boundingBox();
  expect(badgeBox).not.toBeNull();
  expect(countBox).not.toBeNull();
  expect(Math.round(countBox!.x - (badgeBox!.x + badgeBox!.width))).toBe(8);
});
