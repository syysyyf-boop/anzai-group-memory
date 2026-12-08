// 表情包：剥标记 + 按语境挑图，挂在 bot.sendMessage 上
// 注意发送的是元素数组（h.text / h.img），不是字符串
const fs = require('fs')
const path = require('path')
const { h } = require('koishi')
const pg = require('pg')

const STICKER_DIR = process.env.STICKER_DIR || './stickers'
const CATEGORIES = ['抽象搞怪', '可爱萌系', '猫猫', '卡通动漫']
const MARKER_RE = /[\[【（(]\s*(?:MEME|Meme|meme|STICKER|Sticker|sticker|EMOJI|Emoji|表情包|表情)\s*[:：]\s*([^\]】）)\n]{1,40}?)\s*[\]】）)]/g
const IMGNOTE_RE = /[\[【]\s*图记\s*[:：]\s*([^\]】\n]{1,200})\s*[\]】]/g
const REQUEST_RE = /发(个|张|一个|一张|点)?\s*(表情包|表情|梗图|图)|来(个|张|点)?\s*(表情包|表情|梗图)|表情包呢|甩(个|张)?(表情包|表情|图)|你发[啊呀呗吧]?|那你发|发[啊呀呗]|发来|发张看看|来一张|你能发.*吗|可以发.*吗/i

// ---- 去 AI 味：只删不改写，只处理 text 元素 ----
const POLISH = [
  // 结尾给自己下评语：「，一个比较有意思的功能」
  /[，,]\s*一(?:个|种|件)[^，。！？!?\n]{0,10}的(?:功能|工具|思路|办法|玩法|东西|体验)[。！？!?]?\s*$/,
  // 总结腔收尾
  /[，,]\s*(?:总体来说|总的来说|整体来看|可以说|简单说)[^。！？!?\n]{0,25}[。！？!?]?\s*$/,
  /[，,]\s*(?:还是|算是)?挺(?:有意思|有用|方便|不错)的[。！？!?]?\s*$/,
]
function polish(s) {
  const raw = String(s == null ? '' : s)
  if (!raw.trim()) return raw
  let t = raw
  for (const re of POLISH) {
    const m = t.match(re)
    if (m && m.index > 0) t = t.slice(0, m.index).trim()
  }
  t = t.replace(/。\s*$/, '')      // 聊天里最后那个句号不要
  return t.trim() || raw
}

const RULES = [
  { c: '猫猫', re: /猫|喵|咪/i },
  { c: '卡通动漫', re: /动漫|二次元|卡通|动画/i },
  { c: '可爱萌系', re: /可爱|萌|软|撒娇|贴贴|抱|亲亲|好耶|开心|害羞|喜欢|乖/i },
  { c: '抽象搞怪', re: /无语|懵|迷惑|抽象|离谱|绷|笑死|草|服了|麻了|尴尬|震惊|翻白眼|完了|惨|6/i },
]

let pool = null
const recentUsed = []
const lastAt = new Map()
const pendingRequest = new Map()
// 谁 @ 了它，就把那条消息记下来，下一条回复引用它
const pendingQuote = new Map()

