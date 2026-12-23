---
type: system-reference
status: active
---

# 规则审计与元数据缓存

## 读取路径与决策（M01–M05）

| 入口 | 事实来源与缓存 | 保留的边界 |
| --- | --- | --- |
| 模型结构 | MetaModelServiceImpl.getModelDefinition 优先读取发布目录，数据库装配通过 MetaDefinitionCacheService | 按编码读取当前策略扩展的 findExtensionByCode 保留实时查询 |
| 模型字段 | ModelFieldBindingServiceImpl.getModelFields 使用 modelFieldBindings | 按模型 PID 读取原始字段，用户可见性、可编辑性、脱敏每次重新投影 |
| 字典 | DictVersionService.getCurrentVersion 和 DictService.findEnabledItems 复用 catalogDictData | 只接收 published 版本和 enabled 选项，按 sort_no、value 升序，保持父子值与标签 |
| 命令 | CommandMetadataCacheService 缓存定义和绑定 | CommandExecutionTransaction 在选择事务隔离级别时继续读取当前声明，不能用过期声明做授权决定 |
| 规则审计 | DecisionEvaluationServiceImpl.buildFactMetadataSnapshot 先提取事实别名。MetaModelMapper.findAuditCandidates 按租户、绑定和字段末段筛选 | 模型范围、字段授权、别名冲突处理和输出快照沿用原逻辑。虚拟模型不依赖物理绑定，保留候选。超过 512 个名称时走完整候选路径 |
| 规则设计器 | DecisionModelFieldServiceImpl.getFactCatalog 提供完整目录 | 不缓存包含用户可见字段、脱敏和权限的最终目录。仍复用平台既有权限服务与授权快照 |

审批业务原始数据、行过滤结果和权限判断不进入共享元数据缓存。当前版本的覆盖范围限定在字典版本、启用项和模型字段绑定。其他模型、命令、级联、权限等缓存保持原来的到期和驱逐策略。

## 修改、发布和回滚（M06–M09）

迁移 V20261223160000 为字典、字典项、元模型、字段和两类绑定安装行级触发器。INSERT、UPDATE、DELETE 在业务事务中更新租户版本。序列分配不重复的标记，读取时只比较标记是否相同，不能用序号间隔推断实际修改次数。事务回滚也撤销租户版本行的更新。旧事务内如果读到过未提交版本，相应缓存键也不会被后续正常请求命中。首次修改前使用 0。

V20261223223000 保留旧租户版本，滚动升级期间旧 JVM 仍会看到变更。新 JVM 在同一事务内使用 ab_metadata_scope_revision 的分组版本。先部署迁移，再切换应用。回退应用时保留两套触发器。

| 修改对象 | 同租户失效范围 |
| --- | --- |
| ab_dict_item | items 加字典 ID，只重载这一组选项 |
| ab_dict | current 加字典编码，发布后用当前版本 ID 查选项 |
| 模型、字段及两类绑定 | fields，共用一个模型字段版本，保留字典缓存 |

改名、换字典和迁移租户时同时更新新旧键。删除保留版本标记，避免命中升级前的零版本。版本表每个修改过的租户和键保留一行，历史编码或 ID 很多时要关注表大小。完整目录在一次查询中读取该租户的分组版本，普通单项查询只查目标键。嵌套读取后恢复外层作用域。无候选模型时跳过版本查询。版本和元数据都从主库读取。可重复读事务按原快照完成，后续事务读已提交版本。无需 Redis。

### 旧版本回收

每个 JVM 用 Caffeine 记录最多 10,000 个租户与分组键的最近版本，仅用于回收。读取提交后通过条件替换确认上一版本，字典按完整键移除单条，模型字段按租户和旧版本前缀清理。无事务时立即处理。不广播逐条回收。原 dictData 写入清理保留，独立的 catalogDictData 不受旧接口整区清理影响。

旧事务延迟填入的条目、回滚生成的键及观察记录淘汰后留下的键由容量和过期策略回收。catalogDictData 和 modelFieldBindings 各限 10,000 条，版本键保留 2 小时，旧接口未版本化键保留 30 分钟。权限缓存仍为 5 分钟。条数不等于字节上限。批量导入会额外更新分组版本。直接 TRUNCATE、禁用触发器和整库恢复不在正常发布路径内，恢复备份后应重启相关 JVM。

运行 `psql -X -v ON_ERROR_STOP=1 -f scripts/db/metadata-scope.test.sql` 可在隔离测试库检查跨租户移动、改名、删除与回滚。脚本使用事务内独立 schema，结束时回滚。

## 验收方法（M10）

1. 使用隔离应用库。保持管理员、审批角色、命令、审计配置和 SQL 采样阈值一致。增加无关模型及字段和字典后，各包分别记录首次提交和五次后续成功提交。按响应中的 X-SQL-Count 与同一 trace 的 Mapper 日志复核，不将登录失败记作提交。
2. 分别运行采购、合同、付款、报销门禁。另测普通员工本人及同事的申请与余额、办理权限、写回失败回滚，以及不同角色的隐藏字段。真实审批与字典发布使用独立数据。
3. 启动两个未配置缓存广播的 JVM。先在两端预热同一标签，检查未提交写入和回滚均保持原值。再直接提交标签修改，检查两端下一次读取。创建草稿时仍显示旧版本，发布后两端应显示新版本。
4. 比较完整目录首读与重复读取的 SQL 和耗时，核对模型、字段、选项数量。使用隔离 JVM 的 GC.class_histogram 比较存活堆，避免在生产高峰执行。差值包含 JIT 以外的其他堆对象，不能视为缓存独占大小。

5. 在独立库对同一测试字典连续提交 20 次标签变化。每次读取完整目录两次并核对标签、字段和选项，分别记录首读及重复读取的 SQL 数。按固定轮次采集存活堆和 DictItem、MetaFieldDTO 数量。在 finally 中仅当当前标签仍等于测试写入值时恢复原值并复读。该测试加速了版本切换，不等价于持续两小时的老化测试。
