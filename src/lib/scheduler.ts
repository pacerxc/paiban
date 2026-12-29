import type { AppData, LeaveRecord, Person, Post, TeamId } from '../types'
import { diffDays, parseISO, startOfWeek, weekIndexOf } from './date'
import { holidayState } from './holidays'
import { buildTableRows } from './rowOrder'

/** 当天排班类型 */
export type PlanType =
  /** 周一至周五常规工作日 */
  | 'weekday'
  /** 周六 / 法定调休上班日：按 A、B 值班组整组上岗 */
  | 'duty'
  /** 放假 / 周日公休 */
  | 'off'

export interface DayStateInfo {
  working: boolean
  /** 是否由节假日或手动设置覆盖 */
  overridden: boolean
  /** 当天排班类型 */
  type: PlanType
}

export interface DayPlan {
  date: string
  weekday: number
  working: boolean
  overridden: boolean
  /** 当天排班类型 */
  type: PlanType
  /** personId -> 当天岗位，null 表示不在岗 */
  byPerson: Map<string, string | null>
  /** 岗位 -> 当天的人（按位次顺序） */
  byPost: Map<string, string[]>
  /**
   * 行键 -> 该行的人（行内人数不限，顺序即显示顺序）。
   *
   * 行键与 lib/rowOrder 的 `buildTableRows` 一致（如 `post_2#0` = 受理岗第 1 位次）。
   */
  byRow: Map<string, string[]>
  /** 当天既没排班也没休假的人（没排上岗位） */
  resting: string[]
  /** 当天休假的人（personId） */
  onLeavePersonIds: string[]
  /** 当天是本人「每周固定轮休日」的人（personId） */
  restWeekdayPersonIds: string[]
  /** 当天休假的人 -> 休假类型 */
  leaveTypeByPerson: Map<string, LeaveRecord['type']>
  /** 每个岗位还差几个人（按当天实际位次数计算） */
  vacant: Map<string, number>
  /** 每个岗位当天的实际位次数（浮动岗按当天人数算） */
  slotCount: Map<string, number>
  /** 每天总位次（不含独立岗 512） */
  capacity: number
  /** 当天在岗人数（不含独立岗 512） */
  onDuty: number
  /**
   * 当天核心位次实到人数（不含 512，也不含机动岗与边境证）。
   *
   * 「每日最少在岗 8 人」说的就是这 8 个核心位次（复印1 受理2 校对2 扫描1 填表1 拍照1）；
   * 机动岗是顶缺用的浮动岗，边境证是机动有余力时兼做的，把它算进基数会让缺岗永远看不出来，
   * 所以单独统计。
   */
  coreOnDuty: number
  /** 当天核心位次总数（机动岗、边境证与 512 都不计） */
  coreCapacity: number
  /** 当天值班组长（大厅，不在岗时为 null） */
  leaderId: string | null
  /** 512 柜台组长（不在岗时为 null） */
  counterLeaderId: string | null
  /** 组长位次是否空缺（组长当天不在岗） */
  leaderVacant: boolean
  /** 当天值班组（周六/假日值班的班组） */
  dutyTeamId: TeamId | null
  /** 当天是否使用了手工覆盖 */
  overriddenPlan: boolean
}

/* ------------------------------------------------------------------ *
 * 休假索引（避免每次线性扫全表）
 * ------------------------------------------------------------------ */

const leaveIndexCache = new WeakMap<object, Map<string, LeaveRecord[]>>()

function leaveIndex(data: AppData): Map<string, LeaveRecord[]> {
  let index = leaveIndexCache.get(data.leaves as unknown as object)
  if (!index) {
    index = new Map()
    for (const leave of data.leaves) {
      const list = index.get(leave.personId) ?? []
      list.push(leave)
      index.set(leave.personId, list)
    }
    leaveIndexCache.set(data.leaves as unknown as object, index)
  }
  return index
}

export function isOnLeave(data: AppData, personId: string, date: string): boolean {
  const list = leaveIndex(data).get(personId)
  if (!list || list.length === 0) return false
  for (const leave of list) {
    if (leave.date === date) return true
  }
  return false
}

export function leaveOf(data: AppData, personId: string, date: string): LeaveRecord | undefined {
  const list = leaveIndex(data).get(personId)
  if (!list) return undefined
  for (const leave of list) {
    if (leave.date === date) return leave
  }
  return undefined
}

/** 某人某月的休假记录 */
export function leavesInMonth(data: AppData, month: string): LeaveRecord[] {
  return data.leaves.filter((l) => l.date.slice(0, 7) === month)
}

/* ------------------------------------------------------------------ *
 * 单日状态
 * ------------------------------------------------------------------ */

