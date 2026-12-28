package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.entity.Permission;
import com.auraboot.framework.permission.mapper.PermissionMapper;
import com.auraboot.framework.permission.service.SnapshotTransactionMemo;
import com.auraboot.framework.auth.service.LoginGeneration;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import com.auraboot.framework.rbac.entity.Role;
import com.auraboot.framework.rbac.entity.UserRole;
import com.auraboot.framework.rbac.mapper.RoleMapper;
import com.auraboot.framework.rbac.mapper.RolePermissionMapper;
import com.auraboot.framework.rbac.mapper.UserRoleMapper;
import com.auraboot.framework.rbac.service.MemberRoleContributor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.stereotype.Component;

import java.time.LocalDate;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Supplier;

/**
 * Security-sensitive permission snapshots backed by the dedicated short-lived permission cache.
 *
 * <p>This component deliberately uses {@link Cache#get(Object, java.util.concurrent.Callable)}
 * instead of proxy-based {@code @Cacheable} methods. Permission checks frequently call one another
 * inside the same service and Spring self-invocation bypasses cache annotations. Atomic cache loads
 * also collapse concurrent misses for the same tenant and subject into a single database load.
 *
 * <p>The cache hierarchy is:
 *
 * <pre>
 * tenant permission catalog (code -&gt; definition, including negative lookups)
 * tenant user roles
 * tenant role permissions for the current date
 * tenant effective user permission snapshot for the current date
 * </pre>
 *
 * <p>Date-sensitive keys prevent grants with {@code effective_date}/{@code expiry_date} from being
 * reused across a date boundary even when their five-minute cache entry still exists.
 */
@Slf4j
@Component
public class PermissionSnapshotCache {
    @org.springframework.beans.factory.annotation.Autowired
    private com.auraboot.framework.permission.service.RuntimeAccessReads runtimeAccess;


    public static final String PERMISSION_CATALOG_CACHE = "permission-catalog";
    public static final String USER_ROLE_CACHE = "user-role-snapshots";
    public static final String ROLE_PERMISSION_CACHE = "role-permission-snapshots";
    public static final String BASELINE_ROLE_CACHE = "baseline-role-snapshots";
    public static final String EFFECTIVE_PERMISSION_CACHE = "user-permissions";
    /** Annotation-cached region this class never loads itself, but the sweep must cover. */
    public static final String DATA_SCOPE_CONDITION_CACHE = "dataScopeCondition";

    private static final String BASELINE_ROLE_CODE = "tenant_member";

    private final ThreadLocal<Map<FreshLookupKey, Object>> freshReadValues = new ThreadLocal<>();

    /**
     * Host-only, thread-bound fresh reads through the same loaders. No shared cache is read or
     * populated in this scope. Loader results are reused only within this callback; an explicit
     * nested callback starts fresh and restores its parent on exit. This does not change
     * transaction visibility or contributor caches.
     */
    public <T> T withFreshReads(Supplier<T> read) {
        Objects.requireNonNull(read, "read");
        Map<FreshLookupKey, Object> previous = freshReadValues.get();
        freshReadValues.set(new LinkedHashMap<>());
        try { return read.get(); }
        finally {
            if (previous == null) freshReadValues.remove();
            else freshReadValues.set(previous);
        }
    }

    private final PermissionMapper permissionMapper;
    private final UserRoleMapper userRoleMapper;
    private final RolePermissionMapper rolePermissionMapper;
    private final RoleMapper roleMapper;
    private final List<MemberRoleContributor> memberRoleContributors;
    private final CacheManager cacheManager;

    public PermissionSnapshotCache(
            PermissionMapper permissionMapper,
            UserRoleMapper userRoleMapper,
            RolePermissionMapper rolePermissionMapper,
            RoleMapper roleMapper,
            List<MemberRoleContributor> memberRoleContributors,
            @Qualifier("permissionCacheManager") CacheManager cacheManager) {
        this.permissionMapper = permissionMapper;
        this.userRoleMapper = userRoleMapper;
        this.rolePermissionMapper = rolePermissionMapper;
        this.roleMapper = roleMapper;
        this.memberRoleContributors = memberRoleContributors == null ? List.of() : List.copyOf(memberRoleContributors);
        this.cacheManager = cacheManager;
    }

