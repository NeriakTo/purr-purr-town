import { expect, it } from 'vitest'
import { exemptStudentsOf } from './today-model.js'

const student = (id, seat) => ({ id, seat, name: '測試01', status: 'home_study', subjects: [] })

it('免交名單無座號排最後，同座號與無座號皆依學生編號排列', () => {
  const roster = [student('d', null), student('c', 3), student('b', undefined), student('a', 1)]
  expect(exemptStudentsOf(roster, null).map(({ id, seat }) => [id, seat]))
    .toEqual([['a', 1], ['c', 3], ['b', undefined], ['d', null]])
  expect(exemptStudentsOf([student('b', 1), student('a', 1)], null).map(row => row.id))
    .toEqual(['a', 'b'])
})
