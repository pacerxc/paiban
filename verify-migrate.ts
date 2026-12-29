/* v1 → v7 迁移与数据自愈回归测试 */
import { migrate, normalize, seedData, blankData } from './src/lib/store'
import { buildTableRows } from './src/lib/rowOrder'
import type { AppData } from './src/types'

let pass = 0
let fail = 0
const failures: string[] = []

function check(label: string, ok: boolean, extra = '') {
  if (ok) {
    pass++
    console.log(`  ✓ ${label} ${extra}`)
  } else {
    fail++
    failures.push(label)
    console.log(`  ✗ ${label} ${extra}`)
  }
}

/** 值比较：失败时打印「期望 …，实际 …」 */
function eq(label: string, actual: unknown, expected: unknown) {
  const a = show(actual)
  const e = show(expected)
  check(label, a === e, a === e ? `(${a})` : `期望 ${e}，实际 ${a}`)
}

function show(v: unknown): string {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map((x) => show(x)).join('、')
  return JSON.stringify(v)
}

const seed = seedData()
const nameOf = (d: AppData, id: string) => d.people.find((p) => p.id === id)?.name ?? id
/** 休息类型只有三态 */
const LEAVE_TYPES = ['调休', '调半', '休假']
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 行键集合：迁移后的 dayPlans 的 key 必须落在这个集合里 */
const rowKeysOf = (d: AppData) => new Set(buildTableRows(d.posts).map((r) => r.key))

/* ------------------------------------------------------------------ *
 * 老版本样例
 * ------------------------------------------------------------------ */

/** 最小可用的旧人员 */
const OLD_PEOPLE = ['甲', '乙', '丙', '丁', '戊', '己', '庚'].map((name, i) => ({
  id: `p${i + 1}`,
  name,
  order: i + 1,
  pool: 'main',
  teamId: i % 2 === 0 ? 'A' : 'B',
  canLead: i === 0,
  allowedPostIds: null,
  fixedPostId: null,
  restWeekday: null,
  active: true,
}))

