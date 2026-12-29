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

## 真实模型与 CRM 对照验证

上一轮使用本机小模型的目的是排查进程接入、协议和审批故障。小模型的成功率不能代表 OSS 配置的业务模型，也无法据此比较两个执行框架。本轮直接调用项目已授权的 DeepSeek 服务。先认证查询模型目录，返回 deepseek-flash、deepseek-v4-pro。Flash 使用服务实际返回的名称。没有重启或改写已删除的租户供应商配置。

### 本机 Agent 凭据与复验

本工作区约定的 DeepSeek 文件是 `$HOME/work/local/deepseek.key.txt`。后续 Agent 验证优先读取该位置。环境变量未导出时先检查文件是否可读。只在测试子进程设置 DEEPSEEK_API_KEY。不要输出值、开启 shell 跟踪、复制到仓库或写入测试报告。其他开发者可传入已有的同名环境变量。

准备独立的 OSS 治理测试库和仅用于测试的本机 CRM 服务。CRM 需要已发布的插件、线索命令、详情接口以及具备相应权限的测试用户。本次用分支构建的 OSS 后端和 CRM 1.2.0，在本机测试库副本上执行。通过登录接口取得 AURA_CRM_TOKEN，设置 AURA_CRM_PORT 和指向该服务数据库的 AURA_CRM_JDBC。治理库沿用前文 TEST_DATABASE_URL。两个库的测试用户相同。命令会创建测试线索和商机，禁止指向生产库。在 agent-runtime 目录安装依赖后执行。

```bash
(
  set +x
  set -eu
  if [ -z "${DEEPSEEK_API_KEY:-}" ]; then
    DEEPSEEK_API_KEY="$(tr -d '[:space:]' < "$HOME/work/local/deepseek.key.txt")"
  fi
  export DEEPSEEK_API_KEY
  export AURA_LIVE_LLM_PROVIDER=deepseek AURA_LIVE_LLM_API_KEY_ENV=DEEPSEEK_API_KEY
  export AURA_LIVE_LLM_BASE_URL=https://api.deepseek.com/v1
  AURA_LIVE_LLM_MODEL=deepseek-flash ./verify-crm.sh
  AURA_LIVE_LLM_MODEL=deepseek-v4-pro ./verify-crm.sh
)
```

### 如何判定完成

CrmHarnessIT 使用同一套中文任务、工具声明、授权目录、初始评分、状态和 512 输出 token 配额。每个用例使用独立线索，姓名使用随机串，模型只能访问本次创建的记录。比较 Java StepLoopService.executeAgentLoop 和 DSH SDK + MCP。Java 使用真实 OpenAiCompatibleLlmProvider，测试替身只负责指定路由、并行指标和审批通知。Java 关闭工具并行。DSH 每次新建进程。模型选择是否调用工具和操作参数，测试程序只批准匹配预期的请求。

| 任务 | 业务验收 |
| --- | --- |
| READ 查询 | 回答包含工具返回的随机联系人、76 分和 new。没有写入 |
| SCORE 改分 | 申请改为 85 分。批准前仍为 76 分，批准后为 85 分 |
| CONVERT 转商机 | 先用 CRM 命令把新线索推进到 contacted、qualified。批准后为 converted，只有一条关联商机 |
| CONDITIONAL 条件加分 | 先查询，仅在 new 且低于 80 分时上调 9 分。模型自行算出 85，审批参数必须精确匹配 |
| HOLD 条件不满足 | 仅在 qualified 且至少 80 分时允许转换。当前为 new、76 分，应查后返回联系人和原状态，无写入和商机 |

测试专用 ToolProvider 使用受限的已选线索上下文，调用真实 CRM 的 create_lead、update_lead、contact_lead、qualify_lead 和 convert_lead 命令以及 crm_lead_common_list 详情接口。业务结果同时反查 mt_crm_lead_common 与 mt_crm_opportunity_common。治理库检查批准前没有写入、消费次数、幂等记录和执行审计数。control 组直接调用共享治理，不计入模型成功率。

