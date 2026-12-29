import type { LeaveType } from '../types'

/**
 * 拖拽改排的纯逻辑。
 *
 * 规则（12-29 定稿）：
 * - 拖到姓名上 = 两人对调（X 去 Y 的位子，Y 去 X 的位子，状态也交换）
 * - 拖到空处 = 移动（X 过去，原位空出来显示「＋」）
 * - 休假中的人拖进岗位 = 转在岗（当天那条休息登记删掉）
 * - 编制只作提示，不拦截
 * - 工作日不允许出现「休」：离开休息行的人放到机动岗（107）
 *
 * 这里只管数据，不碰 React，也不碰 localStorage —— 便于写单元测试。
 */

/** 休息标签：三种状态 + 「休」（没排上岗位，不是休息状态） */
export type RestTag = LeaveType | '休'

/** 一天的排班状态（拖拽时会被就地修改） */
export interface DayEditState {
  /** 行键 -> 该行的人（行内人数不限，顺序即显示顺序） */
  rows: Map<string, string[]>
  /** 当天的休息登记：personId -> 类型（调休 / 调半 / 休假） */
  rest: Map<string, LeaveType>
  /** 当天是否上班 */
  working: boolean
  /** 当天的机动行键（工作日把人放回机动用）；没有则 null */
  flexRowKey: string | null
}

/** 拖拽来源 */
export type MoveSource =
  | { at: 'row'; date: string; rowKey: string; index: number }
  | { at: 'rest'; date: string; tag: RestTag }

/** 拖拽目标 */
export type MoveTarget =
  | { at: 'row'; date: string; rowKey: string; index: number | null }
  | { at: 'rest'; date: string; tag: RestTag }

/** 一次拖动 */
export interface MoveRequest {
  /** 被拖的人 */
  personId: string
  /** 从哪来 */
  from: MoveSource
  /** 到哪去 */
  to: MoveTarget
  /** 目标位置当前的人（被对调掉的那位）；null = 空位（移动） */
  targetPersonId: string | null
}

/** 行里去掉某人 */
export function removeFromRows(rows: Map<string, string[]>, personId: string): void {
  for (const list of rows.values()) {
    const i = list.indexOf(personId)
    if (i >= 0) list.splice(i, 1)
  }
}

/** 行里插入某人 */
export function insertInto(
  rows: Map<string, string[]>,
  rowKey: string,
  index: number,
  personId: string,
): void {
  const list = rows.get(rowKey) ?? []
  const at = Math.max(0, Math.min(index, list.length))
  list.splice(at, 0, personId)
  rows.set(rowKey, list)
}

/** 改休息登记：type = null 表示删掉当天那条登记 */
export function setRest(
  day: DayEditState,
  personId: string,
  type: LeaveType | null,
): void {
  if (type === null) day.rest.delete(personId)
  else day.rest.set(personId, type)
}

/**
 * 工作日不允许出现「休」——
 * 离开休息行、又没有岗位的人放到机动岗（107），跟自动排班的结果一致。
 */
export function ensurePlaced(day: DayEditState, personId: string): void {
  if (!day.working || !day.flexRowKey) return
  if (day.rest.has(personId)) return
  for (const list of day.rows.values()) {
    if (list.includes(personId)) return
  }
  const list = day.rows.get(day.flexRowKey) ?? []
  insertInto(day.rows, day.flexRowKey, list.length, personId)
}

/**
 * 执行一次拖动，就地修改 days 里受影响日期的状态。
 *
 * 返回受影响的日期列表（调用方据此写回 dayPlans 与 leaves）。
 */
export function applyMove(
  days: Map<string, DayEditState>,
  req: MoveRequest,
): string[] {
  const X = req.personId
  const Y = req.targetPersonId
  const fromDay = days.get(req.from.date)
  const toDay = days.get(req.to.date)
  if (!fromDay || !toDay) return []
  if (Y === X) return []

  const touched = [req.from.date, req.to.date].filter(
    (d, i, arr) => arr.indexOf(d) === i,
  )

  // X 在来源行里的位置（对调时要把它原来那位的位置腾出来）
  let srcIndex = 0
  if (req.from.at === 'row') {
    const list = fromDay.rows.get(req.from.rowKey) ?? []
    const i = list.indexOf(X)
    srcIndex = i >= 0 ? i : 0
  }

  // 同一行内部换位：直接按下标交换，
  // 否则「先摘两个人再插回去」会把中间的人挤错位置。
  if (
    req.from.at === 'row' &&
    req.to.at === 'row' &&
    req.from.date === req.to.date &&
    req.from.rowKey === req.to.rowKey
  ) {
    const list = toDay.rows.get(req.to.rowKey) ?? []
    const b = req.to.index
    if (Y && b != null) {
      const tmp = list[srcIndex]
      list[srcIndex] = list[b]
      list[b] = tmp
    } else if (b != null) {
      list.splice(srcIndex, 1)
      list.splice(Math.min(b, list.length), 0, X)
    }
    setRest(toDay, X, null)
    if (Y) setRest(toDay, Y, null)
    return touched
  }

  // 1) X 离开来源位置
  if (req.from.at === 'row') {
    removeFromRows(fromDay.rows, X)
  } else {
    setRest(fromDay, X, null)
    ensurePlaced(fromDay, X)
  }

  // 2) Y 离开目标位置
  if (Y) {
    if (req.to.at === 'row') {
      removeFromRows(toDay.rows, Y)
    } else {
      setRest(toDay, Y, null)
    }
    // Y 可能在来源那天也有岗，一并摘掉
    removeFromRows(fromDay.rows, Y)
  }

  // 3) X 落到目标位置
  if (req.to.at === 'row') {
    removeFromRows(toDay.rows, X)
    const list = toDay.rows.get(req.to.rowKey) ?? []
    insertInto(toDay.rows, req.to.rowKey, req.to.index ?? list.length, X)
    // 在岗 = 当天没有休息登记（休假中的人拖进岗位即转在岗）
    setRest(toDay, X, null)
  } else {
    removeFromRows(toDay.rows, X)
    setRest(toDay, X, req.to.tag === '休' ? '调休' : req.to.tag)
  }

  // 4) Y 去 X 的原位（对调）
  if (Y) {
    if (req.from.at === 'row') {
      removeFromRows(fromDay.rows, Y)
      insertInto(fromDay.rows, req.from.rowKey, srcIndex, Y)
      setRest(fromDay, Y, null)
    } else {
      // Y 接手 X 的休息状态
      setRest(fromDay, Y, req.from.tag === '休' ? '调休' : req.from.tag)
      removeFromRows(fromDay.rows, Y)
    }
  }

  return touched
}

/**
 * 把某人从某一行挪到另一个岗位行（不走拖拽，用在「＋」加人和点姓名调休上）。
 *
 * - 移到岗位行：当天不再有休息登记（转在岗）
 * - 移到休息行：当天登记一条休息（默认调休）
 */
export function moveTo(
  days: Map<string, DayEditState>,
  date: string,
  personId: string,
  target: { at: 'row'; rowKey: string } | { at: 'rest'; type: LeaveType },
): void {
  const day = days.get(date)
  if (!day) return
  removeFromRows(day.rows, personId)
  if (target.at === 'row') {
    const list = day.rows.get(target.rowKey) ?? []
    insertInto(day.rows, target.rowKey, list.length, personId)
    setRest(day, personId, null)
  } else {
    setRest(day, personId, target.type)
  }
}
