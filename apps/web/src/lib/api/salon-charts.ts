import type { ApiResponse } from '@line-crm/shared'
import { fetchApiBlob } from './transport/download'
import { fetchApi } from './transport/request'

export type SalonChartVisibilityScope = 'all_staff' | 'assigned_and_managers'
export type SalonChartPhotoScanStatus = 'clean' | 'pending' | 'quarantined' | 'rejected'

export type SalonChartNote = {
  friendId: string
  lineAccountId: string
  accountName: string
  cautionNote: string
  isAttention: boolean
  lockVersion: number
  isFromPreviousStore: boolean
  previousStoreName: string | null
  previousStoreLabel: string | null
  canEdit: boolean
  updatedByStaffId: string | null
  updatedByStaffName: string | null
  createdAt: string
  updatedAt: string
}

export type SalonChartAttachedPhoto = {
  id: string
  filename: string
  caption: string
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
  sizeBytes: number
  sortOrder: number
  scanStatus: SalonChartPhotoScanStatus
  contentPath: string
  createdAt: string
}

export type SalonChartUploadedPhoto = {
  id: string
  friendId: string
  lineAccountId: string
  filename: string
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
  sizeBytes: number
  width: number | null
  height: number | null
  scanStatus: SalonChartPhotoScanStatus
  contentPath: string
  createdAt: string
}

export type SalonChartBookingSummary = {
  id: string
  lineAccountId: string
  startsAt: string
  endsAt: string
  visitDate: string
  visitTimeLabel: string
  staffId: string | null
  staffName: string | null
  menuName: string | null
  status: string
  isFromPreviousStore: boolean
  canCreateChart: boolean
}

export type SalonChartDetail = {
  id: string
  friendId: string
  lineAccountId: string
  accountName: string
  isFromPreviousStore: boolean
  previousStoreName: string | null
  previousStoreLabel: string | null
  bookingId: string | null
  bookingSummary: SalonChartBookingSummary | null
  staffId: string | null
  staffName: string | null
  staffIsRetired: boolean
  visitDate: string
  visitTimeLabel: string | null
  menuSummary: string
  visibilityScope: SalonChartVisibilityScope
  treatmentSummary: string
  formulaNote: string
  nextProposal: string
  cautionNote: string
  photos: SalonChartAttachedPhoto[]
  lockVersion: number
  canEdit: boolean
  canArchive: boolean
  createdByStaffId: string | null
  updatedByStaffId: string | null
  createdAt: string
  updatedAt: string
}

export type ReadableSalonChartListItem = {
  id: string
  friendId: string
  lineAccountId: string
  isFromPreviousStore: boolean
  previousStoreName: string | null
  previousStoreLabel: string | null
  visitDate: string
  visitTimeLabel: string | null
  staffId: string | null
  staffName: string | null
  bookingId: string | null
  menuSummary: string
  treatmentPreview: string
  visibilityScope: SalonChartVisibilityScope
  photoCount: number
  hasCautionNote: boolean
  restricted: false
  canEdit: boolean
  canArchive: boolean
  lockVersion: number
  createdAt: string
  updatedAt: string
}

export type RestrictedSalonChartListItem = {
  id: string
  friendId: string
  lineAccountId: string
  isFromPreviousStore: boolean
  previousStoreName: string | null
  previousStoreLabel: string | null
  visitDate: string
  visitTimeLabel: null
  staffId: string | null
  staffName: string | null
  bookingId: null
  menuSummary: null
  treatmentPreview: null
  visibilityScope: 'assigned_and_managers'
  photoCount: null
  hasCautionNote: null
  restricted: true
  canEdit: false
  canArchive: false
  lockVersion: null
  createdAt: null
  updatedAt: null
}

export type SalonChartListItem = ReadableSalonChartListItem | RestrictedSalonChartListItem

export type SalonChartStaffOption = {
  id: string
  displayName: string
  isSelf: boolean
}

export type SalonChartSelectionStatus =
  | 'selected'
  | 'empty'
  | 'page_only'
  | 'restricted'
  | 'archived'
  | 'not_found'
  | 'booking_draft'
  | 'booking_not_found'

export type SalonChartSelectionState = {
  status: SalonChartSelectionStatus
  chartId: string | null
  bookingId: string | null
  message: string | null
}

export type SalonChartPermissions = {
  readOnly: boolean
  canCreate: boolean
  canEditNote: boolean
  canBypassAssignedRestriction: boolean
  canManageRestrictedStaffAssignment: boolean
  canArchive: boolean
  myStaffIds: string[]
}

export type SalonChartOverview = {
  friendId: string
  lineAccountId: string
  accountName: string
  hasAnyContent: boolean
  note: SalonChartNote | null
  previousNotes: SalonChartNote[]
  items: SalonChartListItem[]
  selectedChart: SalonChartDetail | null
  requestedBooking: SalonChartBookingSummary | null
  restricted: boolean
  selection: SalonChartSelectionState
  staffOptions: SalonChartStaffOption[]
  permissions: SalonChartPermissions
  paging: {
    limit: number
    offset: number
    hasMore: boolean
    nextCursor: string | null
    nextOffset: number | null
  }
}

export type SalonChartPhotoInput = {
  id: string
  caption?: string
}

export type CreateSalonChartInput = {
  bookingId?: string | null
  staffId?: string | null
  visitDate: string
  visitTimeLabel?: string | null
  menuSummary?: string
  visibilityScope?: SalonChartVisibilityScope
  treatmentSummary: string
  formulaNote?: string
  nextProposal?: string
  cautionNote?: string
  photos?: SalonChartPhotoInput[]
}

