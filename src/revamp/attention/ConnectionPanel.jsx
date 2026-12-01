import { useContext } from 'react'
import { ConnectionSnapshot } from './connection-context.js'

export default function ConnectionPanel() {
  const summary = useContext(ConnectionSnapshot)
  if (summary === undefined) return <p role="status">載入中</p>
  if (summary === null) return <p role="status">目前無法讀取連線與待送</p>

  return <p>待送 {summary.q} 筆｜需要處理 {summary.issues} 則</p>
}
