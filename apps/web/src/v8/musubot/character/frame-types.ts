export type PartAttributes = Record<string, string | number>

/** 部品の名前（markup.ts の data-part）ごとの、今の属性の値。 */
export type Frame = Record<string, PartAttributes>

export const shown = (visible: boolean) => ({ display: visible ? 'inline' : 'none' })
