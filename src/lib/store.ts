import type {
  AppData,
  DayState,
  LeaveRecord,
  Person,
  Post,
  RingState,
  Team,
  TeamId,
} from '../types'
import { EARLIEST_WEEK, startOfWeek, toISO } from './date'
import { planDay, capacityOf } from './scheduler'
import { buildTableRows } from './rowOrder'

const STORAGE_KEY = 'paiban.data.v7'
/** 历史版本 key，读取时按顺序尝试迁移 */
const LEGACY_KEYS = [
  'paiban.data.v6',
  'paiban.data.v5',
  'paiban.data.v4',
  'paiban.data.v3',
  'paiban.data.v2',
  'paiban.data.v1',
]

export const POST_COLORS = [
  '#0e7c66',
  '#b45309',
  '#2f6f9f',
  '#b0446a',
  '#3f7a3f',
  '#8a6a2f',
  '#5b6472',
  '#7a5ba6',
]

export function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

/**
 * 平日轮转环的默认基准。
 *
 * 取自真实班表 2026-11-30 那一周：7 个轮转位次（101 → 102 → 103 → 104 → 105 → 106 → 填表）
 * 依次是杨雯、杨娟、汪甜、林丽雯、贺夏炎、耿园园、周娟；
 * 机动/候补池是王玉花、朱婕、陈静静。
 *
 * 往后每周整体右移一位：101 位由机动池队首补入，填表位的人离环回到池尾。
 */
export const SEED_RING_ANCHOR = '2026-11-30'
/** 轮转起始周：锚点那一周的周一。值班组交替与组长周轮值都以它为相位零点 */
export const SEED_START_DATE = '2026-11-23'
const SEED_RING_MEMBERS = ['杨雯', '杨娟', '林丽雯', '汪甜', '耿园园', '贺夏炎', '周娟']
const SEED_RING_STANDBY = ['朱婕', '王玉花', '陈静静']
/** 轮转环的位次数：101 ~ 106 共 6 个 + 填表 1 个 */
export const RING_SIZE = 7

/**
 * 按名单生成轮转环。
 *
 * 名单对不上（换了自己的班组、或清空名单后重新录入）时，
 * 用主班池里没进环的人依次补齐环位与机动池。
 */
export function defaultRing(people: Person[]): RingState {
  const byName = new Map(people.map((p) => [p.name, p.id]))
  const pick = (names: string[]): string[] =>
    names.map((n) => byName.get(n)).filter((x): x is string => !!x)

  const members = pick(SEED_RING_MEMBERS)
  const standby = pick(SEED_RING_STANDBY)

  const used = new Set([...members, ...standby])
  const rest = people
    .filter((p) => p.active && p.pool === 'main' && !p.fixedPostId && !used.has(p.id))
    .map((p) => p.id)

  const need = Math.max(0, RING_SIZE - members.length)
  const fill = rest.slice(0, need)
  return {
    anchorDate: SEED_RING_ANCHOR,
    members: [...members, ...fill],
    standby: [...standby, ...rest.slice(need)],
  }
}

/**
 * 校正一份轮转环：剔除不存在的人、补齐环位、把没进环的人放进机动池尾部。
 *
 * 环位不足时先从机动池头部借；机动池空了再拿主班池里没被安排的人补。
 */
export function normalizeRing(source: RingState | undefined, people: Person[]): RingState {
  // 旧数据里没有环（v5 及更早）：直接用默认基准搭一份
  if (!source) return defaultRing(people)

  const alive = new Set(people.filter((p) => p.active).map((p) => p.id))
  const members = (source?.members ?? []).filter((id) => alive.has(id))
  const standby = (source?.standby ?? []).filter((id) => alive.has(id) && !members.includes(id))

  // 机动池里还没进环的人，优先补进空着的环位
  while (members.length < RING_SIZE && standby.length > 0) {
    members.push(standby.shift()!)
  }

  const assigned = new Set([...members, ...standby])
  const rest = people
    .filter((p) => p.active && p.pool === 'main' && !p.fixedPostId && !assigned.has(p.id))
    .map((p) => p.id)

  return {
    anchorDate: source?.anchorDate ?? SEED_RING_ANCHOR,
    members,
    standby: [...standby, ...rest],
  }
}

/**
 * 8 个岗位（行序 = 真实 Excel 第一列）：
 * - 工作日（周一~周五）：101（复印）1、102/103（受理）2、104（校对）/105（扫描）2、
 *   106（后台巡岗）1、填表1、拍照1；107（边境证）= 机动岗，其他岗排完后剩余人员全部进此行；
 *   512 柜台人数不限（独立岗）
 * - 周六 / 法定调休上班日：8 个核心位次均摊，无机动、无 512
 */
