package com.auraboot.framework.plugin.mapper;

import com.auraboot.framework.plugin.entity.PluginResource;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.ResultMap;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.util.List;

/**
 * Mapper for plugin resource tracking.
 */
@Mapper
public interface PluginResourceMapper extends BaseMapper<PluginResource> {
    @Select("""
            SELECT pr.* FROM ab_plugin_resource pr
            JOIN ab_plugin p ON p.pid = pr.plugin_pid AND p.tenant_id = pr.tenant_id
            JOIN ab_role r ON r.id = pr.resource_id AND r.pid = pr.resource_pid
                 AND r.plugin_pid = pr.plugin_pid AND r.tenant_id = pr.tenant_id AND r.code = pr.resource_code
            WHERE pr.tenant_id = #{tenant} AND pr.plugin_pid = #{pluginPid} AND pr.resource_type = 'role'
              AND pr.resource_code = #{code} AND pr.resource_pid = #{rolePid} AND pr.user_modified IS NOT TRUE
              AND p.plugin_id = #{pluginId} AND p.version = #{version} AND p.deleted_flag = FALSE
              AND p.status = 'installed' AND r.deleted_flag = FALSE AND r.status = 'active'
              AND r.is_system = FALSE AND r.is_default = FALSE AND r.scope_type = 'tenant' AND r.type = 'custom'
            FOR UPDATE
            """)
    @ResultMap("mybatis-plus_PluginResource")
    PluginResource lockOwnedRole(@Param("tenant") Long tenant, @Param("pluginId") String pluginId,
                                 @Param("pluginPid") String pluginPid, @Param("version") String version,
                                 @Param("code") String code, @Param("rolePid") String rolePid);

    /** Ownership-only adoption invalidates cached source/import lists without replacing baselines. */
    @Update("UPDATE ab_plugin_resource SET plugin_pid=#{receiver} WHERE tenant_id=#{tenant} AND id=#{id} AND plugin_pid=#{source}")
    int adoptOwner(@Param("tenant") Long tenant, @Param("id") Long id,
                   @Param("source") String source, @Param("receiver") String receiver);

    /**
     * Find resources by plugin PID.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE plugin_pid = #{pluginPid} ORDER BY sequence")
    @ResultMap("mybatis-plus_PluginResource")
    List<PluginResource> findByPluginPid(@Param("pluginPid") String pluginPid);

    /**
     * Find resources by import ID.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE import_id = #{importId} ORDER BY sequence")
    @ResultMap("mybatis-plus_PluginResource")
    List<PluginResource> findByImportId(@Param("importId") String importId);

    /**
     * Find all resources of a given type for a tenant, across every plugin/import.
     *
     * <p>Used by the closing reference-integrity sweep to reconstruct the manifest DTOs
     * (via {@code importSnapshot}) of every currently-imported menu/role so cross-plugin
     * references deferred during a cyclic cold-reset (menu parent / permission) can be
     * re-checked once the whole batch has landed.
     *
     * <p>{@code @ResultMap} is required (not just {@code autoResultMap=true} on the entity):
     * without it MyBatis silently builds its own generic column→field mapping for this custom
     * {@code @Select} method instead of reusing BaseMapper's auto-generated resultMap, so the
     * {@code import_snapshot} JSONB column's custom TypeHandler never runs and every row reads
     * back with {@code importSnapshot=null} — no exception, no log, just a silently empty value.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE tenant_id = #{tenantId} AND resource_type = #{resourceType} ORDER BY updated_at ASC NULLS FIRST, id ASC")
    @ResultMap("mybatis-plus_PluginResource")
    List<PluginResource> findByTenantAndType(@Param("tenantId") Long tenantId, @Param("resourceType") String resourceType);

    /**
     * Find resources by type for a plugin.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE plugin_pid = #{pluginPid} AND resource_type = #{resourceType} ORDER BY sequence")
    @ResultMap("mybatis-plus_PluginResource")
    List<PluginResource> findByPluginPidAndType(@Param("pluginPid") String pluginPid, @Param("resourceType") String resourceType);

    /**
     * Find resource by type and code.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE tenant_id = #{tenantId} AND resource_type = #{resourceType} AND resource_code = #{resourceCode}")
    @ResultMap("mybatis-plus_PluginResource")
    PluginResource findByTypeAndCode(@Param("tenantId") Long tenantId, @Param("resourceType") String resourceType, @Param("resourceCode") String resourceCode);

    /** A projection with no Java false default: unknown state remains unknown. */
    record ModificationState(String pid, Boolean modified) {}

    @org.apache.ibatis.annotations.ConstructorArgs({
            @org.apache.ibatis.annotations.Arg(column="pid",javaType=String.class),
            @org.apache.ibatis.annotations.Arg(column="user_modified",javaType=Boolean.class)
    })
    @Select("SELECT pid,user_modified FROM ab_plugin_resource WHERE tenant_id=#{tenantId} AND resource_type=#{resourceType} AND resource_code=#{resourceCode} FOR UPDATE")
    ModificationState lockModificationState(@Param("tenantId") Long tenantId,
            @Param("resourceType") String resourceType,@Param("resourceCode") String resourceCode);

    @org.apache.ibatis.annotations.ConstructorArgs({
            @org.apache.ibatis.annotations.Arg(column="pid",javaType=String.class),
            @org.apache.ibatis.annotations.Arg(column="user_modified",javaType=Boolean.class)
    })
    @Select("SELECT pid,user_modified FROM ab_plugin_resource WHERE tenant_id=#{tenantId} AND resource_type=#{resourceType} AND resource_code=#{resourceCode}")
    ModificationState findModificationState(@Param("tenantId") Long tenantId,
            @Param("resourceType") String resourceType,@Param("resourceCode") String resourceCode);

