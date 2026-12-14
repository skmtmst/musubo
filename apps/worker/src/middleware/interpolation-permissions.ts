import type { InterpolationSurface } from '@line-crm/shared';

/** 候補を使う入力欄自身の閲覧権限。定義種類の閲覧権限は別に検査する。 */
export const INTERPOLATION_SURFACE_PERMISSIONS: Record<InterpolationSurface,string> = {
  broadcast:'/broadcasts',scenario_first_step:'/scenarios',scenario_step:'/scenarios',
  template:'/templates',auto_reply:'/auto-replies',friend_add:'/friend-add-settings',
  reminder:'/reminders',chat:'/chats',chat_schedule:'/chats',mobile_chat:'/chats',
  quick_send:'/broadcasts',ec_auto_line:'/ec-commerce',nen_campaign:'/nen-campaigns',
  restaurant_followup:'/restaurant-test/line-followup',hq_broadcast:'/hq/broadcasts',
  hq_template:'/hq/templates',hq_delivery:'/hq/deliveries',booking_notice:'/booking/menus',
  form_reply:'/form-submissions',scenario_question:'/scenarios',automation:'/automations',
  rich_menu:'/rich-menus',friend_direct:'/friends',mileage_notification:'/mileage',
};
export const INTERPOLATION_READ_PERMISSIONS = [...new Set(Object.values(INTERPOLATION_SURFACE_PERMISSIONS))];
