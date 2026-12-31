import type { AppData } from '../types'
import { addDays, parseISO } from './date'
import { planRange, restRowOf } from './scheduler'
import { buildTableRows } from './rowOrder'

/**
 * 把一周排班导出成一张黑白图片。
 *
 * 用途：打印或对着屏幕拍照后发出去，所以整套只保留黑 / 白 / 中灰三种色，
 * 不使用底纹、圆角、阴影和彩色块；靠字号与线条粗细区分层级。
 * 版式固定为纯线框：全白底、无底纹、线条最规整，拍照最不容易糊。
 */

interface Chip {
  name: string
  star?: boolean
  /** 休息行的状态标签（调休 / 调半 / 休假 / 休） */
  tag?: string
}

interface Row {
  label: string
  kind: 'post' | 'chip-rest'
  multi?: boolean
  cells: Chip[][]
}

interface Variant {
  title: string
  /** 表头区总高 */
  headH: number
  /** 岗位列宽 */
  labelW: number
  rowH: number
  multiRowH: number
  fontLabel: number
  fontName: number
  fontMultiName: number
  fontDow: number
  fontDate: number
  fontSub: number
  fontChip: number
  lineW: number
  outerW: number
  /** 表头浅灰底 */
  headFill: string
  /** 周末列淡灰底 */
  weekendFill: string
  /** 隔行淡灰（仅 c 用） */
  stripe: boolean
  /** 只在上下画线、不画竖线 */
  noVertical: boolean
}

const CONFIG: Variant = {
  title: '纯线框',
  headH: 72,
  labelW: 148,
  rowH: 34,
  multiRowH: 58,
  fontLabel: 13,
  fontName: 15,
  fontMultiName: 13,
  fontDow: 17,
  fontDate: 11,
  fontSub: 10,
  fontChip: 10,
  lineW: 1,
  outerW: 2.5,
  headFill: '#FFFFFF',
  weekendFill: '#FFFFFF',
  stripe: false,
  noVertical: false,
}

const SANS = (weight: number, size: number) =>
  `${weight} ${size}px "Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif`
const SERIF = (weight: number, size: number) =>
  `${weight} ${size}px "Source Han Serif SC","Noto Serif SC","STSong","SimSun",serif`

const INK = '#000000'
const SUB = '#4A4A4A'

function buildRows(data: AppData, weekStart: string, v: Variant) {
  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
  const plans = planRange(data, dates)
  const byId = new Map(data.people.map((p) => [p.id, p]))
  const nameOf = (id: string | null | undefined): string => (id && byId.get(id) ? byId.get(id)!.name : '')
  const working = dates.map((date) => {
    const plan = plans.get(date)
    return !!plan && plan.working
  })

  const specs = buildTableRows(data.posts)

  const postRows: Row[] = specs.map((spec) => ({
    label: spec.label,
    kind: 'post',
    multi: spec.multi,
    cells: dates.map((date) => {
      const plan = plans.get(date)
      if (!plan || !plan.working) return []
      // 行级模型：直接读这一行的人（机动岗的倒序已在底层做，这里不再翻转）
      const ids = plan.byRow.get(spec.key) ?? []
      return ids.map((id) => ({
        name: nameOf(id),
        star: plan.leaderId === id || plan.counterLeaderId === id,
      }))
    }),
  }))

  const rows: Row[] = [...postRows]

  // 休息行：只有一行，三种状态混排，每个人带上自己的标签
  const rest: Chip[][] = dates.map((date) => {
    const plan = plans.get(date)
    if (!plan || !plan.working) return []
    return restRowOf(data, plan).map((entry) => ({
      name: nameOf(entry.id),
      tag: entry.tag,
    }))
  })
  rows.push({ label: '休息', kind: 'chip-rest', cells: rest })

  // 表头副标题：优先用自定义状态文字（如「元旦」），否则按上班 / 放假
  const subs = dates.map((date, i) => {
    const custom = data.dayLabels?.[date]
    if (custom) return custom
    if (!working[i]) return '休息'
    const plan = plans.get(date)
    return plan && plan.type === 'duty' ? '值班' : ''
  })

  return { dates, rows, subs, working, v }
}

function rowHeight(row: Row, v: Variant, restH: number): number {
  if (row.kind === 'chip-rest') return restH
  return row.multi ? v.multiRowH : v.rowH
}

