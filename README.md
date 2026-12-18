# ST Agent

运行在 SillyTavern 与 JS-Slash-Runner（酒馆助手）内部的通用 Agent 扩展。

> 当前版本：**v1.63.0 · Minimal Agent Kernel**
>
> 本版本只保留 Agent 运行时和通用宿主操控通道。角色卡、世界书、预设、正则、脚本、变量、楼层、MVU/EJS 等专用写卡 CRUD 与生成/审计子系统已移除；需要操作这些宿主对象时，由 Agent 通过 `th.call`、`st.command` 或 `js.eval` 调用真实接口。

![桌面端预览](docs/preview/desktop.jpg)

## 能力边界

### 保留的 Agent 内核

- 多轮工具调用、流式输出、空轮纠正、限流 `Retry-After` 退避、中止前缀保留、上下文压缩与重复调用保护。
- 会话列表、历史恢复、任务清单、长期目标、计划审批、子任务、后台作业和共享任务板。
- 工具风险分级、高危操作确认、批量审批和计划模式。
- 移动端魔法棒入口、全屏面板、安全区和软键盘适配。
- Agent 最终回复、流式草稿和历史记录自动渲染 Markdown；复用酒馆 DOMPurify 消毒，代码块支持一键复制。
- 旧版写卡残留清理：扫描当前角色开场白/描述、当前聊天楼层、注入槽、预设提示词、正则、JSR 脚本与世界书协议残片，导出 JSON 备份后按勾选项清理。
- 默认完全隔离：不向酒馆原生聊天请求注册工具，不写入全局注入提示词。

### 通用操控工具

| 工具 | 用途 |
|---|---|
| `runtime.info` | 查看 SillyTavern、JS-Slash-Runner、桥接和当前聊天的基础状态。 |
| `th.api` | 查询当前 TavernHelper 暴露的方法。 |
| `th.call` | 调用任意 TavernHelper 方法。 |
| `st.command` | 执行 STscript / 斜杠命令。 |
| `js.eval` | 在酒馆页面作用域执行一次性异步 JavaScript。 |
| `ui.reload` | 刷新酒馆页面。 |
| `fs.*` / `exec` | 安装并连接可选 `st-agent-bridge` 后，访问文件系统和 Shell。 |

Agent 自身的计划、任务、会话、spill、子任务和作业工具仍可使用，但它们只维护 ST Agent 自己的会话状态。

## 安装

在 SillyTavern 扩展管理中安装：

```text
https://github.com/Neohero521/st-agent
```

也可以手动克隆到：

```text
public/scripts/extensions/third-party/st-agent
```

安装后彻底刷新酒馆页面。移动端从魔法棒菜单打开 **ST Agent**；桌面端可使用右下角悬浮球。

## 可选主机桥接

浏览器扩展本身不能直接访问主机文件或执行 Shell。需要 `fs.*`、`exec` 时，安装仓库内的可选服务端插件：

```text
st-agent-bridge/
```

也可以使用 `install.sh <SillyTavern目录> --with-bridge` 或 `install.ps1 <SillyTavern目录> -WithBridge` 一并复制。随后在 SillyTavern `config.yaml` 中启用服务端插件并重启。

桥接的 `denyGlobs` 会拦截文件读取、搜索、复制、移动、删除和写入等专用文件接口，但它不是操作系统级沙箱；启用 `exec` 后，已批准的 Shell 命令仍可访问主机权限内的文件。不要把桥接暴露到公网，也不要在不受信任的 Agent 任务中批准命令执行。

## 与正常酒馆聊天隔离

默认设置下：

- `quietMode = true`；
- `registerChatTools = false`；
- 启动时清理历史版本遗留的 `stagent_*` ToolManager 注册；
- 不使用 `extensionPrompts` 向普通聊天注入 Agent 提示。

只有你主动打开 ST Agent 面板发送任务时，Agent 才会运行。若手动开启“允许酒馆聊天模型调用 Agent 总入口”，酒馆原生聊天请求会携带一个工具定义；普通角色扮演时建议保持关闭。该通道执行 `th.call`、`st.command`、`js.eval`、`exec` 或文件写入前仍会弹出确认。

## 开发验证

```bash
npm test
```

当前测试覆盖：

- 聊天工具隔离与聊天通道审批策略；
- 子任务写授权动态提权；
- Agent 未知工具纠错与临时错误策略；
- 重复工具调用守卫；
- 工具调用/结果历史压缩配对；
- Markdown 协议残标签清理、HTML 转义与无渲染器降级；
- 旧版残留归属识别、开场白协议清洗、JSR 脚本树展开与清理选择；
- 桥接路径边界与敏感文件规则。

修改入口、UI 或工具注册后，还应在真实 SillyTavern 页面或浏览器设备模拟中验证魔法棒入口、面板开关、设置和会话交互。

## 安全说明

`th.call`、`st.command`、`js.eval`、`exec` 和文件写入都可能修改酒馆数据、执行页面代码或操作主机。它们被标记为高危操作并进入审批流程；不要批准来源不明的代码或命令。

## 许可证

按仓库现有许可证使用。
