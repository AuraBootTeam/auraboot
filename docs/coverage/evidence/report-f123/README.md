---
type: artifact
status: active
created: 2026-12-26
---

# F01–F03 报表验收

对应 [E08 后续计划](../report-e08/E08.md#后续研发与验收)。[实测明细](results.json)含每版用例、浏览器操作片段、耗时分布、报告摘要和制品摘要。使用同机两套 Chromium、Web、BFF、Java 服务，数据库按版本隔离。Enterprise 依赖提交 `53e4b68adaca7bfe607ae32f3c6b3ef888298639`，两版共用 OSS 实现。浏览器报告中的提交号指运行工作树的基线 `4b83e02ea`。复测期间补充了前端相对顺序判断、测试、校验器和生成契约，最终文件以合入的 PR 为准。两版后端制品在负载和浏览器验证期间保持一致。

**结果**  两版各通过 28 个主流程、1 个阶梯负载场景、10 个运行与权限专项，另各通过 1 个多租户专项。每版 40 项，两版共 80 个通过实例。首次重跑修正了 Excel 验算。第二轮 Enterprise 专项 10/10，OSS 9/10，默认预览渲染期间历史面板未展开。图表用例增加默认预览就绪断言后重新执行全部专项，最终均无跳过和框架重试。历史结果单独归档。多租户专项在本机独立库副本上启用自助建租户，验证同一编码只命中本租户、按外租户 PID 搜索返回空集，且运行和文件不能互读。

## F01 从全量清单到逐页查找

管理入口仍要求 report.definition.manage。GET /api/report-portal/stewards 接受 query、scope 和 cursor，返回数组。每次重建当前租户、环境、成员的查询。标题用字面包含匹配，也支持精确 PID。scope 可为空、mine、idle 或 impact。按 PID 升序，取 51 条，最多交付 50 条；有下一页时末行 next 为下一次请求的排他游标。切换条件回首页，取消过时请求。个人责任通知仍只返回读者有权访问的发布标题。

同一条 SQL 内按环境汇总最近访问与最新交接。普通查询先截取一页，再取 DSL，从非草稿版本按编码取最新记录，检查缺失、撤回和版本漂移。复用数据库版本记录，新的请求立即重查。未引入跨请求缓存或独立持久化的反向依赖表。仅筛选影响项时需要在分页前判断依赖，仍可能遍历候选 DSL。多页之间出现写入时反映最新可见范围，不保证跨请求冻结。

OSS 2,557 份、Enterprise 2,500 份。按游标遍历后与隔离库同租户的有效 PID 有序集合逐项比较。另测翻页、搜索、交接、过期决策、共享版本升级和撤回。负载测未筛选首屏，不能将时延外推到任意复杂的影响筛选或全量清单下载。

## F02 按分组核对转换结果

按有序分组键匹配，前后分别标行号。仅比较唯一且两侧都存在的组的相对次序，插入和删除不触发后续整片错位。标明首处差异、受影响行数、变更指标及两侧金额。重复键单列候选，缺少稳定身份时禁止自动配对。空值、零与高精度十进制按原始值区分。沿用服务端事务重算和版本、申请、权限、摘要验证，仅一致或纯排序变化可确认。两种布局均以普通申请人保存、送审、退回、重提，再由审核人复核发布。等额换组、重复键和精度边界由单测补充。

## F03 导出等待与分段诊断

异步任务写入成功后立即向现有工作池提交领取请求。保留租户上限、任务租约、幂等键、排队兜底和失败重试。排队从创建计到首次领取，处理从首次领取到终态，含渲染、文件保存及重试间隔。阅读器与任务历史显示这两段时间。小文件使用当前访问权限重新取件，按字节长度与 SHA-256 校验，再触发保存。下载计时不含写入用户磁盘。超过 32 MiB 或缺少浏览器摘要能力时保留原生下载，服务端仍校验文件。任务状态查询的等待不计入服务器渲染时间。

## 阶梯负载

每版每档 3 批预热和 30 批计量，1 / 2 / 4 并发，每项 210 次，共 840 次。同一会话同时发起请求，等整批结束才发下一批。导出复用 24 行、总计 300 的封存结果，计时覆盖提交、轮询、下载、摘要和工作簿内容核验。每版实际验证 231 个不同导出任务，含预热。每档另做 8 次无权访问检查。最近秩 p95，单位为毫秒。

|版本|操作|1 并发|2 并发|4 并发|E08 四并发|
|---|---|---:|---:|---:|---:|
|OSS|资产首页|324|327|359|3766|
|Enterprise|资产首页|323|333|384|3284|
|OSS|Excel 全链路|1326|1393|3126|4539|
|Enterprise|Excel 全链路|1491|1433|2820|4626|
|OSS|预览|367|341|392|557|
|Enterprise|预览|372|359|372|502|
|OSS|发布目录|592|588|547|1089|
|Enterprise|发布目录|433|544|927|920|

两版资产首页 p95 均低于 1 秒，四并发 Excel 均低于 5 秒。E08 测全量治理清单和每档 10 批导出，本轮测限量首屏和每档 30 批导出。表中差异代表业务路径等待变化。不同样本量与环境负载会影响分位数。分段统计按各档剔除预热，下载为测试客户端取件，验证包含解析工作簿。各段分位不可相加。未做真人计时、真机办公软件认证或物理打印。

## 验证与回放

- Java 运行时 19 个测试类、83 项。初次未配置数据库时跳过 20 项，设置 REPORT_RUNTIME_TEST_URL 后重跑，零跳过。前端仪表盘首页与报表设计器 617 项，验收器 22 项。接口从本地 OSS 服务重新导出，锁定工具链生成 TypeScript 类型。
- 首次额外专项每版 9/10。并发请求返回同一任务、同一摘要。测试误将 PDF 选配的累计值当作默认工作簿显示项。改为解析两张表的数字余额，逐笔断言 75、40、198、15 并独立求和 328。保留初次失败统计，整组重新运行。额外覆盖同键异格式冲突、过期、撤权、并发取消、重试、旧版本重打和订阅送达。
- 按 [基础配置](../../../e2e/evidence/report-d09-d15/README.md#自动化回放) 准备两个独立的以 `rpt_` 开头的本地测试库和登录态。切到 web-admin，设置 spec、suite、edition、REPORT_JOURNEY_ARTIFACT、REPORT_JOURNEY_RUN。每版串行执行下列命令。使用固定提交、同一制品、单 worker 且关闭重试。负载夹具会在测试租户内补齐至少 2,500 份合成资产，请勿连接生产数据库。真实问数模型和客户端认证不在此门禁内。

```bash
set -eu
export REPORT_SNAPSHOT_TEST=1 REPORT_EXPORT_TEST=1 REPORT_AGENT_STUB=1
out="$(mktemp -d)"
args=(--project=chromium --no-deps --workers=1 --retries=0 --reporter=json)
PLAYWRIGHT_JSON_OUTPUT_FILE="$out/capacity.json" REPORT_E08=1 REPORT_F123=1 REPORT_COST_GATE=1 \
  pnpm exec playwright test "$spec" "${args[@]}" --output="$out/capacity" -g 'D13 '
PLAYWRIGHT_JSON_OUTPUT_FILE="$out/main.json" REPORT_E08=1 REPORT_C05=1 \
  pnpm exec playwright test "$spec" "${args[@]}" --output="$out/main" -g "$suite"
extra='R06 manager reconciles|IA02 reader scope|PO02 inherited|P1 C05 generated chart|P1 C05 cross expansion|F02 Block|RT01 RT02|RT05 running|PO08 manage|F03 concurrent'
PLAYWRIGHT_JSON_OUTPUT_FILE="$out/extra.json" REPORT_C05=1 \
  pnpm exec playwright test "$spec" "${args[@]}" --output="$out/extra" -g "$extra"
node scripts/check-report-journeys.mjs "$edition" --f123 "$out/main.json" "$out/capacity.json" "$out/extra.json"
# Switch to a private multi-tenant copy and refresh the admin login first.
PLAYWRIGHT_JSON_OUTPUT_FILE="$out/tenant.json" REPORT_MULTITENANT_TEST=1 \
  pnpm exec playwright test "$spec" "${args[@]}" --output="$out/tenant" -g 'R06 identical report'
```

## 剩余观察

四并发排队 p95 分别为 1,568 / 1,499 毫秒，处理为 206 / 122 毫秒。下一步可评估槽位释放时主动唤醒排队任务，同时保留租户公平性和并发限制。影响筛选的候选扫描、超大文件的客户端诊断及高并发多租户混合流量仍需分别测量。
