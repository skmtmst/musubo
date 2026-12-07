import { describe, expect, it } from 'vitest'
import {
  CROP_POSITION_OPTIONS,
  EMPTY_GENERATION_INPUT,
  activeGeneration,
  aspectBadge,
  exportSizeText,
  generationConditionRows,
  groupPresets,
  imageMatchesQuery,
  inputFromGeneration,
  isBannerCropPosition,
  monthLimitDetail,
  parseJstDateTime,
  presetKeysForShape,
  relativeUpdated,
  remainingPercent,
  shortDateTime,
  tileCaption,
  usageRefusal,
  usageStatusText,
  validateGenerationInput,
  type BannerGeneration,
  type BannerImage,
  type BannerPreset,
  type BannerUsage,
} from './hq-banners'

const presets: BannerPreset[] = [
  { key: 'line_rich_message', group: 'line', label: 'リッチメッセージ', note: '', aspectRatio: '1:1', apiSize: '1024x1024', targetWidth: 1040, targetHeight: 1040 },
  { key: 'line_rich_menu_large', group: 'line', label: 'リッチメニュー（大）', note: '', aspectRatio: '3:2', apiSize: '1536x1024', targetWidth: 2500, targetHeight: 1686 },
  { key: 'line_rich_menu_small', group: 'line', label: 'リッチメニュー（小）', note: '', aspectRatio: '3:1', apiSize: '1536x1024', targetWidth: 2500, targetHeight: 843 },
  { key: 'sns_story', group: 'sns', label: 'ストーリー', note: '', aspectRatio: '9:16', apiSize: '1024x1536', targetWidth: 1080, targetHeight: 1920 },
  { key: 'sns_x_post', group: 'sns', label: 'X 投稿', note: '', aspectRatio: '16:9', apiSize: '1536x1024', targetWidth: 1200, targetHeight: 675 },
]

const usage: BannerUsage = {
  month: { used: 42, limit: 150, remaining: 108 },
  today: { used: 8 },
  paused: false,
  pausedReason: null,
}

const generation: BannerGeneration = {
  id: 'g1',
  projectId: 'p1',
  status: 'done',
  mode: 'banner',
  presetKey: 'line_rich_message',
  aspectRatio: '1:1',
  apiSize: '1024x1024',
  quality: 'medium',
  textLines: ['2周年 春の感謝祭', '8/10〜8/23'],
  baseColor: '#FFFFFF',
  mainColor: '#D7263D',
  subColor: null,
  accentColor: null,
  personOption: 'without',
  customPrompt: '桜の花びら',
  freePrompt: null,
  finalPrompt: '...',
  engine: 'openai',
  modelName: 'gpt-image-2',
  requestedCount: 2,
  doneCount: 2,
  failedCount: 0,
  unitsPerImage: 1,
  errorMessage: null,
  createdBy: null,
  createdAt: '2026-09-12T21:40:00.000',
  startedAt: null,
  finishedAt: null,
}

const image: BannerImage = {
  id: 'i1',
  projectId: 'p1',
  generationId: 'g1',
  sequence: 1,
  source: 'generated',
  parentImageId: null,
  isFavorite: false,
  createdBy: null,
  createdAt: '2026-09-12T21:40:00.000',
  media: { id: 'm1', filename: 'banner.jpg', mimeType: 'image/jpeg', sizeBytes: 421_000, width: 1024, height: 1024, url: 'https://example.test/x.jpg' },
  generation,
  deliveredAccountIds: [],
}

describe('切り抜きの位置（R120）', () => {
  it('中央・上・下の3つだけ', () => {
    expect(CROP_POSITION_OPTIONS).toEqual([
      { value: 'center', label: '中央' },
      { value: 'top', label: '上' },
      { value: 'bottom', label: '下' },
    ])
    expect(isBannerCropPosition('center')).toBe(true)
    expect(isBannerCropPosition('left')).toBe(false)
  })

  it('初期値は中央で、「同じ設定でもう一度」も中央に戻る', () => {
    expect(EMPTY_GENERATION_INPUT.cropPosition).toBe('center')
    expect(inputFromGeneration(generation).cropPosition).toBe('center')
  })
})

