import type { AppData } from '../types'
import { addDays, toISO } from './date'

/**
 * 过去日期的修改保护。
 *
 * 已经过去的日子（早于今天）如果被改动，会弹一次密码确认，
 * 确认过的那一天在本次会话里不再重复询问。用途是防止翻旧账时误拖了历史排班。
 */

const PASSWORD = '123456'

/** 本次会话里已确认放行的日期 */
export const unlocked: Record<string, 1> = {}

export function todayISO(): string {
  return toISO(new Date())
}

function datesBetween(start: string, end: string): string[] {
  const out: string[] = []
  let cur = start
  let guard = 0
  while (cur <= end && guard < 4000) {
    out.push(cur)
    cur = addDays(cur, 1)
    guard += 1
  }
  return out
}

/** 比较两份数据，列出被改动到的日期 */
export function touchedDates(prev: AppData, next: AppData): string[] {
  const hit = new Set<string>()
  const keys: Array<'dayPlans' | 'days' | 'dayLabels' | 'dayLeaders'> = [
    'dayPlans',
    'days',
    'dayLabels',
    'dayLeaders',
  ]
  for (const key of keys) {
    const a = (prev[key] || {}) as Record<string, unknown>
    const b = (next[key] || {}) as Record<string, unknown>
    const all = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const date of all) {
      if (JSON.stringify(a[date]) !== JSON.stringify(b[date])) hit.add(date)
    }
  }

  const prevLeaves = new Map((prev.leaves || []).map((l) => [l.id, l]))
  const nextLeaves = new Map((next.leaves || []).map((l) => [l.id, l]))
  for (const id of new Set([...prevLeaves.keys(), ...nextLeaves.keys()])) {
    const a = prevLeaves.get(id)
    const b = nextLeaves.get(id)
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      const one = (a || b)!
      for (const d of datesBetween(one.start, one.end)) hit.add(d)
    }
  }

  const prevLedger = new Map((prev.ledger || []).map((e) => [e.id, e]))
  const nextLedger = new Map((next.ledger || []).map((e) => [e.id, e]))
  for (const id of new Set([...prevLedger.keys(), ...nextLedger.keys()])) {
    const a = prevLedger.get(id)
    const b = nextLedger.get(id)
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      const one = a || b
      if (one && one.date) hit.add(one.date)
    }
  }

  return [...hit]
}

type Updater = AppData | ((prev: AppData) => AppData)

/**
 * 请求修改过去日期的授权。
 * 返回 true 表示可以改（不需要密码，或密码正确 / 已确认过）。
 */
export function requestEditPermission(dates: string[]): boolean {
  const now = todayISO()
  const risky = dates.filter((d) => d < now && !unlocked[d])
  if (!risky.length) return true
  const answer = window.prompt(
    `修改已经过去的日期（${risky.join('、')}）需要授权，请输入修改密码：`,
  )
  if (answer === null) return false
  if (answer !== PASSWORD) {
    window.alert('密码不正确，修改未生效。')
    return false
  }
  for (const d of risky) unlocked[d] = 1
  paintLocked()
  return true
}

/**
 * 包一层 setData：改动到过去日期时先要密码。
 * 取消或密码不对就直接丢弃这次修改。
 */
export function guardSetData(current: AppData, apply: (next: Updater) => void): (next: Updater) => void {
  return (next: Updater) => {
    const resolved = typeof next === 'function' ? (next as (p: AppData) => AppData)(current) : next
    if (!requestEditPermission(touchedDates(current, resolved))) return
    apply(next)
  }
}

/** 给过去的日期格子加一个视觉标记 */
export function paintLocked(): void {
  if (typeof document === 'undefined') return
  const now = todayISO()
  document.querySelectorAll('[data-date]').forEach((el) => {
    const date = el.getAttribute('data-date')
    if (date && date < now && !unlocked[date]) el.classList.add('pb-locked')
    else el.classList.remove('pb-locked')
  })
}
