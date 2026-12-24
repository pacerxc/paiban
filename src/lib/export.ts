import type { AppData } from '../types'

/** 下载一段文本内容 */
function download(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

/**
 * 导出 JSON 备份（换电脑迁移用）。
 *
 * 12-24 验收：CSV / 文本导出那一套（exportCsv / exportMonthCsv / exportDatesCsv /
 * exportPostTableCsv / weekText / copyText）全项目零引用，已随导出页签一起删除；
 * 这里只保留设置页在用的 JSON 备份。
 */
export function exportJson(data: AppData): void {
  download(
    JSON.stringify(data, null, 2),
    `排班数据_${new Date().toISOString().slice(0, 10)}.json`,
    'application/json',
  )
}
