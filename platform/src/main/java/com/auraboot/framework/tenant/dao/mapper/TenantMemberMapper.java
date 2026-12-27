package com.auraboot.framework.tenant.dao.mapper;

import com.auraboot.framework.tenant.dao.entity.TenantMember;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/**
 * 租户成员数据访问层
 */
@Mapper
public interface TenantMemberMapper extends BaseMapper<TenantMember> {

    /**
     * 根据租户ID查询成员列表
     */
    record LoginRole(Long memberId, String status, Long roleId) {}

    // Same membership and role predicates as the two independent reads. A member
    // without bindings must still be distinguishable from a missing member.
    @Select("""
            SELECT m.id AS member_id, m.status, r.role_id
            FROM ab_tenant_member m
            LEFT JOIN ab_user_role r ON r.member_id = m.id AND r.tenant_id = m.tenant_id
                AND r.status = 'active' AND r.deleted_flag = FALSE
            WHERE m.tenant_id = #{tenantId} AND m.user_id = #{userId} AND m.deleted_flag = FALSE
            """)
    List<LoginRole> findLoginRoles(@Param("tenantId") Long tenantId, @Param("userId") Long userId);

    @Select("SELECT * FROM ab_tenant_member WHERE tenant_id = #{tenantId} AND deleted_flag = FALSE ORDER BY created_at DESC")
    List<TenantMember> findByTenantId(@Param("tenantId") Long tenantId);

    /**
     * Page tenant members through their associated user projection. Keyword filtering belongs in
     * this query (rather than after pagination), otherwise the member picker can return unrelated
     * recent members and miss an exact email outside the first page.
     */
    @Select("""
            <script>
            SELECT tm.*
            FROM ab_tenant_member tm
            INNER JOIN ab_user u ON u.id = tm.user_id AND u.deleted_flag = FALSE
            WHERE tm.tenant_id = #{tenantId}
              AND tm.deleted_flag = FALSE
            <if test="status != null and status != ''">
              AND tm.status = #{status}
            </if>
            <if test="memberType != null and memberType != ''">
              AND COALESCE(u.user_type, 'human') = #{memberType}
            </if>
            <if test="keyword != null and keyword != ''">
              AND (
                u.pid = #{keyword}
                OR LOWER(COALESCE(u.nick_name, '')) LIKE CONCAT('%', LOWER(#{keyword}), '%')
                OR LOWER(COALESCE(u.user_name, '')) LIKE CONCAT('%', LOWER(#{keyword}), '%')
                OR LOWER(COALESCE(u.email, '')) LIKE CONCAT('%', LOWER(#{keyword}), '%')
              )
            </if>
            ORDER BY tm.created_at DESC
            </script>
            """)
    Page<TenantMember> searchMembersPage(
            Page<TenantMember> page,
            @Param("tenantId") Long tenantId,
            @Param("keyword") String keyword,
            @Param("memberType") String memberType,
            @Param("status") String status);

    /**
     * 根据用户ID查询所有租户ID
     * @param userId 用户ID
     * @return 租户ID列表
     */
    @Select("SELECT tenant_id FROM ab_tenant_member WHERE user_id = #{userId} AND status = 'active' AND deleted_flag = FALSE ORDER BY created_at DESC")
    List<Long> getTenantIdsByUserId(@Param("userId") Long userId);

    record SpaceRole(Long memberId, Long tenantId, String name, String displayName, String roleCode, boolean platformEntry) {}

    // Space labels only. Never use these bindings to authorize an operation.
    @Select("""
            SELECT m.id AS member_id, m.tenant_id, t.name, t.display_name,
                   CASE WHEN r.tenant_id = m.tenant_id THEN r.code END AS role_code,
                   (t.name = 'System' AND r.code = 'platform_admin') IS TRUE AS platform_entry
            FROM ab_tenant_member m
            JOIN ab_tenant t ON t.id = m.tenant_id AND t.deleted_flag = FALSE
            LEFT JOIN ab_user_role ur ON ur.member_id = m.id AND ur.tenant_id = m.tenant_id
                AND ur.deleted_flag = FALSE
            LEFT JOIN ab_role r ON r.id = ur.role_id AND (r.tenant_id = m.tenant_id OR r.tenant_id IS NULL)
                AND r.deleted_flag = FALSE
            WHERE m.user_id = #{userId} AND m.status = 'active' AND m.deleted_flag = FALSE
            ORDER BY m.created_at DESC, m.id, r.id
            """)
    List<SpaceRole> findSpaceRoles(@Param("userId") Long userId);

    @Select("SELECT * FROM ab_tenant_member WHERE user_id = #{userId} AND status = 'active' AND deleted_flag = FALSE ORDER BY created_at DESC")
    List<TenantMember> findByUserId(@Param("userId") Long userId);

    /**
     * 根据租户ID和用户ID查询成员关系
     */
    @Select("""
            SELECT *
            FROM ab_tenant_member
            WHERE tenant_id = #{tenantId}
              AND user_id = #{userId}
              AND deleted_flag = FALSE
            LIMIT 1
            """)
    TenantMember findByTenantIdAndUserId(@Param("tenantId") Long tenantId, @Param("userId") Long userId);