export const SEED_POSTS: Array<{
  id: string
  name: string
  capacity: number
  saturdayCapacity: number
  separate?: boolean
  flexMode?: 'leftover' | 'available'
  ringSlot?: boolean
  optional?: boolean
  hint?: string
  slotHints?: string[]
}> = [
  {
    id: 'post_1',
    name: '一号台',
    capacity: 1,
    saturdayCapacity: 1,
    ringSlot: true,
    hint: '101',
    slotHints: ['101（复印）'],
  },
  {
    id: 'post_2',
    name: '受理',
    capacity: 2,
    saturdayCapacity: 2,
    ringSlot: true,
    hint: '102 / 103',
    slotHints: ['102（受理）', '103（受理）'],
  },
  {
    id: 'post_3',
    name: '校对',
    capacity: 2,
    saturdayCapacity: 2,
    ringSlot: true,
    hint: '104 / 105',
    slotHints: ['104（校对）', '105（扫描）'],
  },
  {
    id: 'post_4',
    name: '后台巡岗',
    capacity: 1,
    saturdayCapacity: 1,
    ringSlot: true,
    hint: '106',
    slotHints: ['106（后台、巡岗）'],
  },
  {
    id: 'post_9',
    name: '机动',
    /** 0 表示人数不限：其他岗排完后，剩余人员全部进 107 机动 */
    capacity: 0,
    saturdayCapacity: 0,
    optional: true,
    flexMode: 'leftover',
    hint: '107（边境证）',
  },
  { id: 'post_6', name: '填表', capacity: 1, saturdayCapacity: 1, ringSlot: true, hint: '填表', slotHints: ['填表'] },
  { id: 'post_5', name: '照相', capacity: 1, saturdayCapacity: 1, hint: '拍照', slotHints: ['拍照'] },
  {
    id: 'post_8',
    name: '512',
    /** 0 表示人数不限（512 柜台与大厅不在同一个排班维度，不设固定编制） */
    capacity: 0,
    saturdayCapacity: 0,
    separate: true,
    flexMode: 'available',
    hint: '512 柜台',
  },
]

/**
 * 值班班组：顺序即轮转顺序 / B 组向 A 组借人的顺序。
 *
 * A 组顺序按真实班表 2026-12-05（周六）的位次排定 —— 组内顺序 = 周六位次顺序，
 * 所以这一组排出来的周六班表与真实班表逐格一致：
 * 朱婕(101) 杨娟(102) 耿园园(103) 林丽雯(104) 查云(105) 贺夏炎(106) 艾丽娜(填表) 颜贞贞(拍照)。
 */
export const SEED_TEAM_NAMES: Record<TeamId, string[]> = {
  A: ['朱婕', '杨娟', '耿园园', '林丽雯', '查云', '贺夏炎', '艾丽娜', '颜贞贞'],
  B: ['王玉花', '杨雯', '汪甜', '周娟', '陈静静', '顾彬彬', '唐小雨'],
}

/** 组长池：前三位管除 512 外的岗位，艾丽娜只管 512 */
const HALL_LEADERS = ['王玉花', '杨娟', '汪甜']
const COUNTER_LEADERS = ['艾丽娜']

/** 大厅组长候选顺序：王玉花 → 杨娟 → 汪甜（一周一人轮值，当天不在岗由下一位代班） */
const HALL_LEADER_SEQUENCE = ['王玉花', '杨娟', '汪甜']

/** 某个人的大厅组长轮值序号；不是大厅组长则返回 undefined */
function leaderOrderOf(name: string): number | undefined {
  const index = HALL_LEADER_SEQUENCE.indexOf(name)
  return index >= 0 ? index + 1 : undefined
}

interface SeedPerson {
  name: string
  pool?: 'main' | 'counter'
  canLead?: boolean
  leaderScope?: 'hall' | 'counter'
  fixedPost?: string
  allowedPosts?: string[]
  note?: string
}

/**
 * v6 里允许保留固定岗的岗位：只有「拍照」是真实固定岗。
 *
 * 其余位次（一号台 / 受理 / 校对 / 扫描 / 填表）由轮转环决定，
 * 指派固定岗会跟环抢人 —— v5 遗留的「受理固定周娟、贺夏炎」就是这么
 * 把受理挤成 4 个人的。迁移时这些指派一律清掉。
 */
const V6_FIXED_POST_IDS = new Set(['post_5'])

/**
 * 真实班表 2026-11-30 那一周登记的年假（台账里的「调休」行）。
 *
 * 名字对得上就补进休假登记，对不上说明是别的班组，不动。
 *
 * v7 起休息登记是单日的 —— 一条记录 = 一天，所以这里按天列出。
 */
const SEED_LEAVE_PLAN: Array<{
  name: string
  type: LeaveRecord['type']
  date: string
}> = [
  { name: '陈静静', type: '休假', date: '2026-11-30' },
  { name: '陈静静', type: '休假', date: '2026-12-01' },
  { name: '陈静静', type: '休假', date: '2026-12-02' },
  { name: '陈静静', type: '休假', date: '2026-12-03' },
  { name: '陈静静', type: '休假', date: '2026-12-04' },
  { name: '唐小雨', type: '休假', date: '2026-11-30' },
  { name: '唐小雨', type: '休假', date: '2026-12-01' },
  { name: '查云', type: '休假', date: '2026-12-02' },
  { name: '艾丽娜', type: '休假', date: '2026-12-03' },
  { name: '顾彬彬', type: '休假', date: '2026-12-04' },
]

const SEED_PEOPLE: SeedPerson[] = [
  { name: '周娟' },
  { name: '朱婕' },
  { name: '杨娟', canLead: true, leaderScope: 'hall' },
  { name: '杨雯' },
  { name: '林丽雯' },
  { name: '汪甜', canLead: true, leaderScope: 'hall' },
  { name: '王玉花', canLead: true, leaderScope: 'hall' },
  { name: '耿园园' },
  { name: '贺夏炎' },
  { name: '陈静静' },
  {
    name: '颜贞贞',
    fixedPost: 'post_5',
    note: '拍照岗固定岗，缺人时全员可顶',
  },
  { name: '艾丽娜', pool: 'counter', canLead: true, leaderScope: 'counter', note: '512 柜台负责人' },
  { name: '查云', pool: 'counter' },
  { name: '顾彬彬', pool: 'counter' },
  { name: '唐小雨', pool: 'counter' },
]

