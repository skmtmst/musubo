export type View = 'pick' | 'course' | 'confirm' | 'done' | 'mine';
export type Course = import('@line-crm/shared').RestaurantCustomerCourse;
export type Store = { id: string; name: string; timezone: string; reservationForm?:import('@line-crm/shared').RestaurantReservationFormSettings;
  /** アレルギーの候補（管理画面・友だち情報と同じアカウントの一覧）。古い API では無い。 */
  allergyOptions?: string[] };
