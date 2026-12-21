package com.auraboot.framework.rbac.mapper;

import com.auraboot.framework.rbac.entity.RolePermission;
import com.auraboot.framework.rbac.entity.Role;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.*;
import java.time.LocalDate;
import java.util.List;
import java.util.Set;

/**
 * RolePermission Mapper Interface (V4)
 *
 * Provides data access operations for Role-Permission bindings.
 *
 * Key Features:
 * - GRANT/DENY semantics
 * - Temporal control (effective_date, expiry_date)
 * - Priority-based conflict resolution
 * - Tenant isolation (auto-injected)
 *
 * @author AuraBoot Platform
 * @version 4.0.0
 * @since 2025-01-07
 */
@Mapper
public interface RolePermissionMapper extends BaseMapper<RolePermission> {

    @Update("""
        UPDATE ab_role_permission SET field_scope=CAST(#{scopeJson} AS jsonb), updated_at=CURRENT_TIMESTAMP, updated_by=#{actorId}
        WHERE tenant_id=#{tenantId} AND role_id=#{roleId} AND pid=#{bindingPid}
          AND deleted_flag=FALSE AND snapshot_id IS NULL
          AND source_ref IS NOT DISTINCT FROM #{expectedSourceRef,jdbcType=VARCHAR}
          AND UPPER(grant_type)='GRANT'
        """)
    int updateDirectFieldScope(@Param("tenantId") Long tenantId, @Param("roleId") Long roleId,
            @Param("bindingPid") String bindingPid, @Param("scopeJson") String scopeJson, @Param("actorId") Long actorId, @Param("expectedSourceRef") String expectedSourceRef);

    /**
     * Roles holding the tenant bootstrap "*" wildcard grant. Plugin imports register
     * permission codes after the bootstrap, and list/join consumers (sidebar menus,
     * permission matrices) resolve concrete role_permission rows only — so every newly
     * registered code must be materialized onto these roles at import time.
     */
    @Select("""
        SELECT DISTINCT r.* FROM ab_role r
          JOIN ab_role_permission rp ON rp.role_id = r.id
          JOIN ab_permission p ON p.id = rp.permission_id
         WHERE r.tenant_id = #{tenantId}
           AND p.code = '*'
           AND (r.deleted_flag = false OR r.deleted_flag IS NULL)
        """)
    List<Role> findWildcardRoles(@Param("tenantId") Long tenantId);

    /** Active bindings for one declared business permission, including its explicit wildcard owner. */
    String ACTIVE_GRANTS = """
        SELECT DISTINCT rp.id, rp.role_id, p.code AS permission_code, rp.grant_type,
               rp.data_scope_ast::text AS data_scope_ast_json, rp.field_scope::text AS field_scope_json,
               p.id AS permission_id, rp.condition_ast::text AS condition_ast_json,
               rp.conditions::text AS conditions_json, TRUE AS condition_loaded
        FROM ab_role_permission rp
        JOIN ab_permission p ON p.id=rp.permission_id
        JOIN ab_role r ON r.id=rp.role_id
        JOIN ab_user_role ur ON ur.role_id=r.id AND ur.tenant_id=rp.tenant_id
        JOIN ab_tenant_member m ON m.id=ur.member_id AND m.tenant_id=ur.tenant_id
        JOIN ab_user u ON u.id=m.user_id
        WHERE rp.tenant_id=#{tenantId} AND ur.member_id=#{memberId} AND m.user_id=#{userId}
          AND (p.code=#{permissionCode} OR p.code='*')
          AND (p.tenant_id=#{tenantId} OR p.tenant_id IS NULL) AND p.status='active' AND p.deleted_flag=FALSE
          AND (r.tenant_id=#{tenantId} OR r.tenant_id IS NULL) AND r.status='active' AND r.deleted_flag=FALSE
          AND rp.status='active' AND rp.deleted_flag=FALSE
          AND (rp.effective_date IS NULL OR rp.effective_date<=CURRENT_DATE)
          AND (rp.expiry_date IS NULL OR rp.expiry_date>=CURRENT_DATE)
          AND ur.status='active' AND ur.deleted_flag=FALSE
          AND (ur.effective_date IS NULL OR ur.effective_date<=CURRENT_DATE)
          AND (ur.expiry_date IS NULL OR ur.expiry_date>=CURRENT_DATE)
          AND m.status='active' AND m.deleted_flag=FALSE AND u.deleted_flag=FALSE
        """;

