package com.auraboot.framework.menu.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.dto.CustomUserDetails;
import com.auraboot.framework.auth.service.LoginGeneration;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Duration;
import java.time.LocalDate;
import java.util.Collection;
import java.util.Objects;
import java.util.function.Supplier;

/** Private read inputs for the authenticated shell only. Never store a visibility decision. */
@Component
public final class ShellReads {
    private record Actor(LoginGeneration.Stamp login, Long user, Long member, Long environment,
                         LocalDate day, String databaseDay, long navigation, long shell, long global) {}
    private record Key(Actor actor, String source, Object arguments) {}
    private record Scope(ShellReads owner, Actor actor, String tenantName, SpaceFacts spaces, LoginGeneration.HomeClock home) {}
    private static final class SpaceFacts { Boolean platformEntry; }

    /** Same live cross-space read as the switcher. Display only, never a permission decision. */
    public static void recordPlatformEntry(Long user, boolean present) {
        var scope = MetaContext.exists() ? current(MetaContext.getCurrentTenantId()) : null;
        if (scope != null && scope.actor().user().equals(user)) scope.spaces().platformEntry = present;
    }

    static boolean platformEntry(Long tenant, Long user, java.util.function.BooleanSupplier fallback) {
        var scope = current(tenant);
        if (scope == null || !scope.actor().user().equals(user) || scope.spaces().platformEntry == null)
            return fallback.getAsBoolean();
        return scope.spaces().platformEntry;
    }
    private static final ThreadLocal<Scope> CURRENT = new ThreadLocal<>();
    private final Cache<Key, Object> inputs = Caffeine.newBuilder()
            .maximumWeight(40000).weigher((Key key, Object value) ->
                    1 + (value instanceof Collection<?> rows ? rows.size() : 1)
                      + (key.arguments() instanceof Collection<?> args ? args.size() : 1))
            .expireAfterAccess(Duration.ofMinutes(5)).build();


    public <T> T initialize(Long tenant, Long user, Supplier<T> loader) {
        var authentication = SecurityContextHolder.getContext().getAuthentication();
        if (tenant == null || user == null || CURRENT.get() != null || !MetaContext.exists()
                || authentication == null || !authentication.isAuthenticated()
                || !(authentication.getPrincipal() instanceof CustomUserDetails principal)
                || principal.getAccessStamp() == null || principal.getAccessStamp().tenant() != tenant.longValue()
                || !user.equals(principal.getUserId()) || !user.equals(MetaContext.getCurrentUserId())
                || !tenant.equals(MetaContext.getCurrentTenantId()) || MetaContext.getCurrentMemberId() == null
                || TransactionSynchronizationManager.isActualTransactionActive()) return loader.get();
        var shell = principal.getShell();
        if (shell == null) return loader.get();
        Scope scope = new Scope(this, new Actor(principal.getAccessStamp(), user,
                MetaContext.getCurrentMemberId(), MetaContext.getCurrentEnvironmentId(), LocalDate.now(),
                shell.databaseDay(), shell.navigation(), shell.revision(), shell.global()), shell.tenantName(), new SpaceFacts(), shell.home());
        CURRENT.set(scope);
        try { return loader.get(); }
        finally { CURRENT.remove(); }
    }

    private static Scope current(Long tenant) {
        var scope = CURRENT.get();
        if (scope == null || tenant == null || !MetaContext.exists() || MetaContext.hasCommandPermitScope()
                || MetaContext.isTenantFilterBypassed() || MetaContext.isEnvFilterBypassed()
                || !tenant.equals(MetaContext.getCurrentTenantId())) return null;
        var a = scope.actor();
        return a.login().tenant() == tenant && a.user().equals(MetaContext.getCurrentUserId())
                && a.member().equals(MetaContext.getCurrentMemberId())
                && Objects.equals(a.environment(), MetaContext.getCurrentEnvironmentId()) ? scope : null;
    }

    public static String tenantName(Long tenant, Supplier<String> fallback) {
        var scope = current(tenant);
        return scope == null ? fallback.get() : scope.tenantName();
    }

    public static long navigation(Long tenant, java.util.function.LongSupplier fallback) {
        var scope = current(tenant);
        return scope == null ? fallback.getAsLong() : scope.actor().navigation();
    }

    public enum HomeInput { BOOTSTRAP, LAYOUT, SPACES }

    private final Cache<Key, Object> homeInputs = Caffeine.newBuilder()
            .maximumWeight(16 * 1024 * 1024).weigher((Key key, Object value) ->
                    256 + (value instanceof byte[] data ? data.length :
                            value instanceof Collection<?> rows ? rows.size() * 512 : 128))
            .expireAfterAccess(Duration.ofMinutes(5)).build();

    /** Separate version vectors prevent a layout edit from evicting navigation or space facts. */
    @SuppressWarnings("unchecked")
    public static <T> T home(Long tenant, Long user, HomeInput source, Supplier<T> loader) {
        var scope = current(tenant);
        if (scope == null || scope.home() == null || scope.home().ready() == 0
                || !scope.actor().user().equals(user) || !user.equals(scope.home().user())
                || TransactionSynchronizationManager.isActualTransactionActive()) return loader.get();
        var clock = scope.home();
        var revision = switch (source) {
            case BOOTSTRAP -> java.util.List.of(clock.ready(), clock.bootstrap());
            case LAYOUT -> java.util.List.of(clock.ready(), clock.layout());
            case SPACES -> java.util.List.of(clock.ready(), clock.spaces(), clock.memberships());
        };
        var key = new Key(scope.actor(), source.name(), revision);
        return (T) scope.owner().homeInputs.get(key, ignored -> loader.get());
    }

    /** Callers keep mapper rows private and project new DTOs on every invocation. */
    @SuppressWarnings("unchecked")
    public static <T> T read(Long tenant, String source, Object args, Supplier<T> loader) {
        var scope = current(tenant);
        if (scope == null || TransactionSynchronizationManager.isActualTransactionActive()) return loader.get();
        var key = new Key(scope.actor(), source, args);
        return (T) scope.owner().inputs.get(key, ignored -> loader.get());
    }
}
