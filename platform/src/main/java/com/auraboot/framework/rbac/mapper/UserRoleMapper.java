package com.auraboot.framework.rbac.mapper;

import com.auraboot.framework.rbac.entity.UserRole;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.baomidou.mybatisplus.annotation.InterceptorIgnore;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;
import java.util.Map;
import java.time.LocalDate;

/**
 * User-role association data access layer.
 * Phase 2: ab_user_role uses member_id (tenant_member.id) instead of user_id.
 */
@Mapper
public interface UserRoleMapper extends BaseMapper<UserRole> {
    @Select("""
        SELECT DISTINCT ur.role_id FROM ab_user_role ur JOIN ab_role r ON r.id=ur.role_id
        WHERE ur.tenant_id=#{tenantId} AND ur.member_id=#{memberId} AND ur.status='active' AND ur.deleted_flag=FALSE
          AND (ur.effective_date IS NULL OR ur.effective_date<=CURRENT_DATE)
          AND (ur.expiry_date IS NULL OR ur.expiry_date>=CURRENT_DATE)
          AND r.status='active' AND r.deleted_flag=FALSE AND (r.tenant_id=#{tenantId} OR r.tenant_id IS NULL)
        """)
    List<Long> findEffectiveRoleIdsByMemberId(@Param("tenantId") Long tenantId,@Param("memberId") Long memberId);

    @Select("""
        SELECT DISTINCT u.pid FROM ab_role r JOIN ab_user_role ur ON ur.role_id=r.id AND ur.tenant_id=r.tenant_id
        JOIN ab_tenant_member m ON m.id=ur.member_id AND m.tenant_id=r.tenant_id AND m.status='active' AND m.deleted_flag=FALSE
        JOIN ab_user u ON u.id=m.user_id AND u.is_enabled=TRUE AND u.deleted_flag=FALSE
        WHERE r.tenant_id=#{tenantId} AND r.pid=#{rolePid} AND r.status='active' AND r.deleted_flag=FALSE
          AND ur.status='active' AND ur.deleted_flag=FALSE
          AND (ur.effective_date IS NULL OR ur.effective_date<=CURRENT_DATE)
          AND (ur.expiry_date IS NULL OR ur.expiry_date>=CURRENT_DATE) ORDER BY u.pid
        """)
    List<String> findEffectiveUserPidsByRolePid(@Param("tenantId") Long tenantId,@Param("rolePid") String rolePid);

    @Select("""
        <script>
        SELECT DISTINCT u.id, u.pid, u.user_name AS "username",
               COALESCE(NULLIF(BTRIM(u.nick_name), ''), NULLIF(BTRIM(u.user_name), '')) AS "displayName"
        FROM ab_role r JOIN ab_user_role ur ON ur.role_id=r.id AND ur.tenant_id=#{tenantId}
        JOIN ab_tenant_member m ON m.id=ur.member_id AND m.tenant_id=#{tenantId}
          AND m.status='active' AND m.deleted_flag=FALSE
        JOIN ab_user u ON u.id=m.user_id AND u.is_enabled=TRUE AND u.deleted_flag=FALSE
        WHERE (r.tenant_id=#{tenantId} OR r.tenant_id IS NULL) AND r.code=#{roleCode}
          AND r.status='active' AND r.deleted_flag=FALSE
          AND ur.status='active' AND ur.deleted_flag=FALSE
          AND (ur.effective_date IS NULL OR ur.effective_date &lt;= CURRENT_DATE)
          AND (ur.expiry_date IS NULL OR ur.expiry_date &gt;= CURRENT_DATE)
          AND u.pid &lt;&gt; #{excludedUserPid}
          AND COALESCE(NULLIF(BTRIM(u.nick_name), ''), NULLIF(BTRIM(u.user_name), '')) IS NOT NULL
        <if test="!selected.isEmpty()">
          AND u.pid IN <foreach collection="selected" item="pid" open="(" separator="," close=")">#{pid}</foreach>
        </if>
        <if test="query != ''">
          AND (strpos(LOWER(COALESCE(u.nick_name, '')), LOWER(#{query})) &gt; 0
            OR strpos(LOWER(COALESCE(u.user_name, '')), LOWER(#{query})) &gt; 0)
        </if>
        ORDER BY "displayName", u.pid
        </script>
        """)
    Page<Map<String, Object>> pageEnabledRoleUsers(Page<Map<String, Object>> page,
            @Param("tenantId") Long tenantId, @Param("roleCode") String roleCode,
            @Param("excludedUserPid") String excludedUserPid, @Param("query") String query,
            @Param("selected") List<String> selectedUserPids);



    /**
     * Find role associations by member ID
     */
    @Select("SELECT * FROM ab_user_role WHERE member_id = #{memberId} AND status = 'active' ORDER BY created_at DESC")
    List<UserRole> findByMemberId(@Param("memberId") Long memberId);