    /** Serialize publication import/rollback with user ownership changes. */
    @Select("SELECT * FROM ab_plugin_resource WHERE tenant_id = #{tenantId} AND resource_type = #{resourceType} AND resource_code = #{resourceCode} FOR UPDATE")
    @ResultMap("mybatis-plus_PluginResource")
    PluginResource lockByTypeAndCode(@Param("tenantId") Long tenantId, @Param("resourceType") String resourceType, @Param("resourceCode") String resourceCode);

    /** Restore nullable ownership/baseline fields and invalidate the session's cached import lists. */
    @Update("""
            UPDATE ab_plugin_resource SET
              (plugin_pid,import_id,resource_pid,resource_id,resource_name,action,previous_state,current_state,
               sequence,created_at,updated_at,ownership_type,import_snapshot,user_modified,user_modified_at,last_sync_version)=
              (SELECT plugin_pid,import_id,resource_pid,resource_id,resource_name,action,previous_state,current_state,
                      sequence,created_at,updated_at,ownership_type,import_snapshot,user_modified,user_modified_at,last_sync_version
               FROM jsonb_populate_record(NULL::ab_plugin_resource,CAST(#{snapshot} AS jsonb)))
            WHERE id=#{id} AND tenant_id=#{tenantId} AND resource_type='agent_definition'
            """)
    int restoreAgentTrackingSnapshot(@Param("id") Long id, @Param("tenantId") Long tenantId,
                                     @Param("snapshot") String snapshot);

    /**
     * Check if a resource exists for a plugin.
     */
    @Select("SELECT COUNT(*) > 0 FROM ab_plugin_resource WHERE plugin_pid = #{pluginPid} AND resource_type = #{resourceType} AND resource_code = #{resourceCode}")
    boolean existsByPluginAndResource(@Param("pluginPid") String pluginPid, @Param("resourceType") String resourceType, @Param("resourceCode") String resourceCode);

    /**
     * Count resources by plugin.
     */
    @Select("SELECT COUNT(*) FROM ab_plugin_resource WHERE plugin_pid = #{pluginPid}")
    int countByPluginPid(@Param("pluginPid") String pluginPid);

    /**
     * Count resources by type for a plugin.
     */
    @Select("SELECT COUNT(*) FROM ab_plugin_resource WHERE plugin_pid = #{pluginPid} AND resource_type = #{resourceType}")
    int countByPluginPidAndType(@Param("pluginPid") String pluginPid, @Param("resourceType") String resourceType);

    /**
     * Delete resources by plugin PID.
     */
    @Delete("DELETE FROM ab_plugin_resource WHERE plugin_pid = #{pluginPid}")
    int deleteByPluginPid(@Param("pluginPid") String pluginPid);

    /**
     * Delete resources by import ID.
     */
    @Delete("DELETE FROM ab_plugin_resource WHERE import_id = #{importId}")
    int deleteByImportId(@Param("importId") String importId);

    /**
     * Find resources in reverse order for rollback.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE tenant_id = #{tenantId} AND plugin_pid = #{pluginPid} AND import_id = #{importId} AND action = 'create' ORDER BY sequence DESC")
    @ResultMap("mybatis-plus_PluginResource")
    List<PluginResource> findCreatedResourcesForRollback(@Param("tenantId") Long tenantId, @Param("pluginPid") String pluginPid, @Param("importId") String importId);

    /**
     * Find changed ownership records with previous state for rollback.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE tenant_id = #{tenantId} AND plugin_pid = #{pluginPid} AND import_id = #{importId} AND (action = 'update' OR (action = 'skip' AND resource_type IN ('public_resource', 'public_query'))) AND previous_state IS NOT NULL ORDER BY sequence DESC")
    @ResultMap("mybatis-plus_PluginResource")
    List<PluginResource> findUpdatedResourcesForRollback(@Param("tenantId") Long tenantId, @Param("pluginPid") String pluginPid, @Param("importId") String importId);

    /**
     * Find existing resource by tenant, plugin, type and code.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE tenant_id = #{tenantId} AND plugin_pid = #{pluginPid} AND resource_type = #{resourceType} AND resource_code = #{resourceCode}")
    @ResultMap("mybatis-plus_PluginResource")
    PluginResource findByTenantPluginAndResource(@Param("tenantId") Long tenantId, @Param("pluginPid") String pluginPid,
                                                  @Param("resourceType") String resourceType, @Param("resourceCode") String resourceCode);

    /**
     * Delete a plugin resource tracking record by plugin PID and resource code.
     */
    @Delete("DELETE FROM ab_plugin_resource WHERE plugin_pid = #{pluginPid} AND resource_code = #{resourceCode}")
    int deleteByPluginPidAndCode(@Param("pluginPid") String pluginPid, @Param("resourceCode") String resourceCode);

    /**
     * Find user-modified resources for a plugin.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE plugin_pid = #{pluginPid} AND user_modified = TRUE ORDER BY sequence")
    @ResultMap("mybatis-plus_PluginResource")
    List<PluginResource> findModifiedByPluginPid(@Param("pluginPid") String pluginPid);

    /**
     * Find user-claimed resources for a plugin.
     */
    @Select("SELECT * FROM ab_plugin_resource WHERE plugin_pid = #{pluginPid} AND ownership_type = 'user_claimed' ORDER BY sequence")
    @ResultMap("mybatis-plus_PluginResource")
    List<PluginResource> findUserClaimedByPluginPid(@Param("pluginPid") String pluginPid);
}
