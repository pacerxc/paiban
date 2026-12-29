/* 排班模型与规则引擎回归测试（v7 行级模型 + 三态休息） */
import * as XLSX from 'xlsx'
import { seedData } from './src/lib/store'
import {
  planDay,
  planRange,
  restRowOf,
  restWeekdayIds,
  dutyTeamOf,
  isOnLeave,
} from './src/lib/scheduler'
import { checkRules } from './src/lib/rules'
import { restStats, restBreakdown, daysOfType, restTagOf } from './src/lib/leave'
import { buildWeekWorkbook } from './src/lib/excel'
import { buildTableRows } from './src/lib/rowOrder'
import type { AppData } from './src/types'

const data: AppData = seedData()

let pass = 0
let fail = 0
const failures: string[] = []

/** 断言：ok 为真则通过；extra 用来补充上下文（失败时应说明期望与实际） */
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

/** 某人当天所在岗位 id */
const nameOf = (d: AppData, id: string) => d.people.find((p) => p.id === id)?.name ?? id
const idOf = (d: AppData, name: string) => d.people.find((p) => p.name === name)?.id ?? name
const clone = (d: AppData): AppData => JSON.parse(JSON.stringify(d)) as AppData

/** 某人当天所在的行键 */
function rowOfPerson(d: AppData, date: string, personId: string): string | null {
  const plan = planDay(d, date)
  for (const [key, list] of plan.byRow) if (list.includes(personId)) return key
  return null
}

const MON = '2026-11-30'
const SAT = '2026-12-05'
const SUN = '2026-12-06'
const WEEK = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']

console.log('=== 1. 行序基准：10 行，行键 = 岗位 id 或 岗位 id#位次 ===')
{
  const rows = buildTableRows(data.posts)
  eq(
    '行键顺序 = 101 → 102/103 → 104/105 → 106 → 填表 → 107 → 拍照 → 512',
    rows.map((r) => r.key),
    ['post_1', 'post_2#0', 'post_2#1', 'post_3#0', 'post_3#1', 'post_4', 'post_6', 'post_9', 'post_5', 'post_8'],
  )
  eq(
    '行标签顺序 = 101（复印）…512 柜台',
    rows.map((r) => r.label),
    [
      '101（复印）',
      '102（受理）',
      '103（受理）',
      '104（校对）',
      '105（扫描）',
      '106（后台、巡岗）',
      '填表',
      '107（边境证）',
      '拍照',
      '512 柜台',
    ],
  )
  eq('行数 = 10', rows.length, 10)
  eq('拆成多位的岗位每行编制 1 人', rows.filter((r) => r.slot !== null).map((r) => r.capacity), [1, 1, 1, 1])
  eq(
    '整岗一行的键就是岗位 id',
    rows.filter((r) => r.slot === null).map((r) => r.key),
    ['post_1', 'post_4', 'post_6', 'post_9', 'post_5', 'post_8'],
  )
  check('512 是独立行（counter）', rows.find((r) => r.key === 'post_8')?.counter === true)
  check('107 机动编制 0 = 人数不限', rows.find((r) => r.key === 'post_9')?.capacity === 0)
  check('拆行岗位的 slot 依次是 0/1', rows.filter((r) => r.slot !== null).map((r) => r.slot).join(',') === '0,1,0,1')
}

console.log('\n=== 2. 自动排班：工作日（2026-11-30）的行键、人数与人名 ===')
{
  const plan = planDay(data, MON)
  eq('工作日类型 = weekday', plan.type, 'weekday')
  check('工作日上班', plan.working === true)
  eq(
    '10 行的行键与人数',
    [...plan.byRow].map(([k, v]) => `${k}:${v.length}`),
    [
      'post_1:1',
      'post_2#0:1',
      'post_2#1:1',
      'post_3#0:1',
      'post_3#1:1',
      'post_4:1',
      'post_6:1',
      'post_9:2',
      'post_5:1',
      'post_8:3',
    ],
  )
  eq(
    '核心位次的人名 = 当周轮转环',
    ['post_1', 'post_2#0', 'post_2#1', 'post_3#0', 'post_3#1', 'post_4', 'post_6', 'post_5'].map(
      (k) => `${k}=${(plan.byRow.get(k) ?? []).map((id) => nameOf(data, id)).join('、')}`,
    ),
    [
      'post_1=杨雯',
      'post_2#0=杨娟',
      'post_2#1=林丽雯',
      'post_3#0=汪甜',
      'post_3#1=耿园园',
      'post_4=贺夏炎',
      'post_6=周娟',
      'post_5=颜贞贞',
    ],
  )
  eq(
    '107 机动行 = 机动池顺序倒序（朱婕、王玉花 → 王玉花、朱婕）',
    (plan.byRow.get('post_9') ?? []).map((id) => nameOf(data, id)),
    ['王玉花', '朱婕'],
  )
  eq(
    '512 柜台行 = 柜台常驻人员（唐小雨当天休假，不在岗）',
    (plan.byRow.get('post_8') ?? []).map((id) => nameOf(data, id)),
    ['艾丽娜', '查云', '顾彬彬'],
  )
  eq('当天在岗人数（不含 512）', plan.onDuty, 10)
  eq('当天核心位次满 8', plan.coreOnDuty, 8)
  eq('值班组长 = 杨娟', plan.leaderId ? nameOf(data, plan.leaderId) : null, '杨娟')
}

