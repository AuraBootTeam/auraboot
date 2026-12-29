package com.auraboot.framework.plugin.dto.imports;

import com.auraboot.framework.plugin.dto.PluginManifest;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.EqualsAndHashCode;
import lombok.NoArgsConstructor;
import lombok.experimental.SuperBuilder;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.function.Predicate;

/**
 * Extended plugin manifest that includes full configuration data for import.
 * This class extends the base PluginManifest with support for importing:
 * - Models (ab_meta_model)
 * - Fields (ab_meta_field)
 * - Model-Field bindings (ab_meta_model_field_binding)
 * - Commands (ab_command_definition)
 * - Binding rules (ab_binding_rule)
 * - Permissions (ab_permission)
 * - Roles (ab_role)
 * - Menus (ab_menu)
 * - Processes (BPMN)
 * - Pages (ab_page_schema)
 * - Dictionaries (ab_dict)
 */
@Data
@SuperBuilder
@NoArgsConstructor
@AllArgsConstructor
@EqualsAndHashCode(callSuper = true)
public class PluginManifestExtended extends PluginManifest {

    // ==================== Localized Display Name ====================

    /**
     * Localized display names.
     */
    @JsonProperty("displayName:zh-CN")
    private String displayNameZhCN;

    @JsonProperty("displayName:en")
    private String displayNameEn;

    // ==================== Client-side Plugin Configuration ====================

    /**
     * Frontend client configuration.
     */
    private ClientConfig client;

    // ==================== Configuration Data ====================

    /**
     * Model definitions to import.
     */
    private List<ModelDefinitionDTO> models;

    /**
     * Field definitions to import.
     */
    private List<FieldDefinitionDTO> fields;

    /**
     * Model-field binding definitions.
     */
    private List<ModelFieldBindingDTO> modelFieldBindings;

    /**
     * Command definitions to import.
     */
    private List<CommandDefinitionDTO> commands;

    /**
     * Binding rule definitions (standalone, not embedded in commands).
     */
    private List<BindingRuleDTO> bindingRules;

    /**
     * Permission definitions to import.
     */
    private List<PermissionDefinitionDTO> permissions;

    /**
     * Role definitions to import.
     */
    private List<RoleDefinitionDTO> roles;

    /**
     * Field-mask declarations to import (config/fieldMasks.json -> ab_field_mask_config).
     */
    private List<FieldMaskDefinitionDTO> fieldMasks;

    /**
     * Capability declarations to import (config/capabilities.json -> ab_capability).
     */
    private List<CapabilityDefinitionDTO> capabilities;

    /**
     * Menu definitions to import.
     */
    private List<MenuDefinitionDTO> menus;

    /**
     * Page schema definitions to import.
     */
    private List<PageSchemaDTO> pages;

    /** Runtime-only additions to slots explicitly declared by existing base pages. */
    private List<PageContributionDefinitionDTO> pageContributions;

    /**
     * Dictionary definitions to import.
     */
    private List<DictDefinitionDTO> dicts;

    /**
     * i18n resource definitions to import.
     */
    private List<I18nDefinitionDTO> i18nResources;

    /**
     * Named query definitions to import.
     */
    private List<NamedQueryDefinitionDTO> namedQueries;

    /** Explicit external contracts; internal model publication does not expose these automatically. */
    private List<com.auraboot.framework.openplatform.service.OpenApiResourceContract> publicResources;

    /** Read-only external query contracts pin the existing NamedQuery fingerprint. */
    private List<com.auraboot.framework.openplatform.service.OpenApiQueryContract> publicQueries;

    /**
     * Agent definitions to import.
     */
    private List<AgentDefinitionDTO> agentDefinitions;
    /** Optional recipes, materialized only by an explicit agentTemplateCodes request. */
    private List<AgentDefinitionDTO> agentTemplates;

    /**
     * Saved view definitions to import.
     */
    private List<SavedViewDefinitionDTO> savedViews;

