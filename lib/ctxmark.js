// 注入块标记：只在当前这一轮给模型看，不写进 L1 历史库
// 用不可见字符包裹，模型几乎不消耗 token，正则能精确剥离
const OPEN = '\u2063\u200b'
const CLOSE = '\u200b\u2063'
const RE = /\u2063\u200b[\s\S]*?\u200b\u2063/g

function wrap(s) {
  return OPEN + String(s == null ? '' : s) + CLOSE
}

function strip(s) {
  return String(s == null ? '' : s).replace(RE, '')
}

module.exports = { wrap, strip, OPEN, CLOSE, RE }
