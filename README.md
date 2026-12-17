# ST Agent

在 SillyTavern **内部**运行的自主 Agent。它不是外挂脚本，也不跑在服务端：它直接躺在扩展目录里，用酒馆自己的 API、自己的数据、自己的扩展接口，把「一句话任务」拆成多轮工具调用，改完你卡里的东西还能回滚。

> 当前版本 **v1.60.1**（修复移动端魔法棒入口：菜单事件委托、入口优先注册、残损面板自愈，并恢复移动端全屏/安全区适配）。纯扩展安装，不改服务端；磁盘读写与 shell 需可选插件 `st-agent-bridge`。
>
> v1.50 的目标是把「能操控 SillyTavern 1.19.x 与酒馆助手（JS-Slash-Runner）4.13.x」从口号变成可验证的事实：先探测两端版本与逐函数能力缺口，再按域选通道（TH → 原生 → REST → DOM），脚本四作用域与四个总闸、世界书绑定条目、楼层与变量写入全部有明确归属。细节见 [`docs/v1.50-dual-control.md`](docs/v1.50-dual-control.md)。

---

## 能干什么

工具总数 **219 个**（未装桥接 219 / 装桥接 228）。按域分组：

| 域 | 典型工具 | 说明 |
|---|---|---|
| 角色卡 | `char.list` `char.get` `char.create` `char.update` `char.export` `char.import` | 改卡走 `merge-attributes` 顶层 + `data` 双写，v1.11 跳过 `UNSET_SENTINEL` 陷阱 |
| 世界书 | `world.*` `entry.*` | 条目用官方 `order` / `disable` 字段；写完可三档激活（常驻 / 关键词 / 向量） |
| 聊天 | `chat.*` `msg.*` `swipe` | 楼层重排、swipe 切换、批量写入与读取 |
| 变量 | `var.get` `var.set` `var.patch` `var.delete` `lb.*` | 四作用域变量读写与深合并，兼容楼层 / 聊天 / 全局 / 角色变量 |
| 注入 | `inject.set` `inject.clear` `inject.list` | 世界书条目注入位置的绑定与清理 |
| 正则 | `regex.*` | 走官方落盘端点 `regex`，改完立即生效 |
| 预设 / 人格 | `preset.*` `persona.*` | 逐条读默认正文全文 + 完整采样设置；`preset.get` 给整份快照（含原始 JSON），写入支持列表枚举 |
| 酒馆助手脚本 | `script.*` `st.probe` `th.api` `th.call` | 四作用域（global / character / preset / worldbook）读写，自动开总闸；`st.probe` 给出版本与通道体检 |
| 世界书绑定数据 | `world.export` `world.import` | 绑定条目（uid 1000001）默认隐藏、受保护，导入导出不冲掉 |
| STscript | `st.command` | 直接调用原生斜杠命令（`/char-update` 等） |
| 群聊 | `group.*` | 建群、加人、改设置 |
| 宏 / QR / 采样器 | `macro.*` `qr.*` `sampler.*` | 宏替换、快速回复按钮、采样参数 |
| 生成 | `gen.raw` `gen.tools` `token.*` `model.*` | 绕过预设直调模型、拉模型列表、切后端 |
| 备份 / 体检 | `snapshot` `backup` `vector` `stats` `scan` | settings 快照、聊天备份、向量库、data-maid 扫盘 |
| 磁盘（桥接） | `fs.read` `fs.write` `fs.edit` `fs.copy` `exec` | 需装 `st-agent-bridge` |

完整工具清单在面板里展开看，或 `window.STAgent.tools`。

---

## 安装

### 方式一：URL 安装（推荐）

酒馆 → 扩展 → 安装扩展 → 填：

```
https://github.com/Neohero521/st-agent
```

### 方式二：手动拷贝

把本仓所有文件放进：

```
SillyTavern/data/default-user/extensions/st-agent/
```

`manifest.json` 必须在扩展根目录。刷新页面，右下角出现「Agent」悬浮球即装好。

