'use client'

/**
 * 選択肢の表。
 *
 * 「選んだら何が起きるか」を、選択肢ごとに横1行で見せる。別画面に分けると
 * 2つの選択肢の差（片方だけタグを付ける等）が見比べられない。
 *
 * 「選択時の動作」を切り替えると、真ん中の列の意味が変わる。
 *   タグ追加       … 選択肢ごとに付けるタグ
 *   友だち情報に登録 … 欄はブロックで1つ決め、選択肢ごとに書き込む値
 *   動作           … 選択肢ごとに、送る・付ける・開始するを組む
 */

import CloseButton from '@/components/shared/close-button'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import { useState } from 'react'
import { newBlockId, type FormChoice, type FormInputBlock, type FormSection } from '@line-crm/shared'
import ActionEditor from './action-editor'
import Checkbox from '@/components/shared/checkbox'

import { cellInput, miniButton, refCandidatesStatus, type FormRefs } from './form-refs'
import Button from '@/components/shared/button'
import { formatNumber } from '@/lib/format'
import { TextField as SharedTextField } from '@/components/shared/text-field'

const MODES: { value: NonNullable<FormInputBlock['choiceMode']>; label: string }[] = [
  { value: 'tag', label: 'タグ追加' },
  { value: 'friendField', label: '友だち情報に登録' },
  { value: 'action', label: '動作' },
]

