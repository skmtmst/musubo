interface InvoicePeriod {
  created_at: string;
  period_start: string | null;
  period_end: string | null;
}

/** 請求書を作った時より先に終わる期間だけを、利用期間として信じる。同期で明細を読み直すまで、請求した日が入っている行がある。 */
export function hasMusuboServicePeriod(row: InvoicePeriod): boolean {
  const created = Date.parse(row.created_at);
  const start = Date.parse(row.period_start ?? '');
  const end = Date.parse(row.period_end ?? '');
  return [created, start, end].every(Number.isFinite) && start < end && end > created;
}

/** 請求やメールの根拠にする時は、確かめられない期間のまま進めない。 */
export function requireMusuboServicePeriod(row: InvoicePeriod): void {
  if (!hasMusuboServicePeriod(row)) throw new Error('Invoice service period must be reconciled');
}