    /**
     * Notification template definitions to import from {@code config/notification-templates.json}
     * (table {@code ab_notification_template}). Lets a plugin deliver its own BPMN/automation
     * notifications instead of the platform logging "template not found, skipping".
     */
    private List<NotificationTemplateDefinitionDTO> notificationTemplates;

    /**
     * Dashboard definitions to import from {@code config/dashboards/*.json}.
     * This is the first-class contract (Plan #8); no BlockToDashboardConverter step is needed.
     */
    private List<DashboardDefinitionDTO> dashboards;

    /**
     * Decision Runtime definitions to seed through DRT lifecycle services.
     */
    private List<DecisionDefinitionSeedDTO> decisionDefinitions;

    /**
     * Reusable condition fragments to seed through Rule Center lifecycle services.
     */
    private List<ConditionFragmentSeedDTO> conditionFragments;

    /**
     * EventPolicy definitions and first versions to seed through EventPolicy lifecycle services.
     */
    private List<EventPolicySeedDTO> eventPolicies;

    /**
     * Automation definitions to seed through AutomationService.
     */
    private List<AutomationDefinitionDTO> automations;

    // ==================== Directory-based Configuration ====================

    /**
     * Resource directory mappings for directory-based plugin structure.
     * Key: resource type (models, fields, bindings, dicts, commands, menus, permissions, roles, pages, processes)
     * Value: relative path to the directory containing the resources
     *
     * Example:
     * <pre>
     * {
     *   "models": "models/",
     *   "fields": "fields/",
     *   "bindings": "bindings/",
     *   "dicts": "dicts/",
     *   "commands": "commands/",
     *   "menus": "menus/",
     *   "permissions": "permissions/",
     *   "roles": "roles/",
     *   "pages": "pages/"
     * }
     * </pre>
     */
    private Map<String, String> resourceDirs;

    /**
     * Raw {@code *.semantic.yml} resources discovered from {@link #resourceDirs}.
     *
     * <p>This is loader-internal state rather than an inline manifest contract:
     * keeping the bytes alongside their relative path lets directory, source and
     * ZIP imports share the same publish stage without exposing base64 content in
     * plugin.json or API responses.
     */
    @JsonIgnore
    private List<SemanticResource> semanticResources;

    // ==================== Import Configuration ====================

    /**
     * Import options.
     */
    private ImportOptions importOptions;

    // ==================== Validation Methods ====================

    /**
     * Validate the extended manifest.
     */
    @Override
    @JsonIgnore
    public boolean isValid() {
        return super.isValid() && validateResources();
    }