    @com.baomidou.mybatisplus.annotation.InterceptorIgnore(tenantLine = "true")
    @Select(ACTIVE_GRANTS + " AND u.is_enabled=TRUE ORDER BY rp.id")
    List<BusinessGrantRow> findBusinessGrants(@Param("tenantId") Long tenantId, @Param("userId") Long userId,
            @Param("memberId") Long memberId, @Param("permissionCode") String permissionCode);

    // Login eligibility is not execution authority. Revalidate the precise organization
    // binding and backing principal inside the same snapshot as the permission rows.
    @com.baomidou.mybatisplus.annotation.InterceptorIgnore(tenantLine = "true")
    @Select(ACTIVE_GRANTS + RoleMapper.ACTIVE_EMPLOYEE + " ORDER BY rp.id")
    List<BusinessGrantRow> findEmployeeBusinessGrants(
            @Param("tenantId") Long tenantId, @Param("userId") Long userId,
            @Param("memberId") Long memberId, @Param("permissionCode") String permissionCode,
            @Param("employeeId") long employeeId, @Param("agentCode") String agentCode);

    @lombok.Data
    class BusinessGrantRow {
        private Long id;
        private Long roleId;
        private String permissionCode;
        private String grantType;
        private String dataScopeAstJson;
        private String fieldScopeJson;
        private Long permissionId;
        private String conditionAstJson;
        private String conditionsJson;
        private Boolean conditionLoaded;
    }

    /**
     * Find all permission bindings for a role
     *
     * @param roleId Role ID
     * @return List of role permission bindings
     */
    @Select("""
        SELECT * FROM ab_role_permission
        WHERE role_id = #{roleId}
          AND deleted_flag = false
        ORDER BY priority DESC, created_at DESC
        """)
    @ResultMap("mybatis-plus_RolePermission")
    List<RolePermission> findByRole(@Param("roleId") Long roleId);

    /**
     * Find all role bindings for a permission
     *
     * @param permissionId Permission ID
     * @return List of role permission bindings
     */
    @Select("""
        SELECT * FROM ab_role_permission
        WHERE permission_id = #{permissionId}
          AND deleted_flag = false
        ORDER BY role_id, priority DESC
        """)
    @ResultMap("mybatis-plus_RolePermission")
    List<RolePermission> findByPermission(@Param("permissionId") Long permissionId);

    /**
     * Find effective bindings for a role
     *
     * Filters by effective_date and expiry_date.
     *
     * @param roleId Role ID
     * @param currentDate Current date
     * @return List of effective role permission bindings
     */
    @Select("""
        SELECT * FROM ab_role_permission
        WHERE role_id = #{roleId}
          AND deleted_flag = false
          AND status = 'active'
          AND (effective_date IS NULL OR effective_date <= #{currentDate})
          AND (expiry_date IS NULL OR expiry_date >= #{currentDate})
        ORDER BY priority DESC, created_at DESC
        """)
    @ResultMap("mybatis-plus_RolePermission")
    List<RolePermission> findEffectiveByRole(
        @Param("roleId") Long roleId,
        @Param("currentDate") LocalDate currentDate
    );

    /**
     * Find permission IDs for a role
     *
     * Returns only GRANT bindings (excludes DENY).
     *
     * @param roleId Role ID
     * @return Set of permission IDs
     */
    @Select("""
        SELECT DISTINCT rp.permission_id
        FROM ab_role_permission rp
        JOIN ab_role r ON r.id = rp.role_id
        JOIN ab_permission p ON p.id = rp.permission_id
        WHERE rp.role_id = #{roleId}
          AND (r.tenant_id = rp.tenant_id OR r.tenant_id IS NULL)
          AND (p.tenant_id = rp.tenant_id OR p.tenant_id IS NULL)
          AND r.status = 'active' AND r.deleted_flag = false
          AND p.status = 'active' AND p.deleted_flag = false
          AND rp.grant_type = 'grant'
          AND rp.deleted_flag = false
          AND rp.status = 'active'
          AND (rp.effective_date IS NULL OR rp.effective_date <= CURRENT_DATE)
          AND (rp.expiry_date IS NULL OR rp.expiry_date >= CURRENT_DATE)
        """)
    Set<Long> findPermissionIdsByRole(@Param("roleId") Long roleId);

