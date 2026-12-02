import { useEffect, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { createClass } from '../ops/index.js'
import { canInheritClass } from '../ops/classroom.definitions.js'
import { listLocalClasses } from '../read/read-queries.js'
import { sameWorkspace, withScopeLogin } from '../session/login-identity.js'
import { getLocalLogin, isCurrentClass } from '../storage/queue-storage.js'
import { useOnline } from './use-online.js'

const fieldError = '內容過長或含不支援的字元'
const sourceError = '這個村莊目前無法帶入，請重新選擇'
const saveError = '建立失敗，請稍後再試'
const sourceName = ({ school_year, alias, name }) =>
  [school_year && school_year + '學年', alias || name].filter(Boolean).join(' ')

function schoolYear(now) {
  return String(now.getFullYear() - 1911 - Number(now.getMonth() < 7))
}

function validationError(input, count) {
  if (!input.school_year) return ['school_year', '請輸入學年度']
  if (!/^\d+$/.test(input.school_year)) return ['school_year', '學年度請輸入數字']
  if (!input.name) return ['name', '請輸入班級名稱']
  if (!input.teacher_name) return ['teacher_name', '請輸入村長姓名']
  if (!count) return ['student_count', '請輸入村民人數']
  if (!/^\d+$/.test(count) || input.student_count < 1 || input.student_count > 50) {
    return ['student_count', '人數需為 1 到 50 的整數']
  }
}

export default function CreateVillageForm({ db, login, close, request, onCreated }) {
  const online = useOnline()
  const { dataVersion, syncInputs, login: currentLogin } = useAppState()
  const offline = !online || syncInputs.offline
  const [sources, setSources] = useState([])
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  useEffect(() => {
    if (!sameWorkspace(login, currentLogin)) close()
  }, [close, login, currentLogin])

  useEffect(() => {
    let active = true
    listLocalClasses(db, login.accountId).then(
      states => { if (active) setSources(states.filter(canInheritClass)) },
      () => { if (active) setSources([]) },
    )
    return () => { active = false }
  }, [db, login.accountId, dataVersion])

  async function submit(event) {
    event.preventDefault()
    if (request.pending) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const count = fields.get('student_count').trim()
    const input = {
      school_year: fields.get('school_year').trim(),
      name: fields.get('name').trim(),
      teacher_name: fields.get('teacher_name').trim(),
      alias: fields.get('alias').trim(),
      student_count: Number(count),
      inherit_from_class_id: fields.get('inherit_from_class_id') || null,
    }
    function showError(field, message) {
      setError(message)
      if (field) form.elements.namedItem(field)?.focus()
    }
    const invalid = validationError(input, count)
    if (invalid) {
      showError(...invalid)
      return
    }
    request.pending = true
    setPending(true)
    setError('')
    const runtime = getSyncRuntime()
    try {
      const result = await createClass(db, { accountId: login.accountId, login }, input, {
        now: Date.now, randomUUID: () => crypto.randomUUID(), ...runtime?.operationOptions,
        validateClassSource: true, offline,
      })
      if (result.kind === 'created') {
        close()
        const scope = withScopeLogin({ accountId: login.accountId, classId: result.classId }, login)
        if (sameWorkspace(login, await getLocalLogin(db)) && await isCurrentClass(db, scope)) {
          onCreated(result.classId)
          appStore.notifyDataChanged()
          runtime?.wake()
        }
        return
      }
      if (result.kind === 'source_unavailable') {
        form.elements.namedItem('inherit_from_class_id').value = ''
        showError('inherit_from_class_id', sourceError)
      } else if (result.kind === 'invalid_input') {
        showError(result.field, fieldError)
      } else {
        showError(null, saveError)
      }
    } catch {
      showError(null, saveError)
    } finally {
      request.pending = false
      setPending(false)
    }
  }

  return <form className="ppt-entry-form" onSubmit={submit} noValidate aria-busy={pending}>
    <p>填好基本資料就能開村</p>
    <label>學年度<input name="school_year" inputMode="numeric" defaultValue={schoolYear(new Date())} /></label>
    <label>班級名稱<input name="name" /></label>
    <label>村長姓名<input name="teacher_name" defaultValue={login.teacherName} /></label>
    <label>村莊別名（選填）<input name="alias" aria-label="村莊別名" aria-describedby="ppt-create-alias" /></label>
    <small id="ppt-create-alias">填了會取代班級名稱顯示</small>
    <label>預設村民人數<input name="student_count" inputMode="numeric" defaultValue="25" aria-describedby="ppt-create-count" /></label>
    <small id="ppt-create-count">1 到 50 人，名字先是『N號村民』</small>
    <label>帶入既有村莊設定（選填）
      <select name="inherit_from_class_id" aria-label="帶入既有村莊設定（選填）" aria-describedby="ppt-create-source">
        <option value="">不帶入</option>
        {sources.map(state => <option key={state.classId} value={state.classId}>{sourceName(state.classSummary)}</option>)}
      </select>
    </label>
    <div id="ppt-create-source">
      <p>只列你自己的班</p>
      <p>會帶走：職務、規則、幣別、任務類型、小組名稱、商店、座位表版面</p>
      <p>不帶：學生名單、職務指派、值日生、公告、座位上的學生、學期設定</p>
    </div>
    {offline && <p>離線中：建好先存在這台裝置，班級卡標尚未送出</p>}
    {error && <p role="alert" className="ppt-entry-message">{error}</p>}
    <div className="ppt-entry-form-actions">
      <button type="button" className="ppt-button" onClick={close} disabled={pending}>取消</button>
      <button type="submit" className="ppt-button ppt-entry-primary" disabled={pending}>建立村莊</button>
    </div>
  </form>
}

