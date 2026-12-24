import { useMemo, useState } from 'react'
import type { AppData } from '../types'
import { addDays, toISO } from '../lib/date'
import { planRange } from '../lib/scheduler'

/**
 * 统计页：按日期区间统计每人的休假 / 调休 / 值班。
 *
 * 口径：
 * - 休假天数：年假、病假、事假等（真正意义上的假）
 * - 调休天数：调休、补休，以及工作日轮空；「调休半天」按 0.5 计
 * - 值班：周六与法定调休上班日的在岗天数
 */

interface Segment {
  start: string
  end: string
  days: number
}

interface Row {
  id: string
  name: string
  segCount: number
  leave: number
  rest: number
  duty: number
  segs: Segment[]
}

const num = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1))

export default function YearStats({ data }: { data: AppData }) {
  const today = new Date()
  const todayISO = toISO(today)
  const [from, setFrom] = useState(`${today.getFullYear()}-01-01`)
  const [to, setTo] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)

  const end = to || todayISO

  const result = useMemo(() => {
    const people = [...data.people]
      .filter((p) => p.active)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    if (!(from && end && from <= end)) return { rows: [] as Row[], bad: true }

    const dates: string[] = []
    let cur = from
    let guard = 0
    while (cur <= end && guard < 4000) {
      dates.push(cur)
      cur = addDays(cur, 1)
      guard += 1
    }

    const plans = planRange(data, dates)
    const acc = new Map<string, { leave: number; rest: number; duty: number; days: string[] }>()
    for (const p of people) acc.set(p.id, { leave: 0, rest: 0, duty: 0, days: [] })

    for (const date of dates) {
      const plan = plans.get(date)
      if (!plan) continue
      for (const p of people) {
        const item = acc.get(p.id)!
        if (plan.working === false) continue
        if (plan.onLeavePersonIds.includes(p.id)) {
          const type = plan.leaveTypeByPerson.get(p.id) || '年假'
          if (type === '调休半天') {
            item.rest += 0.5
          } else if (type === '调休' || type === '补休') {
            item.rest += 1
          } else {
            item.leave += 1
            item.days.push(date)
          }
          continue
        }
        if (plan.type === 'weekday') {
          if (!plan.byPerson.get(p.id)) item.rest += 1
        } else if (plan.type === 'duty' && plan.byPerson.get(p.id)) {
          item.duty += 1
        }
      }
    }

    const rows: Row[] = people.map((p) => {
      const item = acc.get(p.id)!
      const segs: Segment[] = []
      for (const date of item.days.slice().sort()) {
        const last = segs[segs.length - 1]
        if (last && addDays(last.end, 1) === date) {
          last.end = date
          last.days += 1
        } else {
          segs.push({ start: date, end: date, days: 1 })
        }
      }
      return {
        id: p.id,
        name: p.name,
        segCount: segs.length,
        leave: item.leave,
        rest: item.rest,
        duty: item.duty,
        segs,
      }
    })

    return { rows, bad: false }
  }, [data, from, end])

  const cellStyle: React.CSSProperties = {
    textAlign: 'right',
    fontFamily: "'JetBrains Mono', Consolas, monospace",
    fontSize: 12.5,
    whiteSpace: 'nowrap',
  }

  return (
    <div className="panel">
      <h2>
        统计
        <span className="rt">
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => {
              setFrom(`${todayISO.slice(0, 7)}-01`)
              setTo(todayISO)
            }}
          >
            本月
          </button>
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => {
              setFrom(`${today.getFullYear()}-01-01`)
              setTo(todayISO)
            }}
          >
            本年
          </button>
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => {
              setFrom(addDays(todayISO, -89))
              setTo(todayISO)
            }}
          >
            近三个月
          </button>
        </span>
      </h2>
      <div className="panel-body">
        <div className="row" style={{ marginBottom: 12, gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 12.5, color: 'var(--ink-3)' }}>日期</span>
          <input
            className="input"
            type="date"
            value={from}
            title="起始日期"
            onChange={(e) => setFrom(e.target.value)}
            style={{ width: 152, height: 30 }}
          />
          <span style={{ color: 'var(--ink-3)' }}>～</span>
          <input
            className="input"
            type="date"
            value={to}
            title="结束日期（留空＝今天）"
            onChange={(e) => setTo(e.target.value)}
            style={{ width: 152, height: 30 }}
          />
          <span style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>留空＝今天</span>
        </div>

        {result.bad ? (
          <div className="empty">起始日期不能晚于结束日期。</div>
        ) : result.rows.length === 0 ? (
          <div className="empty">还没有人员。</div>
        ) : (
          <table className="tbl" style={{ width: 'auto', minWidth: 560 }}>
            <thead>
              <tr>
                <th>姓名</th>
                <th style={{ textAlign: 'right', width: 88 }}>休假次数</th>
                <th style={{ textAlign: 'right', width: 88 }}>休假天数</th>
                <th style={{ textAlign: 'right', width: 88 }}>调休天数</th>
                <th style={{ textAlign: 'right', width: 88 }}>值班</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row) => (
                <FragmentRow
                  key={row.id}
                  row={row}
                  expanded={expanded === row.id}
                  onToggle={() => setExpanded(expanded === row.id ? null : row.id)}
                  cellStyle={cellStyle}
                  num={num}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function FragmentRow({
  row,
  expanded,
  onToggle,
  cellStyle,
  num,
}: {
  row: Row
  expanded: boolean
  onToggle: () => void
  cellStyle: React.CSSProperties
  num: (n: number) => string
}) {
  return (
    <>
      <tr
        onClick={row.segs.length ? onToggle : undefined}
        style={{ cursor: row.segs.length ? 'pointer' : 'default' }}
      >
        <td style={{ fontWeight: 500 }}>
          <span style={{ display: 'inline-block', width: 14, color: 'var(--ink-3)', fontSize: 10 }}>
            {row.segs.length ? (expanded ? '▾' : '▸') : ''}
          </span>
          {row.name}
        </td>
        <td style={cellStyle}>{row.segCount}</td>
        <td style={cellStyle}>{num(row.leave)}</td>
        <td style={cellStyle}>{num(row.rest)}</td>
        <td style={cellStyle}>{num(row.duty)}</td>
      </tr>
      {expanded &&
        row.segs.map((seg) => (
          <tr key={seg.start}>
            <td style={{ paddingLeft: 32, color: 'var(--ink-3)', fontSize: 12 }}>
              {seg.start === seg.end ? seg.start : `${seg.start} ~ ${seg.end}`}
            </td>
            <td style={{ ...cellStyle, color: 'var(--ink-3)' }} colSpan={4}>
              {seg.days} 天
            </td>
          </tr>
        ))}
    </>
  )
}
