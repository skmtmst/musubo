import { deliveryPriceFloor as priceFloor } from '@line-crm/shared'
import type { LineDeliveryMenu, LineDeliverySettings } from '@/lib/api/helpers/line-delivery'

export const yen = (value: number) => `${value.toLocaleString('ja-JP')}円`
export const isLow = (menu: LineDeliveryMenu, settings: LineDeliverySettings) => menu.shown && !menu.alcohol && menu.linePrice < priceFloor(menu.price, settings)
export const lowMenus = (settings: LineDeliverySettings) => settings.menus.filter((menu) => isLow(menu, settings))
export const raiseToFloor = (settings: LineDeliverySettings) => settings.menus.map((menu) => isLow(menu, settings) ? { ...menu, linePrice: priceFloor(menu.price, settings) } : menu)
