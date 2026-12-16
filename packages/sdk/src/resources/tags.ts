import { encodePathSegment } from '../path.js'
import type { HttpClient } from '../http.js'
import type { ApiResponse, Tag, CreateTagInput } from '../types.js'

export class TagsResource {
  constructor(
    private readonly http: HttpClient,
    private readonly defaultAccountId?: string,
  ) {}

  async list(params?: { accountId?: string }): Promise<Tag[]> {
    const accountId = params?.accountId ?? this.defaultAccountId
    const query = accountId ? `?lineAccountId=${encodeURIComponent(accountId)}` : ''
    const res = await this.http.get<ApiResponse<Tag[]>>(`/api/tags${query}`)
    return res.data
  }

  async create(input: CreateTagInput & { lineAccountId?: string }): Promise<Tag> {
    const body = { ...input }
    if (!body.lineAccountId && this.defaultAccountId) {
      body.lineAccountId = this.defaultAccountId
    }
    const res = await this.http.post<ApiResponse<Tag>>('/api/tags', body)
    return res.data
  }

  async delete(id: string, params?: { accountId?: string }): Promise<void> {
    const accountId = params?.accountId ?? this.defaultAccountId
    const query = accountId ? `?lineAccountId=${encodeURIComponent(accountId)}` : ''
    await this.http.delete(`/api/tags/${encodePathSegment(id)}${query}`)
  }
}
