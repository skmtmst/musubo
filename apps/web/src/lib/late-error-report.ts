type Report = (value: unknown, source: string) => Promise<void>

let registered: Report | null = null

/** 外枠が読み終えた報告の口を預ける。全体のエラー画面は、部品を新しく取りに行かずにこれを使える。 */
export function registerErrorReport(report: Report): void {
  registered = report
}

/** 外枠より先に壊れた時だけ、報告の口を読み込む。1度目の取得に失敗したら、もう1度だけ取り直す。 */
export async function reportErrorLate(value: unknown, source: string): Promise<void> {
  const load = () => import('./client-error-reporting').then((module) => module.reportClientRuntimeError)
  const report = registered ?? await load().catch(load)
  await report(value, source)
}
