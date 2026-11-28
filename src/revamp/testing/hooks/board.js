import { appStore } from '../../app/app-store.js'
import { setBoardPreview } from '../../board/board-preview.js'
import { formatDeviceDate, machineDate } from '../../map/today.js'

export const name = 'board'

function openSample(sample) {
  const { scope } = appStore.getState()
  const date = machineDate(formatDeviceDate(new Date()))
  let data = {
    jobs: [{ id: 'work', title: '測試職務', salary: 100 }],
    jobId: null,
    roster: [],
    notes: [],
    paid: {},
    pendingPay: false,
    ...sample,
  }

  function update(patch) {
    if (appStore.getState().scope !== scope || machineDate(formatDeviceDate(new Date())) !== date) return
    data = { ...data, ...patch }
    setBoardPreview({ scope, date, data, actions })
  }

  const actions = {
    createJob() {
      const job = { id: 'duty', title: '值日生', salary: 100 }
      update({ jobs: [...data.jobs, job], jobId: job.id })
    },
    selectJob: jobId => update({ jobId }),
    setRoster: roster => update({ roster }),
    pay: () => update({ pendingPay: true }),
  }
  update({})
  return {
    settlePay() {
      if (!data.pendingPay) return
      const salary = data.jobs.find(job => job.id === data.jobId).salary
      const paid = { ...data.paid }
      for (const id of data.roster) {
        if (!Object.hasOwn(paid, id)) paid[id] = salary
      }
      update({ pendingPay: false, paid })
    },
  }
}

export function create() {
  let sample
  return Object.freeze({
    seed(input) { sample = openSample(input) },
    settlePay() { sample?.settlePay() },
  })
}
