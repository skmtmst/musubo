'use client'

import type { CSSProperties, ReactNode } from 'react'
import { couponCardBubble, type AssetPayloadInput } from '@line-crm/shared'
import { safeFlexAssetUrl, sampleFlexText } from '@/components/flex-preview'
import type { InsertTokenNames } from './insert-tokens'
import styles from './line-preview-coupon.module.css'

type Node = Record<string, unknown> & { type?: string; contents?: Node[] }

/*
 * 寸法は、実物の LINE（iPhone・幅402pt）に届いたクーポンの写真から測った値。
 * 1u＝実物の 1pt。見本の幅に合わせて全体を同じ比率で縮めるので、折り返す所も実物とそろう。
 */
const u = (value: number) => `calc(${value} * var(--line-u))`
const TEXT: Record<string, number> = { xs: 12, sm: 13, md: 15, lg: 18, xl: 20.5, xxl: 26.5 }
const px = (value: unknown, fallback: number) => typeof value === 'string' && value.endsWith('px') ? parseFloat(value) : fallback
const GAP: Record<string, number> = { sm: 7, md: 9 }

function draw(node: Node, key: number, gap: number, horizontal: boolean): ReactNode {
  const space: CSSProperties = key > 0 && gap ? (horizontal ? { marginLeft: u(gap) } : { marginTop: u(gap) }) : {}
  if (node.type === 'separator') return <div key={key} className={styles.separator} style={space} />
  if (node.type === 'text') return <p key={key} className={styles.text} style={{
    ...space, fontSize: u(TEXT[String(node.size ?? 'md')] ?? 15), fontWeight: node.weight === 'bold' ? 700 : 400,
    color: typeof node.color === 'string' ? node.color : undefined, textDecoration: node.decoration === 'line-through' ? 'line-through' : undefined,
  }}>{String(node.text ?? '')}</p>
  if (node.type === 'button') {
    const action = node.action as { label?: unknown } | undefined
    return <div key={key} className={styles.button} style={{ ...space, backgroundColor: String(node.color ?? '#17c950') }}>{String(action?.label ?? '')}</div>
  }
  if (node.type === 'box') return <div key={key} style={space}>{box(node)}</div>
  return null
}

function box(node: Node): ReactNode {
  const all = px(node.paddingAll, 0), horizontal = node.layout === 'horizontal'
  return <div className={horizontal ? styles.row : undefined} style={{
    padding: `${u(px(node.paddingTop, all))} ${u(px(node.paddingEnd, all))} ${u(px(node.paddingBottom, all))} ${u(px(node.paddingStart, all))}`,
    borderRadius: u(px(node.cornerRadius, 0)), backgroundColor: typeof node.backgroundColor === 'string' ? node.backgroundColor : undefined,
  }}>{(node.contents ?? []).map((child, index) => draw(child, index, GAP[String(node.spacing ?? '')] ?? 0, horizontal))}</div>
}

/**
 * クーポンを配信した時に、お客さまの LINE に届くカード。
 * 中身は送る時と同じ関数（couponCardBubble）から作り、実物の寸法で描く。作成中で足りない項目は「—」のまま出す。
 */
export default function LinePreviewCoupon({ payload, name, accountName, iconUrl, time, tokenNames }: {
  payload: AssetPayloadInput; name: string; accountName?: string | null; iconUrl?: string | null; time?: string; tokenNames?: InsertTokenNames
}) {
  const card = sampleFlexText(couponCardBubble(payload, name), tokenNames) as { hero?: { url?: string }; body: Node; footer: Node }
  const photo = card.hero ? safeFlexAssetUrl(card.hero.url) : null
  const icon = safeFlexAssetUrl(iconUrl ?? undefined)
  /* 日付つきで渡す画面もある。LINE と同じく、横には時刻だけを出す。 */
  const clock = time?.match(/\d{1,2}:\d{2}$/)?.[0]
  return <div className={styles.fit} data-line-preview-coupon="" data-preview-full="">
    <div className={styles.message}>
      <span className={styles.avatar} aria-hidden="true">{icon ? <img src={icon} alt="" width={30} height={30} /> : (accountName?.trim().charAt(0) || '店')}</span>
      <div className={styles.card}>
        {photo ? <img className={styles.photo} src={photo} alt="クーポンの画像" width={300} height={300} referrerPolicy="no-referrer" /> : null}
        <div className={styles.body}>{box(card.body)}</div>
        <div className={styles.footer}>{box(card.footer)}</div>
      </div>
      {clock ? <span className={styles.time}>{clock}</span> : null}
    </div>
  </div>
}
