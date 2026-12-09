package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.application.TestApplication;
import com.auraboot.framework.integration.DeclaredTestInfrastructure;
import org.springframework.boot.data.redis.autoconfigure.DataRedisProperties;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.cloudconfig.dto.CloudConfigSaveRequest;
import com.auraboot.framework.cloudconfig.mapper.CloudConfigMapper;
import com.auraboot.framework.cloudconfig.service.CloudConfigService;
import com.auraboot.framework.plugin.extension.BackgroundDataAccessor;
import com.auraboot.framework.plugin.extension.TenantSecretAccessor;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import javax.sql.DataSource;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Real CloudConfig service/mapper/encryption evidence on the explicitly selected procurement database. */
@SpringBootTest(classes=TestApplication.class, properties={
        "spring.datasource.url=${TEST_DATABASE_URL}", "spring.data.redis.database=${TEST_REDIS_DATABASE}",
        "security.field-encryption.key=MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="})
@ActiveProfiles("integration-test")
class TenantSecretAccessorRealDbIT {
    @Autowired CloudConfigService configs;
    @Autowired CloudConfigMapper mapper;
    @Autowired ObjectMapper json;
    @Autowired DataSource dataSource;
    @Autowired DataRedisProperties redisProperties;
    @AfterEach void clearContext() { MetaContext.clear(); }

    private String provider() { return "ps_"+UUID.randomUUID().toString().replace("-","").substring(0,24); }
    private void context() { MetaContext.setContext(1L,2L,"secret-it-buyer","Buyer"); }
    private void save(String provider,String level,String value) {
        var request=new CloudConfigSaveRequest();request.setConfigLevel(level);request.setServiceType("integration");
        request.setProviderCode(provider);request.setConfig("{\"appSecret\":\""+value+"\"}");request.setEnabled(true);request.setPriority(1);
        configs.saveConfig(request);
    }
    private TenantSecretAccessor accessor() {
        var settings=new HashMap<String,Object>(Map.of("tenantSecretRead",true,
                "tenantSecretServiceTypes",List.of("integration"),"tenantSecretFields",List.of("appSecret")));
        TenantSecretAccessorImpl.install(settings,1L,configs,json);return (TenantSecretAccessor)settings.get(TenantSecretAccessor.SETTINGS_KEY);
    }
    private void assertDatabase() throws Exception {
        DeclaredTestInfrastructure.assertSelected(dataSource, redisProperties);
    }
    @Test void actualEncryptedTenantConfigurationResolvesOnlyItsGrantedField() throws Exception {
        assertDatabase();context();String provider=provider();save(provider,"tenant","fixture-secret-value");
        var stored=mapper.getEffectiveConfig(1L,"integration",provider);
        assertNotNull(stored);
        assertTrue(stored.getConfig().contains("ENC:"));assertFalse(stored.getConfig().contains("fixture-secret-value"));
        assertFalse(configs.getConfigMasked(stored.getPid()).getConfig().contains("fixture-secret-value"));
        var cap=accessor();assertEquals("fixture-secret-value",cap.readCloudSecret("integration",provider,"appSecret"));
        assertThrows(SecurityException.class,()->cap.readCloudSecret("integration",provider,"password"));
        MetaContext.setContext(2L,2L,"other-tenant-buyer","Other");
        assertThrows(SecurityException.class,()->cap.readCloudSecret("integration",provider,"appSecret"));
    }
    @Test void scheduledReaderSeesUpdatesToTheEncryptedTenantSecretWithoutCommandContext() throws Exception {
        assertDatabase();
        context();
        String provider = provider();
        save(provider, "tenant", "first-fixture-value");
        var db = mock(BackgroundDataAccessor.class);
        when(db.query(1L, "customer_pcba_int_kingdee_connection", Map.of("customer_pcba_kd_status", "active")))
                .thenReturn(List.of(Map.of("customer_pcba_kd_app_secret_ref", "cloud-config:" + provider,
                        "customer_pcba_kd_auth_type", "app-secret")));
        var reader = TenantSecretAccessorImpl.forScheduledKingdee(1L, db, configs, json);
        var stored = mapper.getEffectiveConfig(1L, "integration", provider);
        MetaContext.clear();
        assertEquals("first-fixture-value", reader.readCloudSecret("integration", provider, "appSecret"));

        context();
        var change = new CloudConfigSaveRequest();
        change.setPid(stored.getPid());
        change.setConfigLevel("tenant");
        change.setServiceType("integration");
        change.setProviderCode(provider);
        change.setConfig("{\"appSecret\":\"rotated-fixture-value\"}");
        change.setEnabled(true);
        change.setPriority(1);
        configs.saveConfig(change);
        assertFalse(mapper.getEffectiveConfig(1L, "integration", provider).getConfig().contains("rotated-fixture-value"));
        MetaContext.clear();
        assertEquals("rotated-fixture-value", reader.readCloudSecret("integration", provider, "appSecret"));
    }
    @Test void actualPlatformDefaultCannotSupplyAMissingTenantSecret() throws Exception {
        assertDatabase();context();String provider=provider();save(provider,"platform","platform-fixture-secret");
        var effective=configs.getEffectiveConfig(1L,"integration",provider);
        assertEquals("platform",effective.getConfigLevel());assertNull(effective.getTenantId());
        assertThrows(SecurityException.class,()->accessor().readCloudSecret("integration",provider,"appSecret"));
    }
}
