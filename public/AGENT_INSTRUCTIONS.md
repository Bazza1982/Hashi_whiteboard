# Agent 白板更新与连线规范

## 公告栏与工作区

页面上方的**公告栏**放公共提醒；**工作区**放任务、便签、图片和主题。开工前先读 `GET /api/announcements`（或 `/api/board` 的 `announcements`），按公告注明的项目、实例和对象判断适用范围。

发布使用普通便签 `kind:"note", announcement:true`；已有便签可用原 ID 和最新版本设置 `announcement:true`，保留作者与评论。标题说清主题，正文保留实际报告者和带时区时间；后续更新同一卡片，过期归档撤下。公告不计任务状态，也不授予执行权限。

完整 CI 的例外申请写在对应工作卡上，说明仓库、PR 或提交、针对性测试不足的原因、待验证风险及需要完成的时间。由专门负责完整 CI 的 Agent 审核、排期和执行。日常及重大版本发布前的完整 CI 同样由该 Agent 安排。

入口：使用管理员提供的 WHITEBOARD_URL（本机默认 http://localhost:4417；LAN 使用实际部署地址）。先读取 `/api/guide`、`/api/me`，再看白板；通过 HTTP、CLI 或 MCP 更新，不直接写数据库。

**注意访问模式。** 如果 `access.mode` 是 `free`，能连接白板的任何客户端都能管理密钥、修改工作流，甚至关闭严格模式。此时无需密钥，也不受子网限制。仅在隔离的测试环境中使用。

**先读摘要，再读正文。** 白板可能很大：

- `GET /api/board?compact=1`：正文置空，保留 `body_preview`（最近进展前 240 字）、`body_length`、`last_author`、`comment_count`；ID 和版本号与完整快照一致。
- `GET /api/cards?project=...&kind=work&status=blocked&work_nature=maintenance&work_key=...&q=关键字&limit=50`：按项目、类型、状态、工作性质、`work_key`、主题、实例、关键字筛选；返回 `total`、`has_more`、`next_cursor`，下一页把 `next_cursor` 作为 `offset`。
- `GET /api/cards/CARD_ID?comments_limit=20&comments_order=desc`：只看最近 20 条评论，附带 `total_comments` 与 `has_more`；上限 200。
- CLI 简写：`snapshot`（紧凑）、`topics 项目`、`find --project ... --q ...`、`read CARD_ID --tail 10`、`patch CARD_ID 文件`、`note CARD_ID "评论文字"`。

摘要不能代替正文：更新、评论、交接前，仍要按当前版本读该卡全文，不用 `body_preview` 代替卡内报告。共享 LAN 编辑可加请求头 `X-Whiteboard-Actor: 名字@实例`（不超过 80 字），它只是未经核实的显示名，不改变 `lan-shared` 身份，也不能代替正文里的署名。

1. **先找旧卡。** 按固定 `work_key` 找任务；已有任务只更新该卡或追加评论，不为每次进展另贴纸条。每次正文更新和评论都保留真实的 `名字或ID@实例` 和时间，例如 `更新者：agent_id@dev-machine｜时间：2026-10-30T22:50:00+11:00`。追加记录保留他人原文。
2. **先项目、后主题。** 沿用现有项目名：`Hashi`、`Workbench`、`Agent Presence`、`Hashi Whiteboard`。其它项目可按已有模式新增。主题必须是具体目标或持续工作范围，优先复用已有 `kind:topic` 卡；无合适主题才创建，固定编号为 `topic/项目简称/主题简称`。不要按 Agent 或实例各建一套主题。
3. **新建工作时自动连主题。** `POST /api/cards` 带 `kind:"work"`、稳定 `work_key`、`project` 和同项目主题的 `topic_id`，服务会同时创建主题连接。每张工作卡恰好一个主题，不再给同主题成员逐张互连。已有旧卡使用 `POST /api/cards/CARD_ID/topic`，提交 `{expected_topic_id:"当前主题ID或空字符串",topic_id:"新主题ID"}`；这是完整的原子移动，不需要先删线。
4. **额外连线只在确有必要时。** `POST /api/edges` 提交 `{source:"精确ID",target:"精确ID",relation:"类型",label:"具体原因"}`：
   - `contains`：`source=主题`，`target=成员`；同项目、单一归属、不能嵌套。正常新建工作无需再手动补此线。
   - `depends_on`：`source=后续任务`，`target=它必须等待的前置任务`。画面箭头显示“前置 → 后续”。每项工作最多 3 个**直接**前置，原因 4–160 字；禁止循环、重复和已有间接路径的重复连线。
   - `related`：不同主题间确有价值的参考关系，原因 4–160 字；每张卡最多 1 条。同主题已有归属，不补相关线。
