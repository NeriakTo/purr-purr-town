import { Component, createElement, lazy, Suspense } from 'react'
import { createRetryableImport, DeferredLoadError } from './deferred-load.js'

class DeferredDialogBoundary extends Component {
  state = { failed: false, error: null }

  static getDerivedStateFromError(error) {
    return { failed: true, error }
  }

  render() {
    const { failed, error } = this.state
    if (!failed) return this.props.children
    if (!(error instanceof DeferredLoadError)) throw error

    return <div className="ppt-dialog-load-error">
      <p role="alert">{error.offline
        ? '第一次開啟這個視窗需要連線。連上網路後再開一次。'
        : '這個視窗載入失敗。請再開一次；還是打不開，請重新整理頁面。'}</p>
      <button type="button" className="ppt-button" onClick={this.props.onClose}>關閉</button>
    </div>
  }
}

export function createDeferredDialog(importModule, fallback = null, select = module => module.default) {
  const load = createRetryableImport(importModule)
  let Content = lazy(importContent)

  async function importContent() {
    try {
      return { default: select(await load()) }
    } catch (error) {
      // 已開的視窗保留原結果。重開時給 React.lazy 一個新的載入嘗試。
      if (error instanceof DeferredLoadError) Content = lazy(importContent)
      throw error
    }
  }

  return (props, onClose) => createElement(DeferredDialogBoundary, { onClose },
    createElement(Suspense, { fallback }, createElement(Content, props)))
}
