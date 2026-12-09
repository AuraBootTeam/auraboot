package com.auraboot.framework.openplatform.mapper;

import com.auraboot.framework.openplatform.entity.ApplicationInstallation;
import com.baomidou.mybatisplus.annotation.InterceptorIgnore;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Options;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;

@Mapper
public interface ApplicationInstallationMapper extends BaseMapper<ApplicationInstallation> {
    record ActiveIdentity(Long installationId, String applicationPid) {}

    @InterceptorIgnore(tenantLine = "true")
    @Insert("""
            INSERT INTO ab_application_installation
                (pid, tenant_id, application_id, environment, rate_limit_per_minute, status,
                 installed_by_pid, installed_at, updated_at)
            VALUES (#{pid}, #{tenantId}, #{applicationId}, #{environment}, #{rateLimitPerMinute},
                    #{status}, #{installedByPid}, #{installedAt}, #{updatedAt})
            ON CONFLICT ON CONSTRAINT uq_application_installation DO NOTHING
            """)
    @Options(useGeneratedKeys = true, keyProperty = "id", keyColumn = "id")
    int insertIfEnvironmentAvailable(ApplicationInstallation installation);

    @InterceptorIgnore(tenantLine = "true")
    @Select("""
            SELECT i.id AS installation_id,a.pid AS application_pid
            FROM ab_application_installation i JOIN ab_external_application a ON a.id=i.application_id
            WHERE i.tenant_id=#{tenantId} AND i.pid=#{pid} AND i.status='active' AND a.status='active'
            """)
    ActiveIdentity findActiveIdentity(@Param("tenantId") Long tenantId,@Param("pid") String pid);

    @InterceptorIgnore(tenantLine = "true")
    @Select("""
            SELECT i.* FROM ab_application_installation i
            JOIN ab_external_application a ON a.id = i.application_id
            WHERE i.tenant_id = #{tenantId} AND a.pid = #{applicationPid}
            ORDER BY i.installed_at DESC
            """)
    List<ApplicationInstallation> findByApplicationPid(@Param("tenantId") Long tenantId,
                                                        @Param("applicationPid") String applicationPid);

    @Select("""
            SELECT * FROM ab_application_installation
            WHERE tenant_id = #{tenantId} AND pid = #{pid}
            LIMIT 1
            """)
    ApplicationInstallation findByTenantAndPid(@Param("tenantId") Long tenantId,
                                                @Param("pid") String pid);

    @InterceptorIgnore(tenantLine = "true")
    @Select("""
            SELECT i.* FROM ab_application_installation i
            JOIN ab_external_application a ON a.id = i.application_id AND a.owner_tenant_id = i.tenant_id
            WHERE i.tenant_id = #{tenantId} AND i.pid = #{pid} AND i.status = 'active' AND a.status = 'active'
            """)
    ApplicationInstallation findActiveByTenantAndPid(@Param("tenantId") Long tenantId, @Param("pid") String pid);
}
