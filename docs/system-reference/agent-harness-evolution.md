---
title: OSS Agent 执行架构演进与 DSH 替代验证
type: system-reference
status: active
created: 2026-12-26
---

# OSS Agent 执行架构演进与 DSH 替代验证

## 决策过程

讨论从四个产品出发。DSH 的插件化让执行环境可组合，Claude Code 的按需技能加载适合承载岗位知识，Codex 的变更审阅适合业务批量操作，WorkBuddy 的移动委托和周期任务降低了使用门槛。对 AuraBoot 而言，能否按权限读取真实数据、预览改变、核验结果、跨天恢复，比增加一批固定角色更值得优先投入。

第一轮设想强化规划器、子任务和多 Agent 编排。随后提出反问，模型或供应商运行时吸收这些能力后，哪些投资依然有用？保留企业规则、真实执行和证据。通用意图路由、强制 JSON 计划、逐步反思和固定角色拓扑要用同任务对照验证收益。任务持久化和预先规划彼此独立。业务规定的审批和 BPM 步骤仍由平台执行。

第二轮比较了服务端 Harness 加桌面工具、桌面独立 Harness、混合部署。手机、Web 和 IM 负责委托、追问、审批、验收。每次运行只指定一个主执行者。涉及个人文件的工作优先在获得该设备授权的本地处理，持续调度和业务事件由服务端承接。设备离线时等待或重新征求用户选择，不能擅自上传文件或换设备。模型位置与执行位置独立，本地推理之外的数据传输仍须授权。

第三轮考虑保留 Java 通用循环与桌面 DSH。两套循环意味着两份模型适配、上下文策略、技能行为和恢复测试。目标改为云端、桌面共用可替换的 DSH 适配器，先通过 SDK 和 MCP 集成，暂不 fork。DSH 是候选。上游仍处开发者预览期，隔离、授权和审计必须由外部可信系统保证。

## 基线与边界

基线 c395d7ad2。平台对话入口统一经过 ConversationTurnService.runTurn / resumeTurn。普通对话走 ChatTurnRuntime。持久任务由 AgentRunService 发起，PlanService 生成计划，StepLoopService 执行，ToolLoopService 进行工具授权、审批和持久执行。既有 CLI MCP 的 read 配置含 ask_aurabot 和 dispatch_agent，不能用它充当严格只读权限，也不应让主执行者递归启动另一个通用循环。

| 归属 | 权威状态 |
| --- | --- |
| AuraBoot | 租户、发起人、数字员工、授权、业务记录、任务、审批参数及版本、执行账本、审计、成果 |
| Harness | 模型消息、上下文压缩、临时计划、子任务、会话恢复标识 |
| Worker | 工作目录、进程、设备许可、资源限制 |
| 客户端 | 交互和进度展示，不能自行签发审批或声明业务完成 |

恢复时先查业务执行事实。审批绑定原操作和参数，重新校验授权及数据版本。会话恢复失败不能重放未知结果的写操作。工具成功后还要核对实际业务结果。DSH 的一次运行许可不能代替企业审批。云端不得共享不同租户的会话目录、凭据、事件流或不受限制的宿主机。普通任务只挂载授权工具，专业计算另行隔离。

## 前两阶段验收矩阵

| 范围 | 验收条件 | 验收状态 |
| --- | --- | --- |
| 无界面与设备 | 云端无交互进程和本机目录分别产出可核对结果 | 本机无界面及授权文件已测，独立云端未测 |
| 模型与 MCP | 两个真实模型发现并执行授权工具，结果匹配业务真值 | 见下方分模型结果 |
| 事件与会话 | 观察执行事件，进程退出后恢复原会话，错误目录拒绝 | 已测，含跨目录拒绝 |
| 审批 | 中断、重启、授权复核、只执行一次，拒绝与变参不能写入 | 已测，含权限撤回和参数篡改 |
| 租户与容量 | 并行隔离，拒绝越权，记录耗时、内存、并发和任务分母 | 身份错配和双进程隔离已测，未做生产容量认证 |
| 共享治理 | 两个执行者使用同一身份、工具范围、审批、账本、业务执行、审计和成果路径 | 持久任务工具和文本成果已测，普通聊天未切换 |

仅实施候选验证与共享治理抽离。生产流量切换、删除 Java 循环、完整桌面产品和手机 UI 属后续决策。没有通过的项阻止全面替代。不得把模拟模型、进程内测试或本机无界面验证记作云端生产验收。

## 上游依据

