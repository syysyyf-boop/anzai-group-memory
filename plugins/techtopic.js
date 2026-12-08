// 技术话题强制唤醒：命中技术问题就伪造一个 @ 自己，
// 走 atMention 那条路必回，和意愿值完全分开。
const { h } = require('koishi')

// 强信号：出现就基本可以确定是在说技术
const STRONG = /报错|错误代码|装不上|跑不起来|连不上|起不来|启动失败|超时|限流|余额不足|欠费|403|404|429|500|502|504|docker|npm|nodejs|node|python|git|sql|\bapi\b|token|prompt|claude|gpt|gemini|deepseek|ollama/i
// 弱信号：单独出现太常见，要凑够两个才算
const WEAK = /模型|配置|版本|延迟|调用|权重|接口|数据库|部署|中转|上下文|微调|订阅|充值|缓存|并发/i
// 必须是在问 / 在求助
const ASKING = /[?？]|怎么|为什么|为啥|是不是|能不能|有没有|如何|求助|帮我看|看一下|怎么办|啥情况|不会弄/i
// 报错片段通常不带问号，单独放行
const ERRORISH = /报错|错误代码|403|404|429|500|502|504|失败|超时|限流|起不来|连不上/i

function shouldWake(text) {
  const t = String(text || '')
  if (t.length < 6) return false
  const asking = ASKING.test(t)
  const errish = ERRORISH.test(t)
  if (STRONG.test(t) && (asking || errish)) return true
  const weakHits = (t.match(new RegExp(WEAK.source, 'gi')) || []).length
  return weakHits >= 2 && asking
}

const COOLDOWN_MS = 60 * 60 * 1000   // 同一个群 60 分钟内最多唤醒一次
const WAKE_PROB = 0.6                // 命中后再按这个概率决定要不要醒，1 = 每次都醒
const last = new Map()

module.exports = {
  name: 'anzai-techtopic',
  shouldWake,
  apply(ctx, config) {
    const groups = (config && config.groups) || []
    ctx.middleware((session, next) => {
      try {
        const gid = session.guildId ? String(session.guildId) : ''
        if (!gid || gid.startsWith('-')) return next()
        if (groups.length && !groups.includes(gid)) return next()
        const text = String(session.content || '')
        if (!shouldWake(text)) return next()
        const els = session.elements || []
        const atMe = els.some((e) => e && e.type === 'at' && String(e.attrs?.id) === String(session.selfId))
        if (atMe || /安仔/.test(text)) return next()
        const now = Date.now()
        if (now - (last.get(gid) || 0) < COOLDOWN_MS) return next()
        if (Math.random() > WAKE_PROB) { console.log('[techtopic] 命中但这次跳过'); return next() }
        last.set(gid, now)
        session.elements.unshift(h('at', { id: String(session.selfId) }, []))
        console.log('[techtopic] 强制唤醒:', text.slice(0, 40))
      } catch (e) {
        console.log('[techtopic] 失败', e.message)
      }
      return next()
    }, true)
  },
}
