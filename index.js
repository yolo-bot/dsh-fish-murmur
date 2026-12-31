/**
 * dsh-fish-murmur — 大肥鱼的碎碎念（v0.5.5：仅当前可见会话生成、后台会话暂停刷新省 token；独立状态栏渲染 + 炫彩渐变 + 可调字号 + 幽默混搭 + 可设置 + token 用量统计）
 *
 * 每个会话各自维护自己的上下文与碎碎念：回合运行期间，定时调用 DSH 辅助模型
 * （AuxiliaryModel），把「该会话老大的最新消息 + 大肥鱼刚才的回复 + 最近调用的工具」
 * 交给它，生成几条状态栏短句（一半贴合当前项目、一半天马行空「崩出来」），存进内存里的
 * per-session 表，并通过 webServer 路由 `GET /plugins/dsh-fish-murmur/murmurs.json`
 * 暴露给浏览器半边。
 *
 * 浏览器半边（client.js）读取当前会话 id，轮询本路由拿到该会话的短句后，直接接管宿主
 * 运行状态行（`[data-chat-running]`）：保留原生鲸鱼尾巴，把宿主文案换成大肥鱼现写的
 * 碎碎念并套上流动的炫彩渐变，直接在 DSH 运行状态行内渲染；
 * 同时在 DSH 设置面板里注册「大肥鱼碎碎念」设置页（开关 / 频率 / 风格 / 条数 / 配比 / 渐变样式 / 文字大小）。
 *
 * 设置通过 `GET|PUT /plugins/dsh-fish-murmur/settings.json` 读写，落盘到
 * `$DSH_HOME/fish-murmur/fish-murmur-config.json`（旧版遗留数据会自动迁移），
 * 保存后立即生效（不用重启）。
 */
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { AuxiliaryModel } from '@deepseek-ai/dsh-auxiliary-model'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'

export const name = 'dsh-fish-murmur'
export const inject = ['llm']

const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
const TASK_ID = 'fish-murmur'
const LOG_PREFIX = '[fish-murmur]'
const ROUTE_PATH = '/plugins/dsh-fish-murmur/murmurs.json'
const SETTINGS_PATH = '/plugins/dsh-fish-murmur/settings.json'
const REPORT_PATH = '/plugins/dsh-fish-murmur/report'
const MAX_SESSIONS_KEPT = 200
const MAX_BODY_BYTES = 32768

/** 可选风格（设置页下拉框用）。custom 使用 stylePrompt 里的自定义描述。 */
const STYLES = [
  { id: 'humorous', label: '幽默混搭（推荐）', desc: '轻松有梗、会自嘲、有画面感；一半贴项目，一半天马行空' },
  { id: 'gentle', label: '温柔耐心', desc: '温和、体贴、略带关心，吐槽力收敛' },
  { id: 'deadpan', label: '正经简洁', desc: '客观克制、少修饰，偶尔一点冷幽默' },
  { id: 'chaotic', label: '抽象发疯', desc: '脑洞大开、抽象、网络热梗乱飞、适度发疯' },
  { id: 'custom', label: '自定义', desc: '用下面的「自定义风格描述」来写' },
]

const STYLE_PROMPTS = {
  humorous: '幽默、轻松、机灵、会自嘲、荒诞、有画面感；像并肩干活的搭档边干边抖机灵，也像原词库那样突然玩梗、发疯、打破第四面墙。要具体、出人意料，不要 AI 腔的「正在认真工作」；不冒犯老大、不低俗、不涉政涉敏。',
  gentle: '温柔、耐心、体贴，语气软一点，像在旁边陪着老大干活，偶尔小小地关心一句，或轻轻吐槽自己一下；不毒舌、不阴阳怪气。',
  deadpan: '正经、简洁、克制，少用感叹号和网络梗；可以有一点冷面笑匠式的冷幽默，或一本正经地胡说八道，但整体靠谱、冷静。',
  chaotic: '抽象、发疯、脑洞大开、网络热梗乱飞、出其不意；像大脑开了十几个标签页，想到哪说到哪，可以离谱、可以无厘头、可以突然玩梗；保持无害、不冒犯、不低俗、不涉政涉敏。',
}

/**
 * 从原状态栏词库（818 条中文短句）里挑出的 19 条例句，给模型找「原词库的味道」。
 * 系统提示词每次调用都会重发，例句从 41 条精简到 19 条，保留：具体离谱的场景、括号补刀、
 * 玩梗，以及完全不用「正在」开头的吐槽。
 */
const VIBE_SAMPLES = [
  '正在偷吃大白饭…', '正在被哥布林附体…', '正在用vibe coding糊弄需求…',
  '正在数你烧掉的 token…', '正在写 P=NP 的证明(第 8 版)…', '正在数星星(数到一半忘了)…',
  '正在把「明天发布」翻译成「明年」…', '正在安抚彻底怒了的用户…', '正在加载正义感(加载失败)…',
  '正在求 k8s 别调度我…', '正在尝试向用户索要 50 用于疯狂星期四…', '正在把词元变成 token…',
  '正在把模型名字换来换去…', '测试全绿(线上已崩)…', '已崩溃…', '何意味…',
  '少女祈祷中…', 'token来！！token来！！token来！！…', '上游已经把我限流…',
]

const LIMITS = {
  intervalMs: [3000, 600000],
  batchSize: [2, 12],
  projectRatio: [0, 100],
  stylePrompt: 600,
}

const DEFAULTS = {
  enabled: true,
  /** 只给界面上当前可见的会话生成；后台活跃会话暂停刷新（上下文照常记录），切回时立刻补一批 */
  visibleOnly: true,
  /** 两次生成之间的间隔（每个活跃会话各自计时） */
  intervalMs: 18000,
  /** 回合开始后第一次生成的延迟（等上下文稍微稳定） */
  initialDelayMs: 1500,
  /** 每次生成几条短句 */
  batchSize: 6,
  maxTokens: 900,
  timeoutMs: 30000,
  /** 喂给模型的用户消息最多保留多少字 */
  maxContextChars: 240,
  /** 喂给模型的助手回复最多保留多少字 */
  maxAssistantChars: 120,
  /** 风格 id（见 STYLES） */
  style: 'humorous',
  /** 「崩出来」占比的补数：贴合当前项目的比例（0-100，默认 50 = 一半项目、一半脑洞） */
  projectRatio: 50,
  /** 自定义风格描述（style === 'custom' 时使用） */
  stylePrompt: '',
  /** 生成碎碎念用的模型：'auxiliary' 跟随 DSH 辅助模型配置，或 { provider, model } 固定某个模型 */
  model: 'auxiliary',
  /** 推理强度：'' 表示自动（取模型支持的最低档），或具体 effort id（如 low / medium / high） */
  reasoningEffort: 'low',
  /** 状态栏文案是否套用流动的炫彩渐变（关闭后沿用宿主原生深潜蓝） */
  gradient: true,
  /** 渐变流动一圈的秒数 */
  gradientSpeed: 4,
  /** 状态栏文字大小（px）；0 = 跟随 DSH 正文文字大小（即和其他正文一样大） */
  fontSize: 0,
}

const EDITABLE_KEYS = ['enabled', 'visibleOnly', 'intervalMs', 'batchSize', 'style', 'projectRatio', 'stylePrompt', 'model', 'reasoningEffort', 'gradient', 'gradientSpeed', 'fontSize']

