import {describe,expect,it} from 'vitest'
import type {NotificationCenterItem} from '@line-crm/shared'
import {dashboardNotificationDestination} from './notification-summary'

describe('配信条件の不備の知らせ',()=>{
 it('対象の配信の詳細を開く',()=>{
  const item={eventType:'broadcast.condition_missing',metadata:{broadcastId:'campaign/id'}} as NotificationCenterItem
  expect(dashboardNotificationDestination(item)).toBe('/broadcasts/detail?id=campaign%2Fid')
 })
 it('配信IDがなければ配信一覧を開く',()=>{
  const item={eventType:'broadcast.condition_missing',metadata:null} as NotificationCenterItem
  expect(dashboardNotificationDestination(item)).toBe('/broadcasts')
 })
})