export function seedData(): AppData {  const posts: Post[] = SEED_POSTS.map((p, i) => ({
    id: p.id,
    name: p.name,
    capacity: p.capacity,
    saturdayCapacity: p.saturdayCapacity,
    color: POST_COLORS[i % POST_COLORS.length],
    separate: p.separate,
    flexMode: p.flexMode,
    ringSlot: p.ringSlot,
    optional: p.optional,
    hint: p.hint,
    slotHints: p.slotHints,
  }))

  const people: Person[] = SEED_PEOPLE.map((seed, i) => {
    const teamId = (Object.keys(SEED_TEAM_NAMES) as TeamId[]).find((id) =>
      SEED_TEAM_NAMES[id].includes(seed.name),
    )
    return {
      id: `person_${i + 1}`,
      name: seed.name,
      order: i + 1,
      pool: seed.pool ?? 'main',
      teamId: teamId ?? null,
      canLead: seed.canLead === true,
      leaderScope: seed.leaderScope,
      leaderOrder: seed.leaderScope === 'counter' ? 1 : leaderOrderOf(seed.name),
      allowedPostIds: seed.allowedPosts ?? null,
      fixedPostId: seed.fixedPost ?? null,
      restWeekday: null,
      active: true,
      note: seed.note,
    }
  })

  const teams: Team[] = (['A', 'B'] as TeamId[]).map((id) => ({
    id,
    name: id === 'A' ? 'A组' : 'B组',
    memberIds: SEED_TEAM_NAMES[id]
      .map((name) => people.find((p) => p.name === name)?.id)
      .filter((x): x is string => !!x),
  }))

  // 真实班表 2026-11-30 那一周登记的年假（台账里的「调休」行）
  const idOf = (name: string) => people.find((p) => p.name === name)?.id ?? ''
  const leaves: LeaveRecord[] = SEED_LEAVE_PLAN.map((plan, i) => ({
    id: `seed_lv_${i + 1}`,
    personId: idOf(plan.name),
    type: plan.type,
    date: plan.date,
  })).filter((l) => !!l.personId)

  return {
    version: 7,
    settings: {
      orgName: '综合班组',
      startDate: SEED_START_DATE,
      minDailyHeadcount: 8,
      firstTeam: 'B',
    },
    people,
    posts,
    teams,
    ring: defaultRing(people),
    days: {},
    dayLabels: {},
    dayPlans: {},
    dayLeaders: {},
    leaves,
    archivedWeeks: [],
  }
}

/** 空白数据：保留岗位与设置，便于按自己的名单重新录入 */
export function blankData(current: AppData): AppData {
  return {
    ...current,
    people: [],
    teams: current.teams.map((t) => ({ ...t, memberIds: [] })),
    ring: { anchorDate: current.ring?.anchorDate ?? SEED_RING_ANCHOR, members: [], standby: [] },
    days: {},
    dayLabels: {},
    dayPlans: {},
    dayLeaders: {},
    leaves: [],
    archivedWeeks: [],
  }
}

type Raw = Record<string, any>

function normalizePeople(source: Raw, fallback: Person[]): Person[] {
  if (!Array.isArray(source.people)) return fallback
  return source.people.map((p: Raw, i: number) => ({
    id: String(p.id ?? uid('person')),
    name: String(p.name ?? '未命名'),
    order: Number(p.order ?? i + 1) || i + 1,
    pool: p.pool === 'counter' || p.pool === 'support' ? 'counter' : 'main',
    teamId: p.teamId === 'A' || p.teamId === 'B' ? p.teamId : null,
    canLead: p.canLead === true,
    leaderScope: p.leaderScope === 'counter' ? 'counter' : p.leaderScope === 'hall' ? 'hall' : undefined,
    leaderOrder: Number.isFinite(Number(p.leaderOrder)) ? Number(p.leaderOrder) : undefined,
    allowedPostIds: Array.isArray(p.allowedPostIds) ? p.allowedPostIds.map(String) : null,
    fixedPostId: p.fixedPostId ? String(p.fixedPostId) : null,
    restWeekday:
      p.restWeekday === null || p.restWeekday === undefined
        ? null
        : Math.max(0, Math.min(4, Number(p.restWeekday) || 0)),
    active: p.active !== false,
    note: p.note ? String(p.note) : undefined,
  }))
}

/**
 * 岗位表合并：v6 的数据以用户为准，旧版本数据以模型为准补齐。
 *
 * 分两种情况：
 * - 旧版本数据（version < 6，如 v5）没有「边境证」post_9 等新岗位 → 必须补齐，
 *   否则迁移后少一个岗，排班与编制都不对。
 * - v6 自己的数据 → 设置页删掉的岗位就是用户故意删的，不再从种子复活；
 *   改过的名字/编制也保留。模型口径字段（ringSlot、106/107 的岗位性质）仍以模型为准。
 */
