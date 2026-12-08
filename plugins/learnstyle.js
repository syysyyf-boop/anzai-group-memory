// 学说话（累积池版）
// 候选入池计分，跨两天以上反复出现的才启用；排除机器人；脏话不入池
const fs = require('fs')
const pg = require('pg')

const STYLE_FILE = process.env.STYLE_FILE || './data/group-style.json'
const PERSONA = process.env.PERSONA_PATH || './data/persona.md'
const INTERVAL = 24 * 3600 * 1000     // 一天跑一次
const SAMPLE = 800                    // 每次取多少条语料
const BOT_QQ = String(process.env.BOT_QQ || '')
// 不进池的号：自己 + 群里其他的机器人（逗号分隔多个）
const BOT_IDS = [BOT_QQ, ...String(process.env.BOT_IDS || '').split(',').map((s) => s.trim())].filter(Boolean)
const MIN_HITS = 2                    // 跨天命中几次才启用
const KEEP = 15                       // 最多注入几条
const STALE_DAYS = 30                 // 这么久没再出现就停用

// 脏话 / 人身攻击 / 涉政，一律不进池
const BLACKLIST = /操|草泥马|cnm|nmsl|你妈|妈的|傻逼|煞笔|沙比|贱|婊|死妈|鸡巴|屌|滚蛋|尼玛|狗日|支那|台独|港独/i

let pool = null
function db() {
  if (!pool) pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/anzai' })
  return pool
}

