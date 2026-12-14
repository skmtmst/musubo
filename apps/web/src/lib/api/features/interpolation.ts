import type { ApiResponse, InterpolationCandidatesRequest, InterpolationCandidatesResponse } from '@line-crm/shared'
import type { FetchApiOptions } from '../types/transport'
import { fetchApi } from '../transport/request'

export const interpolationMethods = {
  interpolation: {
    /** 定義と見本だけを取得する。回答履歴や個人の値は取得しない。 */
    candidates: (request: InterpolationCandidatesRequest, options?: FetchApiOptions) => {
      const query = new URLSearchParams({ accountId: request.accountId, surface: request.surface, media: request.media })
      for (const id of request.targetAccountIds ?? []) query.append('targetAccountIds', id)
      if (request.interpolationMappings) query.set('interpolationMappings', JSON.stringify(request.interpolationMappings))
      return fetchApi<ApiResponse<InterpolationCandidatesResponse>>(`/api/interpolation/candidates?${query}`, options)
    },
  },
}
