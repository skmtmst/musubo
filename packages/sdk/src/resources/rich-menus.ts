import { encodePathSegment } from '../path.js'
import type { HttpClient } from '../http.js'
import type { ApiResponse, RichMenu, CreateRichMenuInput } from '../types.js'

export class RichMenusResource {
  constructor(
    private readonly http: HttpClient,
    private readonly defaultAccountId?: string,
  ) {}

  private scopedPath(path: string, params?: { accountId?: string }): string {
    const accountId = params?.accountId ?? this.defaultAccountId
    return accountId ? `${path}?accountId=${encodeURIComponent(accountId)}` : path
  }

  async list(params?: { accountId?: string }): Promise<RichMenu[]> {
    const res = await this.http.get<ApiResponse<RichMenu[]>>(this.scopedPath('/api/rich-menus', params))
    return res.data
  }

  async create(menu: CreateRichMenuInput, params?: { accountId?: string }): Promise<{ richMenuId: string }> {
    const res = await this.http.post<ApiResponse<{ richMenuId: string }>>(this.scopedPath('/api/rich-menus', params), menu)
    return res.data
  }

  async delete(richMenuId: string, params?: { accountId?: string }): Promise<void> {
    await this.http.delete(this.scopedPath(`/api/rich-menus/${encodePathSegment(richMenuId)}`, params))
  }

  async setDefault(richMenuId: string, params?: { accountId?: string }): Promise<void> {
    await this.http.post(this.scopedPath(`/api/rich-menus/${encodePathSegment(richMenuId)}/default`, params))
  }

  async uploadImage(
    richMenuId: string,
    imageData: string,
    contentType: string = 'image/png',
    params?: { accountId?: string },
  ): Promise<void> {
    await this.http.post(this.scopedPath(`/api/rich-menus/${encodePathSegment(richMenuId)}/image`, params), {
      imageData,
      contentType,
    })
  }
}
