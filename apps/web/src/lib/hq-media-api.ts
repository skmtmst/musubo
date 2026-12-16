import { fetchApi } from './api'

/** 統括の登録メディア（左メニュー「登録メディア一覧」）。実体は統括の置き場にあり、選んで店へ配る。 */
export type HqMediaKind = 'image' | 'video' | 'audio' | 'file'

export interface HqMediaItem {
  id: string
  mediaId: string
  kind: HqMediaKind
  filename: string
  mimeType: string
  sizeBytes: number
  width: number | null
  height: number | null
  url: string
  folderId: string | null
  /** upload：この一覧で登録したもの。banner：バナー生成で作った画像。 */
  source: 'upload' | 'banner'
  archivedAt: string | null
  createdAt: string
  deliveredAccountIds: string[]
}

export interface HqMediaFolder {
  id: string
  name: string
  color: string | null
  displayOrder: number
  count: number
}

export interface HqMediaSummary {
  total: number
  kindTotals: Record<HqMediaKind, number>
  undeliveredTotal: number
  archivedTotal: number
  sizeBytes: number
  ungroupedCount: number
  folders: HqMediaFolder[]
}

export interface HqMediaListQuery {
  /** 'all'・'none'（未分類）・フォルダの id。 */
  folder?: string
  kind?: HqMediaKind
  q?: string
  archived?: boolean
  sort?: 'newest' | 'oldest' | 'name' | 'usage'
  limit?: number
  offset?: number
}

type Response<T> = { success: true; data: T }
const path = (s = '') => `/api/hq/media${s}`
const id = (value: string) => encodeURIComponent(value)
const send = <T>(s: string, body: unknown, method = 'POST') => fetchApi<Response<T>>(path(s), { method, body: JSON.stringify(body) })

export const hqMediaApi = {
  /** 公開URLの画像をファイルとして受け取る（店の api.media.download と同じ役目）。 */
  download: async (url: string): Promise<Blob> => {
    const response = await fetch(url)
    if (!response.ok) throw new Error('download')
    return response.blob()
  },
  list: (query: HqMediaListQuery = {}) => {
    const params = new URLSearchParams()
    if (query.folder) params.set('folder', query.folder)
    if (query.kind) params.set('kind', query.kind)
    if (query.q?.trim()) params.set('q', query.q.trim())
    if (query.archived) params.set('archived', '1')
    if (query.sort && query.sort !== 'newest') params.set('sort', query.sort)
    if (query.limit) params.set('limit', String(query.limit))
    if (query.offset) params.set('offset', String(query.offset))
    const qs = params.toString()
    return fetchApi<Response<{ items: HqMediaItem[]; total: number; limit: number; offset: number }>>(path(qs ? `?${qs}` : ''))
  },
  summary: () => fetchApi<Response<HqMediaSummary>>(path('/summary')),
  folders: () => fetchApi<Response<HqMediaFolder[]>>(path('/folders')),
  createFolder: (name: string, color?: string | null) => send<HqMediaFolder>('/folders', { name, color }),
  updateFolder: (folderId: string, name: string, color?: string | null) => send<null>(`/folders/${id(folderId)}`, { name, color }, 'PATCH'),
  deleteFolder: (folderId: string) => fetchApi<Response<null>>(path(`/folders/${id(folderId)}`), { method: 'DELETE' }),
  upload: (input: { filename: string; data: string; folderId?: string | null; width?: number | null; height?: number | null }) => send<HqMediaItem>('', input),
  update: (mediaId: string, input: { filename?: string; folderId?: string | null }) => send<HqMediaItem>(`/${id(mediaId)}`, input, 'PATCH'),
  archive: (mediaId: string) => send<null>(`/${id(mediaId)}/archive`, {}),
  restore: (mediaId: string) => send<null>(`/${id(mediaId)}/restore`, {}),
  remove: (mediaId: string) => fetchApi<Response<null>>(path(`/${id(mediaId)}`), { method: 'DELETE' }),
  deliver: (mediaId: string, lineAccountIds: string[]) =>
    send<{ item: HqMediaItem; deliveries: Array<{ lineAccountId: string; mediaId: string; alreadyDelivered: boolean }> }>(`/${id(mediaId)}/deliver`, { lineAccountIds }),
}

/** 登録する画像を、送れる形（data URL）にする。 */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('ファイルを読み込めませんでした'))
    reader.readAsDataURL(file)
  })
}
