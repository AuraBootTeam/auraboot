package com.auraboot.framework.plugin.service.impl;

import com.auraboot.framework.plugin.dto.PluginPolicies;
import com.auraboot.framework.common.util.PathSafetyUtils;
import com.auraboot.framework.plugin.dto.imports.*;
import com.auraboot.framework.plugin.dto.imports.DashboardDefinitionDTO;
import com.auraboot.framework.plugin.exception.PluginException;
import com.auraboot.framework.plugin.source.PluginSource;
import com.auraboot.framework.plugin.source.FileSystemPluginSource;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JavaType;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.*;
import java.util.*;
import java.util.stream.Stream;

/**
 * Loads plugin configuration from a directory-based structure.
 *
 * Expected directory structure:
 * <pre>
 * plugin-dir/
 * ├── plugin.json              # Main plugin metadata with resourceDirs
 * ├── models/                  # Model definitions
 * │   ├── pm_project.json
 * │   └── ...
 * ├── fields/                  # Field definitions
 * │   ├── project_code.json
 * │   └── ...
 * ├── bindings/                # Model-field binding definitions (grouped by model)
 * │   ├── pm_project.json      # Contains array of bindings for pm_project
 * │   └── ...
 * ├── dicts/                   # Dictionary definitions
 * ├── commands/                # Command definitions
 * ├── menus/                   # Menu definitions
 * ├── permissions/             # Permission definitions
 * ├── roles/                   # Role definitions
 * └── pages/                   # Page DSL definitions
 * </pre>
 */
@Slf4j
@Component
public class PluginDirectoryLoader {

    private final ObjectMapper objectMapper;

    public PluginDirectoryLoader() {
        this.objectMapper = createObjectMapper();
    }

    private static ObjectMapper createObjectMapper() {
        ObjectMapper mapper = new ObjectMapper();
        mapper.registerModule(new JavaTimeModule());
        mapper.configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
        return mapper;
    }

    /**
     * Load plugin manifest from a directory.
     *
     * @param pluginDir path to the plugin directory
     * @return extended manifest with all resources loaded
     */
    public PluginManifestExtended loadFromDirectory(Path pluginDir) {
        try {
            pluginDir = PathSafetyUtils.requireExistingDirectory(pluginDir, "plugin directory");
        } catch (IllegalArgumentException e) {
            throw new PluginException(e.getMessage(), e);
        }
        if (!Files.isDirectory(pluginDir)) {
            throw new PluginException("Plugin path is not a directory: " + pluginDir);
        }

        Path manifestPath = PathSafetyUtils.requireSafeChild(pluginDir, "plugin.json", "plugin manifest path");
        if (!Files.exists(manifestPath)) {
            throw new PluginException("plugin.json not found in: " + pluginDir);
        }

        try {
            // Load main manifest
            PluginManifestExtended manifest = objectMapper.readValue(
                    manifestPath.toFile(), PluginManifestExtended.class);

            // Load resources from directories based on resourceDirs config
            Map<String, String> resourceDirs = manifest.getResourceDirs();
            if (resourceDirs != null && !resourceDirs.isEmpty()) {
                loadResourcesFromDirs(pluginDir, manifest, resourceDirs);
            }
            loadAgentDefinitionsByConvention(pluginDir, manifest, resourceDirs);

            log.info("Loaded plugin from directory: {} v{}, resources: {}",
                    manifest.getPluginId(), manifest.getVersion(), manifest.getResourceCounts());

            return manifest;

        } catch (IOException e) {
            throw new PluginException("Failed to load plugin from directory: " + e.getMessage(), e);
        }
    }

    /**
     * Load plugin manifest from a PluginSource abstraction.
     * Supports any source type (filesystem, URL, S3, etc.).
     *
     * @param source the plugin source to load from
     * @return extended manifest with all resources loaded
     * @since 7.2.0
     */
    public PluginManifestExtended loadFromSource(PluginSource source) {
        if (!source.isValidPlugin()) {
            throw new PluginException("plugin.json not found in source: " + source.getSourceId());
        }

        try {
            String manifestJson = source.readString("plugin.json");
            PluginManifestExtended manifest = objectMapper.readValue(manifestJson, PluginManifestExtended.class);

            Map<String, String> resourceDirs = manifest.getResourceDirs();
            if (resourceDirs != null && !resourceDirs.isEmpty()) {
                loadResourcesFromSource(source, manifest, resourceDirs);
            }
            loadAgentDefinitionsByConventionFromSource(source, manifest, resourceDirs);

            log.info("Loaded plugin from source: {} v{}, resources: {}",
                    manifest.getPluginId(), manifest.getVersion(), manifest.getResourceCounts());

            return manifest;
        } catch (IOException e) {
            throw new PluginException("Failed to load plugin from source " + source.getSourceId() + ": " + e.getMessage(), e);
        }
    }