    /**
     * Validate all resource definitions.
     */
    @JsonIgnore
    public boolean validateResources() {
        if (publicResources != null && (publicResources.stream().anyMatch(java.util.Objects::isNull)
                || publicResources.stream().map(com.auraboot.framework.openplatform.service.OpenApiResourceContract::code)
                .distinct().count() != publicResources.size())) return false;
        if (publicQueries != null && (publicQueries.stream().anyMatch(java.util.Objects::isNull)
                || publicQueries.stream().map(com.auraboot.framework.openplatform.service.OpenApiQueryContract::code)
                .distinct().count() != publicQueries.size())) return false;
        // Validate models
        if (models != null) {
            for (ModelDefinitionDTO model : models) {
                if (!model.isValid()) {
                    return false;
                }
            }
        }

        // Validate fields
        if (fields != null) {
            for (FieldDefinitionDTO field : fields) {
                if (!field.isValid()) {
                    return false;
                }
            }
        }

        // Validate model-field bindings
        if (modelFieldBindings != null) {
            for (ModelFieldBindingDTO binding : modelFieldBindings) {
                if (!binding.isValid()) {
                    return false;
                }
            }
        }

        // Validate commands
        if (commands != null) {
            for (CommandDefinitionDTO command : commands) {
                if (!command.isValid()) {
                    return false;
                }
            }
        }

        // Validate binding rules
        if (bindingRules != null) {
            for (BindingRuleDTO rule : bindingRules) {
                if (!rule.isValid()) {
                    return false;
                }
            }
        }

        // Validate permissions
        if (permissions != null) {
            for (PermissionDefinitionDTO permission : permissions) {
                if (!permission.isValid()) {
                    return false;
                }
            }
        }

        // Validate roles
        if (roles != null) {
            for (RoleDefinitionDTO role : roles) {
                if (!role.isValid()) {
                    return false;
                }
            }
        }

        // Validate menus
        if (menus != null) {
            for (MenuDefinitionDTO menu : menus) {
                if (!menu.isValid()) {
                    return false;
                }
            }
        }

        // Validate named queries
        if (namedQueries != null) {
            for (NamedQueryDefinitionDTO namedQuery : namedQueries) {
                if (!namedQuery.isValid()) {
                    return false;
                }
            }
        }

        // Validate agent definitions
        if (agentDefinitions != null) {
            for (AgentDefinitionDTO agentDefinition : agentDefinitions) {
                if (!agentDefinition.isValid()) {
                    return false;
                }
            }
        }

        // Validate pages
        if (pages != null) {
            for (PageSchemaDTO page : pages) {
                if (!page.isValid()) {
                    return false;
                }
            }
        }

        if (pageContributions != null) {
            for (PageContributionDefinitionDTO contribution : pageContributions) {
                if (contribution == null || !contribution.isValid()) {
                    return false;
                }
            }
        }

        // Validate dicts
        if (dicts != null) {
            for (DictDefinitionDTO dict : dicts) {
                if (!dict.isValid()) {
                    return false;
                }
            }
        }

        // Validate saved views
        if (savedViews != null) {
            for (SavedViewDefinitionDTO savedView : savedViews) {
                if (!savedView.isValid()) {
                    return false;
                }
            }
        }

        // Validate notification templates
        if (notificationTemplates != null) {
            for (NotificationTemplateDefinitionDTO template : notificationTemplates) {
                if (!template.isValid()) {
                    return false;
                }
            }
        }

        // Validate decision definitions
        if (decisionDefinitions != null) {
            for (DecisionDefinitionSeedDTO decision : decisionDefinitions) {
                if (!decision.isValid()) {
                    return false;
                }
            }
        }

        if (conditionFragments != null) {
            for (ConditionFragmentSeedDTO fragment : conditionFragments) {
                if (!fragment.isValid()) {
                    return false;
                }
            }
        }

        if (eventPolicies != null) {
            for (EventPolicySeedDTO policy : eventPolicies) {
                if (!policy.isValid()) {
                    return false;
                }
            }
        }

        if (automations != null) {
            for (AutomationDefinitionDTO automation : automations) {
                if (!automation.isValid()) {
                    return false;
                }
            }
        }

        return true;
    }

