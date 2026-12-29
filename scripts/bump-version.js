#!/usr/bin/env node
/**
 * 版本号更新器。
 *
 * package.json 的 version 是唯一版本来源；抬头「纺织厂排班表」后面那个
 * 空心小字由 vite.config.ts 从这里注入，所以改一处，界面跟着变。
 *
 * 用法：
 *   node scripts/bump-version.js patch   修复 / 文案 / 样式   1.2.3 → 1.2.4
 *   node scripts/bump-version.js minor   新功能 / 新规则      1.2.3 → 1.3.0
 *   node scripts/bump-version.js major   破坏性变更（数据模型不兼容 / 删功能 / 规则口径变）
 *                                                       1.2.3 → 2.0.0
 *
 * 只改 version 那一行文本，不重新排版整个 package.json。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const level = String(process.argv[2] || 'patch').trim().toLowerCase()
if (!['patch', 'minor', 'major'].includes(level)) {
  console.error('用法：node scripts/bump-version.js <patch|minor|major>')
  process.exit(1)
}

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgPath = path.resolve(here, '..', 'package.json')
const text = readFileSync(pkgPath, 'utf8')

const match = text.match(/("version"\s*:\s*")([^"]+)(")/)
if (!match) {
  console.error('package.json 里没找到 version 字段')
  process.exit(1)
}

const parts = match[2].split('.').map((n) => Number(n) || 0)
const [major, minor, patch] = [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]

let next
if (level === 'major') next = `${major + 1}.0.0`
else if (level === 'minor') next = `${major}.${minor + 1}.0`
else next = `${major}.${minor}.${patch + 1}`

const updated = text.replace(/("version"\s*:\s*")([^"]+)(")/, `$1${next}$3`)
writeFileSync(pkgPath, updated, 'utf8')

console.log(`版本号：${match[2]} → ${next}（${level}）`)
