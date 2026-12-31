# 五项 Agent 现场演示

请先阅读[产品定位和验收表](../../../../../docs/system-reference/agent-showcases.md)。测试会产生模型费用和真实写入，只在独占的本机合成数据环境执行。不要接生产数据库或配置对外通知。浏览器不注入令牌，不拦截模型请求。管理员发布同事、创建和分派任务走同源管理 API，审批、业务办理、查验和运行干预走页面。psql 事务只读。

## 准备一个可还原的演示租户

1. 启动 OSS、CRM 插件、BFF 和 Web。确保租户只有一条启用的 DeepSeek 云配置，使用平台密钥管理。准备五个不同的可登录成员。销售可读已转化的云栖设备线索及关联客户、联系人和商机，可创建电话活动、报价摘要和编辑报价。只读成员可读该线索和客户，无业务写权限、同事管理或运行管理权限。
2. 在独占库的装配一仓准备三种产品和库存余额。直线导轨 MGN12 的数量和可用量均为 37，安全库存 60。微型轴承 608 为 12、12、50。同步带 GT2 为 96、96、60。库存查询默认表格视图显示所有三行，取消低于阈值的隐藏过滤。将 stock-report.json 注册为已发布命名查询，保留租户参数及库存读权限。分析员可查仓库、商品、库存并导出个人文件。
3. 通过建模部署入口应用 purchase-draft.json。采购角色仅需相关元数据和命令执行、仓库、商品和库存读取、申请草稿读取和创建权限。草稿无下单动作。管理员需建模、发布、运行管理权限。
4. 在 AI 同事管理中按 sales、inventory、buyer、review 四份 JSON 建定义。数组按定义字段序列化，使用租户模型，guardrails 设置 provider 为 deepseek，toolCatalog 为 declared。库存导出还需显式允许 WRITE_CAPABLE。发布后将库存和采购限制到各自角色，复核限制到管理员。销售同事开放给当前租户以演示只读拒绝。先在隔离环境完成策略配置再开放演示入口。
5. 使用 modeling 做首次发布。它按新命名空间创建应用及限当前设计者的巡检同事。把发布的模型编码和对应同事名称写入本机配置，之后使用 register 复演。验收基线应包含一套已发布应用和角色策略。停写后用 pg_dump -Fc 保存到私有目录，并同时保管该环境的加密配置。禁止提交这些文件。

## 执行

安装 Web 依赖、Playwright Chromium、psql 和 Python openpyxl。将下列结构保存到忽略目录中，权限 0600。accounts 还需以相同结构提供 sales、viewer、inventory 和 buyer。所有 ID 使用字符串。output 是私有目录下的文件名前缀。

```json
{
  "isolatedSyntheticData": true,
  "baseURL": "http://127.0.0.1:5101",
  "database": "auraboot_1",
  "output": ".local/evidence/demo",
  "lead": "<线索 PID>",
  "account": "<关联客户 PID>",
  "opportunity": "<关联商机 PID>",
  "inspectionModel": "<发布的模型编码>",
  "inspectionColleague": "<发布时显示的完整同事名称，含命名空间后缀>",
  "accounts": {
    "admin": {"email":"<登录账号>", "password":"<本机填写>", "tenantId":"<租户 ID>", "tenantName":"Aura CRM"}
  }
}
```

从 OSS 仓库根运行。用 sales、inventory、buyer、modeling、register、viewer 或 govern 替换 all 可单跑。all 复用已发布应用。modeling 每次新增应用，单独执行。

```sh
umask 077
node web-admin/tests/e2e/agent-control-plane/showcases/live.mjs .local/run.json all
```

每轮独立浏览器上下文。核对 passed.json、截图和 inventory.xlsx。未完成步骤不会记为通过。失败时先查看业务记录和运行日志，尤其是已确认的写入，禁止盲目重试。需要回到基线时停止本槽位后端，将备份还原到新库并核对租户及线索，保留旧库，切换槽位后端到还原库并重启。现场展示不要公开配置、调试日志或完整运行标识。

