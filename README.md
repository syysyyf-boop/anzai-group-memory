# anzai-group-memory

从一台真实运行的 QQ 群机器人里抽出来的两个独立部件：**群聊记忆系统** 和 **出站消息去 AI 味后处理**。

跑这套的群约 1000 人、日活 1500+ 条消息，跑了几个月。下面写的是设计取舍和踩过的坑，代码量不大。

https://github.com/syysyyf-boop/anzai-group-memory

## 1. 记忆系统

五层结构，存 PostgreSQL：

```
L0  qq_group_msg      群消息原文（原料，不直接给模型看）
L1  qq_memory_v2      原子事实 observation
L2  qq_memory_v2      同主体合成 insight
L3  qq_memory_v2      按 QQ 聚合的人物卡 profile
    qq_memv2_cursor   处理到哪了
    qq_job_runs       每日任务记录
```

**写入（每天 23:00，或次日 00:00–06:00 补跑）**

```
游标 → 取新消息 120 条/块 → 过滤（机器人号、太短太长、纯图/表情、指令性语句）
  → 便宜模型抽 observation(JSON)
  → 昵称→QQ 只认 qq_alias 里出现 ≥2 次的真实昵称
  → 本地 bigram 找候选（≥0.92 直接跳，≥0.45 进裁决）
  → 模型裁决 add / update / skip
  → 跨天复现 hits≥2 才升长期
  → 同主体合成 insight、按 QQ 生成人物卡
  → 遗忘：recurrence≤1 且 14 天 → 归档
```

**读取**：只在私聊 / 被 @ / 叫名字时注入。打分 = 语义与字面的混合相似度 + 重要度 + 新鲜度 + 命中率，字面覆盖率太低时要求语义更高。注入前把 QQ 号剥掉。

### 为什么这么设计

- **先粗收，再靠复现淘汰。** 抽取那一刻判断不了「这句话以后还会不会被用到」，所以 L1 故意收得松。真正决定寿命的是 recurrence（跨天复现）和 14 天遗忘，不是抽取时的判断。
- **按 QQ 号归属，昵称只用来显示。** 群昵称天天改，改完人就散了。
- **人工锁的卡（`protected`）任何路径都不许自动归档或改写。** 这条后来发现原来的顶替逻辑没检查，才补上的。

## 2. 去 AI 味后处理

挂在出站口，**只删不改写**，因为改写会引入新的套路，而且模型自己就会往模板上靠。

规则三类：删客服腔（「当然！」「希望对你有帮助」）、去掉结尾的自我评语（「一个比较有意思的功能」「总体来说」）、去掉句末句号。

关键约束：**只动 `type === 'text'` 的元素**。at、图片、引用一个都不能碰——曾经有个补丁重建消息时把 at 丢了，所有人被 @ 都变成纯文本名字。

另外 `lib/ctxmark.js` 是个小工具：用不可见字符包住「只给模型看、不该写进历史库」的注入块，落库前 `strip()` 掉。忘了 strip 的话，数据库会被这些块污染（我们踩过，4122 条）。

## 目录

```
index.example.js     最小装配示例
lib/memkit.js        记忆内核：抽取、去重、巩固、检索
lib/memjob.js        每日整理任务（可单独跑）
lib/ctxmark.js       注入块标记 / 剥离
plugins/logmsg.js    群消息落库
plugins/memv2.js     记忆读写 + 每日调度
plugins/memadmin.js  .记得 / .忘 / .查
plugins/sticker.js   表情包 + 出站净化
plugins/techtopic.js 技术话题强制唤醒（绕过意愿值）
plugins/groupctx.js  群聊背景注入（最近 2h 里最相关的几条）
plugins/style.js     把群口癖拼进当前消息
plugins/learnstyle.js 每天从群聊提炼口癖，跨天复现才启用
data/group-style.example.json  口癖池结构示例
schema.sql           建表语句
```

## 跑起来

```bash
git clone https://github.com/syysyyf-boop/anzai-group-memory
cd anzai-group-memory
cp .env.example .env      # 填 QQ 号、群号、数据库、模型 key
psql "$DATABASE_URL" -f schema.sql
npm i
npm start
```

单独补跑某天的整理：

```bash
node lib/memjob.js --scope group_123456 --backfill --hours 48
```

## 配置说明

`.env.example` 里每一项的意思，以及填错会怎样：

| 变量 | 必填 | 是什么 | 不填的后果 |
|---|---|---|---|
| `BOT_QQ` | ✅ | 机器人自己的 QQ 号 | 连不上，或者把自己当成群友记进记忆 |
| `MASTER_QQ` | ✅ | 管理员 QQ，只有他能用 `.记得/.忘/.查` | 所有管理指令无效 |
| `MAIN_GROUP` | ✅ | 主群号，私聊时记忆默认落在这里 | 私聊写入失败 |
| `GROUPS` | ✅ | 允许工作的群，逗号分隔 | 一个群都不理 |
| `BOT_IDS` | ✅ | **不学的号**：机器人自己 + 群里其他 AI，逗号分隔 | 自己或别的机器人会进记忆、进人物卡 |
| `NAPCAT_TOKEN` | ✅ | NapCat 的 token，在 NapCat 配置里 | 连不上协议端 |
| `NAPCAT_WS` | ⬜ | 默认 `ws://127.0.0.1:3001` | 用默认值 |
| `DATABASE_URL` | ✅ | PostgreSQL 连接串 | 记忆全挂 |
| `DS_KEY` / `DS_BASE` / `DS_MODEL` | ✅ | 抽取记忆用的便宜模型（DeepSeek 或兼容接口） | 抽不出记忆，每天 23:00 空跑 |
| `UPSTREAM_*` | ✅ | 对话主模型的接口和 key | 不回复 |
| `MASTER_NAME` | ⬜ | 群里叫管理员的名字，用来把「@某某」换成真 at | 用默认「管理员」 |
| `STYLE_FILE` | ⬜ | 口癖池 JSON 路径 | 用 `./data/group-style.json` |
| `PERSONA_PATH` | ⬜ | 人设文件路径，learnstyle 会改写里面的风格段 | 改不了人设，不影响跑 |
| `TRANSFORMERS_PATH` / `MODEL_ROOT` | ⬜ | 向量模型位置 | 用 `@xenova/transformers` 默认 |

### 安全提醒

- **`.env` 不要提交**。仓库里只放 `.env.example`，真 key 只在部署机上。
- 上面这张表就是「哪些地方要自己填」的完整清单——本仓库里所有敏感项都已经是环境变量，代码里没有任何真实 QQ 号、群号、服务器路径或密钥。
- 如果 `.env` 曾经发给过别人、贴过群、或者进过别的 Git 仓库，那几把 key 就已经流出去了，只删文件收不回来，得去后台重新生成。

## 已知限制

- 私聊消息默认不入库，所以私聊没有长期记忆。
- 每日任务的「今天跑过没有」存在进程内存里，23:00 时进程正好在重启就会跳过当天。生产上建议改成读 `qq_job_runs`。
- 抽取失败只记日志不重试，接口挂掉会悄无声息地少记一天。
- 去 AI 味的正则会误伤，命中时打 `[polish] 原文 → 改后` 日志，方便收紧。
- 这套是按「QQ 群 + OneBot/Koishi」写的，换平台要改适配层。
- `learnstyle.js` 会改写 `persona.md` 里的风格段，正则依赖段落格式，改格式会误伤。

## License

MIT
