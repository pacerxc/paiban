/**
 * 拖拽改排的单元测试（lib/rowEdit.ts）。
 *
 * 覆盖 12-29 定稿的拖拽规则：
 * - 拖到姓名上 = 两人对调
 * - 拖到空处 = 移动，原格空出来
 * - 拖进休息行 = 当天调休
 * - 休假中的人拖进岗位 = 转在岗
 * - 工作日不允许出现「休」（离开休息行的人进机动岗）
 * - 编制只作提示，不拦截
 */
import { applyMove, moveTo, setRest } from './src/lib/rowEdit'
import type { DayEditState } from './src/lib/rowEdit'

let pass = 0
let fail = 0
const failures: string[] = []

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    pass += 1
    console.log(`  ✓ ${name}`)
  } else {
    fail += 1
    failures.push(`${name}${detail ? ` —— ${detail}` : ''}`)
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`)
  }
}

const D1 = '2027-01-04'
const D2 = '2027-01-05'

/** 造一天的状态：行键 -> 人；rest = 休息登记 */
function day(opts: {
  rows?: Record<string, string[]>
  rest?: Record<string, string>
  working?: boolean
  flexRowKey?: string | null
}): DayEditState {
  const rows = new Map<string, string[]>()
  for (const [k, v] of Object.entries(opts.rows ?? {})) rows.set(k, [...v])
  const rest = new Map<string, '调休' | '调半' | '休假'>()
  for (const [k, v] of Object.entries(opts.rest ?? {})) {
    rest.set(k, v as '调休' | '调半' | '休假')
  }
  return {
    rows,
    rest,
    working: opts.working ?? true,
    flexRowKey: opts.flexRowKey === undefined ? 'post_9' : opts.flexRowKey,
  }
}

function days(a: DayEditState, b?: DayEditState): Map<string, DayEditState> {
  const m = new Map<string, DayEditState>()
  m.set(D1, a)
  if (b) m.set(D2, b)
  return m
}

function at(d: DayEditState, rowKey: string): string[] {
  return d.rows.get(rowKey) ?? []
}

console.log('\n=== 1. 同行对调 ===')
{
  const d = day({ rows: { post_1: ['甲', '乙', '丙'] } })
  applyMove(days(d), {
    personId: '甲',
    from: { at: 'row', date: D1, rowKey: 'post_1', index: 0 },
    to: { at: 'row', date: D1, rowKey: 'post_1', index: 1 },
    targetPersonId: '乙',
  })
  check('甲乙在同行内互换位置', at(d, 'post_1')[0] === '乙' && at(d, 'post_1')[1] === '甲', at(d, 'post_1').join(','))
  check('丙不受影响', at(d, 'post_1')[2] === '丙', at(d, 'post_1').join(','))
}

console.log('\n=== 2. 跨行对调 ===')
{
  const d = day({ rows: { post_1: ['甲'], post_2: ['乙'] } })
  applyMove(days(d), {
    personId: '甲',
    from: { at: 'row', date: D1, rowKey: 'post_1', index: 0 },
    to: { at: 'row', date: D1, rowKey: 'post_2', index: 0 },
    targetPersonId: '乙',
  })
  check('甲去了 post_2', at(d, 'post_2')[0] === '甲', at(d, 'post_2').join(','))
  check('乙去了 post_1', at(d, 'post_1')[0] === '乙', at(d, 'post_1').join(','))
}

console.log('\n=== 3. 拖到空处 = 移动 ===')
{
  const d = day({ rows: { post_1: ['甲'], post_2: [] } })
  applyMove(days(d), {
    personId: '甲',
    from: { at: 'row', date: D1, rowKey: 'post_1', index: 0 },
    to: { at: 'row', date: D1, rowKey: 'post_2', index: null },
    targetPersonId: null,
  })
  check('甲到了 post_2', at(d, 'post_2')[0] === '甲')
  check('post_1 原格空出来', at(d, 'post_1').length === 0, at(d, 'post_1').join(','))
}

console.log('\n=== 4. 拖进休息行 = 当天调休 ===')
{
  const d = day({ rows: { post_1: ['甲'] } })
  applyMove(days(d), {
    personId: '甲',
    from: { at: 'row', date: D1, rowKey: 'post_1', index: 0 },
    to: { at: 'rest', date: D1, tag: '调休' },
    targetPersonId: null,
  })
  check('岗位行空出来', at(d, 'post_1').length === 0)
  check('休息登记是调休', d.rest.get('甲') === '调休', String(d.rest.get('甲')))
}

console.log('\n=== 5. 从休息行拖回岗位 = 转在岗 ===')
{
  const d = day({ rows: { post_1: [] }, rest: { 甲: '休假' } })
  applyMove(days(d), {
    personId: '甲',
    from: { at: 'rest', date: D1, tag: '休假' },
    to: { at: 'row', date: D1, rowKey: 'post_1', index: null },
    targetPersonId: null,
  })
  check('甲到了岗位', at(d, 'post_1')[0] === '甲')
  check('当天休息登记已删（转在岗）', !d.rest.has('甲'))
}

console.log('\n=== 6. 休假中的人拖进岗位 = 转在岗 ===')
{
  const d = day({ rows: { post_1: [] }, rest: { 甲: '调半' } })
  applyMove(days(d), {
    personId: '甲',
    from: { at: 'rest', date: D1, tag: '调半' },
    to: { at: 'row', date: D1, rowKey: 'post_1', index: null },
    targetPersonId: null,
  })
  check('甲在岗', at(d, 'post_1')[0] === '甲')
  check('调半记录已删', d.rest.size === 0, String(d.rest.size))
}

console.log('\n=== 7. 工作日离开休息行 = 进机动岗，不出现「休」 ===')
{
  const d = day({ rows: { post_1: [], post_9: ['乙'] }, rest: { 甲: '休假' } })
  applyMove(days(d), {
    personId: '甲',
    from: { at: 'rest', date: D1, tag: '休假' },
    to: { at: 'row', date: D1, rowKey: 'post_1', index: null },
    targetPersonId: null,
  })
  check('甲在岗位上', at(d, 'post_1')[0] === '甲')
  check('机动岗仍是原来的人', at(d, 'post_9').join(',') === '乙', at(d, 'post_9').join(','))
}

console.log('\n=== 8. 对调休息行里的人 = 状态也交换 ===')
{
  const d = day({ rows: { post_1: ['甲'] }, rest: { 乙: '调半' } })
  applyMove(days(d), {
    personId: '甲',
    from: { at: 'row', date: D1, rowKey: 'post_1', index: 0 },
    to: { at: 'rest', date: D1, tag: '调半' },
    targetPersonId: '乙',
  })
  check('甲接手了调半', d.rest.get('甲') === '调半', String(d.rest.get('甲')))
  check('乙去了甲的原位', at(d, 'post_1')[0] === '乙', at(d, 'post_1').join(','))
  check('乙不再是休息状态', !d.rest.has('乙'))
}

console.log('\n=== 9. 休息行内部对调 = 标签互换 ===')
{
  const d = day({ rows: {}, rest: { 甲: '调休', 乙: '休假' } })
  applyMove(days(d), {
    personId: '甲',
    from: { at: 'rest', date: D1, tag: '调休' },
    to: { at: 'rest', date: D1, tag: '休假' },
    targetPersonId: '乙',
  })
  check('甲变成休假', d.rest.get('甲') === '休假', String(d.rest.get('甲')))
  check('乙变成调休', d.rest.get('乙') === '调休', String(d.rest.get('乙')))
}

console.log('\n=== 10. 编制只作提示：一行可以放超过编制的人 ===')
{
  const d = day({ rows: { post_1: ['甲'] } })
  moveTo(days(d), D1, '乙', { at: 'row', rowKey: 'post_1' })
  moveTo(days(d), D1, '丙', { at: 'row', rowKey: 'post_1' })
  check('一行放了 3 个人', at(d, 'post_1').length === 3, at(d, 'post_1').join(','))
}

console.log('\n=== 11. 「＋」加人：原岗空出，不重复 ===')
{
  const d = day({ rows: { post_1: ['甲'], post_9: ['乙'] } })
  moveTo(days(d), D1, '乙', { at: 'row', rowKey: 'post_1' })
  check('乙转到 post_1', at(d, 'post_1').join(',') === '甲,乙', at(d, 'post_1').join(','))
  check('乙不在机动岗了', at(d, 'post_9').length === 0, at(d, 'post_9').join(','))
}

console.log('\n=== 12. 跨天拖动：两天的安排各自独立 ===')
{
  const a = day({ rows: { post_1: ['甲'] } })
  const b = day({ rows: { post_1: ['乙'] } })
  applyMove(days(a, b), {
    personId: '甲',
    from: { at: 'row', date: D1, rowKey: 'post_1', index: 0 },
    to: { at: 'row', date: D2, rowKey: 'post_1', index: null },
    targetPersonId: null,
  })
  check('第一天原格空出', at(a, 'post_1').length === 0)
  check('第二天两人都在', at(b, 'post_1').join(',') === '乙,甲', at(b, 'post_1').join(','))
}

console.log('\n=== 13. 标签循环：调休 → 调半 → 休假 ===')
{
  const d = day({ rows: {}, rest: { 甲: '调休' } })
  setRest(d, '甲', '调半')
  check('第一跳 调休→调半', d.rest.get('甲') === '调半')
  setRest(d, '甲', '休假')
  check('第二跳 调半→休假', d.rest.get('甲') === '休假')
}

console.log(`\n通过 ${pass} 条，失败 ${fail} 条`)
if (fail > 0) {
  console.log('未通过的断言：')
  for (const f of failures) console.log(`  - ${f}`)
  throw new Error(`${fail} 项断言未通过`)
}