function normalizePosts(source: Raw, fallback: Post[]): Post[] {
  const seedById = new Map(fallback.map((p) => [p.id, p]))
  const isLegacy = Number(source.version ?? 0) < 6
  const result: Post[] = []

  if (Array.isArray(source.posts)) {
    for (const [i, raw] of (source.posts as Raw[]).entries()) {
      const id = String(raw.id ?? '')
      // 旧「机动」岗（post_7）已并入 107 机动（post_9），不再保留
      if (id === 'post_7') continue
      const seed = seedById.get(id)
      const post: Post = {
        id: id || uid('post'),
        name: String(raw.name ?? seed?.name ?? '未命名岗位'),
        capacity: Math.max(0, Number(raw.capacity ?? seed?.capacity ?? 1) || 0),
        saturdayCapacity: Math.max(0, Number(raw.saturdayCapacity ?? seed?.saturdayCapacity ?? 1) || 0),
        color: String(raw.color ?? POST_COLORS[i % POST_COLORS.length]),
        separate: raw.separate === true,
        flexMode: raw.flexMode === 'leftover' || raw.flexMode === 'available' ? raw.flexMode : undefined,
        ringSlot: seed?.ringSlot,
        optional: seed?.optional,
        hint: raw.hint ?? seed?.hint,
        slotHints: raw.slotHints ?? seed?.slotHints,
      }
      result.push(post)
    }
  }

  // 旧版本数据缺的新岗位（边境证等）从种子补齐
  if (isLegacy) {
    const have = new Set(result.map((p) => p.id))
    for (const seed of fallback) {
      if (!have.has(seed.id)) result.push({ ...seed })
    }
  }

  // 模型口径字段：106 = 后台巡岗、107 = 机动（leftover，人数不限）。
  // 这些是岗位的**性质**，不是用户可自由改的显示文本 —— 但名字与编制仍以用户为准。
  for (const post of result) {
    if (post.id === 'post_4') {
      post.ringSlot = true
      post.flexMode = undefined
      post.optional = undefined
      if (!post.hint) post.hint = '106'
      if (!post.slotHints) post.slotHints = ['106（后台、巡岗）']
    }
    if (post.id === 'post_9') {
      post.flexMode = 'leftover'
      post.optional = true
      post.slotHints = undefined
      if (!post.hint) post.hint = '107（边境证）'
    }
    if (post.id === 'post_3' && !post.slotHints) post.slotHints = ['104（校对）', '105（扫描）']
  }
  return result
}

function normalizeTeams(source: Raw, fallback: Team[]): Team[] {
  if (!Array.isArray(source.teams) || source.teams.length === 0) return fallback
  return source.teams.map((t: Raw, i: number) => ({
    id: (t.id === 'B' ? 'B' : 'A') as TeamId,
    name: String(t.name ?? (t.id === 'B' ? 'B组' : 'A组')),
    memberIds: Array.isArray(t.memberIds) ? t.memberIds.map(String) : [],
  }))
}

/** 除 dayPlans 与 leaves 之外的公共字段 */
type ParsedBase = Omit<AppData, 'version' | 'dayPlans' | 'leaves'>

/** 解析公共字段（各版本形状一致的部分） */
function parseBase(source: Raw, seed: AppData): ParsedBase {
  const people = normalizePeople(source, seed.people)
  const posts = normalizePosts(source, seed.posts)
  const teams = normalizeTeams(source, seed.teams)

  const days: Record<string, DayState> = {}
  if (source.days && typeof source.days === 'object') {
    for (const [date, state] of Object.entries(source.days as Record<string, unknown>)) {
      if (state === 'work' || state === 'off') days[date] = state
    }
  }

  const dayLabels: Record<string, string> = {}
  if (source.dayLabels && typeof source.dayLabels === 'object') {
    for (const [date, label] of Object.entries(source.dayLabels as Record<string, unknown>)) {
      if (typeof label === 'string' && label.trim()) dayLabels[date] = label.trim()
    }
  }

  const dayLeaders: Record<string, string> = {}
  if (source.dayLeaders && typeof source.dayLeaders === 'object') {
    for (const [date, personId] of Object.entries(source.dayLeaders as Record<string, unknown>)) {
      if (typeof personId === 'string') dayLeaders[date] = personId
    }
  }

  // 平日轮转环：保留用户手工调整的环成员与机动池顺序，
  // 剔除不存在的人、补齐空着的环位、把没进环的人放进机动池尾部
  const ring = normalizeRing(source.ring, people)

  return {
    settings: {
      orgName: String(source.settings?.orgName ?? seed.settings.orgName),
      startDate: String(source.settings?.startDate ?? seed.settings.startDate),
      // 用 ?? 而不是 ||：0 是合法值（0 人最少在岗），|| 会把它吞回默认值
      minDailyHeadcount: Number(source.settings?.minDailyHeadcount ?? seed.settings.minDailyHeadcount),
      firstTeam: source.settings?.firstTeam === 'B' ? 'B' : 'A',
      archiveDir: source.settings?.archiveDir ? String(source.settings.archiveDir) : undefined,
    },
    people,
    posts,
    teams,
    ring,
    days,
    dayLabels,
    dayLeaders,
    archivedWeeks: Array.isArray(source.archivedWeeks)
      ? source.archivedWeeks.map(String)
      : [],
  }
}

