package com.auraboot.framework.application;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.util.UlidGenerator;
import com.auraboot.framework.plugin.pf4j.AuraPluginManager;
import com.auraboot.framework.runtime.RuntimeAdmission;
import com.auraboot.framework.runtime.RuntimeLifecycle;
import com.auraboot.framework.saas.config.service.SystemConfigService;
import com.auraboot.framework.saas.constant.SystemConfigKeys;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.*;

@SpringBootTest(classes = TestApplication.class)
@ActiveProfiles("integration-test")
class StandaloneRuntimeIT {
    @Autowired JdbcTemplate jdbc;
    @Autowired TransactionTemplate transaction;
    @Autowired AuraPluginManager plugins;
    @Autowired SystemConfigService settings;
    @Autowired RuntimeLifecycle runtime;
    @Autowired RuntimeAdmission admission;

    @BeforeEach void requireIsolatedDatabase() {
        String expected = System.getenv("TEST_EXPECTED_DATABASE");
        assertThat(expected).isNotBlank().isEqualTo(System.getenv("POSTGRES_DB"));
        assertThat(jdbc.queryForObject("SELECT current_database()", String.class)).isEqualTo(expected);
        MetaContext.setContext(991000001L, 991000002L, "runtime-user", "runtime-user");
    }

    @AfterEach void clear() {
        MetaContext.clear();
    }

    @Test void sharedBackendGuardSeesOtherEnabledTenantsOnly() {
        assertThat(runtime).isSameAs(admission);
        String plugin = "shared-" + UlidGenerator.generate();
        transaction.executeWithoutResult(status -> {
            status.setRollbackOnly();
            for (long tenant : new long[]{991000001L, 991000003L}) {
                jdbc.update("""
                        INSERT INTO ab_plugin(id,pid,tenant_id,plugin_id,namespace,version,status,manifest,has_backend)
                        VALUES (?, ?, ?, ?, ?, '1.0.0', 'enabled', '{}'::jsonb, true)
                        """, -tenant, UlidGenerator.generate(), tenant, plugin, plugin);
            }
            assertThat(plugins.isSharedBackend(plugin)).isTrue();
            assertThatIllegalStateException().isThrownBy(() -> plugins.requireExclusiveBackend(plugin));
            jdbc.update("UPDATE ab_plugin SET status='disabled' WHERE tenant_id=? AND plugin_id=?", 991000003L, plugin);
            assertThat(plugins.isSharedBackend(plugin)).isFalse();
            assertThat(MetaContext.isTenantFilterBypassed()).isFalse();
        });
    }

    @Test void outerRollbackCannotPublishTemporarySetting() {
        String key = SystemConfigKeys.SYSTEM_PLATFORM_NAME;
        var original = settings.get(key);
        transaction.executeWithoutResult(status -> {
            status.setRollbackOnly();
            settings.initialize(key, "uncommitted-runtime-name", "system", "string", "", false);
            assertThat(settings.get(key)).contains("uncommitted-runtime-name");
        });
        assertThat(settings.get(key)).isEqualTo(original);
    }
}
