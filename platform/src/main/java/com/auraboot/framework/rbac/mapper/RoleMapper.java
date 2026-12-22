package com.auraboot.framework.rbac.mapper;

import com.auraboot.framework.rbac.entity.Role;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 角色数据访问层
 */
@Mapper
public interface RoleMapper extends BaseMapper<Role> {

    /** Live field-role projection, including governed team/department contributions. */
    @com.baomidou.mybatisplus.annotation.InterceptorIgnore(tenantLine = "true")
    @org.apache.ibatis.annotations.Options(useCache = false,
            flushCache = org.apache.ibatis.annotations.Options.FlushCachePolicy.TRUE)
    @Select("""
        <script>
        SELECT DISTINCT r.code FROM ab_role r
        JOIN ab_tenant_member m ON m.id=#{memberId} AND m.tenant_id=#{tenantId}
        JOIN ab_user u ON u.id=m.user_id AND u.id=#{userId}
        WHERE (r.tenant_id=#{tenantId} OR r.tenant_id IS NULL)
          AND r.status='active' AND r.deleted_flag=FALSE
          AND m.status='active' AND m.deleted_flag=FALSE
          AND u.is_enabled=TRUE AND u.deleted_flag=FALSE
          AND r.code IS NOT NULL
          AND (EXISTS (
            SELECT 1 FROM ab_user_role ur
            WHERE ur.role_id=r.id AND ur.member_id=m.id AND ur.tenant_id=m.tenant_id
              AND ur.status='active' AND ur.deleted_flag=FALSE
              AND (ur.effective_date IS NULL OR ur.effective_date &lt;= CURRENT_DATE)
              AND (ur.expiry_date IS NULL OR ur.expiry_date &gt;= CURRENT_DATE)
          )
          <if test="contributedRoleIds != null and !contributedRoleIds.isEmpty()">
            OR r.id IN
            <foreach collection="contributedRoleIds" item="roleId" open="(" separator="," close=")">
              #{roleId}
            </foreach>
          </if>
          ) ORDER BY r.code
        </script>
        """)
    List<String> findEffectiveFieldRoleCodes(@Param("tenantId") Long tenantId, @Param("userId") Long userId,
            @Param("memberId") Long memberId, @Param("contributedRoleIds") List<Long> contributedRoleIds);

    @lombok.Data
    class ReleaseRole {
        private Long assignmentId;
        private Long roleId;
        private String roleCode;
    }

    // Release roles may only supply an otherwise absent local definition for their own tenant.
    @com.baomidou.mybatisplus.annotation.InterceptorIgnore(tenantLine = "true")
    @Select("""
        SELECT DISTINCT ur.id AS assignment_id, r.id AS role_id, r.code AS role_code FROM ab_role r
        JOIN ab_user_role ur ON ur.role_id=r.id
        JOIN ab_tenant_member m ON m.id=ur.member_id AND m.tenant_id=ur.tenant_id
        JOIN ab_user u ON u.id=m.user_id
        WHERE ur.tenant_id=#{tenantId} AND ur.member_id=#{memberId} AND m.user_id=#{userId}
          AND r.tenant_id=#{tenantId}
          AND r.status='active' AND r.deleted_flag=FALSE
          AND ur.status='active' AND ur.deleted_flag=FALSE
          AND (ur.effective_date IS NULL OR ur.effective_date<=CURRENT_DATE)
          AND (ur.expiry_date IS NULL OR ur.expiry_date>=CURRENT_DATE)
          AND m.status='active' AND m.deleted_flag=FALSE AND u.is_enabled=TRUE AND u.deleted_flag=FALSE
          AND r.code IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM ab_permission p WHERE (p.tenant_id=#{tenantId} OR p.tenant_id IS NULL)
                          AND p.code=#{code})
        ORDER BY r.code
        """)
    List<ReleaseRole> findBoundReleaseRoles(@Param("tenantId") Long tenantId, @Param("userId") Long userId,
            @Param("memberId") Long memberId, @Param("code") String code);

