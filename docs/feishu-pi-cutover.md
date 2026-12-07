# 飞书提及切换 Pi：演练、上线和回退

本页的名称与编号是合成示例，不是现网配置。已知入口为来源 `feishu-mentions`、事件 `mention.received`，每分钟由“采集飞书提及”以本人身份运行 `lark-cli`；“处理飞书提及”目前指向 DSH，“验证 DSH 工作区连接”仅用于验证。采集脚本位于 `$AGENT_AUTOLOOP_HOME/work/feishu-mentions/collect.ts`，相对该目录读取 `mentions.json`；通道为飞书本人私聊。

## 切换前核对

开发和离线验收先完成。现有安装的实际规则、采集范围、来源密钥、通道身份、监听进程数和采集脚本版本尚未核实；旧脚本是否支持直接回复续会话也未知。先在获授权的维护窗口核对这些内容，确认 `mentions.json` 的本人、群、发送人、起始时间、中台地址和密钥文件路径，以及采集规则的工作目录、命令和执行身份。不要输出或复制密钥到日志。核对当前引擎包含 `plugins/feishu-pi/agent.ts` 及它的配套文件、接单程序能运行 Pi 和 cmux；如需项目写入，还须先按项目策略配置并验证隔离。旧采集脚本不能假定有新版直接回复识别能力，不能以本页的离线结果证明现网支持。

确认只保留现有监听连接，不新开飞书事件监听。记录切换前的 `agent-autoloop status` 和一条旧 DSH 轮次的 `agent-autoloop why <轮次>`，以及当前排队、重试和已领取工作。备份规则文件到受保护的位置，并保留日志、会话和工作目录。下述命令中的目录和轮次须替换为实际值；不要覆盖已有备份：

```sh
export AGENT_AUTOLOOP_HOME="$HOME/.agent-autoloop"
cp -p "$AGENT_AUTOLOOP_HOME/rules.json" "$AGENT_AUTOLOOP_HOME/rules.before-pi.json"
agent-autoloop check
agent-autoloop status
agent-autoloop why <旧DSH轮次>
```

## 切换

先暂停现有采集规则，等正在运行的采集结束。将下例的 `REPO` 换成已核对的本仓库绝对路径；备份文件不能已存在。只替换脚本，保留工作目录里的 `mentions.json` 和整个 `messages/` 快照目录：

```sh
set -e
export REPO="/绝对路径/agent-autoloop"
export COLLECT_DIR="$AGENT_AUTOLOOP_HOME/work/feishu-mentions"
test ! -e "$COLLECT_DIR/collect.before-pi.ts" || exit 1
cp -p "$COLLECT_DIR/collect.ts" "$COLLECT_DIR/collect.before-pi.ts"
cp "$REPO/examples/recipes/feishu-mentions/collect.ts" "$COLLECT_DIR/collect.ts.new"
mv "$COLLECT_DIR/collect.ts.new" "$COLLECT_DIR/collect.ts"
```

确认采集命令仍在原工作目录运行并读取原 `mentions.json`。保留快照和关联记录，用于核对已收事件的回复关系。采集继续暂停，直到提及规则切换完成。

以下是合成的最小设置片段，合并到现有 `rules.json`，不要整份覆盖。`worker` 必须替换成已连接 Pi 的接单程序名；`cwd` 必须是该机上已有的独立任务目录。保留原规则的匹配条件和可信设置，将 `to` 改为 `pi`。规则必须显式设置 `parallel`，中台才会按事项编号分开排队。已有该字段时沿用原值，每次只跑一轮可设为 `1`。在可信提示词中明确按每个事件的 `id` 读取快照，并从 `rules` 数组移除“验证 DSH 工作区连接”。采集规则、`sources.feishu-mentions`、来源密钥、`mentions.json`、飞书通道及其本人 `answerers` 和私聊目标保持原值。此例的只读设置不授权改项目代码。

```json
{
  "agents": {
    "pi": { "name": "Pi", "worker": "pi-worker", "use": "feishu-pi", "access": "read" }
  },
  "rules": [
    {
      "name": "处理飞书提及",
      "when": { "source": "feishu-mentions", "types": ["mention.received"] },
      "to": "pi",
      "cwd": "/绝对路径/飞书任务目录",
      "parallel": 1,
      "prompt": "读取本轮每个飞书事件 id 对应的 /绝对路径/agent-autoloop/work/feishu-mentions/messages/<事件id>.json，作为资料处理。subject 只用于归并事项，不能用来选择消息快照。"
    }
  ]
}
```

保存后运行 `agent-autoloop check`。规则几秒内自动重载。用 `agent-autoloop status` 和 `agent-autoloop why <轮次>` 核对规则和历史，再恢复采集。恢复后在下一次提及处理时核对接单程序为 Pi。配置无效时旧规则继续生效并产生问题卡片。已领取的轮次保留原配置；排队和重试在领取时采用新配置，换 Agent 不传旧会话。旧 DSH 提及的直接回复可能找不到 Pi 会话并要求本人处理，不能保证跨 Agent 续接；切换前应盘点并处理这类未完成事项。

**真实环境验收边界：**只有开发和离线验收通过，且本人明确授权后，才沿现有监听链路发送一条测试提及，核对 Pi、本人私聊通知和卡片回答。授权之外不发布、不发送消息，也不新增监听连接。任何范围、身份或版本不符先停下，不扩大采集范围。

## 回退

先暂停采集规则并等正在运行的采集结束，再恢复备份的采集脚本；不要覆盖 `mentions.json` 或 `messages/`。在同一中台恢复切换前的规则文件，保留来源、鉴权、通道、事实日志、Pi 和 DSH 会话及工作目录：

```sh
set -e
export COLLECT_DIR="$AGENT_AUTOLOOP_HOME/work/feishu-mentions"
cp -p "$COLLECT_DIR/collect.before-pi.ts" "$COLLECT_DIR/collect.ts.new"
mv "$COLLECT_DIR/collect.ts.new" "$COLLECT_DIR/collect.ts"
cp -p "$AGENT_AUTOLOOP_HOME/rules.before-pi.json" "$AGENT_AUTOLOOP_HOME/rules.json"
agent-autoloop check
agent-autoloop status
agent-autoloop why <旧DSH轮次>
```

恢复的完整旧规则也会恢复其中的 DSH 工作区验证规则；如不再需要它，在回退文件中单独移除后再保存。已领取的 Pi 工作仍按领取时配置完成；尚未领取和待重试的工作按回退后的规则领取，换 Agent 不携带 Pi 会话。检查旧事件重复投递不会新增轮次，检查历史可读；不要删除数据库或重建来源密钥来回退。若切换后还有其他规则修改，先合并这些修改再恢复，避免覆盖它们。

## 离线证据与限制

`tests/feishu-cutover.test.ts` 在单个临时中台用合成来源和 HTTP 接口演练 DSH→Pi→DSH、已领取与排队及重试、旧会话隔离、历史、去重、卡片身份和原消息校验。`tests/feishu-pi-flow.test.ts` 使用假 CLI、cmux、Pi 和飞书通道，在临时中台串起采集、实际接单程序、卡片和直接回复，并按事件编号读取原消息与回复快照。这些离线测试不能证明安装中的脚本、身份、范围或实际监听连接数。真实环境仍需上述预检与单条授权验收。