console.log('\n=== 3. 一人一天只上一个岗位 ===')
{
  const plan = planDay(data, MON)
  const seen = new Map<string, string[]>()
  for (const [key, list] of plan.byRow) {
    for (const id of list) seen.set(id, [...(seen.get(id) ?? []), key])
  }
  check(
    '同一个人不会出现在两行里',
    [...seen.values()].every((keys) => keys.length === 1),
    `（重复 ${[...seen.values()].filter((k) => k.length > 1).length} 处）`,
  )
  eq('byPerson 与 byRow 一致', plan.byPerson.get(idOf(data, '杨娟')), 'post_2')
  eq('杨娟所在的行键', rowOfPerson(data, MON, idOf(data, '杨娟')), 'post_2#0')

  // 整周逐天检查
  let dupDays = 0
  for (const date of WEEK) {
    const p = planDay(data, date)
    const count = new Map<string, number>()
    for (const list of p.byRow.values()) for (const id of list) count.set(id, (count.get(id) ?? 0) + 1)
    if ([...count.values()].some((n) => n > 1)) dupDays++
  }
  check('整周逐天都没有人上两个岗', dupDays === 0, `（重复 ${dupDays} 天）`)
  eq('整周 planRange 行数 = 5', planRange(data, WEEK).size, 5)
}

console.log('\n=== 4. 工作日没有「休」标签 ===')
{
  const plan = planDay(data, MON)
  const restRow = restRowOf(data, plan)
  check('休息行里不存在 tag = 休', restRow.every((e) => e.tag !== '休'), `（${restRow.length} 条）`)
  eq(
    '休息行只有登记了休息的人',
    restRow.map((e) => `${nameOf(data, e.id)}:${e.tag}`),
    ['陈静静:休假', '唐小雨:休假'],
  )
  check('工作日 resting 为空（107 机动把人都吸收了）', plan.resting.length === 0, `(${plan.resting.length} 人)`)
  check('工作日不出现 kind = off', restRow.every((e) => e.kind !== 'off'))
}

console.log('\n=== 5. 周六：值班组整组上岗，非值班组标签「休」 ===')
{
  const sat = planDay(data, SAT)
  eq('周六类型 = duty', sat.type, 'duty')
  eq('12-05 值班组 = A 组', dutyTeamOf(data, SAT), 'A')
  eq('周六核心位次满 8', sat.coreOnDuty, 8)
  eq(
    '周六位次与值班组顺序一致',
    ['post_1', 'post_2#0', 'post_2#1', 'post_3#0', 'post_3#1', 'post_4', 'post_6', 'post_5'].map(
      (k) => `${k}=${(sat.byRow.get(k) ?? []).map((id) => nameOf(data, id)).join('、')}`,
    ),
    [
      'post_1=朱婕',
      'post_2#0=杨娟',
      'post_2#1=耿园园',
      'post_3#0=林丽雯',
      'post_3#1=查云',
      'post_4=贺夏炎',
      'post_6=艾丽娜',
      'post_5=颜贞贞',
    ],
  )
  check('周六没有 107 机动', (sat.byRow.get('post_9') ?? []).length === 0)
  check('周六没有 512 柜台', (sat.byRow.get('post_8') ?? []).length === 0)
  const satRest = restRowOf(data, sat)
  check(
    '周六非值班组的人标签是「休」',
    satRest.length === 7 && satRest.every((e) => e.tag === '休' && e.kind === 'off'),
    `(${satRest.map((e) => nameOf(data, e.id)).join('、')})`,
  )
  const dutyIds = new Set(data.teams.find((t) => t.id === 'A')!.memberIds)
  check(
    '值班组全员在岗、不在休息行里',
    satRest.every((e) => !dutyIds.has(e.id)),
  )
}