    /**
     * Check if a directory contains a valid plugin structure.
     */
    public boolean isValidPluginDirectory(Path pluginDir) {
        try {
            Path manifestPath = PathSafetyUtils.requireSafeChild(pluginDir, "plugin.json", "plugin manifest path");
            return Files.exists(manifestPath);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private void loadResourcesFromDirs(Path pluginDir, PluginManifestExtended manifest,
                                       Map<String, String> resourceDirs) throws IOException {
        // Load models
        if (resourceDirs.containsKey("models")) {
            List<ModelDefinitionDTO> models = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "models"), ModelDefinitionDTO.class);
            if (!models.isEmpty()) {
                manifest.setModels(mergeList(manifest.getModels(), models));
            }
        }

        // Load fields
        if (resourceDirs.containsKey("fields")) {
            List<FieldDefinitionDTO> fields = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "fields"), FieldDefinitionDTO.class);
            if (!fields.isEmpty()) {
                manifest.setFields(mergeList(manifest.getFields(), fields));
            }
        }

        // Load bindings (modelFieldBindings key)
        String bindingsKey = resourceDirs.containsKey("modelFieldBindings") ? "modelFieldBindings" : "bindings";
        if (resourceDirs.containsKey(bindingsKey)) {
            List<ModelFieldBindingDTO> bindings = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, bindingsKey), ModelFieldBindingDTO.class);
            if (!bindings.isEmpty()) {
                manifest.setModelFieldBindings(mergeList(manifest.getModelFieldBindings(), bindings));
            }
        }

        // Load dicts
        if (resourceDirs.containsKey("dicts")) {
            List<DictDefinitionDTO> dicts = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "dicts"), DictDefinitionDTO.class);
            if (!dicts.isEmpty()) {
                manifest.setDicts(mergeList(manifest.getDicts(), dicts));
            }
        }

        // Load commands
        if (resourceDirs.containsKey("commands")) {
            List<CommandDefinitionDTO> commands = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "commands"), CommandDefinitionDTO.class);
            if (!commands.isEmpty()) {
                manifest.setCommands(mergeList(manifest.getCommands(), commands));
            }
        }

        // Load binding rules
        if (resourceDirs.containsKey("bindingRules")) {
            List<BindingRuleDTO> bindingRules = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "bindingRules"), BindingRuleDTO.class);
            if (!bindingRules.isEmpty()) {
                manifest.setBindingRules(mergeList(manifest.getBindingRules(), bindingRules));
            }
        }

        // Load menus
        if (resourceDirs.containsKey("menus")) {
            List<MenuDefinitionDTO> menus = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "menus"), MenuDefinitionDTO.class);
            if (!menus.isEmpty()) {
                manifest.setMenus(mergeList(manifest.getMenus(), menus));
            }
        }

        // Load permissions
        if (resourceDirs.containsKey("permissions")) {
            List<PermissionDefinitionDTO> permissions = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "permissions"), PermissionDefinitionDTO.class);
            if (!permissions.isEmpty()) {
                manifest.setPermissions(mergeList(manifest.getPermissions(), permissions));
            }
        }

        // Load roles
        if (resourceDirs.containsKey("roles")) {
            List<RoleDefinitionDTO> roles = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "roles"), RoleDefinitionDTO.class);
            if (!roles.isEmpty()) {
                manifest.setRoles(mergeList(manifest.getRoles(), roles));
            }
        }

        // Load field masks
        if (resourceDirs.containsKey("fieldMasks")) {
            List<FieldMaskDefinitionDTO> fieldMasks = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "fieldMasks"), FieldMaskDefinitionDTO.class);
            if (!fieldMasks.isEmpty()) {
                manifest.setFieldMasks(mergeList(manifest.getFieldMasks(), fieldMasks));
            }
        }

        // Load capabilities
        if (resourceDirs.containsKey("capabilities")) {
            List<CapabilityDefinitionDTO> capabilities = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "capabilities"), CapabilityDefinitionDTO.class);
            if (!capabilities.isEmpty()) {
                manifest.setCapabilities(mergeList(manifest.getCapabilities(), capabilities));
            }
        }

        // Load pages
        if (resourceDirs.containsKey("pages")) {
            List<PageSchemaDTO> pages = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "pages"), PageSchemaDTO.class);
            if (!pages.isEmpty()) {
                List<PageSchemaDTO> convertedPages = pages.stream()
                        .map(this::convertPageDslIfNeeded)
                        .toList();
                manifest.setPages(mergeList(manifest.getPages(), convertedPages));
            }
        }

        if (resourceDirs.containsKey("pageContributions")) {
            List<PageContributionDefinitionDTO> contributions = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "pageContributions"),
                    PageContributionDefinitionDTO.class);
            if (!contributions.isEmpty()) {
                manifest.setPageContributions(
                        mergeList(manifest.getPageContributions(), contributions));
            }
        }

        // Load i18n resources
        if (resourceDirs.containsKey("i18n")) {
            List<I18nDefinitionDTO> i18n = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "i18n"), I18nDefinitionDTO.class);
            if (!i18n.isEmpty()) {
                manifest.setI18nResources(mergeList(manifest.getI18nResources(), i18n));
            }
        }

        // Load named queries
        if (resourceDirs.containsKey("namedQueries")) {
            List<NamedQueryDefinitionDTO> namedQueries = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "namedQueries"), NamedQueryDefinitionDTO.class);
            if (!namedQueries.isEmpty()) {
                manifest.setNamedQueries(mergeList(manifest.getNamedQueries(), namedQueries));
            }
        }

        // Load agent definitions
        if (resourceDirs.containsKey("publicResources")) {
            manifest.setPublicResources(mergeList(manifest.getPublicResources(), loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "publicResources"),
                    com.auraboot.framework.openplatform.service.OpenApiResourceContract.class)));
        }
        if (resourceDirs.containsKey("publicQueries")) {
            manifest.setPublicQueries(mergeList(manifest.getPublicQueries(), loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "publicQueries"),
                    com.auraboot.framework.openplatform.service.OpenApiQueryContract.class)));
        }

        // Load agent definitions
        if (resourceDirs.containsKey("agentDefinitions")) {
            List<AgentDefinitionDTO> agentDefinitions = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "agentDefinitions"), AgentDefinitionDTO.class);
            if (!agentDefinitions.isEmpty()) {
                manifest.setAgentDefinitions(mergeList(manifest.getAgentDefinitions(), agentDefinitions));
            }
        }

        // Load saved views
        if (resourceDirs.containsKey("rules"))
            manifest.setRules(mergeList(manifest.getRules(),loadResourceList(resourcePath(pluginDir,resourceDirs,"rules"),PluginPolicies.PluginPolicyRule.class)));
        for (String key : List.of("sla","slaConfigs")) {
            if (resourceDirs.containsKey(key))
                manifest.setSlaConfigs(mergeList(manifest.getSlaConfigs(),loadResourceList(resourcePath(pluginDir,resourceDirs,key),PluginPolicies.PluginSlaConfig.class)));
        }
        if (resourceDirs.containsKey("savedViews")) {
            List<SavedViewDefinitionDTO> savedViews = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "savedViews"), SavedViewDefinitionDTO.class);
            if (!savedViews.isEmpty()) {
                manifest.setSavedViews(mergeList(manifest.getSavedViews(), savedViews));
            }
        }

        // Load notification templates
        if (resourceDirs.containsKey("notificationTemplates")) {
            List<NotificationTemplateDefinitionDTO> templates = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "notificationTemplates"),
                    NotificationTemplateDefinitionDTO.class);
            if (!templates.isEmpty()) {
                manifest.setNotificationTemplates(
                        mergeList(manifest.getNotificationTemplates(), templates));
            }
        }

        // Load dashboards (first-class contract: config/dashboards/*.json).
        // Convention over configuration: scan `config/dashboards/` even if the
        // plugin didn't explicitly declare it in resourceDirs.
        String dashboardsPath = resourceDirs.getOrDefault("dashboards", "config/dashboards");
        Path dashboardsDir = PathSafetyUtils.requireSafeChild(pluginDir, dashboardsPath, "dashboards resourceDir");
        if (Files.exists(dashboardsDir) && Files.isDirectory(dashboardsDir)) {
            List<DashboardDefinitionDTO> dashboards = loadResourceList(
                    dashboardsDir, DashboardDefinitionDTO.class);
            if (!dashboards.isEmpty()) {
                manifest.setDashboards(mergeList(manifest.getDashboards(), dashboards));
            }
        }

        // Load Decision Runtime definitions
        if (resourceDirs.containsKey("decisionDefinitions")) {
            List<DecisionDefinitionSeedDTO> decisions = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "decisionDefinitions"),
                    DecisionDefinitionSeedDTO.class);
            if (!decisions.isEmpty()) {
                manifest.setDecisionDefinitions(mergeList(manifest.getDecisionDefinitions(), decisions));
            }
        }

        // Load reusable condition fragments
        if (resourceDirs.containsKey("conditionFragments")) {
            List<ConditionFragmentSeedDTO> fragments = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "conditionFragments"),
                    ConditionFragmentSeedDTO.class);
            if (!fragments.isEmpty()) {
                manifest.setConditionFragments(mergeList(manifest.getConditionFragments(), fragments));
            }
        }

        // Load EventPolicy seeds
        if (resourceDirs.containsKey("eventPolicies")) {
            List<EventPolicySeedDTO> policies = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "eventPolicies"),
                    EventPolicySeedDTO.class);
            if (!policies.isEmpty()) {
                manifest.setEventPolicies(mergeList(manifest.getEventPolicies(), policies));
            }
        }

        // Load Automation seeds
        if (resourceDirs.containsKey("automations")) {
            List<AutomationDefinitionDTO> automations = loadResourceList(
                    resourcePath(pluginDir, resourceDirs, "automations"),
                    AutomationDefinitionDTO.class);
            if (!automations.isEmpty()) {
                manifest.setAutomations(mergeList(manifest.getAutomations(), automations));
            }
        }

        if (resourceDirs.containsKey("semantic")) {
            List<PluginManifestExtended.SemanticResource> semanticResources =
                    loadSemanticResources(pluginDir,
                            resourcePath(pluginDir, resourceDirs, "semantic"));
            if (!semanticResources.isEmpty()) {
                manifest.setSemanticResources(
                        mergeList(manifest.getSemanticResources(), semanticResources));
            }
        }
    }

    private Path resourcePath(Path pluginDir, Map<String, String> resourceDirs, String key) {
        return PathSafetyUtils.requireSafeChild(pluginDir, resourceDirs.get(key), key + " resourceDir");
    }

    private void loadAgentDefinitionsByConvention(Path pluginDir, PluginManifestExtended manifest,
                                                  Map<String, String> resourceDirs) throws IOException {
        if (manifest.getAgentDefinitions() != null && !manifest.getAgentDefinitions().isEmpty()) {
            return;
        }
        String path = resourceDirs != null
                ? resourceDirs.getOrDefault("agentDefinitions", "config/agent-definitions.json")
                : "config/agent-definitions.json";
        Path agentDefinitionsPath = PathSafetyUtils.requireSafeChild(pluginDir, path, "agentDefinitions resource path");
        if (!Files.exists(agentDefinitionsPath)) {
            return;
        }
        List<AgentDefinitionDTO> agentDefinitions = loadResourceList(agentDefinitionsPath, AgentDefinitionDTO.class);
        if (!agentDefinitions.isEmpty()) {
            manifest.setAgentDefinitions(mergeList(manifest.getAgentDefinitions(), agentDefinitions));
        }
    }

    /**
     * Load resources from either a JSON file (array) or a directory of JSON files.
     */
    private <T> List<T> loadResourceList(Path path, Class<T> clazz) throws IOException {
        if (!Files.exists(path)) {
            if (PluginResourceParsePolicy.requiresFailClosed(clazz)
                    && clazz != CommandDefinitionDTO.class) throw new IOException("Required public publication path missing: " + path);
            return List.of();
        }

        if (Files.isRegularFile(path) && path.toString().endsWith(".json")) {
            // Load from single JSON file containing an array
            try {
                JavaType listType = objectMapper.getTypeFactory().constructCollectionType(List.class, clazz);
                return PluginResourceParsePolicy.requirePublicDefinitions(objectMapper.readValue(path.toFile(), listType), clazz, path.toString());
            } catch (IOException e) {
                // Fail loud: the file EXISTS (checked above) but failed to parse. Silently returning
                // an empty list here makes a single field-type mismatch in one entry drop the WHOLE
                // resource list (e.g. all of commands.json) while the import still reports success,
                // which is effectively impossible to diagnose. Surface it as an import failure with
                // the offending file + target type so the operator sees exactly what to fix.
                log.error("Failed to parse plugin resource file {} as List<{}>: {}",
                        path, clazz.getSimpleName(), e.getMessage());
                throw new IOException("Plugin resource file " + path + " failed to parse as List<"
                        + clazz.getSimpleName() + ">: " + e.getMessage(), e);
            }
        } else if (Files.isDirectory(path)) {
            // Load from directory of JSON files
            return loadResourcesFromDir(path, clazz);
        }

        return List.of();
    }

    /**
     * Load resources from a directory where each file is either a single resource object
     * or an array of resources. Supports both formats for flexibility.
     */
    private <T> List<T> loadResourcesFromDir(Path dir, Class<T> clazz) throws IOException {
        try (Stream<Path> files = Files.list(dir)) {
            List<Path> jsonFiles = files
                    .filter(p -> p.toString().endsWith(".json"))
                    .sorted()
                    .toList();
            // Keep deterministic file order while parallelizing per-file parse work.
            List<List<T>> parsedByFile = jsonFiles.parallelStream()
                    .map(file -> parseResourceFile(file, clazz))
                    .toList();

            List<T> resources = new ArrayList<>();
            for (List<T> parsed : parsedByFile) {
                resources.addAll(parsed);
            }
            return resources;
        }
    }

    private <T> List<T> parseResourceFile(Path file, Class<T> clazz) {
        try {
            var node = objectMapper.readTree(file.toFile());
            if (node == null || node.isNull()) {
                PluginResourceParsePolicy.requirePublicDefinitions(null, clazz, file.toString());
                return List.of();
            }
            if (node.isArray()) {
                JavaType listType = objectMapper.getTypeFactory()
                        .constructCollectionType(List.class, clazz);
                return PluginResourceParsePolicy.requirePublicDefinitions(objectMapper.convertValue(node, listType), clazz, file.toString());
            }
            return List.of(objectMapper.convertValue(node, clazz));
        } catch (Exception e) {
            // Directory layout keeps per-file resilience for auxiliary resources (a malformed file skips
            // itself rather than failing the whole plugin — see PluginDirectoryLoaderTest
            // #shouldSkipInvalidJsonAndLoadValidOnes). Command files are the fail-closed carve-out
            // (PluginResourceParsePolicy): a dropped command silently removes a user-visible action
            // while the import still reports success.
            return PluginResourceParsePolicy.onResourceParseFailure(file.toString(), clazz, e);
        }
    }

    /**
     * Load bindings from directory where each file contains an array of bindings for one model.
     */
    private List<ModelFieldBindingDTO> loadBindingsFromDir(Path dir) throws IOException {
        List<ModelFieldBindingDTO> allBindings = new ArrayList<>();

        try (Stream<Path> files = Files.list(dir)) {
            List<Path> jsonFiles = files
                    .filter(p -> p.toString().endsWith(".json"))
                    .sorted()
                    .toList();

            for (Path file : jsonFiles) {
                try {
                    List<ModelFieldBindingDTO> bindings = objectMapper.readValue(
                            file.toFile(),
                            new TypeReference<List<ModelFieldBindingDTO>>() {});
                    allBindings.addAll(bindings);
                } catch (IOException e) {
                    // Per-file resilience (see parseResourceFile): skip a malformed bindings file rather
                    // than failing the whole plugin, but log at ERROR so the drop is visible/diagnosable.
                    log.error("Failed to load bindings from {} — skipping this file: {}", file, e.getMessage());
                }
            }
        }

        return allBindings;
    }

    /**
     * Normalize page DTO after loading from plugin directory (V2 format only).
     * Ensures name is populated from localized names if missing.
     */
    private PageSchemaDTO convertPageDslIfNeeded(PageSchemaDTO page) {
        // V2 format: kind and blocks are top-level fields on the DTO.
        // No conversion needed — just ensure name is set.
        if ((page.getName() == null || page.getName().isBlank())
                && (page.getNameZhCN() == null || page.getNameZhCN().isBlank())) {
            // Fall back to pageKey as name if nothing else is set
            page.setName(page.getPageKey());
        }

        return page;
    }

    /**
     * Merge two lists, preferring the second list's items for duplicates.
     */
    private <T> List<T> mergeList(List<T> existing, List<T> newItems) {
        if (existing == null || existing.isEmpty()) {
            return new ArrayList<>(newItems);
        }
        List<T> result = new ArrayList<>(existing);
        result.addAll(newItems);
        return result;
    }

    private List<PluginManifestExtended.SemanticResource> loadSemanticResources(
            Path pluginDir, Path resourcePath) throws IOException {
        if (!Files.exists(resourcePath)) {
            return List.of();
        }
        if (Files.isRegularFile(resourcePath)) {
            if (!resourcePath.getFileName().toString().endsWith(".semantic.yml")) {
                return List.of();
            }
            return List.of(new PluginManifestExtended.SemanticResource(
                    pluginRelativePath(pluginDir, resourcePath),
                    Files.readAllBytes(resourcePath)));
        }
        if (!Files.isDirectory(resourcePath)) {
            return List.of();
        }
        try (Stream<Path> files = Files.list(resourcePath)) {
            List<Path> semanticFiles = files
                    .filter(Files::isRegularFile)
                    .filter(path -> path.getFileName().toString().endsWith(".semantic.yml"))
                    .sorted()
                    .toList();
            List<PluginManifestExtended.SemanticResource> resources =
                    new ArrayList<>(semanticFiles.size());
            for (Path semanticFile : semanticFiles) {
                resources.add(new PluginManifestExtended.SemanticResource(
                        pluginRelativePath(pluginDir, semanticFile),
                        Files.readAllBytes(semanticFile)));
            }
            return resources;
        }
    }

    private String pluginRelativePath(Path pluginDir, Path resource) {
        return pluginDir.toAbsolutePath().normalize()
                .relativize(resource.toAbsolutePath().normalize())
                .toString()
                .replace(FileSystems.getDefault().getSeparator(), "/");
    }

    // ==================== PluginSource-based loading ====================

    private void loadResourcesFromSource(PluginSource source, PluginManifestExtended manifest,
                                          Map<String, String> resourceDirs) throws IOException {
        if (source.requiresCompleteResources()) {
            Set<String> supported = Set.of("models", "fields", "modelFieldBindings", "bindings", "dicts", "commands",
                    "bindingRules", "menus", "permissions", "roles", "fieldMasks", "capabilities", "pages",
                    "pageContributions", "i18n", "namedQueries", "publicResources", "publicQueries", "agentDefinitions", "savedViews",
                    "notificationTemplates", "dashboards", "decisionDefinitions", "conditionFragments",
                    "eventPolicies", "automations", "rules", "sla", "slaConfigs", "semantic", "defaultBootstrap");
            if (resourceDirs.containsKey("bindings") && resourceDirs.containsKey("modelFieldBindings")) {
                throw new IOException("Ambiguous binding resource declarations");
            }
            for (var entry : resourceDirs.entrySet()) {
                if (!supported.contains(entry.getKey())) throw new IOException("Unsupported required resource type: " + entry.getKey());
                if (entry.getValue() == null || entry.getValue().isBlank() || !source.exists(entry.getValue())) {
                    throw new IOException("Required resource path missing: " + entry.getKey());
                }
            }
        }
        loadSourceResource(source, resourceDirs, "models", ModelDefinitionDTO.class,
                manifest::getModels, manifest::setModels);
        loadSourceResource(source, resourceDirs, "fields", FieldDefinitionDTO.class,
                manifest::getFields, manifest::setFields);

        String bindingsKey = resourceDirs.containsKey("modelFieldBindings") ? "modelFieldBindings" : "bindings";
        loadSourceResource(source, resourceDirs, bindingsKey, ModelFieldBindingDTO.class,
                manifest::getModelFieldBindings, manifest::setModelFieldBindings);

        loadSourceResource(source, resourceDirs, "dicts", DictDefinitionDTO.class,
                manifest::getDicts, manifest::setDicts);
        loadSourceResource(source, resourceDirs, "commands", CommandDefinitionDTO.class,
                manifest::getCommands, manifest::setCommands);
        loadSourceResource(source, resourceDirs, "bindingRules", BindingRuleDTO.class,
                manifest::getBindingRules, manifest::setBindingRules);
        loadSourceResource(source, resourceDirs, "menus", MenuDefinitionDTO.class,
                manifest::getMenus, manifest::setMenus);
        loadSourceResource(source, resourceDirs, "permissions", PermissionDefinitionDTO.class,
                manifest::getPermissions, manifest::setPermissions);
        loadSourceResource(source, resourceDirs, "roles", RoleDefinitionDTO.class,
                manifest::getRoles, manifest::setRoles);
        loadSourceResource(source, resourceDirs, "fieldMasks", FieldMaskDefinitionDTO.class,
                manifest::getFieldMasks, manifest::setFieldMasks);
        loadSourceResource(source, resourceDirs, "capabilities", CapabilityDefinitionDTO.class,
                manifest::getCapabilities, manifest::setCapabilities);

        // Pages need conversion
        if (resourceDirs.containsKey("pages")) {
            List<PageSchemaDTO> pages = loadResourceListFromSource(source, resourceDirs.get("pages"), PageSchemaDTO.class);
            if (!pages.isEmpty()) {
                List<PageSchemaDTO> converted = pages.stream().map(this::convertPageDslIfNeeded).toList();
                manifest.setPages(mergeList(manifest.getPages(), converted));
            }
        }

        loadSourceResource(source, resourceDirs, "pageContributions", PageContributionDefinitionDTO.class,
                manifest::getPageContributions, manifest::setPageContributions);

        loadSourceResource(source, resourceDirs, "i18n", I18nDefinitionDTO.class,
                manifest::getI18nResources, manifest::setI18nResources);
        loadSourceResource(source, resourceDirs, "namedQueries", NamedQueryDefinitionDTO.class,
                manifest::getNamedQueries, manifest::setNamedQueries);
        loadSourceResource(source, resourceDirs, "publicResources",
                com.auraboot.framework.openplatform.service.OpenApiResourceContract.class,
                manifest::getPublicResources, manifest::setPublicResources);
        loadSourceResource(source, resourceDirs, "publicQueries",
                com.auraboot.framework.openplatform.service.OpenApiQueryContract.class,
                manifest::getPublicQueries, manifest::setPublicQueries);
        loadSourceResource(source, resourceDirs, "agentDefinitions", AgentDefinitionDTO.class,
                manifest::getAgentDefinitions, manifest::setAgentDefinitions);
        loadSourceResource(source, resourceDirs, "rules", PluginPolicies.PluginPolicyRule.class, manifest::getRules,manifest::setRules);
        for (String key : List.of("sla","slaConfigs"))
            loadSourceResource(source,resourceDirs,key,PluginPolicies.PluginSlaConfig.class,manifest::getSlaConfigs,manifest::setSlaConfigs);
        loadSourceResource(source, resourceDirs, "savedViews", SavedViewDefinitionDTO.class,
                manifest::getSavedViews, manifest::setSavedViews);
        loadSourceResource(source, resourceDirs, "notificationTemplates", NotificationTemplateDefinitionDTO.class,
                manifest::getNotificationTemplates, manifest::setNotificationTemplates);
        loadSourceResource(source, resourceDirs, "dashboards", DashboardDefinitionDTO.class,
                manifest::getDashboards, manifest::setDashboards);

        // Decision Runtime definitions
        loadSourceResource(source, resourceDirs, "decisionDefinitions", DecisionDefinitionSeedDTO.class,
                manifest::getDecisionDefinitions, manifest::setDecisionDefinitions);

        // Reusable condition fragments
        loadSourceResource(source, resourceDirs, "conditionFragments", ConditionFragmentSeedDTO.class,
                manifest::getConditionFragments, manifest::setConditionFragments);

        // EventPolicy seeds
        loadSourceResource(source, resourceDirs, "eventPolicies", EventPolicySeedDTO.class,
                manifest::getEventPolicies, manifest::setEventPolicies);

        // Automation seeds
        loadSourceResource(source, resourceDirs, "automations", AutomationDefinitionDTO.class,
                manifest::getAutomations, manifest::setAutomations);

        if (resourceDirs.containsKey("semantic")) {
            List<PluginManifestExtended.SemanticResource> semanticResources =
                    loadSemanticResourcesFromSource(source, resourceDirs.get("semantic"));
            if (!semanticResources.isEmpty()) {
                manifest.setSemanticResources(
                        mergeList(manifest.getSemanticResources(), semanticResources));
            }
        }
    }

    private void loadAgentDefinitionsByConventionFromSource(PluginSource source, PluginManifestExtended manifest,
                                                            Map<String, String> resourceDirs) throws IOException {
        if (manifest.getAgentDefinitions() != null && !manifest.getAgentDefinitions().isEmpty()) {
            return;
        }
        String path = resourceDirs != null
                ? resourceDirs.getOrDefault("agentDefinitions", "config/agent-definitions.json")
                : "config/agent-definitions.json";
        if (!source.exists(path)) {
            return;
        }
        String json = source.readString(path);
        JavaType listType = objectMapper.getTypeFactory()
                .constructCollectionType(List.class, AgentDefinitionDTO.class);
        List<AgentDefinitionDTO> agentDefinitions = objectMapper.readValue(json, listType);
        if (!agentDefinitions.isEmpty()) {
            manifest.setAgentDefinitions(mergeList(manifest.getAgentDefinitions(), agentDefinitions));
        }
    }

    @FunctionalInterface
    private interface ListGetter<T> { List<T> get(); }

    @FunctionalInterface
    private interface ListSetter<T> { void set(List<T> items); }

    private <T> void loadSourceResource(PluginSource source, Map<String, String> resourceDirs,
                                         String key, Class<T> clazz,
                                         ListGetter<T> getter, ListSetter<T> setter) throws IOException {
        if (!resourceDirs.containsKey(key)) return;
        if (PluginResourceParsePolicy.requiresFailClosed(clazz) && clazz != CommandDefinitionDTO.class
                && !source.exists(resourceDirs.get(key))) {
            throw new IOException("Required public publication path missing: " + resourceDirs.get(key));
        }
        List<T> items = loadResourceListFromSource(source, resourceDirs.get(key), clazz);
        if (items == null) throw new IOException("Null resource list: " + key);
        if (!items.isEmpty() || source.requiresCompleteResources()) {
            setter.set(mergeList(getter.get(), items));
        }
    }

    private <T> List<T> loadResourceListFromSource(PluginSource source, String relativeDir, Class<T> clazz) throws IOException {
        // Check if it's a single file (e.g., "models.json") or a directory
        String jsonPath = relativeDir.endsWith(".json") ? relativeDir : relativeDir + ".json";
        if (source.exists(jsonPath) && !relativeDir.endsWith(".json")) {
            // Try as single JSON array file
            return readSourceResourceArray(source, jsonPath, clazz);
        }

        if (source.exists(relativeDir) && relativeDir.endsWith(".json")) {
            return readSourceResourceArray(source, relativeDir, clazz);
        }

        // Load from directory of individual JSON files
        List<String> files = source.listFiles(relativeDir, ".json");
        if (files.isEmpty()) return List.of();

        List<T> result = new ArrayList<>();
        for (String filePath : files) {
            try {
                String json = source.readString(filePath);
                var node = objectMapper.readTree(json);
                if (node == null || node.isNull()) {
                    PluginResourceParsePolicy.requirePublicDefinitions(null, clazz, filePath);
                    if (source.requiresCompleteResources()) throw new IOException("Null resource is not a complete definition: " + filePath);
                    continue;
                }
                if (node.isArray()) {
                    JavaType listType = objectMapper.getTypeFactory().constructCollectionType(List.class, clazz);
                    result.addAll(PluginResourceParsePolicy.requirePublicDefinitions(objectMapper.convertValue(node, listType), clazz, filePath));
                } else {
                    result.add(objectMapper.convertValue(node, clazz));
                }
            } catch (Exception e) {
                if (PluginResourceParsePolicy.requiresFailClosed(clazz)) {
                    PluginResourceParsePolicy.onResourceParseFailure(filePath, clazz, e);
                }
                if (source.requiresCompleteResources()) throw new IOException("Invalid required resource: " + filePath, e);
                // Per-file resilience (see parseResourceFile): skip a malformed file rather than failing
                // the whole plugin, but log at ERROR so the drop is visible/diagnosable.
                log.error("Failed to load resource from source {}/{} — skipping this file: {}",
                        source.getSourceId(), filePath, e.getMessage());
            }
        }
        return result;
    }

    private <T> List<T> readSourceResourceArray(PluginSource source, String path, Class<T> clazz) throws IOException {
        try {
            String json = source.readString(path);
            JavaType listType = objectMapper.getTypeFactory().constructCollectionType(List.class, clazz);
            return PluginResourceParsePolicy.requirePublicDefinitions(objectMapper.readValue(json, listType), clazz, path);
        } catch (Exception e) {
            if (PluginResourceParsePolicy.requiresFailClosed(clazz)) {
                return PluginResourceParsePolicy.onResourceParseFailure(path, clazz, e);
            }
            throw new IOException("Invalid resource: " + path, e);
        }
    }

    private List<PluginManifestExtended.SemanticResource> loadSemanticResourcesFromSource(
            PluginSource source, String path) throws IOException {
        List<String> resourcePaths;
        if (path.endsWith(".semantic.yml") && source.exists(path)) {
            resourcePaths = List.of(path);
        } else {
            resourcePaths = source.listFiles(path, ".semantic.yml").stream().sorted().toList();
        }
        List<PluginManifestExtended.SemanticResource> resources =
                new ArrayList<>(resourcePaths.size());
        for (String resourcePath : resourcePaths) {
            try (InputStream input = source.readResource(resourcePath)) {
                resources.add(new PluginManifestExtended.SemanticResource(
                        resourcePath, input.readAllBytes()));
            }
        }
        return resources;
    }
}