    public Set<Long> getEffectivePermissionIds(Long tenantId, Long userId, Long memberId) {
        if (tenantId == null || userId == null || memberId == null) {
            return Collections.emptySet();
        }
        LocalDate today = LocalDate.now();
        EffectivePermissionKey key = new EffectivePermissionKey(
                tenantId, userId, today, contributorDiscriminator(memberId, tenantId));
        return getOrLoad(EFFECTIVE_PERMISSION_CACHE, key,
                () -> loadEffectivePermissionIds(tenantId, userId, memberId, today));
    }

    public Long resolvePermissionId(Long tenantId, String permissionCode) {
        Permission permission = resolvePermissionDefinition(tenantId, permissionCode);
        return permission == null ? null : permission.getId();
    }

    /**
     * Resolve a permission definition from the tenant catalog.
     *
     * <p>The complete catalog is loaded atomically on the first lookup. This is intentional: policy
     * evaluation probes several backward-compatible permission-code candidates per request, most
     * of which do not exist. A per-code cache would still execute one SQL statement for every cold
     * negative lookup, while the catalog turns the whole candidate loop into a single tenant query.
     * Callers must treat the returned entity as read-only.
     */
    public Permission resolvePermissionDefinition(Long tenantId, String permissionCode) {
        if (tenantId == null || permissionCode == null || permissionCode.isBlank()) {
            return null;
        }
        String normalized = normalizePermissionCode(permissionCode);
        if (freshReadValues.get() != null) {
            var aliases = (AliasDefinitions) freshReadValues.get().get(
                    new FreshLookupKey(PERMISSION_CATALOG_CACHE, new OrdinaryAliases(tenantId)));
            if (aliases != null && aliases.codes().contains(normalized)) {
                return aliases.definitions().get(normalized);
            }
            // A single-code lookup already returns the latest live definition (including domains).
            // Reuse a loaded catalog, but avoid loading every domain for each writable decision.
            var domainKey = new FreshLookupKey(PERMISSION_CATALOG_CACHE, new DomainCatalogKey(tenantId));
            PermissionCatalog domains = SnapshotTransactionMemo.isActive()
                    ? getDomainPermissionCatalog(tenantId) : (PermissionCatalog) freshReadValues.get().get(domainKey);
            if (domains != null) {
                Permission domain = domains.definitionsByNormalizedCode().get(normalized);
                if (domain != null) return domain;
            }
            return getOrLoad(PERMISSION_CATALOG_CACHE, new PermissionDefinitionKey(tenantId, normalized),
                    () -> permissionMapper.findByTenantIdAndCode(tenantId, normalized));
        }
        return getPermissionCatalog(tenantId).definitionsByNormalizedCode().get(normalized);
    }

    /** Start a root write decision with current SQL state, then reuse that definition only in this callback. */
    public <T> T withDeclaredWriteOwner(Long tenantId, String code, java.util.function.Function<Permission, T> decide) {
        return withFreshReads(() -> {
            if (tenantId == null || code == null || code.isBlank() || SnapshotTransactionMemo.isActive())
                return decide.apply(resolvePermissionDefinition(tenantId, code));
            String normalized = normalizePermissionCode(code);
            Permission owner = getOrLoad(PERMISSION_CATALOG_CACHE, new PermissionDefinitionKey(tenantId, normalized),
                    () -> permissionMapper.findDeclaredWriteOwner(tenantId, normalized));
            return decide.apply(owner);
        });
    }

    public Set<String> resolvePermissionCodes(Long tenantId, Set<Long> permissionIds) {
        if (tenantId == null || permissionIds == null || permissionIds.isEmpty()) {
            return Collections.emptySet();
        }
        Set<String> result = new LinkedHashSet<>();
        getPermissionCatalog(tenantId).codesById().forEach((id, code) -> {
            if (permissionIds.contains(id)) {
                result.add(code);
            }
        });
        return Collections.unmodifiableSet(result);
    }

    /**
     * Resolve the effective permission IDs for one role, including the implicit tenant-member
     * baseline used by normal runtime authorization.
     *
     * <p>This projection is intentionally role-only: it does not create a synthetic user or alter
     * the request identity. Callers must tenant-validate the role before invoking it.
     */
    public Set<Long> getEffectiveRolePermissionIds(Long tenantId, Long roleId) {
        if (tenantId == null || roleId == null) {
            return Collections.emptySet();
        }
        LocalDate today = LocalDate.now();
        LinkedHashSet<Long> effective = new LinkedHashSet<>(
                getRolePermissionIds(tenantId, roleId, today));
        Long baselineRoleId = getBaselineRoleId(tenantId);
        if (baselineRoleId != null && !baselineRoleId.equals(roleId)) {
            effective.addAll(getRolePermissionIds(tenantId, baselineRoleId, today));
        }
        return Collections.unmodifiableSet(effective);
    }

