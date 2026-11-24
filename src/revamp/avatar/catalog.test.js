import { describe, expect, it } from 'vitest'
import { DEMO_ROWS } from '../testing/demo/demo-class.js'
import { AVATAR_CATALOG, AVATAR_KEYS, AVATAR_SIZES, assertAvatarSize, avatarName, parseAvatarKey } from './catalog.js'

// 頭像圖庫定案名單（50 種）的編號順序、中文名與圖檔鍵，逐字抄自定案名單第二節，
// 和程式讀的名單檔分開寫，名單檔被改動時這裡會發現。
const FINAL_LIST = [
  ['cat', '貓'], ['fox', '狐狸'], ['lion', '獅子'], ['rabbit', '兔子'], ['dog', '狗'],
  ['bear', '熊'], ['owl', '貓頭鷹'], ['giraffe', '長頸鹿'], ['elephant', '大象'], ['panda', '熊貓'],
  ['koala', '無尾熊'], ['tiger', '老虎'], ['hamster', '倉鼠'], ['cow', '乳牛'], ['frog', '青蛙'],
  ['chicken', '雞'], ['unicorn', '獨角獸'], ['wolf', '狼'], ['horse', '馬'], ['zebra', '斑馬'],
  ['hedgehog', '刺蝟'], ['otter', '水獺'], ['duck', '鴨'], ['eagle', '老鷹'], ['deer', '鹿'],
  ['raccoon', '浣熊'], ['sheep', '綿羊'], ['hippo', '河馬'], ['parrot', '鸚鵡'], ['monkey_soft', '獼猴'],
  ['monkey_squirrel', '松鼠猴'], ['goat', '山羊'], ['rhino', '犀牛'], ['water_buffalo', '水牛'], ['polar_bear', '北極熊'],
  ['capybara', '水豚'], ['platypus', '鴨嘴獸'], ['dolphin', '海豚'], ['flamingo', '紅鶴'], ['toucan', '巨嘴鳥'],
  ['pangolin', '穿山甲'], ['goose', '鵝'], ['donkey', '驢'], ['arctic_fox', '北極狐'], ['emperor_penguin', '皇帝企鵝'],
  ['lynx', '猞猁'], ['tuxedo_cat', '賓士貓'], ['golden_retriever', '黃金獵犬'], ['labrador', '拉布拉多'], ['leopard_cat', '石虎'],
]

describe('頭像目錄', () => {
  it('50 項，圖檔鍵不重複，順序與中文名和定案名單相同', () => {
    expect(AVATAR_CATALOG).toHaveLength(50)
    expect(new Set(AVATAR_KEYS).size).toBe(50)
    expect(AVATAR_CATALOG.map(({ key, name }) => [key, name])).toEqual(FINAL_LIST)
    expect(AVATAR_KEYS).toEqual(FINAL_LIST.map(([key]) => key))
    for (const [key, name] of FINAL_LIST) expect(avatarName(key)).toBe(name)
    expect(avatarName('turtle')).toBeNull()
  })

  it('目錄不能被改動', () => {
    expect(Object.isFrozen(AVATAR_CATALOG)).toBe(true)
    expect(AVATAR_CATALOG.every(entry => Object.isFrozen(entry))).toBe(true)
    expect(Object.isFrozen(AVATAR_KEYS)).toBe(true)
    expect(Object.isFrozen(AVATAR_SIZES)).toBe(true)
  })

  it('假資料班級 25 位村民的頭像欄位都解析得到圖檔鍵', () => {
    const students = DEMO_ROWS.filter(row => row.entity === 'student')
    expect(students).toHaveLength(25)
    for (const { value } of students) {
      const key = parseAvatarKey(value.avatar)
      expect(key, `${value.name} 的頭像欄位 ${value.avatar}`).not.toBeNull()
      expect(`v2:${key}`).toBe(value.avatar)
    }
  })
})

describe('頭像欄位的解析', () => {
  it('v2:<圖檔鍵> 解析成圖檔鍵', () => {
    expect(parseAvatarKey('v2:fox')).toBe('fox')
    for (const key of AVATAR_KEYS) expect(parseAvatarKey(`v2:${key}`)).toBe(key)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['空字串', ''],
    ['只有圖檔鍵', 'fox'],
    ['舊的代號 v1', 'v1:fox'],
    ['只有前綴', 'v2:'],
    ['名單以外的動物', 'v2:turtle'],
    ['物件格式', { set: 'v2', key: 'fox' }],
    ['表情符號', '🐱'],
    ['超過 200 字', `v2:fox${'x'.repeat(200)}`],
    ['大小寫不同', 'V2:FOX'],
    ['前後有空白', ' v2:fox '],
    ['物件原型上的名稱', 'v2:constructor'],
    ['數字', 40],
  ])('%s 解析成「沒有頭像」', (_label, value) => {
    expect(parseAvatarKey(value)).toBeNull()
  })
})

describe('頭像尺寸表', () => {
  it('這次只有 40', () => {
    expect(AVATAR_SIZES).toEqual([40])
    expect(() => assertAvatarSize(40)).not.toThrow()
  })

  it.each([32, 80, 0, -40, 40.5, '40', null, undefined, Number.NaN])('尺寸表以外的值 %s 丟錯，不默默放大縮小', size => {
    expect(() => assertAvatarSize(size)).toThrow(TypeError)
  })
})
