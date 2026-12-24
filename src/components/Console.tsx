import { useMemo, useRef, useState } from 'react'
import type { Dispatch, SetStateAction, DragEvent } from 'react'
import type { AppData, LeaveRecord, Post } from '../types'
import { addDays, parseISO, weekdayLabel } from '../lib/date'
import { checkPersonPost, planRange } from '../lib/scheduler'
import type { DayPlan } from '../lib/scheduler'
import { checkRules } from '../lib/rules'
import { uid } from '../lib/store'
import { exportWeekImage } from '../lib/weekImage'
import { requestEditPermission } from '../lib/pastEdit'
import { buildTableRows } from '../lib/rowOrder'

interface Props {
  data: AppData
  weekStart: string
  setData: Dispatch<SetStateAction<AppData>>
  notify: (kind: 'ok' | 'err' | 'info', title: string, detail?: string) => void
  /** 归档本周：由 App 生成 xlsx 并保存 */
  onArchive: () => void
  archived: boolean
}

/** 槽位数组：人员 id 或 null（空位次） */
type Slots = (string | null)[]
type DaySlots = Record<string, Slots>

type DragSource =
  | { type: 'cell'; date: string; postId: string; slot: number }
  | { type: 'rest'; date: string }

interface DragState {
  personId: string
  source: DragSource
}

/** 表格行：多人岗位按真实 Excel 拆成一行一个位次 */
interface RowDef {
  post: Post
  /** null = 整岗一行（机动 / 512）；数字 = 该岗的第几个位次 */
  slot: number | null
  label: string
  counter: boolean
}

const ICON = {
  warn: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01',
  alarm:
    'M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z',
  undo: 'M3 7v6h6M3.5 13a9 9 0 1 0 2.1-6.4L3 9',
}

/** 周表休息行标签能切换的类型：调休 → 调休半天 → 休假 */
const CYCLE_LEAVE_TYPES: LeaveRecord['type'][] = ['调休', '补休', '调休半天', '年假']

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

