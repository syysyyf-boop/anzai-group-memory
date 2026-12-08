// 整理任务：把未处理过的群消息变成记忆（抽取 → 去重裁决 → 落库 → 巩固）
const K = require('./memkit.js')

// 带退避的重试，别因为一次网络抖动丢掉一整天的记忆
async function withRetry(fn, tries = 3, baseMs = 2000) {
  let lastErr
  for (let i = 0; i < tries; i++) {
    try { return await fn() } catch (e) {
      lastErr = e
      if (i < tries - 1) await new Promise((r) => setTimeout(r, baseMs * Math.pow(2, i)))
    }
  }
  throw lastErr
}

const CHUNK = 120
const BOT_QQ = String(process.env.BOT_QQ || '')

function clean(t) {
  return String(t || '')
    .replace(/<at[^>]*>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function usable(r) {
  const c = clean(r.content)
  if (c.length < 2 || c.length > 300) return null
  if (String(r.sender_id) === BOT_QQ) return null
  if (K.BOT_IDS.has(String(r.sender_id))) return null
  if (K.isBotName(r.sender_name)) return null
  if (/^\[图片\]$|^\[表情\]$|^\[语音\]$/.test(c)) return null
  if (!/[\u4e00-\u9fffA-Za-z0-9]/.test(c)) return null
  return c
}

async function cursor(scope) {
  const r = await K.db().query(`SELECT last_msg_id FROM qq_memv2_cursor WHERE scope=$1`, [scope])
  return Number(r.rows[0]?.last_msg_id || 0)
}

async function setCursor(scope, id) {
  await K.db().query(
    `INSERT INTO qq_memv2_cursor(scope,last_msg_id,updated_at) VALUES($1,$2,now())
     ON CONFLICT (scope) DO UPDATE SET last_msg_id=GREATEST(qq_memv2_cursor.last_msg_id,$2), updated_at=now()`,
    [scope, id]
  )
}

async function fetchChunk(scope, afterId, gid, hours) {
  const cond = hours ? `AND created_at > now() - interval '${Number(hours)} hours'` : ''
  const r = await K.db().query(
    `SELECT id, sender_id, sender_name, content FROM qq_group_msg
      WHERE group_id=$1 AND id > $2 ${cond}
      ORDER BY id ASC LIMIT ${CHUNK}`,
    [gid, afterId]
  )
  return r.rows
}

async function processChunk(scope, rows, stat, aliasMap) {
  const items = []
  const map = []
  rows.forEach((r, i) => {
    const c = usable(r)
    if (!c) return
    items.push(`${i + 1}. ${r.sender_name || '某人'}(${r.sender_id}): ${c.slice(0, 150)}`)
    map.push(r)
  })
  if (items.length < 8) return

  let obs = []
  try {
    obs = await withRetry(() => K.extractObservations(items), 3, 2000)
  } catch (e) {
    stat.errors.push('extract(重试3次仍失败): ' + e.message)
    console.log('[memjob] 抽取失败，该块跳过（游标不前进，下轮会重来）:', e.message)
    throw e   // 让 runScope 中断，游标停在失败前，下次补
  }
  stat.extracted += obs.length
  if (!obs.length) return

  const pool = await K.loadActive(scope)
  for (const o of obs) {
    try {
      o.fact = clean(o.fact)
      if (o.fact.length < 4) continue
      if (o.subject && K.badSubject(o.subject)) { o.subject = null; o.qq = null }
      const msgIds = o.idx.map((n) => map[n - 1]?.id).filter(Boolean).slice(0, 20)
      // 昵称→QQ：只认群里真实出现过的昵称，不靠模型猜
      if (o.subject) {
        const hit = K.matchAlias(aliasMap, o.subject)
        if (hit) { o.subject = hit.name; o.qq = hit.qq }
        else { o.qq = null }
      }
      const cands = K.findCandidates(o, pool)
      const d = await K.adjudicate(o, cands)
      if (d.action === 'skip') { stat.skipped++; continue }
      if (d.action === 'update' && d.targetId) {
        await K.supersede(d.targetId, d.merged)
        stat.updated++
      } else {
        await K.saveObservation(scope, o, msgIds)
        stat.added++
      }
    } catch (e) {
      stat.errors.push('save: ' + e.message)
    }
  }
}

async function runScope(scope, gid, opts = {}) {
  const stat = { scope, chunks: 0, extracted: 0, added: 0, updated: 0, skipped: 0, errors: [], startedAt: new Date().toISOString() }
  let aliasMap = []
  try {
    aliasMap = await K.refreshAliases(scope, gid)
    const renamed = await K.syncNames(scope)
    if (renamed) stat.renamed = renamed
  } catch (e) { stat.errors.push('alias: ' + e.message) }
  let after = opts.backfill ? 0 : await cursor(scope)
  const startCursor = after
  for (let i = 0; i < (opts.maxChunks || 200); i++) {
    const rows = await fetchChunk(scope, after, gid, opts.hours)
    if (!rows.length) break
    stat.chunks++
    await processChunk(scope, rows, stat, aliasMap)
    after = rows[rows.length - 1].id
    await setCursor(scope, after)
    if (rows.length < CHUNK) break
  }
  let consolidateStat = null
  try {
    consolidateStat = await K.consolidateAll(scope)
  } catch (e) {
    stat.errors.push('consolidate: ' + e.message)
  }
  stat.fromCursor = startCursor
  stat.toCursor = after
  stat.consolidate = consolidateStat
  return stat
}

async function importLegacy(scope) {
  const rows = (await K.db().query(
    `SELECT content, created_at FROM qq_memory WHERE scope=$1 ORDER BY id ASC`, [scope]
  )).rows
  let added = 0
  for (const r of rows) {
    const c = clean(r.content)
    if (c.length < 6) continue
    const dup = (await K.db().query(
      `SELECT 1 FROM qq_memory_v2 WHERE scope=$1 AND content=$2 LIMIT 1`, [scope, c]
    )).rows.length
    if (dup) continue
    await K.db().query(
      `INSERT INTO qq_memory_v2(scope,kind,subject,content,importance,first_seen,last_seen)
       VALUES($1,'observation',NULL,$2,3,$3,$3)`,
      [scope, c.slice(0, 200), r.created_at]
    )
    added++
  }
  return added
}

module.exports = { runScope, processChunk, importLegacy, cursor, setCursor }

if (require.main === module) {
  const args = process.argv.slice(2)
  const get = (k, d) => {
    const i = args.indexOf('--' + k)
    return i >= 0 ? args[i + 1] : d
  }
  ;(async () => {
    const scope = get('scope', 'group_' + (process.env.MAIN_GROUP || ''))
    const gid = get('gid', scope.replace('group_', ''))
    const opts = {
      backfill: args.includes('--backfill'),
      hours: get('hours', null),
      maxChunks: Number(get('maxChunks', 200)),
    }
    if (args.includes('--import-legacy')) {
      console.log('legacy imported:', await importLegacy(scope))
      return
    }
    console.log('start', scope, opts)
    const stat = await runScope(scope, gid, opts)
    console.log(JSON.stringify(stat, null, 2))
    process.exit(0)
  })().catch((e) => { console.error(e); process.exit(1) })
}
