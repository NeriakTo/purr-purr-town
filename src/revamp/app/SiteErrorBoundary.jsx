import { Component } from 'react'
import LoadingGate from './LoadingScreen.jsx'
import './site-error.css'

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

  focusTitle = title => { title?.focus() }

  render() {
    const { failed, error, stack } = this.state
    if (!failed) return <LoadingGate>{this.props.children}</LoadingGate>
    return (
      <main className="ppt-site-error" aria-labelledby="ppt-site-error-title">
        <div className="ppt-site-error__card">
          <div className="ppt-site-error__art" aria-hidden="true">🐱💥</div>
          <h1 id="ppt-site-error-title" ref={this.focusTitle} tabIndex={-1}>呼嚕嚕小鎮遇到了問題</h1>
          <p>畫面發生錯誤。請展開下面的錯誤資訊，截圖回報給維護者</p>
          <details>
            <summary id="ppt-site-error-summary">給維護者的錯誤資訊</summary>
            <pre tabIndex={0} aria-labelledby="ppt-site-error-summary">{String(error)}{'\n\n'}{stack}</pre>
          </details>
          <button className="ppt-site-error__reload" type="button" onClick={() => window.location.reload()}>
            重新載入
          </button>
        </div>
      </main>
    )
  }
}
