import { buildV2App } from './app.js'
import { createWalleProcess, readWalleProcessConfig } from './comments/walle-process.js'

export function buildConfiguredV2App(options, env = process.env) {
  const settings = readWalleProcessConfig(env)
  if (!settings) return buildV2App(options)

  const { walle, whenIdle } = createWalleProcess(settings, countCall)
  const app = buildV2App({
    ...options,
    walle,
    config: { ...options.config, comments: { ...options.config?.comments, timeoutMs: settings.timeoutMs } },
  })

  function countCall() {
    app.log.info({ job: 'walle_agy_call', count: 1 })
  }

  app.addHook('onClose', whenIdle)
  return app
}

export function registerV2Shutdown(app, signalSource = process) {
  const signals = ['SIGINT', 'SIGTERM']
  let closing

  function stop() {
    closing ??= app.close().catch(() => {
      app.log.error({ code: 'SHUTDOWN_FAILED' })
      signalSource.exitCode = 1
    }).finally(() => {
      for (const signal of signals) signalSource.off(signal, stop)
    })
    return closing
  }

  for (const signal of signals) signalSource.on(signal, stop)
}
