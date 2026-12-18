/** 統括の登録メディア。hq-templates の動画・音声はこの容量枠に含まない。 */
export interface HqMediaStorageQuota {
  scope: 'hq-media-library';
  excludedScopes: ['hq-templates'];
  usageBytes: number;
  reservedBytes: number;
  limitBytes: number;
  remainingBytes: number;
  usageRate: number;
  state: 'normal' | 'notice' | 'warning' | 'full';
}

export interface HqMediaLibraryItem {
  id: string;
  mediaId: string;
  kind: 'image' | 'video' | 'audio' | 'file';
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  url: string;
  folderId: string | null;
  source: 'upload' | 'banner';
  archivedAt: string | null;
  deletedAt?: string | null;
  publication: {state:'active' | 'withdrawn'} | null;
  createdAt: string;
  deliveredAccountIds: string[];
}