describe('生成条件の手元の検査', () => {
  const base = { mode: 'banner' as const, presetKey: 'line_rich_message', cropPosition: 'center' as const, textLines: ['A'], baseColor: null, mainColor: null, subColor: null, accentColor: null, personOption: 'without' as const, customPrompt: '', freePrompt: '', count: 1, references: [] }

  it('用途・テキスト・枚数がそろえば通る', () => {
    expect(validateGenerationInput(base, 4)).toBeNull()
  })

  it.each([
    [{ ...base, presetKey: '' }, '用途'],
    [{ ...base, count: 5 }, '枚数'],
    [{ ...base, textLines: [' ', ''] }, 'テキスト'],
    [{ ...base, textLines: ['あ'.repeat(41)] }, '40文字'],
    [{ ...base, baseColor: 'white' }, 'ベースカラー'],
    [{ ...base, mainColor: 'red' }, 'メインカラー'],
    [{ ...base, subColor: '#12345' }, 'サブカラー'],
    [{ ...base, accentColor: '#1234567' }, '強調カラー'],
    [{ ...base, mode: 'free' as const, freePrompt: '' }, '説明'],
  ])('だめなときは理由を返す: %o', (input, fragment) => {
    expect(validateGenerationInput(input, 4)).toContain(fragment)
  })

  it('色はすけ具合つきの8桁も通る（★BG-2 P8ZUj）', () => {
    expect(validateGenerationInput({ ...base, mainColor: '#d7263d80' }, 4)).toBeNull()
  })

  it('自由入力ではテキストが無くてもよい', () => {
    expect(validateGenerationInput({ ...base, mode: 'free', textLines: [], freePrompt: '餃子の写真風' }, 4)).toBeNull()
  })
})

describe('用途の見出し', () => {
  it('LINE と SNS に分ける', () => {
    expect(groupPresets(presets).map(({ group, label }) => ({ group, label }))).toEqual([
      { group: 'line', label: 'LINE' },
      { group: 'sns', label: 'SNS' },
    ])
  })
})

describe('下の帯に出す書き出す大きさ（★BG-B `GcuH5`）', () => {
  it('選んでいる用途の寸法をそのまま書く', () => {
    expect(exportSizeText(presets, 'line_rich_message')).toBe('1040 × 1040 で書き出します')
    // 正方形以外も決め打ちにしない。
    expect(exportSizeText(presets, 'sns_story')).toBe('1080 × 1920 で書き出します')
  })

  it('用途が決まっていないときは何も書かない', () => {
    expect(exportSizeText(presets, '')).toBe('')
    expect(exportSizeText(presets, 'no_such_preset')).toBe('')
  })
})

describe('利用量の見せかた', () => {
  it('残りが足りないときは API と同じ言い方で断る', () => {
    expect(usageRefusal(usage, 2)).toBeNull()
    expect(usageRefusal({ ...usage, today: { used: 500 } }, 2)).toBeNull()
    expect(usageRefusal({ ...usage, month: { used: 150, limit: 150, remaining: 0 } }, 1)).toContain('今月の生成上限')
    expect(usageRefusal({ ...usage, paused: true, pausedReason: '失敗が続いたため一時停止しています' }, 1)).toContain('失敗が続いた')
  })

  it('今月の残りの下の文は、上限の決め方に合わせて数えたアカウント数かトライアル中を添える', () => {
    const month = { used: 0, limit: 90, remaining: 90 }
    expect(monthLimitDetail({ ...usage, month: { ...month, basis: 'accounts', accountCount: 3 } })).toMatch(/^上限 90枚（3アカウント）・\d+\/1 に戻る$/)
    expect(monthLimitDetail({ ...usage, month: { used: 0, limit: 10, remaining: 10, basis: 'trial', accountCount: null } })).toMatch(/^上限 10枚（トライアル中）・\d+\/1 に戻る$/)
    expect(monthLimitDetail({ ...usage, month: { used: 0, limit: 150, remaining: 150, basis: 'exempt', accountCount: null } })).toMatch(/^上限 150枚・\d+\/1 に戻る$/)
  })

  it('下部追従バーの文と、残りの割合', () => {
    expect(usageStatusText(usage, 2)).toBe('今月の残り 108枚。この生成で 2枚使います')
    expect(usageStatusText(null, 2)).toContain('確認して')
    expect(remainingPercent(usage)).toBe(72)
    expect(remainingPercent(null)).toBeNull()
  })
})

describe('日時', () => {
  it('DBの日本時間の壁時計を、時差を足して読む', () => {
    expect(parseJstDateTime('2026-09-12T21:40:00.000').toISOString()).toBe('2026-09-12T12:40:00.000Z')
    expect(parseJstDateTime('2026-09-12T12:40:00Z').toISOString()).toBe('2026-09-12T12:40:00.000Z')
  })

  it('今年の日付と、24時間以内だけ相対表示', () => {
    const now = new Date('2026-09-12T13:00:00Z') // 日本時間 22:00
    expect(shortDateTime('2026-09-12T21:40:00.000', now)).toBe('9月12日 21:40')
    expect(relativeUpdated('2026-09-12T21:57:00.000', now)).toBe('3分前')
    expect(relativeUpdated('2026-09-11T21:40:00.000', now)).toBe('9月11日 21:40')
    expect(relativeUpdated('2026-09-05T10:00:00.000', now)).toBe('9月5日 10:00')
  })
})

