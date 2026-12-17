// Seed missing Pi files. Keep writable configuration outside the checkout.
import { readFileSync, readdirSync, mkdirSync, writeFileSync, lstatSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  apply: { type: 'boolean' }, target: { type: 'string' }, local: { type: 'string' }
} })
const root = resolve(values.target ?? join(homedir(), '.pi/agent'))
const templates = join(import.meta.dirname, 'templates')
const local = values.local ? JSON.parse(readFileSync(values.local, 'utf8')) : {}
const plan = []
for (const name of readdirSync(templates, { recursive: true }).sort()) {
  if (!name.endsWith('.json')) continue
  const dest = join(root, name)
  if (lstatSync(dest, { throwIfNoEntry: false })) {
    console.log('保留', name)
    continue
  }
  const missing = new Set()
  const config = JSON.parse(readFileSync(join(templates, name), 'utf8'), (_, value) => {
    if (typeof value !== 'string' || !value.startsWith('@@')) return value
    const key = value.slice(2)
    const item = local[key]
    if (item === undefined) { missing.add(key); return value }
    if (key === 'allowRanges') {
      if (!Array.isArray(item) || item.some(x => typeof x !== 'string')) throw Error(key)
    } else if (typeof item !== 'string' || !item.trim() || item.startsWith('@@')) {
      throw Error(`无效参数 ${key}`)
    } else if (/Url$/.test(key)) {
      const url = new URL(item)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw Error(key)
    } else if (!item.startsWith('!') && !/^\$[A-Z_][A-Z0-9_]*$/.test(item)) {
      throw Error(`${key} 需要取密命令或环境变量引用`)
    }
    return item
  })
  if (missing.size) { console.log('跳过', name, '缺少', [...missing].join(', ')); continue }
  plan.push({ name, dest, config })
}
for (const { name, dest, config } of plan) {
  if (values.apply) {
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
    writeFileSync(dest, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  }
  console.log(values.apply ? '已创建' : '可创建', name)
}
