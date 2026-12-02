import { describe, expect, test } from 'vitest';
import type { ClamdClient } from './clamd-client.js';
import { createClamdLauncher } from './clamd-supervisor.js';
import { createJsonLogger } from './logger.js';

describe('clamd 自動起動スーパーバイザ', () => {
  test('未起動の clamd を 1 度だけ起動し、PING 応答を確認してから true を返す', async () => {
    let pingCount = 0;
    const clamd: ClamdClient = {
      ping: async () => {
        pingCount += 1;
        // 1回目（起動前チェック）は false、起動後の 3 回目で応答する
        return pingCount >= 3;
      },
      version: async () => ({ ok: false, reason: 'clamd_version_unavailable' }),
      reload: async () => false,
      probeCanary: async () => false,
      scanBuffer: async () => ({ status: 'error', reason: 'clamd_socket_error' }),
    };

    const launcher = createClamdLauncher({
      clamd,
      configPath: '/dev/null',
      binary: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      startTimeoutMs: 3000,
      pollIntervalMs: 20,
      logger: createJsonLogger(() => {}),
    });

    try {
      const [first, second] = await Promise.all([launcher.ensureRunning(), launcher.ensureRunning()]);
      expect(first).toBe(true);
      expect(second).toBe(true);
    } finally {
      launcher.stop();
    }
  });

  test('起動直後に異常終了した clamd プロセスを失敗として即時検知する', async () => {
    const clamd: ClamdClient = {
      ping: async () => false,
      version: async () => ({ ok: false, reason: 'clamd_version_unavailable' }),
      reload: async () => false,
      probeCanary: async () => false,
      scanBuffer: async () => ({ status: 'error', reason: 'clamd_socket_error' }),
    };

    const launcher = createClamdLauncher({
      clamd,
      configPath: '/dev/null',
      binary: process.execPath,
      args: ['-e', 'process.exit(1)'],
      startTimeoutMs: 5000,
      pollIntervalMs: 20,
      logger: createJsonLogger(() => {}),
    });

    const startedAt = Date.now();
    const ok = await launcher.ensureRunning();
    expect(ok).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });
});