    public void evictUser(Long tenantId, Long userId) {
        if (tenantId == null || userId == null) {
            return;
        }
        cache(USER_ROLE_CACHE).evict(new UserRoleKey(tenantId, userId, LocalDate.now()));
        // Contributor discriminators are member-source dependent and cannot be reconstructed from
        // a user id alone. This cache is intentionally small and short-lived.
        cache(EFFECTIVE_PERMISSION_CACHE).clear();
    }

    public void evictRole(Long tenantId, Long roleId) {
        if (tenantId != null && roleId != null) {
            cache(ROLE_PERMISSION_CACHE)
                    .evict(new RolePermissionKey(tenantId, roleId, LocalDate.now()));
        }
        if (tenantId != null) {
            // Role creation/deletion can change the implicit tenant_member
            // baseline. Cached negative lookups must not survive that change,
            // otherwise a tenant initialized after its first permission check
            // remains permanently role-less until the cache TTL expires.
            cache(BASELINE_ROLE_CACHE).evict(new BaselineRoleKey(tenantId));
        }
        // A role grant can affect many users, and the implicit baseline role has no membership rows.
        // Clearing this small, short-lived projection is safer than attempting an incomplete fan-out.
        cache(EFFECTIVE_PERMISSION_CACHE).clear();
    }

    public void evictPermissionCatalog(Long tenantId) {
        if (tenantId != null) {
            cache(PERMISSION_CATALOG_CACHE).evict(new PermissionCatalogKey(tenantId));
        }
    }

    public void clearPermissionCatalogs() {
        cache(PERMISSION_CATALOG_CACHE).clear();
    }

    public void clearAll() {
        cache(PERMISSION_CATALOG_CACHE).clear();
        cache(USER_ROLE_CACHE).clear();
        cache(ROLE_PERMISSION_CACHE).clear();
        cache(BASELINE_ROLE_CACHE).clear();
        cache(EFFECTIVE_PERMISSION_CACHE).clear();
        // The manual sweep promises full permission-cache freshness; dataScopeCondition
        // lives in the same manager and must not survive an out-of-band repair.
        cache(DATA_SCOPE_CONDITION_CACHE).clear();
    }

    private Set<Long> loadEffectivePermissionIds(
            Long tenantId, Long userId, Long memberId, LocalDate today) {
        List<Long> roleIds = getUserRoleIds(tenantId, userId, memberId);
        LinkedHashSet<Long> effective = new LinkedHashSet<>();
        for (Long roleId : roleIds) {
            effective.addAll(getRolePermissionIds(tenantId, roleId, today));
        }

        Long baselineRoleId = getBaselineRoleId(tenantId);
        if (baselineRoleId != null && !roleIds.contains(baselineRoleId)) {
            effective.addAll(getRolePermissionIds(tenantId, baselineRoleId, today));
        }

        log.debug("Resolved permission snapshot: tenantId={}, userId={}, memberId={}, roles={}, permissions={}",
                tenantId, userId, memberId, roleIds.size(), effective.size());
        return Collections.unmodifiableSet(effective);
    }

    /**
     * Resolve the current tenant member's role IDs from the shared authorization snapshot.
     *
     * <p>This method is also used by record-level policy evaluation. Without sharing this layer,
     * every backward-compatible permission-code candidate would re-query the same user-role rows.
     */
    public List<Long> getUserRoleIds(Long tenantId, Long userId, Long memberId) {
        if (tenantId == null || userId == null || memberId == null) {
            return List.of();
        }
        LocalDate today = LocalDate.now();
        UserRoleKey key = new UserRoleKey(tenantId, userId, today);
        List<Long> directRoleIds = getOrLoad(USER_ROLE_CACHE, key, () -> {
            List<UserRole> rows = userRoleMapper.findEffectiveByMemberIdAndTenantId(memberId, tenantId, today);
            if (rows == null || rows.isEmpty()) {
                return List.of();
            }
            return rows.stream()
                        .map(UserRole::getRoleId)
                        .filter(Objects::nonNull)
                        .distinct()
                        .toList();
        });
        LinkedHashSet<Long> roleIds = new LinkedHashSet<>(directRoleIds);
        for (MemberRoleContributor contributor : memberRoleContributors) {
            List<Long> contributed = contributor.findRoleIds(memberId, tenantId);
            if (contributed != null) {
                contributed.stream().filter(Objects::nonNull).forEach(roleIds::add);
            }
        }
        return roleIds.isEmpty() ? List.of() : List.copyOf(roleIds);
    }

