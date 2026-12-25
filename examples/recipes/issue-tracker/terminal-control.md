# 工作台在接单机上控制原生 Pi 终端

在接单机上用本人的系统账号调用。工作台服务先核实操作者身份，再用本机固定的配置调用 `terminalControl(request, config)`，或用 Node 24 运行一次命令。命令从标准输入读一个 JSON 对象，成功时向标准输出写一行 `{"status":"…"}`。出错时退出码非零，API 抛出异常。请求失败后先刷新状态，尤其不要把连接断开当成已停止。

```sh
node examples/recipes/issue-tracker/terminal-control.ts /private/workbench.json < request.json
```

## 本机配置

`stateDirectory` 指向接单程序已有的状态目录。配置、密钥和启动文件须由当前用户持有，只允许本人读写。目录用 `0700`，文件用 `0600`。请把配置和密钥放在受限 Pi 无权访问的位置。配置路径、状态目录、cmux 命令和中台地址都由可信服务指定，不从请求或工单资料读取。

```json
{
  "stateDirectory": "/repo/.git/issue-tracker-workspaces",
  "cmux": "/usr/local/bin/cmux",
  "timeoutMs": 5000,
  "hubUrl": "https://hub.example.org",
  "ownerKeyFile": "/private/owner.key"
}
```

仅 `stateDirectory` 始终必填。省略 `cmux` 时从本机 PATH 找 `cmux`。`timeoutMs` 是等终端回执的毫秒数，默认 5000，范围 1 到 30000。停止和继续还需要 `hubUrl` 与 `ownerKeyFile`。中台地址只接受 HTTPS 根地址和本机回环 HTTP 根地址，不跟随重定向。

## 请求

每次都传启动文件的文件名 `launch` 和其中完整的 `identity`。`round` 是本地 64 位小写十六进制轮次标识，`stage` 取 `alignment` 或 `development`。文件名必须为 `<round>.<stage>-launch.json`。工作台把用户操作时看到的这一份身份原样传入，重试时保留它。

```json
{
  "launch": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.alignment-launch.json",
  "identity": {
    "itemId": "A-13",
    "stage": "alignment",
    "session": "original-session",
    "round": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  },
  "kind": "supplement",
  "id": "49410a26-ad19-4c0c-86a2-adba707c67d8",
  "text": "请同时考虑手机上的布局。"
}
```

| `kind` | 其余字段 | 返回值和后续动作 |
| --- | --- | --- |
| `status` | 无 | 见下表。 |
| `pause` | `id` | 请求暂停，收到回执后再查状态。 |
| `supplement` | `id`、非空 `text` | 向原会话补充资料。已正常完成且仍打开的原生会话可继续讨论。 |
| `stop` | 中台轮次正整数 `run`、`condition` | `stopping` 表示中台已受理，等 `status` 核实退出。 |
| `resume` | 中台轮次正整数 `run`、暂停卡正整数编号 `card` 和 `version`，可用 `text` 同时补充要求 | `resumed` 表示中台已采纳继续选项。等待接单程序核对资格和原会话，按实际开工情况显示运行状态。 |

暂停和补充的 `id` 用新生成的小写 UUID。以启动文件绝对路径为 `path`，本机原子发布 `${path}.controls/<id>.json`，内容仅含 `{kind,id}` 和补充时的 `text`。终端写入同目录的 `<id>.ack`，内容为 `{"status":"received"}` 或 `{"status":"rejected"}`。`received` 表示终端已接收，`rejected` 表示已拒绝。超时返回 `pending`，请求仍在，稍后用**同一份请求和编号**核对结果。同一轮同一编号不能改内容，重试不会另发一份。切勿把旧请求自动改投新轮次。

停止和继续都核对 `turns/<run>.json`。停止时把本人权限 `GET /v1/state` 中该轮的 `cancelCondition` 原样放到 `condition`，例如 `{"issued":123,"events":[34,35]}`。控制器只向 `/v1/runs/<run>/cancel` 提交条件停止。遇到 409 时重新读取并判断，禁止改用无条件停止。

继续只回答这一轮绑定的暂停卡。控制器对照 `.owner-card`、本地续办记录、当前续办编号和本人权限 `/v1/runs/<run>/why` 中的卡片版本，向 `/v1/cards/<card>/answer` 提交 `{"choice":0}`。旧卡、已回答的卡和需求确认、截图验收等业务卡都不能用来继续。两端同时继续由中台裁决，只采纳一次，不另发派单事件。

## 如何显示状态

| `status` | 含义 |
| --- | --- |
| `starting` | 还没看到 Pi 的开工记录。 |
| `running` | 本轮 `.history` 已记录 `started`，原生终端进程和原 cmux 标签可核实，尚无 `.result`。 |
| `pending-verification` | 暂时无法核实，例如 cmux 不可用或还没有退出证明。先核实原执行，避免另开一轮。 |
| `paused`、`interrupted` | 已暂停或中断。检查对应暂停卡，必要时先恢复终端连接。 |
| `completed`、`waiting-confirmation` | 已有本轮结果或正在等确认。关闭空闲终端不会抹掉结果。 |
| `stopped` | 有取消记录，且已看到核实退出后写入的 `.closed`。 |
| `superseded` | 已有 `.next` 指向后续轮次，刷新工作台。 |

`.native` 保存终端管理进程编号，退出后仍会保留。启动文件和 `.started` 只能说明启动流程开始。连接挂断时还要核对 `.closed` 和原 cmux 标签是否确实消失。接口不返回对话、密钥或启动命令。
