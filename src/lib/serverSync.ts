import type { AppData } from '../types'

/**
 * 本地服务（serve.ps1）自动存盘。
 *
 * 便携版启动的是本地服务，数据除了写浏览器 localStorage，还会同步一份到
 * 程序目录下「排班台数据」文件夹，换浏览器 / 换电脑时能读回来。
 * 在线版没有 /api/data，这些请求都会静默失败，不影响本地使用。
 */

const SAVED_AT_KEY = 'paiban.savedAt'

interface SyncState {
  ready: boolean
  has: boolean
  token: string
  timer: number
}

const state: SyncState = { ready: false, has: false, token: '', timer: 0 }

function readSavedAt(): number {
  try {
    return Number(localStorage.getItem(SAVED_AT_KEY) || 0) || 0
  } catch {
    return 0
  }
}

function writeSavedAt(at: number): void {
  try {
    localStorage.setItem(SAVED_AT_KEY, String(at))
  } catch {
    // 存储不可写时忽略
  }
}

function token(): Promise<string> {
  if (state.token) return Promise.resolve(state.token)
  return fetch('/archive-token.txt', { cache: 'no-store' })
    .then((r) => {
      if (!r.ok) throw new Error('no token')
      return r.text()
    })
    .then((t: string) => {
      state.token = t.trim()
      return state.token
    })
}

/** 把整份数据推到本地服务 */
export function push(data: AppData): Promise<void> {
  clearTimeout(state.timer)
  const at = Date.now()
  writeSavedAt(at)
  return token()
    .then((t) =>
      fetch('/api/data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: t, data, savedAt: at }),
      }),
    )
    .then(() => undefined)
    .catch(() => undefined)
}

/** 连续修改时合并成一次推送 */
export function schedulePush(data: AppData): void {
  if (!state.ready) return
  clearTimeout(state.timer)
  state.timer = setTimeout(() => void push(data), 600) as unknown as number
}

/**
 * 启动时从本地服务读一次。
 *
 * 只有当服务端比本地新时才覆盖，避免把本机刚改的内容冲掉。
 * 读完把 ready 置为 true，之后的修改才会开始推服务端。
 */
export function pull(apply: (data: AppData) => void, fallback: AppData): void {
  const local = readSavedAt()
  fetch('/api/data', { cache: 'no-store' })
    .then((r) => {
      if (!r.ok) throw new Error('no api')
      return r.json()
    })
    .then((res: any) => {
      if (res && res.ok && res.data) {
        const remote = Number(res.savedAt || 0) || 0
        if (!state.has && remote > local) {
          state.has = true
          apply(res.data as AppData)
          writeSavedAt(remote)
        }
      }
    })
    .catch(() => undefined)
    .then(() => {
      state.ready = true
      if (!state.has) void push(fallback)
    })
}