    /** Configuration membership only: dates and status still apply in the runtime query above. */
    @Select("""
        SELECT DISTINCT rp.permission_id FROM ab_role_permission rp
        JOIN ab_role r ON r.id=rp.role_id AND r.tenant_id=rp.tenant_id
        JOIN ab_permission p ON p.id=rp.permission_id
        WHERE rp.tenant_id=#{tenantId} AND rp.role_id=#{roleId}
          AND (p.tenant_id=rp.tenant_id OR p.tenant_id IS NULL)
          AND r.deleted_flag=FALSE AND p.deleted_flag=FALSE AND p.status='active'
          AND LOWER(rp.grant_type)='grant' AND rp.deleted_flag=FALSE
        """)
    Set<Long> findConfiguredGrantIdsByRole(@Param("roleId") Long roleId, @Param("tenantId") Long tenantId);

    /** Include tombstones so authoring cannot revive a managed projection through an upsert. */
    @Select("SELECT * FROM ab_role_permission WHERE role_id=#{roleId} AND tenant_id=#{tenantId}")
    @ResultMap("mybatis-plus_RolePermission")
    List<RolePermission> findAllForCapabilityAuthoring(@Param("roleId") Long roleId, @Param("tenantId") Long tenantId);

    /**
     * Find permission IDs for multiple roles
     *
     * Used for user permission resolution.
     *
     * @param roleIds List of role IDs
     * @return Set of permission IDs
     */
    @Select("""
        <script>
        SELECT DISTINCT permission_id
        FROM ab_role_permission
        WHERE role_id IN
        <foreach collection="roleIds" item="id" open="(" separator="," close=")">
          #{id}
        </foreach>
          AND grant_type = 'grant'
          AND deleted_flag = false
          AND status = 'active'
          AND (effective_date IS NULL OR effective_date &lt;= CURRENT_DATE)
          AND (expiry_date IS NULL OR expiry_date &gt;= CURRENT_DATE)
        </script>
        """)
    Set<Long> findPermissionIdsByRoles(@Param("roleIds") List<Long> roleIds);

    /**
     * Check if role has permission (considering GRANT/DENY)
     *
     * @param roleId Role ID
     * @param permissionId Permission ID
     * @return true if granted, false if denied or not found
     */
    @Select("""
        SELECT
            CASE
                WHEN COUNT(CASE WHEN grant_type = 'deny' THEN 1 END) > 0 THEN FALSE
                WHEN COUNT(CASE WHEN grant_type = 'grant' THEN 1 END) > 0 THEN TRUE
                ELSE FALSE
            END
        FROM ab_role_permission
        WHERE role_id = #{roleId}
          AND permission_id = #{permissionId}
          AND deleted_flag = false
          AND status = 'active'
          AND (effective_date IS NULL OR effective_date <= CURRENT_DATE)
          AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
        """)
    boolean hasPermission(
        @Param("roleId") Long roleId,
        @Param("permissionId") Long permissionId
    );

    /**
     * Find DENY bindings for a role
     *
     * @param roleId Role ID
     * @return List of DENY bindings
     */
    @Select("""
        SELECT * FROM ab_role_permission
        WHERE role_id = #{roleId}
          AND grant_type = 'deny'
          AND deleted_flag = false
          AND status = 'active'
        ORDER BY priority DESC
        """)
    @ResultMap("mybatis-plus_RolePermission")
    List<RolePermission> findDenyBindings(@Param("roleId") Long roleId);