/** v7 的手工覆盖：日期 -> 行键 -> 该行的人（行内人数不限） */
function parseRowPlans(source: Raw): Record<string, Record<string, string[]>> {
  const dayPlans: Record<string, Record<string, string[]>> = {}
  if (source.dayPlans && typeof source.dayPlans === 'object') {
    for (const [date, plan] of Object.entries(source.dayPlans as Record<string, unknown>)) {
      if (!plan || typeof plan !== 'object') continue
      const entry: Record<string, string[]> = {}
      for (const [rowKey, people] of Object.entries(plan as Record<string, unknown>)) {
        if (Array.isArray(people)) {
          // 同一个人在一行里只能出现一次
          entry[rowKey] = Array.from(
            new Set(people.filter((id): id is string => typeof id === 'string' && !!id).map(String)),
          )
        }
      }
      dayPlans[date] = entry
    }
  }
  return dayPlans
}

/** v7 的休息登记：单日、类型只有三种 */
function parseRowLeaves(source: Raw): LeaveRecord[] {
  if (!Array.isArray(source.leaves)) return []
  return source.leaves
    .filter((l: Raw) => l && l.personId && (l.date || l.start))
    .map((l: Raw) => ({
      id: String(l.id ?? uid('leave')),
      personId: String(l.personId),
      type: normalizeLeaveType(l.type),
      // v7 单日：date 即休息当天；旧数据 start = end，多天取 start
      date: String(l.date ?? l.start),
      note: l.note ? String(l.note) : undefined,
    }))
}

export function normalize(input: Raw): AppData {
  const seed = seedData()
  const source = input && typeof input === 'object' ? input : {}
  const version = Number(source.version ?? 1)
  const base = parseBase(source, seed)

  // v6 及更早：手工覆盖与休假登记的形状都不一样，先按旧形状解析再转换
  if (version < 7) {
    return migrateV6toV7(source, base)
  }

  return {
    version: 7,
    ...base,
    dayPlans: parseRowPlans(source),
    leaves: parseRowLeaves(source),
  }
}

/**
 * 休息类型归一：v7 只有调休 / 调半 / 休假三种。
 *
 * 旧类型映射：调休半天 → 调半；补休 → 调休（补休就是调休）；
 * 年假 / 病假 / 事假 / 其他 → 休假（不再细分）。
 */
export function normalizeLeaveType(raw: unknown): LeaveRecord['type'] {
  const t = String(raw ?? '')
  if (t === '调半' || t === '调休半天') return '调半'
  if (t === '调休' || t === '补休') return '调休'
  return '休假'
}

/* ------------------------------------------------------------------ *
 * 旧版本迁移
 * ------------------------------------------------------------------ */

/** 旧岗位名 -> 新岗位 id */
const LEGACY_POST_MAP: Record<string, string> = {
  一号台: 'post_1',
  受理: 'post_2',
  校对: 'post_3',
  扫描: 'post_3',
  校对扫描: 'post_3',
  拍照: 'post_5',
  照相: 'post_5',
  填表: 'post_6',
  机动: 'post_9',
  边境证: 'post_9',
  '512': 'post_8',
}

/** v1 -> v2：v1 字段更少，补齐默认值即可 */
function migrateV1toV2(input: Raw): Raw {
  const source = input && typeof input === 'object' ? input : {}
  const people = Array.isArray(source.people)
    ? source.people.map((p: Raw, i: number) => ({
        id: String(p.id ?? `person_${i + 1}`),
        name: String(p.name ?? '未命名'),
        order: Number(p.order ?? i + 1) || i + 1,
        allowedPostIds: Array.isArray(p.allowedPostIds) ? p.allowedPostIds.map(String) : null,
        saturdayOnly: p.saturdayOnly === true,
        fixedPostId: p.fixedPostId ? String(p.fixedPostId) : null,
        active: p.active !== false,
        note: p.note ? String(p.note) : undefined,
      }))
    : []
  return {
    ...source,
    version: 2,
    settings: {
      orgName: String(source.settings?.orgName ?? '综合班组'),
      startDate: String(source.settings?.startDate ?? startOfWeek(toISO(new Date()))),
    },
    people,
    posts: Array.isArray(source.posts)
      ? source.posts.map((p: Raw, i: number) => ({
          id: String(p.id ?? `post_${i + 1}`),
          name: String(p.name ?? '未命名岗位'),
          capacity: Math.max(0, Number(p.capacity ?? 1) || 0),
          color: String(p.color ?? POST_COLORS[i % POST_COLORS.length]),
        }))
      : [],
    days: source.days && typeof source.days === 'object' ? source.days : {},
    dayPosts: source.dayPosts && typeof source.dayPosts === 'object' ? source.dayPosts : {},
    leaves: Array.isArray(source.leaves) ? source.leaves : [],
    ledger: Array.isArray(source.ledger) ? source.ledger : [],
  }
}