/** Excel 里的固定行序：101、102/103、104/105、106、填表、107、拍照、512（基准见 lib/rowOrder） */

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

  const activeCount = data.people.filter((p) => p.active).length

  /** 行序 = 真实 Excel 第一列：101 → 102/103 → 104/105 → 106 → 填表 → 107 → 拍照 → 512 */
  const rows = useMemo<RowDef[]>(
    () => buildTableRows(data.posts).map((r) => ({ post: r.post, slot: r.slot, label: r.label, counter: r.counter })),
    [data.posts],
  )

  /* ------------------------------------------------------------ 槽位 */

  function slotsOf(date: string, postId: string, plan: DayPlan): Slots {
    const post = postById.get(postId)
    if (!post) return []
    const override = data.dayPlans[date]
    const isLeftover = post.flexMode === 'leftover'
    const cap = isLeftover
      ? (override?.[postId]?.length ?? Math.max((plan.byPost.get(postId) ?? []).length + 1, 1))
      : plan.slotCount.get(postId) ?? 0
    const base: Slots = override
      ? (override[postId] ?? []).slice(0, cap)
      : (plan.byPost.get(postId) ?? []).slice(0, cap)
    // 手工覆盖里若还留着当天已休假的人，渲染时过滤掉 ——
    // 否则他既显示在岗位上、又在休息行出现一次（幽灵名），
    // 表头「在岗 N」也会与可见姓名对不上。
    const onLeave = plan.onLeavePersonIds
    const arr: Slots = base.map((x) => (x && onLeave.includes(x) ? null : x))
    while (arr.length < cap) arr.push(null)
    // 机动岗（107）：与上一版一致 —— 人名按倒序显示，末尾留一个「＋」位
    if (isLeftover) {
      const names = arr.filter((x): x is string => !!x).reverse()
      const pads = arr.filter((x) => !x)
      return [...names, ...pads]
    }
    return arr
  }

  function materialize(date: string): DaySlots {
    const plan = plans.get(date)
    const out: DaySlots = {}
    for (const post of data.posts) {
      out[post.id] = slotsOf(date, post.id, plan!)
    }
    return out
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
    const key = `${target.getAttribute('data-drop')}:${target.getAttribute('data-date')}:${target.getAttribute('data-post') ?? ''}`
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

    if (kind === 'rest') {
      markRest(date, drag.personId)
      return
    }
    const postId = target.getAttribute('data-post') ?? ''
    const chip = (event.target as HTMLElement).closest('.pc[data-slot]') as HTMLElement | null
    const slot = chip ? Number(chip.getAttribute('data-slot')) : null
    dropToCell(date, postId, slot, drag)
  }

  function placeInto(
    day: DaySlots,
    date: string,
    postId: string,
    slot: number | null,
    personId: string,
  ): string | null {
    const arr = day[postId]
    if (!arr) return null

    for (const post of data.posts) {
      const a = day[post.id]
      const i = a.indexOf(personId)
      if (i >= 0) a[i] = null
    }

    let target = slot
    let displaced: string | null = null
    if (target == null || target < 0 || target >= arr.length) {
      const empty = arr.findIndex((x) => x === null)
      if (empty >= 0) {
        target = empty
      } else {
        const first = arr.findIndex((x) => x !== null)
        if (first < 0) {
          arr[0] = personId
          return null
        }
        displaced = arr[first]
        target = first
      }
    } else if (arr[target] !== null && arr[target] !== personId) {
      displaced = arr[target]
    }

    arr[target] = personId
    return displaced
  }

  /** 软校验：排班规则冲突时只提示、不拦截 */
  function softCheck(date: string, personId: string, postId: string): string | null {
    const check = checkPersonPost(data, personId, postId, date)
    if (check.ok) return null
    return `${check.text}　${check.rule}`
  }

  /** 撤销某人当天的单日休假（拖回岗位 = 上班），返回新的 leaves / ledger */
  function cancelDayLeave(personId: string, date: string): { leaves: LeaveRecord[]; ledger: AppData['ledger'] } {
    const removed = data.leaves.filter(
      (l) => l.personId === personId && l.start === date && l.end === date,
    )
    const removedLedgerIds = new Set(removed.map((l) => l.ledgerId).filter(Boolean))
    return {
      leaves: data.leaves.filter((l) => !removed.includes(l)),
      ledger: data.ledger.filter((e) => !removedLedgerIds.has(e.id)),
    }
  }

  function dropToCell(date: string, postId: string, slot: number | null, drag: DragState) {
    const source = drag.source
    if (
      source.type === 'cell' &&
      source.date === date &&
      source.postId === postId &&
      source.slot === slot
    ) {
      return
    }

    const targetPlan = plans.get(date)
    if (targetPlan && !targetPlan.working) {
      notify('err', `${shortDate(date)} 放假`, '先在表头把这一天改成「上班」')
      return
    }

    // 从休息行拖回 = 上班：撤销当天的单日休假（多天休假仍需先在统计页取消）
    let leaves = data.leaves
    let ledger = data.ledger
    if (source.type === 'rest') {
      const multiDay = data.leaves.some(
        (l) => l.personId === drag.personId && l.start <= date && l.end >= date && l.start !== l.end,
      )
      if (multiDay) {
        notify('err', `${personById.get(drag.personId)?.name ?? ''} 当天在多天休假中`, '先在「统计」页取消该休假')
        return
      }
      const next = cancelDayLeave(drag.personId, date)
      leaves = next.leaves
      ledger = next.ledger
    } else if (targetPlan && targetPlan.onLeavePersonIds.includes(drag.personId)) {
      const type = targetPlan.leaveTypeByPerson.get(drag.personId)
      notify('err', `${personById.get(drag.personId)?.name ?? ''} 当天${type ?? '休假'}`, '休假期间不排班')
      return
    }

    const warnings: string[] = []
    const own = softCheck(date, drag.personId, postId)
    if (own) warnings.push(own)

    const dayPlans = { ...data.dayPlans }
    const day = materialize(date)
    const displaced = placeInto(day, date, postId, slot, drag.personId)

    if (displaced && displaced !== drag.personId) {
      if (source.type === 'cell') {
        const other = softCheck(date, displaced, source.postId)
        if (other) warnings.push(other)
        const srcDay = source.date === date ? day : materialize(source.date)
        if (source.date !== date) {
          for (const post of data.posts) {
            const a = srcDay[post.id]
            const i = a.indexOf(drag.personId)
            if (i >= 0) a[i] = null
          }
        }
        const srcArr = srcDay[source.postId]
        if (srcArr) {
          const empty = srcArr.findIndex((x) => x === null)
          const at =
            source.slot >= 0 && source.slot < srcArr.length && srcArr[source.slot] === null
              ? source.slot
              : empty >= 0
                ? empty
                : 0
          srcArr[at] = displaced
        }
        if (source.date !== date) dayPlans[source.date] = srcDay
        notify(
          warnings.length > 0 ? 'err' : 'ok',
          `${personById.get(drag.personId)?.name ?? ''} 已调岗`,
          warnings.length > 0
            ? `违反规则：${warnings.join('　')}`
            : `${personById.get(displaced)?.name ?? ''} 换到「${postById.get(postId)?.name ?? ''}」的来源位次`,
        )
      } else {
        // 从休息行拖进已占用的格子：原占位者被挤下来，**不能凭空消失**。
        // 退回休息行（记一条当天调休），语义上就是「这个位子换人了，他今天休息」。
        const ledgerId = uid('ledger')
        leaves = [
          ...leaves,
          {
            id: uid('leave'),
            personId: displaced,
            type: '调休',
            start: date,
            end: date,
            ledgerId,
          },
        ]
        ledger = [
          ...ledger,
          { id: ledgerId, personId: displaced, date, days: -1, reason: '调休', source: 'leave', auto: true },
        ]
        notify(
          'info',
          `${personById.get(drag.personId)?.name ?? ''} 已调岗`,
          `${personById.get(displaced)?.name ?? ''} 退回休息行（当天调休）`,
        )
      }
    } else {
      notify(
        warnings.length > 0 ? 'err' : 'ok',
        `${personById.get(drag.personId)?.name ?? ''} 已安排到「${postById.get(postId)?.name ?? ''}」`,
        warnings.length > 0 ? `违反规则：${warnings.join('　')}` : shortDate(date),
      )
    }

    dayPlans[date] = day
    setData({ ...data, dayPlans, leaves, ledger })
  }

  /* ---------------------------------------------------- 点一下 = 调休 */

  /** 点一下在岗的人（或拖到休息行）= 当天调休：写一条单日休假 + 台账 −1 */
  function markRest(date: string, personId: string) {
    const plan = plans.get(date)
    if (!plan?.working) return
    if (plan.onLeavePersonIds.includes(personId)) return
    const name = personById.get(personId)?.name ?? ''
    const ledgerId = uid('ledger')
    const leave: LeaveRecord = {
      id: uid('leave'),
      personId,
      type: '调休',
      start: date,
      end: date,
      ledgerId,
    }
    // 同一天若已有手工覆盖，把这个人从各岗位槽位里剔除 ——
    // 否则他既在岗位上、又在休息行出现（幽灵名），且引擎已把他算作休假。
    const dayPlans = { ...data.dayPlans }
    const override = dayPlans[date]
    if (override) {
      const next: Record<string, (string | null)[]> = {}
      for (const [postId, slots] of Object.entries(override)) {
        next[postId] = slots.map((s) => (s === personId ? null : s))
      }
      dayPlans[date] = next
    }
    setData({
      ...data,
      dayPlans,
      leaves: [...data.leaves, leave],
      ledger: [
        ...data.ledger,
        { id: ledgerId, personId, date, days: -1, reason: '调休', source: 'leave', auto: true },
      ],
    })
    notify('info', `${name} ${shortDate(date)} 调休`, '点休息行的标签可改「休假」；拖回岗位 = 上班')
  }

  /**
   * 休息行标签：调休 → 调休半天 → 休假 → 调休 三态循环。
   *
   * 「调休半天」只影响统计与台账（按 0.5 天扣减），当天在表里仍然是整天不在岗。
   *
   * 两种情况不在周表里改型（改了会静默改掉整条记录）：
   * - 多天休假（start ≠ end）：周表只显示其中一天，改类型会整段生效
   * - 病假 / 事假 / 其他：不在「调休 / 调休半天 / 休假」三态里
   * 这两种都提示去「统计」页的休假登记里删除后重新登记。
   */
  function toggleLeaveType(date: string, personId: string) {
    const plan = plans.get(date)!
    const existing = data.leaves.find(
      (l) => l.personId === personId && l.start <= date && l.end >= date,
    )
    const name = personById.get(personId)?.name ?? ''

    if (existing && existing.start !== existing.end) {
      notify(
        'info',
        `${name} ${shortDate(date)} 属于多天休假`,
        `${existing.start} ~ ${existing.end} 整段生效，请到「统计」页的休假登记里删除后重新登记`,
      )
      return
    }

    if (existing && !CYCLE_LEAVE_TYPES.includes(existing.type)) {
      notify(
        'info',
        `${name} ${shortDate(date)} 是${existing.type}`,
        '周表只能切换「调休 / 调休半天 / 休假」，改类型请到「统计」页的休假登记里删除后重新登记',
      )
      return
    }

    // 当前态：有休假记录看记录，没有记录时工作日轮休日算调休，其余算休假
    const rawType = existing?.type
    const current: '调休' | '调休半天' | '年假' =
      rawType === '调休' || rawType === '补休'
        ? '调休'
        : rawType === '调休半天'
          ? '调休半天'
          : rawType
            ? '年假'
            : plan.restWeekdayPersonIds.includes(personId)
              ? '调休'
              : '年假'

    const order: Array<'调休' | '调休半天' | '年假'> = ['调休', '调休半天', '年假']
    const next = order[(order.indexOf(current) + 1) % order.length]

    if (!requestEditPermission([date])) return

    // 台账：调休扣 1 天，调休半天扣 0.5 天，休假不占额度
    let ledger = data.ledger
    if (existing) {
      // 旧数据可能拆成多条台账（跨天休假），一起清掉
      const ids = existing.ledgerIds?.length
        ? existing.ledgerIds
        : existing.ledgerId
          ? [existing.ledgerId]
          : []
      if (ids.length) ledger = ledger.filter((e) => !ids.includes(e.id))
    }
    let ledgerId: string | undefined
    if (next === '调休' || next === '调休半天') {
      ledgerId = uid('ledger')
      ledger = [
        ...ledger,
        {
          id: ledgerId,
          personId,
          date,
          days: next === '调休' ? -1 : -0.5,
          reason: next,
          source: 'leave' as const,
          auto: true,
        },
      ]
    }

    const leaves = existing
      ? data.leaves.map((l) =>
          l.id === existing.id
            ? { ...l, type: next, ledgerId, ledgerIds: ledgerId ? [ledgerId] : undefined }
            : l,
        )
      : [
          {
            id: uid('leave'),
            personId,
            type: next,
            start: date,
            end: date,
            ledgerId,
            ledgerIds: ledgerId ? [ledgerId] : undefined,
          } as LeaveRecord,
        ]

    setData({ ...data, leaves, ledger })
    notify(
      'info',
      `${personById.get(personId)?.name ?? ''} ${shortDate(date)} → ${next}`,
      next === '调休半天' ? '统计与台账按 0.5 天计算，当天仍整天不在岗' : '再点一下继续切换',
    )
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
   * 只清岗位安排：状态文字（元旦值班等）与休假登记是单独录的，
   * 一并抹掉会连带毁掉用户特意设的假日设置。
   */
  function resetWeek() {
    const dayPlans = { ...data.dayPlans }
    for (const date of dates) delete dayPlans[date]
    setData({ ...data, dayPlans })
    notify('info', '已清除本周手工调整', '岗位安排已恢复自动排班；状态文字与休假登记保留')
  }

  /** 休息行名单：{ id, 标签, 是否休假类 } */
  function restList(plan: DayPlan): Array<{ id: string; tag: string; kind: 'leave' | 'rest' | 'off' }> {
    if (!plan.working) {
      return data.people
        .filter((p) => p.active)
        .map((p) => ({ id: p.id, tag: '休', kind: 'off' as const }))
    }
    const out: Array<{ id: string; tag: string; kind: 'leave' | 'rest' | 'off' }> = []
    for (const id of plan.onLeavePersonIds) {
      const type = plan.leaveTypeByPerson.get(id)
      const isAdjust = type === '调休' || type === '调休半天' || type === '补休'
      out.push({
        id,
        tag: type === '调休半天' ? '调休半天' : isAdjust ? '调休' : type || '休假',
        kind: 'leave',
      })
    }
    for (const id of plan.resting) {
      if (plan.onLeavePersonIds.includes(id)) continue
      if (plan.restWeekdayPersonIds.includes(id)) {
        out.push({ id, tag: '调休', kind: 'rest' })
      } else {
        out.push({ id, tag: '休', kind: 'off' })
      }
    }
    return out
  }

  /* ---------------------------------------------------------- 渲染 */

  const violations = useMemo(() => checkRules(data, dates), [data, dates])
  const ruleErrors = violations.filter((v) => v.level === 'error').length
  const adjustedDays = dates.filter((date) => data.dayPlans[date]).length

  const leaderPlans = dates.map((date) => plans.get(date)!)
  const vacantLeaders = leaderPlans.filter((p) => p.working && p.leaderVacant)
  const counterLeaderName = data.people.find((p) => p.active && p.canLead && p.leaderScope === 'counter')?.name ?? ''

  /** 渲染一个岗位格子里的姓名 chip */
  function renderChip(date: string, postId: string, personId: string, slot: number, plan: DayPlan) {
    const person = personById.get(personId)
    if (!person) return null
    const isLeader = plan.leaderId === personId || plan.counterLeaderId === personId
    const note = [
      person.fixedPostId ? `固定${postById.get(person.fixedPostId)?.name ?? ''}` : '',
      person.teamId ? `${person.teamId}组` : '',
      person.pool === 'counter' ? '512 柜台' : '',
      '点一下 = 当天调休',
    ]
      .filter(Boolean)
      .join(' · ')
    return (
      <span
        key={`${postId}-${slot}`}
        className="pc"
        draggable
        data-slot={slot}
        title={note}
        onClick={() => markRest(date, personId)}
        onDragStart={(e) => onDragStart(e, personId, { type: 'cell', date, postId, slot })}
        onDragEnd={onDragEnd}
      >
        {person.name}
        {isLeader && <span className="st">★</span>}
      </span>
    )
  }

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
              title="清除本周的岗位手工调整（状态文字与休假登记保留）"
            >
              <Icon d={ICON.undo} />
              重置本周
            </button>
          </div>
        </div>

        <div className="leaderbar">
          <span className="lab">值班组长</span>
          {leaderPlans.filter((p) => p.working).length === 0 ? (
            <span className="rt">本周无工作日</span>
          ) : (
            <span className="row" style={{ gap: 10 }}>
              {leaderPlans
                .filter((p) => p.working)
                .map((p) => (
                  <span key={p.date} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <span style={{ color: 'var(--ink-3)' }}>{weekdayLabel(p.date)}</span>
                    {p.leaderId ? (
                      <>
                        <span className="n">{personById.get(p.leaderId)?.name}</span>
                        <span className="st">★</span>
                      </>
                    ) : (
                      <span className="bad">空缺</span>
                    )}
                  </span>
                ))}
              {vacantLeaders.length > 0 && (
                <span className="bad" title="当天没有在岗的组长，程序无法自动指派">
                  {vacantLeaders.length} 天无在岗组长
                </span>
              )}
            </span>
          )}
          <span className="rt">512 柜台组长 {counterLeaderName || '空缺'}</span>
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
              <tr key={`${row.post.id}-${row.slot ?? 'all'}`} className={row.counter ? 'row-counter' : undefined}>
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
                  const allSlots = slotsOf(date, row.post.id, plan)
                  // 拆位次的行：当天该位次不存在（如周六无此岗）则留空
                  const cells: Slots = row.slot === null ? allSlots : row.slot < allSlots.length ? [allSlots[row.slot]] : []
                  const cls = [
                    plan.type === 'duty' ? 'col-sat' : '',
                    overKey === `cell:${date}:${row.post.id}` ? 'over' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')
                  return (
                    <td
                      key={date}
                      className={`cell ${cls}`}
                      data-drop="cell"
                      data-date={date}
                      data-post={row.post.id}
                      onDragOver={onDragOver}
                      onDragLeave={onDragLeave}
                      onDrop={onDrop}
                    >
                      {cells.map((personId, i) => {
                        const slot = row.slot ?? i
                        if (!personId) {
                          return null
                        }
                        return renderChip(date, row.post.id, personId, slot, plan)
                      })}
                      {/* 空位统一排在姓名之后：「＋」表示还能再加人，「缺」表示按编制必须补人 */}
                      {cells
                        .map((personId, i) => ({ personId, slot: row.slot ?? i }))
                        .filter((item) => !item.personId)
                        .map((item) => (
                          <span key={`vac-${item.slot}`} className="pc vac" data-slot={item.slot}>
                            {row.post.capacity === 0 ? '＋' : '缺'}
                          </span>
                        ))}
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
                const rest = restList(plan)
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
                    {rest.map(({ id, tag, kind }) => {
                      const person = personById.get(id)
                      if (!person) return null
                      const clickable = plan.working && kind !== 'off'
                      // 病假 / 事假 / 其他不在周表的三态里，改型要去「统计」页 —— 标签也不给切换入口
                      const switchable =
                        clickable && (kind !== 'leave' || CYCLE_LEAVE_TYPES.includes(tag as LeaveRecord['type']))
                      return (
                        <span
                          key={id}
                          className={`pc rest-${kind}`}
                          draggable={plan.working}
                          onDragStart={(e) => onDragStart(e, id, { type: 'rest', date })}
                          onDragEnd={onDragEnd}
                        >
                          {person.name}
                          <sup
                            className={`leave-tag ${tag === '调休' || tag === '调休半天' ? 't-adjust' : tag === '休假' ? 't-leave' : 't-off'}`}
                            title={
                              switchable
                                ? `当前：${tag}，点一下切换：调休 → 调休半天 → 休假`
                                : clickable
                                  ? `当前：${tag}（周表只切换「调休 / 调休半天 / 休假」，改类型请到「统计」页的休假登记）`
                                  : `当前：${tag}`
                            }
                            onClick={switchable ? () => toggleLeaveType(date, id) : undefined}
                          >
                            {tag === '调休半天' ? '调半' : tag}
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
    </div>
  )
}