    /** A relational projection alone is insufficient when application roles are contributed. */
    public boolean hasMemberRoleContributors() {
        return !memberRoleContributors.isEmpty();
    }

    private String contributorDiscriminator(Long memberId, Long tenantId) {
        if (memberRoleContributors.isEmpty()) {
            return "";
        }
        return memberRoleContributors.stream()
                .map(contributor -> Objects.toString(contributor.cacheDiscriminator(memberId, tenantId), ""))
                .reduce((left, right) -> left + "|" + right)
                .orElse("");
    }

    private Set<Long> getRolePermissionIds(Long tenantId, Long roleId, LocalDate today) {
        RolePermissionKey key = new RolePermissionKey(tenantId, roleId, today);
        return getOrLoad(ROLE_PERMISSION_CACHE, key, () -> {
            Set<Long> permissionIds = rolePermissionMapper.findPermissionIdsByRole(roleId);
            if (permissionIds == null || permissionIds.isEmpty()) {
                return Set.of();
            }
            return Collections.unmodifiableSet(new LinkedHashSet<>(permissionIds));
        });
    }

    private Long getBaselineRoleId(Long tenantId) {
        BaselineRoleLookup lookup = getOrLoad(
                BASELINE_ROLE_CACHE,
                new BaselineRoleKey(tenantId),
                () -> {
                    Role role = roleMapper.findByTenantIdAndCode(tenantId, BASELINE_ROLE_CODE);
                    return new BaselineRoleLookup(role == null ? null : role.getId());
                });
        return lookup.roleId();
    }

    /**
     * The catalog is tenant-scoped: permission definitions are owned by the tenant whose
     * import/publish created them, and resolving a code to another tenant's newest row
     * silently invalidates that tenant's role bindings.
     */
    private PermissionCatalog getPermissionCatalog(Long tenantId) {
        return getOrLoad(PERMISSION_CATALOG_CACHE, new PermissionCatalogKey(tenantId),
                () -> catalog(permissionMapper.findResolvableDefinitions(tenantId)));
    }

    private LoginGeneration.Stamp currentStamp(Object key) {
        var auth = org.springframework.security.core.context.SecurityContextHolder.getContext().getAuthentication();
        if (MetaContext.exists() && key instanceof TenantKey scoped && java.util.Objects.equals(scoped.tenantId(), MetaContext.getCurrentTenantId())
                && auth != null && auth.getPrincipal() instanceof com.auraboot.framework.auth.dto.CustomUserDetails principal
                && principal.getAccessStamp() != null
                && java.util.Objects.equals(MetaContext.getCurrentTenantId(), principal.getAccessStamp().tenant())
                && java.util.Objects.equals(MetaContext.getCurrentUserId(), principal.getUserId())) {
            return principal.getAccessStamp();
        }
        return null;
    }

    /** A stamp miss in a write cannot populate the shared catalog. Batch only that case. */
    public boolean shouldBatchWritableAliases() {
        if (freshReadValues.get() != null || !MetaContext.exists()
                || !TransactionSynchronizationManager.isActualTransactionActive()
                || TransactionSynchronizationManager.isCurrentTransactionReadOnly()) return false;
        Integer isolation = TransactionSynchronizationManager.getCurrentTransactionIsolationLevel();
        if (isolation == null || (isolation != TransactionDefinition.ISOLATION_REPEATABLE_READ
                && isolation != TransactionDefinition.ISOLATION_SERIALIZABLE)) return false;
        var key = new PermissionCatalogKey(MetaContext.getCurrentTenantId());
        var stamp = currentStamp(key);
        if (stamp == null) return false;
        var entry = cache(PERMISSION_CATALOG_CACHE).get(key);
        return entry == null || !(entry.get() instanceof Stamped hit) || !stamp.equals(hit.stamp());
    }

