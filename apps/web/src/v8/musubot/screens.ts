/**
 * むすぼんを出さない画面。
 * リッチメニューは、絵の上の細かい位置合わせをする画面なので、上に物を重ねない。
 */
const QUIET_SCREENS = /^\/(?:hq\/)?rich-menus(?:\/|$)/

export function showsMusubot(pathname: string): boolean {
  return !QUIET_SCREENS.test(pathname)
}
