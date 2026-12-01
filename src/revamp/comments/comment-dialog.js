import { Suspense, createElement, lazy } from 'react'

const Comments = lazy(() => import('./Comments.jsx'))

export function commentDialog({ db, scope, parent }) {
  let save
  return {
    content: createElement(Suspense, { fallback: null },
      createElement(Comments, { db, scope, parent, registerSave: callback => { save = callback } })),
    onRequestClose(close) {
      if (!save) close()
      else void save().then(ok => { if (ok) close() })
    },
  }
}