export type UpdateSalonChartInput = CreateSalonChartInput & {
  expectedVersion: number
}

export type SaveSalonChartNoteInput = {
  cautionNote: string
  isAttention: boolean
  expectedVersion: number
}

export const salonChartsApi = {
  overview: (
    friendId: string,
    params?: {
      limit?: number
      offset?: number
      cursor?: string | null
      chartId?: string | null
      bookingId?: string | null
      accountId?: string | null
      reload?: boolean
      signal?: AbortSignal
    },
  ) => {
    const query = new URLSearchParams()
    if (params?.limit !== undefined) query.set('limit', String(params.limit))
    if (params?.offset !== undefined) query.set('offset', String(params.offset))
    if (params?.cursor) query.set('cursor', params.cursor)
    if (params?.chartId) query.set('chartId', params.chartId)
    if (params?.bookingId) query.set('bookingId', params.bookingId)
    if (params?.accountId) query.set('accountId', params.accountId)
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return fetchApi<ApiResponse<SalonChartOverview>>(
      `/api/friends/${encodeURIComponent(friendId)}/salon-charts${suffix}`,
      {
        cache: params?.reload ? 'reload' : 'no-store',
        signal: params?.signal,
        accountId: params?.accountId,
      },
    )
  },

  get: (
    friendId: string,
    chartId: string,
    options?: { accountId?: string | null; signal?: AbortSignal },
  ) => {
    const query = new URLSearchParams()
    if (options?.accountId) query.set('accountId', options.accountId)
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return fetchApi<ApiResponse<{ chart: SalonChartDetail }>>(
      `/api/friends/${encodeURIComponent(friendId)}/salon-charts/${encodeURIComponent(chartId)}${suffix}`,
      {
        cache: 'no-store',
        signal: options?.signal,
        accountId: options?.accountId,
      },
    )
  },

  saveNote: (
    friendId: string,
    input: SaveSalonChartNoteInput,
    options?: { accountId?: string | null },
  ) => {
    const query = new URLSearchParams()
    if (options?.accountId) query.set('accountId', options.accountId)
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return fetchApi<ApiResponse<{ note: SalonChartNote }>>(
      `/api/friends/${encodeURIComponent(friendId)}/salon-chart-note${suffix}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
        accountId: options?.accountId,
      },
    )
  },

  create: (
    friendId: string,
    input: CreateSalonChartInput,
    idempotencyKey: string,
    options?: { accountId?: string | null },
  ) => {
    const query = new URLSearchParams()
    if (options?.accountId) query.set('accountId', options.accountId)
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return fetchApi<ApiResponse<{ chart: SalonChartDetail; replayed: boolean }>>(
      `/api/friends/${encodeURIComponent(friendId)}/salon-charts${suffix}`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(input),
        accountId: options?.accountId,
      },
    )
  },

  update: (
    friendId: string,
    chartId: string,
    input: UpdateSalonChartInput,
    options?: { accountId?: string | null },
  ) => {
    const query = new URLSearchParams()
    if (options?.accountId) query.set('accountId', options.accountId)
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return fetchApi<ApiResponse<{ chart: SalonChartDetail }>>(
      `/api/friends/${encodeURIComponent(friendId)}/salon-charts/${encodeURIComponent(chartId)}${suffix}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
        accountId: options?.accountId,
      },
    )
  },

  archive: (
    friendId: string,
    chartId: string,
    expectedVersion: number,
    options?: { accountId?: string | null },
  ) => {
    const query = new URLSearchParams({ expectedVersion: String(expectedVersion) })
    if (options?.accountId) query.set('accountId', options.accountId)
    return fetchApi<ApiResponse<{ chartId: string; lifecycleStatus: 'archived'; replayed: boolean }>>(
      `/api/friends/${encodeURIComponent(friendId)}/salon-charts/${encodeURIComponent(chartId)}?${query.toString()}`,
      {
        method: 'DELETE',
        body: JSON.stringify({ expectedVersion }),
        accountId: options?.accountId,
      },
    )
  },

  uploadPhoto: (
    friendId: string,
    file: Blob,
    options: {
      mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
      filename?: string
      accountId?: string | null
      signal?: AbortSignal
    },
  ) => {
    const query = new URLSearchParams()
    if (options.filename) query.set('filename', options.filename)
    if (options.accountId) query.set('accountId', options.accountId)
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return fetchApi<ApiResponse<{ photo: SalonChartUploadedPhoto; scanStatus: SalonChartPhotoScanStatus }>>(
      `/api/friends/${encodeURIComponent(friendId)}/salon-chart-photos${suffix}`,
      {
        method: 'POST',
        headers: { 'Content-Type': options.mimeType },
        body: file,
        signal: options.signal,
        accountId: options.accountId,
      },
    )
  },

  fetchPhotoBlob: (
    photoId: string,
    options?: { accountId?: string | null; signal?: AbortSignal },
  ) => {
    const query = new URLSearchParams()
    if (options?.accountId) query.set('accountId', options.accountId)
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return fetchApiBlob(
      `/api/salon-chart-photos/${encodeURIComponent(photoId)}/content${suffix}`,
      {
        cache: 'no-store',
        signal: options?.signal,
        accountId: options?.accountId,
      },
      { quiet: true },
    )
  },
}
