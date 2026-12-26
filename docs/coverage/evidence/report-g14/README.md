---
type: artifact
status: active
created: 2026-12-26
---

# G01–G04 报表目录与增长验证

对应 [F 系列复审后的 M1 计划](../report-f-review/plan.md)。两版共用 OSS 实现，Enterprise 引用同一轮构建的 OSS 依赖。保留按 PID 打开报表的能力。未改动报表 DSL、发布版本或已封存结果。

## 读者和管理员的操作路径

1. 数据目录与自助探索先提取当前租户、环境内已发布的来源。只读被引用的已发布命名查询的权限列，排除外部连接器，纯模型跳过查询目录。按资源和动作在一次请求内复用判断，语义指标按需鉴权。任一来源未授权，整张卡片不可见。实际取数仍走原权限服务。
2. 分析中心调用 `GET /api/report-library/page`。默认 24 条，最大 50 条。关键词匹配发布标题或文件夹，folder 指定精确目录。section 支持 all、recent、favorite、views。period 仅保留可编辑日期区间的报表，currentOnly 检查所有来源的当前认证和到期时间。返回 items 和 next，客户端将 next 原样传给 cursor。空游标从头开始。
3. 未搜索的首页优先收藏和近期访问，最近访问按时间降序，标题与 PID 消除并列。每次请求使用可重复读事务。先按候选批次检查受众、目录权限和条件，再按可见数量与字节上限截页。被拒记录不进入游标。权限变动后重查，翻页之间不持有长事务。收藏、改名和访问时间变化可引起重排，刷新从头开始。
4. 报表先出现，看板随后补齐。点击「继续设计」才加载草稿。多页返回会重新读取已展开范围，以免已撤权内容留在客户端。大量连续翻页仍有重复读取成本。旧的全量接口供其他调用方及验收基准使用。
5. 资产治理按 PID 翻页。报表定义按租户存储，数据库触发器与写入事务同步维护去重的共享版本引用。按请求环境关联最新非草稿版本。未发布、撤回或版本不同均标记受影响。每次查询将反向索引与存储生成列对账，差异标记为 `?`，保守列入受影响，重新保存可重建。该机制覆盖实时查询，尚无独立后台修复任务。

## 发布与风险

先运行 V20261226133000、V20261226133100 两项数据库迁移，再部署后端和 Web。迁移会重写报表及发布表并持有锁，应先测量表大小、磁盘余量及维护窗口。回退应用时保留新增列、函数、触发器及索引，待没有读取依赖后单独评审清理。生成列只存静态来源和类型，用户、角色、授权、撤回与认证到期不固化。反向索引按租户读取并聚合，仍存在随引用数增长的成本。

## 复现和证据要求

使用隔离的 PostgreSQL 副本 rpt_g14_history_oss 和 rpt_g14_history_enterprise，禁止指向业务库。每版独立启动 Web、BFF、Java 和测试账户。沿用 [F 复审](../report-f-review/README.md) 的历史样本准备流程。测试仅在本机执行，无实打或外发。样本包括真实服务创建的订单、共享数据集、Block、CellGrid、历史发布和作业记录。seed.sql 增加重名目录项及缺失引用，专用于列表与影响筛选，不将复制的发布物当作可执行报表。运行与导出使用浏览器用例从头创建的业务数据。

从 web-admin 执行下列命令。配置文件以 oss、enterprise 为键，值包含 PG_HOST、PG_DB、PG_PORT、PG_USER、PG_PASSWORD、PLAYWRIGHT_BASE_URL、PW_ADMIN_STORAGE_STATE、REPORT_JOURNEY_ARTIFACT。保存在库外并限制文件权限。每次使用新证据目录，分别提供两版启动记录 oss.pids 和 enterprise.pids，第二列是本轮 Java PID。

```sh
suite=../docs/coverage/evidence/report-g14
node "$suite/check.mjs" "$profiles" "$out" small
for edition in oss enterprise; do
  psql -X -v ON_ERROR_STOP=1 "rpt_g14_history_$edition" -f "$suite/seed.sql"
done
node "$suite/check.mjs" "$profiles" "$out" large
node "$suite/check.mjs" "$profiles" "$out" audit
node "$suite/check.mjs" "$profiles" "$out" soak
node "$suite/reader.mjs" "$profiles" "$out"
node "$suite/gate.mjs" "$profiles" "$out"
```

另将 PostgreSQL 集成测试 RunLedgerPostgresTest 的 JUnit XML 放入 worker.xml。双版 Playwright 分别输出 oss-final.json 和 enterprise-final.json，运行 designer/report-dataset.spec.ts，grep 使用 `G02 bounded|D01 D02 |D12 detect|D12 transfer|D07 D08 certified|F04 fiscal period|R5 shared dataset`，单 worker，禁用重试。浏览器与功能测试可在持续采样期间执行，阶梯及逐页审计期间不得改变数据。

每版每档六条路径分别运行三轮，每轮并发 1、2、4，各预热 3 批、计量 30 批。按独立请求取最近秩 P95。浏览器另测三次预热、30 次已登录导航到首个可点击链接。每轮持续采样写收藏、回读和查影响，记录连接、队列、超过 1 秒的活动 SQL 数及定期 JVM 堆快照。瞬时采样可能漏掉两次采样间的慢查询。worker 测试关闭持有租约的实例，模拟租约到期并由另一实例接管，未模拟整台主机宕机。审计会临时改变专用目录权限和一条合成索引记录，使用 finally 恢复。原始日志只保存在本机，不能提交登录态、连接配置和业务数据。

门禁拒绝缺少版本、构建摘要不符、专项缺失、重试、重复样本、档位不全、时延超标或结果漂移。可选第三个参数仅用于独立 IPv4 阶梯对照目录，沿用同一构建的功能和持续运行证据，原始门禁仍需独立执行并保留。
