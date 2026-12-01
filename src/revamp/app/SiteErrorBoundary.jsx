import { Component, useId, useLayoutEffect, useRef } from 'react'
import './site-error.css'

function SiteError({ error, stack }) {
  const title = useRef(null)
  const titleId = useId()
  const summaryId = useId()
  useLayoutEffect(() => title.current?.focus(), [])

  return (
    <main className="ppt-site-error" aria-labelledby={titleId}>
      <div className="ppt-site-error__card">
        <div className="ppt-site-error__art" aria-hidden="true">🐱💥</div>
        <h1 id={titleId} ref={title} tabIndex={-1}>呼嚕嚕小鎮遇到了問題</h1>
        <p>畫面發生錯誤。請展開下面的錯誤資訊，截圖回報給維護者</p>
        <details>
          <summary id={summaryId}>給維護者的錯誤資訊</summary>
          <pre tabIndex={0} aria-labelledby={summaryId}>{String(error)}{'\n\n'}{stack}</pre>
        </details>
        <button className="ppt-site-error__reload" type="button" onClick={() => window.location.reload()}>
          重新載入
        </button>
      </div>
    </main>
  )
}

export default class SiteErrorBoundary extends Component {
  state = { failed: false, error: null, stack: '' }

  static getDerivedStateFromError(error) {
    return { failed: true, error }
  }

  componentDidCatch(error, info) {
    const stack = info.componentStack ?? ''
    console.error('呼嚕嚕小鎮遇到了問題', error, stack)
    this.setState({ stack })
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <SiteError error={this.state.error} stack={this.state.stack} />
  }
}
