import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { fetchBuffer, parseUrl, pushDeadline, pushSettings } from './DailyImage.js'

const dir = 'data/cc-plugin/cache/bangumi'
const weekdays = '一二三四五六日'
const headers = { 'User-Agent': '127Wzc/cc-plugin/1.0 (https://github.com/127Wzc/cc-plugin)' }
let cache

// 所有日期共享四个下载名额。直接读取磁盘缓存不占用名额。
const waiting = []
let freeSlots = 4

export function bangumiSettings(config) {
  if (!config.enabled) return
  const source = parseUrl(config.sourceUrl)
  const path = source.pathname.replace(/\/+$/, '')
  source.pathname = path.endsWith('/calendar') ? path : path + '/calendar'
  return {
    name: '今日番剧', tz: 'Asia/Shanghai', ...pushSettings(config, '今日番剧'),
    url: source.href,
    proxy: config.proxyUrl ? parseUrl(config.proxyUrl).href : '',
  }
}

// 在上海自然日上计算星期。周一的「昨日」和「本周日」日期不同。
export function calendarView(msg, now = Date.now()) {
  const date = new Date(now + 8 * 3600000)
  const today = (date.getUTCDay() + 6) % 7
  const week = msg.includes('本周')
  const specified = msg.match(/(?:周|星期)([一二三四五六日])番剧$/)
  const offset = specified ? weekdays.indexOf(specified[1]) - today : msg.includes('昨日') ? -1 : 0
  const day = (today + offset + 7) % 7
  date.setUTCDate(date.getUTCDate() + (week ? -today : offset))
  const title = week ? '本周番剧' : offset === 0 ? '今日番剧' : offset === -1 ? '昨日番剧' : `周${weekdays[day]}番剧`
  return { title, date: date.toISOString().slice(0, 10), day, week }
}

function coverFile(url, routes) {
  const prefix = routes[URL.parse(url)?.origin] || ''
  return createHash('sha256').update(JSON.stringify([url, prefix])).digest('hex') + '.jpg'
}

async function pruneCovers(days, routes) {
  const keep = new Set(days.flat().filter(item => item.cover).map(item => coverFile(item.cover, routes)))
  await mkdir(dir, { recursive: true })
  for (const file of await readdir(dir)) {
    if (/^[a-f0-9]{64}\.jpg$/.test(file) && !keep.has(file)) await rm(`${dir}/${file}`, { force: true })
  }
}

async function calendar(url, options) {
  const data = JSON.parse(await fetchBuffer(url, options))
  const days = Array.from({ length: 7 }, () => [])
  for (const { weekday, items } of data) {
    const day = days[weekday?.id - 1]
    if (!day || !Array.isArray(items)) continue
    for (const item of items) {
      const name = item.name_cn?.trim() || item.name?.trim()
      if (!name) continue
      day.push({
        name, cover: item.images?.common || item.images?.large,
        score: Number(item.rating?.score) || 0,
        watching: Number(item.collection?.doing) || 0,
      })
    }
    day.sort((a, b) => b.watching - a.watching)
  }
  if (!days.some(day => day.length)) throw new Error('番剧日历为空')
  await pruneCovers(days, options.routes).catch(error => logger.warn(`[番剧日历] 清理封面失败：${error.code}`))
  return days
}

async function loadCover(file, cover, options, deadline, resizeCover) {
  try {
    const image = await readFile(file)
    if (image.length >= 4 && image.readUInt16BE(image.length - 2) === 0xffd9) return image
  } catch (error) {
    if (error.code !== 'ENOENT') logger.warn(`[番剧日历] 读取封面失败：${error.code}`)
  }
  deadline.throwIfAborted()
  if (freeSlots) freeSlots--
  else await new Promise(resolve => waiting.push(resolve))
  try {
    const raw = await fetchBuffer(cover, { ...options, deadline })
    const image = await resizeCover(raw)
    await writeFile(file, image).catch(error => logger.warn(`[番剧日历] 缓存封面失败：${error.code}`))
    return image
  } finally {
    if (waiting.length) waiting.shift()()
    else freeSlots++
  }
}

function thumbnail(cover, { options, pending }, deadline, resizeCover) {
  const file = `${dir}/${coverFile(cover, options.routes)}`
  if (!pending.has(file)) {
    const task = loadCover(file, cover, options, deadline, resizeCover)
      .catch(() => null)
      .finally(() => pending.delete(file))
    pending.set(file, task)
  }
  return pending.get(file)
}

async function poster(entry, view, result) {
  // 截止时间只属于本张图，不随周历缓存复用。
  const deadline = pushDeadline()
  entry.days ??= calendar(entry.url, { ...entry.options, deadline })
  const days = await entry.days
  const { resizeCover, renderBangumi } = await import('./BangumiRender.js')
  const items = days[view.day]
  const covers = []
  // 周览无需封面。单日分批读盘，避免一次排入整天的下载任务。
  if (!view.week) {
    const queue = items.entries()
    const worker = async () => {
      for (const [i, item] of queue) {
        if (item.cover) covers[i] = await thumbnail(item.cover, entry, deadline, resizeCover)
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
  }
  const image = await renderBangumi(view, days, covers)
  // 只有取图失败才需要补图，原本就没有封面地址的条目不影响缓存。
  if (covers.includes(null)) result.retryAt = Date.now() + 5 * 60000
  return image
}

export async function getBangumi({ url, proxy, routes }, msg) {
  const now = Date.now()
  const view = calendarView(msg, now)
  // 所有查询和定时群发共用一份周历，每四小时按需更新。相同视图合并并发渲染。
  const key = JSON.stringify([url, proxy, routes, Math.floor(now / 14400000)])
  const id = view.week ? 'week' : view.date
  let entry
  try {
    if (cache?.key !== key) {
      const options = { headers, routes, agent: proxy ? new HttpsProxyAgent(proxy) : undefined }
      cache = { key, url, options, images: new Map(), pending: new Map() }
    }
    entry = cache
    let result = entry.images.get(id)
    if (!result || now >= result.retryAt) {
      result = { retryAt: Infinity }
      result.promise = poster(entry, view, result)
      entry.images.set(id, result)
    }
    return await result.promise
  } catch (error) {
    if (cache === entry) cache = undefined
    // JSON 解析错误的 message 可能包含接口响应原文。
    const reason = error instanceof SyntaxError ? '接口未返回有效 JSON'
      : error.status ? `HTTP ${error.status}` : error.code || error.name
    logger.error(`[番剧日历] 获取失败：${reason}`)
  }
}
