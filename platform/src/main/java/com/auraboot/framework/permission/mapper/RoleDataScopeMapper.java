package com.auraboot.framework.permission.mapper;

import com.auraboot.framework.permission.entity.RoleDataScope;
import com.auraboot.framework.rbac.mapper.RoleMapper;
import com.baomidou.mybatisplus.annotation.InterceptorIgnore;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.baomidou.mybatisplus.extension.handlers.JacksonTypeHandler;
import lombok.Getter;
import lombok.Setter;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Options;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Result;
import org.apache.ibatis.annotations.Results;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/**
 * Mapper for ab_role_data_scope table.
 * Tenant isolation is managed manually (tenant_id in queries), so we ignore the tenant interceptor.
 */
@Mapper
@InterceptorIgnore(tenantLine = "true")
public interface RoleDataScopeMapper extends BaseMapper<RoleDataScope> {

    @Getter
    @Setter
    class GrantScopeRow extends RoleDataScope {
        private Long ownerId;
        private String ownerDefaultScope;
    }

    // The owner subquery selects at most one active membership, even for duplicate bindings.
    // A missing owner returns no rows. An owner with no overrides returns one null scope id.
    // JDBC grant edits can share this transaction without invalidating the MyBatis session.
    @Options(useCache = false, flushCache = Options.FlushCachePolicy.TRUE)
    @Select("SELECT owner.id AS owner_id, owner.default_data_scope_type AS owner_default_scope, "
            + "s.id, s.resource_code, s.action_code, s.scope_type, s.scope_config FROM ("
            + RoleMapper.ACTIVE_OWNER + " AND u.is_enabled=TRUE LIMIT 1) owner "
            + "LEFT JOIN ab_role_data_scope s ON s.tenant_id=#{tenantId} AND s.role_id=owner.id")
    @Results({
            @Result(column = "owner_id", property = "ownerId"),
            @Result(column = "owner_default_scope", property = "ownerDefaultScope"),
            @Result(column = "id", property = "id"),
            @Result(column = "resource_code", property = "resourceCode"),
            @Result(column = "action_code", property = "actionCode"),
            @Result(column = "scope_type", property = "scopeType"),
            @Result(column = "scope_config", property = "scopeConfig", typeHandler = JacksonTypeHandler.class)
    })
    List<GrantScopeRow> findHumanGrantScopes(@Param("tenantId") Long tenantId, @Param("userId") Long userId,
                                            @Param("memberId") Long memberId, @Param("roleId") Long roleId);

    /**
     * Find data scope entries matching any of the given role IDs for a specific resource and action.
     */
    @Select("<script>" +
            "SELECT * FROM ab_role_data_scope " +
            "WHERE role_id IN " +
            "<foreach item='id' collection='roleIds' open='(' separator=',' close=')'>" +
            "#{id}" +
            "</foreach>" +
            " AND resource_code = #{resourceCode}" +
            " AND action_code = #{actionCode}" +
            "</script>")
    List<RoleDataScope> findByRoleIdsAndResource(
            @Param("roleIds") List<Long> roleIds,
            @Param("resourceCode") String resourceCode,
            @Param("actionCode") String actionCode);

    @org.apache.ibatis.annotations.ResultMap("mybatis-plus_RoleDataScope")
    @Select("""
        <script>
        SELECT * FROM ab_role_data_scope WHERE tenant_id = #{tenantId} AND role_id IN
        <foreach collection="roleIds" item="id" open="(" separator="," close=")">#{id}</foreach>
        </script>
        """)
    List<RoleDataScope> findByTenantAndRoles(@Param("tenantId") Long tenantId, @Param("roleIds") List<Long> roleIds);

    /**
     * Find all data scope entries for a specific role in a tenant.
     */
    @org.apache.ibatis.annotations.ResultMap("mybatis-plus_RoleDataScope")
    @Select("SELECT * FROM ab_role_data_scope WHERE tenant_id = #{tenantId} AND role_id = #{roleId}")
    List<RoleDataScope> findByTenantAndRole(
            @Param("tenantId") Long tenantId,
            @Param("roleId") Long roleId);
}
