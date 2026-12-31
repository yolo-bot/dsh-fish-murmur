# dsh-fish-murmur — 大肥鱼的碎碎念

> DSH（DeepSeek Harness）状态栏碎碎念插件：回合运行的时候，让大肥鱼在你干活的状态栏里小声嘀咕。
>
> 本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

状态栏里不再是固定文案，而是**大肥鱼现写的碎碎念**：每个对话各说各的，一边干活一边嘀咕——
一半贴着当前项目/任务吐槽，一半天马行空「崩出来」。文字带一圈流动的炫彩渐变，跟着 DSH 的
深浅色主题自动换配色。风格、频率、条数、配比、渐变样式、文字大小都能在 DSH 设置面板里调，保存立即生效。
默认只给界面上当前可见的那个会话生成碎碎念，后台会话暂停调用模型，省下不必要的 Token（可在设置页关闭，见「可见性门控」）。

插件**自己接管 DSH 的运行状态行**：原生鲸鱼尾巴和读屏公告保留，宿主自己的「Deep diving…」文案
被替换成大肥鱼的碎碎念。装好即可用，不需要额外安装其它状态栏插件。

## 安装

插件是一个标准的 DSH bundle（`package.json` 的 `dsh.bundle.patch` + `dsh.client`，MIT 许可）。

### 方式一：从 npm 安装（推荐）

```bash
dsh plugin --profile web add dsh-fish-murmur
```

也可以使用带版本号的写法固定版本：`dsh plugin --profile web add dsh-fish-murmur@0.5.5`。普通使用者不需要注册 npm 账号；如果访问官方源较慢，可以临时指定镜像 `--registry=https://registry.npmmirror.com`。

> profile 名称按实际使用情况替换（例如 `web`、`desktop`）；桌面版也可以在应用内插件入口安装包名 `dsh-fish-murmur`。装好后重载或重启 DSH，设置面板里会出现「大肥鱼碎碎念」。

### 方式二：从 GitHub 源码安装（npm 不可用时的备选）

```bash
dsh plugin --profile web add github:yolo-bot/dsh-fish-murmur
```

> 部分网络访问 GitHub 会超时；如果上面的命令卡在连接 GitHub，可以改用 codeload 压缩包地址（实测可用）：

```bash
dsh plugin --profile web add https://codeload.github.com/yolo-bot/dsh-fish-murmur/tar.gz/refs/heads/main
```

### 方式三：本地 bundle

1. 把本仓库克隆或下载到 DSH profile 的 `local-bundles/dsh-fish-murmur`：
   - Windows：`C:\Users\<你>\.dsh\profiles\<profile>\local-bundles\dsh-fish-murmur`
   - 其他系统：`$DSH_HOME/profiles/<profile>/local-bundles/dsh-fish-murmur`
2. 在该 profile 的 `package.json` 里接线：

   ```jsonc
   {
     "dependencies": {
       "dsh-fish-murmur": "link:C:/Users/<你>/.dsh/profiles/<profile>/local-bundles/dsh-fish-murmur"
     },
     "dsh": {
       "profile": {
         "bundles": ["...其它 bundle...", "dsh-fish-murmur"]
       }
     }
   }
   ```

3. 让 DSH 重载（或重启）。打开 DSH 设置面板 →「大肥鱼碎碎念」，就能开关和调样式。

## 组成

| 文件 | 作用 |
|---|---|
| `index.js` | 宿主半边：监听 `session/event` 按会话维护上下文；回合运行期间定时调用 DSH 辅助模型生成短句；提供 HTTP 路由给浏览器半边轮询；读写设置；统计 Token 用量。 |
| `client.js` | 浏览器半边：轮询本插件宿主路由；直接接管当前会话的运行状态行并渲染碎碎念与渐变；在 DSH 设置面板注册「大肥鱼碎碎念」设置页；输入框小鱼图标一键开关。 |
| `cordis.patch.yml` | 插入 `dsh-fish-murmur` 插件行（模型/推理强度由插件自己向 AuxiliaryModel 注册偏好，不需要独立槽位行）。 |

## 工作方式

