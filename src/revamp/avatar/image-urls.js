// 頭像圖檔的網址一律經建置工具匯入取得，不寫死路徑：建置時換成帶雜湊的檔名，
// 網址路徑跟著建置設定（測試建置是 /，正式建置是 /purr-purr-town/）。
// 帶 no-inline：建置工具預設會把小於 4 KB 的資源（40 見方的圖約 2.6 KB）轉成 base64 內嵌進程式檔，
// 這裡要求一律輸出成獨立的檔，畫面用到哪張才載哪張。
// 只有頭像元件匯入這個檔；圖檔清單（images/manifest.json）只給測試與出圖程式用，不進網頁。
const files = import.meta.glob('./*.webp', { base: './images', eager: true, query: '?no-inline', import: 'default' })

// 檔名是「圖檔鍵-像素」加副檔名。
const FILE_NAME = /\/([a-z_]+)-(\d+)\.\w+$/
const urls = new Map()
for (const [path, url] of Object.entries(files)) {
  const match = FILE_NAME.exec(path)
  if (match) urls.set(`${match[1]}-${match[2]}`, url)
}

// 圖檔鍵與尺寸 → 1 倍與 2 倍圖的網址；缺任何一個就回 null（元件當「沒有頭像」畫空格）。
export function avatarImageUrls(key, size) {
  const x1 = urls.get(`${key}-${size}`)
  const x2 = urls.get(`${key}-${size * 2}`)
  return x1 && x2 ? { x1, x2 } : null
}
