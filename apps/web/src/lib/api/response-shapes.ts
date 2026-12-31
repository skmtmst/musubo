import type { MediaReplacementImpact } from '@line-crm/shared'

export function isResponseArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

export function isMediaReplacementImpact(value: unknown): value is MediaReplacementImpact {
  if (!value || typeof value !== 'object') return false
  const data = value as Partial<MediaReplacementImpact>
  return typeof data.replacement?.id === 'string'
    && typeof data.replacement?.filename === 'string'
    && typeof data.revision === 'string'
    && typeof data.canReplace === 'boolean'
    && typeof data.canPartiallyReplace === 'boolean'
    && typeof data.replaceableCount === 'number' && Number.isFinite(data.replaceableCount)
    && typeof data.blockedCount === 'number' && Number.isFinite(data.blockedCount)
    && isResponseArray(data.references)
    && (data.blockedCount <= 0 || Boolean(data.blockedByKind && typeof data.blockedByKind === 'object'))
}