    /** Effective actor facts for business guards, read in the caller's authorization snapshot. */
    @com.baomidou.mybatisplus.annotation.InterceptorIgnore(tenantLine = "true")
    @Select("""
        SELECT DISTINCT r.code FROM ab_role r
        JOIN ab_user_role ur ON ur.role_id=r.id
        JOIN ab_tenant_member m ON m.id=ur.member_id AND m.tenant_id=ur.tenant_id
        JOIN ab_user u ON u.id=m.user_id
        WHERE ur.tenant_id=#{tenantId} AND ur.member_id=#{memberId} AND m.user_id=#{userId}
          AND (r.tenant_id=#{tenantId} OR r.tenant_id IS NULL)
          AND r.status='active' AND r.deleted_flag=FALSE
          AND ur.status='active' AND ur.deleted_flag=FALSE
          AND (ur.effective_date IS NULL OR ur.effective_date<=CURRENT_DATE)
          AND (ur.expiry_date IS NULL OR ur.expiry_date>=CURRENT_DATE)
          AND m.status='active' AND m.deleted_flag=FALSE AND u.is_enabled=TRUE AND u.deleted_flag=FALSE
          AND r.code IS NOT NULL ORDER BY r.code
        """)
    List<String> findEffectiveActorRoleCodes(@Param("tenantId") Long tenantId, @Param("userId") Long userId,
            @Param("memberId") Long memberId);

    // Both grants and their scope owner must match the same enrolled runtime actor.
    String ACTIVE_EMPLOYEE = """
        AND u.user_type='system_agent' AND u.is_enabled=FALSE
        AND LOWER(COALESCE(u.deactivation_status, '')) <> 'deactivated'
        AND m.employee_id=#{employeeId}
        AND EXISTS (
            SELECT 1 FROM ab_agent_definition a
            JOIN mt_org_employee e ON e.tenant_id=a.tenant_id AND e.id=a.employee_id
            WHERE a.tenant_id=m.tenant_id AND a.system_user_id=u.id AND a.employee_id=m.employee_id
              AND a.agent_code=#{agentCode} AND a.status='active' AND a.deleted_flag=FALSE
              AND e.org_emp_member_id=m.pid AND e.org_emp_status='active' AND e.deleted_flag=FALSE
        )
        """;

    String ACTIVE_OWNERS = """
        SELECT r.* FROM ab_role r
        JOIN ab_user_role ur ON ur.role_id=r.id
        JOIN ab_tenant_member m ON m.id=ur.member_id AND m.tenant_id=ur.tenant_id
        JOIN ab_user u ON u.id=m.user_id
        WHERE ur.tenant_id=#{tenantId} AND ur.member_id=#{memberId} AND m.user_id=#{userId}
          AND (r.tenant_id=#{tenantId} OR r.tenant_id IS NULL)
          AND r.status='active' AND r.deleted_flag=FALSE
          AND ur.status='active' AND ur.deleted_flag=FALSE
          AND (ur.effective_date IS NULL OR ur.effective_date<=CURRENT_DATE)
          AND (ur.expiry_date IS NULL OR ur.expiry_date>=CURRENT_DATE)
          AND m.status='active' AND m.deleted_flag=FALSE AND u.deleted_flag=FALSE
        """;

    String ACTIVE_OWNER = ACTIVE_OWNERS + " AND r.id=#{roleId} ";

    /** Same membership, validity and enabled-user checks as findEffectiveGrantOwner. */
    @com.baomidou.mybatisplus.annotation.InterceptorIgnore(tenantLine = "true")
    @Select(ACTIVE_OWNERS + " AND u.is_enabled=TRUE")
    List<Role> findEffectiveGrantOwners(@Param("tenantId") Long tenantId, @Param("userId") Long userId,
                                        @Param("memberId") Long memberId);

    @com.baomidou.mybatisplus.annotation.InterceptorIgnore(tenantLine = "true")
    @Select(ACTIVE_OWNER + ACTIVE_EMPLOYEE + " LIMIT 1")
    Role findEmployeeGrantOwner(@Param("tenantId") Long tenantId, @Param("userId") Long userId,
            @Param("memberId") Long memberId, @Param("roleId") Long roleId,
            @Param("employeeId") long employeeId, @Param("agentCode") String agentCode);