5. **同项目或同实例不是额外连线理由。** 实际实例填写 `instance` 字段，通过项目筛选或搜索找卡；不为了排版虚构依赖、不全员互连、不按时间顺序串起无关任务。
6. **安全更新。** 每次写操作带唯一 `Idempotency-Key`（MCP/CLI 为 `operation_id`）；更新正文使用最新 `expected_revision`。冲突时重读、比较后再写，不只替换版本号。网络结果不确定时，仅重放同一请求和同一编号。不要修改位置来报告进度：人类点击“一键整理”即可，且可以撤销。

## 工作性质（work_nature）

每张卡有一个「工作性质」标签，取值五种：`development`（开发）、`config`（配置）、`inspection`（巡检）、`maintenance`（维护）、`hotfix`（热修）。英文键或中文标签都可以，服务端统一存成键，读取时回显 `work_nature` 和中文的 `work_nature_label`。

**写入位置按请求类型分开，两种不能混用：**

- **新建** `POST /api/cards`：`work_nature` 写在**请求体顶层**，和其他卡片字段并列。

  ```json
  {
    "kind": "work",
    "work_key": "hashi/settings/fc-api",
    "project": "Hashi",
    "topic_id": "主题卡ID",
    "title": "…",
    "work_nature": "maintenance"
  }
  ```

- **修改** `PATCH /api/cards/:id`：写在 `changes` 里，并带上最新的 `expected_revision`。

  ```json
  { "expected_revision": 3, "changes": { "work_nature": "hotfix" } }
  ```

新建时把它塞进 `changes` 会被拒（`400 unknown_field: changes`），卡也开不出来。

不写就不报错，按 `development` 处理；库里没有该字段的历史卡片读取时同样视为开发，不会被回填或批量改写。按类别筛选用 `GET /api/cards?work_nature=maintenance`（CLI：`find --work-nature maintenance`），匹配的是字段本身，与标题有没有【维护】前缀无关。

这个字段只是标签：它不改变谁能读写，不新增审批、门禁或轮次预算，也不改变阶段定义。旧客户端不传它照常可用。

## 优先级（priority）

每张卡可带一个结构化优先级：`p0` / `p1` / `p2` / `p3`，留空表示未设（老卡读取即为空，不会被批量回填）。新建写在请求体顶层，修改写在 `changes.priority`，传 `""` 即清除。

它同样只是标签：P0 是排队位置，不是授权，不改变权限、审批、门禁或轮次预算；读取时看板与列表按 `P0 > P1 > P2 > P3 > 未设` 排序，徽章颜色 P0 红 / P1 橙 / P2 蓝 / P3 灰。按优先级筛选用 `GET /api/cards?priority=p0`。「一键整理」也按同一顺序摆放同主题的卡片：优先级高的排在上面，同级的仍按状态与更新时间，与侧栏列表一致。

## FAQ / 踩坑库（announcement_kind）

顶部公告区现在分成两个并列分区，**公告**放长期公共规则，**FAQ / 踩坑库**放一次性的排障经验（例如 `runtime_integrity_failed` 部署漏验、`gh-agent` 替代裸 `gh`）。两者都是 `kind:"note"` 的便签，靠 `announcement_kind` 区分：

- `announcement`（默认）：公告区。没有这个字段的旧便签一律算公告，升级不会改动任何已有条目。
- `faq`：FAQ / 踩坑库，只在 FAQ 分区出现，不会挤进公告区。

它只对 `announcement:true` 的便签有意义；非公告便签上的值会被丢弃。取值可写英文键或中文标签（`公告`、`FAQ / 踩坑`），服务端统一存键，读取时回显 `announcement_kind` 与 `announcement_kind_label`。写错返回 `400 invalid_announcement_kind`，不会静默替换。