/** v6：位次槽位数组的旧形状 + 旧「机动」岗 post_7 + 旧休假记录 + 台账 */
const V6: Record<string, any> = {
  version: 6,
  settings: {
    orgName: '综合班组',
    startDate: '2026-11-23',
    minDailyHeadcount: 8,
    firstTeam: 'A',
    restQuotaDays: 8,
  },
  people: OLD_PEOPLE,
  posts: [
    ...seed.posts,
    { id: 'post_7', name: '机动', capacity: 0, saturdayCapacity: 0, color: '#888888' },
  ],
  teams: [
    { id: 'A', name: 'A组', memberIds: ['p1', 'p2', 'p3'] },
    { id: 'B', name: 'B组', memberIds: ['p4', 'p5', 'p6', 'p7'] },
  ],
  // 环位 6 人 + 机动池 1 人：迁移后补齐到 7 个环位（与种子数据同形，便于验证幂等）
  ring: { anchorDate: '2026-11-30', members: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'], standby: ['p7'] },
  days: {},
  dayLabels: {},
  dayLeaders: {},
  dayPlans: {
    '2026-12-01': {
      post_1: ['p1'],
      post_2: ['p2', 'p3'],
      post_3: ['p4', null],
      post_7: ['p5'],
      post_9: ['p6'],
      post_8: ['p7'],
      post_x: ['p1'], // 不存在的岗位，迁移后应被丢掉
    },
  },
  leaves: [
    { id: 'lv1', personId: 'p1', type: '调休半天', start: '2026-12-01', end: '2026-12-01' },
    { id: 'lv2', personId: 'p2', type: '补休', start: '2026-12-02', end: '2026-12-04' },
    { id: 'lv3', personId: 'p3', type: '年假', start: '2026-12-07', end: '2026-12-07' },
    { id: 'lv4', personId: 'p4', type: '病假', start: '2026-12-08', end: '2026-12-08' },
    { id: 'lv5', personId: 'p5', type: '事假', start: '2026-12-09', end: '2026-12-09' },
    { id: 'lv6', personId: 'p6', type: '其他', start: '2026-12-10', end: '2026-12-10' },
    { id: 'lv7', personId: 'p7', type: '调休', start: '2026-12-11', end: '2026-12-11' },
  ],
  ledger: [{ id: 'lg1', personId: 'p1', date: '2026-12-01', days: 1, reason: '调休' }],
  archivedWeeks: [],
}

/** v1：字段最少，只有名单 / 岗位 / 日期状态 / 休假区间 / 台账 */
const V1: Record<string, any> = {
  version: 1,
  settings: { orgName: '综合班组', startDate: '2026-11-16' },
  people: [
    {
      id: 'p1',
      name: '甲',
      order: 1,
      allowedPostIds: [],
      saturdayOnly: false,
      fixedPostId: null,
      active: true,
    },
  ],
  posts: [{ id: 'post_1', name: '一号台', capacity: 1 }],
  days: {},
  dayPosts: {},
  leaves: [{ id: 'lv1', personId: 'p1', type: '年假', start: '2026-11-16', end: '2026-11-18' }],
  ledger: [{ id: 'lg1', personId: 'p1', date: '2026-11-16', days: 3 }],
}

/** v2：v1 补齐默认值后的形状 */
const V2: Record<string, any> = { ...JSON.parse(JSON.stringify(V1)), version: 2 }

/** v3：岗位重组前，休假/台账还是旧模型 */
const V3: Record<string, any> = {
  version: 3,
  settings: {
    orgName: '综合班组',
    startDate: '2026-11-16',
    restQuotaDays: 8,
    minDailyHeadcount: 8,
    supportSlots: 2,
    crewAlternate: true,
  },
  people: [{ id: 'p1', name: '甲', order: 1, pool: 'main', allowedPostIds: [], fixedPostId: null, active: true }],
  posts: [{ id: 'post_1', name: '一号台', capacity: 1, saturdayCapacity: 1 }],
  crews: [
    { id: 'A', name: '甲组' },
    { id: 'B', name: '乙组' },
  ],
  days: {},
  dayPlans: { '2026-11-16': { post_1: ['p1'] } },
  leaves: [{ id: 'lv1', personId: 'p1', type: '年假', start: '2026-11-16', end: '2026-11-18' }],
  ledger: [{ id: 'lg1', personId: 'p1', date: '2026-11-16', days: 3 }],
}

/** v4：v3 之后、环与周六编制之前 */
const V4: Record<string, any> = {
  ...JSON.parse(JSON.stringify(V3)),
  version: 4,
  posts: seed.posts,
  dayPlans: { '2026-11-16': { post_2: ['p1', 'p2'] } },
}

/** v5：真实用户升上来的数据（没有环、没有休息登记） */
const V5: Record<string, any> = (() => {
  const raw = JSON.parse(JSON.stringify(seed))
  raw.version = 5
  raw.settings.startDate = '2026-11-16'
  raw.settings.firstTeam = 'A'
  raw.settings.restQuotaDays = 8
  delete raw.ring
  raw.leaves = []
  raw.dayPlans = {}
  raw.ledger = [{ id: 'lg1', personId: raw.people[0].id, date: '2026-11-30', days: 1 }]
  return raw
})()

const SAMPLES: Array<[string, Record<string, any>]> = [
  ['v1', V1],
  ['v2', V2],
  ['v3', V3],
  ['v4', V4],
  ['v5', V5],
  ['v6', V6],
]

console.log('=== 1. 各老版本迁移后都是 version 7 ===')
{
  for (const [label, raw] of SAMPLES) {
    const out = migrate(raw)
    eq(`${label} → version 7`, out.version, 7)
  }
}

console.log('\n=== 2. v6 → v7：位次槽位数组变行级袋子 ===')
{
  const out = migrate(V6)
  const plan = out.dayPlans['2026-12-01'] ?? {}

  eq('受理岗的两人拆成两行', [plan['post_2#0'], plan['post_2#1']], [['p2'], ['p3']])
  eq('校对岗只留第一位（第二位是空槽）', [plan['post_3#0'], plan['post_3#1']], [['p4'], undefined])
  eq('整岗一行（512 柜台）整条数组搬过去', plan['post_8'], ['p7'])
  eq('旧 post_7（机动）并入 107 机动 post_9', plan['post_9'], ['p6', 'p5'])
  eq('一位号整岗一行原样搬过去', plan['post_1'], ['p1'])
  eq('不存在的岗位被丢掉', plan['post_x'], undefined)
  eq(
    'dayPlans 的每个 key 都是行键',
    [...Object.keys(plan)].filter((k) => !rowKeysOf(out).has(k)),
    [],
  )
  eq('旧「机动」岗 post_7 不再出现在岗位表里', out.posts.some((p) => p.id === 'post_7'), false)
  eq('岗位表仍是 8 个', out.posts.length, 8)
}

console.log('\n=== 3. v6 → v7：休假记录拆单日、类型归一 ===')
{
  const out = migrate(V6)
  const leaves = out.leaves
  eq('跨天的记录按天拆开后总条数', leaves.length, 9)

  const half = leaves.find((l) => l.id === 'lv1')
  eq('「调休半天」→ 调半', half?.type, '调半')
  eq('调半的那一天', half?.date, '2026-12-01')

  const borrow = leaves.filter((l) => l.personId === 'p2')
  eq('「补休」跨 3 天 → 拆成 3 条单日记录', borrow.length, 3)
  eq('「补休」→ 调休', [...new Set(borrow.map((l) => l.type))], ['调休'])
  eq('拆开后的日期逐天递增', borrow.map((l) => l.date), ['2026-12-02', '2026-12-03', '2026-12-04'])

  const byType = (personId: string) => leaves.filter((l) => l.personId === personId).map((l) => l.type)
  eq('「年假」→ 休假', byType('p3'), ['休假'])
  eq('「病假」→ 休假', byType('p4'), ['休假'])
  eq('「事假」→ 休假', byType('p5'), ['休假'])
  eq('「其他」→ 休假', byType('p6'), ['休假'])
  eq('「调休」原样保留', byType('p7'), ['调休'])

  check(
    '每条记录的 type 都是三态之一',
    leaves.every((l) => LEAVE_TYPES.includes(l.type)),
    `(${leaves.map((l) => l.type).join('、')})`,
  )
  check(
    '每条记录都有 YYYY-MM-DD 的 date',
    leaves.every((l) => DATE_RE.test(l.date)),
    `(${leaves.filter((l) => !DATE_RE.test(l.date)).length} 条不合规)`,
  )
  check(
    '记录里不再有 start / end 跨天字段',
    leaves.every((l) => (l as any).start === undefined && (l as any).end === undefined),
  )
}

console.log('\n=== 4. 台账与月度额度整套丢弃 ===')
{
  for (const [label, raw] of SAMPLES) {
    const out = migrate(raw) as any
    check(`${label}：out.ledger === undefined`, out.ledger === undefined, `(${out.ledger})`)
    check(
      `${label}：out.settings.restQuotaDays === undefined`,
      out.settings.restQuotaDays === undefined,
      `(${out.settings.restQuotaDays})`,
    )
  }
}

console.log('\n=== 5. 迁移结果再跑一遍 normalize() 应保持不变 ===')
{
  for (const [label, raw] of SAMPLES) {
    const out = migrate(raw)
    const again = normalize(JSON.parse(JSON.stringify(out)) as Record<string, any>)
    check(`${label}：迁移结果幂等`, JSON.stringify(out) === JSON.stringify(again))
  }
}

console.log('\n=== 6. 老版本各自的关键转换 ===')
{
  // v1：跨天年假按天拆开
  const v1 = migrate(V1)
  eq('v1 的跨天年假拆成 3 条单日记录', v1.leaves.map((l) => l.date), ['2026-11-16', '2026-11-17', '2026-11-18'])
  eq('v1 的年假 → 休假', [...new Set(v1.leaves.map((l) => l.type))], ['休假'])
  eq('v1 的旧手工覆盖被丢弃', Object.keys(v1.dayPlans), [])
  eq('v1 迁移后岗位补齐到 8 个', v1.posts.length, 8)

  // v2
  const v2 = migrate(V2)
  eq('v2 → version 7', v2.version, 7)
  eq('v2 的跨天年假同样拆成 3 条', v2.leaves.length, 3)

  // v3：岗位模型换过，旧覆盖必须丢弃
  const v3 = migrate(V3)
  eq('v3 的旧手工覆盖被丢弃（岗位模型变了）', Object.keys(v3.dayPlans), [])
  eq('v3 迁移后岗位补齐到 8 个', v3.posts.length, 8)
  eq('v3 迁移后轮转环按名单补齐（1 人名单 → 1 个环位）', v3.ring.members, ['p1'])
  eq('v3 迁移后机动池为空', v3.ring.standby, [])
  eq('v3 的休假拆成 3 条', v3.leaves.length, 3)

  // v4：岗位模型已经是新的，旧覆盖按行键拆开
  const v4 = migrate(V4)
  eq('v4 的旧覆盖按位次拆行', v4.dayPlans['2026-11-16'], { 'post_2#0': ['p1'], 'post_2#1': ['p2'] })
  eq(
    'v4 的 dayPlans key 都是行键',
    Object.keys(v4.dayPlans['2026-11-16'] ?? {}).filter((k) => !rowKeysOf(v4).has(k)),
    [],
  )

  // v5：轮转环、值班组起点、起始日
  const v5 = migrate(V5)
  eq('v5 → version 7', v5.version, 7)
  eq('v5 补齐 7 人轮转环', v5.ring.members.length, 7)
  eq(
    'v5 的轮转环 = 当前基准',
    v5.ring.members.map((id) => nameOf(v5, id)).join('、'),
    '杨雯、杨娟、林丽雯、汪甜、耿园园、贺夏炎、周娟',
  )
  eq(
    'v5 的机动池 = 朱婕、王玉花、陈静静',
    v5.ring.standby.map((id) => nameOf(v5, id)).join('、'),
    '朱婕、王玉花、陈静静',
  )
  eq('v5 的值班组起点改为 B', v5.settings.firstTeam, 'B')
  eq('v5 的排班起始日对齐 2026-11-23', v5.settings.startDate, '2026-11-23')
  check('v5 的轮休日清空（轮休功能已取消）', v5.people.every((p) => !p.restWeekday))
  check(
    'v5 只保留「拍照」这一个固定岗',
    v5.people.every((p) => !p.fixedPostId || p.fixedPostId === 'post_5'),
    `(${v5.people.filter((p) => p.fixedPostId).map((p) => `${nameOf(v5, p.id)}:${p.fixedPostId}`).join('、') || '无'})`,
  )
}

console.log('\n=== 7. 空白数据 blankData() ===')
{
  const blank = blankData(seed)
  eq('人清空', blank.people.length, 0)
  eq('岗位保留', blank.posts.length, 8)
  eq('leaves 为空', blank.leaves.length, 0)
  eq('dayPlans 为空', Object.keys(blank.dayPlans).length, 0)
  eq('轮转环清空', blank.ring.members.length, 0)
  eq('班组成员清空', blank.teams.every((t) => t.memberIds.length === 0), true)
  eq('版本仍是 7', blank.version, 7)
}

console.log('\n=== 8. 种子数据 seedData() ===')
{
  eq('version = 7', seed.version, 7)
  eq('岗位 8 个', seed.posts.length, 8)
  eq('行 10 行', buildTableRows(seed.posts).length, 10)
  eq('leaves 里每条 type 都是三态之一', seed.leaves.every((l) => LEAVE_TYPES.includes(l.type)), true)
  check(
    'leaves 里每条 date 都是 YYYY-MM-DD',
    seed.leaves.every((l) => DATE_RE.test(l.date)),
    `(${seed.leaves.length} 条)`,
  )
  eq('dayPlans 为空', Object.keys(seed.dayPlans).length, 0)
  eq('没有 restQuotaDays 字段', (seed.settings as any).restQuotaDays, undefined)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('未通过的断言：')
  for (const f of failures) console.log(`  - ${f}`)
  throw new Error(`${fail} 项断言未通过`)
}
