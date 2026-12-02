import { useEffect, useState } from 'react'
import { markScopedReadError } from '../app/scoped-read-error.js'
import { useAppState } from '../app/use-app.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { getClassStateInTransaction, listOperationsInTransaction, runStorageTransaction } from '../storage/queue-storage.js'
import { listReadOperationsInTransaction } from './read-queries.js'
import { withTaskAssignments } from './task-assignments.js'

const stores = ['confirmedRows', 'queuedOps', 'classState', 'readOperations']

export function readAssignmentRows(db, scope, projectors) {
  return runStorageTransaction(db, stores, 'readonly', async tx => {
    const [confirmed, queue, operations, state] = await Promise.all([
      listConfirmedRowsInTransaction(tx, scope),
      listOperationsInTransaction(tx, scope),
      listReadOperationsInTransaction(tx, scope),
      getClassStateInTransaction(tx, scope),
    ])
    const { rows } = projectRows(confirmed, withLocalClassCreation(queue, state), projectors)
    return { rows: withTaskAssignments(rows, confirmed, queue, operations, state) }
  })
}

export function useAssignmentRows(projectors) {
  const { db, scope, dataVersion } = useAppState()
  const [snapshot, setSnapshot] = useState(null)
  useEffect(() => {
    if (!db || !scope) return undefined
    let active = true
    readAssignmentRows(db, scope, projectors).then(
      value => { if (active) setSnapshot({ db, scope, value }) },
      error => { if (active) setSnapshot({ db, scope, error: markScopedReadError(error) }) },
    )
    return () => { active = false }
  }, [db, scope, dataVersion, projectors])
  if (!db || !scope || snapshot?.db !== db || snapshot.scope !== scope) return undefined
  if (snapshot.error) throw snapshot.error
  return snapshot.value
}
