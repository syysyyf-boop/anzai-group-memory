// 群消息落库：Koishi 原本只在内存里处理完就丢，导致看不到群友在聊什么
// 写进 qq_group_msg，字段对齐，后面捞群聊背景直接复用
const pg = require('pg')

let pool = null
function db() {
  if (!pool) pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/anzai' })
  return pool
}

module.exports = {
  name: 'anzai-logmsg',
  apply(ctx, config) {
    const groups = (config && config.groups) || []

    ctx.on('message', async (session) => {
      try {
        const gid = session.guildId == null ? '' : String(session.guildId)
        if (!gid || gid.startsWith('-')) return          // 私聊不记
        if (groups.length && !groups.includes(gid)) return
        // 剥掉 style 注入块（ctxmark 的注释就写着「不写进 L1 历史库」）
        const content = require('../lib/ctxmark').strip(String(session.content || ''))
        if (!content.trim()) return
        const msgId = session.messageId ? String(session.messageId) : null
        if (!msgId) return
        await db().query(
          `INSERT INTO qq_group_msg(msg_id, group_id, sender_id, sender_name, content, created_at)
           VALUES ($1,$2,$3,$4,$5,now())
           ON CONFLICT (msg_id) DO NOTHING`,
          [msgId, gid, String(session.userId || '0'), session.username || '', content.slice(0, 2000)]
        )
      } catch (e) {
        // 记不住就算了，绝不能因为它影响回话
      }
    })
  },
}