export function dayState(data: AppData, date: string): DayStateInfo {
  const override = data.days[date]
  if (override === 'off') return { working: false, overridden: true, type: 'off' }
  if (override === 'work') {
    // 手动改为上班：工作日按轮转环；周末 / 节假日改上班的按 A/B 值班组
    const holiday = holidayState(date)
    const day = parseISO(date).getDay()
    const duty = day === 0 || day === 6 || holiday !== null
    return { working: true, overridden: true, type: duty ? 'duty' : 'weekday' }
  }
  const holiday = holidayState(date)
  if (holiday === 'off') return { working: false, overridden: true, type: 'off' }
  if (holiday === 'work') return { working: true, overridden: true, type: 'duty' }
  const weekday = parseISO(date).getDay()
  if (weekday === 0) return { working: false, overridden: false, type: 'off' }
  if (weekday === 6) return { working: true, overridden: false, type: 'duty' }
  return { working: true, overridden: false, type: 'weekday' }
}

/** 该岗位当天的编制（浮动岗返回上限值，实际位次数看 plan.slotCount） */
export function capacityOf(post: Post, date: string, data?: AppData): number {
  const type = data ? dayState(data, date).type : parseISO(date).getDay() === 6 ? 'duty' : 'weekday'
  if (type === 'off') return 0
  return type === 'duty' ? post.saturdayCapacity : post.capacity
}

/* ------------------------------------------------------------------ *
 * 岗位与人员分组
 * ------------------------------------------------------------------ */

/** 独立岗（512 柜台）—— 不计入大厅在岗人数 */
export function separatePosts(data: AppData): Post[] {
  return data.posts.filter((p) => p.separate)
}

/** 大厅岗位（参与在岗人数统计） */
export function hallPosts(data: AppData): Post[] {
  return data.posts.filter((p) => !p.separate)
}

/** 有固定岗人员的岗位 id 集合 */
function fixedPostIds(data: AppData): Set<string> {
  const ids = new Set<string>()
  for (const person of data.people) {
    if (person.active && person.fixedPostId) ids.add(person.fixedPostId)
  }
  return ids
}

/* ------------------------------------------------------------------ *
 * 平日轮转环
 * ------------------------------------------------------------------ */

/**
 * 轮转环的位次表：按岗位顺序展开，每个岗位占 capacity 个位次。
 *
 * 真实班表的位次链是 101 → 102 → 103 → 104 → 105 → 106 → 填表，
 * 正好是「一号台1 受理2 校对2 扫描1 填表1」展开来的 7 个位次。
 */
export function ringSlots(data: AppData): string[] {
  const slots: string[] = []
  for (const post of data.posts) {
    if (!post.ringSlot) continue
    for (let i = 0; i < post.capacity; i++) slots.push(post.id)
  }
  return slots
}

/** 某一周的环状态 */
export interface RingSnapshot {
  /** 环成员，顺序即位次顺序（members[0] 站 101 位，members[6] 站填表位） */
  members: string[]
  /** 机动/候补池，顺序即顶岗优先级 */
  standby: string[]
}

/** 环推进：整体右移一位 —— 机动池队首补进 101 位，填表位的人离环回到池尾 */
function advanceRing(members: string[], standby: string[]): void {
  if (members.length === 0) return
  const out = members.pop()!
  if (standby.length > 0) members.unshift(standby.shift()!)
  standby.push(out)
}

/** 环回退：advanceRing 的逆操作 */
function rewindRing(members: string[], standby: string[]): void {
  if (members.length === 0) return
  const head = members.shift()!
  const tail = standby.pop()
  if (tail !== undefined) members.push(tail)
  standby.unshift(head)
}

const ringCache = new WeakMap<object, Map<number, RingSnapshot>>()

/**
 * 某一日期所在周的环状态。
 *
 * 以 AppData.ring.anchorDate 为基准按周推进：锚点之后的每一周，
 * 7 个位次整体右移一位，101 位由机动池队首补入，填表位的人离环回到池尾。
 */
export function ringAt(data: AppData, date: string): RingSnapshot {
  const anchor = data.ring?.anchorDate ?? data.settings.startDate
  const steps = weekIndexOf(anchor, date)
  let cache = ringCache.get(data)
  if (!cache) {
    cache = new Map()
    ringCache.set(data, cache)
  }
  const hit = cache.get(steps)
  if (hit) return hit

  const members = [...(data.ring?.members ?? [])]
  const standby = [...(data.ring?.standby ?? [])]
  if (steps >= 0) {
    for (let i = 0; i < steps; i++) advanceRing(members, standby)
  } else {
    for (let i = 0; i < -steps; i++) rewindRing(members, standby)
  }
  const snapshot: RingSnapshot = { members, standby }
  cache.set(steps, snapshot)
  return snapshot
}

