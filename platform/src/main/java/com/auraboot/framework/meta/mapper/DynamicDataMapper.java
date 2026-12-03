package com.auraboot.framework.meta.mapper;

import com.baomidou.mybatisplus.annotation.InterceptorIgnore;
import org.apache.ibatis.annotations.*;

import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 动态数据访问映射器
 * 
 * @author AuraBoot Team
 * @since 2.0.0
 */
@Mapper
public interface DynamicDataMapper {

    /** Relationship presence for the already authorized rows of the login account list. */
    @Select("""
            <script>
            SELECT pid, (employee_id IS NOT NULL) AS personnel_linked
            FROM ab_tenant_member
            WHERE tenant_id = #{tenantId} AND deleted_flag = FALSE AND pid IN
            <foreach collection="memberPids" item="pid" open="(" separator="," close=")">
              #{pid}
            </foreach>
            </script>
            """)
    List<Map<String, Object>> selectMemberPersonnelLinks(
            @Param("tenantId") Long tenantId, @Param("memberPids") Set<String> memberPids);

    /** Locks only registered relation children within the explicitly bound tenant. */
    @SelectProvider(type = DynamicSqlProvider.class, method = "selectRelationChildrenForUpdate")
    @InterceptorIgnore(tenantLine = "true")
    List<Map<String, Object>> selectRelationChildrenForUpdate(
            @Param("tableName") String tableName, @Param("parentColumn") String parentColumn,
            @Param("tenantId") Long tenantId, @Param("parentPid") String parentPid,
            @Param("softDelete") boolean softDelete);

    /** Fixed tenant-scoped lock query for current-state command intents; never accepts raw SQL. */
    @SelectProvider(type = DynamicSqlProvider.class, method = "selectTargetVersionForUpdate")
    @InterceptorIgnore(tenantLine = "true")
    List<Map<String, Object>> selectTargetVersionForUpdate(
            @Param("tableName") String tableName, @Param("primaryKeyColumn") String primaryKeyColumn,
            @Param("tenantId") Long tenantId, @Param("targetRecordPid") String targetRecordPid);


    /** Structured ownership lock; the provider always binds an explicit tenant predicate. */
    @SelectProvider(type = DynamicSqlProvider.class, method = "selectRecordWriterTargetsForUpdate")
    @InterceptorIgnore(tenantLine = "true")
    List<Map<String,Object>> selectRecordWriterTargetsForUpdate(
            @Param("tableName") String tableName, @Param("markerColumn") String markerColumn,
            @Param("markerAlias") String markerAlias, @Param("conditions") Map<String,Object> conditions);

    /** Structured junction lock; values remain bound and tenant scope cannot be omitted. */
    @SelectProvider(type = DynamicSqlProvider.class, method = "selectRelationTargetsForUpdate")
    @InterceptorIgnore(tenantLine = "true")
    List<Map<String,Object>> selectRelationTargetsForUpdate(
            @Param("tableName") String tableName, @Param("sourceColumn") String sourceColumn,
            @Param("targetColumn") String targetColumn, @Param("tenantId") Long tenantId,
            @Param("sourceIdentity") String sourceIdentity);


    /**
     * 根据SQL查询数据
     * @param sql SQL语句
     * @param params 参数映射
     * @return 查询结果
     */
    // Mutable business rows must be re-read under the database transaction isolation level.
    // A command's second read must not reuse a pre-change MyBatis session snapshot.
    @SelectProvider(type = DynamicSqlProvider.class, method = "selectByQuery")
    @Options(useCache = false, flushCache = Options.FlushCachePolicy.TRUE)
    List<Map<String, Object>> selectByQuery(@Param("sql") String sql, @Param("params") Map<String, Object> params);

    /**
     * 根据SQL统计数量
     * @param sql SQL语句
     * @param params 参数映射
     * @return 记录数量
     */
    @SelectProvider(type = DynamicSqlProvider.class, method = "countByQuery")
    Long countByQuery(@Param("sql") String sql, @Param("params") Map<String, Object> params);

    /**
     * 插入数据
     * @param tableName 表名
     * @param data 数据
     * @return 影响行数
     */
    @InsertProvider(type = DynamicSqlProvider.class, method = "insert")
    int insert(@Param("tableName") String tableName, @Param("data") Map<String, Object> data);

    /**
     * 更新数据
     * @param tableName 表名
     * @param data 更新数据
     * @param conditions 更新条件
     * @return 影响行数
     */
    @UpdateProvider(type = DynamicSqlProvider.class, method = "update")
    int update(@Param("tableName") String tableName,
               @Param("data") Map<String, Object> data,
               @Param("conditions") Map<String, Object> conditions);

    /**
     * Insert with JSONB column awareness — adds ::jsonb cast for specified columns.
     */
    @InsertProvider(type = DynamicSqlProvider.class, method = "insert")
    int insertWithJsonb(@Param("tableName") String tableName, @Param("data") Map<String, Object> data,
                        @Param("jsonbColumns") Set<String> jsonbColumns);