- 宿主半边用 `session.id` 区分对话。每个对话有自己独立的上下文（最新的人类消息、大肥鱼刚才的回复、最近调用的工具）、自己的定时器和自己的碎碎念列表。
- 只有在回合运行（`turn/start` → `turn/end`）期间才生成；回合结束后保留该会话最后一次的碎碎念。
- 浏览器半边从 DOM（`[data-conversation-session]`）读出当前界面实际可见的会话 id，轮询 `murmurs.json` 时顺带把可见性心跳（`cid` / `sid` / `vis`）报给宿主；宿主据此决定只给哪些会话生成。当页面里出现宿主的运行状态行 `[data-chat-running]`，且当前会话有可显示的内容时：
  - 给这一行加上 `dsh-fm-row`，保留宿主原生的鲸鱼尾巴图标（`runningIcon`）和读屏公告 `role="status"`；
  - 用 CSS 隐藏宿主自己的 `runningText` 文案，在 `runningContent` 末尾挂上 `span.dsh-fm-text` 显示大肥鱼的碎碎念；
  - 同一批里每 7 秒换下一句；新一批到达时从第一句重新开始；
  - 当前对话还在等第一批生成时显示占位句「大肥鱼正在翻这个对话的本子…」，不会串到别的对话；
  - 回合结束、宿主进入 holding 状态时自动放手，下一回合重新接管；宿主若重建了运行行节点，插件会在下一拍（≤ 0.5 秒）内重新挂上，轮换进度不丢。
- **炫彩渐变**（默认开）：纯 CSS 实现——`linear-gradient` 七色循环 + `background-clip: text` + 背景位移动画，一圈 4 秒无缝循环；深色主题用亮色系、浅色主题用深色系（跟随 `body[data-ds-dark-theme]` 实时切换）。关掉后文字沿用宿主原生的深潜蓝，样式与原生状态文案一致。系统开启「减少动态效果」时动画自动停止，只保留渐变颜色。
- **文字大小**：默认跟随 DSH 正文文字大小（`--dsh-content-font-size`，通常 14px），和其他正文文字一样大；也可在设置页取消「跟随正文」后手动指定 10–24px。改动立即作用到正在显示的状态行。
- **输入框鲸鱼尾巴开关**：对话输入框工具栏左侧（「记忆」开关旁边）有一个鲸鱼尾巴图标按钮，一点即切换碎碎念开/关（`PUT settings.json { enabled }`），开启是圆润胖鲸尾（蓝色渐变+白色高光，无水花），关闭是灰色+斜杠；与设置页开关实时同步。
- 关闭「启用碎碎念」后：插件立即放手，状态行回到 DSH 原生文案（「Deep diving…」/「深度求索中」），不再调用模型。
- **可见性门控**（v0.5.5，默认开）：只有当前可见的会话会定时调用模型；后台还在跑的会话照常记录上下文（用户消息、工具调用、大肥鱼回复），只是暂停生成，切回前台后立刻补一批并恢复轮询。详见下文「可见性门控」。

## 设置页（DSH 设置面板 →「大肥鱼碎碎念」）

| 项 | 说明 | 默认 | 范围 |
|---|---|---|---|
| 启用碎碎念 | 关闭后状态行换回 DSH 原生文案，不再调用辅助模型（输入框鲸鱼尾巴图标也可切换） | 开 | — |
| 仅当前可见会话生成（省 token） | 只给界面上当前可见的会话调用模型；后台会话暂停生成但上下文照常记录，切回立刻补一批；页面隐藏、窗口最小化或停在设置页也会暂停。关闭则所有活跃会话照旧各自生成（v0.5.5） | 开 | — |
| 生成频率 | 每个活跃对话每隔多久换一批新碎碎念 | 18 秒 | 3–300 秒 |
| 每次生成条数 | 每批生成多少条短句，状态栏在这批里轮换 | 6 条 | 2–12 条 |
| 风格 | 幽默混搭（推荐）/ 温柔耐心 / 正经简洁 / 抽象发疯 / 自定义 | 幽默混搭 | — |
| 项目相关占比 | 多少比例的句子贴合当前项目；其余「崩出来」天马行空 | 50% | 0–100% |
| 自定义风格描述 | 风格选「自定义」时生效，描述想要的语气/口吻/梗 | 空 | ≤ 600 字 |
| 碎碎念文字用炫彩渐变 | 关闭后沿用宿主原生文字颜色（深潜蓝） | 开 | — |
| 渐变流动速度 | 渐变颜色跑完一圈的秒数，越小越快 | 4 秒 | 1–15 秒 |
| 文字大小 | 默认跟随 DSH 正文文字大小；取消「跟随正文文字大小」后可手动指定字号 | 跟随正文（通常 14px） | 10–24px |