    /** Prime just this decision. Never share a writable transaction's grants between decisions. */
    public void primeOrdinaryAliases(Long tenantId, String model, String action, List<String> codes) {
        if (tenantId == null || freshReadValues.get() == null || SnapshotTransactionMemo.isActive()
                || codes.size() != 3 || !codes.equals(com.auraboot.framework.permission.engine.evaluator
                        .PermissionCodeCandidates.forResourceAction(model, action))) return;
        var aliases = codes.stream().map(this::normalizePermissionCode).toList();
        // Same newest-live-code rule as domain resolution, including ordinary replacements.
        // Only this decision sees the aliases. Load the domain catalog lazily if policy asks.
        var definitions = catalog(permissionMapper.findLatestByCodes(tenantId, aliases)).definitionsByNormalizedCode();
        freshReadValues.get().put(new FreshLookupKey(PERMISSION_CATALOG_CACHE,
                new OrdinaryAliases(tenantId)), new AliasDefinitions(aliases, definitions));
    }

    private record OrdinaryAliases(Long tenantId) {}
    private record AliasDefinitions(List<String> codes, Map<String, Permission> definitions) {}

    private PermissionCatalog getDomainPermissionCatalog(Long tenantId) {
        if (freshReadValues.get() == null) {
            // A background command can run without a fresh-read scope. Never publish or
            // reuse a mutable transaction's catalog. The domain query also checks for
            // newer non-domain definitions that shadow a grant.
            if (org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()
                    && !SnapshotTransactionMemo.isActive()) {
                return catalog(permissionMapper.findResolvableDomainDefinitions(tenantId));
            }
            return getPermissionCatalog(tenantId);
        }
        return getOrLoad(PERMISSION_CATALOG_CACHE, new DomainCatalogKey(tenantId),
                () -> catalog(definitions(tenantId, new DomainCatalogKey(tenantId),
                        () -> permissionMapper.findResolvableDomainDefinitions(tenantId))));
    }

    private static PermissionCatalog catalog(List<Permission> permissions) {
        if (permissions == null || permissions.isEmpty()) return new PermissionCatalog(Map.of(), Map.of());
        Map<String, Permission> definitionsByCode = new LinkedHashMap<>();
        Map<Long, String> codesById = new LinkedHashMap<>();
        for (Permission permission : permissions) {
            if (permission == null || permission.getId() == null || permission.getCode() == null) continue;
            // Both queries preserve the original newest-first resolution, including archived rows.
            definitionsByCode.putIfAbsent(permission.getCode().toLowerCase(Locale.ROOT), permission);
            codesById.putIfAbsent(permission.getId(), permission.getCode());
        }
        return new PermissionCatalog(Collections.unmodifiableMap(definitionsByCode), Collections.unmodifiableMap(codesById));
    }

    // Only memoize published definitions. Membership, field grants, conditions and record
    // decisions remain per evaluation. A command can add effects even for the same model.
    private record ReadCodes(Long tenant, String model) {}
    private record ReadOwnership(Long tenant, String model) {}
    private record DomainLevels(Long tenant, String code) {}

    private boolean ordinarySnapshot(Long tenant) {
        return tenant != null && freshReadValues.get() != null && SnapshotTransactionMemo.isActive()
                && !MetaContext.hasCommandPermitScope();
    }

    public List<String> domainPermissionAlternatives(Long tenantId, String code) {
        if (ordinarySnapshot(tenantId)) {
            return SnapshotTransactionMemo.get(new DomainLevels(tenantId, code),
                    () -> resolveDomainPermissionAlternatives(tenantId, code));
        }
        return resolveDomainPermissionAlternatives(tenantId, code);
    }

    private List<String> resolveDomainPermissionAlternatives(Long tenantId, String code) {
        var required = resolvePermissionDefinition(tenantId, code);
        if (com.auraboot.framework.permission.service.DomainPermissionPolicy.models(required).isEmpty()) return List.of(code);
        var levels = List.of("read", "write", "manage");
        return getDomainPermissionCatalog(tenantId).domainCandidates().stream()
                .filter(permission -> !com.auraboot.framework.permission.service.DomainPermissionPolicy.models(permission).isEmpty()
                    && java.util.Objects.equals(required.getResourceCode(), permission.getResourceCode())
                    && levels.indexOf(permission.getAction()) >= levels.indexOf(required.getAction()))
                .map(Permission::getCode).distinct().sorted().toList();
    }

