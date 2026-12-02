import { spawn, type ChildProcess } from 'node:child_process';
import type { ClamdClient } from './clamd-client.js';
import { createJsonLogger, type SafeLogger } from './logger.js';

export interface ClamdLauncherOptions {
  clamd: ClamdClient;
  configPath: string;
  binary?: string;
  args?: string[];
  startTimeoutMs?: number;
  pollIntervalMs?: number;
  logger?: SafeLogger;
}

export interface ClamdLauncher {
  ensureRunning(): Promise<boolean>;
  stop(): void;
}

/**
 * 起動時に定義が無く clamd を立ち上げられなかった場合や clamd が停止した場合に、
 * 定義同期後に clamd を安全に起動し、PING 応答が確認できるまで待機する。
 */
export function createClamdLauncher(options: ClamdLauncherOptions): ClamdLauncher {
  const binary = options.binary ?? 'clamd';
  const args = options.args ?? [`--config-file=${options.configPath}`];
  const startTimeoutMs = options.startTimeoutMs ?? 60_000;
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  const logger = options.logger ?? createJsonLogger();

  let child: ChildProcess | null = null;
  let inFlight: Promise<boolean> | null = null;

  const isChildAlive = (): boolean => child !== null && child.exitCode === null && !child.killed;

  const startInternal = async (): Promise<boolean> => {
    if (await options.clamd.ping(1500)) {
      return true;
    }

    let exitedEarly = false;
    let spawnErrored = false;

    if (!isChildAlive()) {
      const spawned = spawn(binary, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      child = spawned;
      spawned.stderr?.on('data', (chunk: Buffer) => {
        process.stderr.write(chunk);
      });
      spawned.once('error', () => {
        spawnErrored = true;
        exitedEarly = true;
        if (child === spawned) child = null;
      });
      spawned.once('exit', () => {
        exitedEarly = true;
        if (child === spawned) child = null;
      });
    }

    const deadline = Date.now() + startTimeoutMs;
    while (Date.now() <= deadline) {
      if (spawnErrored || exitedEarly || !isChildAlive()) {
        logger.log({
          severity: 'ERROR',
          event: 'clamd_start_failed',
          reason: spawnErrored ? 'clamd_spawn_error' : 'clamd_exited_early',
        });
        return false;
      }
      if (await options.clamd.ping(1500)) {
        logger.log({ severity: 'INFO', event: 'clamd_started' });
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    if (isChildAlive()) {
      child?.kill('SIGTERM');
    }
    logger.log({
      severity: 'ERROR',
      event: 'clamd_start_failed',
      reason: 'clamd_start_timeout',
    });
    return false;
  };

  return {
    ensureRunning(): Promise<boolean> {
      if (!inFlight) {
        inFlight = startInternal().finally(() => {
          inFlight = null;
        });
      }
      return inFlight;
    },
    stop(): void {
      if (isChildAlive()) {
        child?.kill('SIGTERM');
      }
      child = null;
    },
  };
}
