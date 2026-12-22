import { defineConfig } from 'vitest/config';
import workerConfig from './vitest.config';

// 大きいデータの速度の見張りだけを走らせる設定。通常の試験とは分けて、週1回と手動の job から呼ぶ。
// vitest.config.ts と mergeConfig すると include が足し合わされて通常の試験まで走るので、別に書く。
export default defineConfig({
  // Node用の代替モジュールは通常試験と共有し、試験対象や前処理は混ぜない。
  resolve: workerConfig.resolve,
  test: {
    environment: 'node',
    globals: false,
    include: ['scripts/scale-benchmark.scale.ts'],
    maxWorkers: 1,
    testTimeout: 60 * 60_000,
    hookTimeout: 60_000,
  },
});
