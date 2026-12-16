import sharp from 'sharp'

const weekdays = '一二三四五六日'
const ink = '#19284a'
const blue = '#3856cf'
const muted = '#63728d'

export function resizeCover(raw) {
  return sharp(raw, { limitInputPixels: 16000000 }).resize(144, 196).jpeg().toBuffer()
}

function text(x, y, value, size, fill = ink, weight = 400, anchor = 'start') {
  const content = String(value).replace(/[\x00-\x1f]/g, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}">${content}</text>`
}

// 按全角宽度折行，给长片名留两行，周览保持单行。
function lines(name, width, count) {
  const rows = ['']
  let used = 0
  for (const char of name) {
    const size = /[a-z0-9 .,:!'-]/.test(char) ? 0.6 : 1
    if (used + size > width) {
      if (rows.length === count) {
        rows[count - 1] = Array.from(rows.at(-1)).slice(0, -1).join('') + '…'
        break
      }
      rows.push('')
      used = 0
    }
    rows[rows.length - 1] += char
    used += size
  }
  return rows
}

function card(item, i, cover) {
  const x = 32 + (i % 2) * 516
  const y = 196 + Math.floor(i / 2) * 244
  const title = lines(item.name, 10, 2).map((row, j) => text(180, 56 + j * 39, row, 29, ink, 700)).join('')
  const rating = item.score ? '★ ' + item.score.toFixed(1) : '暂无评分'
  return `<g transform="translate(${x} ${y})">
    <rect width="500" height="228" rx="22" fill="white"/>
    <rect x="16" y="16" width="144" height="196" rx="12" fill="#e5eaff"/>
    ${cover ? `<image x="16" y="16" width="144" height="196" clip-path="url(#cover)" xlink:href="data:image/jpeg;base64,${cover.toString('base64')}"/>` : text(88, 122, '暂无封面', 22, muted, 400, 'middle')}
    ${title}
    ${text(180, 147, rating, 25, item.score ? '#bc6309' : muted, 600)}
    ${text(180, 190, item.watching.toLocaleString('en-US') + ' 人在看', 23, muted)}
  </g>`
}

export function renderBangumi({ title, date, day, week }, days, covers) {
  const count = week ? days.flat().length : days[day].length
  const stamp = (week ? '今天周' : '星期') + weekdays[day]
  const period = week ? date.replaceAll('-', '.') + ' 起' : date.replaceAll('-', '.')
  let body = ''
  let y = 196
  if (week) {
    days.forEach((items, index) => {
      const height = 96 + Math.ceil(items.length / 2) * 46
      body += `<rect x="32" y="${y}" width="1016" height="${height}" rx="24" fill="white"/>`
      body += text(60, y + 51, '星期' + weekdays[index], 32, blue, 700)
      if (index === day) body += text(180, y + 49, '今天', 24, '#bc6309', 600)
      body += text(1016, y + 49, items.length + ' 部', 24, muted, 400, 'end')
      items.forEach(({ name }, i) => {
        const x = 60 + (i % 2) * 494
        const top = y + 100 + Math.floor(i / 2) * 46
        body += text(x, top, String(i + 1).padStart(2, '0'), 20, '#8595b5', 600)
        body += text(x + 42, top, lines(name, 15, 1)[0], 27)
      })
      y += height + 16
    })
  } else {
    body = days[day].map((item, i) => card(item, i, covers[i])).join('')
    y += Math.ceil(count / 2) * 244
    if (!count) {
      body += text(540, y + 76, '当天暂无放送安排', 32, muted, 400, 'middle')
      y += 144
    }
  }
  const svg = `<svg width="1080" height="${y + 68}" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" font-family="PingFang SC,Noto Sans CJK SC,Microsoft YaHei,sans-serif">
    <defs><clipPath id="cover"><rect x="16" y="16" width="144" height="196" rx="12"/></clipPath></defs>
    <rect width="100%" height="100%" fill="#eff3fc"/>
    <path d="M0 0H1080V172H0Z" fill="${blue}"/>
    <path d="M646 172L770 0H850L726 172ZM755 172L879 0H1080V172Z" fill="#4866da"/>
    ${text(43, 83, title, 58, 'white', 700)}
    ${text(46, 137, period + '   /   ' + count + ' 部放送', 27, '#e1e9ff')}
    ${text(1034, 106, stamp, 47, 'white', 700, 'end')}
    ${body}
    ${text(44, y + 35, 'Bangumi  /  番组计划', 23, muted, 600)}
    ${text(1036, y + 35, week ? '发送「周三番剧」查看单日详情' : '按在看人数排序', 22, muted, 400, 'end')}
  </svg>`
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer()
}
