type RequiredInput = { label: string; value: string | boolean; select?: boolean }

const isMissing = ({ value }: RequiredInput) => typeof value === 'string' ? !value.trim() : !value

/** 入力の有無だけを見る。長さ・形式・サーバーの検証は保存時の欄の検査に残す。 */
export function requiredInputReason(inputs: readonly RequiredInput[]): string | null {
  const missing = inputs.find(isMissing)
  return missing ? `${missing.label}を${missing.select ? '選んで' : '入力して'}ください。` : null
}

/**
 * 足りない入力を全部並べた1文（例「テンプレート名・画像を入れてください。」）。欄は省かない（長い時は1行が折り返す）。
 * 押せる保存（Button の missingInput）で、押した後の「保存できません。」に続けて出す。
 */
export function missingInputsReason(inputs: readonly RequiredInput[]): string | null {
  const labels = inputs.filter(isMissing).map(({ label }) => label)
  return labels.length ? `${labels.join('・')}を入れてください。` : null
}
