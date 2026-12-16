import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { fetchBuffer, parseUrl, pushDeadline, pushSettings } from './DailyImage.js'

const dir = 'data/cc-plugin/cache/bangumi'
const weekdays = '一二三四五六日'
const headers = { 'User-Agent': '127Wzc/cc-plugin/1.0 (https://github.com/127Wzc/cc-plugin)' }
let cache

export function bangumiSettings(config) {
  if (!config.enabled) return
  const source = parseUrl(config.sourceUrl)
  const path = source.pathname.replace(/\/+$/, '')
  source.pathname = path.endsWith('/calendar') ? path : path + '/calendar'
  return {
    name: '今日番剧', tz: 'Asia/Shanghai', ...pushSettings(config, '今日番剧'),
    url: source.href,
    proxy: config.proxyUrl ? parseUrl(config.proxyUrl).href : '',
    coverProxy: config.coverProxyUrl ? parseUrl(config.coverProxyUrl).href : '',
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

function coverFile(url) {
  return createHash('sha256').update(url).digest('hex') + '.jpg'
}

async function pruneCovers(days) {
  const keep = new Set(days.flat().filter(item => item.cover).map(item => coverFile(item.cover)))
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
  await pruneCovers(days).catch(error => logger.warn(`[番剧日历] 清理封面失败：${error.code}`))
  return days
}

async function thumbnail(cover, { options, coverProxy }, deadline, resizeCover) {
  const file = `${dir}/${coverFile(cover)}`
  try {
    const image = await readFile(file)
    if (image.length >= 4 && image.readUInt16BE(image.length - 2) === 0xffd9) return image
  } catch (error) {
    if (error.code !== 'ENOENT') logger.warn(`[番剧日历] 读取封面失败：${error.code}`)
  }
  const url = parseUrl(cover)
  if (coverProxy && url.hostname === 'lain.bgm.tv') {
    const proxy = new URL(coverProxy)
    proxy.pathname = proxy.pathname.replace(/\/$/, '') + url.pathname
    proxy.search = url.search
    cover = proxy.href
  }
  const raw = await fetchBuffer(cover, { ...options, deadline })
  const image = await resizeCover(raw)
  await writeFile(file, image).catch(error => logger.warn(`[番剧日历] 缓存封面失败：${error.code}`))
  return image
}

async function poster(entry, view) {
  // 截止时间只属于本张图，不随周历缓存复用。
  const deadline = pushDeadline()
  entry.days ??= calendar(entry.url, { ...entry.options, deadline })
  const days = await entry.days
  const { resizeCover, renderBangumi } = await import('./BangumiRender.js')
  const items = days[view.day]
  const covers = []
  // 周览只展示片名。单日最多并发四张，慢图和坏图不阻塞整张日历。
  if (!view.week) {
    const queue = items.entries()
    const worker = async () => {
      for (const [i, item] of queue) {
        if (item.cover) covers[i] = await thumbnail(item.cover, entry, deadline, resizeCover).catch(() => null)
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
  }
  return renderBangumi(view, days, covers)
}

export async function getBangumi({ url, proxy, coverProxy }, msg) {
  const now = Date.now()
  const view = calendarView(msg, now)
  // 所有查询和定时群发共用一份周历，每四小时按需更新。相同视图合并并发渲染。
  const key = JSON.stringify([url, proxy, coverProxy, Math.floor(now / 14400000)])
  const id = view.week ? 'week' : view.date
  let entry
  try {
    if (cache?.key !== key) {
      const options = { headers, agent: proxy ? new HttpsProxyAgent(proxy) : undefined }
      cache = { key, url, coverProxy, options, images: new Map() }
    }
    entry = cache
    if (!entry.images.has(id)) entry.images.set(id, poster(entry, view))
    return await entry.images.get(id)
  } catch (error) {
    if (cache === entry) cache = undefined
    logger.error(`[番剧日历] 获取失败：${error.code || error.message}`)
  }
}
