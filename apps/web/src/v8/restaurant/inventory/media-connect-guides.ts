/** 予約サイトごとの、通知先を足す場所と確認のしかた。メニューの名前は各サイトの管理画面に合わせる。 */
export type MediaConnectCode = 'tabelog' | 'hotpepper' | 'gurunavi' | 'retty'

export interface MediaConnectGuide {
  name: string
  adminUrl: string
  /** 通知先を足す所までの押す順。 */
  add: string[]
  /** 通知先を足した後、確認のメールが musubo に届いてからすること。 */
  confirm: 'pin' | 'login_link' | 'automatic'
  /** 確認の期限。決まっていないサイトは無し。 */
  limit?: string
}

export const MEDIA_CONNECT_GUIDES: Record<MediaConnectCode, MediaConnectGuide> = {
  tabelog: {
    name: '食べログ', adminUrl: 'https://owner.tabelog.com/',
    add: ['ネット予約の設定で、予約の通知を受け取るメールアドレスの欄を開く', 'コピーしたアドレスを貼り付けて、登録する'],
    confirm: 'login_link', limit: '24時間',
  },
  hotpepper: {
    name: 'ホットペッパーグルメ', adminUrl: 'https://www.cms.hotpepper.jp/CLN/login/',
    add: ['予約の通知メールを受け取るアドレスの設定を開く', 'コピーしたアドレスを貼り付けて、登録する'],
    confirm: 'automatic', limit: '24時間',
  },
  gurunavi: {
    name: '楽天ぐるなび', adminUrl: 'https://pro.gnavi.co.jp/',
    add: ['［予約管理］→［設定］→［通知先の設定］を開く', 'コピーしたアドレスを貼り付けて、登録する'],
    confirm: 'pin',
  },
  retty: {
    name: 'Retty', adminUrl: 'https://owner.retty.me/',
    add: ['左のメニューの［予約基本設定］→［予約通知先設定］を開く', '空いている「予約通知先Emailアドレス」に貼り付けて、登録する'],
    confirm: 'login_link', limit: '12時間',
  },
}

export const isMediaConnectCode = (code: string): code is MediaConnectCode => Object.hasOwn(MEDIA_CONNECT_GUIDES, code)
