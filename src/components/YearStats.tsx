import { useMemo, useState } from 'react'
import type { AppData } from '../types'
import { addDays, toISO } from '../lib/date'
import { restStats } from '../lib/leave'
import type { RestStatRow } from '../lib/leave'

/**
 * 统计页：按日期区间统计每人的调休与休假。
 *
 * 口径（唯一判据 = 状态栏上的标识，即周表休息行里显示的那个标签）：
 * - 标签是「调休 / 调半」→ 记进调休组，调半按 0.5 天算
 * - 标签是「休假」→ 记进休假组
 * - 标签是「休」（上班但没排上岗位）→ 不计入任何一类，只出现在表头的「在岗 N · 休息 N」
 *
 * 不区分这条标签是主动登记的，还是「每周固定轮休日」自动带出来的：
 * 只要标签是调休 / 调半 / 休假就计入，标签是「休」就不计入。
 * 判定全部由 lib/leave.ts 的 restStats 完成，本页不另推口径。
 */

const num = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1))

export default function YearStats({ data }: { data: AppData }) {
  const today = new Date()
  const todayISO = toISO(today)
  const [from, setFrom] = useState(`${today.getFullYear()}-01-01`)
  const [to, setTo] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)

  const end = to || todayISO

  const result = useMemo(() => {
    if (!(from && end && from <= end)) return { rows: [] as RestStatRow[], bad: true }

    // 逐日展开日期区间（上限 4000 天，防止区间被拉得过长）
    const dates: string[] = []
    let cur = from
    let guard = 0
    while (cur <= end && guard < 4000) {
      dates.push(cur)
      cur = addDays(cur, 1)
      guard += 1
    }

    const rows = restStats(data, dates).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))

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
          <table className="tbl" style={{ width: 'auto', minWidth: 520 }}>
            <thead>
              <tr>
                <th>姓名</th>
                <th style={{ textAlign: 'right', width: 96 }}>调休次数</th>
                <th style={{ textAlign: 'right', width: 96 }}>调休天数</th>
                <th style={{ textAlign: 'right', width: 96 }}>休假次数</th>
                <th style={{ textAlign: 'right', width: 96 }}>休假天数</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row) => (
                <StatRow
                  key={row.personId}
                  row={row}
                  expanded={expanded === row.personId}
                  onToggle={() => setExpanded(expanded === row.personId ? null : row.personId)}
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

function StatRow({
  row,
  expanded,
  onToggle,
  cellStyle,
  num,
}: {
  row: RestStatRow
  expanded: boolean
  onToggle: () => void
  cellStyle: React.CSSProperties
  num: (n: number) => string
}) {
  const hasDetails = row.details.length > 0
  return (
    <>
      <tr
        onClick={hasDetails ? onToggle : undefined}
        style={{ cursor: hasDetails ? 'pointer' : 'default' }}
      >
        <td style={{ fontWeight: 500 }}>
          <span style={{ display: 'inline-block', width: 14, color: 'var(--ink-3)', fontSize: 10 }}>
            {hasDetails ? (expanded ? '▾' : '▸') : ''}
          </span>
          {row.name}
        </td>
        <td style={cellStyle}>{row.adjustCount}</td>
        <td style={cellStyle}>{num(row.adjustDays)}</td>
        <td style={cellStyle}>{row.leaveCount}</td>
        <td style={cellStyle}>{num(row.leaveDays)}</td>
      </tr>
      {expanded &&
        row.details.map((detail) => (
          <tr key={`${detail.date}-${detail.type}`}>
            <td style={{ paddingLeft: 32, color: 'var(--ink-3)', fontSize: 12 }}>{detail.date}</td>
            <td style={{ ...cellStyle, color: 'var(--ink-3)' }}>{detail.type}</td>
            <td style={{ ...cellStyle, color: 'var(--ink-3)' }}>{num(detail.days)}</td>
            <td style={{ ...cellStyle, color: 'var(--ink-3)' }} colSpan={2}>
              天
            </td>
          </tr>
        ))}
    </>
  )
}
