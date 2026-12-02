import { createContext } from 'react'

// 測試建置可提供本機讀取端點，正式入口沿用可中止的讀取傳輸。
export const BackupTransportContext = createContext(null)