export function exportWeekImage(data: AppData, weekStart: string): void {
  const v = CONFIG
  const { dates, rows, subs, working } = buildRows(data, weekStart, v)

  const WEEK_W = 145
  const X0 = 24
  const LABEL_W = v.labelW
  const WIDTH = LABEL_W + WEEK_W * 7

  /** 休息行按最长的一列折行，行高随人数自动增高 —— 休息的人再多也全部画出来 */
  const LINE_H = v.fontChip + 6
  const CELL_PAD = 7
  const measure = document.createElement('canvas').getContext('2d')!
  const widthOf = (chip: Chip): number => {
    measure.font = SANS(600, v.fontChip)
    const nameW = measure.measureText(chip.name).width
    if (!chip.tag) return nameW
    measure.font = SANS(400, v.fontChip - 2)
    return nameW + 4 + measure.measureText(chip.tag).width
  }
  const restRowRef = rows.find((row) => row.kind === 'chip-rest')
  const restLayout: Chip[][][] = (restRowRef?.cells ?? []).map((chips) => {
    const maxW = WEEK_W - CELL_PAD * 2
    const lines: Chip[][] = []
    let line: Chip[] = []
    let used = 0
    for (const chip of chips) {
      const w = widthOf(chip)
      if (line.length && used + 6 + w > maxW) {
        lines.push(line)
        line = []
        used = 0
      }
      used += (line.length ? 6 : 0) + w
      line.push(chip)
    }
    if (line.length) lines.push(line)
    return lines
  })
  const restLines = Math.max(1, ...restLayout.map((lines) => lines.length))
  const restH = Math.max(v.rowH, restLines * LINE_H + 12)

  let body = 0
  for (const row of rows) body += rowHeight(row, v, restH)

  /** 表头高度按三行文字实际需要算，避免副标题被裁 */
  const hasSub = subs.some((s) => !!s)
  const headH =
    10 + v.fontDow + 4 + v.fontDate + (hasSub ? v.fontSub + 4 : 0) + 10

  const totalH = 40 + headH + body + 36

  const canvas = document.createElement('canvas')
  const SCALE = 2
  canvas.width = (WIDTH + X0 * 2) * SCALE
  canvas.height = totalH * SCALE
  const ctx = canvas.getContext('2d')!
  ctx.scale(SCALE, SCALE)
  ctx.textBaseline = 'middle'

  const FULL_W = WIDTH + X0 * 2

  // 纯白底：拍照不会出现灰雾
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, FULL_W, totalH)

  // 标题
  ctx.fillStyle = INK
  ctx.font = SERIF(700, 24)
  ctx.textAlign = 'center'
  ctx.fillText('排班表', FULL_W / 2, 26)

  // 表头：星期与日期，三行排布
  const HEAD_TOP = 42
  const HEAD_BOTTOM = HEAD_TOP + headH
  if (v.headFill !== '#FFFFFF') {
    ctx.fillStyle = v.headFill
    ctx.fillRect(X0, HEAD_TOP, WIDTH, headH)
  }
  if (v.weekendFill !== '#FFFFFF') {
    ctx.fillStyle = v.weekendFill
    ctx.fillRect(X0 + LABEL_W + WEEK_W * 5, HEAD_TOP, WEEK_W * 2, headH)
  }

  const dowY = HEAD_TOP + 10 + v.fontDow / 2
  const dateY = dowY + v.fontDow / 2 + 4 + v.fontDate / 2
  const subY = dateY + v.fontDate / 2 + 3 + v.fontSub / 2

  ctx.textAlign = 'left'
  ctx.fillStyle = INK
  ctx.font = SANS(700, v.fontLabel)
  ctx.fillText('岗位', X0 + 10, (HEAD_TOP + HEAD_BOTTOM) / 2)

  const DOW = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
  for (let i = 0; i < 7; i++) {
    const x = X0 + LABEL_W + WEEK_W * i + WEEK_W / 2
    ctx.textAlign = 'center'
    ctx.fillStyle = INK
    ctx.font = SANS(700, v.fontDow)
    ctx.fillText(DOW[i], x, dowY)
    ctx.font = SANS(600, v.fontDate)
    ctx.fillText(dates[i].slice(5).replace('-', '/'), x, dateY)
    if (subs[i]) {
      ctx.fillStyle = INK
      ctx.font = SANS(700, v.fontSub)
      ctx.fillText(subs[i], x, subY)
    }
  }

  // 表体
  let y = HEAD_BOTTOM
  rows.forEach((row, rowIndex) => {
    const h = rowHeight(row, v, restH)
    if (v.stripe && rowIndex % 2 === 1) {
      ctx.fillStyle = '#EBEBEB'
      ctx.fillRect(X0, y, WIDTH, h)
    }
    ctx.fillStyle = INK
    ctx.textAlign = 'left'
    ctx.font = SANS(700, v.fontLabel)
    ctx.fillText(row.label, X0 + 10, y + h / 2)

    for (let i = 0; i < 7; i++) {
      const cellX = X0 + LABEL_W + WEEK_W * i
      const chips = row.cells[i] || []
      if (row.kind === 'chip-rest') {
        // 姓名 + 灰色小字状态标签；不画边框（黑框在习俗里代表已故，绝对不用）
        const lines = restLayout[i] ?? []
        const top = y + (h - lines.length * LINE_H) / 2
        lines.forEach((line, li) => {
          const ly = top + li * LINE_H + LINE_H / 2
          let cx = cellX + CELL_PAD
          for (const chip of line) {
            ctx.textAlign = 'left'
            ctx.fillStyle = INK
            ctx.font = SANS(600, v.fontChip)
            ctx.fillText(chip.name, cx, ly)
            cx += ctx.measureText(chip.name).width
            if (chip.tag) {
              ctx.fillStyle = SUB
              ctx.font = SANS(400, v.fontChip - 2)
              ctx.fillText(chip.tag, cx + 4, ly)
              cx += 4 + ctx.measureText(chip.tag).width
            }
            cx += 6
          }
        })
      } else if (!chips.length) {
        // 放假的那一列不画破折号，避免整列都是横线
        if (!working[i]) continue
        ctx.fillStyle = SUB
        ctx.font = SANS(400, v.fontName - 3)
        ctx.textAlign = 'center'
        ctx.fillText('—', cellX + WEEK_W / 2, y + h / 2)
      } else if (row.multi) {
        const lineH = (v.fontMultiName + 4)
        const top = y + (h - chips.length * lineH) / 2
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        chips.forEach((chip, k) => {
          ctx.fillStyle = INK
          ctx.font = SANS(700, v.fontMultiName)
          ctx.fillText(chip.name + (chip.star ? '★' : ''), cellX + 8, top + k * lineH + lineH / 2)
        })
      } else {
        ctx.fillStyle = INK
        ctx.font = SANS(700, v.fontName)
        ctx.textAlign = 'left'
        ctx.fillText(
          chips.map((c) => c.name + (c.star ? '★' : '')).join('  '),
          cellX + 8,
          y + h / 2,
        )
      }
    }
    y += h
  })

  // 线框：只保留必要线条
  const BOTTOM = y
  ctx.strokeStyle = INK
  ctx.lineWidth = v.lineW
  ctx.beginPath()
  let lineY = HEAD_BOTTOM
  ctx.moveTo(X0, lineY)
  ctx.lineTo(X0 + WIDTH, lineY)
  for (const row of rows) {
    lineY += rowHeight(row, v, restH)
    ctx.moveTo(X0, lineY)
    ctx.lineTo(X0 + WIDTH, lineY)
  }
  if (!v.noVertical) {
    for (let i = 0; i <= 7; i++) {
      const x = X0 + LABEL_W + WEEK_W * i
      ctx.moveTo(x, HEAD_TOP)
      ctx.lineTo(x, BOTTOM)
    }
  }
  ctx.stroke()

  ctx.lineWidth = v.outerW
  ctx.strokeRect(X0, HEAD_TOP, WIDTH, BOTTOM - HEAD_TOP)

  // 底脚
  const thursday = parseISO(weekStart)
  thursday.setDate(thursday.getDate() + 3)
  const month = thursday.getMonth() + 1
  const weekNo = Math.floor((thursday.getDate() - 1) / 7) + 1
  ctx.fillStyle = SUB
  ctx.font = SANS(400, 9.5)
  ctx.textAlign = 'left'
  ctx.fillText(`排班表 · ${month} 月第 ${weekNo} 周 · ${dates[0]} ~ ${dates[6]}`, X0, BOTTOM + 16)
  ctx.textAlign = 'right'
  ctx.fillText('值班时间以班组通知为准', X0 + WIDTH, BOTTOM + 16)

  const filename = `排班表-${month}月第${weekNo}周-${weekStart.replace(/-/g, '')}.png`
  const save = (href: string, revoke?: () => void) => {
    const link = document.createElement('a')
    link.href = href
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    if (revoke) setTimeout(revoke, 5000)
  }

  // Chrome 49（32 位 Win7 的最后一版）没有 canvas.toBlob，用 toDataURL 兜底
  if (typeof canvas.toBlob === 'function') {
    canvas.toBlob((blob) => {
      if (!blob) return
      const url = URL.createObjectURL(blob)
      save(url, () => URL.revokeObjectURL(url))
    }, 'image/png')
  } else {
    save(canvas.toDataURL('image/png'))
  }
}
