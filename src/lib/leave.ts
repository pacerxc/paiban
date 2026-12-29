import type { AppData, LeaveRecord, LeaveType } from '../types'
import { diffDays } from './date'
import { isOnLeave, planRange, restRowOf } from './scheduler'

/**
 * 休息统计。
 *
 * 唯一判据 = 状态栏上的标识（休息行里显示的那个标签）。
 * 不看这条记录是主动登记的还是「每周固定轮休日」自动带出来的，
 * 也不看这个人当天有没有被拖进别的岗位 ——
 * 只要休息行上写着「调休 / 调半 / 休假」，就照标签计入；
 * 标签是「休」（没排上岗位）则不计入任何一类，只进表头的「在岗 N · 休息 N」。
 */

/** 两个日期区间重叠的天数（含首尾） */
export function overlapDays(aStart: string, aEnd: string, bStart: string, bEnd: string): number {
  const start = aStart > bStart ? aStart : bStart
  const end = aEnd < bEnd ? aEnd : bEnd
  if (start > end) return 0
  return diffDays(start, end) + 1
}

/** 某人在指定区间内的休假天数（按登记记录算，不含轮休） */
export function leaveDaysInRange(
  leaves: LeaveRecord[],
  personId: string,
  start: string,
  end: string,
): number {
  return leaves
    .filter((l) => l.personId === personId)
    .reduce((sum, l) => sum + overlapDays(l.date, l.date, start, end), 0)
}

/** 某天某人的休息登记；没有登记返回 null */
export function restTagOf(data: AppData, personId: string, date: string): LeaveType | null {
  for (const leave of data.leaves) {
    if (leave.personId === personId && leave.date === date) return leave.type
  }
  return null
}

/** 某类休息占几天（调半按 0.5 天算） */
export function daysOfType(type: LeaveType): number {
  return type === '调半' ? 0.5 : 1
}

/** 一条休息明细：状态栏上的一条标签 */
export interface RestDetail {
  /** 休息当天 */
  date: string
  /** 标签：调休 / 调半 / 休假 */
  type: LeaveType
  /** 计几天（调半 0.5） */
  days: number
}

/** 一个人的休息统计：调休与休假各一组次数 / 天数 */
export interface RestStatRow {
  personId: string
  name: string
  /** 调休次数（调休 + 调半） */
  adjustCount: number
  /** 调休天数（调半按 0.5 天算） */
  adjustDays: number
  /** 休假次数 */
  leaveCount: number
  /** 休假天数 */
  leaveDays: number
  /** 明细：状态栏上每一条标签一行 */
  details: RestDetail[]
}

/**
 * 一段时间内每个人的休息统计。
 *
 * 口径：逐日取休息行的标签（restRowOf），标签是「休」的跳过，
 * 「调休 / 调半」记进调休组，「休假」记进休假组。
 */
export function restStats(data: AppData, dates: string[]): RestStatRow[] {
  const rows = new Map<string, RestStatRow>()
  for (const person of data.people) {
    if (!person.active) continue
    rows.set(person.id, {
      personId: person.id,
      name: person.name,
      adjustCount: 0,
      adjustDays: 0,
      leaveCount: 0,
      leaveDays: 0,
      details: [],
    })
  }

  const plans = planRange(data, dates)
  for (const date of dates) {
    const plan = plans.get(date)
    if (!plan) continue
    for (const entry of restRowOf(data, plan)) {
      if (entry.tag === '休') continue
      const row = rows.get(entry.id)
      if (!row) continue
      const days = daysOfType(entry.tag)
      if (entry.tag === '休假') {
        row.leaveCount += 1
        row.leaveDays += days
      } else {
        row.adjustCount += 1
        row.adjustDays += days
      }
      row.details.push({ date, type: entry.tag, days })
    }
  }

  for (const row of rows.values()) {
    row.details.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  }
  return [...rows.values()]
}

/** 上一个月的月份字符串（2026-11 -> 2026-10） */
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

/**
 * 某人某月的休息天数拆分（给月表核对口径用）。
 *
 * - sunday：周日照常放假的天数
 * - idle：上班但没排上岗位（标签「休」）的天数 —— 不计入任何一类
 * - rest：带三态标签（调休 / 调半 / 休假）的天数
 */
export function restBreakdown(
  data: AppData,
  personId: string,
  dates: string[],
): { sunday: number; idle: number; rest: number } {
  let sunday = 0
  let idle = 0
  let rest = 0
  const plans = planRange(data, dates)
  for (const date of dates) {
    const plan = plans.get(date)
    if (!plan) continue
    if (!plan.working) {
      sunday++
      continue
    }
    const entry = restRowOf(data, plan).find((e) => e.id === personId)
    if (!entry) continue
    if (entry.tag === '休') idle++
    else rest += daysOfType(entry.tag)
  }
  return { sunday, idle, rest }
}

export { isOnLeave }
