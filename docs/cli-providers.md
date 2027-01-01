# CLI 提供方与跨平台发现

在插件设置「AI 功能 → CLI 工具」选择 Codex CLI、Claude Code 或 DeepSeek Harness。分段解读、原文解析和法德语境翻译使用所选工具。插件沿用工具已有的登录／模型凭据，不保存 API 密钥，不替用户安装 CLI。

## 自动发现与路径

发现机制参考 [Claudian](https://github.com/yishentu/claudian) 的职责划分，并以本插件的运行接口重新实现：

1. 显式路径优先；路径无效时直接提示，不悄悄改用另一份安装。
2. 查询 Obsidian 继承的 PATH，不启动登录 Shell，也不执行其启动脚本。
3. 检查 Homebrew、用户 `.local/bin`、npm／pnpm、NVM、Volta、asdf 等常见安装目录，以及受支持的桌面应用内置入口。
4. 只有点击工具旁的「检测」才会执行带超时限制的 `--version`。打开设置或编辑路径不会执行命令。检测只针对这一种工具，不发送模型请求。

Windows 保留 `Path` 大小写，支持 `.exe`、npm `.cmd`、Node `.js/.cjs/.mjs` 入口及带空格的路径。npm 包装器解析为底层 Node 入口，提示词通过 stdin 传入，不拼进 `cmd.exe`。无法识别的自定义批处理会提示改选 `.exe` 或 Node 入口。macOS 支持 Homebrew、原生安装及 Codex／ChatGPT 应用内置 Codex。DeepSeek Desktop 的入口按其内置 Electron／Node 布局启动。

自定义路径允许外层引号、`~/` 和 Windows `%APPDATA%` 等环境变量。自定义路径保存在 Obsidian 按库隔离的本机存储中。若存储不可用，路径仅在本次会话生效。升级时会从 `data.json` 中删除原先的主机名索引，旧路径按工具去重后保留为候选。旧路径可能来自其他电脑，也可能含用户名。请在「旧版路径」中核对本机入口，再点击「使用所选路径」。未确认或清空时使用自动发现。

如果 CLI 安装位置仅由终端的 Shell 启动脚本加入 PATH，且不在常见安装目录中，请填写 CLI 入口的绝对路径。插件不会为自动检测读取登录 Shell 的 PATH。

## 运行协议与能力

| 工具 | 协议与恢复 | 模型设置 | 工具范围 |
| --- | --- | --- | --- |
| Codex CLI | `codex app-server` JSON-RPC，保留原有 thread／turn、停止与恢复逻辑 | `model/list` 动态模型目录和推理强度 | 只读策略、Skills 自动发现；外部 MCP 固定关闭 |
| Claude Code | `--print --output-format stream-json`，增量文本，`--resume` 恢复 | 默认模型、手填别名／模型 ID，`--effort` | 仅 Read／Glob／Grep；研究模式增加 WebSearch／WebFetch。禁用 Shell、写入工具、Slash Commands、Hooks、Chrome 与外部 MCP |
| DeepSeek Harness | `--profile headless --json`，提交的文本事件与最终回答，`--session-id` 恢复 | 使用本机 headless profile 的模型与推理参数 | `read-only`＋`never`，每轮私有 overlay 限制只读／网页工具，确认策略安装后才接受会话结果 |

DeepSeek 的文本事件来自已提交的模型步骤，不保证逐 token 输出。网页工具取决于 headless profile 的配置；不可用时按提示词明确说明。它没有 headless `--model` 或 `--effort` 参数，插件不会伪造这些选项。

Claude 与 DeepSeek 当前适配不提供模型／Skills／MCP 发现 RPC，不复用 Codex 的目录。Claude 的模型与强度可手填／选择；DeepSeek 在自身 profile 中配置。后二者的本地原生会话 ID 加提供方前缀保存。插件历史、未发送草稿、模型和能力缓存分别保存在各自 profile 中；切换先停止当前任务、保存旧工作区，再加载目标工作区。

Claude 与 DeepSeek 的临时回答缓存最多保留 5 个会话，回答文本合计不超过 16 MiB。清理缓存不会删除插件已保存的会话。为减少敏感信息出现在提示和历史记录中的风险，通用报错只显示本地提示和可用的状态码或退出码。排查时可在终端检查 CLI 登录状态及模型配置。

恢复界面使用插件已保存的消息；下次追问时才调用 CLI 的原生恢复参数，不通过额外模型请求读取历史。原生会话被删除或恢复标识不符时报告错误，不自动开启新会话冒充延续。

## DeepSeek API 认证

DeepSeek Harness 旁的「检测」只查找本机 `dsh` 并读取版本。若界面提示“未找到本地 DeepSeek Harness”，请先确认安装位置，必要时在设置中填写 `dsh` 的绝对路径。模型服务会在实际的解读或翻译请求中校验密钥。

出厂的 headless profile 默认忽略 Harness 界面保存的 API Key。插件在每次运行时通过临时配置启用 Harness 的凭据存储，无需修改本机 profile。对于同名密钥（默认 `DEEPSEEK_API_KEY`），dsh 优先使用 Harness 中保存的值。缺少保存值时，依次检查 Obsidian 的进程环境、笔记库根目录的 `.env`、`$DSH_HOME/.env`（默认 `~/.dsh/.env`）。若仅在终端导出密钥，从桌面启动的 Obsidian 可能读取不到，可在 Harness 中保存该密钥。[上游 headless 认证说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/bundle/headless/README.md#credentials)

DeepSeek API 地址优先采用 headless profile 中配置的 `baseURL`。未指定时，dsh 从进程环境或 `$DSH_HOME/.env` 读取 `DEEPSEEK_BASE_URL`，默认连接官方 API。若自定义服务返回 HTTP 401，请核对该服务地址和实际生效的密钥是否匹配。[上游 API 地址说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/llm/llm-deepseek/README.md#endpoint-and-wire-format)

## 只读与进程边界

插件使用操作系统、主目录和安装位置等信息查找 CLI，不再通过主机名区分设备。版本检测仅传递运行所需的路径、语言等环境变量，不转发用户名、密钥、代理地址或 `NODE_OPTIONS`。实际运行 AI 时，CLI 继承 Obsidian 的环境，以沿用已有登录、API、代理和证书配置。插件不把完整环境放入提示词或自身 HTTP 请求。第三方 CLI 如何读取和使用这些配置，仍由其自身决定。

插件以 `shell: false` 直接启动 CLI，不把提示词拼进 Shell 命令。Node.js `fs` 仍用于安装发现、同步路径检查、同步状态原子替换和私有临时文件，`child_process` 仍用于 CLI 启动、版本检测及进程停止，因此静态审核可能继续显示文件系统、系统身份和进程执行提示。这些 API 的用途限制与 AI 工具策略不等于操作系统沙箱；CLI 仍以 Obsidian 当前用户的身份运行。

插件不提供 MCP 接入、服务清单、启用开关或后台预检；旧版保存的相关设置会在载入时删除。Codex 仅在实际使用 CLI 时读取配置名称，以明确禁用用户或项目配置中的外部服务，不连接这些服务。

原文解析不主动研究；快速取词翻译不给模型开放工具。分段模式仍保留原有文本证据、引用和文件范围指令。Claude 的系统指令使用权限受限的临时文件，DeepSeek 使用临时系统指令插件／配置，结束或确认停止后清理。

Claude 只加载用户级 CLI 设置，以保留已有的模型服务地址、认证环境和默认模型；项目／本地设置不加载，同时使用严格空 MCP 配置，禁用 Hooks 和 Slash Commands。DeepSeek 的 overlay 会关闭标准 Shell、写入、子代理等插件，并在模型工具层执行允许清单；**用户 profile 中其他插件仍可能在启动时运行**，因此不声称其外部 MCP 启动已被完全隔离。需要严格控制启动行为时，应先检查本机 headless profile。

macOS 停止独立进程组；Windows 通过 `taskkill /T` 停止进程树。停止有时限与强制终止升级；无法确认退出时保留占用并报告，不允许直接恢复同一会话。

## 验证与参考

新增测试涵盖 GUI 缺少 PATH、显式路径错误、脚本入口、版本超时、Windows npm 包装器及特殊字符、按电脑保存路径、提供方切换和历史隔离、JSON 流、恢复、失败、取消和超时。运行 `npm run build` 和 `npm run check`。

macOS 上实测过 Codex／Claude 的发现及 Obsidian 中三种提供方的切换。Windows 上实测过 npm Codex 发现、Node 入口与多行参数，并运行了提供方与路径配置测试。

DeepSeek 的认证联调使用项目内隔离安装的官方 `@deepseek-ai/dsh@0.2.2-rc.5`、独立的 Harness 主目录和本机回环 HTTP 服务。插件通过真实 headless CLI 加载系统指令及只读工具限制，使用 Harness 中保存的测试密钥取得并解析了模拟回答。另验证了缺少密钥、服务返回 HTTP 401 两种错误。联调仅向本机服务发送请求。

协议依据：

- [Claudian 参考实现](https://github.com/yishentu/claudian)
- [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference)
- [DeepSeek Harness CLI help](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cli-help.md)
- [DeepSeek headless profile](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/bundle/headless)
