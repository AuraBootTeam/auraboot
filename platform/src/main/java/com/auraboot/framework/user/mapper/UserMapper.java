package com.auraboot.framework.user.mapper;

import com.auraboot.framework.user.dao.entity.User;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.util.List;
import java.util.Map;

public interface UserMapper extends BaseMapper<User> {

    record LoginRow(Long userId, String pid, String name, String email, String mobile, String imgId,
                    Boolean enabled, Boolean accountValid, Boolean unlocked, Boolean credentialsValid,
                    Integer securityVersion, Long memberId, String memberStatus, String bindings,
                    Long sessionId, Boolean revoked, java.time.Instant impersonationExpiresAt,
                    Long defaultEnvironmentId) {}

    // One MVCC snapshot. Multiple matching members deliberately fail selectOne.
    @Select("""
            SELECT u.id, u.pid, coalesce(u.nick_name,u.user_name), u.email, u.mobile, u.img_id,
                   u.is_enabled, u.is_account_non_expired, u.is_account_non_locked,
                   u.is_credentials_non_expired, u.security_version, m.id AS member_id, m.status,
                   (SELECT string_agg(CAST(r.role_id AS text), ',' ORDER BY r.id)
                      FROM ab_user_role r WHERE r.member_id=m.id AND r.tenant_id=m.tenant_id
                       AND r.status='active' AND r.deleted_flag=FALSE) AS bindings,
                   s.id AS session_id, s.revoked, s.impersonation_expires_at,
                   (SELECT e.id FROM ab_environment e WHERE e.tenant_id=#{tenantId}
                     AND e.code='default' AND e.deleted_flag=FALSE) AS default_environment_id
              FROM ab_user u LEFT JOIN ab_user_session s ON s.pid=#{sid}
              LEFT JOIN ab_tenant_member m ON m.user_id=u.id
               AND m.tenant_id=#{tenantId} AND m.deleted_flag=FALSE
             WHERE u.pid=#{pid} AND u.deleted_flag=FALSE
            """)
    LoginRow findLoginRow(@Param("pid") String pid, @Param("tenantId") Long tenantId, @Param("sid") String sid);

    @Select("SELECT * FROM ab_user WHERE LOWER(BTRIM(email)) = #{normalizedEmail} " +
            "AND deleted_flag = FALSE LIMIT 1")
    User findByNormalizedEmail(@Param("normalizedEmail") String normalizedEmail);

    @Update("UPDATE ab_user SET email = #{normalizedEmail}, email_verified = TRUE, updated_at = NOW() " +
            "WHERE id = #{userId} AND deleted_flag = FALSE")
    int bindVerifiedEmail(@Param("userId") Long userId,
                          @Param("normalizedEmail") String normalizedEmail);

    /** Resolve version actors without exposing unrelated users or directory fields. */
    @Select("""
            <script>
            SELECT u.pid, COALESCE(NULLIF(u.nick_name, ''), NULLIF(u.user_name, '')) AS display_name
            FROM ab_user u
            WHERE u.deleted_flag = FALSE
              AND EXISTS (SELECT 1 FROM ab_tenant_member tm
                          WHERE tm.user_id = u.id AND tm.tenant_id = #{tenantId}
                            AND tm.status = 'active' AND tm.deleted_flag = FALSE)
              AND u.pid IN
              <foreach collection="userPids" item="pid" open="(" separator="," close=")">
                #{pid}
              </foreach>
            </script>
            """)
    List<Map<String, Object>> findDisplayNamesByPidsInTenant(
            @Param("tenantId") Long tenantId,
            @Param("userPids") java.util.Collection<String> userPids);

    /**
     * Explicitly clear the reset password token and sent-at timestamp for a user.
     * Required because updateById skips null fields by default.
     */
    @Update("UPDATE ab_user SET reset_password_token = NULL, reset_password_sent_at = NULL WHERE id = #{userId}")
    void clearResetToken(@Param("userId") Long userId);

    /**
     * Get all distinct tenant IDs that have active human users (excludes SYSTEM_AGENT accounts).
     */
    @Select("SELECT DISTINCT tenant_id FROM ab_user WHERE tenant_id IS NOT NULL AND deleted_flag = FALSE " +
            "AND (user_type IS NULL OR user_type = 'human')")
    List<Long> getDistinctTenantIds();

    /**
     * Get the first human user ID for a given tenant (typically admin).
     * Excludes SYSTEM_AGENT and SERVICE_ACCOUNT users.
     */
    @Select("SELECT id FROM ab_user WHERE tenant_id = #{tenantId} AND deleted_flag = FALSE " +
            "AND (user_type IS NULL OR user_type = 'human') ORDER BY id ASC LIMIT 1")
    Long getFirstUserIdByTenant(@Param("tenantId") Long tenantId);

    /**
     * Look up a SYSTEM_AGENT user by email convention.
     * Used to retrieve the agent's identity user ID for created_by/updated_by attribution.
     */
    @Select("SELECT id FROM ab_user WHERE email = #{email} AND user_type = 'system_agent' " +
            "AND deleted_flag = FALSE LIMIT 1")
    Long findSystemAgentUserIdByEmail(@Param("email") String email);

