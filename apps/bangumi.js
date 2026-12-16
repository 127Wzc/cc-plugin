import { isDeepStrictEqual } from 'node:util'
import Config from '../components/Cfg.js'
import { createDailyJob, sendToGroups } from '../model/DailyImage.js'
import { bangumiSettings, getBangumi } from '../model/Bangumi.js'

let current
const rules = [{ reg: /^#?(?:今日|昨日|本周|(?:周|星期)[一二三四五六日])?番剧$/, fnc: 'query' }]

async function push(item) {
  const image = await getBangumi(item, '今日番剧')
  await sendToGroups(item, image, () => current === item)
}

export class Bangumi extends plugin {
  constructor() {
    super({ name: '[cc-plugin] 番剧日历', event: 'message', priority: 4900, rule: rules })
  }

  init() {
    let job
    const reload = () => {
      try {
        const next = bangumiSettings(Config.getDefOrConfig('Bangumi'))
        if (isDeepStrictEqual(current, next)) return
        const nextJob = next?.cron ? createDailyJob(next, push) : undefined
        job?.cancel()
        job = nextJob
        current = next
      } catch (error) {
        logger.error(`[番剧日历] 配置错误：${error.message}`)
      }
    }
    const start = () => {
      Config.change_Bangumi = reload
      reload()
    }
    start()
    this.addCleanup?.(() => {
      delete Config.change_Bangumi
      job?.cancel()
      current = undefined
    }, start)
  }

  async query(e) {
    if (!current) return false
    const image = await getBangumi(current, e.msg)
    await e.reply(image ? segment.image(image) : '番剧日历获取失败，请稍后再试')
    return true
  }
}