    /**
     * Find expired bindings
     *
     * @param currentDate Current date
     * @return List of expired bindings
     */
    @Select("""
        SELECT * FROM ab_role_permission
        WHERE expiry_date < #{currentDate}
          AND deleted_flag = false
          AND status = 'active'
        ORDER BY expiry_date
        """)
    @ResultMap("mybatis-plus_RolePermission")
    List<RolePermission> findExpiredBindings(@Param("currentDate") LocalDate currentDate);

    /**
     * Find binding by role and permission
     *
     * @param roleId Role ID
     * @param permissionId Permission ID
     * @return Role permission binding or null if not found
     */
    @Select("""
        SELECT * FROM ab_role_permission
        WHERE role_id = #{roleId}
          AND permission_id = #{permissionId}
          AND deleted_flag = false
        LIMIT 1
        """)
    @ResultMap("mybatis-plus_RolePermission")
    RolePermission findByRoleAndPermission(
        @Param("roleId") Long roleId,
        @Param("permissionId") Long permissionId
    );

    /**
     * Check if binding exists
     *
     * @param roleId Role ID
     * @param permissionId Permission ID
     * @param excludeId ID to exclude (for update operations)
     * @return Count (0 or 1)
     */
    @Select("""
        <script>
        SELECT COUNT(*)
        FROM ab_role_permission
        WHERE role_id = #{roleId}
          AND permission_id = #{permissionId}
          AND deleted_flag = false
        <if test="excludeId != null">
          AND id != #{excludeId}
        </if>
        </script>
        """)
    int countByBinding(
        @Param("roleId") Long roleId,
        @Param("permissionId") Long permissionId,
        @Param("excludeId") Long excludeId
    );

    /**
     * Batch insert role permission bindings
     *
     * @param bindings List of bindings to insert
     * @return Number of rows inserted
     */
    @Insert("""
        <script>
        INSERT INTO ab_role_permission (
            pid, tenant_id,  
            role_id, permission_id,
            grant_type, priority,
            effective_date, expiry_date,
            conditions, status, deleted_flag,
            created_at, updated_at, created_by, updated_by
        ) VALUES
        <foreach collection="bindings" item="binding" separator=",">
        (
            #{binding.pid}, #{binding.tenantId},
            #{binding.roleId}, #{binding.permissionId},
            #{binding.grantType}, #{binding.priority},
            #{binding.effectiveDate}, #{binding.expiryDate},
            #{binding.conditions,typeHandler=com.auraboot.framework.application.database.mybatis.JsonbObjectTypeHandler},
            #{binding.status}, #{binding.deletedFlag},
            #{binding.createdAt}, #{binding.updatedAt}, #{binding.createdBy}, #{binding.updatedBy}
        )
        </foreach>
        ON CONFLICT (tenant_id, role_id, permission_id)
        DO UPDATE SET
            grant_type = EXCLUDED.grant_type,
            priority = EXCLUDED.priority,
            effective_date = EXCLUDED.effective_date,
            expiry_date = EXCLUDED.expiry_date,
            conditions = EXCLUDED.conditions,
            status = EXCLUDED.status,
            deleted_flag = FALSE,
            updated_at = now(),
            updated_by = EXCLUDED.updated_by
        </script>
        """)
    int batchInsert(@Param("bindings") List<RolePermission> bindings);

    /**
     * Update binding status
     *
     * @param id Binding ID
     * @param status New status
     * @return Number of rows updated
     */
    @Update("""
        UPDATE ab_role_permission
        SET status = #{status},
            updated_at = now()
        WHERE id = #{id}
        """)
    int updateStatus(
        @Param("id") Long id,
        @Param("status") String status
    );

    /**
     * Delete bindings by role
     *
     * @param roleId Role ID
     * @return Number of rows deleted
     */
    @Update("""
        UPDATE ab_role_permission
        SET deleted_flag = TRUE,
            updated_at = now()
        WHERE role_id = #{roleId}
        """)
    int deleteByRole(@Param("roleId") Long roleId);

    /**
     * Delete bindings by permission
     *
     * @param permissionId Permission ID
     * @return Number of rows deleted
     */
    @Update("""
        UPDATE ab_role_permission
        SET deleted_flag = TRUE,
            updated_at = now()
        WHERE permission_id = #{permissionId}
        """)
    int deleteByPermission(@Param("permissionId") Long permissionId);

