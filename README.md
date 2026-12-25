# Agent Autoloop 事项工作台

工单详情中的开发确认卡默认显示产品方案、验收方式和交付内容。点击「执行约定与完整验收标准」可以展开或收起原文，查看项目分工、检查方法、待验项和设计资料。展开或收起不会提交回答。「确认并开始开发」会直接提交当前版本的开发确认。

在终端运行：

```sh
cd /Users/shijunyu/work/code/agent-autoloop-dashboard
node server.mjs
```

打开 `http://127.0.0.1:4321/`，在提示框中输入启动终端显示的一次性密钥。当前浏览器标签页会保留本次工作台进程的登录状态，反馈和推送、发布无需每次重新输入密钥。密钥只能使用一次；更换标签页或清除登录状态后，重启工作台以获取新密钥。请勿把密钥分享给其他人。有端口冲突时可用 `AUTOLOOP_DASHBOARD_PORT=4322 node server.mjs`。终端内按 Ctrl+C 停止看板。

看板读取 `~/.agent-autoloop/config.json`。若中台使用另一个安装目录，启动时设置相同的 `AGENT_AUTOLOOP_HOME`。本人的密钥由本地服务读取。

按需推送或发布前，启动看板时还需设置 `DASHBOARD_OPERATION_EXECUTOR` 和 `DASHBOARD_OPERATION_CONFIG`，分别指向受信任的 `work-item-operation.ts` 模块和其私有 JSON 配置文件，均须使用绝对路径。配置文件须属于当前用户且不能允许其他用户读取或写入（例如权限 `600`）。运行该模块需要支持直接加载 TypeScript 的 Node.js 版本（例如 Node.js 24）。操作仅在点击按钮后启动；发布程序须在核实成功后返回字符串 `environment`、数字 `buildNo` 和试用链接 `url`，环境编号保留前导零。进度和结果按工单及完整提交号保存在当前看板进程中，重新启动看板后不再保留；后续持久化由工单 05 接入。

「全部工单」按工作项编号汇总接单、需求对齐、开发确认和交付进度。工单编号可在详情顶部复制。用「上一条」「下一条」或直接横向滚动浏览工单记录。聚焦记录轨道后，也可以按左右方向键浏览。展开「查看本轮详情」可以核对会话状态和卡片。需要恢复时，在原工单上选择「重新核对并继续」。提交后留在同一工单查看进展。只有本轮回执明确记录了检查通过和本地提交，才会显示「已本地提交」。

每个列表都按工单计数。同一张工单有多张待回答卡片或多轮执行，在同一列表里也只出现一次。「待我处理」列出有待回答卡片的工单。「运行中」包括排队、执行中和执行结果待核实的工单。「已结束」只包括已本地提交或工作项已明确停止的工单。关闭卡片或停止一轮都不会结束工单，仍可在「全部工单」中查看。

试点的工单视图使用中台的状态和轮次历史，还会读取本机接单程序保留的会话记录和错误分类。检测到待确认的开发方案时，工作台通过 `cmux ping` 检查终端连接。若提示认证未通过，请在 cmux 的自动化设置里核对 Socket 密码，保存后刷新。请勿把密码填进卡片。

## 用固定数据预览详情

在工作台目录运行 `node preview-detail.mjs`，打开终端打印的本机地址。页面底部的「固定数据预览」可切换各状态，也可以直接访问 `/?state=default`、`no-commit`、`read-only`、`push`、`build`、`deploy`、`success`、`failure`、`unknown`、`revise` 或 `draft-change`。退出时按 Ctrl+C。这个入口只加载随仓库提供的固定数据和媒体。

后续接入工单历史时，可给现有工单对象提供按时间升序排列的 `history`。普通轮次用 `{ kind: 'run', run }`，提交用 `{ kind: 'commit', commit, runId, at, summary, productEvidence, operation, releases, feedback }`。`runId`、`at` 和业务区内容可缺省。`order.commit` 指定当前提交。历史提交始终只读，`canPublish: false` 或 `canFeedback: false` 可以收紧当前提交的操作权限。证据文件项沿用 `{ name, kind, modified }`，发布记录用 `{ environment, buildNo, url }`，反馈用 `{ kind, text, at, reply }`。浏览器沿用现有证据、反馈和发布端点。


## 产品证据

在当前提交卡片里可以查看截图、录屏和文字。点击截图可放大，按 Esc 或点击「关闭」返回。录屏用浏览器自带的控件播放和拖动进度。刷新工单时，未变动的录屏会继续播放。

把文件直接放到中台安装目录下的 `product-evidence/<工单编号>/<完整的 40 位小写提交编号>/`。安装目录默认为 `~/.agent-autoloop`，设置过 `AGENT_AUTOLOOP_HOME` 时以它为准。从详情顶部复制工单编号，从提交卡片复制完整提交编号。放好后点「刷新数据」即可查看。

支持中文文件名、PNG、JPG、JPEG、WebP、GIF、WebM、MP4 和 UTF-8 编码的 TXT。可以用同目录的 TXT 说明录屏里的操作和结果。请先遮掉账号、密钥等敏感信息。工作台只读取当前工单和提交对应目录的普通文件，跳过隐藏文件、子目录、符号链接和硬链接，只允许从本机工作台同源读取。缺少证据不会改变工单状态。

## 继续讨论和修改

本地交付后，在当前提交卡片填写内容，点击「提交反馈」默认发送问题。需要修改代码时先勾选「要求修改」。输入保存在当前浏览器标签页，刷新时不会丢失。提交变化时，核对新提交并确认关联后再发送原草稿。已停止的工作项需要先按原停止流程恢复。

反馈需要单独启动采集侧的本机转发服务。来源密钥只放在采集账号可读的私有文件中；工作台账号不能读取该文件。转发服务只持有来源密钥，不持有本人密钥。双方另用一份专用随机令牌认证：用受信任的方式生成至少 32 个字符的随机值，放入双方服务账号可读、其他账号不可读的私有文件（例如权限 `600`，必要时分别配置两份内容相同的文件）。令牌不能与来源密钥或本人密钥相同。

在采集侧运行（路径和端口按实际情况替换）：

```sh
FEEDBACK_RELAY_PORT=4323 FEEDBACK_RELAY_TOKEN_FILE=/private/collector-relay-token \
ISSUE_TRACKER_SOURCE_KEY_FILE=/private/collector-source-key \
FEEDBACK_HUB_URL=https://中台地址 node feedback-relay.mjs
```

`FEEDBACK_HUB_URL` 必须使用 HTTPS，证书须由系统或 Node 信任。本机中台可通过受信任的本机 HTTPS 代理访问；使用自建 CA 时，可在转发服务的受信任环境中设置 `NODE_EXTRA_CA_CERTS` 指向 CA 证书。不要关闭 TLS 证书验证。仅在隔离的自动化测试中，可显式添加命令参数 `--test-local-http`，允许 `http://127.0.0.1`；普通配置不会启用此例外。

启动工作台时设置 `FEEDBACK_RELAY_URL=http://127.0.0.1:4323` 和 `FEEDBACK_RELAY_TOKEN_FILE=/private/dashboard-relay-token`。转发服务只监听本机，并只接受持有专用令牌的反馈请求。中台的接收规则还须订阅 `issue.feedback`。停止转发服务会使反馈不可用，不影响其他工作台功能。