    /**
     * Get all validation errors.
     */
    @JsonIgnore
    public List<String> getValidationErrors() {
        List<String> errors = com.auraboot.framework.plugin.dto.PluginPolicies.errors(this);
        if (publicResources != null && (publicResources.stream().anyMatch(java.util.Objects::isNull)
                || publicResources.stream().filter(java.util.Objects::nonNull)
                .map(com.auraboot.framework.openplatform.service.OpenApiResourceContract::code)
                .distinct().count() != publicResources.size())) errors.add("publicResources: unique non-null contracts required");
        if (publicQueries != null && (publicQueries.stream().anyMatch(java.util.Objects::isNull)
                || publicQueries.stream().filter(java.util.Objects::nonNull)
                .map(com.auraboot.framework.openplatform.service.OpenApiQueryContract::code)
                .distinct().count() != publicQueries.size())) errors.add("publicQueries: unique non-null contracts required");

        if (getPluginId() == null || getPluginId().isBlank()) {
            errors.add("pluginId is required");
        }
        if (getNamespace() == null || getNamespace().isBlank()) {
            errors.add("namespace is required");
        }
        if (getVersion() == null || getVersion().isBlank()) {
            errors.add("version is required");
        }

        // Validate models
        if (models != null) {
            for (int i = 0; i < models.size(); i++) {
                ModelDefinitionDTO model = models.get(i);
                if (!model.isValid()) {
                    errors.add("models[" + i + "]: code is required");
                }
            }
        }

        // Validate fields
        if (fields != null) {
            for (int i = 0; i < fields.size(); i++) {
                FieldDefinitionDTO field = fields.get(i);
                if (field.getCode() == null || field.getCode().isBlank()) {
                    errors.add("fields[" + i + "]: code is required");
                }
                if (field.getDataType() == null || field.getDataType().isBlank()) {
                    errors.add("fields[" + i + "]: dataType is required");
                }
                if (field.getAllowedWriterCommands() != null) {
                    if (field.getAllowedWriterCommands().isEmpty()) {
                        errors.add("fields[" + i + "]: allowedWriterCommands must not be empty");
                    } else if (field.getAllowedWriterCommands().stream()
                            .anyMatch(code -> code == null || code.isBlank())) {
                        errors.add("fields[" + i + "]: allowedWriterCommands must contain non-blank command codes");
                    }
                }
                if (field.getImmutableWhen() != null
                        && (field.getImmutableWhen().getField() == null
                        || field.getImmutableWhen().getField().isBlank()
                        || field.getImmutableWhen().getIn() == null
                        || field.getImmutableWhen().getIn().isEmpty())) {
                    errors.add("fields[" + i + "]: immutableWhen requires field and non-empty in states");
                }
            }
        }

        // Validate model-field bindings
        if (modelFieldBindings != null) {
            for (int i = 0; i < modelFieldBindings.size(); i++) {
                ModelFieldBindingDTO binding = modelFieldBindings.get(i);
                if (binding.getModelCode() == null || binding.getModelCode().isBlank()) {
                    errors.add("modelFieldBindings[" + i + "]: modelCode is required");
                }
                if (binding.getFieldCode() == null || binding.getFieldCode().isBlank()) {
                    errors.add("modelFieldBindings[" + i + "]: fieldCode is required");
                }
            }
        }

        // Validate ENTITY/VIEW models must have field bindings
        if (models != null) {
            // Collect all model codes that have bindings
            java.util.Set<String> modelsWithBindings = new java.util.HashSet<>();
            if (modelFieldBindings != null) {
                for (ModelFieldBindingDTO binding : modelFieldBindings) {
                    if (binding.getModelCode() != null) {
                        modelsWithBindings.add(binding.getModelCode());
                    }
                }
            }

            // Check each ENTITY/VIEW model has at least one field binding
            for (int i = 0; i < models.size(); i++) {
                ModelDefinitionDTO model = models.get(i);
                String modelType = model.getModelType();

                // ENTITY and VIEW models require field bindings
                if ("entity".equalsIgnoreCase(modelType) || "view".equalsIgnoreCase(modelType)) {
                    String modelCode = model.getCode();
                    if (modelCode != null && !modelsWithBindings.contains(modelCode)) {
                        errors.add("models[" + i + "] (" + modelCode + "): " + modelType +
                                " model requires at least one field binding in modelFieldBindings");
                    }
                }
            }
        }

        // Validate commands
        if (commands != null) {
            for (int i = 0; i < commands.size(); i++) {
                CommandDefinitionDTO command = commands.get(i);
                if (command.getCode() == null || command.getCode().isBlank()) {
                    errors.add("commands[" + i + "]: code is required");
                }
                if (command.getModelCode() == null || command.getModelCode().isBlank()) {
                    errors.add("commands[" + i + "]: modelCode is required");
                }
            }
        }

        // Validate named queries
        if (namedQueries != null) {
            for (int i = 0; i < namedQueries.size(); i++) {
                NamedQueryDefinitionDTO namedQuery = namedQueries.get(i);
                if (namedQuery.getCode() == null || namedQuery.getCode().isBlank()) {
                    errors.add("namedQueries[" + i + "]: code is required");
                }
                if (namedQuery.getFromSql() == null || namedQuery.getFromSql().isBlank()) {
                    errors.add("namedQueries[" + i + "]: fromSql is required");
                }
            }
        }

        // Validate agent definitions
        if (agentDefinitions != null) {
            for (int i = 0; i < agentDefinitions.size(); i++) {
                AgentDefinitionDTO agentDefinition = agentDefinitions.get(i);
                if (agentDefinition.getAgentCode() == null || agentDefinition.getAgentCode().isBlank()) {
                    errors.add("agentDefinitions[" + i + "]: agentCode is required");
                }
                if (agentDefinition.getName() == null || agentDefinition.getName().isBlank()) {
                    errors.add("agentDefinitions[" + i + "]: name is required");
                }
            }
        }

        // Validate pages
        if (pages != null) {
            for (int i = 0; i < pages.size(); i++) {
                PageSchemaDTO page = pages.get(i);
                if (page == null) {
                    continue;
                }
                String prefix = "pages[" + i + "]";
                if (page.getPageKey() == null || page.getPageKey().isBlank()) {
                    errors.add(prefix + ": pageKey is required");
                }
                if (page.getKind() == null || page.getKind().isBlank()) {
                    errors.add(prefix + " (" + page.getPageKey() + "): kind is required");
                }
                if (page.getLayout() == null || page.getLayout().isEmpty()) {
                    errors.add(prefix + " (" + page.getPageKey() + "): layout is required. " +
                            "Page JSON must use the latest V2 flat format with top-level kind/layout/blocks");
                }
                if (page.getBlocks() == null || page.getBlocks().isEmpty()) {
                    errors.add(prefix + " (" + page.getPageKey() + "): blocks is required and cannot be empty. " +
                            "Page JSON must use the latest V2 flat format with top-level kind/layout/blocks");
                }
            }
        }


        if (pageContributions != null) {
            for (int i = 0; i < pageContributions.size(); i++) {
                PageContributionDefinitionDTO contribution = pageContributions.get(i);
                if (contribution == null || !contribution.isValid()) {
                    errors.add("pageContributions[" + i + "]: id, targetPageKey, slotId, kind and payload are required");
                }
            }
        }

        return errors;
    }

