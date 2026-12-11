import { describe, expect, it } from 'vitest'
import { validPublishDate } from '../today/publish-task.js'
import { readDateText, shownDate } from './date-text.js'

describe('日期文字', () => {
  it('顯示固定使用斜線，空值維持空白', () => {
    expect(shownDate('2026-12-20')).toBe('2026/12/20')
    expect(shownDate('')).toBe('')
  })

  it.each([
    ['2026/12/20', '2026-12-20'],
    ['2026-12-20', '2026-12-20'],
    ['2026/1/5', '2026-01-05'],
    ['2026-1-5', '2026-01-05'],
    ['　２０２６／１２／２０　', '2026-12-20'],
    ['２０２６－１２－２０', '2026-12-20'],
    ['20261220', '2026-12-20'],
  ])('將 %s 讀成資料日期', (text, value) => {
    expect(readDateText(text)).toEqual({ kind: 'date', value })
  })

  it('區分空白和不合法的文字', () => {
    expect(readDateText('')).toEqual({ kind: 'empty' })
    expect(readDateText('　 ')).toEqual({ kind: 'empty' })
    for (const text of ['2026/12', '2026/02/30', '2026/13/01', '0000/01/01',
      '115/12/20', '26/12/20', '2026年12月20日', '2026-12-20T00:00:00Z',
      '2026/12-20', '合成']) {
      expect(readDateText(text)).toEqual({ kind: 'invalid' })
    }
  })

  it('資料日期的曆法判斷與發布作業一致', () => {
    for (const date of ['0000-01-01', '0001-01-01', '0099-12-31', '1900-02-29',
      '2000-02-29', '2024-02-29', '2026-01-00', '2026-02-30', '2026-04-31',
      '2026-12-20', '2026-13-01', '9999-12-31']) {
      expect(readDateText(date)).toEqual(validPublishDate(date)
        ? { kind: 'date', value: date }
        : { kind: 'invalid' })
    }
  })
})
