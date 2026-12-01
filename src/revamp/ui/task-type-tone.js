const defaultTones = new Map([
  ['作業', 'blue'], ['訂正', 'green'], ['攜帶物品', 'yellow'],
  ['考試', 'purple'], ['通知單', 'pink'], ['回條', 'teal'],
])
const customTones = ['orange', 'slate']

function toneName(name) {
  const type = String(name ?? '')
  const preset = defaultTones.get(type)
  if (preset) return preset

  // 用名稱的 UTF-16 字元算固定色票位置，與類型清單的順序和長度無關。
  let hash = 0
  for (let index = 0; index < type.length; index++) {
    hash = (Math.imul(hash, 31) + type.charCodeAt(index)) >>> 0
  }
  return customTones[hash % customTones.length]
}

export function taskTypeTone(name) {
  return `var(--ppt-task-type-${toneName(name)})`
}

export function taskTypeCardTones(name) {
  const tone = toneName(name)
  return {
    '--task-type-tone': `var(--ppt-task-type-${tone})`,
    '--task-type-soft-tone': `var(--ppt-task-type-${tone}-soft)`,
  }
}
