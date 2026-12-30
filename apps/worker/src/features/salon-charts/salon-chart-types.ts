export type SalonChartVisibilityScope = 'all_staff' | 'assigned_and_managers';

export type SalonChartLifecycleStatus = 'active' | 'archiving' | 'archived';

export type SalonChartPhotoScanStatus = 'clean' | 'pending' | 'quarantined' | 'rejected';

export interface SalonChartNoteItem {
  friendId: string;
  lineAccountId: string;
  accountName: string;
  cautionNote: string;
  isAttention: boolean;
  lockVersion: number;
  isFromPreviousStore: boolean;
  previousStoreName: string | null;
  previousStoreLabel: string | null;
  canEdit: boolean;
  updatedByStaffId: string | null;
  updatedByStaffName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SalonChartAttachedPhotoItem {
  id: string;
  filename: string;
  caption: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  sizeBytes: number;
  sortOrder: number;
  scanStatus: SalonChartPhotoScanStatus;
  contentPath: string;
  createdAt: string;
}

export interface SalonChartBookingSummary {
  id: string;
  lineAccountId: string;
  startsAt: string;
  endsAt: string;
  visitDate: string;
  visitTimeLabel: string;
  staffId: string | null;
  staffName: string | null;
  menuName: string | null;
  status: string;
  isFromPreviousStore: boolean;
  canCreateChart: boolean;
}

export interface SalonChartDetailItem {
  id: string;
  friendId: string;
  lineAccountId: string;
  accountName: string;
  isFromPreviousStore: boolean;
  previousStoreName: string | null;
  previousStoreLabel: string | null;
  bookingId: string | null;
  bookingSummary: SalonChartBookingSummary | null;
  staffId: string | null;
  staffName: string | null;
  staffIsRetired: boolean;
  visitDate: string;
  visitTimeLabel: string | null;
  menuSummary: string;
  visibilityScope: SalonChartVisibilityScope;
  treatmentSummary: string;
  formulaNote: string;
  nextProposal: string;
  cautionNote: string;
  photos: SalonChartAttachedPhotoItem[];
  lockVersion: number;
  canEdit: boolean;
  canArchive: boolean;
  createdByStaffId: string | null;
  updatedByStaffId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReadableSalonChartListItem {
  id: string;
  friendId: string;
  lineAccountId: string;
  isFromPreviousStore: boolean;
  previousStoreName: string | null;
  previousStoreLabel: string | null;
  visitDate: string;
  visitTimeLabel: string | null;
  staffId: string | null;
  staffName: string | null;
  bookingId: string | null;
  menuSummary: string;
  treatmentPreview: string;
  visibilityScope: SalonChartVisibilityScope;
  photoCount: number;
  hasCautionNote: boolean;
  restricted: false;
  canEdit: boolean;
  canArchive: boolean;
  lockVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface RestrictedSalonChartListItem {
  id: string;
  friendId: string;
  lineAccountId: string;
  isFromPreviousStore: boolean;
  previousStoreName: string | null;
  previousStoreLabel: string | null;
  visitDate: string;
  visitTimeLabel: null;
  staffId: string | null;
  staffName: string | null;
  bookingId: null;
  menuSummary: null;
  treatmentPreview: null;
  visibilityScope: 'assigned_and_managers';
  photoCount: null;
  hasCautionNote: null;
  restricted: true;
  canEdit: false;
  canArchive: false;
  lockVersion: null;
  createdAt: null;
  updatedAt: null;
}

export type SalonChartListItem = ReadableSalonChartListItem | RestrictedSalonChartListItem;

export interface SalonChartStaffOption {
  id: string;
  displayName: string;
  isSelf: boolean;
}

export type SalonChartSelectionStatus =
  | 'selected'
  | 'empty'
  | 'page_only'
  | 'restricted'
  | 'archived'
  | 'not_found'
  | 'booking_draft'
  | 'booking_not_found';

export interface SalonChartSelectionState {
  status: SalonChartSelectionStatus;
  chartId: string | null;
  bookingId: string | null;
  message: string | null;
}

export interface SalonChartPermissions {
  readOnly: boolean;
  canCreate: boolean;
  canEditNote: boolean;
  canBypassAssignedRestriction: boolean;
  canManageRestrictedStaffAssignment: boolean;
  canArchive: boolean;
  myStaffIds: string[];
}

export interface SalonChartOverviewResponse {
  friendId: string;
  lineAccountId: string;
  accountName: string;
  hasAnyContent: boolean;
  note: SalonChartNoteItem | null;
  previousNotes: SalonChartNoteItem[];
  items: SalonChartListItem[];
  selectedChart: SalonChartDetailItem | null;
  requestedBooking: SalonChartBookingSummary | null;
  restricted: boolean;
  selection: SalonChartSelectionState;
  staffOptions: SalonChartStaffOption[];
  permissions: SalonChartPermissions;
  paging: {
    limit: number;
    offset: number;
    hasMore: boolean;
    nextCursor: string | null;
    nextOffset: number | null;
  };
}

export interface NormalizedSalonChartPhotoInput {
  id: string;
  caption: string;
}

export interface ValidatedSalonChartWriteInput {
  bookingId: string | null;
  staffId: string | null;
  visitDate: string;
  visitTimeLabel: string | null;
  menuSummary: string;
  visibilityScope: SalonChartVisibilityScope;
  treatmentSummary: string;
  formulaNote: string;
  nextProposal: string;
  cautionNote: string;
  photos: NormalizedSalonChartPhotoInput[];
  expectedVersion: number | null;
}
