import { customerLookError, type CustomerLook } from './customer-look';
export const PREVIEW_CONFIG = 'musubo:booking-preview:config';
export const PREVIEW_READY = 'musubo:booking-preview:ready';
export const PREVIEW_KINDS = ['salon', 'restaurant', 'consult', 'event'] as const;
export type PreviewKind = typeof PREVIEW_KINDS[number];
export type PreviewConfig = { type: typeof PREVIEW_CONFIG; kind: PreviewKind; look: CustomerLook; accountName: string };
export function readPreviewConfig(raw: unknown): PreviewConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<PreviewConfig>;
  if (value.type !== PREVIEW_CONFIG || !PREVIEW_KINDS.includes(value.kind as PreviewKind)
    || customerLookError(value.look) || typeof value.accountName !== 'string' || value.accountName.length > 200) return null;
  return value as PreviewConfig;
}
