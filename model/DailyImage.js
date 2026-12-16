import http from 'node:http'
import https from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'
import { fileTypeFromBuffer } from 'file-type'
import { Job } from 'node-schedule'

export function parseUrl(value, base) {
  const url = typeof value === 'string' && value.trim() && URL.parse(value, base)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('需要有效的 HTTP(S) 地址')
  }
  return url
}

export function dailyItems(items) {
  if (!Array.isArray(items)) throw new Error('每日推送配置应为列表')
  const names = new Set()
  const seen = new Set()
  return items.filter(item => item?.enabled === true).map(item => {
    const name = String(item.name ?? '').trim()
    if (!name) throw new Error('请填写推送名称')
    if (names.has(name)) throw new Error(`已启用的推送项目名称重复「${name}」`)
    names.add(name)
    try { parseUrl(item.url) } catch { throw new Error(`${name}：请填写有效的 HTTP(S) 接口地址`) }

    const commands = (item.commands?.length ? item.commands : [name])
      .map(s => String(s).trim().replace(/^#/, '').trim())
    for (const cmd of commands) {
      if (!cmd || seen.has(cmd)) throw new Error(`${name}：指令为空或重复「${cmd}」`)
      seen.add(cmd)
    }
    const imagePath = String(item.imagePath ?? '').trim().replace(/\[(\d+)\]/g, '.$1').replace(/^\.(?=\d)/, '')
    if (imagePath && !/^[^.[\]\s]+(?:\.[^.[\]\s]+)*$/.test(imagePath)) {
      throw new Error(`${name}：图片字段格式错误，请使用 data.image 或 data.0.url`)
    }
    return { name, commands, url: item.url, imagePath, ...pushSettings(item, name) }
  })
}

export function pushSettings(item, name) {
  if (item.routes != null && !Array.isArray(item.routes)) throw new Error(`${name}：反代映射应为列表`)
  const routes = {}
  for (const rule of item.routes ?? []) {
    const from = parseUrl(rule?.from)
    const to = parseUrl(rule?.to)
    if (from.href !== from.origin + '/') throw new Error(`${name}：原站只填写协议、域名和可选端口`)
    if (to.search || to.hash) throw new Error(`${name}：反代前缀不能包含参数或片段`)
    if (routes[from.origin]) throw new Error(`${name}：反代原站重复「${from.origin}」`)
    routes[from.origin] = to.origin + to.pathname.replace(/\/+$/, '')
  }
  const groups = [...new Set((item.groups ?? []).map(id => String(id).trim()).filter(Boolean))]
  const cron = item.autoPush === true ? String(item.cron ?? '').trim().split(/\s+/) : []
  if (cron.length === 7 && cron[6] === '*') cron.pop() // 锅巴的可选年份
  if (cron.length && !groups.length) throw new Error(`${name}：请先选择推送群`)
  if (cron.length && ![5, 6].includes(cron.length)) throw new Error(`${name}：定时表达式无效`)
  return { groups, cron: cron.join(' '), routes }
}

export async function sendToGroups(item, image, isActive) {
  if (!image) return
  let sent = 0
  for (const group of item.groups) {
    // 下载或发送期间可能已在锅巴停用或修改了这项推送。
    if (!isActive()) return
    try {
      const result = await Bot.pickGroup(group).sendMsg(segment.image(image))
      if (result === false) throw new Error('发送失败')
      sent++
    } catch {
      logger.error(`[每日推送] ${item.name} 向群 ${group} 发送失败`)
    }
  }
  logger.info(`[每日推送] ${item.name} 成功发送 ${sent}/${item.groups.length} 个群`)
}

// 锅巴保存前用同一个调度器校验。运行时直接保留已注册的任务。
export function createDailyJob(item, push) {
  const job = new Job(() => {
    if (!job.running) return push?.(item)
  })
  if (!job.schedule({ rule: item.cron, tz: item.tz })) {
    job.cancel()
    throw new Error(`${item.name}：定时表达式无效`)
  }
  return job
}

async function request(target, signal, options, routes) {
  // 仅在发送时替换一次。相对跳转和 JSON 相对地址仍以原站为基准。
  const prefix = routes?.[target.origin]
  const url = prefix ? new URL(prefix + target.pathname + target.search) : target
  const client = url.protocol === 'https:' ? https : http
  const res = await new Promise((resolve, reject) => {
    client.get(url, { ...options, signal }, resolve).on('error', reject)
  })
  try {
    if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
      return { redirect: parseUrl(res.headers.location, target) }
    }
    if (res.statusCode !== 200) {
      throw Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })
    }
    const chunks = []
    let size = 0
    for await (const chunk of res) {
      size += chunk.length
      if (size > 10 * 1024 * 1024) throw new Error('响应超过 10 MiB')
      chunks.push(chunk)
    }
    return { body: Buffer.concat(chunks) }
  } finally {
    res.destroy()
  }
}

const transientErrors = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH',
  'EHOSTUNREACH', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE', 'ABORT_ERR',
])

export async function isDailyImage(body) {
  const type = await fileTypeFromBuffer(body).catch(() => null)
  return ['jpg', 'png', 'gif', 'webp', 'avif', 'apng', 'bmp'].includes(type?.ext)
}

// 每张推送图的所有网络请求合计最多 60 秒，每次请求最多 30 秒。
export const pushDeadline = () => AbortSignal.timeout(60000)

export async function fetchBuffer(url, { imagePath, routes, deadline = pushDeadline(), ...options } = {}) {
  let target = parseUrl(url)
  let redirects = 0
  let retries = 0
  while (true) {
    // 整条链路共享两次重试，只重试当前地址，避免重复请求已成功的日报接口。
    deadline.throwIfAborted()
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(30000)])
    let response
    try {
      response = await request(target, signal, options, routes)
    } catch (error) {
      const transient = transientErrors.has(error.code) || [408, 500, 502, 503, 504, 522].includes(error.status)
      if (!transient || deadline.aborted || retries >= 2) throw error
      await delay(500 * ++retries, undefined, { signal: deadline })
      continue
    }
    const { redirect, body } = response
    if (redirect) {
      if (++redirects > 5) throw new Error('重定向次数过多')
      target = redirect
      continue
    }
    if (imagePath) {
      let value
      try { value = JSON.parse(body.toString('utf8')) } catch { throw new Error('接口未返回有效 JSON') }
      for (const key of imagePath.split('.')) {
        if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) {
          throw new Error(`找不到图片字段 ${imagePath}`)
        }
        value = value[key]
      }
      target = parseUrl(value, target)
      imagePath = ''
      continue
    }
    return body
  }
}

export async function getDailyImage({ url, imagePath, routes }) {
  const body = await fetchBuffer(url, { imagePath, routes })
  if (!(await isDailyImage(body))) {
    throw new Error('未获取到有效图片，请检查接口或 JSON 图片字段')
  }
  return body
}
