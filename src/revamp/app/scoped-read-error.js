export class ScopedReadError extends Error {
  constructor(cause) {
    super('本機畫面資料讀取失敗', { cause })
    this.name = 'ScopedReadError'
  }
}

export function markScopedReadError(error) {
  return new ScopedReadError(error)
}
