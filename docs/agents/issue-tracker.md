# 本地 Markdown 工单

本仓库的工程技能通过 `.scratch/` 下的 Markdown 文件读写规格和工单。

- 每个功能一个目录 `.scratch/<feature-slug>/`。发布规格时写入 `spec.md`。如果已有正文，在 `spec.md` 链接正文并到原文件更新内容。
- 每个工单一个文件 `.scratch/<feature-slug>/issues/<NN>-<slug>.md`，从 `01` 开始编号。读取工单时按给定路径或编号找到对应文件。
- 用文件顶部的 `Status:` 行记录状态。已确认、可交给 Agent 实现的规格标为 `ready-for-agent`。
- 把后续讨论追加到工单底部的「讨论」小节。
