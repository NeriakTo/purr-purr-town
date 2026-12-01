import { requireText } from '../ops/validation.js'

const groups = [
  ['respect', '敬愛人', [
    '1.友愛同學，幫助他人，替別人著想', '2.接納和尊重不同文化的人', '3.感謝生活中為我們服務的人',
    '4.讚美他人，並學習他人的長處', '5.誠實面對錯誤，勇於改正',
  ]],
  ['cleanliness', '愛整潔', [
    '1.飯前便後洗手、飯後潔牙漱口', '2.書包、抽屜和教室保持整潔，物歸定位', '3.保持儀容整潔，定期修剪指甲',
    '4.垃圾不落地，維護校園整潔', '5.正確使用廁所，保持整潔',
  ]],
  ['order', '守秩序', [
    '1.遵守排隊及行進秩序', '2.不喧嘩、奔跑、做危險動作及拿東西丟人', '3.遵守用餐秩序，不邊走邊吃',
    '4.按時到校，上課不遲到', '5.遵守公物使用規定，不隨意破壞',
  ]],
  ['courtesy', '有禮貌', [
    '1.會向師長、來賓及同學問好', '2.常說「請、謝謝、對不起」', '3.仔細聆聽別人發言',
    '4.言行有禮，輕聲細語、不說粗暴的話', '5.虛心接受師長的指導',
  ]],
  ['environment', '做環保', [
    '1.做好垃圾分類、垃圾減量', '2.懂得資源回收再利用', '3.學校午餐、戶外活動時，自備餐具用餐',
    '4.節約能源，隨手關燈、關水龍頭', '5.愛物惜物，不浪費資源',
  ]],
]

export const behaviorGroups = groups.map(([key, label, items]) => ({
  key, label,
  items: items.map((item, index) => ({ key: key + '_' + (index + 1), label: item })),
  suggestionKey: key + '_suggestion',
}))

export const behaviorRatings = Object.freeze(['完全符合', '大部分符合', '部分符合', '待改進'])

export const recordFields = [
  ['group_activity', '團體活動紀錄'], ['school_service', '校內服務'], ['community_service', '社區服務'],
  ['school_performance', '校內特殊表現'], ['external_performance', '校外特殊表現'],
].map(([key, label]) => ({ key, label }))

export const assessmentFieldOrder = Object.freeze([
  ...behaviorGroups.flatMap(({ items, suggestionKey }) => [...items.map(item => item.key), suggestionKey]),
  ...recordFields.map(field => field.key),
])

const ratingKeys = new Set(behaviorGroups.flatMap(({ items }) => items.map(item => item.key)))
const fieldKeys = new Set(assessmentFieldOrder)

export function validAssessmentField(key, value) {
  if (ratingKeys.has(key)) return value === '' || behaviorRatings.includes(value)
  if (!fieldKeys.has(key)) return false
  try {
    // 單筆大小由操作入列與伺服器封套共同檢查。
    requireText(value, key, 0, Infinity)
    return true
  } catch {
    return false
  }
}
