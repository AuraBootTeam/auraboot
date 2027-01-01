package com.auraboot.framework.application.config;

import com.auraboot.framework.runtime.LocalRuntime;
import com.auraboot.framework.runtime.RuntimeAdmission;
import org.springframework.beans.factory.config.BeanFactoryPostProcessor;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;

import java.util.Arrays;

/** Verify the standalone host before eager beans, plugin discovery or scheduled registration. */
@Configuration(proxyBeanMethods = false)
public class RuntimeConfiguration {
    @Bean
    static BeanFactoryPostProcessor runtimeAssemblyGuard(Environment environment) {
        return factory -> {
            String topology = environment.getProperty("aura.runtime.topology", "local");
            if (!("local".equalsIgnoreCase(topology) || "standalone".equalsIgnoreCase(topology))
                    || environment.containsProperty("aura.runtime.roles")
                    || environment.containsProperty("aura.runtime.roles[0]")) {
                throw new IllegalStateException("Standalone runtime requires local topology and unpartitioned roles");
            }
            for (var type : java.util.List.of(
                    com.auraboot.framework.scheduler.service.TriggerSink.class,
                    com.auraboot.framework.meta.service.AsyncTaskDispatcher.class,
                    com.auraboot.framework.auth.service.RateLimitProvider.class)) {
                var candidates = factory.getBeanNamesForType(type, true, false);
                if (candidates.length > 1) {
                    throw new IllegalStateException("Duplicate " + type.getSimpleName() + ": " + Arrays.toString(candidates));
                }
            }
            String[] providers = factory.getBeanNamesForType(RuntimeAdmission.class, true, false);
            if (providers.length != 1 || !factory.isTypeMatch(providers[0], LocalRuntime.class)) {
                throw new IllegalStateException("Expected one LocalRuntime provider, found " + Arrays.toString(providers));
            }
        };
    }

    @Bean
    LocalRuntime localRuntime() {
        return new LocalRuntime();
    }
}