    @com.baomidou.mybatisplus.annotation.InterceptorIgnore(tenantLine = "true")
    @Select(ACTIVE_OWNER + " AND u.is_enabled=TRUE LIMIT 1")
    Role findEffectiveGrantOwner(@Param("tenantId") Long tenantId, @Param("userId") Long userId,
            @Param("memberId") Long memberId, @Param("roleId") Long roleId);

    /**
     * 根据角色编码查询角色
     */
    @Select("SELECT * FROM ab_role WHERE code = #{code} AND deleted_flag = false")
    Role findByCode(@Param("code") String code);

    /**
     * 根据角色PID查询角色
     */
    @Select("SELECT * FROM ab_role WHERE pid = #{pid} AND deleted_flag = false")
    Role findByPid(@Param("pid") String pid);

    /**
     * Find a role by PID within a tenant.
     */
    @Select("""
        SELECT *
        FROM ab_role
        WHERE tenant_id = #{tenantId}
          AND pid = #{pid}
          AND (deleted_flag = false OR deleted_flag IS NULL)
        LIMIT 1
        """)
    Role findByTenantIdAndPid(@Param("tenantId") Long tenantId, @Param("pid") String pid);

    /**
     * Find a role by internal ID within a tenant.
     */
    @Select("""
        SELECT *
        FROM ab_role
        WHERE tenant_id = #{tenantId}
          AND id = #{id}
          AND (deleted_flag = false OR deleted_flag IS NULL)
        LIMIT 1
        """)
    Role findByTenantIdAndId(@Param("tenantId") Long tenantId, @Param("id") Long id);

    /**
     * Find a role by code within a tenant.
     */
    @Select("""
        SELECT *
        FROM ab_role
        WHERE tenant_id = #{tenantId}
          AND code = #{code}
          AND (deleted_flag = false OR deleted_flag IS NULL)
        LIMIT 1
        """)
    Role findByTenantIdAndCode(@Param("tenantId") Long tenantId, @Param("code") String code);

    /**
     * 根据租户ID查询角色列表
     */
    @Select("SELECT * FROM ab_role WHERE tenant_id = #{tenantId} AND deleted_flag = false ORDER BY priority ASC, created_at DESC")
    List<Role> findByTenantId(@Param("tenantId") Long tenantId);

//    /**
//     * 查询系统角色列表
//     */
//    @Select("SELECT * FROM ab_role WHERE is_system = true   ORDER BY priority ASC")
//    List<Role> findSystemRoles();

//    /**
//     * 根据角色类型查询角色列表
//     */
//    @Select("SELECT * FROM ab_role WHERE type = #{type}   ORDER BY priority ASC, created_at DESC")
//    List<Role> findByType(@Param("type") String type);

    /**
     * 根据租户ID和角色类型查询角色列表
     */
    @Select("SELECT * FROM ab_role WHERE type = #{type} AND deleted_flag = false ORDER BY priority ASC")
    List<Role> findByTenantIdAndType(@Param("tenantId") Long tenantId, @Param("type") String type);

//    /**
//     * 查询默认角色
//     */
//    @Select("SELECT * FROM ab_role WHERE  is_default = true   LIMIT 1")
//    Role findDefaultByTenantId(@Param("tenantId") Long tenantId);

    /**
     * 查询默认角色（按租户）。
     *
     * <p>REG-TENANT-5 (DDR-2026-06-30): the {@code tenantId} param was previously declared
     * but NOT used in the WHERE clause, so in a multi-tenant DB this returned an arbitrary
     * tenant's default role (a cross-tenant correctness bug feeding member provisioning and
     * default-scope resolution). Now scoped to the requested tenant.
     */
    @Select("SELECT * FROM ab_role WHERE is_default = true AND tenant_id = #{tenantId} AND deleted_flag = false LIMIT 1")
    Role findDefaultRole(@Param("tenantId") Long tenantId);

//    /**
//     * 根据用户ID查询用户角色列表
//     */
//    @Select("SELECT r.* FROM ab_role r INNER JOIN ab_user_role ur ON r.id = ur.role_id " +
//            "WHERE ur.user_id = #{userId} AND ur.status = 'active' AND r.deleted_flag = false AND ur.deleted_flag = false " +
//            "ORDER BY r.priority ASC")
//    List<Role> findByUserId(@Param("userId") String userId);
//
//    /**
//     * 根据用户ID查询用户角色列表
//     */
//    @Select("SELECT r.* FROM ab_role r INNER JOIN ab_user_role ur ON r.id = ur.role_id " +
//            "WHERE ur.user_id = #{userId} AND ur.status = 'active' AND r.deleted_flag = false AND ur.deleted_flag = false " +
//            "ORDER BY r.priority ASC")
//    List<Role> findUserRoles(@Param("userId") Long userId);

