/** 友だち募集のポスターで選べる物と、紙に載る言葉。 */

export type PosterDesign = 'green' | 'white' | 'dark' | 'warm'
export type PosterPaper = 'A4' | 'A5' | 'postcard'
export type PosterLanguage = 'ja' | 'en' | 'zh' | 'ko'

export interface PosterColors { ground: string; name: string; headline: string; copy: string; guide: string }

export const POSTER_COPY_MAX = 24

export const POSTER_DESIGNS: { value: PosterDesign; label: string; colors: PosterColors }[] = [
  { value: 'green', label: 'グリーン', colors: { ground: '#1B8F4D', name: '#FFFFFF', headline: '#FFFFFF', copy: '#FFFFFF', guide: '#FFFFFF' } },
  { value: 'white', label: 'ホワイト', colors: { ground: '#FFFFFF', name: '#1B7F45', headline: '#1B7F45', copy: '#1B7F45', guide: '#1B7F45' } },
  { value: 'dark', label: 'ダーク', colors: { ground: '#1D2939', name: '#FFFFFF', headline: '#F8DDA8', copy: '#FFFFFF', guide: '#FFFFFF' } },
  { value: 'warm', label: 'あたたかい', colors: { ground: '#FEF4DC', name: '#5B3413', headline: '#D9591F', copy: '#5B3413', guide: '#5B3413' } },
]

/** 紙の実寸（mm）と、300dpi の画素の数。 */
export const POSTER_PAPERS: { value: PosterPaper; label: string; fileLabel: string; mm: [number, number]; pixels: [number, number] }[] = [
  { value: 'A4', label: 'A4（店頭・壁）', fileLabel: 'A4', mm: [210, 297], pixels: [2480, 3508] },
  { value: 'A5', label: 'A5（レジ横・卓上）', fileLabel: 'A5', mm: [148, 210], pixels: [1748, 2480] },
  { value: 'postcard', label: 'はがき（手渡し・同封）', fileLabel: 'はがき', mm: [100, 148], pixels: [1181, 1748] },
]

export interface PosterWords { headline: [string, string]; guide: string; samples: string[]; couponSample: string }

/** 見本の並び順は言葉どうしでそろえる。言葉を変えた時、選んでいた見本を同じ順番の物へ移す。 */
export const POSTER_LANGUAGES: { value: PosterLanguage; label: string; words: PosterWords }[] = [
  { value: 'ja', label: '日本語', words: {
    headline: ['友だち', '募集中'], guide: 'カメラで読み取って［追加］を押すだけ',
    samples: ['うれしい情報をLINEでお届け！', 'お店の最新情報をお届け！', 'LINEからかんたん予約！', '友だち限定のお得な情報！'],
    couponSample: '友だち追加でクーポンをプレゼント！',
  } },
  { value: 'en', label: '英語', words: {
    headline: ['Add us', 'on LINE'], guide: 'Scan with your camera and tap “Add”',
    samples: ['Good news on LINE!', 'Get our latest news!', 'Easy booking on LINE!', 'Friends-only offers!'],
    couponSample: 'Add us & get a coupon!',
  } },
  { value: 'zh', label: '中国語（繁体字）', words: {
    headline: ['加入', 'LINE好友'], guide: '用相機掃描，再點選「加入」即可',
    samples: ['用LINE接收好消息！', '第一時間掌握本店最新消息！', '用LINE輕鬆預約！', '好友專屬優惠！'],
    couponSample: '加入好友即送優惠券！',
  } },
  { value: 'ko', label: '韓国語', words: {
    headline: ['LINE', '친구 추가'], guide: '카메라로 스캔하고 [추가]를 누르면 끝',
    samples: ['반가운 소식을 LINE으로!', '매장의 최신 소식을 전해드려요!', 'LINE으로 간편 예약!', '친구 한정 특별 혜택!'],
    couponSample: '친구 추가하고 쿠폰 받으세요!',
  } },
]

export const posterColors = (design: PosterDesign) => POSTER_DESIGNS.find((item) => item.value === design)!.colors
export const posterPaper = (paper: PosterPaper) => POSTER_PAPERS.find((item) => item.value === paper)!
export const posterWords = (language: PosterLanguage) => POSTER_LANGUAGES.find((item) => item.value === language)!.words

/** クーポンの見本は、クーポンを渡すURLの時だけ出す。 */
export function posterSamples(language: PosterLanguage, coupon: boolean): string[] {
  const words = posterWords(language)
  return coupon ? [...words.samples, words.couponSample] : words.samples
}

/** 見本を選んでいた時だけ、新しい言葉の同じ見本へ移す。自分で書いた文は変えない。 */
export function translateCopy(copy: string, from: PosterLanguage, to: PosterLanguage): string {
  const index = posterSamples(from, true).indexOf(copy)
  return index < 0 ? copy : posterSamples(to, true)[index]
}

/** 保存する名前。ファイル名に使えない記号は「-」にする。 */
export function posterFileName(routeName: string, paper: PosterPaper, extension: 'png' | 'pdf'): string {
  const name = routeName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim()
  return `友だち募集ポスター_${name || 'URL'}_${posterPaper(paper).fileLabel}.${extension}`
}
