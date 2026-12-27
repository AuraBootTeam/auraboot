package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.exception.ValidationException;
import com.auraboot.framework.meta.constant.Status;
import com.auraboot.framework.meta.dto.BindingRuleDTO;
import com.auraboot.framework.meta.dto.CommandDefinitionCreateRequest;
import com.auraboot.framework.meta.dto.CommandDefinitionDTO;
import com.auraboot.framework.meta.dto.CommandDescriptionLocalization;
import com.auraboot.framework.meta.entity.payload.ExtensionBean;
import com.auraboot.framework.meta.entity.BindingRule;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.mapper.BindingRuleMapper;
import com.auraboot.framework.meta.mapper.CommandDefinitionMapper;
import com.auraboot.framework.meta.service.CommandService;
import com.auraboot.framework.common.util.JsonUtil;
import com.fasterxml.jackson.core.type.TypeReference;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.beans.factory.annotation.Value;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import com.auraboot.framework.common.constant.StatusConstants;

/**
 * Command Service implementation
 *
 * @author AuraBoot Team
 * @since 2.3.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class CommandServiceImpl implements CommandService {
    private final CommandDefinitionMapper commandDefinitionMapper;
    private final BindingRuleMapper bindingRuleMapper;
    private final CommandMetadataCacheService commandMetadataCache;
    private final com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog applicationRuntimeDefinitionCatalog;

    @Value("${aura.application.default-code:}")
    private String defaultApplicationCode;

    @Value("${aura.application.definition-read.runtime-primary-enabled:false}")
    private boolean applicationRuntimePrimaryEnabled;

    @Override
    @Transactional
    public CommandDefinitionDTO create(CommandDefinitionCreateRequest request) {
        log.info("Creating command definition: {}", request.getCode());

        Long tenantId = MetaContext.getCurrentTenantId();

        // Check code uniqueness (tenant_id is automatically added by TenantLineInnerInterceptor)
        CommandDefinition existing = commandDefinitionMapper.findCurrentByCode(request.getCode());
        if (existing != null) {
            throw new BusinessException(ResponseCode.BadParam, "Command code already exists: " + request.getCode());
        }

        CommandDefinition entity = new CommandDefinition();
        entity.setPid(UniqueIdGenerator.generate());
        entity.setTenantId(tenantId);
        entity.setCode(request.getCode());
        entity.setDisplayName(request.getDisplayName());
        entity.setDescription(request.getDescription());
        entity.setModelCode(request.getModelCode());
        entity.setInputSchema(request.getInputSchema() != null ? request.getInputSchema() : "{}");
        entity.setTargetModels(request.getTargetModels() != null ? request.getTargetModels() : "[]");
        entity.setExecutionConfig(request.getExecutionConfig() != null ? request.getExecutionConfig() : "{}");
        entity.setCmdRiskLevel(request.getCmdRiskLevel() != null && !request.getCmdRiskLevel().isBlank()
                ? request.getCmdRiskLevel()
                : "L1");
        entity.setExtension(parseCommandExtension(request.getExtension()));
        entity.setVersion(1);
        entity.setIsCurrent(true);
        entity.setRowVersion(1);
        entity.setStatus(Status.DRAFT.getCode());
        entity.setDeletedFlag(false);
        entity.setCreatedAt(Instant.now());
        entity.setUpdatedAt(Instant.now());

        // Set plugin_pid if provided
        if (request.getPluginPid() != null && !request.getPluginPid().isEmpty()) {
            entity.setPluginPid(request.getPluginPid());
        }

        int inserted = commandDefinitionMapper.insertIdempotent(entity);
        int adoptedCount = commandDefinitionMapper.adoptRetired(entity);
        if (inserted != 1 && adoptedCount == 0) {
            throw new BusinessException(ResponseCode.BadParam, "Command code was concurrently created: " + request.getCode());
        }
        if (adoptedCount > 0) {
            // insertIdempotent conflicted on (tenant, code, version) with a row a
            // previous uninstall left soft-deleted and did not insert; adoptRetired
            // flipped that row back to live with this request's content. Rebind the
            // pid to the adopted row — and inherit its lifecycle status — so publish
            // and downstream reads resolve it.
            CommandDefinition adopted = commandDefinitionMapper.findCurrentByCode(request.getCode());
            if (adopted != null) {
                entity.setPid(adopted.getPid());
                entity.setStatus(adopted.getStatus());
            }
        }
        commandMetadataCache.evictCommandDefinitions();

        return toDTO(entity);
    }

    @Override
    @Transactional
    public CommandDefinitionDTO update(String pid, CommandDefinitionCreateRequest request) {
        log.info("Updating command definition: {}", pid);

        CommandDefinition entity = commandDefinitionMapper.findByPid(pid);
        if (entity == null) {
            throw new BusinessException(ResponseCode.BadParam, "Command not found: " + pid);
        }

        if (!Status.DRAFT.getCode().equals(entity.getStatus())) {
            throw new BusinessException(ResponseCode.BadParam, "Only DRAFT commands can be updated");
        }

        entity.setDisplayName(request.getDisplayName());
        entity.setDescription(request.getDescription());
        entity.setModelCode(request.getModelCode());
        if (request.getInputSchema() != null) {
            entity.setInputSchema(request.getInputSchema());
        }
        if (request.getTargetModels() != null) {
            entity.setTargetModels(request.getTargetModels());
        }
        if (request.getExecutionConfig() != null) {
            entity.setExecutionConfig(request.getExecutionConfig());
        }
        if (request.getCmdRiskLevel() != null && !request.getCmdRiskLevel().isBlank()) {
            entity.setCmdRiskLevel(request.getCmdRiskLevel());
        }
        if (request.getExtension() != null) {
            entity.setExtension(parseCommandExtension(request.getExtension()));
        }
        entity.setUpdatedAt(Instant.now());

        commandDefinitionMapper.updateById(entity);
        commandMetadataCache.evictCommandDefinitions();

        return toDTO(entity);
    }

    @Override
    public CommandDefinitionDTO findByPid(String pid) {
        CommandDefinition entity = commandDefinitionMapper.findByPid(pid);
        if (entity == null) {
            throw new BusinessException(ResponseCode.BadParam, "Command not found: " + pid);
        }
        CommandDefinitionDTO dto = toDTO(entity);
        dto.setBindingRules(getBindingRules(pid));
        return dto;
    }

    @Override
    public CommandDefinitionDTO findByCode(String code) {
        CommandDefinitionDTO releaseCommand = releaseCommand(code);
        if (releaseCommand != null) {
            return releaseCommand;
        }
        // tenant_id is automatically added by TenantLineInnerInterceptor
        CommandDefinition entity = commandDefinitionMapper.findCurrentByCode(code);
        if (entity == null) {
            throw new com.auraboot.framework.meta.exception.CommandNotFoundException(code);
        }
        CommandDefinitionDTO dto = toDTO(entity);
        dto.setBindingRules(getBindingRulesInternal(entity.getId()));
        return dto;
    }

    @Override
    public List<CommandDefinitionDTO> listByModelCode(String modelCode) {
        List<CommandDefinitionDTO> releaseCommands = releaseCommands(modelCode);
        if (!releaseCommands.isEmpty()) {
            return releaseCommands;
        }
        // tenant_id is automatically added by TenantLineInnerInterceptor
        List<CommandDefinition> entities = commandDefinitionMapper.findByModelCode(modelCode);
        return entities.stream().map(this::toDTO).collect(Collectors.toList());
    }

    @Override
    public List<CommandDefinitionDTO> listAll() {
        // tenant_id is automatically added by TenantLineInnerInterceptor
        List<CommandDefinition> entities = commandDefinitionMapper.findAllCurrent();
        List<CommandDefinitionDTO> result = new java.util.ArrayList<>(
                entities.stream().map(this::toDTO).collect(Collectors.toList()));
        Map<String, CommandDefinitionDTO> byCode = result.stream().collect(Collectors.toMap(
                CommandDefinitionDTO::getCode, command -> command, (left, right) -> left, LinkedHashMap::new));
        for (CommandDefinitionDTO command : releaseCommands(null)) {
            byCode.put(command.getCode(), command);
        }
        return List.copyOf(byCode.values());
    }

    private CommandDefinitionDTO releaseCommand(String code) {
        if (!releaseReadsEnabled()) return null;
        return applicationRuntimeDefinitionCatalog.findCommand(
                MetaContext.getCurrentTenantId(), defaultApplicationCode.trim(), code).orElse(null);
    }

    private List<CommandDefinitionDTO> releaseCommands(String modelCode) {
        if (!releaseReadsEnabled()) return List.of();
        if (modelCode == null) {
            return applicationRuntimeDefinitionCatalog.allCommands(
                    MetaContext.getCurrentTenantId(), defaultApplicationCode.trim());
        }
        return applicationRuntimeDefinitionCatalog.commandsForModel(
                MetaContext.getCurrentTenantId(), defaultApplicationCode.trim(), modelCode);
    }

    private boolean releaseReadsEnabled() {
        return applicationRuntimePrimaryEnabled && defaultApplicationCode != null
                && !defaultApplicationCode.isBlank() && MetaContext.exists()
                && MetaContext.getCurrentTenantId() != null;
    }

    @Override
    public Map<String, String> resolveCrudCommands(String modelCode) {
        Map<String, String> crud = new LinkedHashMap<>();
        java.util.Set<String> explicitDefaults = new java.util.HashSet<>();
        if (modelCode == null || modelCode.isBlank()) {
            return crud;
        }
        // Explicit defaults take precedence; auxiliary commands can opt out.
        // Without that declaration, the first matching CRUD operation wins.
        // A model with no
        // command of a given type simply omits that key, so the runtime falls
        // back to the dynamic CRUD API. Non-CRUD types (query / state_transition)
        // are intentionally ignored — they are not the standard form submit path.
        for (CommandDefinitionDTO cmd : listByModelCode(modelCode)) {
            String type = cmd.getType();
            if (type == null) {
                continue;
            }
            Boolean crudDefault = extractCrudDefault(modelCode, cmd.getCode(), cmd.getExecutionConfig());
            if (Boolean.FALSE.equals(crudDefault)) {
                continue;
            }
            switch (type) {
                case "create":
                case "update":
                case "delete":
                    if (!crud.containsKey(type)
                            || (Boolean.TRUE.equals(crudDefault) && !explicitDefaults.contains(type))) {
                        crud.put(type, cmd.getCode());
                    }
                    if (Boolean.TRUE.equals(crudDefault)) {
                        explicitDefaults.add(type);
                    }
                    break;
                default:
                    break;
            }
        }
        return crud;
    }

    private Boolean extractCrudDefault(String modelCode, String code, String executionConfig) {
        if (executionConfig == null || executionConfig.isBlank()) {
            return null;
        }
        try {
            Map<String, Object> config = JsonUtil.parse(
                    executionConfig, new TypeReference<Map<String, Object>>() {});
            if (com.auraboot.framework.meta.synthesized.DynamicWriteCommandHandler
                    .isGeneratedCommand(modelCode, code, config.get("handler"))) {
                return false;
            }
            Object value = config.get("crudDefault");
            return value instanceof Boolean flag ? flag : null;
        } catch (Exception e) {
            log.debug("Failed to parse command executionConfig for CRUD default extraction", e);
            return null;
        }
    }

    @Override
    @Transactional
    public void delete(String pid) {
        log.info("Deleting command definition: {}", pid);
        CommandDefinition entity = commandDefinitionMapper.findByPid(pid);
        if (entity == null) {
            throw new BusinessException(ResponseCode.BadParam, "Command not found: " + pid);
        }
        commandDefinitionMapper.softDelete(pid);
        commandMetadataCache.evictAll();
    }

    // ==================== Binding Rules ====================

    @Override
    @Transactional
    public BindingRuleDTO addBindingRule(String commandPid, BindingRuleDTO ruleDTO) {
        log.info("Adding binding rule to command: {}", commandPid);

        CommandDefinition command = commandDefinitionMapper.findByPid(commandPid);
        if (command == null) {
            throw new BusinessException(ResponseCode.BadParam, "Command not found: " + commandPid);
        }

        BindingRule rule = new BindingRule();
        rule.setPid(UniqueIdGenerator.generate());
        rule.setTenantId(command.getTenantId());
        rule.setCommandId(command.getId());
        rule.setRuleType(ruleDTO.getRuleType());
        rule.setExpression(ruleDTO.getExpression());
        rule.setTargetModel(ruleDTO.getTargetModel());
        rule.setTargetField(ruleDTO.getTargetField());
        rule.setSourceField(ruleDTO.getSourceField());
        rule.setHandlerClass(ruleDTO.getHandlerClass());
        rule.setEventType(ruleDTO.getEventType());
        rule.setConfig(ruleDTO.getConfig() != null ? ruleDTO.getConfig() : "{}");
        rule.setSequence(ruleDTO.getSequence() != null ? ruleDTO.getSequence() : 0);
        rule.setEnabled(ruleDTO.getEnabled() != null ? ruleDTO.getEnabled() : true);
        rule.setExtension(new com.auraboot.framework.meta.entity.payload.ExtensionBean());
        rule.setStatus(StatusConstants.ACTIVE);
        rule.setDeletedFlag(false);
        rule.setCreatedAt(Instant.now());
        rule.setUpdatedAt(Instant.now());

        bindingRuleMapper.insertRule(rule);
        commandMetadataCache.evictBindingRules();

        return toRuleDTO(rule);
    }

    @Override
    @Transactional
    public void removeBindingRule(String rulePid) {
        log.info("Removing binding rule: {}", rulePid);
        bindingRuleMapper.softDelete(rulePid);
        commandMetadataCache.evictBindingRules();
    }

    @Override
    public List<BindingRuleDTO> getBindingRules(String commandPid) {
        CommandDefinition command = commandDefinitionMapper.findByPid(commandPid);
        if (command == null) {
            return List.of();
        }
        return getBindingRulesInternal(command.getId());
    }

    @Override
    @Transactional
    public void reorderBindingRules(String commandPid, List<String> rulePids) {
        log.info("Reordering binding rules for command: {}", commandPid);
        for (int i = 0; i < rulePids.size(); i++) {
            bindingRuleMapper.updateSequence(rulePids.get(i), i);
        }
        commandMetadataCache.evictBindingRules();
    }

    // ==================== Publish ====================

    @Override
    @Transactional
    public CommandDefinitionDTO publish(String pid) {
        log.info("Publishing command definition: {}", pid);

        CommandDefinition entity = commandDefinitionMapper.findByPid(pid);
        if (entity == null) {
            throw new BusinessException(ResponseCode.BadParam, "Command not found: " + pid);
        }

        if (!Status.DRAFT.getCode().equals(entity.getStatus())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "Only DRAFT commands can be published");
        }

        // Validate: command must have binding rules or execution_config
        List<BindingRule> rules = bindingRuleMapper.findByCommandId(entity.getId());
        boolean hasExecutionConfig = entity.getExecutionConfig() != null
                && !entity.getExecutionConfig().isBlank()
                && !"{}".equals(entity.getExecutionConfig().trim());
        if (rules.isEmpty() && !hasExecutionConfig) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Command must have at least one binding rule or execution config");
        }

        commandDefinitionMapper.updateStatus(entity.getId(), Status.PUBLISHED.getCode());
        entity.setStatus(Status.PUBLISHED.getCode());
        commandMetadataCache.evictCommandDefinitions();

        return toDTO(entity);
    }

    // ==================== Private Helpers ====================

    private List<BindingRuleDTO> getBindingRulesInternal(Long commandId) {
        List<BindingRule> rules = bindingRuleMapper.findByCommandId(commandId);
        return rules.stream().map(this::toRuleDTO).collect(Collectors.toList());
    }

    private ExtensionBean parseCommandExtension(String json) {
        if (json == null || json.isBlank()) return new ExtensionBean();
        ExtensionBean extension = JsonUtil.parse(json, ExtensionBean.class);
        if (extension == null) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "Command extension must be an object");
        }
        CommandDescriptionLocalization.from(extension.get("localizedDescriptions"));
        CommandDescriptionLocalization.displayNamesFrom(extension.get("localizedDisplayNames"));
        return extension;
    }

    private CommandDefinitionDTO toDTO(CommandDefinition entity) {
        CommandDefinitionDTO dto = new CommandDefinitionDTO();
        dto.setId(entity.getId());
        dto.setPid(entity.getPid());
        dto.setTenantId(entity.getTenantId());
        dto.setCode(entity.getCode());
        dto.setDisplayName(entity.getDisplayName());
        dto.setDescription(entity.getDescription());
        dto.setLocalizedDisplayNames(CommandDescriptionLocalization.displayNamesFrom(entity.getExtension() == null
                ? null : entity.getExtension().get("localizedDisplayNames")));
        dto.setLocalizedDescriptions(CommandDescriptionLocalization.from(entity.getExtension() == null
                ? null : entity.getExtension().get("localizedDescriptions")));
        dto.setModelCode(entity.getModelCode());
        dto.setType(extractCommandType(entity.getExecutionConfig()));
        dto.setInputSchema(entity.getInputSchema());
        dto.setTargetModels(entity.getTargetModels());
        dto.setExecutionConfig(entity.getExecutionConfig());
        dto.setCmdRiskLevel(entity.getCmdRiskLevel());
        dto.setVersion(entity.getVersion());
        dto.setSemver(entity.getSemver());
        dto.setIsCurrent(entity.getIsCurrent());
        dto.setStatus(entity.getStatus());
        if (entity.getCreatedAt() != null) {
            dto.setCreatedAt(java.time.LocalDateTime.ofInstant(entity.getCreatedAt(), java.time.ZoneOffset.UTC));
        }
        if (entity.getUpdatedAt() != null) {
            dto.setUpdatedAt(java.time.LocalDateTime.ofInstant(entity.getUpdatedAt(), java.time.ZoneOffset.UTC));
        }
        return dto;
    }

    private String extractCommandType(String executionConfig) {
        if (executionConfig == null || executionConfig.isBlank()) {
            return null;
        }
        try {
            Map<String, Object> config = JsonUtil.parse(
                executionConfig,
                new TypeReference<Map<String, Object>>() {}
            );
            Object type = config.get("type");
            return type != null ? String.valueOf(type) : null;
        } catch (Exception e) {
            log.debug("Failed to parse command executionConfig for type extraction", e);
            return null;
        }
    }

    private BindingRuleDTO toRuleDTO(BindingRule rule) {
        BindingRuleDTO dto = new BindingRuleDTO();
        dto.setId(rule.getId());
        dto.setPid(rule.getPid());
        dto.setCommandId(rule.getCommandId());
        dto.setRuleType(rule.getRuleType());
        dto.setExpression(rule.getExpression());
        dto.setTargetModel(rule.getTargetModel());
        dto.setTargetField(rule.getTargetField());
        dto.setSourceField(rule.getSourceField());
        dto.setHandlerClass(rule.getHandlerClass());
        dto.setEventType(rule.getEventType());
        dto.setConfig(rule.getConfig());
        dto.setSequence(rule.getSequence());
        dto.setEnabled(rule.getEnabled());
        if (rule.getCreatedAt() != null) {
            dto.setCreatedAt(java.time.LocalDateTime.ofInstant(rule.getCreatedAt(), java.time.ZoneOffset.UTC));
        }
        if (rule.getUpdatedAt() != null) {
            dto.setUpdatedAt(java.time.LocalDateTime.ofInstant(rule.getUpdatedAt(), java.time.ZoneOffset.UTC));
        }
        return dto;
    }
}
