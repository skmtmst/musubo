'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Printer } from 'lucide-react'
import Button from '@/components/shared/button'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import FilterChip from '@/components/shared/filter-chip'
import { Field } from '@/components/shared/form-controls'
import ListState from '@/components/shared/list-state'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import Select from '@/components/shared/select'
import { TextField } from '@/components/shared/text-field'
import { qrModules, type QrModules } from '@/lib/qr-image'
import PosterCanvas from './poster-canvas'
import {
  POSTER_COPY_MAX, POSTER_DESIGNS, POSTER_LANGUAGES, POSTER_PAPERS, posterFileName, posterSamples, translateCopy,
  type PosterDesign, type PosterLanguage, type PosterPaper,
} from './poster-design'
import { posterFile, type Poster } from './poster-draw'
import styles from './poster.module.css'

function saveFile(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}

/** 店頭に貼る友だち募集のポスター。ブラウザの中だけで作り、サーバーには何も残さない。 */
export default function PosterDialog({ url, routeName, shopName, coupon, onClose }: {
  /** 保存ずみの友だち追加URL。QR はこのURLで作る。 */
  url: string
  routeName: string
  shopName: string
  coupon: boolean
  onClose: () => void
}) {
  const [design, setDesign] = useState<PosterDesign>('green')
  const [paper, setPaper] = useState<PosterPaper>('A4')
  const [language, setLanguage] = useState<PosterLanguage>('ja')
  const [copy, setCopy] = useState(posterSamples('ja', false)[0])
  const [qr, setQr] = useState<QrModules | null>(null)
  const [qrFailed, setQrFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState<'png' | 'pdf' | null>(null)
  const [error, setError] = useState('')
  const preview = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    setQr(null)
    setQrFailed(false)
    void qrModules(url)
      .then((modules) => { if (!cancelled) setQr(modules) })
      .catch(() => { if (!cancelled) setQrFailed(true) })
    return () => { cancelled = true }
  }, [url, attempt])

  const posters = useMemo(() => qr ? Object.fromEntries(POSTER_DESIGNS.map(({ value }) =>
    [value, { design: value, paper, language, shopName, copy, qr }])) as Record<PosterDesign, Poster> : null,
  [qr, paper, language, shopName, copy])

  const download = async (format: 'png' | 'pdf') => {
    if (!posters || !preview.current || saving) return
    setSaving(format)
    setError('')
    try {
      saveFile(await posterFile(posters[design], format, getComputedStyle(preview.current).fontFamily), posterFileName(routeName, paper, format))
    } catch {
      setError('ポスターを保存できませんでした。もう一度お試しください。')
    } finally {
      setSaving(null)
    }
  }
  const changeLanguage = (next: PosterLanguage) => {
    setCopy(translateCopy(copy, language, next))
    setLanguage(next)
  }

  return (
    <Dialog open title="ポスターを作る" size="wide" contentLayout="form" fitViewport dirty={false} busy={saving !== null} error={error || undefined} onCancel={onClose}
      footer={<DialogActions align="center">
        <Button data-dialog-action="secondary" onClick={onClose} disabled={saving !== null}>キャンセル</Button>
        <Button onClick={() => download('png')} disabled={!qr || saving !== null} busy={saving === 'png'}><Download size={16} aria-hidden="true" />画像で保存</Button>
        <Button variant="primary" onClick={() => download('pdf')} disabled={!qr || saving !== null} busy={saving === 'pdf'}><Printer size={16} aria-hidden="true" />PDFで保存</Button>
      </DialogActions>}>
      <div className={styles.layout}>
        <div className={styles.choices}>
          <Field label="デザイン" optional={false}>
            <RadioCardGroup legend="デザイン" className={styles.designs}>
              {POSTER_DESIGNS.map(({ value, label }) => (
                <RadioCard key={value} name="poster-design" value={value} title={label} variant="compact" indicator="check"
                  checked={design === value} onChange={() => setDesign(value)}>
                  <span className={styles.thumbnail}>{posters ? <PosterCanvas poster={posters[value]} width={360} /> : null}</span>
                </RadioCard>
              ))}
            </RadioCardGroup>
          </Field>
          <div className={styles.copy}>
            <Field label="キャッチコピー" htmlFor="poster-copy">
              <TextField id="poster-copy" value={copy} maxLength={POSTER_COPY_MAX} onChange={(event) => setCopy(event.target.value)} />
            </Field>
            <div className={styles.samples} role="group" aria-label="キャッチコピーの見本">
              {posterSamples(language, coupon).map((sample) => (
                <FilterChip key={sample} selected={copy === sample} showCheck={false} onChange={() => setCopy(sample)}>{sample}</FilterChip>
              ))}
            </div>
          </div>
          <div className={styles.selects}>
            <Field label="紙の大きさ" htmlFor="poster-paper" optional={false}>
              <Select id="poster-paper" aria-label="紙の大きさ" size="full" value={paper} onChange={(value) => setPaper(value as PosterPaper)} options={POSTER_PAPERS} />
            </Field>
            <Field label="言葉" htmlFor="poster-language" optional={false}>
              <Select id="poster-language" aria-label="言葉" size="full" value={language} onChange={(value) => changeLanguage(value as PosterLanguage)} options={POSTER_LANGUAGES} />
            </Field>
          </div>
        </div>
        <div className={styles.preview} ref={preview}>
          {qrFailed ? <ListState density="compact" kind="error" title="QRコードを作れませんでした" onRetry={() => setAttempt((value) => value + 1)} />
            : posters ? <PosterCanvas poster={posters[design]} width={1000} label="ポスターの見本" /> : null}
        </div>
      </div>
    </Dialog>
  )
}