## 2A · 新应用默认助手

同一私有配置使用 `native` 单独验收。先执行此场景，再执行 `all` 和 `modeling`。默认创建全新随机命名空间并从中文需求生成和部署设备借用应用。只有排查已发布应用时才指定配置项 `loanModel`，复用结果不能证明全新发布。入口使用列表页默认 AuraBot，不选择岗位、不注册 Agent。需要 Python openpyxl、psql 和本机独占的合成测试租户。

- 管理员通过业务角色接口给测试角色 `showcase_buyer` 增加该模型的读取、新建和导出权限，给 `crm_viewer` 增加读取权限。保留原有权限。专用测试租户必须独占，避免并发修改权限集合。应用、角色授权、记录和私有成果保留供复演。
- 普通成员分别登记未归还和已归还的设备，确认前后只读回查，打开记录详情并刷新列表。只读成员尝试登记必须没有可执行确认且无新增记录，再检查列表工具实际下发的状态筛选。
- 在同名应用共存时明确提及“当前应用”。确认后核对下载路径、真实行数、目标设备和反例，验证其他账号无法下载，且只读账号无 Agent 导出工具。生成前后核对租户 Agent 定义数和部署数。
- 独立执行 `modeling` 仍会按第一阶段要求创建专用巡检同事。两种模式的结果需分别记录。

### 扩展验证

下列命令与 `native` 使用相同的配置和账号。保留各轮 `passed.json`、工作簿和截图，按轮次报告失败。测试配置、身份和结果保存在私有目录。

| 名称 | 前置条件与检查 |
|---|---|
| `windows` | 配置 `loanModel` 为已发布的借用应用。一个采购成员同时使用采购同事和默认导出。分别覆盖独立登录和同一浏览器两页，核对会话、待确认轮次、取消与实际写入 |
| `exports` | 使用同一借用应用，增加不同日期与借用人的反例，按字典、人员与日期范围导出。库存账号导出已发布的《各仓库库存金额》，对仓库和余额两表独立复算，再用只读账号反查访问限制 |
| `sample` | 每次从零生成五个独立应用。按发布、默认助手确认登记与回读、只读查询、只读写入拦截分层计数。任一失败保留在 `sample.json`，整轮返回非零。不要与其他应用发布或角色授权任务并发 |
| `census` | 只读扫描当前租户已发布模型及所属插件，输出结构条件和每个缺口的 `census.json`。每次发布都会改变分母，需记录快照时间 |

样本为预先指定的单对象业务，不能外推到任意插件。盘点按模型检查列表、创建命令和详情，按插件分别统计至少一个模型满足与所有模型满足。只读报表、子表及受流程约束的模型可能有意不提供直接新建，不能据此自动增发命令或权限。

## 2B.1 可靠办理与恢复

沿用上面的运行命令，将最后一个参数换成下表的场景名。按行独立运行。在独占的合成租户先重新应用本目录最新的 purchase-draft.json。旧草稿允许没有需求总量，新命令必须提供正整数需求及申请量。为演示保留一条唯一可见的直线导轨库存，管理员是该测试数据的合法维护人。导入的旧数据若创建人为空且权限不允许修改，应改用管理员正常创建的测试行。不要放宽现场成员权限。

| 场景 | 操作及证据 |
|---|---|
| `recheck` | 管理员通过库存 API 将数量与可用量从 37 改为 52。采购端原确认不能写入，刷新后复核 8 件，再确认并打开详情。核对旧凭证重放被拒 |
| `sufficient` | 管理员将库存补至 60。核对无需补货、无成果链接且无新申请 |
| `competing` | 同一采购成员独立登录两次，同时确认同一申请主题，只有一个成果入口和一条新记录 |
| `revoke` | 管理员通过角色 API 临时撤销 showcase_buyer 的草稿创建权限，确认失败且无写入，恢复该权限 |
| `resume` | 采购端刷新，其他成员尝试读取和执行，关闭原窗口，重启 Java，重新登录，从历史进入原会话提交。数据库提交后立即关窗，再登录核对唯一回执、业务详情和重放拒绝 |
| `restartReview` | CRM 复核暂停并追加指令，只读成员恢复被拒。重启 Java 后从运行详情恢复，核对四类对象、指令、身份链及重复恢复拒绝 |

