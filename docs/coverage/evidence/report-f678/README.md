---
type: artifact
status: active
created: 2026-12-26
---

# F06–F08 升级核对、模板验算与周期回放

对应 [E08 验收表](../report-e08/E08.md)。OSS 提供通用执行与界面，两版共用同一套场景。每次运行的结果以对应批次的 result.json 为准。

## 产品操作和判定

* F06 从资产清单打开共享版本差异，先核对 1–8 组不重复的参数。无参数报表传一组空对象。确认时重新锁定草稿并在可重复读事务中重算两侧。版本、口径、权限、发布状态或结果失效时停止，保留旧绑定。操作仅更新草稿，发布仍须独立确认。
* 收件箱沿用任务键。超时、408、429 或服务端错误最多自动尝试三次，耗尽后允许并发竞争一次人工补发。409 必须同时回显相同幂等键及 accepted 回执才算接收。外部通道需按键去重，接收与人工阅读分开呈现。
* F07 在行业模板切换数据源后核对分组、笔数和总额。复用授权数据读取和两版式试算，独立归并全部授权行，预算上限 100000 行。加权与期末复用共享加工的分子、分母和日期边界，因此只能验证二次汇总，源端加工另用已知答案验证。24 笔金额 1 至 24 合计 300，以金额自身为权重得 4900/300，期末 24。另测缺值、负数及同日期并列。
* 工作簿先看逐表公式、合并、手动分页和重复表头，再应用。无法转换的公式按工作表及地址提示，不覆盖草稿。工作表级对象以 A1 为定位入口。工作簿导入、封存输出和多页打印区域分别由 F07、WB01、WB03、A03 交叉核对。没有实体打印或终端认证。

## F08 调度

从 web-admin 启动，使用专用本机测试栈和私有配置。需要 pnpm、Chromium、Python 3、unzip、Poppler、已准备模型与管理员的测试库和 pg_stat_statements。示例由定时执行器在服务就绪后串行运行，避免并发占用接收端。请按环境替换路径，保留默认登录准备和零重试设置。

```cron
15 2 * * 1 cd /srv/auraboot/web-admin && node scripts/report-cycle.mjs cycle /srv/private/replay.json /srv/private/receipts
15 2 * * 3 cd /srv/auraboot/web-admin && node scripts/report-cycle.mjs live /srv/private/inference.json /srv/private/receipts
```

配置顶层 oss 和 enterprise 两个对象，各为对应栈的字符串环境变量。沿用 E08 的 PG_HOST、PG_PORT、PG_USER、PG_PASSWORD、PG_DB、WEB_PORT、VITE_PORT、BFF_PORT、BE_PORT、PLAYWRIGHT_BASE_URL、BFF_URL、AURA_BE_BASE、PW_STORAGE_DIR 和 PW_ADMIN_STORAGE_STATE。两库名以 rpt_ 开头并互异，端口和状态目录独立。REPORT_QUALITY_EDITION 与对象名一致，REPORT_JOURNEY_ARTIFACT 为实际启动的独立 jar 绝对路径。REPORT_SNAPSHOT_TEST 和 REPORT_EXPORT_TEST 设为 1。后端和配置中的 REPORT_DELIVERY_URL 均指向 http://127.0.0.1:端口/receipts，REPORT_RECEIVER_PORT 对应该端口，轮询间隔 400 毫秒。禁止连接生产数据或外发渠道。

普通回放使用测试应答。真模型任务需要独立启动关闭模拟的两个后端，AGENT_LLM_STUB_MODE=false、REPORT_AGENT_STUB=0，由环境探活通过后设置 REPORT_MODEL_READY=1。缺条件返回 78 和 BLOCKED。B01 仍须通过有效推理计数、分析轴、排序、两版式、两个受限读者及撤回断言。环境声明不能代替推理审计。

每个批次独立目录保存原始报告、失败请求分类、浏览器证据、构建摘要、代码版本和统计。原始证据含测试环境信息，仅供受控访问。首轮每版九个业务场景、四个工作簿与输出场景、一次 D13，后两轮各一次 D13。每轮预览、目录、治理、Excel 按 1/2/4 并发分档。冷组为每档第一批请求，非重启机器，随后两批预热不计。暖组每档每并发 30 个样本，Excel 为 10 个。三轮全部通过且环境指纹相同时才能作趋势比较。任一专项失败须新开批次，禁止拼接历史结果。