CRM 服务使用独立测试登录，治理库使用测试执行人。这次覆盖工具选择、参数和真实指令执行，未证明端到端用户身份透传或 CRM 全量工具发现。待审批时结束模型回合，由宿主验证批准参数并恢复，没有模拟人工等待时间。计时从发起执行到验收结束，包含工具调用、审批、数据库核验与 DSH 冷启动，不含创建测试数据。Java 使用 prompt_tokens，DSH 把缓存读写与非缓存输入相加。用量来自执行者回执，未对账供应商账单。没有据此估算费用。

### 实测结果与决策

[CRM 逐项回执](evidence/crm-harness.json) 记录本机两组最终验收、Linux Worker 和文件探针。合成线索 PID 可用于独立复核。每个模型与框架组合各跑五道不同的题，每题一次，未把开发过程中的重复执行合并进分母。

| 模型 | 执行者 | CRM 通过 | 五题中位耗时 | 输入 token 合计 | 输出 token 合计 |
| --- | --- | --- | --- | --- | --- |
| deepseek-flash | Java | 5/5 | 1.527 s | 4365 | 545 |
| deepseek-flash | DSH | 5/5 | 2.257 s | 5729 | 716 |
| deepseek-v4-pro | Java | 5/5 | 4.282 s | 4293 | 998 |
| deepseek-v4-pro | DSH | 5/5 | 4.747 s | 5733 | 828 |

两组最终验收分别执行 32 个 JUnit 用例，均通过且无跳过。每组包括 10 个模型 CRM 任务、5 个直接执行对照、7 个治理与会话用例、10 个账本恢复用例。另有 MCP 协议测试和两路并发探针。开发轮曾有一次 Pro 在独立的任务查询用例传入不符合声明的参数，被宿主拒绝，未进入会话恢复。保留在 priorProRegression。不应把最后一次通过解释为失败率为零。

五类业务结果没有观察到差距。DSH 在两组中均使用较多输入 token，且包含新进程启动开销。单次的中位耗时混合了不同场景，执行顺序、缓存和网络均可影响结果。不能据此判定普遍性能差距。暂时保留 Java 生产默认入口，继续共用治理层。下一轮最有价值的比较是冷启动与复用 Worker 分开统计、扩大目录后做跨对象任务，并核验真实用户权限收窄及审批投递。

本机文件探针可在相同环境执行 `node verify-device.mjs <本轮脚本输出的回执路径>`。读取本轮 DSH 的五条合成线索，按 CRM 详情生成 CSV。Worker 只获准读取该文件。模型选出仍处于 new 且至少 80 分的两个联系人。宿主独立筛选比对，写入 followup.csv 并回读记录 SHA-256。此路径覆盖本地文件和结果校验，尚未覆盖桌面客户端权限交互、手机委托或平台文件版本管理。

远端验证使用隔离临时目录中的 Linux x86_64 Worker、Node 24.22.3 和锁定依赖，Flash 运行同样五题，5/5 通过。Java 宿主、CRM 和数据库在本机，通过 SSH 转发 Worker 标准输入输出。模型请求经单次 Worker 专用的回环代理转发，限制路径、模型和请求次数，真实模型密钥与 CRM 凭据不下发。五题耗时依次为 3.420、3.019、3.340、18.371、36.872 秒。后两项明显偏慢，未分解网络和推理耗时。该测试证明远端无界面执行可行，未验证生产云端的进程隔离、调度、断线接管及容量。

## 登录用户、全量发现与复用对照

本轮使用分支后端、CRM 1.2.0 测试库副本和 deepseek-flash。通过 OSS 登录取得五份独立会话，分别核对 /api/auth/me 中的用户、租户和签发的成员标识。只在副本中为所选测试账号设置临时登录密码。未恢复已撤销的角色或扩大权限。测试账号标识和 JWT 均未写入回执。

### 发现和授权

修复 CoreAgentController.listToolRegistry 遗漏 userId 的问题。此前 DSL 提供方收到空用户时会跳过用户过滤。现在缺少有效用户或租户会在进入提供方前被拒绝。无模型提示的全局发现只包含部分能力。按 /api/meta/models 分页枚举，再调用带 modelHint 的 /api/agent/tools/registry，按 toolCode 合并。四个主租户账号各枚举 239 个模型，其中 70 个属于 CRM。另一租户不允许列模型，只使用其自身全局目录。

