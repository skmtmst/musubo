import type { RestaurantReservationFormHealth } from './restaurant-reservation-form.js';

export interface RestaurantBookingExposure {
  reservationLink: boolean;
  publicReservationMenu: boolean;
  availableCapacity: boolean;
}

/** 選んでいる1店舗の設定状況。空席数や予約件数は完了条件にしない。 */
export interface RestaurantSetupProgress {
  storeId: string;
  lineAccountId?: string | null;
  tables: boolean;
  hours: boolean;
  /**
   * 営業時間の元。Google の接続が1件でもあれば google（Google の営業時間で判定）、
   * 無ければ manual（予約枠・在庫の「営業時間」に手で入れた時間で判定）。
   */
  hoursSource?: 'google' | 'manual';
  menus: boolean;
  /** 開店準備のコース登録。公開しているコースまたは必須項目を保存したコースの下書きがある（単品だけでは済みにしない）。 */
  courseRegistered?: boolean;
  reception: boolean;
  /** 実際の受付を案内するための実測。開店準備の済み判定には含めない。 */
  bookingExposure?: RestaurantBookingExposure;
  followup: boolean;
  reservationForm?: RestaurantReservationFormHealth;
  /** 保存機能導入後のSELECT集計。未提供時は従来のfollowupを使う。 */
  /** はじめにやることの後の「もっと使いこなす」（A08）。店のLINEアカウントで実際に設定できているか。 */
  moreGuide?: { friendAddUrl: boolean; couponPublished: boolean; visitStampCard: boolean; reviewRequest: boolean };
  followupSetup?: { notUsing: boolean; decidedAt: string | null; version: number; anyEnabled: boolean };
  /**
   * グルメサイト・予約サイトとつなぐ手順（A06）。address は有効な取り込みアドレスがあるか、
   * confirmed は案内の［完了して次へ］を押したか。両方そろうと済み。
   */
  bookingSites?: { address: boolean; confirmed: boolean };
}