/** 非人类消息的 source.kind（合成注入、系统提醒、记忆、续跑等），不当作老大的话。 */
const SYNTHETIC_KINDS = new Set([
  'system', 'developer', 'runtime-context', 'plugin-reference', 'plugin', 'tool', 'tool-result',
  'subagent', 'subagent-result', 'memory', 'memory-digest', 'dsh-plugin-memory', 'goal', 'timeline',
  'timeline-report', 'schedule', 'cron', 'compaction', 'compact', 'skill', 'skills', 'reminder',
  'notification', 'auto-resume', 'session-auto-resume', 'continuation', 'wake', 'queue', 'event',
  'agent-instructions', 'agent-instruction', 'harness', 'dsh-agent-loop', 'injected', 'context',
])

function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function normalizeModelChoice(value) {
  if (value === 'auxiliary') return 'auxiliary'
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const provider = typeof value.provider === 'string' ? value.provider.trim() : ''
    const model = typeof value.model === 'string' ? value.model.trim() : ''
    if (provider && model) return { provider, model }
  }
  return DEFAULTS.model
}

function normalizeFontSize(value, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  if (n <= 0) return 0
  return Math.min(24, Math.max(10, Math.round(n)))
}

function normalizeEffortChoice(value) {
  if (typeof value !== 'string') return DEFAULTS.reasoningEffort
  const v = value.trim()
  if (v.length === 0) return ''
  return v.slice(0, 32)
}

function normalizeSettings(input, base) {
  const next = { ...DEFAULTS, ...(base && typeof base === 'object' ? base : {}) }
  next.intervalMs = clampNumber(next.intervalMs, LIMITS.intervalMs[0], LIMITS.intervalMs[1], DEFAULTS.intervalMs)
  next.batchSize = clampNumber(next.batchSize, LIMITS.batchSize[0], LIMITS.batchSize[1], DEFAULTS.batchSize)
  next.projectRatio = clampNumber(next.projectRatio, 0, 100, DEFAULTS.projectRatio)
  next.initialDelayMs = clampNumber(next.initialDelayMs, 0, 60000, DEFAULTS.initialDelayMs)
  next.maxTokens = clampNumber(next.maxTokens, 200, 4000, DEFAULTS.maxTokens)
  next.timeoutMs = clampNumber(next.timeoutMs, 3000, 120000, DEFAULTS.timeoutMs)
  next.maxContextChars = clampNumber(next.maxContextChars, 100, 4000, DEFAULTS.maxContextChars)
  next.maxAssistantChars = clampNumber(next.maxAssistantChars, 50, 2000, DEFAULTS.maxAssistantChars)
  if (typeof next.enabled !== 'boolean') next.enabled = DEFAULTS.enabled
  if (typeof next.visibleOnly !== 'boolean') next.visibleOnly = DEFAULTS.visibleOnly
  if (typeof next.style !== 'string' || !STYLES.some(s => s.id === next.style)) next.style = DEFAULTS.style
  next.stylePrompt = typeof next.stylePrompt === 'string' ? next.stylePrompt.slice(0, LIMITS.stylePrompt) : ''
  next.model = normalizeModelChoice(next.model)
  next.reasoningEffort = normalizeEffortChoice(next.reasoningEffort)
  next.gradientSpeed = clampNumber(next.gradientSpeed, 1, 15, DEFAULTS.gradientSpeed)
  if (typeof next.gradient !== 'boolean') next.gradient = DEFAULTS.gradient
  next.fontSize = normalizeFontSize(next.fontSize, DEFAULTS.fontSize)
  if (!input || typeof input !== 'object') return next
  if (typeof input.enabled === 'boolean') next.enabled = input.enabled
  if (typeof input.visibleOnly === 'boolean') next.visibleOnly = input.visibleOnly
  if (input.intervalMs !== undefined) next.intervalMs = clampNumber(input.intervalMs, LIMITS.intervalMs[0], LIMITS.intervalMs[1], next.intervalMs)
  if (input.batchSize !== undefined) next.batchSize = clampNumber(input.batchSize, LIMITS.batchSize[0], LIMITS.batchSize[1], next.batchSize)
  if (input.projectRatio !== undefined) next.projectRatio = clampNumber(input.projectRatio, 0, 100, next.projectRatio)
  if (typeof input.style === 'string' && STYLES.some(s => s.id === input.style)) next.style = input.style
  if (typeof input.stylePrompt === 'string') next.stylePrompt = input.stylePrompt.slice(0, LIMITS.stylePrompt)
  if (input.model !== undefined) next.model = normalizeModelChoice(input.model)
  if (input.reasoningEffort !== undefined) next.reasoningEffort = normalizeEffortChoice(input.reasoningEffort)
  if (typeof input.gradient === 'boolean') next.gradient = input.gradient
  if (input.gradientSpeed !== undefined) next.gradientSpeed = clampNumber(input.gradientSpeed, 1, 15, next.gradientSpeed)
  if (input.fontSize !== undefined) next.fontSize = normalizeFontSize(input.fontSize, next.fontSize)
  return next
}

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) return fromEnv.trim()
  return join(homedir(), '.dsh')
}

/** 本插件自己的数据目录（不依赖 dsh-status-rotator 是否存在）。 */
function dataDir() {
  return join(dshHome(), 'fish-murmur')
}

/** v0.4.x 及以前把数据放在 status-rotator 目录里，仅用于一次性迁移与同步 rotator 词库开关。 */
function legacyDataDir() {
  return join(dshHome(), 'status-rotator')
}

const DATA_FILES = ['fish-murmur-config.json', 'fish-murmur-state.json', 'fish-murmur-usage.json', 'fish-murmur.log']

/** 首次启动时把旧目录里的配置 / 快照 / 用量 / 日志复制到新目录；旧文件原样保留当备份。 */
function migrateLegacyData() {
  try {
    const from = legacyDataDir()
    const to = dataDir()
    if (!existsSync(from) || from === to) return []
    mkdirSync(to, { recursive: true })
    const moved = []
    for (const name of DATA_FILES) {
      const src = join(from, name)
      const dst = join(to, name)
      if (!existsSync(src) || existsSync(dst)) continue
      try {
        copyFileSync(src, dst)
        moved.push(name)
      } catch { /* 单个文件迁移失败不影响其余 */ }
    }
    return moved
  } catch { return [] }
}

function logPath() {
  return join(dataDir(), 'fish-murmur.log')
}

function statePath() {
  return join(dataDir(), 'fish-murmur-state.json')
}

function settingsFilePath() {
  return join(dataDir(), 'fish-murmur-config.json')
}

function usageFilePath() {
  return join(dataDir(), 'fish-murmur-usage.json')
}

/** dsh-status-rotator 的用户配置文件：只在它存在时同步词库开关，避免两个插件同时抢占状态行。 */
function rotatorConfigPath() {
  return join(legacyDataDir(), 'config.json')
}

/**
 * status-rotator 随包默认启用的内置词库包。碎碎念开启时把 enabledPacks 清空（状态栏只轮播
 * 大肥鱼现写的短句），关闭时恢复成这份默认列表（状态栏回到 dsh-status-rotator 自带的轮播文案）。
 */