### 可选：磁盘与命令能力

`st-agent-bridge` 是独立的服务端插件，装进 `plugins/`，并在 `config.yaml` 里设：

```yaml
enableServerPlugins: true
```

不装也不影响卡、世界书、聊天这些核心能力，只是没有 `fs.*` 和 `exec`。

---

## 用起来

1. 点悬浮球（手机端：魔杖菜单 → ST Agent）。
2. 输入框交代任务，例如：
   - 「给『张一鸣』这张卡加一个世界书条目，关键词是『旧城区』，内容是……，常驻蓝灯」
   - 「把当前聊天变量里的好感度 +1」
   - 「新建一个酒馆助手脚本，把楼层里的 `<status>` 渲染成状态条」
   - 「给这个正则加一条：把 `\[\[hp:(\d+)\]\]` 换成血条 HTML」
3. 看它自己拆步骤、调工具。默认 **只对高危操作弹窗确认**，写操作直接做，每步结果可展开。

### 界面

![面板](docs/preview/desktop.jpg)

桌面端右侧控制台：暗金分层背景、品牌主视觉、任务快捷入口与底部执行坞；移动端全屏布局并适配安全区。

<div><img src="docs/preview/mobile.jpg" width="300" alt="移动端空态"> <img src="docs/preview/sessions.jpg" width="300" alt="会话面板"></div>

### 关键开关（设置抽屉）

- **计划先批准**：模型先给 `<plan>`，你点「按此执行」才落盘。未批准时一条都不执行——写卡器同款语义。
- **批次确认**：同一轮多个写操作合并成一张卡，「全部执行 / 只执行安全的 / 全不执行」。
- **流式**：默认走酒馆 chat completion 逐字输出；遇到 Tauri / 老 WebView 的 `pipeThrough` 报错会自动降级为「全文 + 打字机」。
- **聊天模型可调 Agent 工具**（默认关，v1.50.1 重做）：开启后只会向酒馆注册 **1 个** 总入口 `stagent`，不再把全部工具塞进每次请求。关掉立刻不附着（`shouldRegister` 每次请求回调），历史版本留下的 `stagent_*` 注册和 `st-agent` 全局注入在启动时自动清理。不写卡时保持关闭——它确实会改变正常角色扮演的模型行为。

### 批量操作块

大改动可以一次提：

```
ops.plan   → 预演，列出 N 条会改什么，不动数据
ops.apply  → 真执行，逐条隔离错误，执行前自动快照，单批上限 40 条
ops.undo   → 回滚上一批
```

---

## 模块结构

v1.11 把原来的 34KB / 52KB / 55KB 三个巨文件按域拆成 16 个模块，改一处不碰全局：

```
index.js            入口壳：初始化 / jQuery 引导 / window.STAgent 调试出口
index-state.js      7 个模块级状态 + setter（ESM live binding 只读，写入走 setter）
index-boot.js       设置加载 / 桥接探活 / 连接配置 / generateRaw
index-stream.js     17 种后端模型字段映射 + 真流式 + 打字机
index-prompt.js     系统提示（含 ops 三拍协议）
index-loop.js       工具调用解析（3 种格式 + JSON 修复）/ 历史压缩 / 单步生成
index-risk.js       风险分级（3 高危 / 2 写入 / 1 只读）与参数摘要
index-agent.js      主循环 runAgent
index-ui.js         面板 DOM 与绑定
index-ui2.js        菜单入口 / 开关 / 日志 / 流式草稿 / 思考行
index-ui3.js        计划卡 / 批次审批 / 提交任务 / 连接配置填充
index-tools.js      聊天内工具注册

tools.js            ST 工具壳（32 个）+ tools-lib / set-a / set-b / set-c / bridge
adv-tools.js        进阶工具壳（47 个）+ adv-lib-core / world / ext / aux + set-a / set-b / set-c
adv-tools-v23.js    双端控制工具（12 个）：st.probe / th.api / th.call / script.* / chat.setMany / var.patch / world.export|import
adv-lib-genmode.js  预设隔离请求构造（preset 走 generate + overrides 清卡，isolated 走 generateRaw）
adv-lib-compat*.js  版本探测、能力矩阵、通道选择（pure 版纯函数，可脱离酒馆测试）
adv-lib-script*.js  脚本树归一与四作用域读写
adv-lib-wb-pure.js  世界书 40 字段 / 绑定条目
adv-lib-regex-pure.js 正则双口径互转与体检
assets/             品牌与视觉资产（glyph-v2 徽标 / hero-v3 空态主视觉，以及历史品牌素材）
tests/              node:test（111 项，含把真实模块跑在 mock 酒馆里的运行时回归）
```