describe('画像の表示', () => {
  it('縦横比の札と、キャプション（品質は出さない）', () => {
    expect(aspectBadge(image)).toBe('1:1')
    expect(aspectBadge({ ...image, generation: null, media: { ...image.media, width: 1536, height: 1024 } })).toBe('3:2')
    const caption = tileCaption(image, presets)
    expect(caption).toContain('リッチメッセージ')
    expect(caption).not.toMatch(/スタンダード|medium|ライト|高精細/)
    expect(tileCaption({ ...image, source: 'upload', generation: null }, presets)).toContain('取り込み')
  })

  it('生成時の条件を項目に並べ、同じ設定をパネルへ戻せる', () => {
    const rows = generationConditionRows(image, presets)
    expect(rows.map((r) => r.label)).toEqual(['用途', 'テキスト', '色', '人物', '追加の指示', '作成'])
    expect(rows[1].value).toBe('1. 2周年 春の感謝祭\n2. 8/10〜8/23')
    expect(rows[2].value).toBe('ベース #FFFFFF・メイン #D7263D')
    expect(inputFromGeneration(generation)).toMatchObject({ mode: 'banner', presetKey: 'line_rich_message', textLines: ['2周年 春の感謝祭', '8/10〜8/23'], baseColor: '#FFFFFF', mainColor: '#D7263D', subColor: null, accentColor: null, count: 1 })
  })

  it('検索はテキスト・指示・プロジェクト名に当たる', () => {
    expect(imageMatchesQuery(image, '感謝祭')).toBe(true)
    expect(imageMatchesQuery(image, '桜')).toBe(true)
    expect(imageMatchesQuery(image, '定期便', '定期便のご案内')).toBe(true)
    expect(imageMatchesQuery(image, 'ラーメン')).toBe(false)
  })

  it('用途の形の絞り込みは、リッチメニューをほかの横長と分ける', () => {
    expect(presetKeysForShape(presets, 'square')).toEqual(['line_rich_message'])
    expect(presetKeysForShape(presets, 'rich_menu')).toEqual(['line_rich_menu_large', 'line_rich_menu_small'])
    expect(presetKeysForShape(presets, 'landscape')).toEqual(['sns_x_post'])
    expect(presetKeysForShape(presets, 'portrait')).toEqual(['sns_story'])
  })

  it('動いている生成だけを拾う', () => {
    expect(activeGeneration([generation])).toBeNull()
    expect(activeGeneration([{ ...generation, status: 'running' }])?.id).toBe('g1')
  })
})

describe('参照画像（★BG-B `L1ax1Y`・★BG-C `cOgWE`）', () => {
  const base = { mode: 'banner' as const, presetKey: 'line_rich_message', cropPosition: 'center' as const, textLines: [''], baseColor: null, mainColor: null, subColor: null, accentColor: null, personOption: 'without' as const, customPrompt: '', freePrompt: '', count: 1, references: [{ imageId: 'i1', mode: 'edit' as const }] }

  it('土台にする画像があれば、テキストが無くても通る', () => {
    expect(validateGenerationInput(base, 4)).toBeNull()
    expect(validateGenerationInput({ ...base, customPrompt: '文字を秋にする' }, 4)).toBeNull()
  })

  it('土台にする画像が無いときは、テキストか追加の指示が要る', () => {
    expect(validateGenerationInput({ ...base, references: [{ imageId: 'i1', mode: 'inspire' as const }] }, 4)).toContain('テキスト')
    expect(validateGenerationInput({ ...base, references: [] }, 4)).toContain('テキスト')
  })

  it('3枚までで、同じ画像は2回選べない', () => {
    const three = [
      { imageId: 'i1', mode: 'edit' as const },
      { imageId: 'i2', mode: 'parts' as const },
      { imageId: 'i3', mode: 'inspire' as const },
    ]
    expect(validateGenerationInput({ ...base, references: three }, 4)).toBeNull()
    expect(validateGenerationInput({ ...base, references: [...three, { imageId: 'i4', mode: 'inspire' as const }] }, 4)).toContain('3枚まで')
    expect(
      validateGenerationInput({ ...base, references: [{ imageId: 'i1', mode: 'edit' as const }, { imageId: 'i1', mode: 'inspire' as const }] }, 4),
    ).toContain('同じ画像')
  })

  it('条件の表と「同じ設定でもう一度」に参照画像が乗る', () => {
    const withRef = { ...image, generation: { ...generation, references: [{ imageId: 'i0', mode: 'inspire' as const }] } }
    expect(generationConditionRows(withRef, presets).find((r) => r.label === '参照画像')?.value).toBe('雰囲気を参考にする')
    const withTwo = {
      ...image,
      generation: { ...generation, references: [{ imageId: 'i0', mode: 'inspire' as const }, { imageId: 'i2', mode: 'parts' as const }] },
    }
    expect(generationConditionRows(withTwo, presets).find((r) => r.label === '参照画像')?.value).toBe('2枚（雰囲気を参考にする・素材を一部使う）')
    expect(generationConditionRows(image, presets).some((r) => r.label === '参照画像')).toBe(false)
    expect(inputFromGeneration(withRef.generation).references).toEqual([{ imageId: 'i0', mode: 'inspire' }])
    expect(inputFromGeneration(generation).references).toEqual([])
  })
})
