import { DEFAULT_MAX_DEFINITION_AGE_SECONDS } from './definitions.js';
import { createJsonLogger } from './logger.js';
import { ensureCanaryInDbDir, syncMirrorToDbDir } from './reloader.js';

/**
 * コンテナ起動時に clamd を立ち上げる前に呼び出し、
 * ミラー元の検証・同期と canary 署名の生成を行う。
 */
async function main(): Promise<void> {
  const logger = createJsonLogger();
  const dbDir = process.env.CLAMAV_DB_DIR?.trim() || '/var/lib/clamav';
  const mirrorSourceDir = process.env.MIRROR_SOURCE_DIR?.trim() || '';
  const maxAgeRaw = process.env.MAX_DEFINITION_AGE_SECONDS?.trim();
  const maxAgeSeconds = maxAgeRaw ? Number.parseInt(maxAgeRaw, 10) : DEFAULT_MAX_DEFINITION_AGE_SECONDS;

  if (mirrorSourceDir) {
    const sync = await syncMirrorToDbDir({ mirrorSourceDir, dbDir, maxAgeSeconds });
    if (sync.ok) {
      logger.log({ severity: 'INFO', event: 'definitions_prepared' });
    } else {
      logger.log({ severity: 'WARNING', event: 'definitions_prepare_skipped', reason: sync.reason });
    }
    return;
  }

  const ensured = await ensureCanaryInDbDir({ dbDir, maxAgeSeconds });
  if (ensured.ok) {
    logger.log({ severity: 'INFO', event: 'definitions_prepared' });
  } else {
    logger.log({ severity: 'WARNING', event: 'definitions_prepare_skipped', reason: ensured.reason });
  }
}

void main();