两个重启场景在配置中增加数字字段 `javaPort`（如 6403）。使用 lsof 验证监听进程。脚本打印 `Ready for controlled Java restart` 后，由环境维护者核对 PID 与所属工作树，只重启本轮 Java，在 150 秒内恢复同端口、签名配置、数据库和 Redis。脚本自身不会停服。恢复窗口以原确认有效期为准。每个场景完成后检查结果目录中的 passed.json。库存和角色在 finally 中还原，若进程被强制中断，应先通过管理页面核对并恢复初始值再继续。禁止与其他库存、角色、重启或发版测试并行。

## 2B.2A · 发布后识别关联和动作

使用上面的独占租户和同一配置，分别将 `all` 替换为 `salesGuide` 和 `repairGuide`。需要在私有环境启用含提示词的调用追踪，保留模型名、用量和页面截图，禁止公开追踪原文。不要与其他角色变更、部署、热重载或服务重启并行。

- S7 在客户列表和已转化线索详情打开默认助手，点击“了解本页”。核对销售可见的直接关联、创建动作和不可再次转化。只读成员无法仅凭合同信息不可见断定客户未签约。
- S10 由管理员在自然语言建模页按带编码、引用和字典约束的需求新建五对象维修应用。核对发布后的入口。管理员通过普通角色 API 给采购成员增加五个模型的读和创建权限，给只读成员增加除备件外的读取权限。两种身份分别打开业务页，检查助手回答和实际收到的定义。验证拒绝创建、关联记录确认、真实写入、详情、同名歧义。通过相同发布 API 加入修复动作，临时授权再收回，检查动作随权限变化，不执行修复。
- 不指定 `repairPrefix` 才能验收完整发布和版本变化。排查已发布数据时可传该值复用应用，会再建测试记录。角色基础授权、合成数据与部署保留供复演。重新开始可还原独立库。确认前后检查记录及 Agent 定义、部署数量。用 `census` 另做结构盘点，不把它当作业务成功率。

## 2B.2B.1 · 从详情页核实关联明细

沿用本机独占演示租户、DeepSeek、登录和追踪配置。先跑 `all`、`repairGuide`。取本轮部署产物 `repair.json` 的 `pluginCode` 填入私有测试配置的 `insightPrefix`，用于定位测试数据。此值只供验收脚本使用，业务助手从实际打开的详情页取起点。依次以 `salesInsight`、`repairInsight` 替换运行命令中的 `all`。

- S7 使用合成客户和已转换商机。逐行核对商机与报价编号、金额和阶段，超过二十条检查有限范围说明。销售通过真实业务命令新增一条只关联商机的电话活动，客户页面最近动态必须能看到它，核对活动日期并澄清有效跟进口径。客户关系应追问方向。预置样本的活动来源覆盖直接客户和所属商机，扩充联系人或其他关系数据时也应扩充独立复算。
- S10 采购成员通过角色允许的业务接口建立两台设备、三张工单、两种备件及三条明细。两种维修状态和领用量 7、3 应与数据库一致，另一台设备的 99 件不能混入。没有单价及人工费时不提供总费用。只读成员不能读取受限备件，检查工具返回和回答两处。
- 以实际页面 SSE、首轮及后续模型追踪用量、正常登录身份、展开前后的证据卡和只读 SQL 核对。身份及角色变动、服务重启和热更新应同本组验证错开。每次执行保留新创建的合成记录。只在隔离环境复演，保留私有证据，不提交账号与明细。

## 2B.2B.2A · 从列表筛选授权集合

