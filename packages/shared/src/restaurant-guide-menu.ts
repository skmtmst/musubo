import type { AccountStyle, SetupAnswer } from './style-api.js';

type MenuTarget = 'booking' | 'history' | 'menu' | 'access' | 'coupon' | 'stamp' | 'phone';
type MenuArea = { target: MenuTarget; x: number; y: number; width: number; height: number };

const halfHeight = 843;
const firstThird = 833;
const lastColumn = 1666;
const lastThird = 834;

const area = (target: MenuTarget, x: number, y: number, width: number, height = halfHeight): MenuArea => (
  { target, x, y, width, height }
);
const sixTiles = (lastRow: readonly MenuTarget[]) => (
  (['booking', 'history', 'menu', ...lastRow] as const).map((target, index) => (
    area(target, index % 3 * firstThird, index < 3 ? 0 : halfHeight, index % 3 === 2 ? lastThird : firstThird)
  ))
);

const halfWidth = 1250;
const wide = 1666;
const full = 2500;
const fullHeight = 1686;
/** 上の段は「ご予約」を横2つ分、その右に「予約の確認」。 */
const wideBookingRow = [area('booking', 0, 0, wide), area('history', wide, 0, lastThird)] as const;
const bottomRow = (targets: readonly [MenuTarget, MenuTarget, MenuTarget]) => targets.map((target, index) => (
  area(target, index * firstThird, halfHeight, index === 2 ? lastThird : firstThird)
));

/**
 * 型の見た目は5つ。事前確認で「使わない」と答えたボタンが無い形を、同じ見た目の別の形として持つ。
 * ボタンが減る分は残りのボタンを広げ、絵の大きさは同じにする。
 */
