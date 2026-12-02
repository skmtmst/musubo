export type LogSeverity = 'INFO' | 'WARNING' | 'ERROR';

export interface SafeLogRecord {
  severity: LogSeverity;
  event: string;
  httpStatus?: number;
  verdict?: 'clean' | 'quarantined' | 'error';
  durationMs?: number;
  definitionAgeSeconds?: number;
  bytes?: number;
  reason?: string;
}

export interface SafeLogger {
  log(record: SafeLogRecord): void;
}

export function createJsonLogger(write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): SafeLogger {
  return {
    log(record) {
      const payload: Record<string, string | number> = {
        severity: record.severity,
        event: record.event,
        timestamp: new Date().toISOString(),
      };
      if (record.httpStatus !== undefined) payload.httpStatus = record.httpStatus;
      if (record.verdict !== undefined) payload.verdict = record.verdict;
      if (record.durationMs !== undefined) payload.durationMs = Math.max(0, Math.round(record.durationMs));
      if (record.definitionAgeSeconds !== undefined) {
        payload.definitionAgeSeconds = Math.max(0, Math.round(record.definitionAgeSeconds));
      }
      if (record.bytes !== undefined) payload.bytes = Math.max(0, Math.round(record.bytes));
      if (record.reason !== undefined) payload.reason = record.reason;
      write(JSON.stringify(payload));
    },
  };
}
