import { gzipSync } from 'node:zlib';
import type { Plugin, Rollup } from 'vite';

// 実際の配備用LIFFの入口・飲食店画面の静的依存を計測する。別画面の遅延チャンクは除く。
const limits = { bytes: 515_000, gzipBytes: 165_000, files: 18 };

export function assertRestaurantOpenBudget(bundle: Rollup.OutputBundle) {
  const chunks = Object.values(bundle).filter(item => item.type === 'chunk');
  const entry = chunks.find(chunk => chunk.isEntry && chunk.facadeModuleId?.endsWith('/index.html'));
  const restaurant = chunks.find(chunk => chunk.facadeModuleId?.endsWith('/client/restaurant/main.tsx'));
  if (!entry || !restaurant) throw new Error('LIFF open budget: deployed entry or restaurant chunk is missing');
  const files = new Set<string>();
  const visit = (name: string, from: string[] = []) => {
    if (files.has(name)) return;
    const item = bundle[name];
    if (!item) throw new Error(`LIFF open budget: missing ${name}`);
    files.add(name);
    if (item.type !== 'chunk') return;
    if (Object.keys(item.modules).some(id => /\/node_modules\/(?:@line\/liff|@liff\/[^/]+)\//.test(id))) {
      throw new Error(`LIFF open budget: restaurant contains a second LIFF SDK (${[...from, name].join(' -> ')})`);
    }
    for (const imported of item.imports) visit(imported, [...from, name]);
    const css = (item as typeof item & { viteMetadata?: { importedCss: Set<string> } }).viteMetadata?.importedCss;
    for (const stylesheet of css ?? []) visit(stylesheet, [...from, name]);
  };
  visit(entry.fileName);
  visit(restaurant.fileName);
  let bytes = 0;
  let gzipBytes = 0;
  for (const name of files) {
    const item = bundle[name];
    const content = Buffer.from(item.type === 'chunk' ? item.code : item.source);
    bytes += content.length;
    gzipBytes += gzipSync(content).length;
  }
  const actual = { bytes, gzipBytes, files: files.size };
  if (bytes > limits.bytes || gzipBytes > limits.gzipBytes || files.size > limits.files) {
    throw new Error(`LIFF open budget exceeded: ${JSON.stringify(actual)} / ${JSON.stringify(limits)}`);
  }
  return actual;
}

export function restaurantOpenBudget(): Plugin {
  return {
    name: 'restaurant-open-budget',
    apply: 'build',
    writeBundle(_options, bundle) {
      if (this.environment.name !== 'client') return;
      this.info(`LIFF open budget: ${JSON.stringify(assertRestaurantOpenBudget(bundle))}`);
    },
  };
}
