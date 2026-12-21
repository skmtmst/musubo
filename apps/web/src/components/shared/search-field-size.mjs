/** : reserve the actual placeholder and the control's existing padding/icon. */
export function fitListSearchPlaceholder(input) {
  const slot = input?.closest('[data-toolbar-search]')
  const control = input?.parentElement
  if (!input || !slot || !control || !input.placeholder || !input.getBoundingClientRect().width) return
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return
  const textStyle = getComputedStyle(input), controlStyle = getComputedStyle(control)
  context.font = `${textStyle.fontWeight} ${textStyle.fontSize} ${textStyle.fontFamily}`
  const chrome = (control.querySelector('svg')?.getBoundingClientRect().width ?? 0)
    + (parseFloat(controlStyle.columnGap) || 0)
    + (parseFloat(controlStyle.paddingLeft) || 0) + (parseFloat(controlStyle.paddingRight) || 0)
    + (parseFloat(textStyle.paddingLeft) || 0) + (parseFloat(textStyle.paddingRight) || 0)
  const width = `${Math.ceil(context.measureText(input.placeholder).width + chrome)}px`
  // 検索を包む道具も同じ最小幅を持つ。内側だけの100%では外側が先に縮む。
  const tool = slot.closest('[data-toolbar-role="search"]')
  for (const element of new Set([slot, tool].filter(Boolean))) {
    if (element.style.getPropertyValue('--list-search-content-min') !== width) element.style.setProperty('--list-search-content-min', width)
  }
}
