import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, renameSync, rmSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { getDailyImage, isDailyImage } from './DailyImage.js'

const dir = path.join('data', 'cc-plugin', 'cache', 'daily')
const pending = new Map()

// 上海 08:00 对应 UTC 零点。日期放在文件名中，跨天和重启都无需额外的索引。
const today = () => new Date(Date.now()).toISOString().slice(0, 10)

export function sourceKey(item) {
  const source = [item.url, item.imagePath]
  if (item.routes && Object.keys(item.routes).length) source.push(item.routes)
  return createHash('sha256').update(JSON.stringify(source)).digest('hex')
}

// 仅清理本模块生成的文件，并让正在下载的旧请求失去写回资格。
export function clearCache(matches) {
  for (const [file, request] of pending) {
    if (matches(request.key, request.day)) pending.delete(file)
  }
  let files
  try {
    files = readdirSync(dir)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  for (const file of files) {
    const match = /^(\d{4}-\d{2}-\d{2})-([a-f0-9]{64})\.img(?:\.[a-f0-9-]{36}\.tmp)?$/.exec(file)
    if (match && matches(match[2], match[1])) rmSync(path.join(dir, file), { force: true })
  }
}

export function pruneCache(sources) {
  const day = today()
  try {
    clearCache((key, date) => date !== day || !sources.has(key))
  } catch (error) {
    logger.warn(`[每日推送] 清理过期缓存失败：${error.code}`)
  }
}

async function readOrDownload(item, file, request) {
  try {
    const image = await readFile(file)
    if (await isDailyImage(image)) return image
  } catch (error) {
    if (error.code !== 'ENOENT') logger.warn(`[每日推送] 读取缓存失败：${error.code}`)
  }

  const image = await getDailyImage(item)
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(tmp, image)
    if (pending.get(file) === request && request.day === today()) {
      renameSync(tmp, file)
      return image
    }
  } catch (error) {
    logger.warn(`[每日推送] 写入缓存失败：${error.code}`)
  }
  await rm(tmp, { force: true }).catch(() => {})
  return image
}

export function loadImage(item) {
  const key = sourceKey(item)
  const day = today()
  const file = path.join(dir, `${day}-${key}.img`)
  if (pending.has(file)) return pending.get(file).promise

  const request = { key, day }
  request.promise = readOrDownload(item, file, request).catch(error => {
    logger.error(`[每日推送] ${item.name} 获取失败：${error.code || error.message}`)
  }).finally(() => {
    if (pending.get(file) === request) pending.delete(file)
  })
  pending.set(file, request)
  return request.promise
}
