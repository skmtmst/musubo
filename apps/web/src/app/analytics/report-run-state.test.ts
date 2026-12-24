import { describe, expect, it } from 'vitest'
import { runErrorLabel } from './report-run-state'

describe('レポートの失敗理由の表示', () => {
  it.each(['D1_ERROR: private@example.com'])('知らない符号 %s を画面に出さない', (code) => {
    const label = runErrorLabel(code, 'failed')
    expect(label).toBe('送信に失敗しました。送信の記録を確認してから送り直してください。')
  })

  it('意味の決まった符号は、これまでどおりの案内を出す', () => {
    expect(runErrorLabel('worker_interrupted', 'failed')).toContain('送達不明')
    expect(runErrorLabel('schedule_changed_before_send', 'failed')).toContain('内容が変わった')
    expect(runErrorLabel('analytics_report_failed', 'failed')).toContain('届いたか確かめられない')
    expect(runErrorLabel('report_build_failed', 'failed')).toContain('まだどこにも送っていません')
    expect(runErrorLabel(null, 'failed')).toContain('理由が届いていない')
    expect(runErrorLabel('worker_interrupted', 'available')).toBeNull()
  })
})