沿用上面的隔离租户配置，指定可执行 CRM 建客、建商机、建活动的销售成员。管理员仅负责准备需要关闭的反例，销售账号独立登录查询。先跑 `repairGuide`，把本次 `repair.json` 的插件编码放入私有测试配置的 `insightPrefix`。该值只供测试定位已部署应用。各子命令单独执行，同一账号不要与角色变更、热更新或重启同时运行。场景会创建并保留合成数据。

- `salesSet` 建立四个带唯一前缀的客户。核对大额未关闭、金额恰好等于阈值、仅挂在商机的近期电话、已关闭大额与未关闭小额分属两单。用页面搜索、勾选和独立只读 SQL 核对匹配范围。无合同或区域依据时应说明限制。
- `repairSet` 建立二十三台设备，按列表搜索覆盖全部匹配行。最新记录在前，命中设备在第一页以外。排除另一台在已修复工单用过备件、另有维修中工单的设备。核实没有可见工单的集合和只读身份的受限关联。
- 保留每次运行的 trace、模型用量、工具参数、平台回执、截图和 passed.json。检查每个有效查询的主体数、条件、权限范围和业务名称。不能用展示行数代替全集计数。若角色不拥有相应命令或已发布时间线不完整，应先核对环境与权限，不能降级到管理员查询。

## 2B.2B.2B.1 · 跨对象聚合

在同一独占的合成租户先完成 `repairGuide`，填入本轮 `insightPrefix`。保持真实的销售、采购、只读角色策略和已启用模型。以下两个命令各自创建一批带独立前缀的数据，不复用此前的问答。

```sh
node web-admin/tests/e2e/agent-control-plane/showcases/live.mjs .local/run.json salesAggregate
node web-admin/tests/e2e/agent-control-plane/showcases/live.mjs .local/run.json repairAggregate
```

- 销售通过 CRM 命令创建五名客户及九笔人民币商机。逐客户统计笔数、合计、平均、最小、最大，严格超过五十万后按合计降序取前两名。验证两笔等额金额和恰好五十万的边界。另按客户评级重算每笔平均金额，不能直接平均各客户均值。
- 采购通过新应用业务接口创建三台设备，分别有两张、一张和零张工单。核对工单数、维修中数量、耗材行数、用量、复检次数。只读成员按不可访问的备件档案名称统计时不能返回替代口径的数字。
- 业务计算前通过独立只读事务生成 `*-oracle.json`。金额在 SQL 内保留十进制精度，均值按卡片展示约定最多保留八位小数。模型不接收复算数据。按行比较页面卡片、结构化回执及 SQL，检查顺序、总体数、预览截断、空值、计算依据和成功模型轮次。每次保留原始截图、用量和 `passed.json`，不将凭据和追踪内容提交。

## 2B.2B.2B.2A · 指标发现、报表与独立缺项

只在上述隔离合成租户执行。保留真实模型和业务角色。管理员需要报表设计发布权限。准备阶段会给销售角色添加报表查看权限，给采购角色添加本轮盲测对象的读取和创建权限，不给只读角色额外权限。运行格式为 `node web-admin/tests/e2e/agent-control-plane/showcases/live.mjs .local/run.json <场景>`，从仓库根目录执行。输出首行给出证据目录，按场景保留原始文件。

1. 运行 `repairGuide`，把新维修应用编码写入本机配置的 `insightPrefix`。运行 `publishMetric`，销售创建一笔人民币商机，管理员发布只面向销售角色的 BI 报表，销售从报表阅读页运行、封存并核对金额。把输出 `report.json` 的对象原样填到同一配置的 `report`。
2. 执行 `reportMetric`。在商机列表连续发现指标、询问未定义的销售额、明确选择原报表。核对 Agent、阅读页和独立 SQL，另用只读账号检查不能查看。执行 `withdrawMetric`，另建一次性报表，验证列表筛选冲突和撤回后的拒绝，不修改原报表。
3. 执行 `repairMetric`。用真实工单与耗材核对独立列和缺失费用。要求按缺失费用排名时不能返回替代排名。
4. 开发前冻结 `metric-blind.json` 的题目、预期值和 SHA-256。执行 `training`、`quality` 生成并发布全新命名空间，把各自的 `app.txt` 内容分别填到本机配置的 `training`、`quality`。执行 `blindTraining`、`blindQuality`。每次用独立批次，题目只发给模型，预期值只供脚本核对。保留第一次答题的成功或失败记录，修复后重跑单独报告。
5. 重跑 `salesAggregate`、`repairAggregate` 等历史场景。按每题 trace 汇总成功模型轮次、输入和输出用量。SQL 只在验收驱动端运行，不把复算行或预期结果带入聊天。性能对比使用同一模型、问法和样本分布。

