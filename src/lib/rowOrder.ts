import type { Post } from '../types'

/**
 * 行序基准：101、102/103、104/105、106、填表、107、拍照、512。
 *
 * 周表、归档 xlsx、导出图片三处必须一致 —— 以前只有周表按这个序排，
 * 归档 xlsx 用岗位原序（107 跑到填表前面），导出图写死岗位 id。
 */
export const ROW_RANK: Record<string, number> = {
  post_1: 1,
  post_2: 2,
  post_3: 3,
  post_4: 4,
  post_6: 5,
  post_9: 6,
  post_5: 7,
  post_8: 8,
}

export function rowRank(id: string): number {
  return ROW_RANK[id] ?? 100
}

/**
 * 按行序基准排岗位。
 *
 * 排在最后的 512 是独立柜台岗（separate），不参与大厅位次，
 * 固定排在所有大厅岗位之后 —— 周表、归档 xlsx、导出图三处都按这个序。
 */
export function sortPostsByRow(posts: Post[]): Post[] {
  return [...posts].sort((a, b) => {
    const sep = (a.separate ? 1 : 0) - (b.separate ? 1 : 0)
    if (sep !== 0) return sep
    return rowRank(a.id) - rowRank(b.id)
  })
}

/** 表格的一行：多人岗位按 slotHints 拆成一行一个位次 */
export interface TableRow {
  /**
   * 行键：岗位 id + 位次下标，如 `post_2#0`（受理岗第 1 位次）。
   *
   * 整岗一行（机动 107 / 512 柜台）没有位次下标，用岗位 id 本身当键。
   * 这个键是 dayPlans 存储的最小单位 —— 一行一个「袋子」，行内人数不限。
   */
  key: string
  post: Post
  /** null = 整岗一行（机动 107 / 512 柜台）；数字 = 该岗第几个位次 */
  slot: number | null
  /** 行标签：slotHints[位次] → hint → 岗位名 */
  label: string
  /** 整岗一行且该岗不止一个人（capacity 0 = 人数不限）时，格子里的姓名竖排 */
  multi: boolean
  /** 独立岗（512 柜台） */
  counter: boolean
  /**
   * 这一行的编制人数（仅作提示，不限制加人或减人）。
   *
   * 拆成多位的岗位每行编制 1 人；整岗一行时用岗位自己的编制
   * （0 表示不限，如 512 柜台与 107 机动）。
   */
  capacity: number
}

/**
 * 表格行定义：周表、归档 xlsx、导出图片三处共用的唯一来源。
 *
 * 基准（种子数据）为 10 行：101、102、103、104、105、106、填表、107、拍照、512。
 */
export function buildTableRows(posts: Post[]): TableRow[] {
  const out: TableRow[] = []
  for (const post of sortPostsByRow(posts)) {
    const counter = post.separate === true
    const labels = post.slotHints ?? []
    if (labels.length > 1) {
      labels.forEach((label, i) =>
        out.push({
          key: `${post.id}#${i}`,
          post,
          slot: i,
          label,
          multi: false,
          counter,
          capacity: 1,
        }),
      )
    } else {
      out.push({
        key: post.id,
        post,
        slot: null,
        label: labels[0] ?? post.hint ?? post.name,
        multi: post.capacity !== 1,
        counter,
        capacity: post.capacity,
      })
    }
  }
  return out
}

/** 表格行标签 */
export function tableRowLabels(posts: Post[]): string[] {
  return buildTableRows(posts).map((r) => r.label)
}
