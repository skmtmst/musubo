import { formatNumber } from '@/lib/format'
import type { RewardRate } from '@/v8/ops/rates-api'

export const yen = (value: number) => `¥${formatNumber(value)}`
export const monthWord = (month: string) => `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`
export const dayWord = (value: string) => `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`
export const baseWord = (rate: RewardRate) => rate.base === 'basic' ? '基本料金だけ' : '利用料ぜんぶ'
export const periodWord = (rate: RewardRate) => rate.months == null ? '契約が続く間ずっと' : `はじめの ${rate.months} か月`
