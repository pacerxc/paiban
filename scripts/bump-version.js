#!/usr/bin/env node
/**
 * 版本号更新器（单整数计数器）。
 *
 * 抬头「纺织厂排班表」后面那个空心小字由 vite.config.ts 从 package.json 的
 * version 注入，所以改一处，界面跟着变。
 *
 * 版本号是一个整数（7、8、9……）：
 *   - 程序每出一版就 +1，修 bug、改文案、改样式同样 +1；
 *   - 抬头只显示这一个整数，用来回答「我现在用的是第几版」。
 *
 * 注意：**程序版本号（package.json 的 version）与数据格式版本
 * （AppData.version，存档键 paiban.data.v7）是两回事**。
 * 数据格式版本只在数据结构变了才动，跟这里的计数器互不相干。
 *
 * 用法：
 *   node scripts/bump-version.js          7 → 8
 *
 * 只改 version 那一行文本，不重新排版整个 package.json。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgPath = path.resolve(here, '..', 'package.json')
const text = readFileSync(pkgPath, 'utf8')

const match = text.match(/("version"\s*:\s*")([^"]+)(")/)
if (!match) {
  console.error('package.json 里没找到 version 字段')
  process.exit(1)
}

const current = Number.parseInt(match[2], 10)
if (!Number.isFinite(current)) {
  console.error(`version 不是整数：${match[2]}`)
  process.exit(1)
}

const next = current + 1
const updated = text.replace(/("version"\s*:\s*")([^"]+)(")/, `$1${next}$3`)
writeFileSync(pkgPath, updated, 'utf8')

console.log(`版本号：${match[2]} → ${next}`)

// package-lock.json 里的根包版本也要跟上，否则 npm ci 会报 package.json 与 lock 不同步
const lockPath = path.resolve(here, '..', 'package-lock.json')
if (existsSync(lockPath)) {
  const lock = readFileSync(lockPath, 'utf8')
  const patched = lock.replace(
    /("name"\s*:\s*"paiban"\s*,\s*"version"\s*:\s*")([^"]+)(")/g,
    `$1${next}$3`
  )
  if (patched !== lock) {
    writeFileSync(lockPath, patched, 'utf8')
    console.log(`package-lock.json 已同步为 ${next}`)
  }
}
