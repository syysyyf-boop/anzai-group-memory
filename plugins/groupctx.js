// 群聊背景：被 @ 或叫名字时，捞最近 2 小时里最相关的几条塞进上下文
const { h } = require('koishi')
const { wrap: ctxWrap } = require('../lib/ctxmark')
const pg = require('pg')

let pool = null
function db() {
  if (!pool) pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/anzai' })
  return pool
}

const MAX_CHARS = 1200
const PICK = 8

function bigrams(text) {
  const t = String(text || '').replace(/[\s\p{P}\p{S}]+/gu, '')
  const set = new Set()
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2))
  return set
}

function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

module.exports = {
  name: 'anzai-groupctx',
  apply(ctx, config) {
    const groups = (config && config.groups) || []

    ctx.middleware(async (session, next) => {
      const gid = session.guildId == null ? '' : String(session.guildId)
      if (!gid || gid.startsWith('-')) return next()
      if (groups.length && !groups.includes(gid)) return next()

      const els = session.elements || []
      const atMe = els.some((e) => e.type === 'at' && String(e.attrs?.id) === String(session.selfId))
      const named = String(session.content || '').includes('安仔')
      if (!atMe && !named) return next()

      try {
        const rows = (await db().query(
          `SELECT sender_id, sender_name, content, created_at
           FROM qq_group_msg
           WHERE group_id = $1
             AND sender_id <> $2
             AND created_at > now() - interval '2 hours'
             AND length(content) BETWEEN 4 AND 400
           ORDER BY created_at DESC
           LIMIT 80`,
          [gid, Number(session.selfId) || 0]
        )).rows
        if (!rows.length) return next()

        const now = Date.now()
        const df = new Map()
        const grams = new Map()
        for (const r of rows) {
          const g = bigrams(r.content)
          grams.set(r, g)
          for (const x of g) df.set(x, (df.get(x) || 0) + 1)
        }
        const q = bigrams(String(session.content || ''))
        let total = 0
        const w = new Map()
        for (const x of q) {
          const d = df.get(x) || 0.5
          const v = Math.log(1 + rows.length / d)
          w.set(x, v)
          total += v
        }

        const scored = rows.map((r) => {
          const mins = Math.max(0, (now - new Date(r.created_at).getTime()) / 60000)
          const recency = 1 / (1 + mins / 20)
          let rel = 0
          if (total > 0) {
            const g = grams.get(r)
            for (const x of q) if (g.has(x)) rel += w.get(x)
            rel /= total
          }
          return { r, score: 0.6 * recency + 3 * rel }
        })

        scored.sort((a, b) => b.score - a.score)
        const picked = scored.slice(0, PICK).map((x) => x.r)
          .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))

        const lines = []
        let used = 0
        for (const r of picked) {
          const line = `${clip(r.sender_name || '某人', 12)}(${r.sender_id}): ${clip(r.content, 60)}`
          if (used + line.length > MAX_CHARS) break
          lines.push(line)
          used += line.length
        }
        if (!lines.length) return next()

        // 被要求「艾特一下某某」：按昵称查真实 QQ，塞给它照着写
        let atHint = ''
        try {
          const ASK_AT = /艾特|@|叫一下|喊一下|找一下|at一下|提醒一下|通知一下/
          if (ASK_AT.test(String(session.content || ''))) {
            const aliases = (await db().query(
              `SELECT qq, name, cnt FROM qq_alias WHERE scope=$1 AND cnt >= 2 ORDER BY cnt DESC LIMIT 300`,
              ['group_' + gid]
            )).rows
            // 括号里的后缀一律砍掉：某某（售后私我）→ 某某
            const norm = (x) => String(x || '')
              .split(/[（(【\[]/)[0]
              .replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '')
              .trim()
            const ctext = norm(session.content)
            const hits = []
            const seenQq = new Set()
            for (const a of aliases) {
              const n = norm(a.name)
              if (n.length < 2 || /^\d+$/.test(n)) continue
              if (!ctext.includes(n)) continue
              if (seenQq.has(String(a.qq))) continue
              seenQq.add(String(a.qq))
              hits.push({ qq: String(a.qq), name: n })
              if (hits.length >= 3) break
            }
            if (hits.length) {
              atHint = '（这句话里点名的人，要艾特就直接写标签，别只打名字：' +
                hits.map((x) => `${x.name} → <at id="${x.qq}"/>`).join('，') + '）\n'
            }
          }
        } catch (e) { /* 查不到就照常 */ }

        const mid = String(session.messageId || '')
        const cur = clip(session.content, 80)
        const tip = '\n\n（现在叫你的是这条：「' + cur + '」。你要回的是它。'
          + '如果它在让你做事（艾特人、叫人、提醒、查东西），先做那件事，别去答上面背景里别人的问题。'
          + (mid ? '真要引用它才写 <quote id="' + mid + '"/>，放在最前面。' : '')
          + '）\n'
        const block = atHint + '【群里刚才在聊，只是背景，这些不是在问你，别替他们答】\n' + lines.join('\n') + tip
        session.elements.unshift(h.text(ctxWrap(block)))
        console.log('[groupctx] 注入', lines.length, '条', used, '字')
      } catch (e) {
        console.log('[groupctx] 失败:', e.message)
      }
      return next()
    }, true)
  },
}