    /**
     * Get validation warnings (unknown fields detected during deserialization).
     */
    @JsonIgnore
    public List<String> getValidationWarnings() {
        List<String> warnings = new ArrayList<>();

        collectUnknownFieldWarnings(warnings, "models", models, ModelDefinitionDTO::getUnknownFields, ModelDefinitionDTO::getCode);
        collectUnknownFieldWarnings(warnings, "fields", fields, FieldDefinitionDTO::getUnknownFields, FieldDefinitionDTO::getCode);
        collectUnknownFieldWarnings(warnings, "modelFieldBindings", modelFieldBindings, ModelFieldBindingDTO::getUnknownFields,
                b -> b.getModelCode() + "." + b.getFieldCode());
        collectUnknownFieldWarnings(warnings, "commands", commands, CommandDefinitionDTO::getUnknownFields, CommandDefinitionDTO::getCode);
        collectUnknownFieldWarnings(warnings, "bindingRules", bindingRules, BindingRuleDTO::getUnknownFields, BindingRuleDTO::getCommandCode);
        collectUnknownFieldWarnings(warnings, "permissions", permissions, PermissionDefinitionDTO::getUnknownFields, PermissionDefinitionDTO::getCode);
        collectUnknownFieldWarnings(warnings, "roles", roles, RoleDefinitionDTO::getUnknownFields, RoleDefinitionDTO::getCode);
        collectUnknownFieldWarnings(warnings, "menus", menus, MenuDefinitionDTO::getUnknownFields, MenuDefinitionDTO::getCode);
        collectUnknownFieldWarnings(warnings, "pages", pages, PageSchemaDTO::getUnknownFields, PageSchemaDTO::getPageKey);
        collectUnknownFieldWarnings(warnings, "pageContributions", pageContributions,
                PageContributionDefinitionDTO::getUnknownFields, PageContributionDefinitionDTO::getId);
        collectUnknownFieldWarnings(warnings, "dicts", dicts, DictDefinitionDTO::getUnknownFields, DictDefinitionDTO::getCode);
        collectUnknownFieldWarnings(warnings, "namedQueries", namedQueries,
                NamedQueryDefinitionDTO::getUnknownFields, NamedQueryDefinitionDTO::getCode);
        collectUnknownFieldWarnings(warnings, "agentDefinitions", agentDefinitions,
                AgentDefinitionDTO::getUnknownFields, AgentDefinitionDTO::getAgentCode);
        collectUnknownFieldWarnings(warnings, "savedViews", savedViews,
                SavedViewDefinitionDTO::getUnknownFields, SavedViewDefinitionDTO::getUniqueKey);
        collectUnknownFieldWarnings(warnings, "notificationTemplates", notificationTemplates,
                NotificationTemplateDefinitionDTO::getUnknownFields, NotificationTemplateDefinitionDTO::getUniqueKey);
        collectUnknownFieldWarnings(warnings, "decisionDefinitions", decisionDefinitions,
                DecisionDefinitionSeedDTO::getUnknownFields, DecisionDefinitionSeedDTO::getDecisionCode);
        collectUnknownFieldWarnings(warnings, "conditionFragments", conditionFragments,
                ConditionFragmentSeedDTO::getUnknownFields, ConditionFragmentSeedDTO::getFragmentCode);
        collectUnknownFieldWarnings(warnings, "eventPolicies", eventPolicies,
                EventPolicySeedDTO::getUnknownFields, EventPolicySeedDTO::getPolicyCode);
        collectUnknownFieldWarnings(warnings, "automations", automations,
                AutomationDefinitionDTO::getUnknownFields, AutomationDefinitionDTO::getAutomationKey);

        return warnings;
    }

