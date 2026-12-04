import { createSocketClamdClient, type ClamdTarget } from './clamd-client.js';
import { createClamdLauncher } from './clamd-supervisor.js';
import { createFileSystemDefinitionChecker, DEFAULT_MAX_DEFINITION_AGE_SECONDS } from './definitions.js';
import { createJsonLogger } from './logger.js';
import { createDefinitionReloader } from './reloader.js';
import { createScannerServer, DEFAULT_MAX_SCAN_BYTES, DEFAULT_SCAN_TIMEOUT_MS } from './server.js';

const DEFAULT_SYNC_INTERVAL_MS = 5 * 60 * 1000;

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid integer environment variable: ${name}`);
  }
  return parsed;
}

function resolveClamdTarget(): ClamdTarget {
  const socketPath = process.env.CLAMD_SOCKET_PATH?.trim();
  if (socketPath) return { kind: 'unix', socketPath };
  const host = process.env.CLAMD_HOST?.trim() || '127.0.0.1';
  const port = readPositiveIntEnv('CLAMD_PORT', 3310);
  return { kind: 'tcp', host, port };
}

function main(): void {
  const logger = createJsonLogger();
  const bearerToken = process.env.SCANNER_BEARER_TOKEN?.trim() ?? '';
  if (bearerToken.length < 32) {
    logger.log({ severity: 'ERROR', event: 'startup_failed', reason: 'bearer_token_missing_or_short' });
    process.exit(1);
  }

  const port = readPositiveIntEnv('PORT', 8080);
  const maxBytes = readPositiveIntEnv('MAX_SCAN_BYTES', DEFAULT_MAX_SCAN_BYTES);
  const scanTimeoutMs = readPositiveIntEnv('SCAN_TIMEOUT_MS', DEFAULT_SCAN_TIMEOUT_MS);
  const maxDefinitionAgeSeconds = readPositiveIntEnv(
    'MAX_DEFINITION_AGE_SECONDS',
    DEFAULT_MAX_DEFINITION_AGE_SECONDS,
  );
  const syncIntervalMs = readPositiveIntEnv('DEFINITION_SYNC_INTERVAL_MS', DEFAULT_SYNC_INTERVAL_MS);
  const dbDir = process.env.CLAMAV_DB_DIR?.trim() || '/var/lib/clamav';
  const mirrorSourceDir = process.env.MIRROR_SOURCE_DIR?.trim() || '';
  const clamdAutoStart = /^(?:1|true)$/i.test(process.env.CLAMD_AUTO_START?.trim() ?? '');
  const clamdConfigPath = process.env.CLAMD_CONFIG_PATH?.trim() || '/etc/clamav/clamd.conf';

  const clamd = createSocketClamdClient(resolveClamdTarget());
  const clamdLauncher = clamdAutoStart
    ? createClamdLauncher({
        clamd,
        configPath: clamdConfigPath,
        logger,
      })
    : null;
  const reloader = mirrorSourceDir
    ? createDefinitionReloader({
        mirrorSourceDir,
        dbDir,
        clamd,
        ensureClamdRunning: clamdLauncher ? () => clamdLauncher.ensureRunning() : undefined,
        maxAgeSeconds: maxDefinitionAgeSeconds,
        logger,
      })
    : null;

  const server = createScannerServer({
    bearerToken,
    clamd,
    definitions: createFileSystemDefinitionChecker({ dbDir, maxAgeSeconds: maxDefinitionAgeSeconds }),
    syncStatus: reloader ?? undefined,
    maxBytes,
    scanTimeoutMs,
    logger,
  });

  server.listen(port, '0.0.0.0', () => {
    logger.log({ severity: 'INFO', event: 'scanner_started' });
    if (reloader) {
      reloader.start(syncIntervalMs);
    }
  });

  const shutdown = () => {
    reloader?.stop();
    clamdLauncher?.stop();
    server.close(() => {
      logger.log({ severity: 'INFO', event: 'scanner_stopped' });
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main();