    /**
     * Resolve the user ids assigned a given role (by role code) within a tenant.
     * Joins ab_user_role.member_id → ab_tenant_member.id → ab_tenant_member.user_id.
     * Used to fan a notification (or any role-targeted delivery) out to role members.
     */
    @Select("SELECT DISTINCT tm.user_id FROM ab_tenant_member tm "
            + "JOIN ab_user_role ur ON ur.member_id = tm.id "
            + "JOIN ab_role r ON r.id = ur.role_id "
            + "WHERE r.code = #{roleCode} AND tm.tenant_id = #{tenantId} "
            + "AND ur.status = 'active' AND ur.deleted_flag = false AND tm.user_id IS NOT NULL")
    List<Long> findUserIdsByRoleCode(@Param("roleCode") String roleCode, @Param("tenantId") Long tenantId);

    /**
     * Find role associations by member ID and tenant ID
     */
    @Select("SELECT * FROM ab_user_role WHERE member_id = #{memberId} AND tenant_id = #{tenantId} AND status = 'active' AND deleted_flag = false")
    List<UserRole> findByMemberIdAndTenantId(@Param("memberId") Long memberId, @Param("tenantId") Long tenantId);

    @Select("SELECT * FROM ab_user_role WHERE member_id = #{memberId} AND tenant_id = #{tenantId} " +
            "AND status = 'active' AND deleted_flag = false " +
            "AND (effective_date IS NULL OR effective_date <= #{asOf}) " +
            "AND (expiry_date IS NULL OR expiry_date >= #{asOf})")
    List<UserRole> findEffectiveByMemberIdAndTenantId(
            @Param("memberId") Long memberId,
            @Param("tenantId") Long tenantId,
            @Param("asOf") LocalDate asOf);

    /**
     * Find association by member ID, role ID, and tenant ID
     */
    @Select("SELECT * FROM ab_user_role WHERE member_id = #{memberId} AND role_id = #{roleId} AND tenant_id = #{tenantId} AND deleted_flag = false LIMIT 1")
    @InterceptorIgnore(tenantLine = "true")
    UserRole findByMemberIdAndRoleIdAndTenantId(@Param("memberId") Long memberId, @Param("roleId") Long roleId, @Param("tenantId") Long tenantId);

    /**
     * Find by PID
     */
    @Select("SELECT * FROM ab_user_role WHERE pid = #{pid} AND deleted_flag = false")
    UserRole findByPid(@Param("pid") String pid);

    /**
     * Soft-delete all role associations for a member in a tenant
     */
    @Delete("UPDATE ab_user_role SET deleted_flag = true, updated_at = CURRENT_TIMESTAMP WHERE member_id = #{memberId} AND tenant_id = #{tenantId}")
    int deleteByMemberIdAndTenantId(@Param("memberId") Long memberId, @Param("tenantId") Long tenantId);

    /**
     * Count role associations for a member in a tenant
     */
    @Select("SELECT COUNT(*) FROM ab_user_role WHERE member_id = #{memberId} AND tenant_id = #{tenantId} " +
            "AND status = 'active'  ")
    long countByMemberIdAndTenantId(@Param("memberId") Long memberId, @Param("tenantId") Long tenantId);

    /**
     * Get all user role info for a tenant (joins with ab_user and ab_role via member)
     */
    @Select("SELECT ur.member_id, u.user_name, u.nick_name, r.name as role_name, r.code as role_code " +
            "FROM ab_user_role ur " +
            "LEFT JOIN ab_tenant_member tm ON ur.member_id = tm.id " +
            "LEFT JOIN ab_user u ON tm.user_id = u.id " +
            "LEFT JOIN ab_role r ON ur.role_id = r.id " +
            "WHERE ur.tenant_id = #{tenantId} AND ur.status = 'active' AND ur.deleted_flag = false " +
            "AND u.deleted_flag = false AND r.deleted_flag = false " +
            "ORDER BY u.user_name, r.name")
    List<Map<String, Object>> getTenantUserRoles(@Param("tenantId") Long tenantId);

    @Select("SELECT COUNT(*) FROM ab_user_role WHERE tenant_id = #{tenantId}  ")
    int countByTenantId(@Param("tenantId") Long tenantId);

    /**
     * Get all role IDs for a member
     */
    @Select("SELECT DISTINCT role_id FROM ab_user_role " +
            "WHERE member_id = #{memberId} AND status = 'active' AND deleted_flag = false")
    List<Long> findRoleIdsByMemberId(@Param("memberId") Long memberId);

    /**
     * Get all member IDs for a role
     */
    @Select("SELECT DISTINCT member_id FROM ab_user_role " +
            "WHERE role_id = #{roleId} AND status = 'active' AND deleted_flag = false")
    List<Long> findMemberIdsByRoleId(@Param("roleId") Long roleId);
    /**
     * Resolve the user IDs of all active members holding this role within the tenant.
     * Joins the role assignment to the tenant membership so group-style assignees
     * (role codes on BPM tasks) can fan out to concrete approvers.
     */
    @Select("SELECT tm.user_id FROM ab_user_role ur " +
            "INNER JOIN ab_tenant_member tm ON tm.id = ur.member_id AND tm.status = 'active' AND tm.deleted_flag = false " +
            "WHERE ur.role_id = #{roleId} AND ur.tenant_id = #{tenantId} AND ur.deleted_flag = false")
    List<Long> findUserIdsByRoleIdAndTenantId(@Param("roleId") Long roleId, @Param("tenantId") Long tenantId);
}
