package com.auraboot.framework.meta.cache;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.i18n.service.I18nResourceService;
import com.auraboot.framework.i18n.util.I18nLocaleResolver;
import com.auraboot.framework.meta.contribution.PageSchemaContributionProvider;
import com.auraboot.framework.meta.contribution.PersistedPageSchemaContributionProvider;
import com.auraboot.framework.meta.dto.PageSchemaDTO;
import com.auraboot.framework.meta.service.CommandService;
import com.auraboot.framework.meta.service.PageSchemaService;
import com.auraboot.framework.meta.service.impl.PageSchemaLocalizationHelper;
import com.auraboot.framework.permission.service.SnapshotTransactionMemo;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.server.ResponseStatusException;

import java.time.Duration;
import static org.springframework.http.HttpStatus.NOT_FOUND;

/** Revalidate the release, contributions and model generation before reusing a composed baseline. */
@Service
@RequiredArgsConstructor
public class RuntimePageDefinitions {
    private final PageSchemaService pages;
    private final I18nLocaleResolver locales;
    private final I18nResourceService messages;
    private final CommandService commands;
    private final ObjectProvider<PageSchemaContributionProvider> providers;
    private final ObjectMapper json;
    private final JdbcTemplate jdbc;
    @org.springframework.beans.factory.annotation.Autowired
    private com.auraboot.framework.permission.service.RuntimeAccessReads runtimeReads;

    @Value("${aura.application.definition-shadow.page-enabled:false}")
    private boolean shadow;
    @Value("${aura.application.definition-read.page-primary-enabled:false}")
    private boolean primary;
    @Value("${aura.application.definition-read.runtime-primary-enabled:false}")
    private boolean releaseCommands;

    private record Extras(String name, java.util.Map<String,String> commands) {}

    private record Key(long tenant, long environment, String page, long reset, long generation) {}
    private final Cache<Key, byte[]> baselines = Caffeine.newBuilder()
            .maximumWeight(32 * 1024 * 1024).weigher((Key key, byte[] value) -> 128 + value.length)
            .expireAfterAccess(Duration.ofMinutes(10)).build();

    public PageSchemaDTO project(String pageKey, HttpServletRequest request) {
        var page = baseline(pageKey);
        if (page == null) throw new ResponseStatusException(NOT_FOUND, "Page not found");
        var locale = locales.resolveLocale(request);
        var model = page.getModelCode();
        java.util.function.Supplier<Extras> load = () -> new Extras(
                PageSchemaLocalizationHelper.resolveLocalizedName(messages, page, "page." + pageKey + ".title", locale),
                model == null || model.isBlank() ? null : commands.resolveCrudCommands(model));
        var extras = runtimeReads == null || shadow || primary || releaseCommands || !MetaContext.exists()
                || MetaContext.getCurrentEnvironmentId() == null || locale == null || model == null
                || !(providers.getIfAvailable() instanceof PersistedPageSchemaContributionProvider)
                ? load.get() : runtimeReads.lookup(MetaContext.getCurrentTenantId(),
                        java.util.List.of(pageKey, locale, model),
                        com.auraboot.framework.permission.service.RuntimeAccessReads.Input.PROJECTION, load);
        page.setName(extras.name());
        if (extras.commands() != null) page.setCommands(new java.util.LinkedHashMap<>(extras.commands()));
        return page;
    }

    PageSchemaDTO baseline(String key) {
        if (primary || shadow || !MetaContext.exists() || MetaContext.getCurrentTenantId() == null
                || MetaContext.getCurrentEnvironmentId() == null || MetaContext.isEnvFilterBypassed()
                || MetaContext.isTenantFilterBypassed() || MetaContext.hasCommandPermitScope()
                || (TransactionSynchronizationManager.isActualTransactionActive() && !SnapshotTransactionMemo.isActive())
                || !(providers.getIfAvailable() instanceof PersistedPageSchemaContributionProvider))
            return pages.findByPageKey(key);
        long tenant = MetaContext.getCurrentTenantId(), environment = MetaContext.getCurrentEnvironmentId();
        var shared = runtimeReads == null ? null : runtimeReads.pageRevision(tenant);
        var generation = shared != null
                ? new Key(tenant, environment, key, shared.reset(), shared.version())
                : jdbc.queryForObject("""
                SELECT ab_runtime_generation(0,'runtime:reset'), ab_runtime_generation(?,'runtime:page')
                """, (rs,i) -> new Key(tenant, environment, key, rs.getLong(1), rs.getLong(2)), tenant);
        try {
            var bytes = baselines.getIfPresent(generation);
            if (bytes != null) return json.readValue(bytes, PageSchemaDTO.class);
            var page = pages.findByPageKey(key);
            if (page != null) baselines.put(generation, json.writeValueAsBytes(page));
            return page;
        } catch (java.io.IOException error) {
            throw new IllegalStateException("Cannot copy runtime page definition", error);
        }
    }
}
