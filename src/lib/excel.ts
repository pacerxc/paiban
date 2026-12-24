import * as XLSX from 'xlsx'
import type { AppData } from '../types'
import { addDays, monthDates, parseISO, weekdayLabel } from './date'
import { planRange } from './scheduler'

/**
 * 周表 xlsx：主表格原样。
 * 行 = 101（复印）…107（边境证）、填表、拍照、512、休息；列 = 周一~周日；格子 = 姓名。
 */
export function buildWeekWorkbook(data: AppData, weekStart: string): XLSX.WorkBook {
  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
  const plans = planRange(data, dates)
  const nameById = new Map(data.people.map((p) => [p.id, p.name]))

  const header = [
    '岗位',
    ...dates.map((date) => {
      const plan = plans.get(date)!
      const d = parseISO(date)
      return `${weekdayLabel(date)} ${d.getMonth() + 1}/${d.getDate()}（${plan.working ? '上班' : '放假'}）`
    }),
  ]
  const rows: string[][] = [header]

  rows.push([
    '值班组长',
    ...dates.map((date) => {
      const plan = plans.get(date)!
      if (!plan.working) return ''
      return plan.leaderId ? `${nameById.get(plan.leaderId) ?? ''}★` : '空缺'
    }),
  ])

  // 行序与周表一致：多人岗按 slotHints 拆行
  const ordered = [...data.posts.filter((p) => !p.separate), ...data.posts.filter((p) => p.separate)]
  for (const post of ordered) {
    const labels = post.slotHints ?? []
    const rowDefs =
      labels.length > 1
        ? labels.map((label, i) => ({ label, slot: i as number | null }))
        : [{ label: labels[0] ?? post.hint ?? post.name, slot: null }]
    for (const def of rowDefs) {
      rows.push([
        def.label,
        ...dates.map((date) => {
          const plan = plans.get(date)!
          if (!plan.working) return ''
          const ids = (plan.byPost.get(post.id) ?? []).filter((id) => plan.byPerson.get(id))
          const pick = def.slot === null ? ids : ids[def.slot] ? [ids[def.slot]!] : []
          return pick
            .map((id) => {
              const name = nameById.get(id) ?? ''
              return plan.leaderId === id || plan.counterLeaderId === id ? `${name}★` : name
            })
            .join('、')
        }),
      ])
    }
  }

  rows.push([
    '休息',
    ...dates.map((date) => {
      const plan = plans.get(date)!
      if (!plan.working) return '全员放假'
      const names: string[] = []
      for (const id of plan.onLeavePersonIds) {
        const type = plan.leaveTypeByPerson.get(id)
        const tag =
          type === '调休半天'
            ? '调休半天'
            : type === '调休' || type === '补休'
              ? '调休'
              : '休假'
        names.push(`${nameById.get(id) ?? ''}（${tag}）`)
      }
      for (const id of plan.resting) {
        if (plan.onLeavePersonIds.includes(id)) continue
        const tag = plan.restWeekdayPersonIds.includes(id) ? '调休' : '公休'
        names.push(`${nameById.get(id) ?? ''}（${tag}）`)
      }
      return names.join('、')
    }),
  ])

  const sheet = XLSX.utils.aoa_to_sheet(rows)
  sheet['!cols'] = [{ wch: 16 }, ...dates.map(() => ({ wch: 22 }))]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, '周排班')
  return wb
}

/** 人员月表 xlsx：人员 × 日期 */
export function buildMonthWorkbook(data: AppData, month: string): XLSX.WorkBook {
  const dates = monthDates(month)
  const plans = planRange(data, dates)
  const people = data.people.filter((p) => p.active).sort((a, b) => a.order - b.order)

  const rows: Array<Array<string | number>> = [
    [
      '序号',
      '姓名',
      ...dates.map((date) => {
        const d = parseISO(date)
        return `${d.getMonth() + 1}/${d.getDate()} ${weekdayLabel(date)}`
      }),
      '上班天数',
      '休假天数',
      '休息天数',
    ],
  ]
  people.forEach((person, i) => {
    const row: Array<string | number> = [i + 1, person.name]
    let work = 0
    let leave = 0
    let rest = 0
    for (const date of dates) {
      const plan = plans.get(date)!
      let text: string
      let restWeight = 1
      if (plan.onLeavePersonIds.includes(person.id)) {
        const type = plan.leaveTypeByPerson.get(person.id)
        text = type === '调休半天' ? '调半' : '假'
        if (text === '调半') restWeight = 0.5
      } else if (!plan.working) text = '放'
      else {
        const postId = plan.byPerson.get(person.id)
        text = postId ? (data.posts.find((p) => p.id === postId)?.name ?? '在岗') : '休'
      }
      if (text === '假') leave++
      else if (text === '休' || text === '放' || text === '调半') rest += restWeight
      else work++
      row.push(text)
    }
    row.push(work, leave, rest)
    rows.push(row)
  })

  const sheet = XLSX.utils.aoa_to_sheet(rows)
  sheet['!cols'] = [{ wch: 5 }, { wch: 10 }, ...dates.map(() => ({ wch: 9 }))]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, month)
  return wb
}

/** 下载 xlsx（在线网页版 / 手动保存） */
export function downloadWorkbook(wb: XLSX.WorkBook, filename: string): void {
  XLSX.writeFile(wb, filename)
}

export type ArchiveResult =
  | { mode: 'server'; path: string }
  | { mode: 'download' }
  | { mode: 'error'; message: string }

/**
 * 归档：本地便携版把 xlsx 写到 归档文件夹\月份\ 下；在线版退回下载。
 * dir 为空时由服务器用默认「程序目录\排班归档」。
 */
export async function saveArchive(
  wb: XLSX.WorkBook,
  weekStart: string,
  dir: string | undefined,
): Promise<ArchiveResult> {
  const filename = `${weekStart}周 排班.xlsx`
  const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' }) as string

  // 同源读取归档令牌；读不到 = 在线版（无保存接口），直接退回下载
  let token: string
  try {
    const res = await fetch('/archive-token.txt', { cache: 'no-store' })
    if (!res.ok) throw new Error('no token')
    token = (await res.text()).trim()
  } catch {
    downloadWorkbook(wb, filename)
    return { mode: 'download' }
  }

  let res: Response
  try {
    res = await fetch('/api/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, dir: dir ?? '', month: weekStart.slice(0, 7), name: filename, base64 }),
    })
  } catch {
    // 网络不可达（不是本地便携版）：退回下载
    downloadWorkbook(wb, filename)
    return { mode: 'download' }
  }
  if (res.status === 404) {
    downloadWorkbook(wb, filename)
    return { mode: 'download' }
  }
  // 服务器明确出错（磁盘满 / 权限不足等）必须如实报给用户，不能静默降级成下载
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; path?: string; error?: string }
  if (res.ok && json.ok) return { mode: 'server', path: json.path ?? filename }
  return { mode: 'error', message: json.error ?? `保存失败（HTTP ${res.status}）` }
}
