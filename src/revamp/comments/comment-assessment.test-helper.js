export const expectedGroups = [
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
export const expectedRecords = [
  ['group_activity', '團體活動紀錄'], ['school_service', '校內服務'], ['community_service', '社區服務'],
  ['school_performance', '校內特殊表現'], ['external_performance', '校外特殊表現'],
]
export const ratings = ['完全符合', '大部分符合', '部分符合', '待改進']
export const expectedRatingKeys = expectedGroups.flatMap(([key]) => [1, 2, 3, 4, 5].map(n => key + '_' + n))
export const expectedKeys = [
  'respect_1', 'respect_2', 'respect_3', 'respect_4', 'respect_5', 'respect_suggestion',
  'cleanliness_1', 'cleanliness_2', 'cleanliness_3', 'cleanliness_4', 'cleanliness_5', 'cleanliness_suggestion',
  'order_1', 'order_2', 'order_3', 'order_4', 'order_5', 'order_suggestion',
  'courtesy_1', 'courtesy_2', 'courtesy_3', 'courtesy_4', 'courtesy_5', 'courtesy_suggestion',
  'environment_1', 'environment_2', 'environment_3', 'environment_4', 'environment_5', 'environment_suggestion',
  'group_activity', 'school_service', 'community_service', 'school_performance', 'external_performance',
]
export const expectedFields = Object.fromEntries(expectedKeys.map((key, index) =>
  [key, expectedRatingKeys.includes(key) ? ratings[index % ratings.length] : '測試紀錄 ' + index + '\n第二行']))
export const emptyFields = Object.fromEntries(expectedKeys.map(key => [key, '']))