/** v2 -> v3：岗位重组、支援池拆分、组长池、dayPosts -> dayPlans */
function migrateV2toV3(input: Raw): Raw {
  const source = input && typeof input === 'object' ? input : {}
  const legacyPosts: Raw[] = Array.isArray(source.posts) ? source.posts : []
  const legacyPostById = new Map<string, Raw>()
  const legacyPostByName = new Map<string, Raw>()
  for (const p of legacyPosts) {
    legacyPostById.set(String(p.id), p)
    legacyPostByName.set(String(p.name), p)
  }

  const mapPostId = (rawId: string): string | null => {
    const legacy = legacyPostById.get(rawId)
    const name = String(legacy?.name ?? '')
    if (LEGACY_POST_MAP[name]) return LEGACY_POST_MAP[name]
    const direct = SEED_POSTS.find((p) => p.id === rawId)
    return direct ? direct.id : null
  }

  const rawPeople: Raw[] = Array.isArray(source.people) ? source.people : []
  const supportNames = rawPeople
    .filter((p) => p.saturdayOnly === true)
    .map((p) => String(p.name ?? ''))
  const people = rawPeople.map((p: Raw, i: number) => {
    const name = String(p.name ?? '未命名')
    const supportIndex = supportNames.indexOf(name)
    return {
      id: String(p.id ?? `person_${i + 1}`),
      name,
      order: Number(p.order ?? i + 1) || i + 1,
      pool: p.saturdayOnly === true ? 'counter' : 'main',
      crew: p.saturdayOnly === true ? (supportIndex % 2 === 0 ? 'A' : 'B') : null,
      canLead: HALL_LEADERS.includes(name),
      allowedPostIds: Array.isArray(p.allowedPostIds)
        ? p.allowedPostIds.map((id) => mapPostId(String(id))).filter((x): x is string => !!x)
        : null,
      fixedPostId: p.fixedPostId ? mapPostId(p.fixedPostId) : null,
      active: p.active !== false,
      note: p.note ? String(p.note) : undefined,
    }
  })

  const posts = SEED_POSTS.map((p, i) => ({
    id: p.id,
    name: p.name,
    capacity: p.capacity,
    saturdayCapacity: p.saturdayCapacity,
    color: POST_COLORS[i % POST_COLORS.length],
  }))

  return {
    ...source,
    version: 3,
    settings: {
      orgName: String(source.settings?.orgName ?? '综合班组'),
      startDate: String(source.settings?.startDate ?? startOfWeek(toISO(new Date()))),
      restQuotaDays: 8,
      minDailyHeadcount: 8,
      supportSlots: 2,
      crewAlternate: true,
    },
    people,
    posts,
    crews: [
      { id: 'A', name: '甲组' },
      { id: 'B', name: '乙组' },
    ],
    days:
      source.days && typeof source.days === 'object'
        ? (Object.fromEntries(
            Object.entries(source.days as Record<string, unknown>).filter(([, v]) => v === 'work' || v === 'off'),
          ) as Record<string, DayState>)
        : {},
    dayPlans: {},
    dayLeaders: {},
    leaves: Array.isArray(source.leaves) ? source.leaves : [],
    ledger: Array.isArray(source.ledger)
      ? source.ledger.map((e: Raw) => ({
          id: String(e.id ?? uid('ledger')),
          personId: String(e.personId),
          date: String(e.date ?? toISO(new Date())),
          days: Number(e.days) || 0,
          reason: String(e.reason ?? ''),
          source: e.auto === true ? ('leave' as const) : ('manual' as const),
          auto: e.auto === true,
        }))
      : [],
  }
}

/**
 * v3 -> v4：新增 512 独立岗、校对/扫描拆分、A/B 值班班组、4 个组长。
 *
 * v3 的「校对扫描」位次并入新「校对」岗；新「扫描」岗留空，由轮转补位。
 */
function migrateV3toV4(input: Raw): Raw {
  const source = input && typeof input === 'object' ? input : {}
  const seed = seedData()

  const rawPeople: Raw[] = Array.isArray(source.people) ? source.people : []
  const nameById = new Map<string, string>()
  for (const p of rawPeople) nameById.set(String(p.id), String(p.name ?? ''))

  // v3 岗位 id -> v4 岗位 id
  const POST_ID_MAP: Record<string, string> = {
    post_1: 'post_1',
    post_2: 'post_2',
    post_3: 'post_3', // 校对扫描 -> 校对
    post_4: 'post_5', // 照相
    post_5: 'post_6', // 填表
    post_6: 'post_9', // 机动（已并入 107 机动）
  }
  const mapPostId = (rawId: string): string => {
    if (POST_ID_MAP[rawId]) return POST_ID_MAP[rawId]
    const byName = Object.entries(LEGACY_POST_MAP).find(([name]) => name === rawId)
    return byName ? byName[1] : rawId
  }

  const teamOf = (name: string): TeamId | null => {
    if (SEED_TEAM_NAMES.A.includes(name)) return 'A'
    if (SEED_TEAM_NAMES.B.includes(name)) return 'B'
    return null
  }

  const people: Person[] = rawPeople.map((p: Raw, i: number) => {
    const name = String(p.name ?? '未命名')
    const isCounter = p.pool === 'support' || p.pool === 'counter'
    const canLead = HALL_LEADERS.includes(name) || COUNTER_LEADERS.includes(name)
    return {
      id: String(p.id ?? `person_${i + 1}`),
      name,
      order: Number(p.order ?? i + 1) || i + 1,
      pool: isCounter ? 'counter' : 'main',
      teamId: teamOf(name),
      canLead,
      leaderScope: COUNTER_LEADERS.includes(name)
        ? 'counter'
        : HALL_LEADERS.includes(name)
          ? 'hall'
          : undefined,
      leaderOrder: COUNTER_LEADERS.includes(name) ? 1 : leaderOrderOf(name),
      allowedPostIds: Array.isArray(p.allowedPostIds)
        ? p.allowedPostIds.map((id) => mapPostId(String(id)))
        : null,
      // v6 的固定岗只有「拍照」一个，其余固定岗都放回轮转环
      fixedPostId: name === '颜贞贞' ? 'post_5' : null,
      active: p.active !== false,
      note: p.note ? String(p.note) : undefined,
    }
  })

  const teams: Team[] = (['A', 'B'] as TeamId[]).map((id) => ({
    id,
    name: id === 'A' ? 'A组' : 'B组',
    memberIds: SEED_TEAM_NAMES[id]
      .map((name) => people.find((p) => p.name === name)?.id)
      .filter((x): x is string => !!x),
  }))

  const base: Raw = {
    version: 6,
    settings: {
      orgName: String(source.settings?.orgName ?? '综合班组'),
      startDate: String(source.settings?.startDate ?? SEED_START_DATE),
      restQuotaDays: 8,
      minDailyHeadcount: 8,
      firstTeam: 'B',
    },
    people,
    posts: seed.posts,
    teams,
    ring: defaultRing(people),
    days:
      source.days && typeof source.days === 'object'
        ? (Object.fromEntries(
            Object.entries(source.days as Record<string, unknown>).filter(
              ([, v]) => v === 'work' || v === 'off',
            ),
          ) as Record<string, DayState>)
        : {},
    dayLabels: {},
    dayPlans: {},
    dayLeaders: {},
    leaves: Array.isArray(source.leaves) ? source.leaves : [],
    ledger: Array.isArray(source.ledger) ? source.ledger : [],
    archivedWeeks: [],
  }

  // v3 的手工覆盖一律丢弃。
  //
  // 覆盖的语义是「替换当天全部安排」，而 v3 → v6 换了岗位模型
  // （校对扫描拆成校对 + 扫描、新增 512 独立岗与边境证岗、周六位次由 11 改 8）。
  // 旧覆盖即使改了岗位 id 也必然缺少扫描与 512，迁过来会让整天有岗位空着，
  // 与其留一份坏数据，不如让当天回到自动排班。v4 / v5 的数据不受影响（不经过这里）。
  base.dayPlans = {}

  return base
}