console.log('\n=== 6. 周日：全员放假，标签「休」 ===')
{
  const sun = planDay(data, SUN)
  check('周日不排班（working = false）', sun.working === false)
  eq('周日类型 = off', sun.type, 'off')
  check('周日所有行都空', [...sun.byRow.values()].every((list) => list.length === 0))
  eq('周日没有人在岗', sun.onDuty, 0)
  const sunRest = restRowOf(data, sun)
  const activeCount = data.people.filter((p) => p.active).length
  check(
    '周日全员标签是「休」',
    sunRest.length === activeCount && sunRest.every((e) => e.tag === '休' && e.kind === 'off'),
    `(${sunRest.length} / ${activeCount} 人)`,
  )
}

console.log('\n=== 7. 休息三态：调休 / 调半 / 休假 ===')
{
  const d = clone(data)
  const zhou = idOf(d, '周娟')
  const tagOn = (date: string) => restRowOf(d, planDay(d, date)).find((e) => e.id === zhou)

  d.leaves = [{ id: 'lv1', personId: zhou, type: '休假', date: MON }]
  eq('登记「休假」→ 休息行标签 = 休假', tagOn(MON)?.tag, '休假')
  eq('登记「休假」→ kind = leave', tagOn(MON)?.kind, 'leave')
  check('休假当天算在岗之外', planDay(d, MON).onLeavePersonIds.includes(zhou))

  d.leaves = [{ id: 'lv2', personId: zhou, type: '调半', date: MON }]
  eq('登记「调半」→ 休息行标签 = 调半', tagOn(MON)?.tag, '调半')
  eq('登记「调半」→ kind = leave', tagOn(MON)?.kind, 'leave')

  d.leaves = [{ id: 'lv3', personId: zhou, type: '调休', date: MON }]
  eq('登记「调休」→ 休息行标签 = 调休', tagOn(MON)?.tag, '调休')
  eq('调半折算 0.5 天，其余 1 天', [daysOfType('调半'), daysOfType('调休'), daysOfType('休假')], [0.5, 1, 1])
  eq('restTagOf 读回登记类型', restTagOf(d, zhou, MON), '调休')

  // 休假中的人被拖进岗位 = 转在岗
  const d2 = clone(data)
  d2.leaves = [{ id: 'lv4', personId: zhou, type: '休假', date: MON }]
  d2.dayPlans[MON] = { post_1: [zhou] }
  const p2 = planDay(d2, MON)
  eq('休假中拖进岗位 = 转在岗', p2.byPerson.get(zhou), 'post_1')
  check('转在岗后不再出现在休息行里', !restRowOf(d2, p2).some((e) => e.id === zhou))
  check('转在岗后不算「休假期间仍被排班」', isOnLeave(d2, zhou, MON) && !p2.onLeavePersonIds.includes(zhou))
}

console.log('\n=== 8. 统计口径：唯一判据是休息行上的标识 ===')
{
  const d = clone(data)
  const zhou = idOf(d, '周娟')
  d.leaves = [
    { id: 's1', personId: zhou, type: '调休', date: MON },
    { id: 's2', personId: zhou, type: '调半', date: '2026-12-01' },
    { id: 's3', personId: zhou, type: '休假', date: '2026-12-02' },
  ]
  // 2026-12-05 周六：周娟不在值班组 → 标签「休」，不计入任何一类
  const stats = restStats(d, [MON, '2026-12-01', '2026-12-02', SAT])
  const row = stats.find((s) => s.personId === zhou)!
  eq('调休次数 = 2（调休 + 调半）', row.adjustCount, 2)
  eq('调休天数 = 1.5（调半按 0.5 天）', row.adjustDays, 1.5)
  eq('休假次数 = 1', row.leaveCount, 1)
  eq('休假天数 = 1', row.leaveDays, 1)
  eq(
    '明细逐条对应状态栏上的标签',
    row.details.map((x) => `${x.date}:${x.type}:${x.days}`),
    ['2026-11-30:调休:1', '2026-12-01:调半:0.5', '2026-12-02:休假:1'],
  )
  const satTag = restRowOf(d, planDay(d, SAT)).find((e) => e.id === zhou)
  eq('周六周娟的标签 = 休', satTag?.tag, '休')
  check('「休」不计入任何统计', row.adjustCount === 2 && row.leaveCount === 1)

  // 轮休（固定轮休日）标签是「调休」，也要计入调休组
  const d2 = clone(data)
  const yang = d2.people.find((p) => p.name === '杨雯')!
  yang.restWeekday = 0 // 周一
  const row2 = restStats(d2, [MON]).find((s) => s.personId === yang.id)!
  eq('固定轮休日计入调休组：次数 1', row2.adjustCount, 1)
  eq('固定轮休日计入调休组：天数 1', row2.adjustDays, 1)
  eq('固定轮休日不计入休假组', row2.leaveCount, 0)

  const bd = restBreakdown(d, zhou, [MON, '2026-12-01', '2026-12-02', SAT, SUN])
  eq('休息天数拆分：周日 1 天', bd.sunday, 1)
  eq('休息天数拆分：闲置（标签「休」）1 天', bd.idle, 1)
  eq('休息天数拆分：带标签的休息 2.5 天', bd.rest, 2.5)
}