`index-*.js` 之间只通过 `index-state.js` 的 setter 改状态，其余全走函数 import；`adv-lib-*` 四组互相引用但只在函数体内调用，顶层只有字面量，循环依赖安全。

---

## 调试

控制台里 `window.STAgent`：

```js
STAgent.tools                        // 当前全部工具定义
STAgent.executeTool({name:'char.list', args:{}})   // 单工具直调
STAgent.mockGenerate(async list => '<final>测试</final>')  // 造模型，不花钱
STAgent.run('帮我看看当前卡有几个世界书条目')
STAgent.riskOf({name:'char.delete'}) // 3
```

---

## 版本要点

- **v1.60.1** 移动端魔法棒入口修复：菜单点击改为 document 捕获阶段委托，菜单重绘不丢事件；入口先于会话恢复和模型配置初始化注册，非关键初始化异常不再挡住菜单；残损面板自动重建。恢复移动端隐藏 FAB、`--sta-vh` 全屏高度和 44px 菜单触控热区。npm test 111/111，jsdom 菜单/面板/设置/会话冒烟通过。
- **v1.60.0** Obsidian Gold Console 整体视觉重构：新生成六边形金色徽标与暗色轨道主视觉，重写 `style.css` 设计 token、面板层级、消息/工具/审批/计划/composer/设置抽屉/会话列表/空态；头部操作改为内联 SVG，修复组件 `display` 覆盖 `hidden`、抽屉透底与会话标记为空等问题。npm test 111/111，jsdom 真实入口启动及打开面板/设置/会话交互 0 error。详见 [`docs/v1.60-ui-redesign.md`](docs/v1.60-ui-redesign.md)。
- **v1.59.0** 对标 DSH 0.3：`repeat-tool-reminder` 口径对齐（`job.output`/`sub.result` 成功等待重置链，`goal.update`/`team.task.update` 等状态更新透明，被拒调用计数）；新增 `index-history-pure.js`，压缩时保护工具调用/回执配对。npm test 111/111。详见 [`docs/v1.59-dsh-parity.md`](docs/v1.59-dsh-parity.md)。
- **v1.58.0** Agent 内核可靠性：未知工具候选纠错与已删域指路；空轮按协议自动纠正重试（≤2）；429/5xx/网络抖动退避重试（≤2）；最大步数前注入收尾指令。新增 `index-agent-policy.js` 与 `tests/agent-policy.test.mjs`，npm test 101/101。详见 [`docs/v1.58-agent-kernel.md`](docs/v1.58-agent-kernel.md)。
- **v1.57.0** 精简为纯操控层：删除 MVU/EJS/前端模板/条目与脚本生成器/全部审计器/成套写卡/写卡双模式共 30 个工具、11 个专用库与 6 个测试文件；系统提示重写为操控协议，空态与设置项同步清理。保留 ST/JSR 全量 CRUD、`th.call` 直通、隔离层、预设读取、批量与回滚、Agent 运行时。工具 249→219（桥接 228），npm test 86 项全过。详见 [`docs/v1.57-pure-control.md`](docs/v1.57-pure-control.md)。
- **v1.56.1** 预设读取复查：按 ST 1.19.1 `PromptManager` 真实口径修四处——启用状态改读 `prompt_order` 角色组（旧实现把互斥单选菜单全部注入）；位置识别补 `injection_position/depth/order`；`injection_trigger` 非 normal 的块跳过；渲染协议只跳过 ≤800 字纯格式短块，避免误杀长文风块。新增 `promptOrderGroup` / `activePresetPrompts`，`gen.author` 工具检测只扫启用块。npm test 127 项 126 pass / 1 skip。
- **v1.56.0** 预设协议隔离：遇到 SoliUmbra「小猫之神」这类**协议型预设**（`SPresetSettings` JSON 配置、`<<<|catgodml|…>>>` 宏、`soliumbra_reply` / `reply` 工具、`<game>` / `<summary>` / `<options>` / `<think_nya>` 渲染标签），不再原样灌进 Agent 提示——配置块、工具协议块、渲染标签协议块一律跳过（语义块全保留，跳过数量与原因写进提示），catgodml 宏与注释宏清掉；系统提示明确「预设私有标签与工具在本会话不生效，只取文风」。`gen.author` 的 preset 模式识别工具型预设后，把酒馆里**别人已注册**的工具带进请求（`stagent*` 仍不注册），并从 `tool_calls` 的 `game_content` 取回正文、脱掉 `<game>` 壳、丢掉 `think_nya`；空正文诊断增加「只有工具调用」分支。这就是「预设一开，思考完就没正文」的根因修法。新增 `tests/preset-protocol.test.mjs` 10 项，npm test 121 项 120 pass / 1 skip。详见 [`docs/v1.56-preset-protocol.md`](docs/v1.56-preset-protocol.md)。
- **v1.55.0** 完全隔离：新增 `quietMode`（默认开）——开启时本扩展不往聊天请求里加任何东西：不挂 ToolManager 工具、不留 `extensionPrompts` 注入，`inject.set` 需 `confirm:true`；启动即 `enforceQuiet()` 清掉全部 `stagent*` 注册与自己的注入槽。新增 `st.isolate`（scan / clean / deep+confirm / restore）逐通道盘点与清理，面板抽屉加「完全隔离」开关和「隔离自检」按钮。预设改动前自动留快照，可一键还原——`preset.promptAdd/promptEdit` 改的是当前预设，任何输入框发出的请求都会中招，这是最隐蔽的一条。工具 247→249，npm test 111 项 110 pass / 1 skip。详见 [`docs/v1.55-isolation.md`](docs/v1.55-isolation.md)。
- **v1.54.1** 全仓深度审计：修 3 个真 bug —— ① JSR 每个增量会同时发 `js_stream_token_received_fully`（全文）与 `_incrementally`（增量），旧版两个都累加，正文被拼成「全文+增量」的重复错位（「牛头不对马嘴」的直接来源），现在 fully 覆盖、incrementally 只在没收到 fully 时兜底；② 看门狗原来只在挂上事件总线时启动，`stream=false` 挂起会永久卡住，现在无条件超时中止；③ 截断判定单凭「估算 ≥ 95% 上限」就续写，而 `estimateTokens` 对中文按 1.3 token/字高估，写完的长回复会被误续成两份，现在这一档必须同时「结尾不是收句标点」。另剪断 `adv-tools-v22 ↔ tools ↔ index-prompt` 的循环依赖（92 个模块逐个 import 原 23 个 TDZ 失败 → 0）。新增 `tests/truncation.test.mjs`，npm test 106 项 105 pass / 1 skip。详见 [`docs/v1.54.1-deep-audit.md`](docs/v1.54.1-deep-audit.md)。
- **v1.54** 写卡输出质量（照 Au-角色创作台 5.9 重做生成层）：`gen.author` 默认注入「写卡模式说明」护栏（in_chat 深度 0，把角色扮演拉回写卡，不再答非所问）；一律流式并监听 `js_stream_token_*` 兜底空返回（修「明明有输出却显示无内容」）；剥 ` thinking` 段；空正文按「有思考 / 什么都没收到」给可操作诊断；120s 静默看门狗主动 `stopGenerationById`；删掉工具层 8000 字硬截断，改标 `truncated` 并给调大「最大回复长度」的提示；新增 `maxTokens` 走 `custom_api.max_tokens` 放量。详见 [`docs/v1.54-output-quality.md`](docs/v1.54-output-quality.md)。
- **v1.53** 预设读取补全：`preset.prompts` 默认回正文全文（旧版默认只给前 80 字）、`settings` 全量；新增 `preset.get` 整份快照（`raw=true` 附酒馆原始 JSON）；系统提示的「读用户预设」不再按 `system_prompt` 过滤——预设里写成「插入到聊天中（in_chat）」的破限 / nudge / 作者注以前被整段丢掉，现在全部收下并按位置排序标注，总量由新设置项 `presetCharLimit` 控制，**默认 0 = 全文不截断、每次请求都带完整预设**（v1.53.1），预设特别长再填正数封顶。详见 [`docs/v1.53-preset-read.md`](docs/v1.53-preset-read.md)。
- **v1.52** 视觉整修：一套设计系统（`--sta-gold-*` / `--sta-r-*` / `--sta-shadow-*` / 等宽数字）统一面板、气泡、抽屉与空态；新增品牌字标与星盘主视觉两件资产（CSS 背景引用，`assets/`）；空态改三段式、抽屉分五组、开关改纯 CSS 胶囊、工具行改等宽名 + 状态色左轨。详见 [`docs/v1.52-design.md`](docs/v1.52-design.md)。
- **v1.51** 写卡双模式（预设读取开关）：`gen.mode` 切 `preset` / `isolated`，`gen.author` 按模式出一段正文。`preset` 让当前启用的 Chat Completion 预设接管 `ordered_prompts`（继承破限 / 文风 / 采样），同时把角色卡描述·性格·场景·对话示例、用户人设、世界书前后段、聊天记录全部 overrides 置空；`isolated` 走 `generateRaw` 只发显式提示。两条路都 `should_silence:true`，不进聊天。面板加「写卡时读预设」开关（默认关），设置项 `genPresetMode`。详见 [`docs/v1.51-gen-mode.md`](docs/v1.51-gen-mode.md)。
- **v1.50.1** 修「装了扩展以后正常聊天不对劲」：旧版把 244 个工具逐个注册进 ST 的 `ToolManager`，而 ST 会把每个注册的工具定义塞进**每一次** chat completion 请求（`registerFunctionToolsOpenAI → data.tools`），预设一勾「函数调用」，正常角色卡聊天每轮都背着几百 KB 中文工具说明——token 暴涨、模型输出工具调用而不是正文。现在只注册 1 个总入口 `stagent`（`{tool,args}`），默认关，`shouldRegister` 动态跟随开关，启动时清理历史 `stagent_*` 注册与 `st-agent` 全局注入，`settings.enabled=false` 时一个都不挂。可用 `STAgent.chatTools.state() / purge()` 核对。
- **v1.50** 双端控制层：`st.probe` 一次报清 ST 版本 / JSR 版本 / 逐函数缺口 / 每域实际通道；脚本四作用域 + 四个总闸打通；世界书绑定条目从「会误删」变成「受保护」；条目补官方 40 字段；`testRegex` 改走酒馆真实替换引擎；修 `characterId` 被当 avatar 的全局性 bug（`0` 解析不到当前卡）；楼层批量改删走 `setChatMessages` / `deleteChatMessages`。详见 [`docs/v1.50-dual-control.md`](docs/v1.50-dual-control.md)。
- **v1.11** 按 ST 1.19 源码逐条校正写入路径：世界书 `order` / `disable`、条目三档激活、角色卡 `merge-attributes` 双写、JSR 脚本 `content` / `id`、正则与预设官方端点。
- **v1.10** 批量操作块（plan / apply / undo）、批次级确认、计划卡批准制、逐字流式与思考行。
- 细节见 `docs/v1.11-write-paths.md`、`docs/v1.10-batch-ops.md`。

## 许可

个人使用。禁止用于批量刷号、绕过平台限制等用途。
