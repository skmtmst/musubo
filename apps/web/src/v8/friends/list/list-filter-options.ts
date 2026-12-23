


export function prefixed<T extends { value: string; label: string }>(label: string, options: T[]): T[] {
  return options.map((option) => ({ ...option, label: `${label}：${option.label}` }))
}