export default function ChoiceTable({
  block,
  sections,
  refs,
  inHeader = false,
  onChange,
}: {
  block: FormInputBlock
  /** 分岐（移動先セクション）で選ぶ候補 */
  sections: FormSection[]
  refs: FormRefs
  /** 共通ヘッダ内のブロックか。共通ヘッダは全ページに出るため分岐の起点にできない */
  inHeader?: boolean
  onChange: (next: Partial<FormInputBlock>) => void
}) {
  const [openChoiceId, setOpenChoiceId] = useState<string | null>(null)
  const mode = block.choiceMode ?? 'tag'
  const choices = block.choices ?? []

  const setChoices = (next: FormChoice[]) => onChange({ choices: next })

  const patchChoice = (id: string, patch: Partial<FormChoice>) =>
    setChoices(choices.map((c) => (c.id === id ? { ...c, ...patch } : c)))

  const addChoice = (base?: FormChoice) =>
    setChoices([
      ...choices,
      base
        ? { ...base, id: newBlockId('c'), label: `${base.label}のコピー` }
        : { id: newBlockId('c'), label: `選択肢${choices.length + 1}` },
    ])

  const addOther = () =>
    setChoices([
      ...choices,
      { id: newBlockId('c'), label: 'その他', isOther: true },
    ])

  const removeChoice = (id: string) => setChoices(choices.filter((c) => c.id !== id))

  const move = (id: string, delta: number) => {
    const from = choices.findIndex((c) => c.id === id)
    const to = from + delta
    if (from < 0 || to < 0 || to >= choices.length) return
    const next = [...choices]
    const [row] = next.splice(from, 1)
    next.splice(to, 0, row)
    setChoices(next)
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ink-secondary text-xs font-medium">選択時の動作</span>
        <div className="border-hairline rounded-control inline-flex overflow-hidden border">
          {MODES.map((m) => (
            <button
              key={m.value}
              onClick={() => onChange({ choiceMode: m.value })}
              className={`px-3 py-1.5 text-xs font-medium transition-colors ${
                mode === m.value
                  ? 'bg-accent-soft text-accent-deep'
                  : 'text-ink-secondary hover:bg-canvas-sunken'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {mode === 'friendField' && (
          <EntitySelect
            value={block.choiceFriendFieldId ?? ''}
            candidatesStatus={refCandidatesStatus(refs, 'friendFields')}
            onChange={(value) => onChange({ choiceFriendFieldId: value || null })}
            kind="friend_field" aria-label="登録する友だち情報欄"
            options={[
              { value: '', label: '— 情報欄を選ぶ —' },
              ...refs.friendFields.map((f) => ({ ...entityOptionMetadata(f),
                value: f.id,
                label: `${f.name}${f.ecIsMaster ? '（EC側が正）' : ''}`,
                disabled: f.ecIsMaster,
              })),
            ]}
          />
        )}
      </div>

      <div className="border-hairline rounded-control overflow-hidden border">
        <div className="bg-canvas-sunken text-ink-faint grid grid-cols-[1fr_1fr_auto] items-center gap-2 px-3 py-2 text-xs font-medium">
          <span>選択肢</span>
          <span>
            {mode === 'tag' ? 'タグ' : mode === 'friendField' ? '登録する値' : '動作'}
          </span>
          <span className="whitespace-nowrap">並び・設定</span>
        </div>

        <ul className="divide-hairline divide-y">
          {choices.map((choice) => (
            <li key={choice.id} className="px-3 py-2">
              <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                <SharedTextField
                  type="text"
                  value={choice.label}
                  onChange={(e) => patchChoice(choice.id, { label: e.target.value })}
                  placeholder="項目名"
                  className={cellInput}
                />

                {mode === 'tag' && (
                  <EntitySelect kind="tag"
                    value={choice.tagId ?? ''}
                    candidatesStatus={refCandidatesStatus(refs, 'tags')}
                    onChange={(value) => patchChoice(choice.id, { tagId: value || null })}
                    aria-label="付けるタグ"
                    options={[
                      { value: '', label: '— 付けない —' },
                      ...refs.tags.map((t) => ({ ...entityOptionMetadata(t), value: t.id, label: t.name })),
                    ]}
                  />
                )}

                {mode === 'friendField' && (
                  <SharedTextField
                    type="text"
                    value={choice.value ?? ''}
                    onChange={(e) => patchChoice(choice.id, { value: e.target.value })}
                    placeholder="空欄なら項目名がそのまま入ります"
                    className={cellInput}
                  />
                )}

                {mode === 'action' && (
                  <Button variant="secondary" className={(`${miniButton} border-hairline rounded-control border px-2 py-1.5 text-left`) + ' h-auto whitespace-normal'} onClick={() =>
                      setOpenChoiceId(openChoiceId === choice.id ? null : choice.id)
                    }>
                    {choice.actions?.length
                      ? `${formatNumber(choice.actions.length)}件の動作`
                      : '動作を決める'}
                  </Button>
                )}

                <div className="flex items-center gap-1 whitespace-nowrap">
                  <button
                    onClick={() => move(choice.id, -1)}
                    className="text-ink-faint hover:text-ink px-1 text-xs"
                    aria-label="上へ"
                  >
                    ↑
                  </button>
                  <button
                    onClick={() => move(choice.id, 1)}
                    className="text-ink-faint hover:text-ink px-1 text-xs"
                    aria-label="下へ"
                  >
                    ↓
                  </button>
                  <button
                    onClick={() => setOpenChoiceId(openChoiceId === choice.id ? null : choice.id)}
                    className="text-ink-secondary hover:text-ink px-1 text-xs"
                  >
                    設定
                  </button>
                  <button
                    onClick={() => addChoice(choice)}
                    className="text-ink-secondary hover:text-ink px-1 text-xs"
                  >
                    複製
                  </button>
                  <CloseButton aria-label="削除する" onClick={() => removeChoice(choice.id)} />
                </div>
              </div>

              {openChoiceId === choice.id && (
                <div className="border-hairline bg-canvas-sunken rounded-control mt-2 space-y-3 border p-3">
                  {mode === 'action' && (
                    <div>
                      <p className="text-ink-secondary mb-1 text-xs font-medium">
                        「{choice.label}」を選んだときの動作
                      </p>
                      <ActionEditor
                        value={choice.actions ?? []}
                        onChange={(actions) => patchChoice(choice.id, { actions })}
                        refs={refs}
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-4">
                    <Checkbox
                      checked={choice.defaultSelected ?? false}
                      onCheckedChange={(checked) => {
                        // 単一選択（ラジオ・プルダウン）で初期選択は1つだけ。
                        // 新しく付けた選択肢を残し、他の初期選択を外す。
                        if (
                          checked &&
                          (block.type === 'radio' || block.type === 'select')
                        ) {
                          setChoices(
                            choices.map((c) =>
                              c.id === choice.id
                                ? { ...c, defaultSelected: true }
                                : { ...c, defaultSelected: false },
                            ),
                          )
                          return
                        }
                        patchChoice(choice.id, { defaultSelected: checked })
                      }}
                    >はじめから選んでおく</Checkbox>

                    <Checkbox
                      checked={choice.capacity?.enabled ?? false}
                      onCheckedChange={(checked) =>
                        patchChoice(choice.id, {
                          capacity: {
                            enabled: checked,
                            limit: choice.capacity?.limit ?? 10,
                          },
                        })
                      }
                    >定員を決める</Checkbox>

                    {choice.capacity?.enabled && (
                      <label className="text-ink-secondary flex items-center gap-1 text-xs">
                        <SharedTextField
                          type="number"
                          min={1}
                          step={1}
                          value={choice.capacity.limit ?? ''}
                          onChange={(e) =>
                            patchChoice(choice.id, {
                              capacity: {
                                enabled: true,
                                // 入った値をそのまま残す。小数や空欄をここで
                                // 丸めると、入力ミスが別の数に化けて保存される。
                                // 整数以外は保存時の検査が止める。
                                limit:
                                  e.target.value === ''
                                    ? undefined
                                    : Number(e.target.value),
                              },
                            })
                          }
                          className={`${cellInput} w-20`}
                        />
                        人まで（1以上の整数）
                      </label>
                    )}
                  </div>

                  {inHeader ? (
                    <div>
                      <span className="text-ink-secondary mb-1 block text-xs font-medium">
                        選んだ人を飛ばすページ
                      </span>
                      <p className="text-ink-faint text-xs">
                        共通ヘッダはすべてのページに出るため、ここでは分岐を使えません。
                        分岐したい質問は各ページに置いてください。
                      </p>
                      {choice.jumpToSectionId && (
                        <p className="mt-1 text-xs text-danger">
                          この選択肢には以前の分岐設定が残っています（回答画面では動きません）。
                          <button
                            type="button"
                            onClick={() => patchChoice(choice.id, { jumpToSectionId: null })}
                            className="text-action ml-2 underline"
                          >
                            分岐設定を外す
                          </button>
                        </p>
                      )}
                    </div>
                  ) : (
                    <label className="block">
                      <span className="text-ink-secondary mb-1 block text-xs font-medium">
                        選んだ人を飛ばすページ
                      </span>
                      <EntitySelect
                        value={choice.jumpToSectionId ?? ''}
                        onChange={(value) =>
                          patchChoice(choice.id, { jumpToSectionId: value || null })
                        }
                        aria-label="選んだ人を飛ばすページ"
                        options={[
                          { value: '', label: '— 次のページへ進む —' },
                          ...sections.map((s, i) => ({ ...entityOptionMetadata(s), value: s.id, label: `${i + 1}. ${s.name}` })),
                        ]}
                      />
                      <span className="text-ink-faint mt-1 block text-xs">
                        決めると、この選択肢を選んだ人だけ別のページへ進みます。
                      </span>
                    </label>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>

        <div className="border-hairline flex flex-wrap gap-2 border-t p-2">
          <button onClick={() => addChoice()} className={miniButton}>
            ＋ 選択肢を追加する
          </button>
          <button
            onClick={() => addChoice(choices[choices.length - 1])}
            disabled={choices.length === 0}
            className={`${miniButton} `}
          >
            ＋ 最後の選択肢を複製
          </button>
          <button
            onClick={addOther}
            disabled={choices.some((c) => c.isOther)}
            className={`${miniButton} `}
          >
            ＋「その他」を追加する
          </button>
        </div>
      </div>

      {block.type === 'checkbox' && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-ink-secondary text-xs font-medium">選べる数</span>
          <label className="text-ink-secondary flex items-center gap-1 text-xs">
            <SharedTextField
              type="number"
              min={0}
              value={block.selectionLimit?.min ?? ''}
              onChange={(e) =>
                onChange({
                  selectionLimit: {
                    ...block.selectionLimit,
                    min: e.target.value === '' ? undefined : Number(e.target.value),
                  },
                })
              }
              className={`${cellInput} w-20`}
              placeholder="下限"
            />
            つ以上
          </label>
          <label className="text-ink-secondary flex items-center gap-1 text-xs">
            <SharedTextField
              type="number"
              min={0}
              value={block.selectionLimit?.max ?? ''}
              onChange={(e) =>
                onChange({
                  selectionLimit: {
                    ...block.selectionLimit,
                    max: e.target.value === '' ? undefined : Number(e.target.value),
                  },
                })
              }
              className={`${cellInput} w-20`}
              placeholder="上限"
            />
            つまで
          </label>
        </div>
      )}
    </div>
  )
}