设置保存到 `$DSH_HOME/fish-murmur/fish-murmur-config.json`，也可以直接编辑该文件（宿主会按修改时间热加载）。
`gradient` / `gradientSpeed` / `fontSize`（`0` 表示跟随正文）只影响显示，改了不会触发重新生成。`visibleOnly` 只影响哪些会话被调度生成，切换立即生效并落盘；旧配置里没有这一项时按默认值 `true` 处理。

## 数据目录

所有数据都在 `$DSH_HOME/fish-murmur/`（Windows 下是 `C:\Users\<你>\.dsh\fish-murmur\`）：

- `fish-murmur.log`：加载版本、路由注册、每次生成（会话 id、风格、配比、模型路由、耗时、原始输出）、客户端上报、窗口可见性变化（v0.5.5）、配置变更。
- `fish-murmur-state.json`：各会话最近一次碎碎念快照，插件重载后用来恢复，避免对话在重载窗口里退回占位文案。
- `fish-murmur-config.json`：设置页落盘的配置文件。
- `fish-murmur-usage.json`：Token 用量统计（总计 + `byDay` 按天 + `bySession` 分对话）。

**从 v0.4.x 升级**：旧版的数据目录与本版不同。v0.5.0 启动时若发现新目录缺文件、旧目录有对应的 `fish-murmur-*` 文件，会自动复制过来（旧文件保留不删，不碰旧目录里其它文件）。之后插件只读写 `$DSH_HOME/fish-murmur/`。想回退旧版时把 `fish-murmur-config.json` 等拷回原目录即可。

## HTTP 路由（宿主注册到 DSH webServer）

| 路径 | 方法 | 说明 |
|---|---|---|
| `/plugins/dsh-fish-murmur/murmurs.json` | GET | 返回 `{ ok, version, now, config, active, sessions }`，`sessions[id] = { phrases, updatedAt, active }`。可带查询参数 `?cid=<窗口随机ID>&sid=<当前可见会话ID>&vis=<1\|0>` 作为可见性心跳；不带这些参数的旧客户端仍按旧行为处理。 |
| `/plugins/dsh-fish-murmur/settings.json` | GET | 返回当前设置、可选风格、范围限制、可选模型与 Token 用量。 |
| `/plugins/dsh-fish-murmur/settings.json` | PUT / POST | 提交设置 JSON（只接受可编辑字段），落盘并立即生效。 |
| `/plugins/dsh-fish-murmur/report` | GET | 浏览器半边上报诊断事件，写入 `fish-murmur.log`。 |

## Token 用量统计

每次调用辅助模型后，宿主读取 `assembler.usage`（`inputTokens / outputTokens / reasoningTokens / cacheReadTokens / cacheWriteTokens / totalTokens`），累加到：

- 总计（`since` 起）：`calls / failed / inputTokens / outputTokens / reasoningTokens / cacheReadTokens / cacheWriteTokens / totalTokens`
- 按天 `byDay['YYYY-MM-DD']`（UTC 日期）：各计数 + `sessions` 当日分对话小计
- 分对话 `bySession[sessionId]`：`label`（该会话最近一句人类消息的摘要）、`calls`、各 token 计数、`firstAt / lastAt`

设置页顶部的用量面板以卡片 + 表格展示：总计卡片（调用次数 / 输入 / 输出 / 合计）、「按天」表格、「按对话」表格（当前对话带「当前」标记）。数字只含本插件调用辅助模型的消耗。

## 可见性门控（v0.5.5）

碎碎念原本是「哪个对话在跑就给哪个对话生成」，后台同时跑几个对话就同时烧几份 Token，而用户通常只看得到其中一个。v0.5.5 起改成按可见性门控：

- **客户端上报**：每个页面生成随机 `cid`；`poll()` 和切换会话、页面显隐时都会报 `sid`（当前 `visibilityState === "visible"` 且实际渲染可见的第一个 `[data-conversation-session]`）和 `vis`。切会话时立即补报，不等下一个 1.5 秒轮询。页面隐藏/最小化、停在设置页或没有任何可见会话区时 `sid` 为空、`vis=0`；不会用 `localStorage` 里记录的上次会话兜底。
- **宿主调度**：维护各窗口最近一次心跳，可见会话是所有新鲜且 `vis=1` 的窗口的 `sid` 并集（多窗口各看各的互不影响）。`visibleOnly` 打开时，只有可见集合里的活跃会话才排定时器、调模型；隐藏超过 8 秒没心跳的窗口自动失效。切到后台时若已有在途请求会立即中止、不发布；上下文照常记录，切回可见后约 30ms 内补生成一批并恢复周期。
- **兼容与开关**：从未收到过任何可见性心跳的旧客户端视为旧行为（不拦）；设置页「仅当前可见会话生成（省 token）」默认开，可随时关掉恢复「所有活跃会话都生成」，开关立即生效并持久化到配置文件的 `visibleOnly` 字段。诊断日志会记录窗口可见性变化与当前生成中的会话。

## 省 Token 设计（v0.5.4）

碎碎念是每次生成都要重发系统提示词的调用，输入才是大头。v0.5.4 做了这几件事：

- **精简系统提示词**：例句从 41 条减到 19 条，原来分条解释的写法、配比和格式要求合并成几行；风格、项目/脑洞配比、诚实约束、不重复历史都保留。默认参数、消息都写满时实测系统提示词从 2024 字降到 950 字（约省 53%）。
- **收紧喂给模型的上下文**：最新用户消息默认只带前 240 字（原 500），大肥鱼上一条回复默认只带前 120 字（原 240），「说过了别重复」的历史从最近 12 条收到 8 条。同样写满时用户消息从 711 字降到 401 字（约省 44%），两条提示词合计约省一半。`maxContextChars` / `maxAssistantChars` 写在本插件的 `cordis.patch.yml` 配置里，可自行调整（范围分别是 100–4000、50–2000）。
- **收紧输出**：提示词要求每条 4~18 字、宁短勿长；解析时仍接受 3~40 字的句子，不会因为偶尔写长就丢掉。推理关闭时 `maxTokens` 按条数自适应为 `64 + batchSize × 26`（默认 6 条 → 220，原固定 900），防止模型收不住尾；开着推理时不压低，避免截断思考过程。
- 节省幅度取决于实际任务和模型；实测数据可看文件日志里的 `tokens=in:… out:… cacheRead:…`。

## 模型与推理强度

- **模型**：默认「跟随辅助模型配置」（即 profile 里 `auxiliary-model` 的模型）；也可以固定选一个 DSH 当前已注册的 provider + 模型（列表由宿主 `GET settings.json` 的 `models` 字段实时枚举，带各自的推理强度档位）。
- **推理强度**：`自动（跟随模型最低档）` 或该模型支持的档位（如 `low / medium / high`）。只影响本插件的碎碎念调用，不影响主对话模型；保存后下一次生成立即生效，无需重启。

实现上由插件在 `apply` 里调用 `ctx.auxiliaryModel.registerPreference('fish-murmur', () => ({ model: cfg.model, reasoningEffort: cfg.reasoningEffort || undefined }))` 动态提供偏好；配置落盘在 `fish-murmur-config.json` 的 `model` / `reasoningEffort` 字段。保存时会先用 `ctx.llm.resolveModelInfo` 校验所选推理强度是否被该模型支持，不支持会返回 400 并在设置页提示。

## 依赖与兼容性

- 需要 DSH `0.4.0-rc.1` 或同一 minor 系列的后续版本（已在桌面版 `0.4.0-rc.1` 实测）：宿主运行时提供 `@deepseek-ai/dsh-auxiliary-model`、`@deepseek-ai/dsh-llm` 和 `webServer` 路由，插件已在 `peerDependencies` 声明这两个宿主包。更早的 `0.3.x` 不带 `dsh-auxiliary-model`，无法加载。浏览器半边只需要 `react` 与 `slots` 服务。
- 状态行接管依赖 DSH 运行状态行的 DOM 结构：`[data-chat-running]` 内含 `[class*="runningContent"]`、`[class*="runningText"]`、原生鲸鱼尾巴与读屏公告（0.2.0 起的结构，0.3.0-rc.4 源码核对一致）。如果将来 DSH 改了这个结构，插件找不到对应节点时不会报错，但碎碎念不会显示——需要跟着适配。
- 辅助模型配置沿用 profile 里的 `auxiliary-model`；碎碎念自己的模型与推理强度在设置页里单独设置（默认跟随辅助模型，强度 `low`）。
- 插件没有内置任何人的 API key，模型调用走使用方自己的 DSH 辅助模型配置。

## 许可

MIT License，见 `LICENSE`。本插件为独立实现，不依赖其它状态栏插件，也不包含第三方运行代码；部分视觉风格与例句风味参考了社区 DSH 状态栏插件的公开设计。