/**
 * v5 → v6：轮转环、边境证岗、周六编制、组长周轮值、值班组起点。
 *
 * 沿用 normalize 补齐新字段，再把周六值班组的起点改成 B ——
 * 真实班表 2026-11-21 / 11-28 / 12-05 / 12-12 的值班组依次是 A / B / A / B，
 * v5 的 A 起点整整差一周。
 *
 * normalize 内部会把 v6 的旧形状转成 v7（行级袋子 + 三态休息），所以这里返回的已是 v7。
 */
function migrateV5toV6(input: Raw): AppData {
  const next = normalize(input)
  return {
    ...next,
    version: 7,
    settings: { ...next.settings, firstTeam: 'B' },
    ring: normalizeRing(input.ring, next.people),
  }
}

/**
 * v6 → v7：行级袋子 + 三态休息类型 + 拆台账。
 *
 * v6 的手工覆盖是「日期 -> 岗位 id -> 位次槽位数组」，102 与 103 共用同一条数组，
 * 装不下「一行一袋、每行常驻＋位」。这里把每条岗位数组按位次拆到对应的行键上：
 * - 拆成多位的岗位（slotHints 有多个）→ 每个位次一行，各自拿走数组里对应位置的人
 * - 整岗一行（107 机动 / 512 柜台）→ 整条数组搬过去
 *
 * 休息登记：类型归一到三种（调休 / 调半 / 休假），跨天的按天拆成单日。
 * 台账（ledger）与月度额度整套丢弃 —— 新模型没有额度概念。
 */
function migrateV6toV7(source: Raw, base: ParsedBase): AppData {
  const rows = buildTableRows(base.posts)

  // 行键 -> 岗位 id / 位次下标
  const rowOf = new Map<string, { postId: string; slot: number | null }>()
  for (const row of rows) rowOf.set(row.key, { postId: row.post.id, slot: row.slot })

  const rawPlans = (source.dayPlans ?? {}) as Record<string, Record<string, unknown>>
  const dayPlans: Record<string, Record<string, string[]>> = {}

  for (const [date, plan] of Object.entries(rawPlans)) {
    if (!plan || typeof plan !== 'object') continue
    const legacy: Record<string, (string | null)[]> = {}
    for (const [postId, slots] of Object.entries(plan as Record<string, unknown>)) {
      if (Array.isArray(slots)) {
        legacy[postId] = slots.map((id) => (id === null || id === undefined ? null : String(id)))
      }
    }
    // 旧「机动」岗（post_7）的人并入 107 机动（post_9）
    if (legacy.post_7) {
      legacy.post_9 = [...(legacy.post_9 ?? []), ...legacy.post_7]
      delete legacy.post_7
    }

    const entry: Record<string, string[]> = {}
    for (const [rowKey, ref] of rowOf) {
      const slots = legacy[ref.postId]
      if (!slots) continue
      if (ref.slot === null) {
        entry[rowKey] = slots.filter((id): id is string => !!id)
      } else {
        const id = slots[ref.slot]
        if (id) entry[rowKey] = [id]
      }
    }
    if (Object.keys(entry).length > 0) dayPlans[date] = entry
  }

  // 休息登记：跨天拆单日
  const rawLeaves = Array.isArray(source.leaves) ? (source.leaves as Raw[]) : []
  const leaves: LeaveRecord[] = []
  for (const l of rawLeaves) {
    if (!l || !l.personId) continue
    const type = normalizeLeaveType(l.type)
    const start = String(l.start ?? l.date ?? '')
    const end = String(l.end ?? l.date ?? start)
    if (!start) continue
    if (start === end) {
      leaves.push({ id: String(l.id ?? uid('leave')), personId: String(l.personId), type, date: start })
      continue
    }
    // 跨天：按天拆，每一天一条单日记录
    let cur = start
    let guard = 0
    while (cur <= end && guard < 400) {
      leaves.push({ id: uid('leave'), personId: String(l.personId), type, date: cur })
      const d = new Date(cur)
      d.setDate(d.getDate() + 1)
      cur = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      guard += 1
    }
  }

  return {
    version: 7,
    ...base,
    dayPlans,
    leaves,
  }
}

