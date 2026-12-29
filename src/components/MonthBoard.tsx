import { useMemo } from 'react'
import type { AppData, Person } from '../types'
import { planRange } from '../lib/scheduler'
import { restBreakdown } from '../lib/leave'
import { currentMonth, monthDates, parseISO, shiftMonth, weekdayLabel } from '../lib/date'

interface Props {
  data: AppData
  month: string
  onMonthChange: (month: string) => void
}

interface CellInfo {
  text: string
  cls: string
  title: string
}

function CalendarIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  )
}

export default function MonthBoard({ data, month, onMonthChange }: Props) {
  const dates = useMemo(() => monthDates(month), [month])
  const plans = useMemo(() => planRange(data, dates), [data, dates])
  const people = useMemo(() => [...data.people].sort((a, b) => a.order - b.order), [data.people])

  const postName = useMemo(() => {
    const map = new Map<string, string>()
    for (const post of data.posts) map.set(post.id, post.name)
    return map
  }, [data.posts])

  const summaries = useMemo(
    () =>
      people.map((person) => {
        // 休息天数 = 周日公休 + 上班没排上岗位 + 登记休息（调休 / 调半 / 休假）
        const breakdown = restBreakdown(data, person.id, dates)
        const rest = breakdown.sunday + breakdown.idle + breakdown.rest
        return { person, rest, breakdown }
      }),
    [people, data, dates],
  )

  function cellOf(person: Person, date: string): CellInfo {
    const plan = plans.get(date)!
    if (!person.active) return { text: '—', cls: 'off', title: '已停用，不参与排班' }
    if (!plan.working) return { text: '放假', cls: 'off', title: `${date} 放假` }
    if (plan.onLeavePersonIds.includes(person.id)) {
      const type = plan.leaveTypeByPerson.get(person.id) ?? '休假'
      const text = type === '调半' ? '半' : type === '调休' ? '休' : '假'
      return { text, cls: 'leave', title: `${date} ${type}` }
    }
    const postId = plan.byPerson.get(person.id)
    if (!postId) return { text: '休', cls: 'off', title: `${date} 没排上岗位` }
    const name = postName.get(postId) ?? '在岗'
    return { text: name, cls: 'work', title: `${date} ${name}` }
  }

  const weekCount = dates.filter((d) => parseISO(d).getDay() === 6).length

  return (
    <div className="panel">
      <h2>
        <CalendarIcon />
        月表
        <span className="rt">
          {month} · {people.length} 人 · 周六 {weekCount} 天
        </span>
      </h2>

      <div className="panel-body">
        <div className="row" style={{ marginBottom: 12 }}>
          <button
            className="btn sm"
            onClick={() => onMonthChange(shiftMonth(month, -1))}
            title="上一月"
          >
            上一月
          </button>
          <span className="mono" style={{ fontWeight: 600 }}>
            {month}
          </span>
          <button
            className="btn sm"
            onClick={() => onMonthChange(shiftMonth(month, 1))}
            title="下一月"
          >
            下一月
          </button>
          <button className="btn sm ghost" onClick={() => onMonthChange(currentMonth())}>
            回到本月
          </button>
        </div>

        {people.length === 0 ? (
          <div className="empty">还没有人员，先到「设置」页录入名单。</div>
        ) : (
          <table className="month">
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>姓名</th>
                {dates.map((date) => {
                  const plan = plans.get(date)!
                  const weekday = parseISO(date).getDay()
                  const cls = [weekday === 6 ? 'we' : '', !plan.working ? 'off' : '']
                    .filter(Boolean)
                    .join(' ')
                  return (
                    <th key={date} className={cls}>
                      {Number(date.slice(8))}
                      <span className="d">{weekdayLabel(date)}</span>
                    </th>
                  )
                })}
                <th>休息汇总</th>
              </tr>
            </thead>
            <tbody>
              {summaries.map(({ person, rest, breakdown }) => {
                const isCounter = person.pool === 'counter'
                return (
                  <tr key={person.id}>
                    <td className="name">
                      {person.name}
                      {person.canLead ? ' ★' : ''}
                      {!person.active ? (
                        <span className="chip" style={{ marginLeft: 5 }}>
                          停用
                        </span>
                      ) : null}
                      {isCounter ? (
                        <span className="chip support" style={{ marginLeft: 5 }}>
                          {person.teamId ? `${person.teamId}组` : '512'}
                        </span>
                      ) : null}
                    </td>
                    {dates.map((date) => {
                      const cell = cellOf(person, date)
                      return (
                        <td key={date} className={`cellm ${cell.cls}`} title={cell.title}>
                          {cell.text}
                        </td>
                      )
                    })}
                    <td
                      className="sum"
                      title={`周日公休 ${breakdown.sunday} 天 · 未排 ${breakdown.idle} 天 · 休息 ${breakdown.rest} 天`}
                    >
                      <div>{rest} 天</div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}

      </div>
    </div>
  )
}
