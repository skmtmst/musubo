import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { createVitest } from 'vitest/node';

const workerRoot = fileURLToPath(new URL('../', import.meta.url));

test('大きいデータを作らずに専用設定でベンチマークを読み込める', async () => {
  const runner = await createVitest('test', {
    root: workerRoot,
    config: path.join(workerRoot, 'vitest.scale.config.ts'),
    watch: false,
    reporters: [],
  });
  try {
    // 実際の設定で依存まで読み込む。収集だけなので計測本体やデータ投入は実行しない。
    const { testModules, unhandledErrors } = await runner.collect();
    expect(unhandledErrors).toEqual([]);
    expect(testModules).toHaveLength(1);
    expect(testModules[0].errors()).toEqual([]);
    expect(testModules[0].moduleId).toBe(path.join(workerRoot, 'scripts/scale-benchmark.scale.ts'));
    expect([...testModules[0].children.allTests()]).toHaveLength(1);
  } finally {
    await runner.close();
  }
}, 70_000);