/** 环成员（按位次顺序） */
export function ringMembers(data: AppData): Person[] {
  const ids = data.ring?.members ?? []
  return ids.map((id) => data.people.find((p) => p.id === id)).filter((p): p is Person => !!p)
}

/** 机动/候补池（按顶岗优先级） */
export function ringStandby(data: AppData): Person[] {
  const ids = data.ring?.standby ?? []
  return ids.map((id) => data.people.find((p) => p.id === id)).filter((p): p is Person => !!p)
}

/** 浮动岗（机动）：位次取剩余可用人数 */
function leftoverPost(data: AppData): Post | undefined {
  return hallPosts(data).find((p) => p.flexMode === 'leftover')
}

/* ------------------------------------------------------------------ *
 * 值班班组
 * ------------------------------------------------------------------ */

/** 当天值班的班组：按周隔周交替（A / B / A / B…） */
export function dutyTeamOf(data: AppData, date: string): TeamId {
  const weekIndex = Math.floor(weekIndexOf(data.settings.startDate, date))
  const first = data.settings.firstTeam === 'B' ? 'B' : 'A'
  return weekIndex % 2 === 0 ? first : first === 'A' ? 'B' : 'A'
}

/** 班组成员（按组内顺序） */
export function teamMembers(data: AppData, teamId: TeamId): Person[] {
  const team = data.teams.find((t) => t.id === teamId)
  if (!team) return []
  const list: Person[] = []
  for (const personId of team.memberIds) {
    const person = data.people.find((p) => p.id === personId)
    if (person) list.push(person)
  }
  return list
}

/**
 * B 组值班时从 A 组借的那个人。
 *
 * 借人顺序 = A 组名单顺序，一人一次轮借，循环。
 * 计数器 = startDate 起累计的 B 组值班日序号（周六与法定调休上班日都算）。
 */
export function borrowedFrom(data: AppData, date: string): Person | null {
  if (dutyTeamOf(data, date) !== 'B') return null
  const aMembers = teamMembers(data, 'A')
  if (aMembers.length === 0) return null

  const borrowIndex = countDutyDaysBefore(data, date)
  return aMembers[borrowIndex % aMembers.length] ?? null
}

/** startDate 起、到 date 之前（不含）的 B 组值班日数量 */
function countDutyDaysBefore(data: AppData, date: string): number {
  const start = data.settings.startDate
  let count = 0
  // 以周为单位推进，避免逐日调用 planType 带来的开销
  const startWeek = startOfWeek(start)
  let cursor = startWeek
  let guard = 0
  while (cursor < date && guard < 2000) {
    for (let i = 0; i < 7; i++) {
      const d = addDaysLocal(cursor, i)
      if (d >= date) break
      if (d < start) continue
      if (dayState(data, d).type !== 'duty') continue
      const team = dutyTeamOf(data, d)
      if (team === 'B') count++
    }
    cursor = addDaysLocal(cursor, 7)
    guard++
  }
  return count
}