    private <T> void collectUnknownFieldWarnings(List<String> warnings, String resourceType, List<T> items,
                                                  Function<T, Map<String, Object>> unknownFieldsGetter,
                                                  Function<T, String> codeGetter) {
        if (items == null) return;
        for (int i = 0; i < items.size(); i++) {
            T item = items.get(i);
            Map<String, Object> unknownFields = unknownFieldsGetter.apply(item);
            if (unknownFields != null && !unknownFields.isEmpty()) {
                String code = codeGetter.apply(item);
                String identifier = code != null ? code : String.valueOf(i);
                warnings.add(resourceType + "[" + identifier + "]: unknown fields " + unknownFields.keySet()
                        + " will be silently ignored");
            }
        }
    }

    /**
     * Get effective display name.
     */
    @JsonIgnore
    public String getEffectiveDisplayName() {
        if (displayNameZhCN != null && !displayNameZhCN.isBlank()) {
            return displayNameZhCN;
        }
        if (displayNameEn != null && !displayNameEn.isBlank()) {
            return displayNameEn;
        }
        return getDisplayName() != null ? getDisplayName() : getPluginId();
    }

    /**
     * Check if the manifest has any resources to import.
     */
    @JsonIgnore
    public boolean hasResources() {
        if (hasPolicies()) return true;
        return (models != null && !models.isEmpty())
                || (fields != null && !fields.isEmpty())
                || (modelFieldBindings != null && !modelFieldBindings.isEmpty())
                || (commands != null && !commands.isEmpty())
                || (bindingRules != null && !bindingRules.isEmpty())
                || (permissions != null && !permissions.isEmpty())
                || (roles != null && !roles.isEmpty())
                || (menus != null && !menus.isEmpty())
                || (pages != null && !pages.isEmpty())
                || (pageContributions != null && !pageContributions.isEmpty())
                || (dicts != null && !dicts.isEmpty())
                || (i18nResources != null && !i18nResources.isEmpty())
                || (namedQueries != null && !namedQueries.isEmpty())
                || (publicResources != null && !publicResources.isEmpty())
                || (publicQueries != null && !publicQueries.isEmpty())
                || (agentDefinitions != null && !agentDefinitions.isEmpty())
                || (savedViews != null && !savedViews.isEmpty())
                || (notificationTemplates != null && !notificationTemplates.isEmpty())
                || (dashboards != null && !dashboards.isEmpty())
                || (decisionDefinitions != null && !decisionDefinitions.isEmpty())
                || (conditionFragments != null && !conditionFragments.isEmpty())
                || (eventPolicies != null && !eventPolicies.isEmpty())
                || (automations != null && !automations.isEmpty())
                || (semanticResources != null && !semanticResources.isEmpty());
    }

