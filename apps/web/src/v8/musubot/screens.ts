/**
 * むすぼんを出さない画面。
 * リッチメニューとリッチメッセージは、絵の上の細かい位置合わせをする画面なので、上に物を重ねない。
 */
const QUIET_SCREENS = /^\/(?:(?:hq\/)?rich-menus|getting-started\/rich-menu)(?:\/|$)/

export function showsMusubot(pathname: string): boolean {
  return !QUIET_SCREENS.test(pathname)
}

const RICH_MESSAGE = /^リッチメッセージ[\d,]*$/
const RICH_MESSAGE_ADDRESS = /[?&](?:tab|kind)=rich_message(?:&|$)/
const RICH_MESSAGE_FORM = '#te-rich-name'
const OPEN_TAB = '[aria-selected="true"]'

const names = (element: Element) => RICH_MESSAGE.test(element.textContent?.replace(/\s/g, '') ?? '')

/**
 * リッチメッセージの一覧・詳細・作る画面が出ているか。
 * テンプレートや一斉配信と同じ住所の中で開くので、画面に出ている物でも見分ける。
 */
export function isRichMessageOpen(): boolean {
  if (document.querySelector(RICH_MESSAGE_FORM)) return true
  const tabs = [...document.querySelectorAll(OPEN_TAB)]
  if (tabs.some(names) || [...document.querySelectorAll('dd')].some(names)) return true
  const { pathname, search } = window.location
  // タブが出た後は、選ばれているタブのほうが新しい。作る画面は、後ろの一覧のタブとは別の物を開いている。
  return RICH_MESSAGE_ADDRESS.test(search) && (tabs.length === 0 || pathname.startsWith('/templates/edit'))
}