function addDaysLocal(date: string, days: number): string {
  const d = parseISO(date)
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/* ------------------------------------------------------------------ *
 * 排班
 * ------------------------------------------------------------------ */

interface Ctx {
  active: Person[]
  /** 当天登记了休息的人 */
  leaveSet: Set<string>
  /** 自动排班时不上岗的人 = 休假 + 每周固定轮休（手工覆盖时可以被拖进岗位覆盖） */
  offSet: Set<string>
  /** 当天是本人「每周固定轮休日」的人 */
  restWeekdaySet: Set<string>
  onLeavePersonIds: string[]
  byPerson: Map<string, string | null>
  /** 岗位位次：postId -> 已占用的人员 */
  slotOwner: Map<string, string[]>
}

/** 休息行上的状态标签：三种休息状态 + 「休」（没排上岗位） */
export type RestTag = LeaveRecord['type'] | '休'

/** 休息行的一行 */
export interface RestRowEntry {
  id: string
  tag: RestTag
  /** leave = 登记了休息；rest = 固定轮休日；off = 没排上岗位 */
  kind: 'leave' | 'rest' | 'off'
}

/**
 * 当天轮休的人：固定轮休日落在这一工作日的人。
 *
 * 周六值班与周日公休不排轮休 —— 值班日是整组上岗，轮休只作用于周一至周五。
 */
export function restWeekdayIds(data: AppData, date: string): Set<string> {
  const day = parseISO(date).getDay()
  if (day === 0 || day === 6) return new Set()
  const index = (day + 6) % 7 // 周一 = 0
  const set = new Set<string>()
  for (const person of data.people) {
    if (!person.active) continue
    if (person.restWeekday === null || person.restWeekday === undefined) continue
    if (person.restWeekday === index) set.add(person.id)
  }
  return set
}

/** 把某人放进某个岗位的第一个空位；limit <= 0 表示不限人数 */
function place(ctx: Ctx, personId: string, postId: string, limit: number): boolean {
  const owners = ctx.slotOwner.get(postId) ?? []
  if (limit > 0 && owners.length >= limit) return false
  owners.push(personId)
  ctx.slotOwner.set(postId, owners)
  ctx.byPerson.set(personId, postId)
  return true
}

/**
 * 自动排班结果 -> 行袋子。
 *
 * 行与行的关系见 lib/rowOrder：
 * - 拆成多位的岗位（102/103、104/105）→ 每个位次一行，各拿数组里对应位置的人
 * - 整岗一行（107 机动 / 512 柜台）→ 整条数组搬过去
 *
 * 机动岗（leftover）的人名倒序进桶 —— 倒序只在这里做一次，
 * 周表、归档 xlsx、导出图三处都直接读这份顺序，手工改过也不会被反转回去。
 */
function rowsFromOwners(
  rows: ReturnType<typeof buildTableRows>,
  slotOwner: Map<string, string[]>,
): Map<string, string[]> {
  const byRow = new Map<string, string[]>()
  for (const row of rows) {
    const owners = slotOwner.get(row.post.id) ?? []
    if (row.slot === null) {
      byRow.set(row.key, row.post.flexMode === 'leftover' ? [...owners].reverse() : [...owners])
    } else {
      const id = owners[row.slot]
      byRow.set(row.key, id ? [id] : [])
    }
  }
  return byRow
}

/** 生成某一天的排班（含手工覆盖与休假） */
export function planDay(data: AppData, date: string): DayPlan {
  const weekday = parseISO(date).getDay()
  const state = dayState(data, date)
  const active = data.people.filter((p) => p.active)
  const rows = buildTableRows(data.posts)

  // 登记了休息的人（自动排班时不上岗；手工拖拽可以覆盖）
  const leaveSet = new Set<string>()
  for (const person of active) {
    const leave = leaveOf(data, person.id, date)
    if (!leave) continue
    leaveSet.add(person.id)
  }

  // 固定轮休日：默认值，可被手工拖拽覆盖
  const restWeekdaySet = state.working ? restWeekdayIds(data, date) : new Set<string>()
  const offSet = new Set<string>([...leaveSet, ...restWeekdaySet])

  const ctx: Ctx = {
    active,
    leaveSet,
    offSet,
    restWeekdaySet,
    onLeavePersonIds: [],
    byPerson: new Map<string, string | null>(),
    slotOwner: new Map<string, string[]>(),
  }
  for (const person of active) ctx.byPerson.set(person.id, null)

  let dutyTeamId: TeamId | null = null

  if (state.working) {
    if (state.type === 'duty') {
      dutyTeamId = dutyTeamOf(data, date)
      planDutyDay(data, date, ctx)
    } else {
      planWeekday(data, date, ctx)
    }
  }

  // 手工覆盖：整日替换该日的安排（行键 -> 该行的人，行内人数不限）
  const override = data.dayPlans[date]
  let overriddenPlan = false
  let byRow = rowsFromOwners(rows, ctx.slotOwner)

  if (override && state.working) {
    overriddenPlan = true
    byRow = new Map<string, string[]>()
    for (const row of rows) {
      byRow.set(row.key, [...(override[row.key] ?? [])])
    }
  }

  // 行袋子 -> 人与岗位：一人一天只上一个岗位（重复出现的后出现的忽略）
  const assigned = new Set<string>()
  const cleanRows = new Map<string, string[]>()
  for (const row of rows) {
    const list: string[] = []
    for (const personId of byRow.get(row.key) ?? []) {
      if (assigned.has(personId)) continue
      assigned.add(personId)
      list.push(personId)
    }
    cleanRows.set(row.key, list)
  }

  const byPerson = new Map<string, string | null>()
  for (const person of active) byPerson.set(person.id, null)
  const byPost = new Map<string, string[]>()
  for (const post of data.posts) byPost.set(post.id, [])
  for (const row of rows) {
    const list = cleanRows.get(row.key) ?? []
    for (const personId of list) byPerson.set(personId, row.post.id)
    byPost.get(row.post.id)!.push(...list)
  }

  // 休息状态：登记了休息、且当天没被排上岗位的人
  // （被拖进岗位 = 上班，此时不再算休息）
  const onLeavePersonIds: string[] = []
  const leaveTypeByPerson = new Map<string, LeaveRecord['type']>()
  for (const person of active) {
    if (byPerson.get(person.id)) continue
    const leave = leaveOf(data, person.id, date)
    if (!leave) continue
    onLeavePersonIds.push(person.id)
    leaveTypeByPerson.set(person.id, leave.type)
  }

  const leaderId = resolveLeader(data, date, byPerson)
  const counterLeaderId = resolveCounterLeader(data, byPerson)
  const leaderVacant = leaderId === null && state.working

  return buildPlan({
    data,
    date,
    weekday,
    state,
    rows,
    cleanRows,
    byPerson,
    byPost,
    onLeavePersonIds,
    leaveTypeByPerson,
    restWeekdaySet,
    leaderId,
    counterLeaderId,
    leaderVacant,
    overriddenPlan,
    dutyTeamId,
  })
}

/* ------------------------------------------------------------------ *
 * 工作日：固定岗 + 轮转环 + 机动顶岗
 * ------------------------------------------------------------------ */

function planWeekday(data: AppData, date: string, ctx: Ctx): void {
  const onDuty = ctx.active.filter((p) => !ctx.offSet.has(p.id))

  // 1) 512 柜台：柜台常驻人员全部在 512（独立岗，不计入大厅在岗）
  const counterPost = separatePosts(data)[0]
  if (counterPost) {
    for (const person of onDuty) {
      if (person.pool !== 'counter') continue
      place(ctx, person.id, counterPost.id, counterPost.capacity)
    }
  }

  // 2) 固定岗：真实班表里只有「拍照」是固定岗，缺人时由机动顶上
  //    轮转位次（一号台/受理/校对/扫描/填表）一律由轮转环决定，
  //    把人指到这些位次当固定岗会跟环抢人，直接忽略。
  const fixedPosts = fixedPostIds(data)
  const fixedSlots: string[] = []
  for (const post of data.posts) {
    if (post.separate || post.ringSlot) continue
    if (!fixedPosts.has(post.id)) continue
    for (let i = 0; i < post.capacity; i++) fixedSlots.push(post.id)
  }
  for (const person of onDuty) {
    if (!person.fixedPostId) continue
    const post = data.posts.find((p) => p.id === person.fixedPostId)
    if (!post) continue
    if (post.ringSlot) continue
    place(ctx, person.id, post.id, post.capacity)
  }

  // 3) 环成员按位次落位：members[0] 站 101 位，members[6] 站填表位
  const slots = ringSlots(data)
  const { members, standby } = ringAt(data, date)
  const slotOwner = new Array<string | null>(slots.length).fill(null)
  // 环里没落到位的人（位次被别人占了、或环比位次多）退回机动池顶岗
  const displaced: string[] = []
  members.forEach((personId, i) => {
    if (!personId) return
    if (ctx.offSet.has(personId)) return
    if (ctx.byPerson.get(personId)) return
    if (i >= slots.length) {
      displaced.push(personId)
      return
    }
    const postId = slots[i]
    const post = data.posts.find((p) => p.id === postId)
    const owners = ctx.slotOwner.get(postId) ?? []
    if (post && owners.length >= post.capacity) {
      displaced.push(personId)
      return
    }
    slotOwner[i] = personId
  })

  // 4) 机动池：顶岗优先级 = 环内落不了位的人 → 机动池顺序 → 环外的大厅主班人员
  const ringIds = new Set(members)
  const pool: string[] = []
  for (const id of displaced) {
    if (ctx.offSet.has(id)) continue
    if (ctx.byPerson.get(id)) continue
    if (pool.includes(id)) continue
    pool.push(id)
  }
  for (const id of standby) {
    if (ringIds.has(id)) continue
    pool.push(id)
  }
  for (const person of onDuty) {
    if (person.pool !== 'main') continue
    if (ringIds.has(person.id) || pool.includes(person.id)) continue
    if (ctx.byPerson.get(person.id)) continue
    pool.push(person.id)
  }

  // 5) 顶岗：环位次的空位在前，固定岗缺岗在后，机动池按顺序出人
  const vacancies: Array<{ postId: string; index: number }> = []
  for (let i = 0; i < slotOwner.length; i++) {
    if (!slotOwner[i]) vacancies.push({ postId: slots[i], index: i })
  }
  for (const postId of fixedSlots) {
    const owners = ctx.slotOwner.get(postId) ?? []
    const need = fixedSlots.filter((x) => x === postId).length
    for (let k = owners.length; k < need; k++) vacancies.push({ postId, index: -1 })
  }

  let cursor = 0
  const takePool = (): string | null => {
    while (cursor < pool.length) {
      const id = pool[cursor++]
      if (ctx.offSet.has(id)) continue
      if (ctx.byPerson.get(id)) continue
      return id
    }
    return null
  }

  for (const vac of vacancies) {
    const personId = takePool()
    if (!personId) break
    if (vac.index >= 0) {
      slotOwner[vac.index] = personId
    } else {
      const owners = ctx.slotOwner.get(vac.postId) ?? []
      owners.push(personId)
      ctx.slotOwner.set(vac.postId, owners)
      ctx.byPerson.set(personId, vac.postId)
    }
  }

  // 写回环位次：每个岗位按位次顺序排列（102 排在 103 前面）
  for (const post of data.posts) {
    if (!post.ringSlot) continue
    const owners: string[] = []
    slots.forEach((postId, i) => {
      if (postId !== post.id) return
      const owner = slotOwner[i]
      if (!owner) return
      owners.push(owner)
      ctx.byPerson.set(owner, post.id)
    })
    ctx.slotOwner.set(post.id, owners)
  }

  // 6) 107 机动：池里剩下的人全部进机动岗（算上班，不再有「轮空」）
  const floatPost = leftoverPost(data)
  if (floatPost) {
    for (const id of pool) {
      if (ctx.offSet.has(id)) continue
      if (ctx.byPerson.get(id)) continue
      place(ctx, id, floatPost.id, Number.MAX_SAFE_INTEGER)
    }
  }
}

/* ------------------------------------------------------------------ *
 * 周六 / 法定调休上班日：值班组整组上岗
 * ------------------------------------------------------------------ */

/**
 * 周六的 8 个核心位次：按岗位顺序展开 saturdayCapacity。
 *
 * 真实班表的周六编制与工作日一致 —— 复印1 受理2 校对2 扫描1 填表1 拍照1，
 * 不设机动、不设边境证、不开 512 柜台。
 */
function dutySlotList(data: AppData): string[] {
  const slots: string[] = []
  for (const post of data.posts) {
    if (post.separate || post.optional || post.flexMode === 'leftover') continue
    for (let i = 0; i < post.saturdayCapacity; i++) slots.push(post.id)
  }
  return slots
}

function planDutyDay(data: AppData, date: string, ctx: Ctx): void {
  const teamId = dutyTeamOf(data, date)
  const members = teamMembers(data, teamId)
  const onDuty = members.filter((p) => p.active && !ctx.leaveSet.has(p.id))

  // B 组少一人，向 A 组借一个
  const order: Person[] = [...onDuty]
  const borrowed = borrowedFrom(data, date)
  if (
    borrowed &&
    !ctx.leaveSet.has(borrowed.id) &&
    borrowed.active &&
    !order.some((p) => p.id === borrowed.id)
  ) {
    order.push(borrowed)
  }

  const dutySlots = dutySlotList(data)
  const slotOwner = new Array<string | null>(dutySlots.length).fill(null)

  // 1) 固定岗优先（拍照）
  for (const person of order) {
    if (!person.fixedPostId) continue
    const index = dutySlots.findIndex((postId, i) => postId === person.fixedPostId && !slotOwner[i])
    if (index < 0) continue
    slotOwner[index] = person.id
  }

  // 2) 其余人员按组内顺序填剩下的位次
  for (const person of order) {
    if (slotOwner.includes(person.id)) continue
    const index = slotOwner.findIndex((owner) => !owner)
    if (index < 0) break
    slotOwner[index] = person.id
  }

  // 3) 写回位次
  dutySlots.forEach((postId, i) => {
    const owner = slotOwner[i]
    if (!owner) return
    const owners = ctx.slotOwner.get(postId) ?? []
    owners.push(owner)
    ctx.slotOwner.set(postId, owners)
    ctx.byPerson.set(owner, postId)
  })
}

/* ------------------------------------------------------------------ *
 * 值班组长
 * ------------------------------------------------------------------ */

/** 大厅组长池：可以担任大厅值班组长的人（按 leaderOrder 轮值） */
export function leaderPool(data: AppData): Person[] {
  return data.people
    .filter((p) => p.active && p.canLead && p.leaderScope !== 'counter')
    .sort((a, b) => (a.leaderOrder ?? a.order) - (b.leaderOrder ?? b.order))
}

/** 512 柜台组长池 */
export function counterLeaderPool(data: AppData): Person[] {
  return data.people
    .filter((p) => p.active && p.canLead && p.leaderScope === 'counter')
    .sort((a, b) => (a.leaderOrder ?? a.order) - (b.leaderOrder ?? b.order))
}

/**
 * 当天大厅值班组长：
 * 1. 优先取手工指定（dayLeaders）
 * 2. 否则按组长候选顺序「一周一人」—— 按周轮值，跳过当天不在岗的人，
 *    也就是本人休假时由下一位在岗的组长代班（对应真实班表的「某天他人代班」）
 * 3. 若当天没有任何在岗组长则返回 null（触发「组长位次空缺」告警）
 */
export function resolveLeader(
  data: AppData,
  date: string,
  byPerson: Map<string, string | null>,
): string | null {
  const pool = leaderPool(data)
  if (pool.length === 0) return null

  const manual = data.dayLeaders[date]
  if (manual && byPerson.has(manual)) return byPerson.get(manual) ? manual : null

  const phase = leaderWeekPhase(data, date)
  for (let i = 0; i < pool.length; i++) {
    const candidate = pool[(phase + i) % pool.length]
    if (byPerson.get(candidate.id)) return candidate.id
  }
  return null
}

/** 512 柜台组长：当天在岗的柜台组长 */
export function resolveCounterLeader(
  data: AppData,
  byPerson: Map<string, string | null>,
): string | null {
  const pool = counterLeaderPool(data)
  for (const person of pool) {
    if (byPerson.get(person.id)) return person.id
  }
  return null
}

/** 组长轮值相位：按周推进，一周一人（王玉花 → 杨娟 → 汪甜 循环） */
function leaderWeekPhase(data: AppData, date: string): number {
  const pool = leaderPool(data)
  if (pool.length === 0) return 0
  const weekIndex = Math.floor(weekIndexOf(data.settings.startDate, date))
  return ((weekIndex % pool.length) + pool.length) % pool.length
}

interface BuildArgs {
  data: AppData
  date: string
  weekday: number
  state: DayStateInfo
  rows: ReturnType<typeof buildTableRows>
  /** 行键 -> 该行的人（一人一天只上一个岗位） */
  cleanRows: Map<string, string[]>
  byPerson: Map<string, string | null>
  byPost: Map<string, string[]>
  onLeavePersonIds: string[]
  leaveTypeByPerson: Map<string, LeaveRecord['type']>
  restWeekdaySet: Set<string>
  leaderId: string | null
  counterLeaderId: string | null
  leaderVacant: boolean
  overriddenPlan: boolean
  dutyTeamId: TeamId | null
}

function buildPlan(args: BuildArgs): DayPlan {
  const { data, date, state, rows, cleanRows, byPerson, byPost } = args

  // 每行的编制：拆成多位的岗位每行 1 人；整岗一行用岗位编制（0 = 不限）
  const rowCapacity = new Map<string, number>()
  for (const row of rows) {
    const nominal = capacityOf(row.post, date, data)
    // 整岗一行的浮动岗按当天实际人数，其余按编制
    if (row.slot === null && row.post.flexMode) {
      rowCapacity.set(row.key, cleanRows.get(row.key)?.length ?? 0)
    } else {
      rowCapacity.set(row.key, row.capacity === 0 ? nominal : row.capacity)
    }
  }

  // 每行的空缺：编制减实际（只在编制有限时算）
  const vacant = new Map<string, number>()
  for (const row of rows) {
    const count = cleanRows.get(row.key)?.length ?? 0
    const cap = rowCapacity.get(row.key) ?? 0
    vacant.set(row.key, state.working && cap > 0 ? Math.max(0, cap - count) : 0)
  }

  // 岗位位次数（保留给人数统计）：固定岗用编制，浮动岗按当天实际人数
  const slotCount = new Map<string, number>()
  for (const post of data.posts) {
    const nominal = capacityOf(post, date, data)
    if (post.flexMode) {
      slotCount.set(post.id, byPost.get(post.id)?.length ?? 0)
    } else {
      slotCount.set(post.id, nominal)
    }
  }

  // 没排上岗位的人：不在岗、也没登记休息
  const resting = data.people
    .filter((p) => p.active && !byPerson.get(p.id) && !args.onLeavePersonIds.includes(p.id))
    .map((p) => p.id)

  let onDuty = 0
  let capacity = 0
  let coreOnDuty = 0
  let coreCapacity = 0
  for (const row of rows) {
    const post = row.post
    if (post.separate) continue
    const count = cleanRows.get(row.key)?.length ?? 0
    capacity += count
    // 核心位次 = 8 个大厅固定编制位次；机动岗与边境证都不计入基数
    if (post.flexMode !== 'leftover' && !post.optional) {
      coreCapacity += 1
      if (count > 0) coreOnDuty += 1
    }
  }
  for (const person of data.people) {
    if (!person.active) continue
    const postId = byPerson.get(person.id)
    if (!postId) continue
    const post = data.posts.find((p) => p.id === postId)
    if (post?.separate) continue
    onDuty++
  }

  return {
    date,
    weekday: args.weekday,
    working: state.working,
    overridden: state.overridden,
    type: state.type,
    byPerson,
    byPost,
    byRow: cleanRows,
    resting,
    onLeavePersonIds: args.onLeavePersonIds,
    restWeekdayPersonIds: [...args.restWeekdaySet],
    leaveTypeByPerson: args.leaveTypeByPerson,
    vacant,
    slotCount,
    capacity,
    onDuty,
    coreOnDuty,
    coreCapacity,
    leaderId: args.leaderId,
    counterLeaderId: args.counterLeaderId,
    leaderVacant: args.leaderVacant,
    dutyTeamId: args.dutyTeamId,
    overriddenPlan: args.overriddenPlan,
  }
}

/**
 * 休息行名单：每个人一个标签。
 *
 * - leave：登记了休息的人 → 标签是他的休息类型（调休 / 调半 / 休假）
 * - rest：固定轮休日的人 → 标签「调休」
 * - off：没排上岗位的人 → 标签「休」（不是一种休息状态，不纳入统计）
 *
 * 工作日不会出现 off —— 机动岗 107 把所有人吸收了。
 */
export function restRowOf(data: AppData, plan: DayPlan): RestRowEntry[] {
  const out: RestRowEntry[] = []
  if (!plan.working) {
    return data.people
      .filter((p) => p.active)
      .map((p) => ({ id: p.id, tag: '休' as RestTag, kind: 'off' as const }))
  }
  for (const id of plan.onLeavePersonIds) {
    out.push({ id, tag: plan.leaveTypeByPerson.get(id) ?? '休假', kind: 'leave' })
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

/* ------------------------------------------------------------------ *
 * 校验
 * ------------------------------------------------------------------ */

export interface CheckResult {
  ok: boolean
  text?: string
  rule?: string
}

const OK: CheckResult = { ok: true }

function fail(text: string, rule: string): CheckResult {
  return { ok: false, text, rule }
}

/** 校验某人某天能否排到某岗位 */
export function checkPersonPost(
  data: AppData,
  personId: string,
  postId: string,
  date: string,
): CheckResult {
  const person = data.people.find((p) => p.id === personId)
  if (!person) return fail('人员不存在', '')
  if (!person.active) return fail(`${person.name} 已停用，不能排班`, '规则：停用人员不参与排班。')

  const state = dayState(data, date)
  if (!state.working) {
    return fail(`${date} 已设为放假，全员不排班`, '规则：放假当天不安排任何岗位。')
  }

  // 休假不再是硬拦：把休假中的人拖进岗位 = 转在岗（当天那条休息登记当场删除），
  // 所以这里不再拦「休假期间排班」。
  const post = data.posts.find((p) => p.id === postId)
  if (!post) return fail('岗位不存在', '规则：只能排到已设置的岗位。')

  // 512 柜台人员：工作日常驻 512，周六/假日随值班组进大厅
  if (person.pool === 'counter') {
    const counterPost = separatePosts(data)[0]
    if (state.type !== 'duty' && counterPost && postId !== counterPost.id) {
      return fail(
        `${person.name} 是 512 柜台人员，工作日固定在 512 柜台`,
        '规则：512 柜台人员工作日只上 512 岗。',
      )
    }
    if (counterPost && postId === counterPost.id && state.type === 'duty') {
      return fail(
        `${person.name} 当天参加值班组上岗，没有 512 柜台`,
        '规则：周六与假日值班日不设 512 柜台。',
      )
    }
  }

  if (person.fixedPostId && person.fixedPostId !== postId) {
    const fixed = data.posts.find((p) => p.id === person.fixedPostId)
    return fail(
      `${person.name} 固定${fixed ? `「${fixed.name}」` : '岗位'}，不能排「${post.name}」`,
      '规则：固定岗位人员只能上本岗。',
    )
  }

  if (person.allowedPostIds && !person.allowedPostIds.includes(postId)) {
    const names = person.allowedPostIds
      .map((id) => data.posts.find((p) => p.id === id)?.name)
      .filter(Boolean)
      .join('、')
    return fail(
      `${person.name} 只允许排「${names}」，不能排「${post.name}」`,
      '规则：个人岗位限制。',
    )
  }

  return OK
}

/* ------------------------------------------------------------------ *
 * 统计
 * ------------------------------------------------------------------ */

/** 生成一段时间内每一天的排班 */
export function planRange(data: AppData, dates: string[]): Map<string, DayPlan> {
  const map = new Map<string, DayPlan>()
  for (const date of dates) map.set(date, planDay(data, date))
  return map
}