    /**
     * Update with JSONB column awareness — adds ::jsonb cast for specified columns.
     */
    @UpdateProvider(type = DynamicSqlProvider.class, method = "update")
    int updateWithJsonb(@Param("tableName") String tableName,
                        @Param("data") Map<String, Object> data,
                        @Param("conditions") Map<String, Object> conditions,
                        @Param("jsonbColumns") Set<String> jsonbColumns);

    /**
     * Execute a fully composed UPDATE with bound params.
     * Use only when the WHERE clause needs raw platform-generated guards
     * such as DataScope SQL fragments.
     */
    @UpdateProvider(type = DynamicSqlProvider.class, method = "updateByQuery")
    int updateByQuery(@Param("sql") String sql, @Param("params") Map<String, Object> params);

    /** Host-generated identity-CAS lock with the complete existing write predicate and explicit tenant. */
    @SelectProvider(type = DynamicSqlProvider.class, method = "selectCompareAndSetLocks")
    @InterceptorIgnore(tenantLine = "true")
    List<Map<String, Object>> selectCompareAndSetLocks(@Param("sql") String sql,
            @Param("params") Map<String, Object> params);

    /**
     * Atomic counter increment via UPDATE … RETURNING. A NEW seam: the existing
     * raw-SQL methods (selectByQuery/countByQuery/executeCustomSql) enforce
     * SELECT-only and would reject this. Bypasses the tenant interceptor because
     * the tenant predicate is built explicitly (AND tenant_id = #{tenantId}) and
     * the JSqlParser-based interceptor cannot parse RETURNING.
     *
     * <p><b>SECURITY: tenant bypass — identifiers come from the meta-model
     * whitelist (DynamicDataServiceImpl), values are bound. New callers require
     * security review.</b>
     */
    @SelectProvider(type = DynamicSqlProvider.class, method = "atomicIncrementReturning")
    @InterceptorIgnore(tenantLine = "true")
    List<Map<String, Object>> atomicIncrementReturning(
            @Param("tableName") String tableName,
            @Param("counterCol") String counterCol,
            @Param("capCol") String capCol,
            @Param("pkColumn") String pkColumn,
            @Param("softDeleteClause") String softDeleteClause,
            @Param("delta") long delta,
            @Param("recordId") String recordId,
            @Param("tenantId") long tenantId,
            @Param("currentUserId") Long currentUserId,
            @Param("versioned") boolean versioned,
            @Param("scopePredicate") String scopePredicate,
            @Param("scopeParameters") Map<String, Object> scopeParameters);

    /**
     * PostgreSQL-native bounded lease claim. Tenant isolation is explicit in both the candidate
     * SELECT and UPDATE because the CTE/RETURNING shape is outside the tenant interceptor's safe
     * parser subset. Identifiers are host-resolved metadata; values are bound parameters.
     */
    @SelectProvider(type = DynamicSqlProvider.class, method = "atomicBatchClaimReturning")
    @InterceptorIgnore(tenantLine = "true")
    List<Map<String, Object>> atomicBatchClaimReturning(
            @Param("tableName") String tableName,
            @Param("pkColumn") String pkColumn,
            @Param("exactFilters") Map<String, Object> exactFilters,
            @Param("inFilters") Map<String, List<Object>> inFilters,
            @Param("notAfterFilters") Map<String, Object> notAfterFilters,
            @Param("claimValues") Map<String, Object> claimValues,
            @Param("orderByColumns") List<String> orderByColumns,
            @Param("softDelete") boolean softDelete,
            @Param("limit") int limit,
            @Param("tenantId") long tenantId,
            @Param("currentUserId") Long currentUserId);

    /**
     * 删除数据
     * @param tableName 表名
     * @param conditions 删除条件
     * @return 影响行数
     */
    @DeleteProvider(type = DynamicSqlProvider.class, method = "delete")
    int delete(@Param("tableName") String tableName, @Param("conditions") Map<String, Object> conditions);

    /**
     * 根据SQL删除数据
     * @param sql SQL语句
     * @param params 参数映射
     * @return 影响行数
     */
    @DeleteProvider(type = DynamicSqlProvider.class, method = "deleteByQuery")
    int deleteByQuery(@Param("sql") String sql, @Param("params") Map<String, Object> params);

    /**
     * 批量插入数据
     * @param tableName 表名
     * @param dataList 数据列表
     * @return 影响行数
     */
    @InsertProvider(type = DynamicSqlProvider.class, method = "batchInsert")
    int batchInsert(@Param("tableName") String tableName, @Param("dataList") List<Map<String, Object>> dataList);

    /**
     * JSONB-aware multi-row insert — like {@link #batchInsert} but casts each JSONB host column
     * placeholder to {@code ::jsonb}. Use when any row carries a JSONB host column.
     */
    @InsertProvider(type = DynamicSqlProvider.class, method = "batchInsertWithJsonb")
    int batchInsertWithJsonb(@Param("tableName") String tableName,
                             @Param("dataList") List<Map<String, Object>> dataList,
                             @Param("jsonbColumns") Set<String> jsonbColumns);

