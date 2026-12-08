// 记忆管理指令：只给管理员用（MASTER_QQ），私聊或群里都行，前缀 .
// .记得 <内容>        手动加一条（保护起来，不会被自动整理改掉）
// .忘 <编号>|<关键词>  删掉（归档）匹配的记忆
// .查 <关键词>        看看库里有什么
const K = require('../lib/memkit.js')
const MASTER = String(process.env.MASTER_QQ || '')
const DEFAULT_SCOPE = 'group_' + (process.env.MAIN_GROUP || '')

function scopeOf(session) {
  return session.guildId ? 'group_' + session.guildId : DEFAULT_SCOPE
}

module.exports = {
  name: 'anzai-memadmin',
  apply(ctx) {
    ctx.command('记得 <内容:text>', '手动加一条记忆')
      .action(async ({ session }, content) => {
        if (String(session.userId) !== MASTER) return
        const t = String(content || '').trim()
        if (!t) return '内容呢'
        const r = await K.db().query(
          `INSERT INTO qq_memory_v2(scope,kind,subject,content,importance,protected)
           VALUES($1,'observation','手动',$2,5,true) RETURNING id`,
          [scopeOf(session), t]
        )
        return `记下了 #${r.rows[0].id}：${t.slice(0, 30)}`
      })

    ctx.command('忘 <目标:text>', '删掉匹配的记忆')
      .action(async ({ session }, target) => {
        if (String(session.userId) !== MASTER) return
        const t = String(target || '').trim()
        if (!t) return '要忘什么'
        if (/^#?\d+$/.test(t)) {
          const r = await K.db().query(
            `UPDATE qq_memory_v2 SET archived=true, updated_at=now() WHERE id=$1 AND NOT archived RETURNING content`,
            [Number(t.replace('#', ''))]
          )
          return r.rowCount ? `删了 #${t.replace('#', '')}` : `没找到 #${t.replace('#', '')}`
        }
        const r = await K.db().query(
          `UPDATE qq_memory_v2 SET archived=true, updated_at=now()
            WHERE scope=$1 AND NOT archived AND protected=false AND content LIKE $2 RETURNING id`,
          [scopeOf(session), '%' + t + '%']
        )
        return r.rowCount ? `删了 ${r.rowCount} 条（含「${t}」）` : `没找到含「${t}」的`
      })

    ctx.command('查 <关键词:text>', '查记忆')
      .action(async ({ session }, kw) => {
        if (String(session.userId) !== MASTER) return
        const t = String(kw || '').trim()
        const r = t
          ? await K.db().query(
              `SELECT id,kind,substr(content,1,40) c FROM qq_memory_v2
                WHERE scope=$1 AND NOT archived AND content LIKE $2 ORDER BY id DESC LIMIT 8`,
              [scopeOf(session), '%' + t + '%']
            )
          : await K.db().query(
              `SELECT id,kind,substr(content,1,40) c FROM qq_memory_v2
                WHERE scope=$1 AND NOT archived ORDER BY id DESC LIMIT 8`,
              [scopeOf(session)]
            )
        if (!r.rowCount) return '没有'
        return r.rows.map((x) => `#${x.id} [${x.kind[0]}] ${x.c}`).join('\n')
      })
  },
}
