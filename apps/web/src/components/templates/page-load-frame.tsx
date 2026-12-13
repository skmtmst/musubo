import type { ReactNode } from 'react'
import { PageFrame, PageHeading } from './page-frame'

/** 対象未指定・読込中・取得失敗でも、何の画面か分かる見出しを残す。 */
export default function PageLoadFrame({ title, children }: { title: string; children: ReactNode }) {
  return <PageFrame kind="detail" heightMode="content"><PageHeading title={title} />{children}</PageFrame>
}