    /**
     * Query data bypassing tenant interceptor.
     * Use ONLY when tenant isolation is already handled inside the SQL (e.g., NamedQuery fromSql with #{params.tenantId}).
     * This avoids JSqlParser failures on complex PostgreSQL-specific syntax (DATE_TRUNC, ::date, window functions)
     * and prevents double-filtering when TenantLineInterceptor can't properly handle deeply nested subqueries.
     *
     * <p><b>SECURITY: Tenant bypass — callers MUST ensure tenant isolation.</b></p>
     * <p>Authorized callers (audited 2026-03-09):</p>
     * <ul>
     *   <li>ReportTemplateServiceImpl — CUSTOM_SQL datasource; validated by SqlSafetyUtils + mandatory #{params.tenantId}</li>
     *   <li>AggregateQueryServiceImpl — NamedQuery aggregate; tenantId injected as parameter</li>
     *   <li>NamedQueryServiceImpl — NQ execution; tenantId injected at line 599, fromSql contains #{params.tenantId}</li>
     * </ul>
     * <p>Adding new callers requires security review.</p>
     */
    @SelectProvider(type = DynamicSqlProvider.class, method = "selectByQuery")
    @InterceptorIgnore(tenantLine = "true")
    List<Map<String, Object>> selectByQueryWithoutTenant(@Param("sql") String sql, @Param("params") Map<String, Object> params);

    /**
     * Count query bypassing tenant interceptor.
     * Same security model as selectByQueryWithoutTenant — tenant isolation must be in the SQL.
     */
    @SelectProvider(type = DynamicSqlProvider.class, method = "countByQuery")
    @InterceptorIgnore(tenantLine = "true")
    Long countByQueryWithoutTenant(@Param("sql") String sql, @Param("params") Map<String, Object> params);

    /**
     * 执行自定义SQL
     * @param sql SQL语句
     * @param params 参数映射
     * @return 执行结果
     */
    @SelectProvider(type = DynamicSqlProvider.class, method = "executeCustomSql")
    List<Map<String, Object>> executeCustomSql(@Param("sql") String sql, @Param("params") Map<String, Object> params);

    /**
     * 查询数据列表（兼容方法）
     * @param tableName 表名
     * @param columns 查询列
     * @param whereClause WHERE条件
     * @param orderBy 排序
     * @param limit 限制数量
     * @param offset 偏移量
     * @return 查询结果
     */
    @SelectProvider(type = DynamicSqlProvider.class, method = "queryList")
    List<Map<String, Object>> queryList(
            @Param("tableName") String tableName,
            @Param("columns") List<String> columns,
            @Param("whereClause") String whereClause,
            @Param("orderBy") String orderBy,
            @Param("limit") Integer limit,
            @Param("offset") Integer offset);

    /**
     * 根据条件字符串更新数据（兼容方法）
     * @param tableName 表名
     * @param data 更新数据
     * @param whereClause WHERE条件字符串
     * @return 影响行数
     */
    @UpdateProvider(type = DynamicSqlProvider.class, method = "updateByCondition")
    int updateByCondition(
            @Param("tableName") String tableName,
            @Param("data") Map<String, Object> data,
            @Param("whereClause") String whereClause);

    // ==================== 表结构管理 ====================

    /**
     * 创建表
     * @param createTableSql 建表SQL
     * @return 执行结果
     */
    @UpdateProvider(type = DynamicSqlProvider.class, method = "createTable")
    int createTable(@Param("createTableSql") String createTableSql);

    /**
     * 检查表是否存在（绕过租户拦截器）
     * @param tableName 表名
     * @return 表是否存在
     */
    @Select("""
        SELECT COUNT(*)
        FROM information_schema.tables
        WHERE table_schema = 'public'
        AND table_name = #{tableName}
        """)
    @InterceptorIgnore(tenantLine = "true")
    int checkTableExistsWithoutTenant(@Param("tableName") String tableName);

    /**
     * Check if a column exists in a table (bypasses tenant interceptor).
     * @param tableName table name
     * @param columnName column name
     * @return 1 if exists, 0 otherwise
     */
    @Select("""
        SELECT COUNT(*)
        FROM information_schema.columns
        WHERE table_schema = 'public'
        AND table_name = #{tableName}
        AND column_name = #{columnName}
        """)
    @InterceptorIgnore(tenantLine = "true")
    int checkColumnExists(@Param("tableName") String tableName, @Param("columnName") String columnName);

    /**
     * List physical JSONB columns for a table (bypasses tenant interceptor).
     * Used as a defensive source of truth when model metadata has drifted from
     * the actual PostgreSQL table definition.
     */
    @Select("""
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
        AND table_name = #{tableName}
        AND data_type = 'jsonb'
        """)
    @InterceptorIgnore(tenantLine = "true")
    Set<String> findJsonbColumns(@Param("tableName") String tableName);

    /**
     * 添加列到表
     * @param alterTableSql 修改表SQL
     * @return 执行结果
     */
    @UpdateProvider(type = DynamicSqlProvider.class, method = "alterTable")
    @InterceptorIgnore(tenantLine = "true")
    int alterTable(@Param("alterTableSql") String alterTableSql);
}