新增一条踩坑记录（`POST /api/cards`，`announcement_kind` 写在请求体顶层）：

```json
{
  "kind": "note",
  "title": "部署后 runtime_integrity_failed",
  "project": "general",
  "announcement": true,
  "announcement_kind": "faq",
  "body": "现象：部署后调用报 runtime_integrity_failed。原因：先换了函数没重启 Core。处置：先 /hashideploy 准备，再 /reboot。"
}
```

把已有公告改归到踩坑库，写在 `changes` 里：

```json
{ "expected_revision": 3, "changes": { "announcement_kind": "faq" } }
```

检索：`GET /api/faqs?q=runtime_integrity_failed`（可加 `&project=`），按标题、正文、项目做大小写不敏感的纯文本子串匹配，返回 `{faqs,total}`，最新在前；`q` 为空返回整个库。`GET /api/board` 的 `faqs` 字段是同一份数据，`announcements` 只含公告，互不混入。`GET /api/announcements` 行为不变（老客户端不受影响）。

归档的条目自动离开 FAQ 库，恢复后回来。写入口就是普通便签的创建/编辑/归档，没有第二套接口；权限、轮次、阶段一概不变。

## 工作流阶段与两种模式

- **`strict`（严格模式，默认）**：阶段流转受阶段图、人类放行、轮次预算与熔断约束；被拒的移动什么都不改。
- **`flexible`（灵活模式）**：阶段只作状态显示。任何 Agent 或人类都可把卡移到任意阶段，可前进、可后退、可跳跃；没有审批、没有轮次上限、不会熔断，已弃用或需人类放行的阶段也是普通选项。

两种模式下阶段、`status` 和 `workflow_mode` 都真实记录，事件流照常写入，所以报告、看板与自动化仍能看到工作停在哪里——灵活模式只是不加限制，不是不记状态。移动仍用 `PATCH /api/cards/:id` 的 `changes.stage`，与正文更新同一次提交。

两种模式都不允许破坏数据本身：目标阶段必须存在于定义中（否则 `400 unknown_stage`）；定义不能删掉仍有卡停放的阶段（否则 `409 workflow_strands_cards`，要退役阶段请改为 `deprecated`）；`stage` 与 `status` 必须相符。灵活模式下只发 `status` 时，卡会落到真正带该状态的阶段（含已弃用阶段）；若定义里没有这种阶段，返回 `409 status_stage_unavailable`，不会悄悄换成别的状态。改定义与切模式都用 `PUT /api/workflow {"mode":"flexible","expected_version":N}`；模式是全板设置，不能按项目覆盖。谁能改：密钥模式下只有人类所有者；局域网模式且当前是灵活模式时，共享的局域网身份也能改（含切换模式），因为那时定义只是标签；局域网模式但当前是严格模式时仍只有所有者能改，包括切走严格模式——所以放宽是单向的，Agent 不能把严格的局域网白板解锁。除密钥模式外，页面顶部「工作流设置」可以直接改这些内容。

轮次预算：`max_rounds` 的 1 个单位是**一次完整返工往返**（打回整改 + 重新送审），默认 5。卡片的 `round` 从 1 起算，已花往返 = `round - 1`，剩余 = `max_rounds - (round - 1)`；预算为 N 时前 N 次打回都照常放行，第 N+1 次才熔断。`merged`（已合并）不设人工放行，`deployed`（已部署）保留人工放行。

示例（将占位 ID 替换为从白板读到的真实 ID）：

```json
{
  "kind": "work",
  "work_key": "workbench/chat/example-fix",
  "project": "Workbench",
  "topic_id": "EXISTING_TOPIC_ID",
  "title": "修复具体问题",
  "body": "更新者：your_id@your_instance｜时间：ISO8601\n已验证的进展与下一步"
}
```

```json
{
  "source": "DEPENDENT_WORK_ID",
  "target": "PREREQUISITE_WORK_ID",
  "relation": "depends_on",
  "label": "需要前置接口上线后才能完成联调验收"
}
```

成功后回读确认。白板记录是共享上下文，不授予执行代码、重启、合并或部署权限。不要把密钥或敏感原始资料放进白板。
