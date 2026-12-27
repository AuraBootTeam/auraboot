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
  "inspectionColleague": "设备巡检助理",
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