    /** Resolve an active tenant member from the stable public PID used by reference fields. */
    @Select("""
            SELECT tm.*
            FROM ab_tenant_member tm
            INNER JOIN ab_user u ON u.id = tm.user_id
            WHERE tm.tenant_id = #{tenantId}
              AND u.pid = #{userPid}
              AND LOWER(tm.status) = 'active'
              AND tm.deleted_flag = FALSE
              AND u.deleted_flag = FALSE
            LIMIT 1
            """)
    TenantMember findActiveByTenantIdAndUserPid(
            @Param("tenantId") Long tenantId,
            @Param("userPid") String userPid);

    /**
     * Find a tenant member by public PID within a tenant.
     */
    @Select("""
            SELECT *
            FROM ab_tenant_member
            WHERE tenant_id = #{tenantId}
              AND pid = #{pid}
              AND deleted_flag = FALSE
            LIMIT 1
            """)
    TenantMember findByTenantIdAndPid(@Param("tenantId") Long tenantId, @Param("pid") String pid);

    /**
     * Find a tenant member by internal ID within a tenant.
     */
    @Select("""
            SELECT *
            FROM ab_tenant_member
            WHERE tenant_id = #{tenantId}
              AND id = #{id}
              AND deleted_flag = FALSE
            LIMIT 1
            """)
    TenantMember findByTenantIdAndId(@Param("tenantId") Long tenantId, @Param("id") Long id);


//    /**
//     * 根据成员类型查询成员列表
//     */
//    @Select("SELECT * FROM ab_tenant_member WHERE  member_type = #{memberType}   ORDER BY created_at DESC")
//    List<TenantMember> findByTenantIdAndMemberType(@Param("tenantId") Long tenantId, @Param("memberType") String memberType);

    /**
     * 统计租户成员数量
     */
    @Select("""
            SELECT COUNT(*)
            FROM ab_tenant_member
            WHERE tenant_id = #{tenantId}
              AND status = #{status}
              AND deleted_flag = FALSE
            """)
    long countByTenantIdAndStatus(@Param("tenantId") Long tenantId, @Param("status") String status);

    /**
     * Count user role assignments in a specific tenant.
     * Used to prefer tenants with active role bindings during login.
     */
    @Select("""
            SELECT COUNT(*)
            FROM ab_user_role
            WHERE user_id = #{userId}
              AND tenant_id = #{tenantId}
              AND (deleted_flag = FALSE OR deleted_flag IS NULL)
            """)
    long countUserRolesInTenant(@Param("userId") Long userId, @Param("tenantId") Long tenantId);

    @Select("""
            SELECT COUNT(DISTINCT tm.id)
            FROM ab_tenant_member tm
            JOIN ab_user_role ur ON ur.member_id = tm.id
            WHERE tm.tenant_id = #{tenantId}
              AND tm.id <> #{excludedMemberId}
              AND LOWER(tm.status) = 'active'
              AND tm.deleted_flag = FALSE
              AND ur.role_id = #{roleId}
              AND LOWER(ur.status) = 'active'
              AND ur.deleted_flag = FALSE
            """)
    long countOtherActiveMembersWithRole(
            @Param("tenantId") Long tenantId,
            @Param("excludedMemberId") Long excludedMemberId,
            @Param("roleId") Long roleId);

    @Select("""
            SELECT tm.pid AS "memberPid",
                   COALESCE(NULLIF(u.nick_name, ''), NULLIF(u.user_name, ''), u.email) AS "displayName",
                   u.email
            FROM ab_tenant_member tm
            JOIN ab_user u ON u.id = tm.user_id
            WHERE tm.tenant_id = #{tenantId}
              AND tm.pid <> #{excludedMemberPid}
              AND LOWER(tm.status) = 'active'
              AND tm.deleted_flag = FALSE
              AND u.deleted_flag = FALSE
            ORDER BY "displayName", tm.pid
            """)
    List<java.util.Map<String, Object>> findActiveOffboardingCandidates(
            @Param("tenantId") Long tenantId,
            @Param("excludedMemberPid") String excludedMemberPid);

//    /**
//     * 查询成员详情(包含用户信息)
//     */
//    @Select("SELECT tm.*, u.user_name, u.nick_name, u.email, u.mobile " +
//            "FROM ab_tenant_member tm LEFT JOIN ab_user u ON tm.user_id = u.id " +
//            "WHERE tm.tenant_id = #{tenantId} AND tm.deleted_flag = false ORDER BY tm.created_at DESC")
//    List<TenantMember> findMembersWithUserInfo(@Param("tenantId") Long tenantId);

//    /**
//     * 检查用户是否为租户成员
//     */
//    @Select("SELECT COUNT(*) > 0 FROM ab_tenant_member WHERE  user_id = #{userId} AND status = 'active'  ")
//    boolean isTenantMember(@Param("tenantId") Long tenantId, @Param("userId") Long userId);

    /**
     * Get tenant name by ID. Used to identify System Tenant during login resolution.
     */
    @Select("SELECT name FROM ab_tenant WHERE id = #{tenantId} AND (deleted_flag = FALSE OR deleted_flag IS NULL)")
    String getTenantNameById(@Param("tenantId") Long tenantId);
}