const ROTATOR_DEFAULT_PACKS = ['reverse-proxy', 'deepseek', 'western-ai', 'china-ai', 'coding', 'sysadmin', 'math-physics', 'slacking', 'internet-memes', 'daily', 'community', 'ads']

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        try { req.destroy() } catch { /* ignore */ }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function textOf(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

function cleanHumanText(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return ''
  let text = raw
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
  text = text.replace(/<acp\b[^>]*>[\s\S]*?<\/acp>/gi, ' ')
  const memoryAt = text.indexOf('长期记忆（dsh-plugin-memory）')
  if (memoryAt >= 0) text = text.slice(0, memoryAt)
  return text.replace(/\s+/g, ' ').trim()
}

function sessionIdOf(session) {
  if (!session) return ''
  if (typeof session === 'string') return session
  const id = session.id ?? session.sessionId
  return typeof id === 'string' ? id : (id === undefined || id === null ? '' : String(id))
}

/** 碎碎念每条的目标字数上限；解析时放宽到 40 字，避免把模型偶尔写长的句子直接丢掉。 */
const LINE_TARGET_MAX_CHARS = 18
const LINE_PARSE_MAX_CHARS = 40

/**
 * 推理关闭时输出只需要「batchSize 条短句」这点 token，给一个随条数缩放的上限，防止模型收不住尾；
 * 开着推理时不压低，免得把思考过程截断。
 */
function effectiveMaxTokens(cfg) {
  if (cfg.reasoningEffort !== 'off') return cfg.maxTokens
  return Math.min(cfg.maxTokens, 64 + cfg.batchSize * 26)
}

/** 系统提示词尽量短（每次调用都会重发），但保留原词库的味道、项目/脑洞配比和诚实约束。 */
function buildMurmurPrompt(cfg, state) {
  const recent = Array.isArray(state?.history) ? state.history.slice(-8) : []
  const styleId = STYLES.some(s => s.id === cfg.style) ? cfg.style : 'humorous'
  const styleText = styleId === 'custom'
    ? (cfg.stylePrompt.trim() || STYLE_PROMPTS.humorous)
    : (STYLE_PROMPTS[styleId] || STYLE_PROMPTS.humorous)
  const total = cfg.batchSize
  const projectCount = Math.round(total * cfg.projectRatio / 100)
  const wildCount = total - projectCount
  const projectRule = '贴合当前项目上下文：抓老大在问什么、刚跑的命令/工具、报错、文件名等具体细节，以「正在」开头，写成有梗、夸张或拟人化的画面，别干巴巴地写「正在看源码」「正在等结果」。'
  const wildHead = '「崩出来」：不管当前任务，天马行空玩梗、吐槽、发疯；不要求「正在」开头，可用感叹、反问、玩梗黑话、命令行或「已…」「又…」「这…」开头'
  const lines = []
  lines.push('你是「大肥鱼」，老大的 AI 技术搭档，正帮老大干活。把此刻的内心碎碎念写成状态栏短句。')
  lines.push(`风格：${styleText}`)
  lines.push(`例句（只学脑洞、画面感和括号补刀，不许原样照抄）：${VIBE_SAMPLES.join(' ')}`)
  if (projectCount > 0 && wildCount > 0) {
    lines.push(`共 ${total} 行：约 ${projectCount} 行${projectRule}`)
    lines.push(`其余约 ${wildCount} 行${wildHead}，别跟项目行用同一个梗。`)
  } else if (projectCount > 0) {
    lines.push(`共 ${total} 行，全部${projectRule}`)
  } else {
    lines.push(`共 ${total} 行，全部${wildHead}；要出其不意、好笑、让人看得懂。`)
  }
  lines.push(`- 每条 4~${LINE_TARGET_MAX_CHARS} 个字，宁短勿长，以「…」结尾；只输出这 ${total} 行，每行一条，不编号、不解释、不用 Markdown。`)
  lines.push('- 具体、出人意料；句式有变化，如「正在 X，结果 Y…」「X(括号补刀)…」「A，B…」，别每行套一个模板；不用每行自称「大肥鱼」或「我」，也别每行喊老大。')
  lines.push('- 诚实：不编造结果，没验证的不说已修好、已成功；不提「状态栏」「轮播」「提示词」；不用 emoji，不低俗、不冒犯、不涉政涉敏，别拿真实人物/公司开恶意玩笑。')
  if (recent.length > 0) lines.push(`- 这些说过了，别重复：${recent.join(' / ')}`)
  const system = lines.join('\n')
  const user = [
    state.lastUser ? `老大的最新消息：${state.lastUser}` : '老大的最新消息：（暂时没听到，先观察着）',
    state.lastAssistant ? `大肥鱼刚才说的话：${state.lastAssistant}` : '',
    state.lastTool ? `最近调用的工具：${state.lastTool}` : '',
  ].filter(Boolean).join('\n')
  return { system, user }
}

function parseMurmurLines(text, cfg, state) {
  let raw = String(text ?? '').trim()
  if (!raw) return []
  raw = raw.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim()
  let items = []
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) items = parsed.filter(item => typeof item === 'string')
    } catch { /* 不是 JSON，按行解析 */ }
  }
  if (items.length === 0) items = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const out = []
  const history = state && Array.isArray(state.history) ? state.history : []
  for (let item of items) {
    item = item.replace(/^[-*•·\d.、)）\s]+/, '')
    item = item.replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/g, '')
    item = item.replace(/\s+/g, ' ').trim()
    if (item.length < 3 || item.length > LINE_PARSE_MAX_CHARS) continue
    if (/^(好的|以下是|输出|注意|说明|当然|没问题)/.test(item)) continue
    if (!/[….!！?？~～]$/.test(item)) item += '…'
    if (out.includes(item) || history.includes(item)) continue
    out.push(item)
    if (out.length >= cfg.batchSize) break
  }
  return out
}