[项目及预览状态](https://github.com/deepseek-ai/deepseek-harness) · [SDK 协议](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/README.md) · [MCP](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md) · [安全边界](https://github.com/deepseek-ai/deepseek-harness/blob/master/SAFETY.md)

## 候选执行路径与验证方式

本次针对持久任务。Java 的 StepLoopService 和候选 DshRunAdapter 共用 GovernedAgentTools。并行 Java 调用仍先汇合再按原顺序检查审批。底层 ToolLoopService 继续执行 ToolAclChecker、RuntimeAuthorizationService、AgentApprovalGateService、按效果类型选择的 DurableToolExecutionLedger、ToolProviderRegistry、ActionRecorder 和 ResultContractEmitter。外部执行增加 ToolPolicyEngine 目录及逐次调用校验。尚无等价交互的用户确认和升级要求直接拒绝，不能自动放行。普通聊天循环保持原样。

DshRunAdapter 是包内显式调用入口，没有新增 HTTP 入口、调度开关或生产路由。宿主提供经准入的目录、模型地址、工作目录和身份，按租户、任务、运行、员工、用户、成员、状态与截止时间核验数据库。Node 仅收取工具名称、说明和输入模式。一次性本机 MCP 地址只服务当前子进程，拒绝浏览器来源和目录外工具。宿主线程串行接收工具名和参数，授权上下文不从模型消息还原。超时、异常和待审会回收子进程。已批准操作按原运行和任务查回审批载荷，消费批准前重走权限和精确匹配。跨运行迁移需另行设计。

SDK 和 dsh 同版本锁定在 0.3.0-rc.4。基于 sdk-minimal 显式关闭命令终端、持久 Shell、通用文件工具和资源发现，设置只读沙箱策略，运行时额外许可默认拒绝。模型走 OpenAI Chat Completions 兼容协议。事件只转发会话、状态、类型和用量，原始模型推理不进入业务日志。宿主核对真值后通过 RunLifecycleService 和 AgentRunTerminalStore 保存 final_response 和 output_data。仅覆盖文本成果。文件版本、云端物理隔离、跨设备长连接和大规模容量不由该适配器提供。

### 复验

本机使用 Node 24.22.3、Java 21、PostgreSQL 17、Ollama 0.12.11。使用独立空库加载 platform/src/main/resources/db/snapshots/schema-current.sql，或使用已迁移的独立 OSS 测试库。数据库写入仅限自动生成的测试租户。设置 TEST_DATABASE_URL、TEST_DATABASE_USERNAME 和必要时的 TEST_DATABASE_PASSWORD。将 AURA_OLLAMA_PORT 设为本地模型服务端口，默认 11434。预先为本地服务安装对应模型。进入 agent-runtime 后执行以下命令。

```bash
npm ci
AURA_DSH_MODEL=qwen3:1.7b ./verify.sh
AURA_DSH_MODEL=llama3.2:1b ./verify.sh
```

bridge.test.mjs 用真实 MCP 客户端核对命名空间、能力地址和来源。evaluate.mjs 同时启动本机无界面与授权 CSV 两个工作目录，按独立随机编号核对调用次数、结果和事件，再验证跨目录恢复被拒。RSS 以 200 ms 周期采样 Node 测试进程树，含驱动，不含 Ollama、Java 和 PostgreSQL。该探针测量本机两路并发，不能外推线上并发上限。

DshGovernanceIT 通过真实 SDK、模型、本机 MCP、MyBatis 和 PostgreSQL 验证任务读取、审批更新、恢复和拒绝。测试专用 ToolProvider 读写真实 ab_agent_task，使用独立随机任务编号作为期望值，审批事件总线为测试替身。没有模拟模型响应。该路径没有经过客户端登录、实际 CRM 插件或审批消息投递。DurableToolExecutionRecoveryIT 独立验证恢复账本和并发抢占。集成测试未配置 Worker 时不参与常规构建，需检查实际执行数。


## 实测与裁决

[测试回执](evidence/dsh-governance.json) 按模型记录探针结果和 JUnit 用例。Java 专项回归覆盖 StepLoop、ToolLoop、AgentRunServiceSyncTest、ToolPolicy、DurableTool、Approval 共 163 项。协议测试检查两个回环地址相互隔离、未声明工具和浏览器来源被拒。文档检查使用仓库根目录的 node scripts/check-docs-governance.mjs --strict。

以下每个模型的业务分母是两个独立任务。第一项读取租户范围内的随机任务编号，断开并重新创建 SDK 进程，恢复原会话，不重复查询，最终核对成果和用量。第二项请求修改任务，Worker 退出后由授权人员批准，校验变参拒绝，重新加载获批参数，写入一次，拒绝重用。其余权限测试和账本回归不计入模型任务成功率。两项只能说明这两个场景，不能当作综合模型排名。

| 模型 | 业务任务 | 双进程探针 | 双进程墙钟 | 采样峰值 RSS |
| --- | --- | --- | --- | --- |
| Qwen3 1.7B | 2/2 | 2/2 | 12.003 s | 476272 KiB |
| Llama 3.2 1B | 0/2 | 0/2 | 4.028 s | 472544 KiB |

表中只列加固后的最后一轮。每个模型另有 5 项共享治理与拒绝路径、10 项账本恢复测试，均通过。Llama 的两个探针都上报 completed 但调用数为零，耗时不能用作成功执行的性能对比。读任务因缺少必要调用证据失败，写任务因参数不符合工具声明，在进入审批前被拒。verify.sh 对该模型返回非零。

回执中 preGuard 保留加固前的对照，Llama 当时有一次审批任务通过。另做固定五轮双进程补测，仅 1/10 通过。beforeSchema 记录加入必调工具检查后、加入参数校验前的一轮。最终版本由宿主指定必要工具，首次调用和审批恢复均校验输入模式。调用记录只能证明发生了调用，业务结果仍需宿主按任务核实。

**裁决为暂不全面替换 Java Harness。** 当前证据支持共用治理和继续试验 DSH。下一次评审需在独立云端沙箱和受管设备上，用同一组真实业务插件任务对照 Java 与 DSH，覆盖多租户并发、断线恢复、审批投递和文件成果。用实际业务成功率、越权次数、重复写入次数、延迟和资源消耗决定是否开放灰度。