    /**
     * Search users within a tenant by display name or email.
     * Joins ab_user → ab_tenant_member (tenant filter) and optionally
     * mt_org_employee → mt_org_department (department name).
     * Excludes the requesting user and non-human accounts.
     */
    @Select("""
            SELECT u.id AS id,
                   u.pid AS pid,
                   COALESCE(u.nick_name, u.user_name, u.email) AS display_name,
                   u.email AS email,
                   u.img_id AS avatar_url,
                   d.org_dept_name AS department_name
            FROM ab_user u
            INNER JOIN ab_tenant_member tm
                    ON tm.user_id = u.id
                   AND tm.tenant_id = #{tenantId}
                   AND tm.status = 'active'
                   AND tm.deleted_flag = FALSE
            LEFT JOIN mt_org_employee e
                   ON e.org_emp_user_id = CAST(u.id AS VARCHAR)
                  AND e.tenant_id = #{tenantId}
            LEFT JOIN mt_org_department d
                   ON (d.pid = e.org_emp_dept_id OR CAST(d.id AS VARCHAR) = e.org_emp_dept_id)
                  AND d.tenant_id = #{tenantId}
            WHERE u.deleted_flag = FALSE
              AND (u.user_type IS NULL OR u.user_type = 'human')
              AND u.id != COALESCE(#{excludeUserId,jdbcType=BIGINT}, -1)
              AND (
                  LOWER(COALESCE(u.nick_name, '')) LIKE LOWER(#{keyword})
                  OR LOWER(COALESCE(u.email, '')) LIKE LOWER(#{keyword})
                  OR LOWER(COALESCE(u.user_name, '')) LIKE LOWER(#{keyword})
              )
            ORDER BY u.nick_name ASC NULLS LAST
            LIMIT #{limit}
            """)
    List<Map<String, Object>> searchUsersByTenant(
            @Param("tenantId") Long tenantId,
            @Param("excludeUserId") Long excludeUserId,
            @Param("keyword") String keyword,
            @Param("limit") int limit);

    /**
     * Look up the business PID (ULID) of a user by their numeric internal ID.
     * Returns null when the user does not exist or is deleted.
     * Used by AssigneeResolverService to convert numeric userId to the canonical BPM actor identity.
     */
    @Select("SELECT pid FROM ab_user WHERE id = #{userId} AND deleted_flag = FALSE LIMIT 1")
    String findPidByUserId(@Param("userId") Long userId);

    /**
     * Look up a user's internal ID by public PID within a tenant membership scope.
     * Includes human users and system/service identities so audit queries can resolve
     * every actor type recorded in ab_audit_trail.
     */
    @Select("""
            SELECT u.id
            FROM ab_user u
            INNER JOIN ab_tenant_member tm
                    ON tm.user_id = u.id
                   AND tm.tenant_id = #{tenantId}
                   AND tm.status = 'active'
                   AND tm.deleted_flag = FALSE
            WHERE u.deleted_flag = FALSE
              AND u.pid = #{pid}
            LIMIT 1
            """)
    Long findUserIdInTenantByPid(
            @Param("tenantId") Long tenantId,
            @Param("pid") String pid);

    /**
     * Single-user lookup with the same tenant-scoped projection as
     * {@link #searchUsersByTenant}, used by picker resolve-name flows.
     * Returns null when the user does not exist or is not a member of the tenant.
     */
    @Select("""
            SELECT u.pid AS pid,
                   COALESCE(u.nick_name, u.user_name, u.email) AS display_name,
                   u.email AS email,
                   u.img_id AS avatar_url,
                   d.org_dept_name AS department_name
            FROM ab_user u
            INNER JOIN ab_tenant_member tm
                    ON tm.user_id = u.id
                   AND tm.tenant_id = #{tenantId}
                   AND tm.status = 'active'
                   AND tm.deleted_flag = FALSE
            LEFT JOIN mt_org_employee e
                   ON e.org_emp_user_id = CAST(u.id AS VARCHAR)
                  AND e.tenant_id = #{tenantId}
            LEFT JOIN mt_org_department d
                   ON (d.pid = e.org_emp_dept_id OR CAST(d.id AS VARCHAR) = e.org_emp_dept_id)
                  AND d.tenant_id = #{tenantId}
            WHERE u.deleted_flag = FALSE
              AND u.pid = #{pid}
            LIMIT 1
            """)
    Map<String, Object> findUserInTenantByPid(
            @Param("tenantId") Long tenantId,
            @Param("pid") String pid);

    /**
     * Resolve audit actor display names in one tenant-scoped batch query.
     *
     * <p>The dynamic record stores created_by / updated_by as internal user IDs.
     * Public list rendering must never expose those IDs or query one user per row,
     * so this projection joins active tenant membership and returns only the safe
     * display name needed by the list.</p>
     */
    @Select("""
            <script>
            SELECT u.id AS id,
                   COALESCE(NULLIF(u.nick_name, ''), NULLIF(u.user_name, ''), NULLIF(u.email, '')) AS display_name
            FROM ab_user u
            INNER JOIN ab_tenant_member tm
                    ON tm.user_id = u.id
                   AND tm.tenant_id = #{tenantId}
                   AND tm.status = 'active'
                   AND tm.deleted_flag = FALSE
            WHERE u.deleted_flag = FALSE
              AND u.id IN
              <foreach collection="userIds" item="userId" open="(" separator="," close=")">
                #{userId}
              </foreach>
            </script>
            """)
    List<Map<String, Object>> findDisplayNamesByIdsInTenant(
            @Param("tenantId") Long tenantId,
            @Param("userIds") java.util.Collection<Long> userIds);
}