console.log('\n=== 9. 超编只提醒，不拦截 ===')
{
  const d = clone(data)
  d.settings.minDailyHeadcount = 0 // 只看超编这一条，把在岗人数告警关掉
  const people = ['周娟', '杨雯', '林丽雯'].map((n) => idOf(d, n))
  d.dayPlans[MON] = { 'post_2#0': [people[0], people[1]], 'post_2#1': [people[2]] }
  const vs = checkRules(d, [MON])
  console.log(vs.map((v) => `    [${v.level}] ${v.title} —— ${v.rule}`).join('\n') || '    （无违规）')
  const over = vs.find((v) => v.rule.includes('超编'))
  check('检出「超编」提醒', !!over, over ? `(${over.title})` : '')
  eq('超编的级别是 warn', over?.level, 'warn')
  eq('超编不是 error', vs.some((v) => v.level === 'error' && v.rule.includes('超编')), false)
  check('这一天没有 error 级违规', vs.every((v) => v.level !== 'error'))
  eq('超编提示带人数与编制', over?.title, '11/30 周一 · 受理 3 人（编制 2 人）')
  eq('超编提示给出可执行建议', (over?.fix ?? '').length > 4, true)
}

console.log('\n=== 10. 固定轮休日：不在岗、标签「调休」、kind = rest ===')
{
  const d = clone(data)
  const yang = d.people.find((p) => p.name === '杨雯')!
  yang.restWeekday = 0 // 周一
  check('restWeekdayIds 认到这一天', restWeekdayIds(d, MON).has(yang.id))
  const plan = planDay(d, MON)
  check('轮休的人不在任何行里', ![...plan.byRow.values()].some((list) => list.includes(yang.id)))
  eq('轮休的人出现在 restWeekdayPersonIds', plan.restWeekdayPersonIds, [yang.id])
  const entry = restRowOf(d, plan).find((e) => e.id === yang.id)
  eq('轮休标签 = 调休', entry?.tag, '调休')
  eq('轮休 kind = rest', entry?.kind, 'rest')
  check('轮休当天没有 error 级违规', checkRules(d, [MON]).every((v) => v.level !== 'error'))
  check('空缺位次由机动顶上（101 位换成机动池队首）', (plan.byRow.get('post_1') ?? []).length === 1)
}

console.log('\n=== 11. 行级手工覆盖：一行一个袋子，行内人数不限 ===')
{
  const d = clone(data)
  const wang = idOf(d, '王玉花')
  d.dayPlans['2026-12-01'] = { 'post_2#0': [wang] }
  const plan = planDay(d, '2026-12-01')
  eq('覆盖生效：post_2#0 就是这个人', plan.byRow.get('post_2#0'), [wang])
  check('覆盖生效被标记', plan.overriddenPlan === true)
  eq(
    '未列出的行按空处理（整日替换）',
    [...plan.byRow].filter(([k]) => k !== 'post_2#0').map(([k, v]) => `${k}:${v.length}`),
    ['post_1:0', 'post_2#1:0', 'post_3#0:0', 'post_3#1:0', 'post_4:0', 'post_6:0', 'post_9:0', 'post_5:0', 'post_8:0'],
  )
  eq('byPerson 里他在受理岗', plan.byPerson.get(wang), 'post_2')
  eq('覆盖当天没有自动排进来的人', plan.onDuty, 1)

  // 行内人数不限：编制只作提示
  const d2 = clone(data)
  const three = ['周娟', '杨雯', '林丽雯'].map((n) => idOf(d2, n))
  d2.dayPlans['2026-12-02'] = { 'post_2#0': three }
  eq('一行里放 3 个人都保留', planDay(d2, '2026-12-02').byRow.get('post_2#0'), three)
}

console.log('\n=== 12. 行序基准在归档 xlsx 里一致 ===')
{
  const EXPECTED = buildTableRows(data.posts).map((r) => r.label)
  const wb = buildWeekWorkbook(data, MON)
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets['周排班'], { header: 1 }) as string[][]
  const labels = aoa.slice(1, 1 + EXPECTED.length).map((r) => String(r[0]))
  eq('归档 xlsx 的行标签与周表一致', labels, EXPECTED)
  eq('归档 xlsx 表头 = 岗位 + 7 天', aoa[0].length, 8)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail > 0) {
  console.log('未通过的断言：')
  for (const f of failures) console.log(`  - ${f}`)
  throw new Error(`${fail} 项断言未通过`)
}
