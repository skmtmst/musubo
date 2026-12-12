import { encodePathSegment } from '../path.js'
import type { HttpClient } from '../http.js'
import type { ApiResponse } from '../types.js'

export interface AdPlatform {
  id: string
  name: string
  displayName: string | null
  config: Record<string, unknown>
  isActive: boolean
  lineAccountId: string | null
  createdAt: string
  updatedAt: string
}

export interface AdConversionLog {
  id: string
  adPlatformId: string
  friendId: string
  lineAccountId: string | null
  eventName: string
  clickId: string | null
  clickIdType: string | null
  status: string
  errorMessage: string | null
  createdAt: string
}

export interface CreateAdPlatformInput {
  name: 'meta' | 'x' | 'google' | 'tiktok'
  displayName?: string
  config: Record<string, unknown>
  lineAccountId: string
}

export interface UpdateAdPlatformInput {
  name?: string
  displayName?: string | null
  config?: Record<string, unknown>
  isActive?: boolean
  lineAccountId?: string | null
}

export class AdPlatformsResource {
  constructor(
    private readonly http: HttpClient,
    private readonly defaultAccountId?: string,
  ) {}

  async list(params?: { accountId?: string }): Promise<AdPlatform[]> {
    const accountId = params?.accountId ?? this.defaultAccountId
    const query = accountId ? `?lineAccountId=${encodeURIComponent(accountId)}` : ''
    const res = await this.http.get<ApiResponse<AdPlatform[]>>(`/api/ad-platforms${query}`)
    return res.data
  }

  async create(input: Omit<CreateAdPlatformInput, 'lineAccountId'> & { lineAccountId?: string }): Promise<AdPlatform> {
    const body = {
      ...input,
      ...(input.lineAccountId === undefined && this.defaultAccountId ? { lineAccountId: this.defaultAccountId } : {}),
    }
    const res = await this.http.post<ApiResponse<AdPlatform>>('/api/ad-platforms', body)
    return res.data
  }

  async update(id: string, input: UpdateAdPlatformInput): Promise<AdPlatform> {
    const res = await this.http.put<ApiResponse<AdPlatform>>(`/api/ad-platforms/${encodePathSegment(id)}`, input)
    return res.data
  }

  async delete(id: string): Promise<void> {
    await this.http.delete(`/api/ad-platforms/${encodePathSegment(id)}`)
  }

  async getLogs(id: string, limit?: number): Promise<AdConversionLog[]> {
    const path = limit
      ? `/api/ad-platforms/${encodePathSegment(id)}/logs?limit=${limit}`
      : `/api/ad-platforms/${encodePathSegment(id)}/logs`
    const res = await this.http.get<ApiResponse<AdConversionLog[]>>(path)
    return res.data
  }

  async test(
    platform: string,
    eventName: string,
    friendId?: string,
    params?: { accountId?: string },
  ): Promise<{ message: string }> {
    const lineAccountId = params?.accountId ?? this.defaultAccountId
    const res = await this.http.post<ApiResponse<{ message: string }>>('/api/ad-platforms/test', {
      platform,
      eventName,
      friendId,
      ...(lineAccountId ? { lineAccountId } : {}),
    })
    return res.data
  }
}
