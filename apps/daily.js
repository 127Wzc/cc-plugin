import { isDeepStrictEqual } from 'node:util'
import { scheduleJob } from 'node-schedule'
import Config from '../components/Cfg.js'
import { createDailyJob, dailyItems } from '../model/DailyImage.js'
import { clearCache, loadImage, pruneCache, sourceKey } from '../model/DailyCache.js'

// 加载器会分别创建初始化、匹配、执行实例，原地更新规则让锅巴修改立即生效。
const rules = [{ reg: /^#?清理每日缓存(?:\s+.+)?$/, fnc: 'clearDailyCache', permission: 'master' }]
const commands = new Map()

async function push(item) {
  const image = await loadImage(item)
  if (!image) return
  let sent = 0
  for (const group of item.groups) {
    // 下载或发送期间可能已在锅巴停用或修改了这项推送。
    if (commands.get(item.commands[0]) !== item) return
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

export class Daily extends plugin {
  constructor() {
    super({ name: '[cc-plugin] 每日推送', event: 'message', priority: 4900, rule: rules })
  }

  init() {
    const jobs = []
    let lastConfig
    const clear = () => {
      for (const job of jobs) job.cancel()
      jobs.length = 0
      rules.length = 1 // 保留主人清理指令
      commands.clear()
      lastConfig = undefined
    }
    const reload = () => {
      try {
        const { items } = Config.getDefOrConfig('Daily')
        const snapshot = JSON.stringify(items)
        if (snapshot === lastConfig) return // 锅巴写入后文件监听还会触发一次
        // 未变更的项目沿用原对象，避免其他项目热更新时中断正在进行的群发。
        const active = dailyItems(items).map(item => {
          const previous = commands.get(item.commands[0])
          return isDeepStrictEqual(previous, item) ? previous : item
        })
        clear()
        const sources = new Map(active.map(item => [sourceKey(item), item]))
        for (const item of active) {
          for (const cmd of item.commands) commands.set(cmd, item)
          if (item.cron) jobs.push(createDailyJob(item, push))
        }
        if (commands.size) {
          jobs.push(scheduleJob({ rule: '0 0 8 * * *', tz: 'Asia/Shanghai' }, async () => {
            pruneCache(sources)
            for (const item of sources.values()) {
              if (commands.get(item.commands[0]) !== item) return
              await loadImage(item)
            }
          }))
          const pattern = [...commands.keys()].map(cmd => RegExp.escape(cmd)).join('|')
          rules.push({ reg: new RegExp(`^#?(?:${pattern})$`), fnc: 'daily' })
        }
        pruneCache(sources)
        lastConfig = snapshot
      } catch (error) {
        // 重名等校验错误发生在替换前，保留仍有效的旧配置。
        if (lastConfig === undefined) clear()
        logger.error(`[每日推送] 配置错误：${error.code || error.message}`)
      }
    }
    const start = () => {
      Config.change_Daily = reload
      reload()
    }
    start()
    this.addCleanup?.(() => {
      delete Config.change_Daily
      clear()
    }, start)
  }

  async clearDailyCache(e) {
    const name = e.msg.replace(/^#?清理每日缓存/, '').trim()
    const item = [...commands.values()].find(entry => entry.name === name) ?? commands.get(name)
    if (name && !item) {
      await e.reply(`未找到已启用的每日推送「${name}」`)
      return true
    }
    try {
      const key = item && sourceKey(item)
      clearCache(id => !key || id === key)
    } catch (error) {
      logger.error(`[每日推送] 清理缓存失败：${error.code}`)
      await e.reply('清理每日缓存失败，请检查缓存目录权限')
      return true
    }
    await e.reply(item ? `已清理「${item.name}」的图片缓存` : '已清理全部每日图片缓存')
    return true
  }

  async daily(e) {
    const item = commands.get(e.msg.replace(/^#/, ''))
    if (!item) return false
    const image = await loadImage(item)
    await e.reply(image ? segment.image(image) : `${item.name}获取失败，请稍后再试`)
    return true
  }
}