    /**
     * Find roles for a member in a tenant.
     */
    @Select("""
        SELECT r.* FROM ab_role r
        JOIN ab_user_role ur ON r.id=ur.role_id
        JOIN ab_tenant_member m ON m.id=ur.member_id AND m.tenant_id=ur.tenant_id
        JOIN ab_user u ON u.id=m.user_id
        WHERE ur.member_id=#{memberId} AND ur.tenant_id=#{tenantId}
          AND (r.tenant_id=#{tenantId} OR r.tenant_id IS NULL)
          AND r.status='active' AND r.deleted_flag=FALSE
          AND ur.status='active' AND ur.deleted_flag=FALSE
          AND (ur.effective_date IS NULL OR ur.effective_date<=CURRENT_DATE)
          AND (ur.expiry_date IS NULL OR ur.expiry_date>=CURRENT_DATE)
          AND m.status='active' AND m.deleted_flag=FALSE
          AND u.is_enabled=TRUE AND u.deleted_flag=FALSE
        ORDER BY r.priority ASC
        """)
    List<Role> findByMemberIdAndTenantId(@Param("memberId") Long memberId, @Param("tenantId") Long tenantId);

//    /**
//     * 根据用户ID和租户ID查找用户角色
//     */
//    @Select("SELECT r.* FROM ab_role r INNER JOIN ab_user_role ur ON r.id = ur.role_id WHERE ur.user_id = #{userId} AND ur.tenant_id = #{tenantId}")
//    List<Role> findUserRolesByTenant(@Param("userId") Long userId, @Param("tenantId") Long tenantId);

    /**
     * 根据租户ID统计角色数量
     */
    @Select("SELECT COUNT(*) FROM ab_role WHERE tenant_id = #{tenantId} AND deleted_flag = false")
    long countByTenantId(@Param("tenantId") Long tenantId);

    /**
     * 统计租户角色数量
     */
    @Select("SELECT COUNT(*) FROM ab_role WHERE status = #{status} AND deleted_flag = false")
    long countByTenantIdAndStatus(@Param("tenantId") Long tenantId, @Param("status") String status);

    /**
     * 检查角色编码是否存在
     * @param tenantId 租户ID
     * @param code 角色编码
     * @return 是否存在
     */
    @Select("SELECT COUNT(*) > 0 FROM ab_role WHERE tenant_id = #{tenantId} AND code = #{code} AND deleted_flag = false")
    boolean existsByCode(@Param("tenantId") Long tenantId, @Param("code") String code);

    /**
     * 根据编码查询角色ID
     * @param tenantId 租户ID
     * @param code 角色编码
     * @return 角色ID
     */
    @Select("SELECT id FROM ab_role WHERE tenant_id = #{tenantId} AND code = #{code} AND deleted_flag = false")
    Long findIdByCode(@Param("tenantId") Long tenantId, @Param("code") String code);

    /**
     * 根据编码查询角色PID
     * @param tenantId 租户ID
     * @param code 角色编码
     * @return 角色PID
     */
    @Select("SELECT pid FROM ab_role WHERE tenant_id = #{tenantId} AND code = #{code} AND deleted_flag = false")
    String findPidByCode(@Param("tenantId") Long tenantId, @Param("code") String code);

    /** A tenant's retired role identity prevents template re-import from resurrecting it. */
    @Select("SELECT id,pid,tenant_id,code,deleted_flag FROM ab_role WHERE tenant_id=#{tenantId} AND code=#{code} AND deleted_flag=TRUE ORDER BY id DESC LIMIT 1")
    Role findRetiredByTenantIdAndCode(@Param("tenantId") Long tenantId, @Param("code") String code);

