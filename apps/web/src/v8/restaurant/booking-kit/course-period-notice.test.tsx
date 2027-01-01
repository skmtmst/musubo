// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ openingHours: vi.fn(), servicePeriodBoundary: vi.fn() }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: api }))

import type { RestaurantMenuItem } from '@/lib/restaurant-test-api'
import CoursePeriodNotice, { courseOutsidePeriod } from './course-period-notice'

const week = (periods: Array<{ opensAt: string; closesAt: string }>) => Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods }))
const split = week([{ opensAt: '11:00', closesAt: '15:00' }, { opensAt: '17:00', closesAt: '01:00' }])
const through = week([{ opensAt: '11:00', closesAt: '22:00' }])
const course = (...periods: string[]) => ({ id: 'c1', name: 'おまかせ', service_periods_json: JSON.stringify(periods) }) as RestaurantMenuItem
const unsaved = { dinnerFromMinute: 900, saved: false }, day = '2027-01-08'

describe('コースの時間帯と、予約の時刻', () => {
  it('昼の予約にディナーだけのコース、夜の予約にランチだけのコースを選ぶと、コースの時間帯を返す', () => {
    expect(courseOutsidePeriod(course('dinner'), split, unsaved, day, '12:00')).toBe('ディナー')
    expect(courseOutsidePeriod(course('lunch'), split, unsaved, day, '18:00')).toBe('ランチ')
    expect(courseOutsidePeriod(course('lunch'), split, unsaved, day, '23:30')).toBe('ランチ')
  })

  it('合う時間帯・両方のコース・決まりの無いコース・読めない値では返さない', () => {
    expect(courseOutsidePeriod(course('dinner'), split, unsaved, day, '18:00')).toBeNull()
    expect(courseOutsidePeriod(course('lunch', 'dinner'), split, unsaved, day, '12:00')).toBeNull()
    expect(courseOutsidePeriod(course(), split, unsaved, day, '12:00')).toBeNull()
    expect(courseOutsidePeriod({ service_periods_json: 'こわれた値' }, split, unsaved, day, '12:00')).toBeNull()
  })

  it('境目が未保存でも夜だけ営業はランチコースの注意を出す', () => {
    expect(courseOutsidePeriod(course('lunch'), week([{ opensAt: '17:00', closesAt: '23:00' }]), unsaved, day, '18:00')).toBe('ランチ')
    expect(courseOutsidePeriod(course('dinner'), week([{ opensAt: '17:00', closesAt: '23:00' }]), unsaved, day, '18:00')).toBeNull()
  })

  it('通し営業は、店がディナーの始まりを決めた時だけ分ける', () => {
    expect(courseOutsidePeriod(course('dinner'), through, unsaved, day, '12:00')).toBeNull()
    expect(courseOutsidePeriod(course('dinner'), through, { dinnerFromMinute: 1020, saved: true }, day, '16:30')).toBe('ディナー')
    expect(courseOutsidePeriod(course('dinner'), through, { dinnerFromMinute: 1020, saved: true }, day, '17:00')).toBeNull()
  })

  it('営業時間の外・日時が空・営業時間や区切りが読めない時は、言い切らない', () => {
    for (const [date, time] of [[day, '16:00'], [day, ''], ['', '12:00']]) expect(courseOutsidePeriod(course('dinner'), split, unsaved, date, time)).toBeNull()
    expect(courseOutsidePeriod(course('dinner'), null, unsaved, day, '12:00')).toBeNull()
    expect(courseOutsidePeriod(course('dinner'), split, null, day, '12:00')).toBeNull()
  })
})

describe('時間帯の違うコースの注意', () => {
  beforeEach(() => {
    api.servicePeriodBoundary.mockResolvedValue({ data: { storeId: 's1', dinnerFromMinute: null, defaultDinnerFromMinute: 900, revision: 0 } })
    api.openingHours.mockResolvedValue({ data: { hours: split } })
  })
  afterEach(() => { cleanup(); vi.resetAllMocks() })
  const view = (props: Partial<React.ComponentProps<typeof CoursePeriodNotice>> = {}) => <CoursePeriodNotice accountId="a1" storeId="s1" course={course('dinner')} date={day} time="12:00" hours={split} {...props} />

  it('琥珀の注意を出し、合う時刻へ直すと消える', async () => {
    const shown = render(view())
    const note = await screen.findByRole('status')
    expect(note.textContent).toContain('このコースはディナーの時間帯のコースです')
    expect(note.closest('[data-tone]')?.getAttribute('data-tone')).toBe('warn')
    shown.rerender(view({ time: '18:00' }))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('営業時間を持たない窓では自分で読み、渡された時は読まない', async () => {
    render(view({ hours: undefined }))
    await screen.findByRole('status')
    expect(api.openingHours).toHaveBeenCalledWith('a1', 's1', day)
    cleanup(); api.openingHours.mockClear()
    render(view())
    await screen.findByRole('status')
    expect(api.openingHours).not.toHaveBeenCalled()
  })

  it('時間帯の決まりが無いコースでは何も読まず、区切りが読めない時は注意を出さない', async () => {
    render(view({ course: course() }))
    await Promise.resolve()
    expect(api.servicePeriodBoundary).not.toHaveBeenCalled()
    cleanup(); api.servicePeriodBoundary.mockRejectedValue(new Error('権限なし'))
    render(view())
    await waitFor(() => expect(api.servicePeriodBoundary).toHaveBeenCalled())
    await Promise.resolve()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('別の店の区切りは使わない', async () => {
    api.servicePeriodBoundary.mockResolvedValue({ data: { storeId: 's2', dinnerFromMinute: null, defaultDinnerFromMinute: 900, revision: 0 } })
    render(view())
    await waitFor(() => expect(api.servicePeriodBoundary).toHaveBeenCalled())
    await Promise.resolve()
    expect(screen.queryByRole('status')).toBeNull()
  })
})
