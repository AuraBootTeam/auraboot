package com.auraboot.framework.runtime;

import com.auraboot.framework.application.config.RuntimeConfiguration;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.core.env.MapPropertySource;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import static com.auraboot.framework.runtime.RuntimeAdmission.Capability.*;
import static com.auraboot.framework.runtime.RuntimeAdmission.Intent.*;
import static org.assertj.core.api.Assertions.*;

class LocalRuntimeTest {
    @Test void oneProviderPerContextAndNoSharedMutableState() {
        try (var first = new AnnotationConfigApplicationContext(RuntimeConfiguration.class);
             var second = new AnnotationConfigApplicationContext(RuntimeConfiguration.class)) {
            var runtime = first.getBean(RuntimeLifecycle.class);
            assertThat(first.getBean(RuntimeAdmission.class)).isSameAs(runtime);
            assertThat(runtime.identity().roles()).containsExactlyInAnyOrder(RuntimeIdentity.Role.values());
            assertThat(runtime.identity().incarnation()).isNotEqualTo(second.getBean(RuntimeLifecycle.class).identity().incarnation());
            runtime.drain();
            assertThat(second.getBean(RuntimeLifecycle.class).snapshot().draining()).isFalse();
        }
    }

    @Test void rejectInvalidAssemblyBeforeEagerInitialization() {
        for (String scenario : new String[]{"cluster", "typo", "roles", "duplicate", "missing"}) {
            try (var context = new AnnotationConfigApplicationContext()) {
                AtomicBoolean initialized = new AtomicBoolean();
                context.registerBean("sentinel", Object.class, () -> {
                    initialized.set(true);
                    return new Object();
                });
                if (scenario.equals("missing")) {
                    context.register(RuntimeConfiguration.class, RemoveRuntime.class);
                } else {
                    context.register(RuntimeConfiguration.class);
                    if (scenario.equals("duplicate")) {
                        context.registerBean("other", LocalRuntime.class, LocalRuntime::new, definition -> definition.setPrimary(true));
                    } else {
                        var key = scenario.equals("roles") ? "aura.runtime.roles" : "aura.runtime.topology";
                        context.getEnvironment().getPropertySources().addFirst(new MapPropertySource("test", Map.of(key, scenario)));
                    }
                }
                assertThatThrownBy(context::refresh).isInstanceOf(IllegalStateException.class)
                        .hasMessageMatching(".*(Standalone runtime|LocalRuntime provider).*");
                assertThat(initialized).isFalse();
            }
        }
    }

    static class RemoveRuntime implements org.springframework.beans.factory.support.BeanDefinitionRegistryPostProcessor {
        @Override public void postProcessBeanDefinitionRegistry(
                org.springframework.beans.factory.support.BeanDefinitionRegistry registry) {
            registry.removeBeanDefinition("localRuntime");
        }
    }

    @Test void drainBetweenClaimAndStartRejectsAndUnknownNeedsProof() throws Exception {
        var runtime = new LocalRuntime();
        var pending = runtime.reserve(ASYNC_TASK).orElseThrow();
        var active = runtime.begin(OUTBOX).orElseThrow();
        assertThat(runtime.snapshot().reserved()).isOne();
        assertThat(runtime.snapshot().active()).isOne();
        assertThat(runtime.snapshot().oldestStartedAt()).isPresent();
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            pool.submit(runtime::drain).get();
        }
        var generation = runtime.snapshot().generation();
        runtime.drain();
        assertThat(runtime.snapshot().generation()).isEqualTo(generation);
        assertThat(runtime.evaluate(ASYNC_TASK, MAINTAIN_OWNED).allowed()).isTrue();
        assertThat(runtime.evaluate(PLUGIN_BACKGROUND, REGISTER).allowed()).isFalse();
        assertThat(runtime.reserve(SCHEDULER)).isEmpty();
        assertThat(pending.start()).isFalse();
        pending.unknown();
        pending.close();
        active.close();
        active.close();
        assertThat(runtime.snapshot().unknown()).isOne();
        assertThat(runtime.snapshot().drained()).isFalse();
        assertThatIllegalStateException().isThrownBy(runtime::resume);
        pending.resolve();
        assertThat(runtime.snapshot().drained()).isTrue();
        runtime.resume();
        assertThat(runtime.snapshot().generation()).isGreaterThan(generation);
        assertThat(pending.start()).isFalse();
        assertThat(runtime.evaluate(ASYNC_TASK, START_NEW).allowed()).isTrue();
    }

    @Test void rolesAndExpiryAreCheckedIncludingAtTheBoundary() {
        var clock = Clock.fixed(Instant.EPOCH, ZoneOffset.UTC);
        var roles = Set.of(RuntimeIdentity.Role.API);
        var api = new LocalRuntime(clock, roles, Instant.MAX);
        for (var capability : RuntimeAdmission.Capability.values()) {
            assertThat(api.evaluate(capability, REGISTER).reason()).isEqualTo(RuntimeAdmission.Reason.ROLE_DENIED);
            assertThat(api.begin(capability)).isEmpty();
        }
        var expired = new LocalRuntime(clock, Set.of(RuntimeIdentity.Role.WORKER), Instant.EPOCH);
        assertThat(expired.evaluate(ASYNC_TASK, START_NEW).reason()).isEqualTo(RuntimeAdmission.Reason.EXPIRED);
        assertThat(expired.evaluate(OUTBOX, MAINTAIN_OWNED).allowed()).isFalse();
    }
}