## 复杂指标、授权口径与独立行业评测

复用上述隔离租户和真实账号。保存 `repairGuide` 的 `repair.json` 路径到本机配置 `repairSpec`，其应用编码写入 `insightPrefix`。先执行 `repairMetric` 验证缺价边界，再执行 `repairV2`，核验历史工单保留空值。执行 `repairPeriod` 核对每台设备的完工占比与工费环比。按日期字段选择闭开区间，使用当前自然季度边界的两侧日期。单独保留零分母、未采集费用和有工单但无完工三种情况。

`official` 使用语义模型校验与发布接口，给合成销售角色授予使用权，检查发布权限制的指标不泄漏。`fx` 用管理员在合成库创建当日 USD 至 CNY 测试汇率，销售创建混合币种商机，核对分币种合计、普通账号换算拒绝以及管理员按指定日期折算的结果。不得在真实经营租户执行。

`benchmark` 从 `business-benchmark.json` 按 `benchmarkCase`（0 至 9）选择冻结题。首次不设置 `benchmarkPrefix`，由管理员通过建模页生成独立应用。原题回归可使用输出的 `app.txt` 作为 `benchmarkPrefix`。每题同时核对独立预期、SQL 和业务页返回的每一组，不把预期或查询语句传入会话。分别记录生成、发布、授权、首问、补救与重跑。

## 从复杂指标到批量办理

沿用上文的 live.mjs 启动方式，每个场景使用独立输出目录。需要真实 PostgreSQL、Redis、CRM、销售和采购成员，以及可调用的租户模型。禁止在生产或共享租户运行，尤其是会发布应用、写业务数据、改变授权、修改模型或批量造数的场景。

1. 先执行 repairGuide、repairMetric 留存缺字段的 V1 证据。将首次发布的 repair.json 路径填入 repairSpec，使用相同的 insightPrefix 执行 repairV2。再次运行时比较发布前后的旧工单，不为历史数据填零。随后跑 repairPeriod、units、diagnosis、inspections。fx 会写测试汇率。official、multiReport、withdrawMetric 分别检查正式指标、双指标报表和撤回。reportMetric 使用 publishMetric 生成的 report.json。
2. history 在同一销售会话执行分组、下钻、回退、筛选、引用、改变业务事实和重算。核对页面、工作簿和独立 SQL，拒绝其他用户下载及过期结果。actions、batch、changedBatch 在 CRM 创建独立客户、商机和活动，核实每个回执和最终记录。recoverAction 仅用于已有失败行，AURA_FAILED_ANALYSIS 指向同一成员仍有效的分析，不能用成功行替代失败样本。
3. 先记录 business-benchmark.json 的 SHA-256，再将 benchmarkCase 从 0 到 9 逐一传入 benchmark，每次不填 benchmarkPrefix，保留首次运行，包括失败。按题号收集 oracle 的 prefix 和同回合 scope.keyword，写成私有 JSON 数组，每项形如 {"prefix":"bench_abcdef","keyword":"验算1234567"}。AURA_BENCHMARK_APPS 指向此文件。独占租户运行 compareModels，先切换到 Pro，再恢复原 Flash，分别用三个采购窗口复测同一批数据。异常中断后先检查租户默认模型。用 node benchmark-report.mjs 加复测目录和按题号排列的十个首测目录复核，不接受用复测覆盖首测。
4. scale 要求 isolatedSyntheticData 为 true，直接通过 PostgreSQL 在首个应用添加不同规模的合成明细。独立 SQL 的 EXPLAIN 时间只表示对照查询。业务处理耗时应从浏览器和模型记录单列，避免把不同测量范围混为一谈。