    /**
     * Get resource count summary.
     */
    @JsonIgnore
    public Map<String, Integer> getResourceCounts() {
        return Map.ofEntries(
                Map.entry("rules", getRules()==null ? 0 : getRules().size()),
                Map.entry("slaConfigs", getSlaConfigs()==null ? 0 : getSlaConfigs().size()),
                Map.entry("models", models != null ? models.size() : 0),
                Map.entry("fields", fields != null ? fields.size() : 0),
                Map.entry("modelFieldBindings", modelFieldBindings != null ? modelFieldBindings.size() : 0),
                Map.entry("commands", commands != null ? commands.size() : 0),
                Map.entry("bindingRules", bindingRules != null ? bindingRules.size() : 0),
                Map.entry("permissions", permissions != null ? permissions.size() : 0),
                Map.entry("roles", roles != null ? roles.size() : 0),
                Map.entry("menus", menus != null ? menus.size() : 0),
                Map.entry("pages", pages != null ? pages.size() : 0),
                Map.entry("pageContributions", pageContributions != null ? pageContributions.size() : 0),
                Map.entry("dicts", dicts != null ? dicts.size() : 0),
                Map.entry("i18nResources", i18nResources != null ? i18nResources.size() : 0),
                Map.entry("namedQueries", namedQueries != null ? namedQueries.size() : 0),
                Map.entry("publicResources", publicResources != null ? publicResources.size() : 0),
                Map.entry("publicQueries", publicQueries != null ? publicQueries.size() : 0),
                Map.entry("agentDefinitions", agentDefinitions != null ? agentDefinitions.size() : 0),
                Map.entry("savedViews", savedViews != null ? savedViews.size() : 0),
                Map.entry("notificationTemplates", notificationTemplates != null ? notificationTemplates.size() : 0),
                Map.entry("dashboards", dashboards != null ? dashboards.size() : 0),
                Map.entry("decisionDefinitions", decisionDefinitions != null ? decisionDefinitions.size() : 0),
                Map.entry("conditionFragments", conditionFragments != null ? conditionFragments.size() : 0),
                Map.entry("eventPolicies", eventPolicies != null ? eventPolicies.size() : 0),
                Map.entry("automations", automations != null ? automations.size() : 0),
                Map.entry("semantic", semanticResources != null ? semanticResources.size() : 0)
        );
    }

    // ==================== Sanitization ====================

