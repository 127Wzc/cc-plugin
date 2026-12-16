import sharp from 'sharp'

const weekdays = '一二三四五六日'
const ink = '#23252c'
const muted = '#72747c'
const accent = '#da5050'
const divider = '#e3e1dc'

export function resizeCover(raw) {
  return sharp(raw, { limitInputPixels: 16000000 }).resize(312, 416).jpeg({ quality: 88 }).toBuffer()
}

function text(x, y, value, size, fill = ink, weight = 400, anchor = 'start') {
  const content = String(value).replace(/[\x00-\x1f]/g, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}">${content}</text>`
}

// 季数和短英文单词尽量整体换行，末行溢出再省略。
function lines(name, width, count) {
  const rows = ['']
  let used = 0
  const tokens = name.match(/第[一二三四五六七八九十0-9]+[季期部]|[a-zA-Z0-9]{1,10}|./gu)
  for (const token of tokens || []) {
    if (!used && !token.trim()) continue
    const size = /^[a-zA-Z0-9 ]/.test(token) ? token.length * 0.66 : token.length
    if (used + size > width) {
      if (!token.trim()) continue
      if (rows.length === count) {
        rows[count - 1] = Array.from(rows.at(-1).trimEnd()).slice(0, -1).join('') + '…'
        break
      }
      rows.push('')
      used = 0
    }
    rows[rows.length - 1] += token
    used += size
  }
  return rows
}

function header({ title, date, day, week }, count) {
  const monday = Date.parse(date) - (week ? 0 : day) * 86400000
  const stamp = date.replaceAll('-', '.') + (week ? ' 起' : '  星期' + weekdays[day])
  let strip = ''
  for (let i = 0; i < 7; i++) {
    const x = 538 + i * 76
    const number = new Date(monday + i * 86400000).getUTCDate()
    if (i === day) strip += `<circle cx="${x}" cy="123" r="29" fill="${accent}"/>`
    strip += text(x, 72, weekdays[i], 22, i === day ? accent : muted, 500, 'middle')
    strip += text(x, 133, number, 27, i === day ? 'white' : ink, 600, 'middle')
  }
  return `
    ${text(48, 94, title, 58, ink, 700)}
    <circle cx="303" cy="85" r="8" fill="${accent}"/>
    ${text(50, 148, stamp + '   /   ' + count + ' 部', 25, muted)}
    ${strip}
    <path d="M48 190H1032" stroke="${divider}" stroke-width="2"/>`
}

function poster(item, cover, x, y, titleLines, rows) {
  const score = item.score ? item.score.toFixed(1) : '未评分'
  const title = titleLines.map((row, i) => text(0, 460 + 38 * i, row, 29, ink, 600)).join('')
  const meta = 466 + 38 * rows
  return `<g transform="translate(${x} ${y})">
    ${cover ? `<image width="312" height="416" clip-path="url(#cover)" xlink:href="data:image/jpeg;base64,${cover.toString('base64')}"/>`
      : `<rect width="312" height="416" rx="15" fill="#eeece8"/>${text(156, 218, '暂无封面', 24, muted, 400, 'middle')}`}
    ${title}
    ${text(0, meta, item.score ? '★ ' + score : score, 23, item.score ? '#b37119' : muted, 600)}
    ${text(93, meta, '·   ' + item.watching.toLocaleString('en-US') + ' 人在看', 23, muted)}
  </g>`
}

export function renderBangumi(view, days, covers) {
  const { day, week } = view
  const count = week ? days.flat().length : days[day].length
  let body = ''
  let y = 224
  if (week) {
    days.forEach((items, index) => {
      body += text(48, y + 32, '星期' + weekdays[index], 33, index === day ? accent : ink, 700)
      if (index === day) body += text(168, y + 30, '今天', 22, accent, 500)
      body += text(1032, y + 30, items.length + ' 部', 23, muted, 400, 'end')
      items.forEach(({ name }, i) => {
        const x = 48 + (i % 2) * 504
        const top = y + 89 + Math.floor(i / 2) * 48
        body += text(x, top, String(i + 1).padStart(2, '0'), 21, '#94949b', 500)
        body += text(x + 46, top, lines(name, 15, 1)[0], 27)
      })
      y += 88 + Math.ceil(items.length / 2) * 48
      body += `<path d="M48 ${y}H1032" stroke="${divider}" stroke-width="2"/>`
      y += 30
    })
  } else {
    for (let i = 0; i < count; i += 3) {
      const row = days[day].slice(i, i + 3)
      const titles = row.map(item => lines(item.name, 10.5, 2))
      const rows = Math.max(...titles.map(title => title.length))
      row.forEach((item, j) => { body += poster(item, covers[i + j], 48 + j * 336, y, titles[j], rows) })
      y += 514 + rows * 38
    }
    if (!count) {
      body += text(540, y + 76, '当天暂无放送安排', 32, muted, 400, 'middle')
      y += 144
    }
    body += `<path d="M48 ${y - 12}H1032" stroke="${divider}" stroke-width="2"/>`
  }
  const svg = `<svg width="1080" height="${y + 74}" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" font-family="PingFang SC,Noto Sans CJK SC,Microsoft YaHei,sans-serif">
    <defs><clipPath id="cover"><rect width="312" height="416" rx="15"/></clipPath></defs>
    <rect width="100%" height="100%" fill="#fcfbf8"/>
    ${header(view, count)}
    ${body}
    ${text(48, y + 37, 'Bangumi   /   番组计划', 22, muted, 500)}
    ${text(1032, y + 37, week ? '发送「周三番剧」查看单日详情' : '按在看人数排序', 22, muted, 400, 'end')}
  </svg>`
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer()
}
