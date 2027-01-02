import { customerLookError, type CustomerLook } from './customer-look.js';

/** 管理画面の料理の編集から、お客さまのメニューの見本へ渡す内容。 */
export const MENU_PREVIEW_CONFIG = 'musubo:menu-preview:config';
/** 見本の中で詳細を閉じた・開いた時に、管理画面の切り替えへ知らせる。 */
export const MENU_PREVIEW_VIEW = 'musubo:menu-preview:view';
export type MenuPreviewView = 'list' | 'detail';
export interface MenuPreviewItem {
  kind: 'course' | 'a_la_carte';
  name: string;
  /** 値段がまだ無い時は null。0円とは出さない。 */
  price: number | null;
  description: string | null;
  durationMinutes: number | null;
  servicePeriods: string[];
  allergens: string[];
  photos: Array<{ id: string; url: string; x: number; y: number }>;
}
export interface MenuPreviewConfig {
  type: typeof MENU_PREVIEW_CONFIG;
  look: CustomerLook;
  storeName: string;
  view: MenuPreviewView;
  item: MenuPreviewItem;
}

const PHOTO_DATA = /^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/;
const PHOTO_MAX = 8 * 1024 * 1024;
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 100 && value.every((entry) => text(entry, 200));
const percent = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 100;

/** 形が違う物は見本に出さない。写真は画像データだけを通し、外の URL は読ませない。 */
export function readMenuPreviewConfig(raw: unknown): MenuPreviewConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<MenuPreviewConfig>;
  const item = value.item;
  if (value.type !== MENU_PREVIEW_CONFIG || customerLookError(value.look) || !text(value.storeName, 200)
    || (value.view !== 'list' && value.view !== 'detail') || !item || typeof item !== 'object') return null;
  if ((item.kind !== 'course' && item.kind !== 'a_la_carte') || !text(item.name, 1000)
    || (item.price !== null && !Number.isFinite(item.price)) || (item.description !== null && !text(item.description, 2000))
    || (item.durationMinutes !== null && !Number.isFinite(item.durationMinutes))
    || !texts(item.servicePeriods) || !texts(item.allergens) || !Array.isArray(item.photos) || item.photos.length > 5) return null;
  return {
    type: MENU_PREVIEW_CONFIG, look: value.look as CustomerLook, storeName: value.storeName, view: value.view,
    item: {
      kind: item.kind, name: item.name, price: item.price, description: item.description, durationMinutes: item.durationMinutes,
      servicePeriods: item.servicePeriods, allergens: item.allergens,
      photos: item.photos.flatMap((photo, index) => photo && text(photo.url, PHOTO_MAX) && PHOTO_DATA.test(photo.url) && percent(photo.x) && percent(photo.y)
        ? [{ id: `sample-photo-${index + 1}`, url: photo.url, x: photo.x, y: photo.y }] : []),
    },
  };
}
