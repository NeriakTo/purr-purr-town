import * as React from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SeatingEditor } from './SeatingEditor.jsx'
import { SeatingGrid } from './SeatingGrid.jsx'

vi.mock('react', async importOriginal => ({
  ...await importOriginal(),
  useLayoutEffect: effect => effect(),
  useMemo: calculate => calculate(),
  useRef: current => ({ current }),
  useState(initial) {
    const slot = nextState++
    if (slot === state.length) state.push(initial)
    return [state[slot], value => { state[slot] = value }]
  },
}))
vi.mock('@dnd-kit/core', async importOriginal => ({
  ...await importOriginal(),
  useSensor: vi.fn(),
  useSensors: vi.fn(),
}))

let state
let nextState
beforeEach(() => {
  state = []
  vi.stubGlobal('React', React)
})
afterEach(() => vi.unstubAllGlobals())

const value = {
  rows: 6, cols: 8, view: 'teacher', seats: { '0_0': 'student-1' },
  objects: { '0_1': 'door' }, custom_objects: [],
}
const students = new Map([['student-1', { id: 'student-1', seat: 1, name: '測試學生' }]])

function mountEditor(initial = value) {
  const base = { value: initial, expect: { rev: 1 } }
  const onSave = vi.fn().mockResolvedValue({ kind: 'created' })
  const close = vi.fn()
  let requestClose
  function render() {
    nextState = 0
    return SeatingEditor({
      first: base, students, reservedStudents: new Map(), isActive: () => true, onSave,
      registerClose(handler) { requestClose = handler },
    })
  }
  return { base, onSave, close, render, requestClose: () => requestClose(close, false) }
}

test('未改座位表直接關閉且不呼叫存檔', async () => {
  const editor = mountEditor()
  editor.render()
  await editor.requestClose()
  expect(editor.close).toHaveBeenCalledOnce()
  expect(editor.onSave).not.toHaveBeenCalled()
})

test('移除一格物件後關閉會存檔', async () => {
  const editor = mountEditor()
  const body = React.Children.toArray(editor.render().props.children)
    .find(node => node.props?.className === 'ppt-seating__body')
  const grid = React.Children.toArray(body.props.children.props.children).find(node => node.type === SeatingGrid)
  grid.props.onRemove('0_1')
  editor.render()
  await editor.requestClose()
  expect(editor.onSave.mock.calls).toEqual([[editor.base, { ...value, objects: {} }]])
  expect(editor.close).toHaveBeenCalledOnce()
})

test('舊資料同格未編輯仍提示並存下移除物件的內容', async () => {
  const editor = mountEditor({ ...value, objects: { ...value.objects, '0_0': 'chair' } })
  const notices = editor.render().props.children[1]
  expect(notices.props.children.at(-1).props.children).toBe('存檔時會移除與學生同格的物件：椅子')
  await editor.requestClose()
  expect(editor.onSave.mock.calls).toEqual([[editor.base, value]])
  expect(editor.close).toHaveBeenCalledOnce()
})
