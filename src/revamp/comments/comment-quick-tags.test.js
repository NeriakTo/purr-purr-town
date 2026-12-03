import { expect, test } from 'vitest'
import { commentTagSubjects, tagsForSubject, validQuickTags } from './comment-quick-tags.js'

const defaults = {
  '一般導師': '熱心助人、負責盡職、活潑外向、人緣極佳、沉默寡言、專注力佳、容易分心、作業優良、需加強整潔、禮貌周到、愛惜公物、樂於分享',
  '國語文': '字跡工整、喜愛閱讀、朗讀流暢、語意表達佳、成語運用豐富、寫作具創意、字音字形需加強',
  '數學': '邏輯清晰、計算細心、理解力強、解題速度快、粗心大意、空間概念佳、運算需加強',
  '英語文': '發音標準、樂於開口、單字量豐富、聽力敏銳、勇於表達、需加強拼字',
  '藝術': '具備美感、富有創意、色彩豐富、線條大膽、歌聲優美、節奏感強、鑑賞能力佳',
  '健康與體育': '體能優異、協調性佳、團隊合作、遵守規則、反應靈敏、展現運動家精神',
  '自然科學': '觀察入微、勇於實驗、喜愛發問、邏輯推演、紀錄詳實',
  '社會': '關懷環境、具備國際觀、尊重多元、樂於討論、具備公民素養',
}

test('八科原順序與文字、綜合選項顯示和值', () => {
  for (const [subject, tags] of Object.entries(defaults)) expect(tagsForSubject(subject)).toEqual(tags.split('、'))
  expect(commentTagSubjects).toEqual([
    ...Object.keys(defaults).map(subject => [subject, subject]), ['綜合活動', '綜合'],
  ])
})

test('缺科目與還原使用內建標籤，明確刪空與其他科自訂不影響綜合', () => {
  const general = defaults['一般導師'].split('、')
  expect(tagsForSubject('綜合活動')).toEqual(general)
  expect(tagsForSubject('綜合活動', null)).toEqual(general)
  expect(tagsForSubject('綜合活動', [])).toEqual([])
  expect(tagsForSubject('一般導師', ['測試01'])).toEqual(['測試01'])
  expect(tagsForSubject('綜合活動')).toEqual(general)
})

test.each([[], null, ['測試01', '測試02']])('合法標籤值 %j', tags => {
  expect(validQuickTags('綜合活動', tags)).toBe(true)
})

test.each([undefined, false, {}, [1], [''], [' 測試'], ['測試 '], ['測試', '測試'], ['測試\u0000'], ['\uD800']])('拒絕非法標籤值 %j', tags => {
  expect(validQuickTags('綜合活動', tags)).toBe(false)
  expect(validQuickTags('綜合', [])).toBe(false)
})