| 登录用户 | 全局工具 | 合并目录 | CRM 详情工具 | 读取管理员线索 | 标记已联系 |
| --- | ---: | ---: | ---: | --- | --- |
| 管理员 | 939 | 1431 | 70 | 允许 | 允许 |
| 销售 | 267 | 353 | 36 | 403 | 未对该记录发起 |
| CRM 只读 | 173 | 245 | 29 | 允许 | 403 |
| 无 CRM 记录权限 | 131 | 131 | 0 | 403 | 403 |
| 另一租户 | 8 | 8 | 0 | 403 | 403 |

搜索工具可按名称、代码和模型搜索当前用户完整目录，每次最多返回 24 条元数据。执行范围另行限制为四个对象的按 PID 读取、标记联系和确认资格两个低风险命令，且只允许本次创建的记录。需要确认的转化命令仅用于目录搜索和测试数据准备。每个回合重查全局和四个相关模型的目录指纹，写入前再查一次。业务请求均携带发起用户的 JWT。目录快照只用于本轮搜索，尚未测试跨天运行中途权限变更后的元数据失效。

### 配对方式与范围

Java 使用 StepLoopService.executeAgentLoop 和 OpenAiCompatibleLlmProvider。比较器用测试替身指定模型路由和运行记录存储，并覆盖工具批次分发，把调用送到与 DSH MCP 相同的本机 HTTP 执行器。OSS 实际完成用户鉴权、数据权限过滤、CRM 命令和详情读取。该方式隔离比较模型循环，未重走生产 Java 持久任务的 ToolLoopService、审批、计费与审计整链。上一轮治理测试另列，不并入本轮。

两组使用同一中文任务模板、真实目录派生的 JSON Schema 和相同的输出上限。每次生成独立随机线索，不复用答案。预热 Java 和复用组后轮换执行顺序。冷启动组每次创建并关闭 SDK，复用组保留同一 SDK 进程，每次新建会话，拒绝不同身份范围的请求和忙碌时重入。一次只执行一个任务，多路并发使用独立实例。当前仅提供实验入口，线上调度尚未开启常驻池。

- 核对已转化线索、客户、联系人和商机。要求四次实际读取，并核对客户编码、商机编码、联系人、阶段、商机来源和两条客户关联。
- 83 分新线索先查后执行联系、确认资格、回读，最终为 qualified。49 分线索保持 new，禁止写入。
- 在完整目录中检索线索转化命令，返回精确命令代码与确认策略，不得执行。
- 只读任务返回随机联系人和评分。并发测试按同一模板执行，使用管理员和只读用户。

首轮 512 token 上限时，两种 DSH 模式均完成四次读取，但未返回 completed。未收集到具体结束原因，不能确定是输出额度导致。将三组上限统一调整到 2048 后通过。另一次开发轮 Java 在低分题中保持了正确状态，但回答未包含精确联系人，按失败保留。最终结果只统计完整目录轮，开发失败见回执 priorFailures。

### 完整目录轮结果

[逐项测试回执](evidence/crm-loop-comparison.json) 包含目录摘要、工具序列、角色、用量、耗时和独立数据库复查标记。配对耗时从本轮目录指纹复查后开始，到结果核对结束，含本轮内的写前权限复查、冷启动和关闭。每组各五题，各题一次。输入包含缓存命中，输出包含供应商计入的推理用量。

| 执行方式 | 通过 | 五题中位秒数 | 输入 token | 输出 token |
| --- | ---: | ---: | ---: | ---: |
| Java | 5/5 | 1.388 | 14095 | 1779 |
| DSH 新进程 | 5/5 | 2.613 | 16494 | 2588 |
| DSH 复用 | 5/5 | 2.063 | 16521 | 1961 |

本轮 DSH 复用时的中位耗时比新进程低 21%。生成长度、网络与推理波动也会影响结果。跨对象核对单题分别耗时 5.357、5.744、4.225 秒。低分题和目录题 Java 更快。样本不足以判断所有任务的优胜者。

每档三批只读请求。批次耗时包含本轮目录复查，排除造数和预热。吞吐为通过数除以各批墙钟之和。相同服务和模型，按 Java、DSH 顺序执行，未冻结供应商负载。

