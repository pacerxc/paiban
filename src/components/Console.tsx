import { useMemo, useRef, useState } from 'react'
import type { Dispatch, SetStateAction, DragEvent } from 'react'
import type { AppData, LeaveRecord, LeaveType } from '../types'
import { addDays, parseISO, weekdayLabel } from '../lib/date'
import { checkPersonPost, planRange, restRowOf } from '../lib/scheduler'
import type { DayPlan, RestRowEntry } from '../lib/scheduler'
import { checkRules } from '../lib/rules'
import { uid } from '../lib/store'
import { exportWeekImage } from '../lib/weekImage'
import { requestEditPermission } from '../lib/pastEdit'
import { buildTableRows } from '../lib/rowOrder'
import { applyMove, moveTo, setRest } from '../lib/rowEdit'
import type { DayEditState, RestTag } from '../lib/rowEdit'

interface Props {
  data: AppData
  weekStart: string
  setData: Dispatch<SetStateAction<AppData>>
  notify: (kind: 'ok' | 'err' | 'info', title: string, detail?: string) => void
  /** 归档本周：由 App 生成 xlsx 并保存 */
  onArchive: () => void
  archived: boolean
}

/** 拖拽来源：岗位行里的某个人，或休息行里的某个人 */
type DragSource =
  | { type: 'cell'; date: string; rowKey: string; index: number }
  | { type: 'rest'; date: string; index: number }

interface DragState {
  personId: string
  source: DragSource
}

/** 「＋」选人面板 */
interface Picker {
  date: string
  rowKey: string
  label: string
}

const ICON = {
  warn: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01',
  alarm:
    'M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z',
  undo: 'M3 7v6h6M3.5 13a9 9 0 1 0 2.1-6.4L3 9',
}

/** 休息标签的循环顺序：调休 → 调半 → 休假 → 调休 */
const CYCLE_LEAVE_TYPES: LeaveType[] = ['调休', '调半', '休假']

function Icon({ d, size = 13 }: { d: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
    >
      <path d={d} />
    </svg>
  )
}

function shortDate(date: string): string {
  const d = parseISO(date)
  return `${d.getMonth() + 1}.${d.getDate()}`
}

/** 标签的配色类别 */
function tagClass(tag: string): string {
  if (tag === '调休' || tag === '调半') return 't-adjust'
  if (tag === '休假') return 't-leave'
  return 't-off'
}

