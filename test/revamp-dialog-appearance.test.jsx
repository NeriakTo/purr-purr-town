import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { createDialogStack } from '../src/revamp/app/dialog-stack.js'
import DialogLayer from '../src/revamp/ui/DialogLayer.jsx'

globalThis.React = React

const probe = vi.hoisted(() => ({ stack: [] }))
vi.mock('../src/revamp/app/use-app.js', () => ({ useDialogStack: () => probe.stack }))

it.each([
  [{ size: 'L', look: true }, 'ppt-dialog-backdrop ppt-look-dialog-scrim', 'ppt-dialog ppt-dialog--l ppt-look-dialog-frame'],
  [{ variant: 'compact', look: true }, 'ppt-dialog-backdrop ppt-look-dialog-scrim', 'ppt-dialog ppt-dialog--compact ppt-look-dialog-compact'],
  [{ size: 'L' }, 'ppt-dialog-backdrop', 'ppt-dialog ppt-dialog--l'],
  [{ variant: 'compact' }, 'ppt-dialog-backdrop', 'ppt-dialog ppt-dialog--compact'],
])('由開啟選項決定視窗外觀 %j', (options, backdrop, frame) => {
  const stack = createDialogStack()
  stack.open({ title: '合成視窗', key: '合成視窗代號', returnFocus: null, ...options })
  probe.stack = stack.getStack()
  const html = renderToStaticMarkup(<DialogLayer />)
  const classes = [...html.matchAll(/class="([^"]+)"/g)].slice(1, 3).map(match => match[1])
  expect(classes).toEqual([backdrop, frame])
})
