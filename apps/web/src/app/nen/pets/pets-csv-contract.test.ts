import { describe, expect, it } from 'vitest'
import { petsToCsv } from '@/v8/nen-pets/parts'
import type { NenPetRow } from '@/lib/nen-pets-api'

function makePet(overrides: Partial<NenPetRow> = {}): NenPetRow {
  return {
    id: 'pet-1',
    name: '=SUM(A1:A2)',
    callName: '+evil',
    gender: 'female',
    animalType: 'other',
    breed: '-danger',
    birthday: '2022-04-03',
    ageLabel: '4歳',
    weightKg: 9.2,
    neutered: 'yes',
    activityLevel: 'normal',
    activityLabel: 'ふつう',
    productName: '@formula',
    feeding: { dailyKcal: 560, dailyGrams: 128, factorLabel: '避妊・去勢済み', stageLabel: '成犬', venisonGrams: 12, venisonKcal: 56, treatName: null },
    imageUrl: null,
    updatedAt: '2026-09-28T10:00:00+09:00',
    weightUpdatedAt: '2026-09-28T10:00:00+09:00',
    weightStale: false,
    owner: { friendId: 'friend-1', name: '=HYPERLINK("https://evil.test")', pictureUrl: null, customerId: '10234' },
    ...overrides,
  }
}

describe('マイペットCSVの安全性と種別表示', () => {
  it('数式で始まるセルを共通 csvCell で無害化し、先頭記号をそのまま出力しない', () => {
    const csv = petsToCsv([makePet()])
    const [, dataLine] = csv.replace(/^\uFEFF/, '').split('\n')
    expect(dataLine).toContain("'=SUM(A1:A2)")
    expect(dataLine).toContain("'+evil")
    expect(dataLine).toContain("'-danger")
    expect(dataLine).toContain("'@formula")
    expect(dataLine).toContain(`"'=HYPERLINK(""https://evil.test"")"`)
  })

  it('種類が other のペットを犬へ変換せず共通ラベルの「その他」で出力する', () => {
    const csv = petsToCsv([makePet({ animalType: 'other' })])
    const [, dataLine] = csv.replace(/^\uFEFF/, '').split('\n')
    const cols = dataLine.split(',')
    expect(cols[3]).toBe('"その他"')
  })
})