    public boolean hasDomainModel(Long tenantId, String model) {
        if (ordinarySnapshot(tenantId)) {
            return SnapshotTransactionMemo.get(new ReadOwnership(tenantId, model),
                    () -> resolveHasDomainModel(tenantId, model));
        }
        return resolveHasDomainModel(tenantId, model);
    }

    private boolean resolveHasDomainModel(Long tenantId, String model) {
        return getDomainPermissionCatalog(tenantId).domainCandidates().stream()
                .anyMatch(permission -> com.auraboot.framework.permission.service.DomainPermissionPolicy.owns(permission, model));
    }

    /** Published domain policies replace model-operation grants only for explicitly owned resources. */
    public List<String> resourcePermissionCodes(Long tenantId, String model, String action) {
        if ("read".equals(action) && ordinarySnapshot(tenantId)) {
            return SnapshotTransactionMemo.get(new ReadCodes(tenantId, model),
                    () -> resolveResourcePermissionCodes(tenantId, model, action));
        }
        return resolveResourcePermissionCodes(tenantId, model, action);
    }

    private List<String> resolveResourcePermissionCodes(Long tenantId, String model, String action) {
        var policies = getDomainPermissionCatalog(tenantId).domainCandidates().stream()
                .filter(permission -> com.auraboot.framework.permission.service.DomainPermissionPolicy.owns(permission, model)).toList();
        if (policies.isEmpty() || "read".equals(action) && policies.stream().anyMatch(permission ->
                permission.getExtension() instanceof Map<?,?> extension
                && extension.get("dataControlledReads") instanceof List<?> protectedModels && protectedModels.contains(model)))
            return ordinaryCandidates(tenantId, model, action);
        var effects = policies.stream().filter(permission ->
                com.auraboot.framework.permission.service.DomainPermissionPolicy.isCurrentCommandMutation(permission, model, action))
                .map(Permission::getCode).distinct().toList();
        if (!effects.isEmpty()) return effects;
        var allowed = policies.stream().filter(permission -> com.auraboot.framework.permission.service.DomainPermissionPolicy.permits(permission, model, action)).toList();
        var levels = List.of("read", "write", "manage");
        Map<String,Integer> minimum = new java.util.HashMap<>();
        allowed.forEach(permission -> minimum.merge(permission.getResourceCode(), levels.indexOf(permission.getAction()), Math::min));
        // Resolve inheritance from one required level, so a higher level cannot bypass an explicit
        // deny of the required operation by being evaluated as an independent alternative.
        return allowed.stream().filter(permission -> minimum.get(permission.getResourceCode()) == levels.indexOf(permission.getAction()))
                .map(Permission::getCode).distinct().sorted().toList();
    }

    private record ReadAliases(Long tenantId, List<String> codes) {}

    private List<String> ordinaryCandidates(Long tenantId, String model, String action) {
        var candidates = com.auraboot.framework.permission.engine.evaluator.PermissionCodeCandidates
                .forResourceAction(model, action);
        if (tenantId == null || !"read".equals(action) || candidates.size() < 2
                || freshReadValues.get() == null || !SnapshotTransactionMemo.isActive()) return candidates;
        // Only the existing fallback policy may evaluate a wildcard. Never add it to the candidates.
        var codes = java.util.stream.Stream.concat(candidates.stream(), java.util.stream.Stream.of("*"))
                .map(this::normalizePermissionCode).distinct().toList();
        SnapshotTransactionMemo.get(new ReadAliases(tenantId, codes), () -> {
            Map<String, Permission> rows = new LinkedHashMap<>();
            for (var row : definitions(tenantId, new ReadAliases(tenantId, codes),
                    () -> permissionMapper.findLatestByCodes(tenantId, codes)))
                rows.put(normalizePermissionCode(row.getCode()), row);
            for (var code : codes)
                getOrLoad(PERMISSION_CATALOG_CACHE, new PermissionDefinitionKey(tenantId, code),
                        () -> rows.get(code));
            return true;
        });
        return candidates;
    }

