import { encodePathSegment } from '../path.js'
import type { HttpClient } from '../http.js'
import type { ApiResponse, UploadedImage, UploadImageInput } from '../types.js'

export class ImagesResource {
  constructor(
    private readonly http: HttpClient,
    private readonly defaultAccountId?: string,
  ) {}

  private scopedPath(path: string, params?: { accountId?: string }): string {
    const accountId = params?.accountId ?? this.defaultAccountId
    return accountId ? `${path}?account_id=${encodeURIComponent(accountId)}` : path
  }

  async upload(input: UploadImageInput, params?: { accountId?: string }): Promise<UploadedImage> {
    const res = await this.http.post<ApiResponse<UploadedImage>>(this.scopedPath('/api/images', params), input)
    return res.data
  }

  async delete(key: string, params?: { accountId?: string }): Promise<void> {
    await this.http.delete(this.scopedPath(`/api/images/${key.split('/').map(encodePathSegment).join('/')}`, params))
  }
}