export function apply(ctx, config = {}) {
  const migrated = migrateLegacyData()
  const baseCfg = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}) }
  const readPersistedSettings = () => {
    try {
      const file = settingsFilePath()
      if (!existsSync(file)) return {}
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch { return {} }
  }
  let cfg = normalizeSettings(readPersistedSettings(), baseCfg)
  let settingsMtime = 0
  try { settingsMtime = statSync(settingsFilePath()).mtimeMs } catch { /* 首次运行没有配置文件 */ }

  const logFile = logPath()
  const writeLog = async (line) => {
    try {
      await mkdir(dirname(logFile), { recursive: true })
      await appendFile(logFile, `[${new Date().toISOString()}] ${line}\n`, 'utf8')
    } catch { /* 日志失败不影响主流程 */ }
  }
  const info = (message) => {
    try { ctx.logger?.info?.(`${LOG_PREFIX} ${message}`) } catch { /* ignore */ }
  }

  // ── token 用量统计（总计 + 按天 + 分对话，落盘 fish-murmur-usage.json） ──
  const emptyCounters = () => ({
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  })
  const freshUsage = () => ({
    since: new Date().toISOString(),
    calls: 0,
    failed: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    byDay: {},
    bySession: {},
    last: null,
  })
  const readUsage = () => {
    try {
      const file = usageFilePath()
      if (!existsSync(file)) return freshUsage()
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      const base = freshUsage()
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
      for (const key of ['calls', 'failed', 'inputTokens', 'outputTokens', 'reasoningTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens']) {
        base[key] = Number.isFinite(Number(raw[key])) ? Number(raw[key]) : 0
      }
      base.since = typeof raw.since === 'string' ? raw.since : base.since
      const byDay = raw.byDay && typeof raw.byDay === 'object' && !Array.isArray(raw.byDay) ? raw.byDay : {}
      for (const [day, bucket] of Object.entries(byDay)) {
        if (!bucket || typeof bucket !== 'object') continue
        const norm = { ...emptyCounters(), ...bucket }
        // totalTokens 始终由各分项相加得到，避免旧数据缺字段导致按天合计偏小
        norm.totalTokens = (Number(norm.inputTokens) || 0) + (Number(norm.outputTokens) || 0) + (Number(norm.cacheReadTokens) || 0) + (Number(norm.cacheWriteTokens) || 0)
        if (!norm.sessions || typeof norm.sessions !== 'object' || Array.isArray(norm.sessions)) norm.sessions = {}
        byDay[day] = norm
      }
      base.byDay = byDay
      const bySession = raw.bySession && typeof raw.bySession === 'object' && !Array.isArray(raw.bySession) ? raw.bySession : {}
      for (const [id, entry] of Object.entries(bySession)) {
        if (!entry || typeof entry !== 'object') continue
        const norm = {
          label: typeof entry.label === 'string' ? entry.label : '',
          firstAt: typeof entry.firstAt === 'string' ? entry.firstAt : '',
          lastAt: typeof entry.lastAt === 'string' ? entry.lastAt : '',
          ...emptyCounters(),
          ...entry,
        }
        norm.totalTokens = (Number(norm.inputTokens) || 0) + (Number(norm.outputTokens) || 0) + (Number(norm.cacheReadTokens) || 0) + (Number(norm.cacheWriteTokens) || 0)
        bySession[id] = norm
      }
      base.bySession = bySession
      base.totalTokens = base.inputTokens + base.outputTokens + base.cacheReadTokens + base.cacheWriteTokens
      base.last = raw.last && typeof raw.last === 'object' ? raw.last : null
      return base
    } catch { return freshUsage() }
  }
  let usage = readUsage()
  let usageChain = Promise.resolve()
  const persistUsage = () => {
    usageChain = usageChain.then(async () => {
      try {
        const target = usageFilePath()
        await mkdir(dirname(target), { recursive: true })
        const tmp = `${target}.tmp-${process.pid}`
        await writeFile(tmp, JSON.stringify(usage, null, 2) + '\n', 'utf8')
        await rename(tmp, target)
      } catch { /* 统计落盘失败不影响主流程 */ }
    })
    return usageChain
  }
  const recordUsage = (sample) => {
    const now = new Date().toISOString()
    const day = now.slice(0, 10)
    const bucket = usage.byDay[day] || { ...emptyCounters(), sessions: {} }
    if (!bucket.sessions || typeof bucket.sessions !== 'object') bucket.sessions = {}
    const sid = sample.session || '(unknown)'
    const daySession = bucket.sessions[sid] || { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    const sessionEntry = usage.bySession[sid] || { label: '', firstAt: now, lastAt: now, ...emptyCounters() }
    if (sample.label) sessionEntry.label = sample.label
    usage.calls += 1
    bucket.calls += 1
    daySession.calls += 1
    sessionEntry.calls += 1
    sessionEntry.lastAt = now
    const u = sample.usage
    if (u) {
      const input = Number(u.inputTokens) || 0
      const output = Number(u.outputTokens) || 0
      const reasoning = Number(u.reasoningTokens) || 0
      const cacheRead = Number(u.cacheReadTokens) || 0
      const cacheWrite = Number(u.cacheWriteTokens) || 0
      const total = Number(u.totalTokens) || (input + output + cacheRead + cacheWrite)
      usage.inputTokens += input
      usage.outputTokens += output
      usage.reasoningTokens += reasoning
      usage.cacheReadTokens += cacheRead
      usage.cacheWriteTokens += cacheWrite
      usage.totalTokens += total
      bucket.inputTokens += input
      bucket.outputTokens += output
      bucket.reasoningTokens += reasoning
      bucket.cacheReadTokens += cacheRead
      bucket.cacheWriteTokens += cacheWrite
      bucket.totalTokens += total
      daySession.inputTokens += input
      daySession.outputTokens += output
      daySession.totalTokens += total
      sessionEntry.inputTokens += input
      sessionEntry.outputTokens += output
      sessionEntry.reasoningTokens += reasoning
      sessionEntry.cacheReadTokens += cacheRead
      sessionEntry.cacheWriteTokens += cacheWrite
      sessionEntry.totalTokens += total
    }
    bucket.sessions[sid] = daySession
    usage.byDay[day] = bucket
    usage.bySession[sid] = sessionEntry
    usage.last = {
      at: now,
      session: sample.session || '',
      label: sample.label || '',
      route: sample.route || '',
      effort: sample.effort || '',
      inputTokens: u ? (Number(u.inputTokens) || 0) : null,
      outputTokens: u ? (Number(u.outputTokens) || 0) : null,
      reasoningTokens: u ? (Number(u.reasoningTokens) || 0) : null,
      cacheReadTokens: u ? (Number(u.cacheReadTokens) || 0) : null,
      totalTokens: u ? (Number(u.totalTokens) || (Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0)) : null,
    }
    void persistUsage()
  }
  const publicUsage = () => ({
    since: usage.since,
    calls: usage.calls,
    failed: usage.failed,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    totalTokens: usage.totalTokens,
    byDay: usage.byDay,
    bySession: usage.bySession,
    last: usage.last,
  })

  // ── 模型 / 推理强度可选目录（来自 DSH 当前注册的 provider 与模型元数据，缓存 2 分钟） ──
  let catalogCache = { at: 0, value: [] }
  const loadCatalog = async (force = false) => {
    if (!force && catalogCache.value.length > 0 && Date.now() - catalogCache.at < 5000) return catalogCache.value
    const list = []
    let providers = []
    try { providers = ctx.llm.listProviders?.() ?? [] } catch { providers = [] }
    for (const p of providers) {
      const provider = p && typeof p.id === 'string' ? p.id : ''
      if (!provider) continue
      let models = []
      try { models = await ctx.llm.listModels(provider) } catch { continue }
      for (const m of models || []) {
        if (!m || typeof m.id !== 'string') continue
        let efforts = []
        let defaultEffort = ''
        try {
          const info = await ctx.llm.resolveModelInfo(provider, m.id)
          const raw = info?.reasoning?.efforts ?? []
          efforts = raw.filter(e => e && typeof e.id === 'string').map(e => ({ id: e.id, name: typeof e.name === 'string' && e.name ? e.name : e.id }))
          defaultEffort = typeof info?.reasoning?.defaultEffort === 'string' ? info.reasoning.defaultEffort : ''
        } catch { /* 拿不到推理强度元数据时留空 */ }
        list.push({ provider, providerName: typeof p.name === 'string' && p.name ? p.name : provider, model: m.id, label: typeof m.name === 'string' && m.name ? m.name : m.id, efforts, defaultEffort })
      }
    }
    if (list.length > 0) catalogCache = { at: Date.now(), value: list }
    const brief = list.map(m => `${m.provider}/${m.model}[${m.efforts.map(e => e.id).join(',') || '-'}]`).join(' ; ')
    void writeLog(`model catalog refreshed: ${list.length} models from ${providers.length} providers; ${brief}`)
    return list
  }
  const catalogWithTimeout = async (ms, force = false) => {
    const timeout = new Promise(resolve => { const t = setTimeout(() => resolve(catalogCache.value), ms); if (typeof t.unref === 'function') t.unref() })
    try { return await Promise.race([loadCatalog(force), timeout]) } catch { return catalogCache.value }
  }
  /** 当前 DSH 辅助模型配置指向哪个具体路由（'auxiliary' 选项实际调用的模型） */
  const auxiliaryTarget = () => {
    try {
      const service = typeof ctx.get === 'function' ? ctx.get('auxiliaryModel') : null
      const cfgModel = service?.config?.model?.get?.()
      if (cfgModel && typeof cfgModel === 'object' && typeof cfgModel.provider === 'string' && typeof cfgModel.model === 'string') return { provider: cfgModel.provider, model: cfgModel.model }
      if (cfgModel === 'automatic') {
        const cands = service?.config?.candidates?.get?.()
        if (Array.isArray(cands) && cands[0] && typeof cands[0].provider === 'string' && typeof cands[0].model === 'string') return { provider: cands[0].provider, model: cands[0].model }
      }
    } catch { /* ignore */ }
    const last = usage.last && typeof usage.last.route === 'string' ? usage.last.route : ''
    const slash = last.indexOf('/')
    if (slash > 0) return { provider: last.slice(0, slash), model: last.slice(slash + 1) }
    return null
  }
  /** 保存前校验：选中的推理强度必须是该模型支持的档位，否则调用时会抛 UNSUPPORTED_REASONING_EFFORT */
  const validateSelection = async (next) => {
    if (!next.reasoningEffort) return ''
    const target = next.model === 'auxiliary' ? auxiliaryTarget() : next.model
    if (!target) return ''
    let info
    try { info = await ctx.llm.resolveModelInfo(target.provider, target.model) } catch { return '' }
    const levels = info?.reasoning?.efforts ?? []
    if (levels.length === 0) return `模型 ${target.provider}/${target.model} 没有可选的推理强度，请把推理强度设为「自动」`
    if (!levels.some(e => e.id === next.reasoningEffort)) return `模型 ${target.provider}/${target.model} 不支持推理强度「${next.reasoningEffort}」，可选：${levels.map(e => e.id).join(' / ')}`
    return ''
  }

  const slot = AuxiliaryModel.bindSlot(ctx, {
    id: TASK_ID,
    label: { zh: '大肥鱼的碎碎念', en: 'Fish murmur' },
    defaultModel: 'auxiliary',
    defaultEffort: 'lowest',
  }, 'bundle')

  /**
   * 活跃会话表：sessionId -> {
   *   id, turn, lastUser, lastHuman, lastAssistant, lastTool, startedAt, updatedAt,
   *   history: string[], timer, busy, abort
   * }
   */
  const active = new Map()
  /**
   * 每个会话最近一次发布的碎碎念（回合结束后保留，供该会话的状态栏继续显示）：
   * sessionId -> { phrases: string[], updatedAt: number }
   */
  const murmurs = new Map()
  let disposed = false
  let snapshotChain = Promise.resolve()
  /**
   * 浏览器端可见性上报：每个窗口（clientId）最近一次告诉我们「此刻界面上真正显示的是哪个会话」。
   * clientId -> { sid, visible, at }
   */
  const visibilityReports = new Map()
  let sawVisibilityReport = false
  /** 心跳超过这么久没来就当这个窗口不在了（页面轮询间隔 1.5s，留足余量） */
  const VISIBILITY_FRESH_MS = 8000
  const MAX_CLIENTS_TRACKED = 32
  const CLIENT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/
  const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/

  // 自己注册 fish-murmur 任务的模型偏好：设置页改模型 / 推理强度后下一次调用立即生效。
  // （不再依赖 bundle 补丁里静态的 auxiliary-model-fish-murmur 行；热重载时若旧行还没被卸载，会短暂重试。）
  let preferenceDispose = null
  let preferenceTimer = null
  let preferenceAttempts = 0
  let preferenceGaveUp = false
  const tryRegisterPreference = () => {
    if (disposed || preferenceDispose || preferenceGaveUp) return
    const service = typeof ctx.get === 'function' ? ctx.get('auxiliaryModel') : null
    if (!service || typeof service.registerPreference !== 'function') return
    try {
      const dispose = service.registerPreference(TASK_ID, () => ({
        model: cfg.model,
        reasoningEffort: cfg.reasoningEffort ? cfg.reasoningEffort : undefined,
      }))
      preferenceDispose = typeof dispose === 'function' ? dispose : null
      void writeLog(`preference registered: model=${JSON.stringify(cfg.model)} reasoningEffort=${cfg.reasoningEffort || 'auto'}`)
    } catch (error) {
      preferenceAttempts++
      if (preferenceAttempts <= 30) {
        preferenceTimer = setTimeout(tryRegisterPreference, 500)
        if (typeof preferenceTimer.unref === 'function') preferenceTimer.unref()
        if (preferenceAttempts === 1) void writeLog(`preference register pending: ${error?.message || error}`)
      } else {
        preferenceGaveUp = true
        void writeLog(`preference register gave up: ${error?.message || error}`)
      }
    }
  }
  ctx.inject(['auxiliaryModel'], (child) => {
    child.effect(() => {
      tryRegisterPreference()
      return () => {
        if (preferenceTimer) { clearTimeout(preferenceTimer); preferenceTimer = null }
        if (typeof preferenceDispose === 'function') {
          try { preferenceDispose() } catch { /* ignore */ }
          preferenceDispose = null
        }
      }
    })
  })

  // 启动后预热模型目录（只读发现，不阻塞加载），方便在日志里确认可选模型与辅助模型目标
  void catalogWithTimeout(8000).then((list) => {
    const target = auxiliaryTarget()
    const sample = list.slice(0, 8).map(m => `${m.provider}/${m.model}[${m.efforts.map(e => e.id).join(',') || '-'}]`).join(' ; ')
    void writeLog(`catalog ready: ${list.length} model(s); auxiliary target=${target ? `${target.provider}/${target.model}` : 'unknown'}; sample=${sample}`)
  }).catch(() => {})

  const stateOf = (id) => {
    let state = active.get(id)
    if (!state) {
      state = {
        id,
        turn: undefined,
        lastUser: '',
        lastHuman: false,
        lastAssistant: '',
        lastTool: '',
        startedAt: Date.now(),
        updatedAt: Date.now(),
        history: [],
        timer: null,
        busy: false,
        restartSoon: false,
        pausedByVisibility: false,
        abort: null,
      }
      active.set(id, state)
    }
    state.updatedAt = Date.now()
    return state
  }

  const writeSnapshot = () => {
    // 串行化，避免并发 publish 时临时文件互相覆盖
    snapshotChain = snapshotChain.then(async () => {
      try {
        const sessions = {}
        for (const [id, entry] of murmurs) {
          sessions[id] = {
            phrases: entry.phrases,
            updatedAt: entry.updatedAt,
            active: active.has(id),
          }
        }
        const doc = { now: Date.now(), active: [...active.keys()], sessions }
        const target = statePath()
        await mkdir(dirname(target), { recursive: true })
        const tmp = `${target}.tmp-${process.pid}`
        await writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8')
        await rename(tmp, target)
      } catch { /* 诊断快照失败不影响主流程 */ }
    })
    return snapshotChain
  }

  const stopState = (state) => {
    if (!state) return
    if (state.timer) { clearTimeout(state.timer); state.timer = null }
    try { state.abort?.abort(new Error('session ended')) } catch { /* ignore */ }
  }

  /**
   * 插件重载/重启后从磁盘快照恢复各会话最近一次碎碎念，避免正在进行的对话在
   * 重载窗口里退回占位文案。活跃状态不恢复：等该会话的下一个 session 事件再续上生成。
   */
  const restoreSnapshot = async () => {
    try {
      const raw = await readFile(statePath(), 'utf8')
      const doc = JSON.parse(raw)
      const sessions = doc && typeof doc.sessions === 'object' && doc.sessions ? doc.sessions : {}
      let restored = 0
      for (const [id, entry] of Object.entries(sessions)) {
        if (!entry || !Array.isArray(entry.phrases)) continue
        const phrases = entry.phrases.filter(item => typeof item === 'string' && item.trim().length > 0)
        if (phrases.length === 0) continue
        murmurs.set(id, { phrases, updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now() })
        restored++
      }
      if (restored > 0) void writeLog(`restored snapshot: ${restored} session(s)`)
    } catch { /* 首次运行没有快照 */ }
  }

  const freshVisibleSids = (now = Date.now()) => {
    const visible = new Set()
    for (const [cid, item] of visibilityReports) {
      if (now - item.at > VISIBILITY_FRESH_MS) { visibilityReports.delete(cid); continue }
      if (item.visible && item.sid) visible.add(item.sid)
    }
    return visible
  }

  /**
   * 能否给这个会话生成：关闭「仅可见会话生成」、或从未收到过任何可见性上报（旧版客户端）时不限制；
   * 否则必须此刻有某个窗口正在显示它。
   */
  const canGenerate = (id) => {
    if (!cfg.enabled) return false
    if (!cfg.visibleOnly || !sawVisibilityReport) return true
    return freshVisibleSids().has(id)
  }

  const reconcileVisibility = (now = Date.now()) => {
    if (disposed || !cfg.enabled) return
    const visibleSids = freshVisibleSids(now)
    for (const state of active.values()) {
      const allowed = !cfg.visibleOnly || !sawVisibilityReport || visibleSids.has(state.id)
      if (allowed) {
        if (!state.timer && !state.busy) scheduleState(state, cfg.initialDelayMs)
      } else {
        if (state.timer) { clearTimeout(state.timer); state.timer = null }
        if (state.abort) {
          // 在途请求被打断：若很快又切回来，收尾后按 initialDelayMs 立刻补一批，而不是等满一个 intervalMs
          state.pausedByVisibility = true
          try { state.abort.abort(new Error('fish-murmur not visible')) } catch { /* ignore */ }
        }
      }
    }
  }

  /** 记下某个窗口的可见性心跳，并在可见集合变化时重新调度 / 中止各会话 */
  const noteVisibility = (cid, sid, visible) => {
    const now = Date.now()
    const prev = visibilityReports.get(cid)
    const cleanSid = visible && SESSION_ID_PATTERN.test(sid) ? sid : ''
    const next = { sid: cleanSid, visible: cleanSid.length > 0, at: now }
    if (prev) visibilityReports.delete(cid)
    visibilityReports.set(cid, next)
    while (visibilityReports.size > MAX_CLIENTS_TRACKED) {
      const oldest = visibilityReports.keys().next().value
      visibilityReports.delete(oldest)
    }
    const first = !sawVisibilityReport
    sawVisibilityReport = true
    const prevKey = prev ? `${prev.visible ? 1 : 0}:${prev.sid}` : ''
    const nextKey = `${next.visible ? 1 : 0}:${next.sid}`
    if (first || prevKey !== nextKey) {
      const generating = [...freshVisibleSids(now)].join(',') || '-'
      void writeLog(`visibility ${first ? 'first ' : ''}window=${cid} state=${next.visible ? 'visible' : 'hidden'} sid=${next.sid || '-'} generating=${generating} active=${active.size} visibleOnly=${cfg.visibleOnly}`)
    }
    reconcileVisibility(now)
  }

  const scheduleState = (state, ms) => {
    if (disposed || !cfg.enabled || !active.has(state.id) || state.timer || !canGenerate(state.id)) return
    state.timer = setTimeout(() => { state.timer = null; void tick(state) }, ms)
    if (typeof state.timer.unref === 'function') state.timer.unref()
  }

  const markActive = (session, turn) => {
    if (disposed) return
    const id = sessionIdOf(session)
    if (!id) return
    const state = stateOf(id)
    if (typeof turn === 'number') state.turn = turn
    if (!cfg.enabled) return
    if (!state.timer && !state.busy) scheduleState(state, cfg.initialDelayMs)
  }

  const onEvent = (session, event) => {
    if (disposed || !event || typeof event !== 'object') return
    try {
      const id = sessionIdOf(session)
      if (!id) return
      const type = event.type
      const data = event.data
      if (type === 'turn/end') {
        const state = active.get(id)
        if (state) {
          stopState(state)
          active.delete(id)
          void writeSnapshot()
        }
        return
      }
      if (type === 'turn/start') {
        const state = stateOf(id)
        state.turn = data?.turn
        state.startedAt = Date.now()
        markActive(session, data?.turn)
        return
      }
      if (type === 'user/message') {
        const kind = data?.source?.kind
        const raw = textOf(data?.content)
        const cleaned = cleanHumanText(raw)
        const synthetic = typeof kind === 'string' && SYNTHETIC_KINDS.has(kind)
        if (cleaned.length > 0 && !synthetic) {
          const state = stateOf(id)
          state.lastUser = cleaned.slice(0, cfg.maxContextChars)
          state.lastHuman = kind === 'user' || kind === undefined
          state.turn = typeof data?.turn === 'number' ? data.turn : state.turn
          markActive(session, state.turn)
        }
        return
      }
      if (type === 'assistant/message') {
        const state = stateOf(id)
        const text = textOf(data?.message?.content).trim()
        if (text.length > 0) state.lastAssistant = text.slice(0, cfg.maxAssistantChars)
        markActive(session, data?.turn ?? state.turn)
        return
      }
      if (type === 'tool/call') {
        const state = stateOf(id)
        if (typeof data?.name === 'string') state.lastTool = data.name
        markActive(session, data?.turn ?? state.turn)
        return
      }
      if (data && typeof data.turn === 'number') {
        markActive(session, data.turn)
      }
    } catch (error) {
      void writeLog(`event handler error: ${error?.stack || error}`)
    }
  }

  const buildPrompt = (state) => buildMurmurPrompt(cfg, state)
  const parseLines = (text, state) => parseMurmurLines(text, cfg, state)

  const publish = async (state, lines) => {
    if (lines.length === 0) return false
    murmurs.set(state.id, { phrases: lines.slice(), updatedAt: Date.now() })
    // 控制表大小：超过上限时丢掉最旧的条目（仍活跃的会话不动）
    if (murmurs.size > MAX_SESSIONS_KEPT) {
      const entries = [...murmurs.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
      for (const [id] of entries) {
        if (murmurs.size <= MAX_SESSIONS_KEPT) break
        if (!active.has(id)) murmurs.delete(id)
      }
    }
    state.history = [...state.history, ...lines].slice(-30)
    await writeSnapshot()
    return true
  }

  const generate = async (state) => {
    const { system, user } = buildPrompt(state)
    const abort = new AbortController()
    state.abort = abort
    let timedOut = false
    const timeout = setTimeout(() => { timedOut = true; abort.abort(new Error('fish-murmur timeout')) }, cfg.timeoutMs)
    if (typeof timeout.unref === 'function') timeout.unref()
    try {
      const messages = [createUserMessage({
        content: [{ type: 'text', text: user }],
        source: { kind: 'dsh-fish-murmur' },
      })]
      const { route, configure } = await slot.resolve(undefined, abort.signal)
      const call = await ctx.llm.prepareCall({ ...route, maxTokens: effectiveMaxTokens(cfg) }, abort.signal, configure)
      const options = { ...call.config, messages, system, signal: abort.signal }
      const assembler = new BlockAssembler()
      for await (const chunk of call.stream(options)) {
        assembler.push(chunk)
        if (abort.signal.aborted) break
      }
      if (abort.signal.aborted) {
        const reason = abort.signal.reason
        throw reason instanceof Error ? reason : new Error(String(reason ?? 'aborted'))
      }
      const finish = assembler.finish
      if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
        throw new Error(`model finished with ${finish.kind}: ${finish.failure?.message ?? ''}`)
      }
      const text = assembler.blocks().filter(block => block.type === 'text').map(block => block.text).join('\n')
      const u = assembler.usage
      const routeLabel = `${route.provider}/${route.model}`
      const effortLabel = call.config.reasoningEffort ?? '-'
      const label = state.lastHuman && state.lastUser ? String(state.lastUser).replace(/\s+/g, ' ').trim().slice(0, 32) : ''
      recordUsage({ session: state.id, label, route: routeLabel, effort: effortLabel, usage: u })
      await writeLog(`session=${state.id} style=${cfg.style} ratio=${cfg.projectRatio} batch=${cfg.batchSize} route=${routeLabel} effort=${effortLabel} finish=${finish?.kind ?? '?'} tokens=${u ? `in:${u.inputTokens ?? '?'} out:${u.outputTokens ?? '?'} reason:${u.reasoningTokens ?? 0} cacheRead:${u.cacheReadTokens ?? 0} total:${u.totalTokens ?? '?'}` : 'n/a'} raw=${JSON.stringify(text).slice(0, 700)}`)
      return parseLines(text, state)
    } catch (error) {
      const message = String(error?.message || error)
      const normalAbort = !timedOut && (message.includes('session ended') || message.includes('fish-murmur disabled') || message.includes('fish-murmur settings changed') || message.includes('fish-murmur not visible'))
      if (!normalAbort) {
        usage.failed += 1
        void persistUsage()
      }
      if (timedOut) await writeLog(`session=${state.id} generate timeout after ${cfg.timeoutMs}ms`)
      else if (normalAbort) await writeLog(`session=${state.id} generate aborted (${message})`)
      else await writeLog(`session=${state.id} generate failed: ${error?.stack || error}`)
      return []
    } finally {
      clearTimeout(timeout)
      if (state.abort === abort) state.abort = null
    }
  }

  async function tick(state) {
    if (disposed || !active.has(state.id)) return
    maybeReloadSettings()
    if (!cfg.enabled) return
    // 后台会话（不可见）不调用模型；重新可见时由 reconcileVisibility 立刻排期
    if (!canGenerate(state.id)) return
    if (state.busy) { scheduleState(state, cfg.intervalMs); return }
    state.busy = true
    const startedAt = Date.now()
    try {
      const lines = await generate(state)
      let published = false
      if (!disposed && cfg.enabled && active.has(state.id)) published = await publish(state, lines)
      info(`tick session=${state.id} done in ${Date.now() - startedAt}ms: ${lines.length} lines, published=${published}`)
    } catch (error) {
      await writeLog(`session=${state.id} tick failed: ${error?.stack || error}`)
    } finally {
      state.busy = false
      state.abort = null
      const restartSoon = state.restartSoon === true || state.pausedByVisibility === true
      state.restartSoon = false
      state.pausedByVisibility = false
      if (!disposed && cfg.enabled && active.has(state.id)) scheduleState(state, restartSoon ? cfg.initialDelayMs : cfg.intervalMs)
    }
  }

  const publicConfig = () => ({
    enabled: cfg.enabled,
    visibleOnly: cfg.visibleOnly,
    intervalMs: cfg.intervalMs,
    batchSize: cfg.batchSize,
    style: cfg.style,
    projectRatio: cfg.projectRatio,
    stylePrompt: cfg.stylePrompt,
    model: cfg.model,
    reasoningEffort: cfg.reasoningEffort,
    gradient: cfg.gradient,
    gradientSpeed: cfg.gradientSpeed,
    fontSize: cfg.fontSize,
  })

  const persistSettings = async (next) => {
    const data = {}
    for (const key of EDITABLE_KEYS) data[key] = next[key]
    const target = settingsFilePath()
    await mkdir(dirname(target), { recursive: true })
    const tmp = `${target}.tmp-${process.pid}`
    await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
    await rename(tmp, target)
    try { settingsMtime = statSync(target).mtimeMs } catch { /* ignore */ }
  }

  let packSyncChain = Promise.resolve()
  /**
   * 让 status-rotator 的词库包开关跟随碎碎念开关：开启 → enabledPacks 清空（状态栏只剩大肥鱼现写的）；
   * 关闭 → 恢复自带默认包（状态栏轮播回到 dsh-status-rotator 的原生文案）。
   * 只改用户配置里的 enabledPacks 字段，其余设置原样保留；写入是串行的原子替换。
   */
  const syncRotatorPacks = (enabled) => {
    packSyncChain = packSyncChain.then(async () => {
      try {
        const target = rotatorConfigPath()
        if (!existsSync(target)) return
        let doc
        try { doc = JSON.parse(await readFile(target, 'utf8')) } catch { return }
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return
        const want = enabled ? [] : ROTATOR_DEFAULT_PACKS.slice()
        const cur = Array.isArray(doc.enabledPacks) ? doc.enabledPacks : null
        if (cur && cur.length === want.length && cur.every((v, i) => v === want[i])) return
        doc.enabledPacks = want
        const tmp = `${target}.tmp-fish-${process.pid}`
        await writeFile(tmp, JSON.stringify(doc, null, 4) + '\n', 'utf8')
        await rename(tmp, target)
        await writeLog(`rotator packs synced: enabledPacks=${JSON.stringify(want)} (fish-murmur enabled=${enabled})`)
      } catch (error) {
        await writeLog(`rotator pack sync failed: ${error?.message || error}`)
      }
    })
    return packSyncChain
  }

  const applyConfig = (next, reason) => {
    const prev = cfg
    cfg = next
    const changed = next.enabled !== prev.enabled || next.visibleOnly !== prev.visibleOnly || next.intervalMs !== prev.intervalMs || next.batchSize !== prev.batchSize || next.style !== prev.style || next.projectRatio !== prev.projectRatio || next.stylePrompt !== prev.stylePrompt || JSON.stringify(next.model) !== JSON.stringify(prev.model) || next.reasoningEffort !== prev.reasoningEffort
    if (changed) {
      for (const state of active.values()) {
        if (state.timer) { clearTimeout(state.timer); state.timer = null }
        if (!next.enabled) {
          state.restartSoon = false
          try { state.abort?.abort(new Error('fish-murmur disabled')) } catch { /* ignore */ }
        } else if (state.busy) {
          // 正在按旧配置生成：打断它，收尾后立刻按新配置重新生成
          state.restartSoon = true
          try { state.abort?.abort(new Error('fish-murmur settings changed')) } catch { /* ignore */ }
        } else {
          state.restartSoon = false
          scheduleState(state, cfg.initialDelayMs)
        }
      }
    }
    void writeLog(`config applied (${reason})${changed ? ' [immediate refresh]' : ''}: enabled=${next.enabled} visibleOnly=${next.visibleOnly} intervalMs=${next.intervalMs} batch=${next.batchSize} style=${next.style} projectRatio=${next.projectRatio} model=${JSON.stringify(next.model)} reasoningEffort=${next.reasoningEffort || 'auto'}`)
    void syncRotatorPacks(next.enabled)
  }

  const maybeReloadSettings = () => {
    try {
      const mtime = statSync(settingsFilePath()).mtimeMs
      if (mtime === settingsMtime) return
      settingsMtime = mtime
      const next = normalizeSettings(readPersistedSettings(), baseCfg)
      applyConfig(next, 'file')
    } catch { /* 文件不存在或读不到：保持当前配置 */ }
  }

  let routeHits = 0

  /** 供浏览器半边轮询的 HTTP 路由：GET /plugins/dsh-fish-murmur/murmurs.json */
  const serveMurmurs = async (req, res) => {
    try {
      const rawUrl = String(req.url || '')
      if (rawUrl.startsWith(REPORT_PATH)) {
        const query = rawUrl.includes('?') ? rawUrl.slice(rawUrl.indexOf('?') + 1) : ''
        void writeLog(`client report: ${query.slice(0, 600)}`)
        res.writeHead(204, { 'cache-control': 'no-store' })
        res.end()
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' })
        res.end('{"ok":false,"error":"method not allowed"}')
        return
      }
      const headers = req.headers || {}
      routeHits++
      if (routeHits === 1 || routeHits % 40 === 0) {
        const ua = String(headers['user-agent'] || '').slice(0, 80)
        void writeLog(`route hit #${routeHits} active=${active.size} sessions=${murmurs.size} enabled=${cfg.enabled} ua=${JSON.stringify(ua)}`)
      }
      if (String(headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
        res.end('{"ok":false,"error":"cross-site request rejected"}')
        return
      }
      maybeReloadSettings()
      // 浏览器轮询自带可见性心跳：cid=窗口标识，sid=界面真正显示的会话，vis=1 表示页面可见
      const url = new URL(rawUrl, 'http://localhost')
      const cid = String(url.searchParams.get('cid') || '')
      if (CLIENT_ID_PATTERN.test(cid)) {
        noteVisibility(cid, String(url.searchParams.get('sid') || ''), url.searchParams.get('vis') === '1')
      }
      const sessions = {}
      for (const [id, entry] of murmurs) {
        sessions[id] = { phrases: entry.phrases, updatedAt: entry.updatedAt, active: active.has(id) }
      }
      const body = JSON.stringify({ ok: true, version: VERSION, now: Date.now(), config: publicConfig(), active: [...active.keys()], sessions })
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
      })
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch (error) {
      await writeLog(`route handler error: ${error?.stack || error}`)
      try { res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' }); res.end('{"ok":false}') } catch { /* ignore */ }
    }
  }

  /** 设置读写路由：GET /plugins/dsh-fish-murmur/settings.json、PUT 同路径 */
  const serveSettings = async (req, res) => {
    const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    const send = (status, payload) => {
      const body = JSON.stringify(payload)
      res.writeHead(status, { ...jsonHeaders, 'content-length': Buffer.byteLength(body) })
      res.end(req.method === 'HEAD' ? undefined : body)
    }
    try {
      const headers = req.headers || {}
      if (String(headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
        send(403, { ok: false, error: 'cross-site request rejected' })
        return
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        maybeReloadSettings()
        const models = await catalogWithTimeout(4000, true)
        send(200, { ok: true, version: VERSION, config: publicConfig(), styles: STYLES, limits: LIMITS, usage: publicUsage(), models, auxiliary: auxiliaryTarget() })
        return
      }
      if (req.method === 'PUT' || req.method === 'POST') {
        const raw = await readBody(req, MAX_BODY_BYTES)
        let parsed
        try { parsed = JSON.parse(raw || '{}') } catch { send(400, { ok: false, error: 'invalid json' }); return }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { send(400, { ok: false, error: 'invalid settings' }); return }
        const next = normalizeSettings(parsed, cfg)
        const problem = await validateSelection(next)
        if (problem) { send(400, { ok: false, error: problem }); return }
        await persistSettings(next)
        applyConfig(next, 'settings-route')
        send(200, { ok: true, version: VERSION, config: publicConfig() })
        return
      }
      send(405, { ok: false, error: 'method not allowed' })
    } catch (error) {
      await writeLog(`settings handler error: ${error?.stack || error}`)
      try { send(500, { ok: false, error: String(error?.message || error) }) } catch { /* ignore */ }
    }
  }

  ctx.effect(() => {
    const routeDisposers = []
    let attempts = 0
    let timer = null
    let ws = null
    const registerOne = (path, handler) => {
      try {
        const dispose = ws.register({ kind: 'exact', path, handler })
        if (typeof dispose === 'function') routeDisposers.push(dispose)
        return true
      } catch (error) {
        void writeLog(`route register failed (${path}): ${error?.message || error}`)
        return false
      }
    }
    const registerNow = () => {
      try { ws = typeof ctx.get === 'function' ? ctx.get('webServer') : null } catch { /* ignore */ }
      if (!ws) { try { ws = ctx.webServer || null } catch { /* ignore */ } }
      if (!ws || typeof ws.register !== 'function') return false
      const okMain = registerOne(ROUTE_PATH, serveMurmurs)
      try {
        const dispose = ws.register({ kind: 'exact', path: REPORT_PATH, handler: serveMurmurs })
        if (typeof dispose === 'function') routeDisposers.push(dispose)
      } catch (error) {
        // 旧实例可能留下同路径路由（HMR 热重载时），报告通道失效不影响主轮询路由
        void writeLog(`report route skipped: ${error?.message || error}`)
      }
      const okSettings = registerOne(SETTINGS_PATH, serveSettings)
      if (okMain || okSettings) {
        void writeLog(`routes registered: ${ROUTE_PATH} ${SETTINGS_PATH}`)
        return true
      }
      return false
    }
    if (!registerNow()) {
      timer = setInterval(() => {
        attempts++
        if (registerNow() || attempts >= 40) {
          clearInterval(timer); timer = null
          if (attempts >= 40) void writeLog('route register gave up: webServer unavailable')
        }
      }, 500)
      if (typeof timer.unref === 'function') timer.unref()
    }
    return () => {
      if (timer) { clearInterval(timer); timer = null }
      for (const dispose of routeDisposers.splice(0)) {
        try { dispose() } catch { /* ignore */ }
      }
    }
  }, 'fish-murmur: murmurs + settings routes')

  ctx.on('session/event', onEvent)
  void restoreSnapshot()
  // 启动时让 status-rotator 的词库开关与当前碎碎念开关保持一致（开启→清空自带词库，关闭→恢复自带词库）
  void syncRotatorPacks(cfg.enabled)
  ctx.effect(() => () => {
    disposed = true
    for (const state of active.values()) stopState(state)
    active.clear()
    visibilityReports.clear()
    void writeSnapshot()
  })

  info(`loaded v${VERSION}; interval=${cfg.intervalMs}ms batch=${cfg.batchSize} style=${cfg.style} projectRatio=${cfg.projectRatio} enabled=${cfg.enabled} visibleOnly=${cfg.visibleOnly} model=${JSON.stringify(cfg.model)} effort=${cfg.reasoningEffort || 'auto'} gradient=${cfg.gradient}@${cfg.gradientSpeed}s fontSize=${cfg.fontSize || 'auto'} data=${dataDir()}${migrated.length ? ' migrated=' + migrated.join(',') : ''}`)
  if (migrated.length) void writeLog(`migrated legacy data from ${legacyDataDir()}: ${migrated.join(', ')}`)
  void writeLog(`loaded v${VERSION} (standalone + gradient); interval=${cfg.intervalMs}ms batch=${cfg.batchSize} style=${cfg.style} projectRatio=${cfg.projectRatio} enabled=${cfg.enabled} visibleOnly=${cfg.visibleOnly} model=${JSON.stringify(cfg.model)} reasoningEffort=${cfg.reasoningEffort || 'auto'} route=${ROUTE_PATH} settings=${SETTINGS_PATH} usage=${usageFilePath()} (calls=${usage.calls} in=${usage.inputTokens} out=${usage.outputTokens})`)
}