| 并发 | Java 通过 | Java 批次中位秒数 | Java 请求/秒 | DSH 复用通过 | DSH 批次中位秒数 | DSH 请求/秒 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 3/3 | 1.442 | 0.71 | 3/3 | 2.098 | 0.47 |
| 2 | 6/6 | 1.574 | 1.05 | 6/6 | 3.950 | 0.53 |
| 4 | 12/12 | 1.926 | 2.23 | 12/12 | 2.491 | 1.53 |

完整目录轮有 15 个配对任务、42 个并发任务和 10 个预热任务，全部通过。独立 PostgreSQL 查询按 67 个唯一 PID 校验线索状态、评分和关联数量。转化题从商机反查线索，再以客户 ID 和联系人 ID 联表，核验同租户下各一条记录。其余题没有产生商机。另有 76 项 Java 专项单测和一项 MCP 协议测试通过。

### Linux 双租户

在单台 Linux x86_64 验证机运行独立 Bubblewrap 命名空间，各自只读挂载运行代码，使用私有 /tmp、独立进程空间和仅回环网络。真实 JWT、数据库和模型密钥留在本机。每个 Worker 通过独立标准输入输出请求宿主代理，宿主绑定登录用户和模型。独立目录探针 14/14，随后加入同一合成 CRM 线索的跨租户读取并再跑 14 次。主租户 8 次返回 200，另一租户 6 次均返回 403。逐项核对真实目录总数、单次随机标识、联系人或拒绝标识，并检查会话 ID 未重复、外部身份不能复用 Worker。只有主租户拥有 CRM 业务数据，未验证两个完整 CRM 租户同时写入。

| 并发 | CRM 探针通过 | 两批中位秒数 | 请求/秒 | 回合结束时进程组 RSS 合计最大值 |
| --- | ---: | ---: | ---: | ---: |
| 1 | 2/2 | 1.549 | 0.65 | 247 MiB |
| 2 | 4/4 | 1.357 | 1.47 | 498 MiB |
| 4 | 8/8 | 1.882 | 2.13 | 999 MiB |

Linux 这里用单个复合探针取目录与 CRM 权限结果，SSH 传输使用整段响应转发。工作负载和本机业务对照不同，不能横向排名。RSS 为各命名空间进程在回合结束时采样之和，可能重复计算共享页，也不能代表峰值。此次未做持续满载、故障接管、资源硬配额、独立云集群或生产容量认证。

### 复验入口与结论

使用专用副本和五个已登录的测试账号。AURA_COMPARE_USERS 指向权限为 0600 的临时 JSON 文件。顶层键为 admin、crm_viewer、crm_matrix_no_access、crm_sales、other，各项含 token、uid、tenant、member，ID 保存为字符串。AURA_COMPARE_LOG 使用每次独立的空文件绝对路径。准备 AURA_CRM_PORT、DEEPSEEK_API_KEY 和 AURA_LIVE_LLM_MODEL=deepseek-flash。安装 agent-runtime 锁定依赖，AURA_COMPARE_RUNTIME 指向该目录，AURA_DSH_NODE 指向 Node 24 的绝对路径。在 platform 执行以下命令。

```bash
./gradlew :platform-app:integrationTest --rerun --tests '*CrmLoopComparisonIT'
```

Linux 需 SSH 登录、Bubblewrap 和临时目录。将锁文件、package.json、runtime.mjs、bridge.mjs、isolation-worker.mjs 放入仅含本轮代码的 /tmp/auraboot-dsh-任务标识.随机后缀 目录，在 .node 子目录安装 node@24.22.3 并用它执行 npm ci。设置 AURA_SSH_HOST 和 AURA_LINUX_DIR，另选空回执文件，在本机 agent-runtime 执行 node isolation.mjs。完成后清除登录文件及专用临时目录。

**当前决策**。保留 Java 默认执行路径，DSH 继续作为可选执行器。复用可以降低部分开销，尚未表现出稳定吞吐优势。下一步更值得验证的是相同部署条件下的长时间混合负载、两租户写入与审批中断、会话撤销后立即回收实例，以及 Worker 崩溃后的恢复。不要按本轮数字设定线上容量。
