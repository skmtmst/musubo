type RequiredInput = { label: string; value: string | boolean; select?: boolean }

const isMissing = ({ value }: RequiredInput) => typeof value === 'string' ? !value.trim() : !value

/** 入力の有無だけを見る。長さ・形式・サーバーの検証は保存時の欄の検査に残す。 */
export function requiredInputReason(inputs: readonly RequiredInput[]): string | null {
  const missing = inputs.find(isMissing)
  return missing ? `${missing.label}を${missing.select ? '選んで' : '入力して'}ください。` : null
}

/** 押せる保存の1行に並べる欄の数。残りは「ほか N か所」にまとめる（欄の赤枠と上のまとめで全部見える）。 */
const LISTED_INPUTS = 3

/**
 * 足りない入力を並べた1文（例「テンプレート名・画像を入れてください。」）。
 * 押せる保存（Button の missingInput）で、押した後の「保存できません。」に続けて出す。
 */
export function missingInputsReason(inputs: readonly RequiredInput[]): string | null {
  const labels = inputs.filter(isMissing).map(({ label }) => label)
  if (!labels.length) return null
  const listed = labels.slice(0, LISTED_INPUTS).join('・')
  return labels.length > LISTED_INPUTS ? `${listed}ほか${labels.length - LISTED_INPUTS}か所を入れてください。` : `${listed}を入れてください。`
}