    /**
     * Remove JSON "comment objects" from all resource lists.
     * A comment object is an entry where the identifying field (code/key) is null
     * and all captured unknown fields start with '_' (e.g., _note, _comment, _deprecated).
     * These are a common JSON documentation pattern but are not valid resource definitions.
     */
    public void sanitize() {
        models = sanitized(models, m -> isCommentObject(m.getCode(), m.getUnknownFields()));
        fields = sanitized(fields, f -> isCommentObject(f.getCode(), f.getUnknownFields()));
        modelFieldBindings = sanitized(modelFieldBindings, b -> isCommentObject(b.getModelCode(), b.getUnknownFields()));
        commands = sanitized(commands, c -> isCommentObject(c.getCode(), c.getUnknownFields()));
        bindingRules = sanitized(bindingRules, r -> isCommentObject(r.getCommandCode(), r.getUnknownFields()));
        permissions = sanitized(permissions, p -> isCommentObject(p.getCode(), p.getUnknownFields()));
        roles = sanitized(roles, r -> isCommentObject(r.getCode(), r.getUnknownFields()));
        menus = sanitized(menus, m -> isCommentObject(m.getCode(), m.getUnknownFields()));
        pages = sanitized(pages, p -> isCommentObject(p.getPageKey(), p.getUnknownFields()));
        pageContributions = sanitized(pageContributions,
                contribution -> isCommentObject(contribution.getId(), contribution.getUnknownFields()));
        dicts = sanitized(dicts, d -> isCommentObject(d.getCode(), d.getUnknownFields()));
        namedQueries = sanitized(namedQueries, n -> isCommentObject(n.getCode(), n.getUnknownFields()));
        agentDefinitions = sanitized(agentDefinitions, a -> isCommentObject(a.getAgentCode(), a.getUnknownFields()));
        savedViews = sanitized(savedViews, s -> isCommentObject(s.getUniqueKey(), s.getUnknownFields()));
        notificationTemplates = sanitized(notificationTemplates,
                t -> isCommentObject(t.getCode(), t.getUnknownFields()));
        dashboards = sanitized(dashboards, d -> isCommentObject(d.getCode(), d.getUnknownFields()));
        decisionDefinitions = sanitized(decisionDefinitions,
                d -> isCommentObject(d.getDecisionCode(), d.getUnknownFields()));
        conditionFragments = sanitized(conditionFragments,
                f -> isCommentObject(f.getFragmentCode(), f.getUnknownFields()));
        eventPolicies = sanitized(eventPolicies,
                p -> isCommentObject(p.getPolicyCode(), p.getUnknownFields()));
        automations = sanitized(automations,
                a -> isCommentObject(a.getAutomationKey(), a.getUnknownFields()));
        i18nResources = sanitized(i18nResources, i -> i.getKey() == null || i.getKey().isBlank());
    }

    private static <T> List<T> sanitized(List<T> source, Predicate<T> shouldRemove) {
        if (source == null) {
            return null;
        }
        List<T> result = new ArrayList<>(source);
        result.removeIf(shouldRemove);
        return result;
    }

    /**
     * Check if a deserialized entry is a JSON comment object.
     * Returns true if the identifier is null AND all unknown fields are _-prefixed metadata.
     */
    private static boolean isCommentObject(String identifier, Map<String, Object> unknownFields) {
        if (identifier != null && !identifier.isBlank()) {
            return false;
        }
        // No identifier and has _-prefixed unknown fields → comment object
        if (unknownFields != null && !unknownFields.isEmpty()) {
            return unknownFields.keySet().stream().allMatch(k -> k.startsWith("_"));
        }
        // No identifier and no unknown metadata means this is an invalid resource
        // object, not a comment. Keep it so validation can report missing fields.
        return false;
    }

    // ==================== Nested Classes ====================

    /**
     * One discovered semantic source, ordered by its plugin-relative path.
     */
    public record SemanticResource(String path, byte[] content) {}

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    public static class ClientConfig {
        /**
         * Whether frontend plugin is enabled.
         */
        private Boolean enabled;

        /**
         * CDN URL for frontend assets (optional, for CDN mode).
         */
        private String url;

        /**
         * List of frontend components provided by this plugin.
         */
        private List<ComponentConfig> components;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    public static class ComponentConfig {
        /**
         * Component type: form-field, page-action, dashboard-widget, sidebar-menu.
         */
        private String type;

        /**
         * Component name.
         */
        private String name;

        /**
         * Description.
         */
        private String description;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    public static class ImportOptions {
        /**
         * Conflict resolution strategy: ERROR, SKIP, OVERWRITE.
         */
        private String conflictStrategy;

        /**
         * Whether to validate references between resources.
         */
        private Boolean validateReferences;

        /**
         * Whether to auto-deploy workflowes.
         */
        private Boolean autoDeployProcesses;

        /**
         * Whether to create permissions for imported resources.
         */
        private Boolean createResourcePermissions;

        /**
         * Whether to publish models after import.
         */
        private Boolean autoPublishModels;

        /**
         * Whether to publish fields after import.
         */
        private Boolean autoPublishFields;

        /**
         * Whether to publish commands after import.
         */
        private Boolean autoPublishCommands;

        /**
         * Whether to publish pages after import.
         */
        private Boolean autoPublishPages;
    }
}
