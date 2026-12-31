interface InvoicePeriod {
  created_at: string;
  period_start: string | null;
  period_end: string | null;
}

/** 請求書の作成以前に終わる期間は、利用期限の証明に使わない。同期で明細の期間を確認してから再試行する。 */
export function requireMusuboServicePeriod(row: InvoicePeriod): void {
  const created = Date.parse(row.created_at);
  const start = Date.parse(row.period_start ?? '');
  const end = Date.parse(row.period_end ?? '');
  if (![created, start, end].every(Number.isFinite) || start >= end || end <= created) {
    throw new Error('Invoice service period must be reconciled');
  }
}