    // ==================== Plugin Import Support ====================

    /**
     * Update role fields for plugin import.
     */
    @Update("""
        UPDATE ab_role SET
            name = #{name}, description = #{description}, type = #{type},
            priority = #{priority}, is_default = #{isDefault}, is_system = #{isSystem},
            scope_type = #{scopeType}, scope_content = #{scopeContent}::jsonb,
            default_data_scope_type = COALESCE(#{defaultDataScopeType}, default_data_scope_type),
            plugin_pid = #{pluginPid}, updated_at = NOW()
        WHERE tenant_id = #{tenantId} AND code = #{code} AND deleted_flag = FALSE
        """)
    int updateForPluginImport(@Param("name") String name,
                              @Param("description") String description,
                              @Param("type") String type,
                              @Param("priority") Integer priority,
                              @Param("isDefault") Boolean isDefault,
                              @Param("isSystem") Boolean isSystem,
                              @Param("scopeType") String scopeType,
                              @Param("scopeContent") String scopeContent,
                              @Param("defaultDataScopeType") String defaultDataScopeType,
                              @Param("pluginPid") String pluginPid,
                              @Param("tenantId") Long tenantId,
                              @Param("code") String code);

    /**
     * Update plugin_pid by id.
     */
    @Update("UPDATE ab_role SET plugin_pid = #{pluginPid} WHERE id = #{id}")
    int updatePluginPidById(@Param("pluginPid") String pluginPid, @Param("id") Long id);

    /**
     * Soft delete role by pid (fallback delete for plugin uninstall).
     */
    @Update("UPDATE ab_role SET deleted_flag = TRUE, updated_at = NOW() WHERE pid = #{pid}")
    int softDeleteByPid(@Param("pid") String pid);

    /**
     * Batch lookup of role priorities by id (M-090 CFG-001).
     * Skips soft-deleted rows so the mobile config role layer doesn't
     * apply overrides from removed roles.
     *
     * Returns a list of rows each containing {@code id} and {@code priority}.
     * Callers convert to {@code Map<Long, Integer>} via stream if needed.
     *
     * NOTE: Guard at the call site with {@code if (ids.isEmpty()) return List.of();}
     * before invoking — MyBatis {@code <foreach>} over an empty collection produces
     * {@code IN ()} which Postgres rejects.
     */
    @Select("""
        <script>
        SELECT id AS id, priority AS priority FROM ab_role
        WHERE id IN
        <foreach item="id" collection="ids" open="(" separator="," close=")">
            #{id}
        </foreach>
          AND (deleted_flag = false OR deleted_flag IS NULL)
        </script>
        """)
    List<Map<String, Object>> findPrioritiesByIds(@Param("ids") Set<Long> ids);
    /** One bounded query for displayed roles, without per-role member requests. */
    @Select("""
        <script>
        SELECT r.id AS role_id,
          (SELECT COUNT(DISTINCT ur.member_id) FROM ab_user_role ur
           JOIN ab_tenant_member m ON m.id=ur.member_id AND m.tenant_id=#{tenantId} AND m.deleted_flag=FALSE
           WHERE ur.role_id=r.id AND ur.tenant_id=#{tenantId} AND ur.deleted_flag=FALSE
             AND ur.status='active') AS member_count,
          (r.code IN ('tenant_admin','platform_admin') OR EXISTS (
            SELECT 1 FROM ab_role_permission rp JOIN ab_permission p ON p.id=rp.permission_id
            WHERE rp.role_id=r.id AND rp.tenant_id=#{tenantId} AND rp.deleted_flag=FALSE
              AND rp.grant_type='grant'
              AND p.code IN ('*','meta.menu.update','meta.permission.update','org.role.update')
          )) AS management_role
        FROM ab_role r WHERE (r.tenant_id=#{tenantId} OR r.tenant_id IS NULL)
          AND r.deleted_flag=FALSE AND r.id IN
        <foreach item="id" collection="ids" open="(" separator="," close=")">#{id}</foreach>
        </script>
        """)
    List<com.auraboot.framework.rbac.dto.RoleDisplaySummary> findDisplaySummaries(
            @Param("tenantId") Long tenantId, @Param("ids") List<Long> ids);
}
