import { fetchApi } from './api'

/** サーバーで選んでいる店。どの画面にも出る札からも読むので、飲食の大きな口（restaurant-test-api）とは分けて持つ。 */
export const readSelectedRestaurantStore = (accountId: string) =>
  fetchApi<{ success: true; data: { selectedStore: { id: string; name: string } | null } }>(
    `/api/restaurant-test/store-context?account_id=${encodeURIComponent(accountId)}`)