    // Permission definitions are mutable. Do not hand a cached instance to an evaluator.
    private List<Permission> definitions(Long tenant, Object key, Supplier<List<Permission>> loader) {
        if (runtimeAccess == null || !ordinarySnapshot(tenant)) return loader.get();
        var rows = runtimeAccess.read(tenant, key, loader);
        return rows.stream().map(source -> {
            var copy = new Permission();
            org.springframework.beans.BeanUtils.copyProperties(source, copy);
            copy.setExtension(copyJson(source.getExtension()));
            copy.setDataScopeConfig(copyJson(source.getDataScopeConfig()));
            copy.setPolicySchema(copyJson(source.getPolicySchema()));
            copy.setTags(source.getTags() == null ? null : source.getTags().clone());
            return copy;
        }).toList();
    }

    private Object copyJson(Object value) {
        if (value instanceof Map<?, ?> map) {
            Map<Object, Object> copy = new LinkedHashMap<>();
            map.forEach((key, item) -> copy.put(key, copyJson(item)));
            return copy;
        }
        if (value instanceof List<?> list) return list.stream().map(this::copyJson).toList();
        if (value instanceof com.fasterxml.jackson.databind.JsonNode node) return node.deepCopy();
        return value;
    }

    private String normalizePermissionCode(String permissionCode) {
        return permissionCode.toLowerCase(Locale.ROOT);
    }

    private Cache cache(String cacheName) {
        Cache cache = cacheManager.getCache(cacheName);
        if (cache == null) {
            throw new IllegalStateException("Required permission cache is not configured: " + cacheName);
        }
        return cache;
    }

    @SuppressWarnings("unchecked")
    private <T> T getOrLoad(String cacheName, Object key, Supplier<T> loader) {
        FreshLookupKey lookup = new FreshLookupKey(cacheName, key);
        // A read-only snapshot transaction cannot see different data for a repeated lookup; one read answers all.
        return SnapshotTransactionMemo.get(lookup, () -> load(cacheName, key, loader, lookup));
    }

    @SuppressWarnings("unchecked")
    private <T> T load(String cacheName, Object key, Supplier<T> loader, FreshLookupKey lookup) {
        Map<FreshLookupKey, Object> values = freshReadValues.get();
        if (values != null) {
            if (values.containsKey(lookup)) return (T) values.get(lookup);
            T loaded = loader.get();
            values.put(lookup, loaded);
            return loaded;
        }
        var stamp = currentStamp(key);
        if (stamp != null) {
            var region = cache(cacheName);
            var existing = region.get(key);
            if (existing != null && existing.get() instanceof Stamped entry && stamp.equals(entry.stamp()))
                return (T) entry.value();
            var loaded = loader.get();
            if (!org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive())
                region.put(key, new Stamped(stamp, loaded));
            return loaded;
        }
        var region = cache(cacheName);
        var existing = region.get(key);
        if (existing != null && existing.get() instanceof Stamped) return loader.get();
        Object loaded = region.get(key, loader::get);
        return loaded instanceof Stamped ? loader.get() : (T) loaded;
    }

    private interface TenantKey { Long tenantId(); }

    private record Stamped(com.auraboot.framework.auth.service.LoginGeneration.Stamp stamp, Object value) {}
    private record FreshLookupKey(String cacheName, Object key) {
    }

    private record PermissionDefinitionKey(Long tenantId, String normalizedCode) implements TenantKey {
    }

    private record DomainCatalogKey(Long tenantId) implements TenantKey {
    }

    private record PermissionCatalogKey(Long tenantId) implements TenantKey {
    }

    private record PermissionCatalog(
            Map<String, Permission> definitionsByNormalizedCode,
            Map<Long, String> codesById,
            List<Permission> domainCandidates) {
        private PermissionCatalog(Map<String, Permission> definitions, Map<Long, String> codes) {
            // Keep malformed policies for fail-closed validation. Command authority, grants and
            // record scopes still depend on the invocation and are never stored in this list.
            this(definitions, codes, definitions.values().stream()
                    .filter(p -> p.getExtension() instanceof Map<?, ?> extension
                            && (extension.containsKey("domainModels") || extension.containsKey("commandEffects")))
                    .toList());
        }
    }

    private record UserRoleKey(Long tenantId, Long userId, LocalDate effectiveDate) implements TenantKey {
    }

    private record RolePermissionKey(Long tenantId, Long roleId, LocalDate effectiveDate) implements TenantKey {
    }

    private record BaselineRoleKey(Long tenantId) implements TenantKey {
    }

    private record EffectivePermissionKey(
            Long tenantId, Long userId, LocalDate effectiveDate, String contributorDiscriminator) implements TenantKey {
    }

    private record BaselineRoleLookup(Long roleId) {
    }
}
