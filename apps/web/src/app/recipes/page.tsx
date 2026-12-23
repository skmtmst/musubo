'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { api, type Recipe } from '@/lib/api'
import { useAccount } from '@/contexts/account-context'
import { usePageTitle } from '@/components/shell/page-chrome'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import PageHeader from '@/components/shared/page-header'
import StatusBadge from '@/components/shared/status-badge'
import {
  apiRecipeRequirements,
  featureLabel,
} from './recipe-catalog'
import styles from './recipes.module.css'
import { formatNumber } from '@/lib/format'

/**
 * 設計 ★管理画面 34-2「レシピ一覧」（`y0P0Qx`）。
 *
 * レシピ・必要機能・複製回数はサーバの正本を読む。
 */
export default function RecipesPage() {
  /* ★管理画面 C7: 題はトップバーに一本化し、本文の大きな見出しを出さない（PageHeader が同じ題なら隠す）。 */
  usePageTitle('レシピから作る')
  const { selectedAccountId, loading: accountLoading } = useAccount()
  const [recipes, setRecipes] = useState<Recipe[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  /*
   * D025/M043: 捕まえた取得失敗は共通部品へ渡す。403 は権限の案内に
   * なり再試行口は出ない。429 は待ち秒数を添えた案内になる。
   */
  const [loadError, setLoadError] = useState<unknown>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (accountLoading) return
    let alive = true
    setStatus('loading')
    setLoadError(null)
    void api.recipes
      .list(selectedAccountId ?? undefined)
      .then((res) => {
        if (!alive) return
        if (!res.success) {
          setStatus('error')
          return
        }
        setRecipes(res.data)
        setStatus('ready')
      })
      .catch((caught) => {
        if (!alive) return
        setLoadError(caught)
        setStatus('error')
      })
    return () => {
      alive = false
    }
  }, [accountLoading, selectedAccountId, reloadKey])

  return (
    <div className={styles.page}>
      <PageHeader inset="none"
        breadcrumb={[{ label: 'レシピ' }]}
        title="レシピから作る"
        help="よくある組み立てを、まとめて下書きにします。作られるのは、ふつうのタグ・ルール・シナリオ・テンプレートです。レシピとはつながらないので、あとから自由に直せます。公開はひとつずつ自分で行います。"
      />

      {status !== 'ready' ? (
        <ListState
          kind={status === 'error' ? 'error' : 'loading'}
          error={loadError ?? undefined}
          onRetry={status === 'error' ? () => setReloadKey((key) => key + 1) : undefined}
        />
      ) : recipes.length === 0 ? (
        <ListState
          kind="empty"
          title="使えるレシピがありません"
          description="レシピがなくても、タグ・自動化・シナリオはひとつずつ自分で作れます。レシピを使いたい場合は運営へ依頼してください。"
          action={(
            <>
              {/* #975 U072: 行き止まりにしない。自分で作る入口を出す。 */}
              <Button href="/automations/new">自動化を自分で作る</Button>
              <Button href="/scenarios">シナリオを自分で作る</Button>
              <Button href="/settings">機能設定を確認する</Button>
            </>
          )}
        />
      ) : (
        <ul className={styles.list} aria-label="レシピ">
            {recipes.map((recipe) => {
              const requirements = apiRecipeRequirements(recipe)
              const missingLabels = recipe.missingFeatures.map(featureLabel)
              return (
                <li key={recipe.id} className={styles.card}>
                  <div className={styles.body}>
                    <h2 className={styles.name}>{recipe.name}</h2>
                    <p className={styles.purpose}>{recipe.purpose}</p>
                    <p className={styles.line}>
                      <span className={styles.label}>作られるもの：</span>
                      {recipe.creates}
                    </p>
                    <div className={styles.line}>
                      <span className={styles.label}>必要な機能：</span>
                      <span className={styles.requirements}>
                        {requirements.map((requirement) => {
                          return (
                            <StatusBadge
                              key={requirement.key ?? 'friend-attributes'}
                              tone={requirement.on ? 'neutral' : 'warning'}
                              size="compact"
                            >
                              {requirement.on ? requirement.label : `${requirement.label}（オフ）`}
                            </StatusBadge>
                          )
                        })}
                      </span>
                    </div>
                    <p className={styles.count}>これまで {formatNumber(recipe.cloneCount)} 回作られました</p>
                  </div>

                  <div className={styles.actions}>
                    {recipe.missingFeatures.length === 0 ? (
                      <Link href={`/recipes/clone?id=${encodeURIComponent(recipe.id)}`} className={styles.secondary}>
                        このレシピで作る
                      </Link>
                    ) : (
                      <span className={styles.blocked}>機能をオンにしてから</span>
                    )}
                    <Link href={`/recipes/clone?id=${encodeURIComponent(recipe.id)}`} className={styles.secondary}>
                      中身を見る
                    </Link>
                    {missingLabels.length > 0 ? (
                      <p className={styles.reason}>
                        「機能設定」で{missingLabels.join('と')}をオンにすると使えます
                      </p>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
      )}
    </div>
  )
}