async function distill(gid) {
  // 排除机器人自己的话，不然它在自学成才
  const rows = (await db().query(
    `SELECT sender_name, content FROM qq_group_msg
      WHERE group_id=$1 AND sender_id <> ALL($2::bigint[]) AND length(content) BETWEEN 4 AND 200
      ORDER BY created_at DESC LIMIT $3`, [gid, BOT_IDS.map(Number), SAMPLE])).rows
  if (rows.length < 60) return null

  const text = rows.reverse().map((r) => `${r.sender_name || '某人'}: ${r.content}`).join('\n')
  const body = {
    model: process.env.DS_MODEL || 'deepseek-flash',
    thinking: { type: 'disabled' },
    max_tokens: 1200,
    temperature: 0.4,
    messages: [{
      role: 'user',
      content: '下面是一个群聊记录。提炼这个群「说话的方式」：群友在不同场合会用的具体说法、口头禅、缩写、梗。\n要求：\n- 输出 10 到 15 条，每条两行：situation（什么情况下说）和 style（就用这个说法）\n- 只要至少三个人用过、或反复出现的说法。只有一两个人在用的、某个人专属的口癖，一律不要\n- 不要书面语、不要「表达赞同」这种描述，只要他们真的打出来的那几个字\n- style 要具体能直接照用，比如「用 我不行了」而不是「表达无奈」\n- 不要总结话题，只要说法。不要骂人的话\n- situation 要具体，不能写成「表达情绪」这种大而空的\n- 严格输出 JSON 数组 [{"situation":"...","style":"..."}]，不要别的话\n\n日志：\n' + text,
    }],
  }
  const r = await fetch((process.env.DS_BASE || 'https://api.deepseek.com/v1').replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (process.env.DS_KEY || ''), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const d = await r.json()
  const out = String(d?.choices?.[0]?.message?.content || '')
  const m = out.match(/\[[\s\S]*\]/)
  if (!m) return null
  try { return JSON.parse(m[0]) } catch (e) { return null }
}

// 入池：已存在就 hits+1、刷新 last_seen；新的一律从 1 开始
async function poolUpsert(gid, arr) {
  let fresh = 0, bumped = 0, dropped = 0
  for (const x of arr) {
    const situation = String(x?.situation || '').trim().slice(0, 40)
    const style = String(x?.style || '').trim().slice(0, 30)
    if (!situation || !style) continue
    if (BLACKLIST.test(style) || BLACKLIST.test(situation)) { dropped++; continue }
    const norm = (situation + style).replace(/\s+/g, '').toLowerCase().slice(0, 120)
    const r = await db().query(
      `INSERT INTO qq_style_pool(gid, situation, style, norm, hits)
       VALUES ($1,$2,$3,$4,1)
       ON CONFLICT (gid, norm) DO UPDATE
         SET hits = qq_style_pool.hits + 1,
             last_seen = CURRENT_DATE,
             style = EXCLUDED.style,
             situation = EXCLUDED.situation
       RETURNING (xmax = 0) AS inserted`,
      [gid, situation, style, norm]
    )
    if (r.rows[0]?.inserted) fresh++
    else bumped++
  }
  return { fresh, bumped, dropped }
}

async function refreshActive(gid) {
  await db().query(
    `UPDATE qq_style_pool SET active=true
      WHERE gid=$1 AND NOT active AND hits >= $2::int AND last_seen >= CURRENT_DATE - ($3::int)`,
    [gid, MIN_HITS, STALE_DAYS]
  )
  const off = await db().query(
    `UPDATE qq_style_pool SET active=false
      WHERE gid=$1 AND active AND last_seen < CURRENT_DATE - ($2::int)`,
    [gid, STALE_DAYS]
  )
  return off.rowCount
}

async function dumpActive(gid) {
  return (await db().query(
    `SELECT situation, style, hits FROM qq_style_pool
      WHERE gid=$1 AND active AND last_seen >= CURRENT_DATE - ($2::int)
      ORDER BY hits DESC, last_seen DESC LIMIT $3`,
    [gid, STALE_DAYS, KEEP]
  )).rows
}

function writeStyle(gid, arr) {
  let data = {}
  try { data = JSON.parse(fs.readFileSync(STYLE_FILE, 'utf8')) } catch (e) {}
  data[gid] = arr.map((x) => ({ situation: x.situation, style: x.style }))
  fs.writeFileSync(STYLE_FILE, JSON.stringify(data, null, 1), 'utf8')

  let p = fs.readFileSync(PERSONA, 'utf8')
  // 人设只收通用的短语气词：纯数字、带具体名词的不要
  const okForPersona = (x) => {
    const t = String(x.style || '').replace(/\s/g, '')
    if (t.length > 10) return false                                  // 太长的是整句话，不是语气词
    if (/^\d+$/.test(t)) return false                                // 纯数字
    if (/表情包|图片|视频|头像/.test(t)) return false                  // 带具体名词
    return true
  }
  const personaPick = arr.filter(okForPersona).slice(0, 8)
  const lines = personaPick.map((x) => `- ${x.situation}就说「${x.style}」`).join('\n')
  const block = '【这个群的人平时这么说话，跟着用】\n' + lines +
    '\n（这只是语气，不用来骂人、不用来讽刺群友、正经问题别用；一次回复最多用一个）\n\n'
  if (p.includes('【这个群的人平时这么说话，跟着用】')) {
    const re = /【这个群的人平时这么说话，跟着用】[\s\S]*?(?=\n【|$)/
    p = p.replace(re, block.trim() + '\n')
  } else {
    p = p.replace('【硬性规则】', block + '【硬性规则】')
  }
  fs.writeFileSync(PERSONA, p, 'utf8')
}

module.exports = {
  _internal: { distill, poolUpsert, refreshActive, dumpActive, writeStyle },
  name: 'anzai-learnstyle',
  apply(ctx, config) {
    const groups = (config && config.groups) || []
    async function tick() {
      try {
        const st = fs.statSync(STYLE_FILE)
        if (Date.now() - st.mtimeMs < INTERVAL) return
      } catch (e) {}
      for (const gid of groups) {
        try {
          const arr = await distill(gid)
          if (!arr || !arr.length) { console.log('[learn]', gid, '样本不足，跳过'); continue }
          const up = await poolUpsert(gid, arr)
          const off = await refreshActive(gid)
          const act = await dumpActive(gid)
          writeStyle(gid, act)
          console.log('[learn]', gid, `抽出${arr.length} 新增${up.fresh} 累计${up.bumped} 拉黑${up.dropped} 停用${off} 启用${act.length}`)
        } catch (e) { console.log('[learn] 失败', gid, e.message) }
      }
    }
    setTimeout(() => { tick().catch((e) => console.log('[learn] 首次失败', e.message)) }, 60000)
    setInterval(() => { tick().catch((e) => console.log('[learn] 失败', e.message)) }, 6 * 3600 * 1000)
  },
}
