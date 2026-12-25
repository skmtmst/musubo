/** 席が取れない理由。卓を選んだ時は、人数の問題に読めないように卓の事情を返す。 */
export function noTableFailure(tableId: string | null | undefined, available: ReadonlyArray<{ id: string; tableIds?: string[] }>) {
  if (!tableId) return { success: false, code: 'availability_conflict', error: '人数が入る空き卓がありません' } as const;
  return available.some(table => table.id === tableId || table.tableIds?.includes(tableId))
    ? { success: false, code: 'availability_conflict', error: '卓が決まっていない予約の分の席が足りなくなるため、受けられません。先にその予約の卓を決めてください' } as const
    : { success: false, code: 'table_conflict', error: 'その卓には、同じ時間に予約か仮押さえが入っています。別の卓を選んでください' } as const;
}