原始输出可能含本机合成租户标识、业务值和截图，仅保存在私有目录。不要提交账号文件、密钥、备份或会话。

## 持续关注与后台办理

沿用 live.mjs，在独占的合成 CRM 租户依次运行。使用租户启用的模型，销售和只读账号须为不同成员。管理员仅用于测试角色授权。每轮使用新的业务名称，原始截图和查询凭据只留在私有目录。

- `watch` 在客户列表提出滚动跟进检查，预览后启用。关闭发起页，验证后台发现、AI 侧栏入口、跨成员拒绝、重复委托拒绝、暂停、恢复、新增风险、排除一行和两条已确认待办。新增一条电话记录，逐一核实三种结果并撤销委托，从办理记录重开回执。
- `watchRestart` 先等恢复后的检查完成，再新增第三位客户并离开运行页，等满一轮定时发现。后台办理第一条完成时输出 `Ready for controlled Java restart` 和当前 PID。只重启本轮 Java，保留 Web、BFF、PostgreSQL 与 Redis。驱动检查监听 PID 变化、原观察账号仍有效和最终待办行数。勿并行运行其他写入或重启场景。
- `watchRevoke` 读取当前 CRM 跟进命令的声明权限，确认后通过角色权限接口临时撤权。检查后台提交被拒、下一次定时检查停下以及零新增待办。finally 恢复并核对原授权集合。撤销后重建一次性委托，核对次数归零、无下次调度以及手工复查拒绝。进程意外中断需先核对角色再继续。
- 对照组运行 `all`、`modeling`、`recheck`、`sufficient`、`revoke`、`competing`、`resume`、`restartReview`、`salesSet`、`salesAggregate`、`actions`、`batch`、`changedBatch`、`history`、`repairSet`、`repairAggregate`、`inspections`。其中 resume 和 restartReview 也需等待独立重启信号。

### S12 维修持续关注

沿用 S10 已发布的维修应用及独占合成库配置。运行 `AURA_TIMED_REPAIR=1 node web-admin/tests/e2e/agent-control-plane/showcases/live.mjs .local/run.json repairWatch`。不设置变量时使用工作台立即复查。定时模式在离开运行页面后等待一轮真实检查，不改数据库时间或等待预算。业务账号仅需已验证的工单、设备和复检读写边界，复检结果由有权编辑的管理员在表单登记。脚本包含跨成员拒绝、他设备与他故障对照、复检未决、不通过、通过、同类新工单及 SQL 防重核对。对照组为 inspections、watch、changedBatch。

## S17 到期、部分履行与复查

沿用上面的隔离库、模型、成员和登录配置。每次运行都会产生业务记录，请勿指向生产环境。以仓库根目录为工作目录。每轮首行 Evidence 后的路径为该轮输出目录。

```bash
runner=web-admin/tests/e2e/agent-control-plane/showcases
node "$runner/live.mjs" .local/run.json publishDeadline
# 将 ASSET 设为上一步输出目录
export AURA_DEADLINE_APP="$(cat "$ASSET/app.txt")"
node "$runner/live.mjs" .local/run.json deadline
node "$runner/live.mjs" .local/run.json publishBook
node "$runner/live.mjs" .local/run.json publishHire
# BOOK 和 HIRE 分别指向两个发布目录
for dir in "$BOOK" "$HIRE"; do
  AURA_VARIANT="$dir/variant.json" node "$runner/live.mjs" .local/run.json verifyVariant
done
node "$runner/live.mjs" .local/run.json watchLimit
```

保留每次生成的 spec、发布结果、首次失败及修复后证据。variant.json 供测试造数和 SQL 对照使用。模型只见业务问题和当前成员可读的工具定义。核对新增结构是否需要手设 Agent，分别记录发布、查询、持续委托、写入与解除结果。watchLimit 消耗真实命名查询额度，在专用环境单独执行。

