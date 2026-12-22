import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_MAX_DEFINITION_AGE_SECONDS } from './definitions.js';
import { createJsonLogger } from './logger.js';
import {
  createDirectoryMirrorPublisher,
  createFreshclamCliRunner,
  runDefinitionUpdate,
} from './updater.js';

async function main(): Promise<void> {
  const logger = createJsonLogger();
  const targetDir = process.env.MIRROR_TARGET_DIR?.trim() || '/var/lib/clamav';
  const configPath = process.env.FRESHCLAM_CONFIG_PATH?.trim() || undefined;
  const maxAgeRaw = process.env.MAX_DEFINITION_AGE_SECONDS?.trim();
  const maxAgeSeconds = maxAgeRaw ? Number.parseInt(maxAgeRaw, 10) : DEFAULT_MAX_DEFINITION_AGE_SECONDS;
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 60) {
    logger.log({ severity: 'ERROR', event: 'definitions_update_failed', reason: 'invalid_max_age' });
    process.exit(1);
  }

  const stagingDir = await mkdtemp(join(tmpdir(), 'clamav-staging-'));
  try {
    const result = await runDefinitionUpdate({
      stagingDir,
      runner: createFreshclamCliRunner({ configPath }),
      publisher: createDirectoryMirrorPublisher(targetDir),
      maxAgeSeconds,
      logger,
    });
    if (!result.ok) {
      process.exitCode = 1;
    }
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}

void main();
