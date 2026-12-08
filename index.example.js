// 最小可跑的装配示例：只装本仓库提供的插件
const { Context } = require('koishi')
const app = new Context({ prefix: '.' })

const GROUPS = String(process.env.GROUPS || '').split(',').map(s => s.trim()).filter(Boolean)

app.plugin(require('@cordisjs/plugin-http'))
app.plugin(require('koishi-plugin-adapter-onebot'), {
  protocol: 'ws',
  selfId: process.env.BOT_QQ,
  token: process.env.NAPCAT_TOKEN,
  endpoint: process.env.NAPCAT_WS || 'ws://127.0.0.1:3001',
})

app.plugin(require('./plugins/logmsg.js'), { groups: GROUPS })   // 群消息落库（记忆的原料）
app.plugin(require('./plugins/sticker.js'))                      // 表情包 + 出站净化
app.plugin(require('./plugins/techtopic.js'), { groups: GROUPS })// 技术话题强制唤醒
app.plugin(require('./plugins/groupctx.js'), { groups: GROUPS }) // 群聊背景注入
app.plugin(require('./plugins/style.js'), { groups: GROUPS })    // 把群口癖拼进当前消息
app.plugin(require('./plugins/learnstyle.js'), { groups: GROUPS })// 每天从群聊提炼口癖
app.plugin(require('./plugins/memv2.js'), { groups: GROUPS })     // 记忆读写 + 每日整理
app.plugin(require('./plugins/memadmin.js'))                      // .记得 / .忘 / .查

app.start().then(() => console.log('[anzai] 起来了')).catch(e => console.error(e))
