// 从环境变量读配置（替代原来私有的 config.local.js）
module.exports = {
  dsKey: process.env.DS_KEY || '',
  dsModel: process.env.DS_MODEL || 'deepseek-flash',
  dsBase: process.env.DS_BASE || 'https://api.deepseek.com/v1',
  napcatToken: process.env.NAPCAT_TOKEN || '',
}
