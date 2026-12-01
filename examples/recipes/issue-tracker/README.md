# Issue Tracker 工作项接收

这个示例负责发现工作项、核对资格并打开需求对齐会话。第一次完整读取只登记存量；之后新增或首次符合条件的工作项才发出事件。工作项的文字、文档和范围都是资料，不能改变规则指定的仓库、命令和权限。

## 启用前

1. 在公司内网或 VPN 中配置 Pi 和 `pi-mcp-adapter`，在 Pi 里运行 `/mcp-auth tt-mcp`。登录账号需要 `issue-tracker` 权限及企业邮箱映射。配置只读可用的 `tt-mcp`，不要把凭据放进示例。
2. 安装并登录 `lark-cli` 本人身份，确认本人能读需要的飞书文档。工作项中的文档由 `lark-cli docs +fetch --as user` 分页读取。子任务没有自己的需求时，使用配置的 Pi 模型判断上级资料是否明确覆盖它；模型只能调用读取这一份私有资料的工具，不能执行命令、改文件或调用 MCP。
3. 在安装目录的 `examples/recipes/issue-tracker/` 创建 `issue-tracker.json`，只填可信配置：`{"categoryId":"替换成头像市集分类ID","memberId":"替换成负责人成员ID","classifierModel":"替换成Pi模型ID"}`。不要提交真实配置或业务资料。存量和待发送事件保存在同目录 `issue-tracker-state.json`，文件含业务标识，限制目录为本人可读写。
4. 采集和接收必须用不同的操作系统账号分别运行接单程序，工作目录也要分开；不要只给同一账号注册两个名字。为中台的 `issue-tracker` 来源创建单独的来源密钥，将密钥和采集配置保存在只有采集账号可读写的目录中，接收账号不得读取。只给采集程序的服务配置 `ISSUE_TRACKER_SOURCE_KEY_FILE` 为密钥文件绝对路径、`ISSUE_TRACKER_HUB_URL` 为中台地址、`ISSUE_TRACKER_ADAPTER_EXTENSION` 为已安装的 `pi-mcp-adapter/index.ts` 绝对路径。只读采集进程不会收到密钥文件路径或密钥。不要使用本人、通道或接单程序密钥代替来源密钥。
5. 把 `rules.json` 的来源、Agent 和规则合并进自己的规则文件，替换接单电脑、可信试点仓库路径和已安装的 `receive-run.ts` 绝对路径。在接收账号可读的私有位置另建配置，例如 `{"repo":"试点仓库绝对路径","categoryId":"分类ID","memberId":"负责人成员ID","classifierModel":"Pi模型ID","alignmentSkill":"grill-with-docs 的 SKILL.md 绝对路径","alignmentTools":"read,bash,mcp","mcpConfig":"只读 MCP 配置的绝对路径"}`；给接收服务设置 `ISSUE_TRACKER_RECEIVER_CONFIG` 和 `ISSUE_TRACKER_ADAPTER_EXTENSION`。MCP 配置只放只读工作项和蓝湖工具，接收账号需要自己的只读工作项授权，不能读取采集来源密钥。`bash` 能调用本机命令，不提供文件系统隔离；按需用系统账号或沙箱限制。先用 `agent-autoloop check` 检查设置，再用临时中台、假服务和假命令验证。

采集每次读完整工作区分页。资格取候选自身的负责人、状态和删除标记，分类取根事项；只作为协作者不会接单。优先接最细的合格子项；接父项时，事件资料列出同事负责而排除的子项，以及需在需求对齐时确认的未分配子项。已经接到的上级覆盖范围不会再自动接重叠的子项；已经接到的子项也不会让上级的剩余范围另开一单。

首次登记时资料读不到的工作项保持待定；恢复后如证实当初已合格，仍按存量处理。读取、授权或分类结果不确定时，结束这一轮并请本人恢复；无法读到的资料不会当成没有需求，不影响其他已核实的工作项。待发送工作项的负责人或范围发生变化时，该项会暂停发送；需要先在中台核对之前是否已经派发，再处理它，不能因为没收到回执就认定没有派发。中台确认来源事件后才移除本地待发送项；响应丢失时重发相同编号。若中台报告事件没有匹配规则，采集会保留该项并报错，请先检查来源和接收规则；已经记入中台但没有派发的事件需要人工处理，不能假定重发同一编号会重新路由。

## 核对待发送项

如果派单响应丢失后工作项又发生变化，采集会暂停该项，其他工作继续。先暂停采集，再在采集目录运行下面的命令，找到待核对的事件编号、发送次数和工作项编号：

```bash
env -i PATH="$PATH" node -e 'const s=JSON.parse(require("node:fs").readFileSync("issue-tracker-state.json")); for (const e of s.events) if (s.quarantined?.includes(e.id)) console.log(e.id, s.attempts?.[e.id], JSON.parse(e.detail).id)'
```

用本人的中台查看方式从头读取 `/v1/stream` 事实，核对来源 `issue-tracker`、事件 `key` 和原来的 `routed`。确认有匹配且已路由，才选 `delivered`；完整读取后确认完全没有这个来源和事件编号，才选 `unsent`。如果事实显示已记录但 `routed` 为空，或无法确认事实是否完整，不要使用下面的命令；先人工处理该事件。本人密钥只用于查看中台，不交给采集或以下命令。

```bash
env -i PATH="$PATH" node reconcile.ts 事件编号 发送次数 delivered
# 或者，在确认中台从未收到时：
env -i PATH="$PATH" node reconcile.ts 事件编号 发送次数 unsent
```

`delivered` 保留原来已派范围；`unsent` 释放原范围，下次采集仍会重新核对当前资格，才可能派发。命令与采集互斥；如果提示锁被占用，请等采集结束。若进程被强制终止留下 `.issue-tracker-lock`，先确认采集和核对命令都已停止，再手动移除这个空目录。

派单后，接收程序再次读取工作项和整棵树，检查负责人、分类、范围及树版本；核对失败时交问题卡片，回答后重新核对。确认合格才从 `origin/master` 建立独立 worktree，已有 worktree 保留改动。按锁文件恢复依赖时禁用安装脚本；首次恢复成功后，续办不重跑安装。接收程序在 cmux 的「自动」分组准备后台入口，并在接单进程里让 Pi 在该 worktree 运行一轮需求对齐；需要本人处理时交卡片并通知对应标签页，Pi 进程结束。标签页显示带相同会话、工作区、权限和互斥锁的续会命令，手动打开前会再次核对工作项。接收账号的仓库 Git 目录中保存续会资料与回执，可能含业务信息，需限制其他账号访问。

这个示例的检查只使用假服务。启用真实连接前，仍需在本人环境核对内网、授权、文档读取、分类结果、cmux 和接收规则。它不自动回写工作项、提交、推送或上线。
