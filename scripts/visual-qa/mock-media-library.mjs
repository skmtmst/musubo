/*
 * 撮影用の登録メディアの応答（mock-api.mjs から分けた）。
 * 店の一覧・数（/api/media）と、統括の登録メディア（/api/hq/media、Pen 1216-t01-hq-media v05）。
 * 対象外は null を返し、既存の経路へ進める。
 */

/** 店の登録メディアの一覧と数。本物（apps/worker の media）と同じ形。 */
function storeMediaResponse(url, MEDIA_ITEMS) {
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 20)))
  const offset = Math.max(0, Number(url.searchParams.get('offset') || 0))
  const kind = url.searchParams.get('kind')
  const query = (url.searchParams.get('query') || '').toLowerCase()
  const folderId = url.searchParams.get('folderId')
  const excludeId = url.searchParams.get('excludeId')
  const sort = url.searchParams.get('sort') || 'newest'
  const archived = url.searchParams.get('archived')
  const filtered = MEDIA_ITEMS.filter((item) =>
    (archived === 'only' ? item.archivedAt != null : archived === 'all' ? true : item.archivedAt == null)
    && (!kind || item.kind === kind)
    && (!excludeId || item.id !== excludeId)
    && (!query || item.filename.toLowerCase().includes(query))
    && (!folderId || (folderId === '__ungrouped__' ? item.folderId == null : item.folderId === folderId))
    && (url.searchParams.get('unusedOnly') !== '1' || item.usageCount === 0)
    && (url.searchParams.get('nearLimitOnly') !== '1' || item.sizeBytes >= (item.kind === 'image' ? 8 : item.kind === 'file' ? 16 : 160) * 1024 * 1024),
  ).toSorted((left, right) => {
    if (sort === 'oldest') return left.createdAt.localeCompare(right.createdAt)
    if (sort === 'name') return left.filename.localeCompare(right.filename, 'ja')
    if (sort === 'size') return right.sizeBytes - left.sizeBytes
    if (sort === 'usage') return (right.usageCount ?? -1) - (left.usageCount ?? -1)
    return right.createdAt.localeCompare(left.createdAt)
  })
  const countsOnly = url.pathname === '/api/media/counts', active = MEDIA_ITEMS.filter((item) => item.archivedAt == null) // 本物（apps/worker の mediaTabCounts）と同じ形。絞り込みには左右されない。
  const counts = { total: active.length, byKind: Object.fromEntries(['image', 'video', 'audio', 'file'].map((kindName) => [kindName, active.filter((item) => item.kind === kindName).length])), unused: active.filter((item) => item.usageCount === 0).length, archived: MEDIA_ITEMS.filter((item) => item.archivedAt != null).length }
  return countsOnly ? counts : { items: filtered.slice(offset, offset + limit), total: filtered.length, limit, offset }
}

const HQ_FOLDERS = [
  { id: 'hqmf-banner', name: 'バナー生成', color: '#f97316', displayOrder: 0 },
  { id: 'hqmf-product', name: '商品写真', color: null, displayOrder: 1 },
]

/** 統括の登録メディア。店の見本メディアの画像を統括の形に写す（統括に入れられるのは画像だけ）。 */
function hqMediaResponse(method, url, MEDIA_ITEMS) {
  const toHq = (item, index) => ({
    id: `hqm-${item.id}`, mediaId: item.id, kind: item.kind, filename: item.filename, mimeType: item.mimeType,
    sizeBytes: item.sizeBytes, width: item.width, height: item.height, url: item.url,
    folderId: index % 3 === 0 ? 'hqmf-banner' : index % 3 === 1 ? 'hqmf-product' : null,
    source: index % 3 === 0 ? 'banner' : 'upload', archivedAt: item.archivedAt ?? null, createdAt: item.createdAt,
    deliveredAccountIds: index % 2 === 0 ? ['visual-qa-account'] : [],
  })
  const all = MEDIA_ITEMS.filter((item) => item.kind === 'image').map(toHq)
  const active = all.filter((item) => item.archivedAt == null)
  const folders = HQ_FOLDERS.map((folder) => ({ ...folder, count: active.filter((item) => item.folderId === folder.id).length }))
  if (method !== 'GET') return null
  if (url.pathname === '/api/hq/media/summary') {
    const kindTotals = Object.fromEntries(['image', 'video', 'audio', 'file'].map((kind) => [kind, active.filter((item) => item.kind === kind).length]))
    return {
      total: active.length, kindTotals, undeliveredTotal: active.filter((item) => item.deliveredAccountIds.length === 0).length,
      archivedTotal: all.length - active.length, sizeBytes: active.reduce((sum, item) => sum + item.sizeBytes, 0),
      ungroupedCount: active.filter((item) => item.folderId == null).length, folders,
    }
  }
  if (url.pathname === '/api/hq/media/folders') return folders
  if (url.pathname !== '/api/hq/media') return null
  const folder = url.searchParams.get('folder') || 'all'
  const kind = url.searchParams.get('kind')
  const q = (url.searchParams.get('q') || '').toLowerCase()
  const sort = url.searchParams.get('sort') || 'newest'
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 20)))
  const offset = Math.max(0, Number(url.searchParams.get('offset') || 0))
  const items = (url.searchParams.get('archived') === '1' ? all.filter((item) => item.archivedAt != null) : active)
    .filter((item) => (folder === 'all' || (folder === 'none' ? item.folderId == null : item.folderId === folder))
      && (!kind || item.kind === kind) && (!q || item.filename.toLowerCase().includes(q)))
    .toSorted((left, right) => sort === 'oldest' ? left.createdAt.localeCompare(right.createdAt)
      : sort === 'name' ? left.filename.localeCompare(right.filename, 'ja')
      : sort === 'usage' ? right.deliveredAccountIds.length - left.deliveredAccountIds.length
      : right.createdAt.localeCompare(left.createdAt))
  return { items: items.slice(offset, offset + limit), total: items.length, limit, offset }
}

/** 登録メディアの撮影用応答。対象外は null。 */
export function mediaLibraryResponse(method, url, MEDIA_ITEMS) {
  if (method === 'GET' && (url.pathname === '/api/media' || url.pathname === '/api/media/counts')) return storeMediaResponse(url, MEDIA_ITEMS)
  if (url.pathname.startsWith('/api/hq/media')) return hqMediaResponse(method, url, MEDIA_ITEMS)
  return null
}