    /**
     * Soft delete binding
     *
     * @param id Binding ID
     * @return Number of rows updated
     */
    @Update("""
        UPDATE ab_role_permission
        SET deleted_flag = TRUE,
            updated_at = now()
        WHERE id = #{id}
        """)
    int softDelete(@Param("id") Long id);

    /**
     * Get binding statistics by grant type
     *
     * @return List of statistics (grant_type, count)
     */
    @Select("""
        SELECT
            grant_type,
            COUNT(*) as count
        FROM ab_role_permission
        WHERE deleted_flag = false
          AND status = 'active'
        GROUP BY grant_type
        ORDER BY grant_type
        """)
    @Results({
        @Result(property = "grantType", column = "grant_type"),
        @Result(property = "count", column = "count")
    })
    List<BindingStatistics> getStatisticsByGrantType();

    /**
     * Binding statistics DTO
     */
    class BindingStatistics {
        private String grantType;
        private Long count;

        // Getters and setters
        public String getGrantType() { return grantType; }
        public void setGrantType(String grantType) { this.grantType = grantType; }

        public Long getCount() { return count; }
        public void setCount(Long count) { this.count = count; }
    }
    
    /**
     * Find bindings by role ID with tenant context
     *
     * @param roleId Role ID
     * @param tenantId Tenant ID
      
     * @return List of role permission bindings
     */
    @Select("""
        SELECT * FROM ab_role_permission
        WHERE role_id = #{roleId}
          AND tenant_id = #{tenantId}
          AND deleted_flag = false
        ORDER BY priority DESC, created_at DESC
        """)
    @ResultMap("mybatis-plus_RolePermission")
    List<RolePermission> findByRoleId(
        @Param("roleId") Long roleId,
        @Param("tenantId") Long tenantId
             
         
    );
    
    /**
     * Count bindings by role and permission with tenant context
     *
     * @param roleId Role ID
     * @param permissionId Permission ID
     * @param tenantId Tenant ID
      
     * @return Count
     */
    @Select("""
        SELECT COUNT(*)
        FROM ab_role_permission
        WHERE role_id = #{roleId}
          AND permission_id = #{permissionId}
          AND tenant_id = #{tenantId}
          AND deleted_flag = false
        """)
    int countByRoleAndPermission(
        @Param("roleId") Long roleId,
        @Param("permissionId") Long permissionId,
        @Param("tenantId") Long tenantId
             
         
    );
    
    /**
     * Delete binding by role and permission with tenant context
     *
     * @param roleId Role ID
     * @param permissionId Permission ID
     * @param tenantId Tenant ID
      
     * @return Number of rows deleted
     */
    @Update("""
        UPDATE ab_role_permission
        SET deleted_flag = TRUE,
            updated_at = now()
        WHERE role_id = #{roleId}
          AND permission_id = #{permissionId}
          AND tenant_id = #{tenantId}
            
          
        """)
    int deleteByRoleAndPermission(
        @Param("roleId") Long roleId,
        @Param("permissionId") Long permissionId,
        @Param("tenantId") Long tenantId
             
         
    );
    
    /**
     * Delete all bindings by role ID with tenant context
     *
     * @param roleId Role ID
     * @param tenantId Tenant ID
      
     * @return Number of rows deleted
     */
    @Update("""
        UPDATE ab_role_permission
        SET deleted_flag = TRUE,
            updated_at = now()
        WHERE role_id = #{roleId}
          AND tenant_id = #{tenantId}
            
          
        """)
    int deleteByRoleId(
        @Param("roleId") Long roleId,
        @Param("tenantId") Long tenantId


    );

    /**
     * Project conditions JSONB as canonical text for tests and legacy importer boundaries.
     *
     * <p>Entity reads should prefer BaseMapper / methods annotated with
     * {@code mybatis-plus_RolePermission} so JSONB type handlers stay in the main path.
     */
    @Select("SELECT conditions::text FROM ab_role_permission WHERE id = #{id} AND deleted_flag = false")
    String getConditionsById(@Param("id") Long id);