export const RESTAURANT_GUIDE_MENUS = {
  natural: {
    label: 'ナチュラル', detail: '緑・明朝・2×3', colors: ['#f8f5ea', '#1e4834', '#ebeee8', '#25362a'],
    areas: sixTiles(['coupon', 'stamp', 'access']),
  },
  modern: {
    label: 'モダン', detail: '白と黒・右縦1列+4', colors: ['#f9fafb', '#37373c', '#dcdce0', '#1D1D1F'],
    areas: [area('booking', lastColumn, 0, lastThird, fullHeight), area('history', 0, 0, firstThird),
      area('menu', firstThird, 0, firstThird), area('coupon', 0, halfHeight, firstThird), area('access', firstThird, halfHeight, firstThird)],
  },
  gentle: {
    label: 'やさしい', detail: '暖色・丸書体・バナー+3', colors: ['#faf5ed', '#a24d2b', '#f3eade', '#4a352b'],
    areas: [area('booking', 0, 0, full), area('menu', 0, halfHeight, firstThird),
      area('coupon', firstThird, halfHeight, firstThird), area('access', lastColumn, halfHeight, lastThird)],
  },
  night: {
    label: '夜（深い紺）', detail: '紺に金・2×3', colors: ['#121b2f', '#c2a45b', '#26375b', '#e5dcba'],
    areas: sixTiles(['coupon', 'phone', 'access']),
  },
  line: {
    label: 'LINEらしい', detail: 'LINE緑・4ボタン', colors: ['#ffffff', '#06c755', '#e7f3eb', '#1B1B1D'],
    areas: [area('booking', 0, 0, halfWidth), area('history', halfWidth, 0, halfWidth),
      area('coupon', 0, halfHeight, halfWidth), area('access', halfWidth, halfHeight, halfWidth)],
  },
  'natural-no-coupon': {
    label: 'ナチュラル', detail: '緑・明朝・5ボタン', colors: ['#f8f5ea', '#1e4834', '#ebeee8', '#25362a'],
    areas: [...wideBookingRow, ...bottomRow(['menu', 'stamp', 'access'])],
  },
  'natural-no-stamp': {
    label: 'ナチュラル', detail: '緑・明朝・5ボタン', colors: ['#f8f5ea', '#1e4834', '#ebeee8', '#25362a'],
    areas: [...wideBookingRow, ...bottomRow(['coupon', 'menu', 'access'])],
  },
  'natural-plain': {
    label: 'ナチュラル', detail: '緑・明朝・4ボタン', colors: ['#f8f5ea', '#1e4834', '#ebeee8', '#25362a'],
    areas: [area('booking', 0, 0, halfWidth), area('history', halfWidth, 0, halfWidth),
      area('menu', 0, halfHeight, halfWidth), area('access', halfWidth, halfHeight, halfWidth)],
  },
  'modern-no-coupon': {
    label: 'モダン', detail: '白と黒・右縦1列+3', colors: ['#f9fafb', '#37373c', '#dcdce0', '#1D1D1F'],
    areas: [area('booking', lastColumn, 0, lastThird, fullHeight), area('history', 0, 0, firstThird),
      area('menu', firstThird, 0, firstThird), area('access', 0, halfHeight, wide)],
  },
  'gentle-no-coupon': {
    label: 'やさしい', detail: '暖色・丸書体・バナー+2', colors: ['#faf5ed', '#a24d2b', '#f3eade', '#4a352b'],
    areas: [area('booking', 0, 0, full), area('menu', 0, halfHeight, halfWidth), area('access', halfWidth, halfHeight, halfWidth)],
  },
  'night-no-coupon': {
    label: '夜（深い紺）', detail: '紺に金・2×3', colors: ['#121b2f', '#c2a45b', '#26375b', '#e5dcba'],
    areas: sixTiles(['stamp', 'phone', 'access']),
  },
  'night-plain': {
    label: '夜（深い紺）', detail: '紺に金・5ボタン', colors: ['#121b2f', '#c2a45b', '#26375b', '#e5dcba'],
    areas: [...wideBookingRow, ...bottomRow(['menu', 'phone', 'access'])],
  },
  'line-no-coupon': {
    label: 'LINEらしい', detail: 'LINE緑・3ボタン', colors: ['#ffffff', '#06c755', '#e7f3eb', '#1B1B1D'],
    areas: [area('booking', 0, 0, full), area('history', 0, halfHeight, halfWidth), area('access', halfWidth, halfHeight, halfWidth)],
  },
} as const;

export type RestaurantGuideMenu = keyof typeof RESTAURANT_GUIDE_MENUS;
export const RESTAURANT_GUIDE_MENU_IDS = Object.keys(RESTAURANT_GUIDE_MENUS) as RestaurantGuideMenu[];

/** 選ぶ窓に並べる見た目の5つ。 */
export const RESTAURANT_GUIDE_MENU_LOOKS = ['natural', 'modern', 'gentle', 'night', 'line'] as const satisfies readonly RestaurantGuideMenu[];
export type RestaurantGuideMenuLook = typeof RESTAURANT_GUIDE_MENU_LOOKS[number];

/**
 * 事前確認の答えに合う形を返す。答えが無い（まだ答えていない）ときは元の形。
 * 「使う」と答えたボタンを足すことはしない。
 */
export function restaurantGuideMenuFor(look: RestaurantGuideMenuLook, uses?: { coupons: boolean; visitStamps: boolean } | null): RestaurantGuideMenu {
  if (!uses) return look;
  if (uses.coupons) return look === 'natural' && !uses.visitStamps ? 'natural-no-stamp' : look;
  if (look === 'natural') return uses.visitStamps ? 'natural-no-coupon' : 'natural-plain';
  if (look === 'night') return uses.visitStamps ? 'night-no-coupon' : 'night-plain';
  return `${look}-no-coupon`;
}

export function restaurantGuideMenu(style: AccountStyle, answer: SetupAnswer | undefined): RestaurantGuideMenu | undefined {
  if (style !== 'restaurant' || answer?.mode !== 'configured') return undefined;
  return RESTAURANT_GUIDE_MENU_IDS.find(id => id === answer.value);
}
