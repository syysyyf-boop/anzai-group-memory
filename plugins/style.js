// 学说话：把该群的口头禅拼进这条消息的文本里（只读纯文本）
const fs = require('fs')
const { wrap: ctxWrap } = require('../lib/ctxmark')
const { h } = require('koishi')

const FILE = process.env.STYLE_FILE || './data/group-style.json'
let cache = null
let cacheAt = 0

function load() {
  if (cache && Date.now() - cacheAt < 30000) return cache
  try {
    cache = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    cacheAt = Date.now()
  } catch (e) { cache = null }
  return cache
}

module.exports = {
  name: 'anzai-style',
  apply(ctx, config) {
    const groups = (config && config.groups) || []

    ctx.middleware((session, next) => {
      const gid = session.guildId == null ? '' : String(session.guildId)
      if (!gid || gid.startsWith('-')) return next()
      if (groups.length && !groups.includes(gid)) return next()
      try {
        const data = load()
        const list = data && (data[gid] || data._default)
        if (!Array.isArray(list) || !list.length) return next()
        const block = '（本群的人平时这么说话，跟着用这个调子，不用照念：' +
          list.slice(0, 6).map((x) => `${x.situation}就说「${x.style}」`).join('；') + '）'
        // 拼到最后一条文字元素里，模型才看得见
        let done = false
        for (let i = session.elements.length - 1; i >= 0; i--) {
          const e = session.elements[i]
          if (e && e.type === 'text') {
            e.attrs.content = String(e.attrs.content || '') + '\n' + ctxWrap(block)
            done = true
            break
          }
        }
        if (!done) session.elements.push(h.text(ctxWrap(block)))
        console.log('[style] 注入群风格', list.length, '条')
      } catch (e) {}
      return next()
    }, true)
  },
}