    /**
     * Explicit JSON text update for legacy import fixtures that already hold serialized JSON.
     *
     * <p>Normal business code should prefer setting {@link RolePermission#getConditions()} and
     * calling {@link #updateById(RolePermission)}, which uses the entity JSONB type handler.
     */
    @Update("UPDATE ab_role_permission SET conditions = #{json}::jsonb, updated_at = NOW() WHERE id = #{id}")
    void updateConditionsById(@Param("id") Long id, @Param("json") String json);

    /**
     * Batch fetch conditions for all permissions of a role.
     * Returns permission_id and conditions as canonical JSON text for legacy callers.
     */
    @Select("""
        SELECT permission_id, conditions::text as conditions_json
        FROM ab_role_permission
        WHERE role_id = #{roleId}
          AND deleted_flag = false
          AND conditions IS NOT NULL
          AND conditions::text != 'null'
        """)
    @Results({
        @Result(property = "permissionId", column = "permission_id"),
        @Result(property = "conditionsJson", column = "conditions_json")
    })
    List<RolePermissionConditionsRow> findConditionsByRoleId(@Param("roleId") Long roleId);

    /**
     * Simple row type for batch conditions query.
     */
    class RolePermissionConditionsRow {
        private Long permissionId;
        private String conditionsJson;

        public Long getPermissionId() { return permissionId; }
        public void setPermissionId(Long permissionId) { this.permissionId = permissionId; }
        public String getConditionsJson() { return conditionsJson; }
        public void setConditionsJson(String conditionsJson) { this.conditionsJson = conditionsJson; }
    }

    /**
     * Permission Governance S1 (Plan B): load the materialized {@code condition_ast} of every
     * active GRANT binding for a member's roles on a single permission.
     *
     * <p>Returns the binding id, its {@code condition_ast}, and legacy/config {@code conditions}
     * as canonical JSON text. The hot path parses these into immutable rule DTOs; entity reads
     * remain backed by {@code mybatis-plus_RolePermission}.
     * A row with a NULL {@code condition_ast} and no rule-center binding in {@code conditions}
     * represents an unconditional grant; it is still returned so the evaluator can short-circuit
     * to ALLOW. DENY bindings are excluded — DENY semantics are resolved by the upstream RBAC
     * step, not by this guard layer.
     *
     * @param roleIds      the member's role ids
     * @param permissionId target permission id
     * @return one row per active grant binding (condition_ast may be null)
     */
    @Select("""
        <script>
        SELECT id,
               condition_ast::text AS condition_ast_json,
               conditions::text AS conditions_json
        FROM ab_role_permission
        WHERE permission_id = #{permissionId}
          AND grant_type = 'grant'
          AND deleted_flag = false
          AND status = 'active'
          AND role_id IN
        <foreach collection="roleIds" item="id" open="(" separator="," close=")">
          #{id}
        </foreach>
          AND (effective_date IS NULL OR effective_date &lt;= CURRENT_DATE)
          AND (expiry_date IS NULL OR expiry_date &gt;= CURRENT_DATE)
        </script>
        """)
    @Results({
        @Result(property = "id", column = "id"),
        @Result(property = "conditionAstJson", column = "condition_ast_json"),
        @Result(property = "conditionsJson", column = "conditions_json")
    })
    List<RolePermissionConditionAstRow> findConditionAstGrants(
        @Param("roleIds") List<Long> roleIds,
        @Param("permissionId") Long permissionId
    );

    /**
     * Row type for the condition-AST guard query.
     */
    class RolePermissionConditionAstRow {
        private Long id;
        private String conditionAstJson;
        private String conditionsJson;

        public Long getId() { return id; }
        public void setId(Long id) { this.id = id; }
        public String getConditionAstJson() { return conditionAstJson; }
        public void setConditionAstJson(String conditionAstJson) { this.conditionAstJson = conditionAstJson; }
        public String getConditionsJson() { return conditionsJson; }
        public void setConditionsJson(String conditionsJson) { this.conditionsJson = conditionsJson; }
    }
}
