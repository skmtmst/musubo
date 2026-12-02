// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import OrdersBoard, { DeliveryOverview } from './orders'
import HistoryBoard from './history'
import type { DeliveryOrdersData } from '@/lib/restaurant-delivery-api'

const noop = vi.fn()
afterEach(cleanup)
const order = (code: string) => ({ id: 'unknown', version: 1, service: code, serviceLabel: '', orderNumber: 'UNKNOWN', status: 'new', statusLabel: '新着', totalAmount: 100, itemCount: 1, itemSummary: '商品', urgency: code, urgencyReason: '', receivedAt: '2026-10-09T03:02:00Z', wantedAt: null, cancelReasonCode: code })
const data = (code: string) => ({ success: true, store: { id: 'store', name: '店' }, services: [], kpis: { todayCount: 0, todayCountDelta: 0, handedOverCount: 0, todaySales: 0, todaySalesDeltaPercent: 0, averageAmount: 0, urgentCount: 0, averagePrepMinutes: 0, averagePrepMinutesDelta: 0 }, tab: 'new', tabCounts: { all: 1, new: 1, cooking: 0, handed_over: 0 }, orders: [order(code)] }) as unknown as DeliveryOrdersData
const boardProps = { uberConnectionStatus: null, page: 1, perPage: 20, busyOrderId: null, busyService: null, canManage: false, uberOrderActionsEnabled: false, nowMs: 0, selected: [], bulkBusy: false, onToggleSelect: noop, onToggleSelectAll: noop, onBulkAccept: noop, onTab: noop, onOpenHistory: noop, onOpenOrder: noop, onAccept: noop, onReject: noop, onReady: noop, onHandOver: noop, onStopService: noop, onResumeService: noop, onPage: noop, onPerPage: noop }

it.each(['toString', 'constructor', '__proto__'])('未知の種類 %s でも注文と履歴を表示する', code => {
  const view = render(<OrdersBoard {...boardProps} data={data(code)} />)
  expect(screen.getByText('サービスを確認できません')).toBeTruthy()
  expect(screen.getByText('状態を確認できません')).toBeTruthy()
  view.unmount()
  const history = { success: true, range: { from: '2026-10-09', to: '2026-10-09' }, filter: { service: null, status: null }, totals: { count: 1, amount: 0, canceledCount: 1, byService: [] }, orders: [order(code)] }
  render(<HistoryBoard data={history as never} loading={false} error={null} isToday page={1} perPage={20} csvNote={null} onOpenOrder={noop} onRetry={noop} onPage={noop} onPerPage={noop} date="2026-10-09" service="" csvBusy={false} csvDisabled onDateChange={noop} onServiceChange={noop} onCsv={noop} />)
  expect(screen.getByText('サービスを確認できません')).toBeTruthy()
  expect(screen.getByTitle('取り消し理由を確認できません')).toBeTruthy()
})

it.each(['toString', 'constructor', '__proto__'])('未知の接続・受付状態 %s を案内する', code => {
  const service = { service: code, label: '', connectionStatus: code, intakeStatus: code, todayCount: 0 }
  const overview = { ...data(code), services: [service] } as unknown as DeliveryOrdersData
  const view = render(<DeliveryOverview data={overview} uberConnectionStatus={null} canManage={false} busyService={null} onStopService={noop} onResumeService={noop} />)
  expect(screen.getByText('サービスを確認できません')).toBeTruthy()
  expect(screen.getByText('接続を確認できません')).toBeTruthy()
  view.rerender(<DeliveryOverview data={{ ...overview, services: [{ ...service, service: 'demaecan', label: '出前館', connectionStatus: 'connected' }] } as never} uberConnectionStatus={null} canManage={false} busyService={null} onStopService={noop} onResumeService={noop} />)
  expect(screen.getByText('受付状態を確認できません')).toBeTruthy()
})
