import { Component } from 'react'
import { ScopedReadError } from './scoped-read-error.js'

// 讀資料出錯時，這一區只顯示一句話，其他區照常。錯誤的完整內容留在主控台。
export default class ReadErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError(error) {
    if (!(error instanceof ScopedReadError)) throw error
    return { failed: true }
  }

  componentDidCatch(error, info) {
    console.error('畫面讀取資料失敗', error.cause, info?.componentStack)
  }

  render() {
    if (this.state.failed) return <p className="ppt-read-error" role="alert">讀不到這台裝置上的資料，請重新整理頁面</p>
    return this.props.children
  }
}