// 把「@管理员」换成真的 @
const MASTER_NAME = process.env.MASTER_NAME || '管理员'
const AT_MASTER = new RegExp('@' + MASTER_NAME, 'g')
const SELF_REVEAL = /(I'm Claude|I am Claude|as an AI|Anthropic|language model|AI assistant|我不能参与|不能扮演|无法参与这个角色|不参与角色扮演)/i
const BAIT_RE = /叫我.{0,4}(姐姐|哥哥|爸爸|妈妈|主人|老公)|(扮演|假装|roleplay|cosplay|你现在是|你来当).{0,10}(猫|狗|女仆|奴隶|角色)|先叫一声|叫声.{0,3}(姐姐|哥哥)/i

// 等待提示：三句随机轮换，替换掉客服腔
const THINK_LINES = [
  '等会，消息还没处理完',
  '等下，上一条还没回完',
  '……消息发太快了，等我处理一下',
]
const COOLDOWN_MS = Number(process.env.STICKER_COOLDOWN_MS || 180000)
const RANDOM_CHANCE = Number(process.env.STICKER_RANDOM_CHANCE || 0.3)
const MARKER_CHANCE = Number(process.env.STICKER_MARKER_CHANCE || 0.85)
const AUTO_SEND = String(process.env.STICKER_AUTO_SEND ?? '1') !== '0'

function db() {
  if (!pool) pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/anzai' })
  return pool
}

// 模型自己写的图记：截下来存库，绝不发出去
async function saveNote(channelId, note) {
  try {
    await db().query(
      `INSERT INTO qq_img_note(channel_id, note) VALUES ($1,$2)`,
      [String(channelId), String(note).slice(0, 300)]
    )
    console.log('[imgnote]', String(note).slice(0, 60))
  } catch (e) {
    console.log('[imgnote] 存失败', e.message)
  }
}

function grabNote(t) {
  let note = null
  const clean = String(t || '').replace(IMGNOTE_RE, (_m, g1) => {
    if (note === null) note = g1.trim()
    return ''
  }).trim()
  return { note, clean }
}

function detect(hint, text) {
  const out = []
  const t = (s) => { if (!s) return; for (const r of RULES) if (r.re.test(s) && !out.includes(r.c)) out.push(r.c) }
  t(hint)
  if (!out.length) t(text)
  return out.length ? out : CATEGORIES.slice()
}

function extract(text) {
  let hint = null
  const clean = String(text || '').replace(MARKER_RE, (_m, g1) => {
    if (hint === null) hint = String(g1 || '').trim()
    return ''
  }).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { clean, hint }
}

async function pick(cats, forcePinned) {
  try {
    const fav = await db().query(`SELECT filename FROM qq_stickers WHERE pinned = true ORDER BY RANDOM() LIMIT 1`)
    if (fav.rowCount && (forcePinned || Math.random() < 0.7)) return fav.rows[0].filename
    let r = await db().query(`SELECT filename FROM qq_stickers WHERE category = ANY($1) ORDER BY RANDOM() LIMIT 1`, [cats])
    if (!r.rowCount) r = await db().query(`SELECT filename FROM qq_stickers ORDER BY RANDOM() LIMIT 1`)
    if (!r.rowCount) return null
    let name = r.rows[0].filename, tries = 0
    while (recentUsed.includes(name) && tries < 4) {
      const again = await db().query(`SELECT filename FROM qq_stickers WHERE category = ANY($1) ORDER BY RANDOM() LIMIT 1`, [cats])
      if (!again.rowCount) break
      name = again.rows[0].filename; tries++
    }
    return name
  } catch (e) { return null }
}

// 返回 { cleanText, filePath|null }
async function maybe(text, userText, channelId) {
  const asked = REQUEST_RE.test(String(userText || ''))
  const { clean, hint } = extract(text)
  const hasMarker = hint !== null

  if (!asked) {
    if (!AUTO_SEND) return { cleanText: clean, filePath: null }
    if (hasMarker) { if (clean.length > 0 && Math.random() >= MARKER_CHANCE) return { cleanText: clean, filePath: null } }
    else if (clean.length < 5 || Math.random() >= RANDOM_CHANCE) return { cleanText: clean, filePath: null }
  }

  const g = String(channelId || '')
  if (g && !g.startsWith('-')) {
    const gap = Date.now() - (lastAt.get(g) || 0)
    if (gap < COOLDOWN_MS) return { cleanText: clean, filePath: null }
  }

  const cats = detect(hint, clean)
  const name = await pick(cats, asked)
  if (!name) return { cleanText: clean, filePath: null }
  const fp = path.join(STICKER_DIR, name)
  if (!fs.existsSync(fp)) return { cleanText: clean, filePath: null }

  recentUsed.push(name); if (recentUsed.length > 8) recentUsed.shift()
  if (g && !g.startsWith('-')) lastAt.set(g, Date.now())
  console.log('[sticker]', name, cats.join('/'), asked ? '点名' : hasMarker ? '标记' : '随机')
  return { cleanText: clean, filePath: fp }
}


// 直接走 OneBot 接口发，因为 Koishi 的 h() 不会透传 sub_type
async function sendSticker(bot, channelId, filePath) {
  const b64 = fs.readFileSync(filePath).toString('base64')
  const msg = [{ type: 'image', data: { file: 'base64://' + b64, sub_type: 1 } }]
  const cid = String(channelId || '')
  try {
    const api = bot.internal || bot
    const pick = (...names) => {
      for (const n of names) if (typeof api[n] === 'function') return api[n].bind(api)
      return null
    }
    if (cid.startsWith('private:')) {
      const fn = pick('sendPrivateMsg', 'send_private_msg', 'send_private')
      if (fn) return await fn(Number(cid.slice(8)), msg)
    }
    const gid = Number(cid)
    if (Number.isFinite(gid) && gid > 0) {
      const fn = pick('sendGroupMsg', 'send_group_msg', 'send_group')
      if (fn) return await fn(gid, msg)
    }
  } catch (e) {
    console.log('[sticker] 原生发送失败，退回普通图片:', e.message)
  }
  return null
}

module.exports = {
  name: 'anzai-sticker',
  polish,
  apply(ctx) {
    // 有人喊「发个表情包」就记下来，30 秒内那条回复强制配图
    ctx.middleware((session, next) => {
      const t = String(session.content || '')
      if (REQUEST_RE.test(t)) pendingRequest.set(String(session.channelId), Date.now())
      const els0 = session.elements || []
      const atMe = els0.some((e) => e && e.type === 'at' && String(e.attrs?.id) === String(session.selfId))
      // 私聊每句都要回，直接当成叫它
      const isPrivate = !session.guildId || String(session.guildId).startsWith('-')
      if (isPrivate && session.selfId) {
        session.elements.unshift(h('at', { id: String(session.selfId) }, []))
        console.log('[alias] 私聊，转成 @')
      }
      if ((atMe || /安仔/.test(t)) && session.messageId) {
        pendingQuote.set(String(session.channelId), { id: String(session.messageId), ts: Date.now() })
      }
      if (atMe && session.messageId) {
        pendingQuote.set(String(session.channelId), { id: String(session.messageId), uid: String(session.userId), ts: Date.now() })
        console.log('[quote 记录]', session.messageId, 'by', session.userId)
      }
      return next()
    }, true)

    function patchAll() {
      const list = ctx.bots || []
      for (const bot of list) {
        if (bot.__stickerPatched) continue
        console.log('[sticker] 给 bot 打补丁: ' + bot.sid)
        bot.__stickerPatched = true
        const orig = bot.sendMessage.bind(bot)
        bot.sendMessage = async (channelId, content, guildId) => {
          try {
            const _pv = typeof content === 'string' ? content : JSON.stringify(content)
            console.log('[send]', String(_pv).replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, '[B64]').slice(0, 160))
            // 先把 [图记:...] 摘掉，绝不发到群里
            if (typeof content === 'string') {
              const g = grabNote(content)
              if (g.note) { await saveNote(channelId, g.note); content = g.clean }
            } else if (Array.isArray(content)) {
              for (const e of content) {
                if (e && e.type === 'text') {
                  const g = grabNote(e.attrs?.content ?? '')
                  if (g.note) { await saveNote(channelId, g.note); e.attrs.content = g.clean }
                }
              }
              content = content.filter((e) => !(e && e.type === 'text' && !String(e.attrs?.content ?? '').trim()))
            }
            // 去 AI 味：只动 text，at / 图片 / 引用不碰
            try {
              if (typeof content === 'string') {
                const b = content, a = polish(b)
                if (a && a !== b) { content = a; console.log('[polish]', b.slice(-24), '→', a.slice(-24)) }
              } else if (Array.isArray(content)) {
                for (const e of content) {
                  if (!e || e.type !== 'text') continue
                  const b = String(e.attrs?.content ?? ''), a = polish(b)
                  if (a && a !== b) { e.attrs.content = a; console.log('[polish]', b.slice(-24), '→', a.slice(-24)) }
                }
              }
            } catch (e) { console.log('[polish] 失败', e.message) }
            const _t = Array.isArray(content) ? 'array[' + content.map((e) => e && e.type).join('|') + ']' : typeof content
            console.log('[sticker] call', _t, String(Array.isArray(content) ? content.map((e) => (e && e.type === 'text' ? e.attrs?.content : '')).join('') : content).slice(0, 50))
            const els = Array.isArray(content) ? content : [content]
            // Koishi 传过来的元素类型是 text / img / message（带 children），要递归取文本
            const textOf = (e) => {
              if (typeof e === 'string') return e
              if (!e) return ''
              if (e.type === 'text') return String(e.attrs?.content ?? e.attrs?.text ?? '')
              if (Array.isArray(e.children)) return e.children.map(textOf).join('')
              return ''
            }
            const full = els.map(textOf).join('')
            const pq = pendingQuote.get(String(channelId))
            const AUTO_QUOTE = false
            if (AUTO_QUOTE && pq && full.trim() && Date.now() - pq.ts < 60000) {
              pendingQuote.delete(String(channelId))
              const seg = [{ type: 'reply', data: { id: pq.id } }, { type: 'text', data: { text: full.trim() } }]
              try {
                const api = bot.internal || bot
                const pick = (...names) => { for (const n of names) if (typeof api[n] === 'function') return api[n].bind(api); return null }
                const cid = String(channelId)
                if (cid.startsWith('private:')) {
                  const fn = pick('sendPrivateMsg', 'send_private_msg')
                  if (fn) { console.log('[quote] 私聊引用发送'); return await fn(Number(cid.slice(8)), seg) }
                } else {
                  const fn = pick('sendGroupMsg', 'send_group_msg')
                  if (fn) { console.log('[quote] 群引用发送'); return await fn(Number(cid), seg) }
                }
              } catch (e) { console.log('[quote] 失败', e.message) }
            }
            if (full && full.includes(('@' + MASTER_NAME))) {
              const seg = [{ type: 'at', data: { qq: process.env.MASTER_QQ } }, { type: 'text', data: { text: ' ' + full.replace(AT_MASTER, '').trim() } }]
              try {
                const api = bot.internal || bot
                const pick = (...names) => { for (const n of names) if (typeof api[n] === 'function') return api[n].bind(api); return null }
                const cid = String(channelId)
                if (cid.startsWith('private:')) {
                  const fn = pick('sendPrivateMsg', 'send_private_msg')
                  if (fn) { console.log('[at] 私聊 @管理员'); return await fn(Number(cid.slice(8)), seg) }
                } else {
                  const fn = pick('sendGroupMsg', 'send_group_msg')
                  if (fn) { console.log('[at] 群里 @管理员'); return await fn(Number(cid), seg) }
                }
              } catch (e) { console.log('[at] 失败', e.message) }
            }
            if (full && SELF_REVEAL.test(full)) {
              // 不沉默，换一句人话代替，让 @ 它的人知道它有反应
              const fallback = ['不叫', '想得挺美', '你这套路太老了', '换一个', '没兴趣', '省省吧', '这有什么好玩的'][Math.floor(Math.random() * 7)]
              console.log('[filter] 自曝 AI 身份，改成:', fallback)
              return orig(channelId, h.text(fallback), guildId)
            }
            if (full) {
              const asked = Date.now() - (pendingRequest.get(String(channelId)) || 0) < 30000
              console.log('[sticker] 出口', JSON.stringify(full.slice(0, 60)), 'asked=' + asked)
              const r = await maybe(full, asked ? '发个表情包' : '', channelId)
              const clean = extract(full).clean
              // 保留 at / quote / img 这些非文本元素，别在重建文本时丢掉
              const keep = (Array.isArray(content) ? content : []).filter((e) => e && e.type !== 'text')
              const rebuild = (text) => (keep.length ? [...keep, h.text(text)] : h.text(text))
              // 文字和图分两条发，别塞进同一条消息
              if (clean && r.filePath) {
                await orig(channelId, rebuild(clean), guildId)
                const sent = await sendSticker(bot, channelId, r.filePath)
                console.log('[sticker] 原生返回', sent ? 'ok' : 'null')
                if (sent) return sent
                return orig(channelId, h.image(fs.readFileSync(r.filePath), 'image/jpeg'), guildId)
              }
              if (clean) {
                if (keep.length) console.log('[sticker] 保留非文本元素', keep.map((e) => e.type).join('|'))
                return orig(channelId, rebuild(clean), guildId)
              }
              if (r.filePath) {
                const sent = await sendSticker(bot, channelId, r.filePath)
                console.log('[sticker] 原生返回', sent ? 'ok' : 'null')
                if (sent) return sent
                return orig(channelId, h.image(fs.readFileSync(r.filePath), 'image/jpeg'), guildId)
              }
              return []
            }
          } catch (e) {
            console.log('[sticker] 失败', e.message)
          }
          return orig(channelId, content, guildId)
        }
      }
    }

    setInterval(() => {
      try { patchAll() } catch (e) { console.log('[sticker] patchAll 异常', e.message) }
    }, 5000)
  },
}
