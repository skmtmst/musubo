import type { AuthenticatedStaff } from './middleware/auth/principal/auth.js';
import { type ServerTiming } from './lib/server-timing-types.js';
import type { AgencyWithState } from '@line-crm/db';
import { type ImpersonationContext } from './middleware/impersonation-types.js';
import type { WorkerBindings } from './worker-bindings.js';

export type Env = {
  Bindings: WorkerBindings;
  Variables: {
    // 役割と読み取り専用は別の軸。middleware/auth.ts の AuthenticatedStaff と揃える。
    staff: AuthenticatedStaff;
    adminHandoffNonce?: string;
    /** route固有の監査を残した場合、共通middlewareとの二重記録を防ぐ。 */
    auditRecorded?: boolean;
    mfaAuditRecorded?: boolean;
    outputAuditRecorded?: boolean;
    outputAudit?: { count: number | null; accountId?: string; accountIds?: string[]; accountCounts?: Record<string, number>; targetId?: string; phase?: 'requested' | 'download' };
    /** 代理店の画面のAPIで、middleware/agency.ts が確かめた本人の代理店。 */
    agency?: AgencyWithState;
    /** 代理ログイン中（★37-5）。middleware/impersonation.ts が入れる。 */
    impersonation?: ImpersonationContext;
    /** スタイルで有効になった飲食店機能を、選択したLINEに限定する。 */
    restaurantScopedAccountId?: string;
    restaurantInventoryInsert?: {storeId:string;reservationId:string};
    restaurantPastAccess?: boolean;
    /** Successful reservation mutation: scope synchronous followups to its store. */
    restaurantMutationStore?: string;
    /** 基のD1。独立したお客さま通知と連携処理で要求内cacheを共有しない。 */
    restaurantBaseDb?: WorkerBindings['DB'];
    /** 店舗共用端末でサーバー検証を通過した操作担当者（権限昇格には使わず監査記録のみに使用）。 */
    storeDeviceOperator?: { id: string; name: string };
    /** 段ごとの経過時間。lib/server-timing.ts が入れる。 */
    serverTiming?: ServerTiming;
  };
};
