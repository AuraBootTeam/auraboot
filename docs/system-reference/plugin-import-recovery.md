---
type: system-reference
status: active
created: 2026-12-26
updated: 2026-12-26
---

# 插件导入中断恢复

## 判断一次导入是否需要重试

在业务租户中使用具有 `plugin.plugin.manage` 权限的账号。保存解析返回的 `importId`。如果请求超时、宿主重启或数据库写入失败，先通过 `GET /api/plugins/import/{importId}/status` 核对原记录。

| 状态 | 操作 |
| --- | --- |
| `success` | 保留原结果。客户端丢失响应时也不要再次导入。 |
| `rolled_back`、`cancelled` | 保留终态。需要重新安装时发起新预览。 |
| `failed` | 核对错误和数据库可用性，修复容量、连接或插件内容问题后重新预览，使用新编号执行。 |
| `previewing` | 未超时且原宿主仍持有上下文时可以执行。宿主中断后，先核对有无其他请求成功，再决定是否重新预览。 |
| `parsing`、`validating`、`importing` | 先检查在途事务和宿主日志。仍然持锁的导入可以继续完成。 |

可用 `GET /api/plugins/import/history/plugin/{pluginId}` 比对同一租户同一插件的多个尝试。已有新记录成功时，旧记录过期只补记失败，不会重新执行命令。预览上下文只存在于生成它的进程内。多实例下应把同一次预览和执行送到同一实例。

## 存量记录如何处理

- 宿主启用调度时，启动一分钟后首次扫描，每轮结束一分钟后重扫。每轮按更新时间和主键顺序最多处理 100 条，覆盖所有租户，包括没有后续重试的插件。新导入取得分布式锁后也会单独检查本租户、本插件的记录。
- 过期窗口沿用环境变量 `plugin_import_lock_lease_minutes`，默认为 20 分钟。以数据库语句时间和 `updated_at` 判断，仅处理上述四种进行中状态且未写入完成时间的记录。窗口与 Redis 锁的实际过期时间相互独立。
- 执行事务先认领预览并锁住历史行。扫描使用 `FOR UPDATE SKIP LOCKED` 跳过在途行，事务回滚后可在后续轮次处理。过期记录标记为 `failed`，补写完成时间，保留已有错误信息和原始载荷。治理不会删除历史或重放业务操作。
- 数据库无法写入时，独立失败记录也可能写入失败。恢复数据库可用性后查看后续扫描日志和历史。若持续积压，检查调度器、数据库长事务和磁盘容量，避免手动批量改写状态。

以下只读查询用于核查单个租户的积压，参数为绑定变量。

```sql
SELECT status, count(*) AS records, min(updated_at) AS oldest_update
FROM ab_plugin_import_history
WHERE tenant_id = :tenant_id AND completed_at IS NULL
  AND status IN ('parsing', 'validating', 'previewing', 'importing')
GROUP BY status;
```

## 回归验证

在隔离的 PostgreSQL 和 Redis 上运行 `PluginImportTwoPhaseReferenceIntegrationTest`。覆盖独立连接持锁与回滚、跨租户访问、其他节点已处理的预览、重复提交、取消与非法预览。宿主级故障演练还应在隔离库中让执行事务暂停，结束该测试宿主，核对原事务已回滚，再重启等待过期治理。对比原编号与新编号的历史、插件行数和资源变更。