export default function Console({ data, weekStart, setData, notify, onArchive, archived }: Props) {
  const dates = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart],
  )

  const plans = useMemo(() => planRange(data, dates), [data, dates])
  const personById = useMemo(() => new Map(data.people.map((p) => [p.id, p])), [data.people])
  const postById = useMemo(() => new Map(data.posts.map((p) => [p.id, p])), [data.posts])

  const dragRef = useRef<DragState | null>(null)
  const [overKey, setOverKey] = useState<string | null>(null)
  const [showRules, setShowRules] = useState(false)
  /** 正在编辑状态文字的日期 */
  const [editingDate, setEditingDate] = useState<string | null>(null)
  const [draftLabel, setDraftLabel] = useState('')
  /** 「＋」选人面板 */
  const [picker, setPicker] = useState<Picker | null>(null)

  const activeCount = data.people.filter((p) => p.active).length

  /** 行序 = 真实 Excel 第一列：101 → 102/103 → 104/105 → 106 → 填表 → 107 → 拍照 → 512 */
  const rows = useMemo(() => buildTableRows(data.posts), [data.posts])

  /* ------------------------------------------------- 当天的行与休息行 */

  /** 某天生效的行袋子（自动排班或手工覆盖的结果） */
  function rowsOf(date: string, cache?: Map<string, Map<string, string[]>>): Map<string, string[]> {
    if (cache) {
      const hit = cache.get(date)
      if (hit) return hit
    }
    const plan = plans.get(date)!
    const map = new Map<string, string[]>()
    for (const row of rows) map.set(row.key, [...(plan.byRow.get(row.key) ?? [])])
    if (cache) cache.set(date, map)
    return map
  }

  /** 某天休息行的人（顺序与显示一致） */
  function restEntriesOf(date: string): RestRowEntry[] {
    const plan = plans.get(date)
    if (!plan) return []
    return restRowOf(data, plan)
  }

  function restIdsOf(date: string): string[] {
    return restEntriesOf(date).map((e) => e.id)
  }

  function restEntryOf(date: string, personId: string): RestRowEntry | undefined {
    return restEntriesOf(date).find((e) => e.id === personId)
  }

  /* ------------------------------------------------------- 变更辅助 */

  /**
   * 某天的可改状态（行袋子 + 休息登记）。
   *
   * 拖拽逻辑在 lib/rowEdit.ts 里，是纯函数、可单测；
   * 这里只负责把界面上的数据喂给它、再把结果写回。
   */
  function dayState(date: string): DayEditState {
    const plan = plans.get(date)!
    const rowMap = new Map<string, string[]>()
    for (const row of rows) rowMap.set(row.key, [...(plan.byRow.get(row.key) ?? [])])
    const rest = new Map<string, LeaveType>()
    for (const l of data.leaves) if (l.date === date) rest.set(l.personId, l.type)
    const flex = rows.find((r) => r.post.flexMode === 'leftover')
    return {
      rows: rowMap,
      rest,
      working: plan.working,
      // 机动岗只存在于工作日
      flexRowKey: plan.type === 'weekday' && flex ? flex.key : null,
    }
  }

  /** 写回：行袋子变了的日期进 dayPlans；休息登记按当天的状态重写 */
  function commit(days: Map<string, DayEditState>) {
    const dayPlans = { ...data.dayPlans }
    const leaves = data.leaves.map((l) => ({ ...l }))
    for (const [date, st] of days) {
      const plan = plans.get(date)
      if (!plan) continue

      // 行袋子
      const out: Record<string, string[]> = {}
      let changed = false
      for (const row of rows) {
        const list = st.rows.get(row.key) ?? []
        if (list.length > 0) out[row.key] = [...list]
        const before = plan.byRow.get(row.key) ?? []
        if (before.length !== list.length || before.some((x, i) => x !== list[i])) changed = true
      }
      if (changed) dayPlans[date] = out

      // 休息登记：类型没变的沿用原记录 id，变了就换一条新的
      const keep = new Map<string, LeaveRecord>()
      for (const l of data.leaves) {
        if (l.date === date) keep.set(`${l.personId}|${l.type}`, l)
      }
      for (let i = leaves.length - 1; i >= 0; i--) {
        if (leaves[i].date === date) leaves.splice(i, 1)
      }
      for (const [personId, type] of st.rest) {
        const old = keep.get(`${personId}|${type}`)
        leaves.push(old ? { ...old } : { id: uid('leave'), personId, type, date })
      }
    }
    setData({ ...data, dayPlans, leaves })
  }

  /* ---------------------------------------------------------- 拖拽 */

  function onDragStart(event: DragEvent, personId: string, source: DragSource) {
    dragRef.current = { personId, source }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', personId)
  }

  function onDragEnd() {
    dragRef.current = null
    setOverKey(null)
  }

  function onDragLeave(event: DragEvent) {
    const related = (event.relatedTarget as HTMLElement | null)?.closest?.('[data-drop]')
    const current = (event.currentTarget as HTMLElement).closest('[data-drop]')
    if (related && current && related === current) return
    setOverKey(null)
  }

  function onDragOver(event: DragEvent) {
    const target = (event.target as HTMLElement).closest('[data-drop]') as HTMLElement | null
    if (!target || !dragRef.current) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const key = `${target.getAttribute('data-drop')}:${target.getAttribute('data-date')}:${
      target.getAttribute('data-rowkey') ?? ''
    }`
    if (key !== overKey) setOverKey(key)
  }

  function onDrop(event: DragEvent) {
    event.preventDefault()
    const drag = dragRef.current
    const target = (event.target as HTMLElement).closest('[data-drop]') as HTMLElement | null
    setOverKey(null)
    if (!drag || !target) return

    const date = target.getAttribute('data-date') ?? ''
    const kind = target.getAttribute('data-drop')
    if (!date) return

    const chip = (event.target as HTMLElement).closest('.pc') as HTMLElement | null

    if (kind === 'rest') {
      const index = chip?.hasAttribute('data-restidx')
        ? Number(chip.getAttribute('data-restidx'))
        : null
      dropToRest(date, index, drag)
      return
    }

    const rowKey = target.getAttribute('data-rowkey') ?? ''
    if (!rowKey) return
    const index = chip?.getAttribute('data-rowkey') === rowKey ? Number(chip.getAttribute('data-idx')) : null
    dropToRow(date, rowKey, index, drag)
  }

  /** 软校验：规则冲突只提示、不拦截 */
  function softCheck(date: string, personId: string, postId: string): string | null {
    const check = checkPersonPost(data, personId, postId, date)
    if (check.ok) return null
    return `${check.text}　${check.rule}`
  }

  /**
   * 拖进岗位行。
   *
   * - 拖到姓名上 = 两人对调（X 去 Y 的位子，Y 去 X 的位子）
   * - 拖到空处 = 移动（X 过去，原位空出来显示「＋」）
   * - 休假中的人拖进来 = 转在岗（当天那条休息登记当场删掉）
   */
  function dropToRow(
    date: string,
    rowKey: string,
    index: number | null,
    drag: DragState,
  ) {
    const targetPlan = plans.get(date)
    if (!targetPlan || !targetPlan.working) {
      notify('err', `${shortDate(date)} 放假`, '先在表头把这一天改成「上班」')
      return
    }

    const X = drag.personId
    const src = drag.source
    const srcDate = src.date
    const srcIsCell = src.type === 'cell'

    const days = new Map<string, DayEditState>()
    const stateOf = (d: string): DayEditState => {
      let s = days.get(d)
      if (!s) {
        s = dayState(d)
        days.set(d, s)
      }
      return s
    }

    const targetList = stateOf(date).rows.get(rowKey) ?? []
    const Y = index != null ? (targetList[index] ?? null) : null
    if (Y === X) return

    const srcTag: RestTag = srcIsCell ? '调休' : (restEntryOf(srcDate, X)?.tag ?? '休')

    applyMove(days, {
      personId: X,
      from: srcIsCell
        ? { at: 'row', date: srcDate, rowKey: src.rowKey, index: src.index }
        : { at: 'rest', date: srcDate, tag: srcTag },
      to: { at: 'row', date, rowKey, index: Y ? index : null },
      targetPersonId: Y,
    })

    commit(days)
    notifyResult(X, Y, rowKey, date, srcIsCell ? src.rowKey : null)
  }

  /**
   * 拖进休息行 = 当天调休（默认态）。
   *
   * 拖到休息行里某个具体的人身上 = 两人对调：
   * X 接手对方的状态，Y 去 X 的原位。
   */
  function dropToRest(date: string, index: number | null, drag: DragState) {
    const targetPlan = plans.get(date)
    if (!targetPlan || !targetPlan.working) {
      notify('err', `${shortDate(date)} 放假`, '先在表头把这一天改成「上班」')
      return
    }

    const X = drag.personId
    const src = drag.source
    const srcDate = src.date
    const srcIsCell = src.type === 'cell'

    const days = new Map<string, DayEditState>()
    const stateOf = (d: string): DayEditState => {
      let s = days.get(d)
      if (!s) {
        s = dayState(d)
        days.set(d, s)
      }
      return s
    }

    const restIds = restIdsOf(date)
    const Y = index != null ? (restIds[index] ?? null) : null
    if (Y === X) return

    const srcTag: RestTag = srcIsCell ? '调休' : (restEntryOf(srcDate, X)?.tag ?? '休')
    const targetTag: RestTag = Y ? (restEntryOf(date, Y)?.tag ?? '调休') : '调休'

    applyMove(days, {
      personId: X,
      from: srcIsCell
        ? { at: 'row', date: srcDate, rowKey: src.rowKey, index: src.index }
        : { at: 'rest', date: srcDate, tag: srcTag },
      to: { at: 'rest', date, tag: targetTag },
      targetPersonId: Y,
    })

    commit(days)
    notify(
      'info',
      `${personById.get(X)?.name ?? ''} ${shortDate(date)} 调休`,
      '点标签可切换：调休 → 调半 → 休假',
    )
  }

  /** 拖完给一句回执 */
  function notifyResult(
    X: string,
    Y: string | null,
    rowKey: string,
    date: string,
    srcRowKey: string | null,
  ) {
    const nameX = personById.get(X)?.name ?? ''
    const nameY = Y ? (personById.get(Y)?.name ?? '') : ''
    const post = postById.get(rowKey.split('#')[0])?.name ?? ''
    if (Y) {
      notify('ok', `${nameX} ↔ ${nameY} 已对调`, `${shortDate(date)} · ${post}`)
      return
    }
    const where = srcRowKey ? `${postById.get(srcRowKey.split('#')[0])?.name ?? ''}` : '休息行'
    notify('ok', `${nameX} 已安排到「${post}」`, `原在${where}，原格已空出「＋」`)
  }

  /* ---------------------------------------------------- 点一下 = 调休 */

  /** 点一下在岗的人 = 当天调休：从岗位上撤下并写一条单日登记 */
  function markRest(date: string, personId: string) {
    const plan = plans.get(date)
    if (!plan || !plan.working) return
    const days = new Map<string, DayEditState>()
    days.set(date, dayState(date))
    moveTo(days, date, personId, { at: 'rest', type: '调休' })
    commit(days)
    const name = personById.get(personId)?.name ?? ''
    notify('info', `${name} ${shortDate(date)} 调休`, '点休息行的标签可改「调半 / 休假」；拖回岗位 = 上班')
  }

  /** 休息行标签：调休 → 调半 → 休假 → 调休 */
  function toggleLeaveType(date: string, personId: string) {
    const entry = restEntryOf(date, personId)
    if (!entry || entry.tag === '休') return
    const next = CYCLE_LEAVE_TYPES[(CYCLE_LEAVE_TYPES.indexOf(entry.tag) + 1) % CYCLE_LEAVE_TYPES.length]
    const days = new Map<string, DayEditState>()
    days.set(date, dayState(date))
    setRest(days.get(date)!, personId, next)
    commit(days)
    const name = personById.get(personId)?.name ?? ''
    notify('info', `${name} ${shortDate(date)} → ${next}`, '再点一下继续切换')
  }

  /* ---------------------------------------------------- 「＋」加一个人 */

  /** 往某一行再加一个人 */
  function addToRow(date: string, rowKey: string, personId: string) {
    const days = new Map<string, DayEditState>()
    days.set(date, dayState(date))
    moveTo(days, date, personId, { at: 'row', rowKey })
    commit(days)
    const name = personById.get(personId)?.name ?? ''
    notify('ok', `${name} 已加入这一行`, '编制只作提示，加人不受限制')
  }

  /* ---------------------------------------------------- 表头状态文字编辑 */

  /** 当天状态按钮上的文字：自定义文字优先，否则按规则显示 */
  function dayLabelOf(date: string): string {
    const custom = data.dayLabels?.[date]
    if (custom) return custom
    const plan = plans.get(date)!
    if (!plan.working) return '休息'
    return plan.type === 'duty' ? '值班' : '上班'
  }

  function beginEditDay(date: string) {
    setEditingDate(date)
    setDraftLabel(dayLabelOf(date))
  }

  /**
   * 提交状态文字：文字决定当天上不上班。
   * - 含「休」或「假」→ 放假（全员不排班）
   * - 含「班」（值班 / 上班 / 加班）→ 上班
   * - 其他文字（如只写「元旦」）→ 只改显示，当天状态保持不变
   * - 清空 → 恢复自动（删掉自定义文字与手动覆盖）
   */
  function commitDayLabel(date: string) {
    const text = draftLabel.trim()
    const days = { ...data.days }
    const labels = { ...(data.dayLabels || {}) }
    setEditingDate(null)

    if (!text) {
      if (!requestEditPermission([date])) return
      delete days[date]
      delete labels[date]
      setData({ ...data, days, dayLabels: labels })
      notify('info', `${weekdayLabel(date)} ${shortDate(date)} 已恢复自动`, '按周规则与节假日重新判定')
      return
    }

    const asOff = /休|假/.test(text)
    const asWork = !asOff && /班/.test(text)
    if (!requestEditPermission([date])) return

    if (asOff) days[date] = 'off'
    else if (asWork) days[date] = 'work'
    else delete days[date]

    labels[date] = text
    setData({ ...data, days, dayLabels: labels })
    notify(
      'info',
      `${weekdayLabel(date)} ${shortDate(date)} → ${text}`,
      asOff
        ? '当天按放假处理，全员不排班'
        : asWork
          ? '当天按上班处理，可正常排人'
          : '只改显示文字，当天上班 / 休息不变',
    )
  }

  /* ------------------------------------------------------- 顶部操作 */

  /**
   * 清除本周的手工岗位调整（dayPlans），恢复自动排班。
   *
   * 只清岗位安排：状态文字（元旦值班等）与休息登记是单独录的，
   * 一并抹掉会连带毁掉用户特意设的假日安排与休假登记。
   */
  function resetWeek() {
    const dayPlans = { ...data.dayPlans }
    for (const date of dates) delete dayPlans[date]
    setData({ ...data, dayPlans })
    notify('info', '已恢复自动排班', '本周岗位安排回到最初那版自动班；状态文字与休息登记保留')
  }

  /* ---------------------------------------------------------- 渲染 */

  const violations = useMemo(() => checkRules(data, dates), [data, dates])
  const ruleErrors = violations.filter((v) => v.level === 'error').length
  const adjustedDays = dates.filter((date) => data.dayPlans[date]).length

  /** 岗位行里渲染一个姓名 chip */
  function renderPostChip(
    date: string,
    rowKey: string,
    personId: string,
    index: number,
    plan: DayPlan,
  ) {
    const person = personById.get(personId)
    if (!person) return null
    const isLeader = plan.leaderId === personId || plan.counterLeaderId === personId
    const note = [
      person.fixedPostId ? `固定${postById.get(person.fixedPostId)?.name ?? ''}` : '',
      person.teamId ? `${person.teamId}组` : '',
      person.pool === 'counter' ? '512 柜台' : '',
      '点一下 = 当天调休',
      '拖到姓名上 = 两人对调',
    ]
      .filter(Boolean)
      .join(' · ')
    return (
      <span
        key={`${rowKey}-${index}`}
        className="pc"
        draggable
        data-rowkey={rowKey}
        data-idx={index}
        title={note}
        onClick={() => markRest(date, personId)}
        onDragStart={(e) =>
          onDragStart(e, personId, { type: 'cell', date, rowKey, index })
        }
        onDragEnd={onDragEnd}
      >
        {person.name}
        {isLeader && <span className="st">★</span>}
      </span>
    )
  }

  /** 「＋」选人面板的候选人 */
  const pickerCandidates = useMemo(() => {
    if (!picker) return []
    const map = rowsOf(picker.date)
    const inRow = new Set(map.get(picker.rowKey) ?? [])
    const restIds = new Set(restIdsOf(picker.date))
    return data.people
      .filter((p) => p.active && !inRow.has(p.id))
      .map((p) => ({
        id: p.id,
        name: p.name,
        state: restIds.has(p.id) ? '休息' : '在岗',
      }))
  }, [picker, data.people, data, plans, rows])

  return (
    <div className="console single">
      <main className="center">
        <div className="center-hd">
          <h1>
            {(() => {
              // 周次按「该周周四所在的月份」算，跨月的周归到周四那一月
              const thursday = parseISO(weekStart)
              thursday.setDate(thursday.getDate() + 3)
              const month = thursday.getMonth() + 1
              const week = Math.floor((thursday.getDate() - 1) / 7) + 1
              return `${month}月 第${week}周`
            })()}
          </h1>
          <div className="rt">
            <button
              type="button"
              className="btn"
              onClick={() => exportWeekImage(data, weekStart)}
              title="导出本周排班图片"
            >
              导出图片
            </button>
            <button
              type="button"
              className="btn"
              onClick={resetWeek}
              title="恢复本周的自动排班（状态文字与休息登记保留）"
            >
              <Icon d={ICON.undo} />
              重置本周
            </button>
          </div>
        </div>

        <table className="grid">
          <thead>
            <tr>
              <th style={{ width: 150 }}>岗位</th>
              {dates.map((date) => {
                const plan = plans.get(date)!
                const cls = !plan.working ? 'off' : plan.type === 'duty' ? 'sat' : ''
                const counterCount = data.posts
                  .filter((p) => p.separate)
                  .reduce((sum, p) => sum + (plan.byPost.get(p.id)?.length ?? 0), 0)
                const onDuty = plan.working ? plan.onDuty + counterCount : 0
                return (
                  <th key={date} className={cls}>
                    <span className="dow">{weekdayLabel(date)}</span>
                    <span className="md">{shortDate(date)}</span>
                    {editingDate === date ? (
                      <input
                        className="daystate-input"
                        autoFocus
                        value={draftLabel}
                        title="输入状态文字，回车确认；留空回车＝恢复自动"
                        onChange={(e) => setDraftLabel(e.target.value)}
                        onBlur={() => commitDayLabel(date)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitDayLabel(date)
                          if (e.key === 'Escape') setEditingDate(null)
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className={`daystate ${plan.working ? 'work' : 'off'}`}
                        onClick={() => beginEditDay(date)}
                        title="点一下改状态文字，如「元旦休息」「元旦值班」"
                      >
                        {dayLabelOf(date)}
                      </button>
                    )}
                    <span className="c">
                      在岗 {onDuty} · 休息 {activeCount - onDuty}
                    </span>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className={row.counter ? 'row-counter' : undefined}>
                <td className={`posthd${row.counter ? ' sep' : ''}`}>
                  <div className="g">
                    <i />
                    {row.label}
                  </div>
                </td>
                {dates.map((date) => {
                  const plan = plans.get(date)!
                  if (!plan.working) {
                    return <td key={date} className="cell col-off" />
                  }
                  const ids = plan.byRow.get(row.key) ?? []
                  const missing = row.capacity > 0 ? Math.max(0, row.capacity - ids.length) : 0
                  const cls = [
                    plan.type === 'duty' ? 'col-sat' : '',
                    overKey === `cell:${date}:${row.key}` ? 'over' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')
                  return (
                    <td
                      key={date}
                      className={`cell ${cls}`}
                      data-drop="cell"
                      data-date={date}
                      data-rowkey={row.key}
                      onDragOver={onDragOver}
                      onDragLeave={onDragLeave}
                      onDrop={onDrop}
                    >
                      {ids.map((personId, i) => renderPostChip(date, row.key, personId, i, plan))}
                      {/* 缺岗只作提示：编制是多少就显示几枚「缺」，不拦截 */}
                      {Array.from({ length: missing }).map((_, i) => (
                        <span key={`vac-${i}`} className="pc vac">
                          缺
                        </span>
                      ))}
                      {/* 「＋」常驻：编制只作提示，随时可以往这一行再加人 */}
                      <span
                        className="pc vac plus"
                        title="往这一行再加一个人"
                        onClick={() =>
                          setPicker({ date, rowKey: row.key, label: row.label })
                        }
                      >
                        ＋
                      </span>
                    </td>
                  )
                })}
              </tr>
            ))}

            {/* 表末：休息行 */}
            <tr className="row-rest">
              <td className="posthd">
                <div className="g">
                  <i style={{ background: 'var(--slate)' }} />
                  休息
                </div>
              </td>
              {dates.map((date) => {
                const plan = plans.get(date)!
                const entries = restEntriesOf(date)
                return (
                  <td
                    key={date}
                    className={`cell restcell${overKey === `rest:${date}:` ? ' over' : ''}${!plan.working ? ' col-off' : ''}`}
                    data-drop="rest"
                    data-date={date}
                    onDragOver={onDragOver}
                    onDragLeave={onDragLeave}
                    onDrop={onDrop}
                  >
                    {entries.map((entry, i) => {
                      const person = personById.get(entry.id)
                      if (!person) return null
                      // 「休」不是休息状态，不给切换入口
                      const switchable = plan.working && entry.tag !== '休'
                      return (
                        <span
                          key={entry.id}
                          className={`pc rest-${entry.kind}`}
                          draggable={plan.working}
                          data-restidx={i}
                          onDragStart={(e) =>
                            onDragStart(e, entry.id, { type: 'rest', date, index: i })
                          }
                          onDragEnd={onDragEnd}
                        >
                          {person.name}
                          <sup
                            className={`leave-tag ${tagClass(entry.tag)}`}
                            title={
                              switchable
                                ? `当前：${entry.tag}，点一下切换：调休 → 调半 → 休假`
                                : `当前：${entry.tag}`
                            }
                            onClick={switchable ? () => toggleLeaveType(date, entry.id) : undefined}
                          >
                            {entry.tag}
                          </sup>
                        </span>
                      )
                    })}
                  </td>
                )
              })}
            </tr>
          </tbody>
        </table>

        {/* 表下告警带：默认折叠 */}
        <div className={`rulebox${violations.length > 0 ? ' has' : ''}`}>
          <div
            className="rulebox-hd"
            style={{ cursor: 'pointer' }}
            onClick={() => setShowRules((v) => !v)}
          >
            <Icon d={ICON.warn} />
            规则校验
            <span className="rt">
              {violations.length === 0
                ? '本周排班符合全部规则'
                : `${ruleErrors} 条违反 · ${violations.length - ruleErrors} 条提醒（${showRules ? '点击收起' : '点击查看'}）`}
            </span>
          </div>
          {violations.length > 0 && showRules && (
            <ul className="rulelist">
              {violations.map((v, index) => (
                <li key={`${v.date}-${v.personId ?? ''}-${v.postId ?? ''}-${index}`} className={`vrow ${v.level}`}>
                  <span className="ic">
                    <Icon d={v.level === 'error' ? ICON.alarm : ICON.warn} size={11} />
                  </span>
                  <span className="tx">
                    <b>{v.title}</b>
                    <span>{v.rule}</span>
                    <span className="fx">建议：{v.fix}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="sub" style={{ padding: '4px 2px' }}>
          本周已手工调整 {adjustedDays} 天{archived ? ' · 已归档' : ''}
        </div>
      </main>

      {/* 「＋」选人面板 */}
      {picker && (
        <div
          className="picker"
          style={{
            position: 'fixed',
            right: 18,
            bottom: 18,
            zIndex: 60,
            background: 'var(--card)',
            border: '1px solid var(--line-2)',
            borderRadius: 10,
            boxShadow: '0 10px 30px rgba(0,0,0,.18)',
            padding: 12,
            maxWidth: 260,
            maxHeight: 320,
            overflow: 'auto',
          }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>
            加到「{picker.label}」（{shortDate(picker.date)}）
          </div>
          {pickerCandidates.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>没有其他人了。</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {pickerCandidates.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="pc picker-item"
                  data-person={c.id}
                  style={{ cursor: 'pointer' }}
                  onClick={() => {
                    addToRow(picker.date, picker.rowKey, c.id)
                    setPicker(null)
                  }}
                >
                  {c.name}
                  <span style={{ fontSize: 9.5, color: 'var(--ink-3)', marginLeft: 4 }}>{c.state}</span>
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="btn sm ghost"
            style={{ marginTop: 10 }}
            onClick={() => setPicker(null)}
          >
            取消
          </button>
        </div>
      )}
    </div>
  )
}