### 两租户与两个工作进程

在多租户隔离库运行两个启用轮询的 Java 实例。两个成员会话分别用本租户配置，设置 fixture 为 deadline-only，先各自发布并验证图书应用。保存 Playwright 登录状态至私有文件。按上面的 AURA_VARIANT 分别运行 deadlineQueue，甲设置 AURA_WATCH_COUNT=9，乙设为 1。只使用未过期、成功核实且互不重复的 plans.json。运行下方命令，配置文件的 tenants 按甲乙顺序，各含字符串 id、登录状态路径 login 和计划文件路径 plans。顶层还需 baseURL、database 和每轮独立的 output 文件路径。

```bash
node "$runner/deadline-race.mjs" .local/race.json
```

脚本验证当前租户、列表隔离、拒绝跨租户停止、各条首检版本和命中，再通过原身份停止本轮委托。提交期间 Worker 可能已经开始工作，按 queued 中 revision 为零的数量报告实际积压。乙从创建到完成首检须小于 10 秒。异常退出后检查残留，避免将清理失败混入下一轮。

### 七天实跑

固定 Java 版本并在独占运行目录存放 frozen.jar 和 server.pid。使用 Python 3.11 以上和本机只读查询权限。保留 AURA_DEADLINE_APP，执行 startDeadlineSoak。首轮检查后 180 秒内启动采样，SOAK 指向该次输出目录。

```bash
node "$runner/live.mjs" .local/run.json startDeadlineSoak
python3 "$runner/observe-deadline.py" "$SOAK/soak.json" auraboot_1 .local/stack "$SOAK/samples.jsonl"
```

按本机槽位替换数据库名。采样按分钟追加。检查运行记录、业务余额、写入次数、预算、版本、进程内存和时间连续性。只有同版本覆盖 85 次检查、至少 168 小时且全程一致才输出 PASS。保持数据库和 Java 在线，禁止用后续重跑补齐缺口。登录状态、模型凭据、环境配置和证据全部保存在私有目录。

## S13 供应保障与弱提示验收

沿用上方隔离合成库和真实登录配置。管理员通过建模页面发布，普通采购成员通过授权业务命令建立样本。默认助手在列表中只收到自然语言问题。只读账号无生产订单读取权限。输出目录含授权工具记录、用量、计算依据截图和独立 SQL 预期。

```bash
runner=web-admin/tests/e2e/agent-control-plane/showcases/live.mjs
node "$runner" .local/run.json publishSupply
# SUPPLY 指向上一步 Evidence 目录
AURA_SUPPLY_APP="$(cat "$SUPPLY/app.txt")" node "$runner" .local/run.json supply
```

不向模型提供公式、内部字段、业务编号或答案。核对未来两周首个风险日、最低日末余额、短缺量、恢复安全线的补充量、关联订单。追加一条预计到货后再问同一问题。确保取消、超出区间和其他物料的流量未计入，读者接口拒绝且不出现办理卡。

另用 publishInvoice 和 publishOrder 分别生成带随机字段的应收和交付应用。将各自 Evidence 目录中的 variant.json 作为 AURA_VARIANT。图书和租赁也可用相同方法回归。首次验收、重跑、历史已曝光应用分别登记。专用配置之外不新增 Agent。

```bash
AURA_WEAK=1 AURA_VARIANT="$INVOICE/variant.json" node "$runner" .local/run.json verifyVariant
AURA_WEAK=1 AURA_VARIANT="$ORDER/variant.json" node "$runner" .local/run.json verifyVariant
AURA_WEAK=1 AURA_DEADLINE_APP="$(cat "$ASSET/app.txt")" node "$runner" .local/run.json deadline
```

S13 是只读判断。重复计算通过用户重新提问触发，尚不自动调整订单、催交或发起采购。S17 的弱提示验证仍需在授权后单独启动持续委托和确认创建任务。不要在同一数据集频繁并行登录，保留登录限流与模型实际失败记录。
