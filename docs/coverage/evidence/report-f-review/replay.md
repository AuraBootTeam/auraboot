---
type: artifact
status: active
created: 2026-12-26
---

# 复测协议

对应[复审结论](README.md)。只对本机获准的合成测试库副本执行。禁止指向生产库或真实投递地址。浏览器配置、登录态、外部接收端密钥、原始业务行和追踪标识不入库。

## 环境与顺序

1. 按 [F08 环境说明](../report-f678/README.md) 准备 OSS 和 Enterprise 两套独立本机服务、Redis 与带 pg_stat_statements 的 PostgreSQL。以各自低量、历史快照建四个测试库，命名为 rpt_freview_light_oss、rpt_freview_light_enterprise、rpt_freview_history_oss、rpt_freview_history_enterprise。目录读测前后不重置全局统计。保持测试用户、环境、版本、构建、端口不变，只切换所属数据库。先跑 light，再重启本次专用栈并跑 history。第二个快照保留旧发布、旧任务和共享版本。数据库只在使用该快照时接入本机测试服务。
2. 为每个快照分别完成 Playwright auth 项目管理员登录，先 OSS 后 Enterprise。按 F08 的双版配置设置 PG_HOST=localhost、PG_DB、PLAYWRIGHT_BASE_URL、PW_ADMIN_STORAGE_STATE 和 REPORT_JOURNEY_ARTIFACT 等。每次切换均刷新登录态。不要把浏览器登录耗时并入接口负载。
3. 在 web-admin 目录执行以下命令，PROFILE 指向当前快照的私有双版 JSON，OUT 指向该次新建的受控目录。growth.mjs 使用仓库依赖，核对当前后端能力标记和制品摘要。除登录准备和程序自己产生的审计记录外，两个探针仅发读请求。

```sh
evidence=../docs/coverage/evidence/report-f-review
node "$evidence/growth.mjs" "$PROFILE" "$TIER" "$OUT"
# Run the following separately on the history stack with other report tests stopped.
node "$evidence/amplify.mjs" "$PROFILE" "$OUT"
```

4. 读测结束再运行浏览器，避免夹具创建破坏静态集合。沿用 [F01–03 回放](../report-f123/README.md) 的命令与真实 Web → BFF → Java 访问路径。下列命令在每版各自载入配置后运行。每个运行指定独立的 REPORT_JOURNEY_RUN、制品路径、PW_ARTIFACT_DIR、AURA_EVIDENCE_DIR 与 PLAYWRIGHT_JSON_OUTPUT_FILE。遇到失败另存报告，禁止用绿色子集覆盖原报告。

```sh
spec=tests/e2e/designer/report-dataset.spec.ts
grid=tests/e2e/designer/report-grid.spec.ts
journeys='AI03 map|R06 manager reconciles|IA02 reader scope|PO02 inherited|D05 D06 quick|F02 Block|E02 scoped|E03 conversion|E05 calendar|F03 concurrent|F04 |F05 |F06 |F07 |D12 detect|D14 D11|P1 C05 natural|P1 C05 cross expansion'
export REPORT_E08=1 REPORT_F08=1 REPORT_C05=1
run_report_suite() {
  output="$OUT/$REPORT_QUALITY_EDITION-$1"
  PW_ARTIFACT_DIR="$output" AURA_EVIDENCE_DIR="$output" PLAYWRIGHT_JSON_OUTPUT_FILE="$output.json" \
    pnpm exec playwright test "$2" -g "$3" --workers=1 --retries=0 --no-deps --project=chromium --reporter=line,json
}
run_report_suite business "$spec" "$journeys"
run_report_suite workbook "$grid" 'WB01 |WB03 |A03 CellGrid|A03 Block'
REPORT_F123=1 REPORT_COST_GATE=1 run_report_suite cost "$spec" 'D13 compare'
# Use a fresh REPORT_JOURNEY_RUN for this separate verification suite.
run_report_suite verify "$spec" 'AI01 match|AI03 map|E02 scoped|F02 Block|E03 conversion|F07 full'
```

## 读数口径

- 四条路径按影响筛选、普通治理、发布目录、业务目录顺序轮转。独立版本各做三轮。每轮每路径按并发 1、2、4，各档先预热一批。普通治理再测十批，其他各四批。请求在同一登录会话内并发，整批结束后开始下一批。每版每库计量 462 次、预热 84 次。丢弃预热只针对分位数，预热失败另记。此为混合读测，不替代 F01 的独立 30 批门禁。
- 从发出请求到响应解码、核对集合、释放响应计时。15 秒为读探针单次网络等待上限。状态 -1 表示请求超时，-2 表示其他异常，业务返回失败或集合异常也应判红。按最近秩计算分位数，wallP95 包含超时等待，successP95 仅计成功，两者不能互换。超过等待上限时无法由客户端恢复真实服务耗时。响应大小按解码后字节数计，不是压缩后的传输量。
- 顺序无关的 PID 或编码集合摘要用于检查同一入口反复调用是否增减，不证明行内容一致或完整授权。F01 全量游标遍历和跨用户拒绝由独立用例核对。未配置不同租户并发写入。
- 数据库证据使用对应数据库的 pg_stat_statements 语句聚合，不采集绑定值。查询身份依赖 SQL 结构，同一形状的治理首页与影响筛选会合并，不能拆给任一路径。业务数据目录还按请求关联 DispatcherServlet 入口和请求结束时间，包含预热。各分位数独立计算，禁止相减归因。
- amplify.mjs 在同一版本交替访问治理、发布、命名查询和业务数据入口四轮，观察每次前后角色计数语句调用数及累计执行时间之差。统计来自独立监控连接，后台流量仍可能混入。不要把这组观察当成逐语句追踪。
- F08 的原始证据由当前主线 check-report-journeys.mjs 逐轮重验并比对十份报告 SHA-256。它与本轮有历史积累的专项是两个证据集，不能拼成同一轮。真实模型另外执行 live 入口。