/**
 * 把 v6 的模型口径字段对齐到真实班表基准。
 *
 * 这些字段在 v6 不是「随手可改」的自由字段，而是模型的一部分：
 * - 固定岗：只有拍照岗是固定的，其余位次由轮转环决定
 * - 轮休日：默认关闭（与线上发布版一致）
 * - 组内顺序：= 周六位次顺序（A 组按 12-05 的位次排）
 * - 排班起始日：v6 以 2026-11-23 为相位零点，值班组起点为 B
 *
 * 只在「从旧版本迁移」时调用；v6 自己的数据原样保留，
 * 用户在页面上改过的轮休日、环顺序、备注等都不会被冲掉。
 */
function applyV6ModelDefaults(data: AppData): AppData {
  const people = data.people.map((p) => ({
    ...p,
    fixedPostId: p.fixedPostId && V6_FIXED_POST_IDS.has(p.fixedPostId) ? p.fixedPostId : null,
    restWeekday: null,
    leaderOrder: p.leaderOrder ?? leaderOrderOf(p.name),
  }))

  // 组内顺序 = 周六位次顺序：基准里的名次在前，名单外的按原顺序接在后面
  const teams = data.teams.map((t) => {
    const order = SEED_TEAM_NAMES[t.id] ?? []
    const rank = (id: string): number => {
      const person = people.find((x) => x.id === id)
      if (!person) return Number.MAX_SAFE_INTEGER
      const i = order.indexOf(person.name)
      return i >= 0 ? i : 1000 + person.order
    }
    return { ...t, memberIds: [...t.memberIds].sort((a, b) => rank(a) - rank(b)) }
  })

  // 真实班表那周的年假登记：名单对得上就补进去，已经登记过的不重复
  const leaves = [...data.leaves]
  SEED_LEAVE_PLAN.forEach((plan, i) => {
    const person = people.find((p) => p.name === plan.name)
    if (!person) return
    const exists = leaves.some((l) => l.personId === person.id && l.date === plan.date)
    if (exists) return
    leaves.push({
      id: `seed_lv_${i + 1}`,
      personId: person.id,
      type: plan.type,
      date: plan.date,
    })
  })

  return {
    ...data,
    people,
    teams,
    leaves,
    settings: {
      ...data.settings,
      startDate: SEED_START_DATE,
      firstTeam: 'B',
    },
  }
}

/** 尝试把任意历史版本数据迁移到 v7 */
export function migrate(raw: Raw): AppData {
  const source = raw && typeof raw === 'object' ? raw : {}
  const version = Number(source.version ?? 1)
  if (version >= 7) return normalize(source)
  if (version === 6) return applyV6ModelDefaults(normalize(source))
  const migrated =
    version === 5 || version === 4
      ? migrateV5toV6(source)
      : version === 3
        ? migrateV3toV4(source)
        : version === 2
          ? migrateV3toV4(migrateV2toV3(source))
          : migrateV3toV4(migrateV2toV3(migrateV1toV2(source)))
  return applyV6ModelDefaults(normalize(migrated))
}

/**
 * 清掉可见起点（2026-11-30）之前的按日期数据。
 *
 * 起点之前的排班已经不再展示、也不能翻回去，留着只会让统计数据对不上，
 * 所以在读取时统一净化一次，并回写本地存储。
 */
export function purgeBeforeStart(data: AppData): AppData {
  const limit = EARLIEST_WEEK
  const pick = (o: Record<string, unknown>): Record<string, any> => {
    const out: Record<string, any> = {}
    for (const k of Object.keys(o || {})) if (k >= limit) out[k] = o[k]
    return out
  }
  return {
    ...data,
    days: pick(data.days),
    dayLabels: pick(data.dayLabels),
    dayPlans: pick(data.dayPlans),
    dayLeaders: pick(data.dayLeaders),
    leaves: (data.leaves || []).filter((l) => l && l.date >= limit),
  }
}

export function loadData(): AppData {
  return purgeBeforeStart(loadDataRaw())
}

function loadDataRaw(): AppData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return normalize(JSON.parse(raw))
    for (const key of LEGACY_KEYS) {
      const legacy = localStorage.getItem(key)
      if (!legacy) continue
      const migrated = migrate(JSON.parse(legacy))
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated))
      } catch {
        // 存储不可写时仍返回迁移结果，本次会话内可用
      }
      return migrated
    }
    return seedData()
  } catch {
    return seedData()
  }
}

/** 保存失败时抛出，由调用方给出可见提示 */
export function saveData(data: AppData): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
}

/** 存储是否可用（用于设置页提示） */
export function storageAvailable(): boolean {
  try {
    const probe = '__paiban_probe__'
    localStorage.setItem(probe, '1')
    localStorage.removeItem(probe)
    return true
  } catch {
    return false
  }
}

export { planDay, capacityOf }
