package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.FieldDefinition;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.QueryBuilderService;
import com.auraboot.framework.permission.service.BusinessCommandRecordAuthorization;
import lombok.RequiredArgsConstructor;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.*;

/** Authorizes ordinary record field writes against the locked, unprojected physical row. */
@Service
@RequiredArgsConstructor
public class NativeRecordFieldAuthorization {
    private final MetaModelService metadata;
    private final QueryBuilderService queries;
    private final DynamicDataMapper rows;
    private final BusinessCommandRecordAuthorization authorization;

    /** Reuse configuration in a pure batch validation/projection loop, never record decisions. */
    public <T> T withConfigurationSnapshot(String modelCode,java.util.function.Supplier<T> checks) {
        NativeHumanActor.requireCompleteIdentity();
        if (!MetaContext.exists() || MetaContext.getCurrentMemberId()==null
                || com.auraboot.framework.application.security.MachineDataAccessContext.isActive()
                || com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()
                || MetaContext.hasCommandPermitScopeFor(modelCode) && !AsyncTaskExecutionContext.isActive()) return checks.get();
        return authorization.withReadProjectionSnapshot(checks);
    }

    public void requireUpdate(String modelCode, String recordId, Map<String,Object> submitted) {
        require("update", modelCode, recordId, submitted, Set.of());
    }

    /** True only when the exact deferred root's complete business grant already checked submitted fields. */
    public boolean requireDeferredUpdate(String modelCode, String recordId, Map<String,Object> submitted) {
        if (!AsyncTaskExecutionContext.isActive()) throw denied("A claimed deferred delivery is required");
        return require("update", modelCode, recordId, submitted, Set.of());
    }

    /** Called after insertion, before materialization or observation, in the inserting transaction. */
    public void requireCreated(String modelCode, String recordId, Map<String,Object> submitted) {
        require("create", modelCode, recordId, submitted, Set.of());
    }

    /** Conditional outcomes expose observed values, so require the independent read grant too. */
    public void requireConditionalUpdate(String modelCode, String recordId,
                                         Map<String,Object> submitted, Set<String> observed) {
        require("update", modelCode, recordId, submitted, observed);
    }

    private boolean require(String action, String modelCode, String recordId, Map<String,Object> submitted,
                         Set<String> observed) {
        NativeHumanActor.requireCompleteIdentity();
        if (!MetaContext.exists() || MetaContext.getCurrentMemberId() == null
                || com.auraboot.framework.application.security.MachineDataAccessContext.isActive()
                || com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()
                || MetaContext.hasCommandPermitScopeFor(modelCode) && !AsyncTaskExecutionContext.isActive()) return false;
        Integer isolation = TransactionSynchronizationManager.getCurrentTransactionIsolationLevel();
        if (!TransactionSynchronizationManager.isActualTransactionActive()
                || TransactionSynchronizationManager.isCurrentTransactionReadOnly()
                || isolation == null || !(isolation == TransactionDefinition.ISOLATION_REPEATABLE_READ
                || isolation == TransactionDefinition.ISOLATION_SERIALIZABLE))
            throw denied("A coherent write transaction is required");
        var model = metadata.getModelDefinition(modelCode).orElseThrow(() -> denied("Model unavailable"));
        var primary = metadata.getPrimaryKeyField(modelCode);
        var conditions = new ArrayList<QueryCondition>();
        conditions.add(QueryCondition.builder().fieldName(primary.getCode()).operator(QueryCondition.Operator.EQ).value(recordId).build());
        conditions.add(QueryCondition.builder().fieldName("tenant_id").operator(QueryCondition.Operator.EQ).value(MetaContext.getCurrentTenantId()).build());
        var lockConditions = new LinkedHashMap<String,Object>();
        lockConditions.put("tenant_id", MetaContext.getCurrentTenantId());
        lockConditions.put(primary.getColumnName() != null ? primary.getColumnName() : primary.getCode(), recordId);
        if (model.isSoftDelete()) lockConditions.put("deleted_flag", false);
        var locked = rows.selectRecordWriterTargetsForUpdate(model.getTableName(), "pid", "native_target_pid", lockConditions);
        if (locked == null || locked.size() != 1) throw denied("Target record unavailable");
        var query = queries.buildConditionQuery(model, conditions);
        query.includeNativeReadAuthorization();
        var records = rows.selectByQuery(query.getSql(), query.getParameterMap());
        if (records == null || records.size() != 1) throw denied("Target record unavailable");
        var raw = records.getFirst();
        if (!(raw.get("__ab_auth_pid") instanceof String pid) || pid.isBlank()
                || raw.get("__ab_auth_tenant") == null || !raw.containsKey("__ab_auth_creator"))
            throw denied("Canonical target facts unavailable");
        if (!Objects.equals(pid, locked.getFirst().get("pid"))) throw denied("Locked target identity changed");
        var canonical = new LinkedHashMap<String,Object>(raw);
        canonical.keySet().removeIf(key -> key.startsWith("__ab_auth_"));
        for (var field : model.getFields()) {
            // JSONB virtual selections already use the logical field code. Do not replace an
            // extracted value with the containing JSON object or a display/masked value.
            if (!canonical.containsKey(field.getCode()) && field.getColumnName() != null
                    && raw.containsKey(field.getColumnName()) && !field.isJsonbVirtual())
                canonical.put(field.getCode(), raw.get(field.getColumnName()));
        }
        canonical.put("pid", pid);
        canonical.put("tenant_id", raw.get("__ab_auth_tenant"));
        // Some native tables store the host-issued numeric actor ID in a VARCHAR column.
        // Only the exact canonical decimal representation denotes this actor.
        Object creator = raw.get("__ab_auth_creator");
        Long actor = MetaContext.getCurrentUserId();
        canonical.put("created_by", actor != null && actor.toString().equals(creator) ? actor : creator);
        if (model.isSoftDelete()) canonical.put("deleted_flag", false);
        com.auraboot.framework.meta.util.JsonbFieldHelper.normalizeJsonReadValues(model, canonical);
        if ("create".equals(action) && !Objects.equals(canonical.get("created_by"), MetaContext.getCurrentUserId()))
            throw denied("Created record ownership is not the current actor");
        boolean related = com.auraboot.framework.plugin.pf4j.RelatedMutationFieldScope.permits(
                action,modelCode,pid,canonical,submitted,observed);
        // A queued command lends only the freshly checked root. Its owning business duty
        // still uses complete current scope/condition/field facts, never technical sub-permissions.
        com.auraboot.framework.permission.engine.model.BusinessGrantDecision grant = null;
        if (!related && AsyncTaskExecutionContext.isActive() && "TARGET".equals(MetaContext.getCommandPermitScopeFor(modelCode))
                && Objects.equals(pid, MetaContext.getCommandPermitTargetFor(modelCode))
                && MetaContext.getAuthorizedCommandCode() != null) {
            grant = authorization.resolveDeclaredRootWriteOrNull(MetaContext.getCurrentMemberId(),
                    MetaContext.getCommandAuthority(), modelCode, canonical, action);
        }
        boolean owningBusinessGrant = grant != null;
        if (!related && grant == null) grant = "create".equals(action)
                ? authorization.resolveOrdinaryCreate(MetaContext.getCurrentMemberId(), modelCode, canonical)
                : authorization.resolveOrdinaryUpdate(MetaContext.getCurrentMemberId(), modelCode, canonical);
        if (!related && (grant == null || !grant.result().granted()
                || !Objects.equals(grant.tenantId(), MetaContext.getCurrentTenantId())
                || !Objects.equals(grant.userId(), MetaContext.getCurrentUserId())
                || !Objects.equals(grant.memberId(), MetaContext.getCurrentMemberId())
                || !Objects.equals(grant.modelCode(), modelCode) || !Objects.equals(grant.recordPid(), pid)))
            throw denied("The complete write grant does not match this record");
        for (String key : submitted.keySet()) {
            if ("update".equals(action) && "_expectedVersion".equals(key)) continue;
            if (com.auraboot.framework.meta.constant.SystemFieldConstants.isSystemField(key)) {
                if (("pid".equals(key) || "update".equals(action) && "row_version".equals(key)) && canonical.containsKey(key)
                        && !ValidationServiceImpl.valueChanges(canonical.get(key), submitted.get(key))) continue;
                throw denied("Immutable submitted field");
            }
            FieldDefinition field = model.getFields().stream().filter(f -> key.equals(f.getCode())).findFirst().orElse(null);
            if (field == null) {
                var aliases = model.getFields().stream().filter(f -> !f.isJsonbVirtual() && key.equals(f.getColumnName())).toList();
                if (aliases.size() == 1) field = aliases.getFirst();
            }
            if (field == null) throw denied("Unknown submitted field");
            if (com.auraboot.framework.meta.constant.SystemFieldConstants.isSystemField(field.getCode())
                    || com.auraboot.framework.meta.constant.SystemFieldConstants.isSystemField(field.getColumnName()))
                throw denied("Immutable submitted field alias");
            if (!related && !grant.canWrite(field.getCode())) throw denied("Submitted field is outside the matching write grant");
        }

        if (!related && !observed.isEmpty()) {
            var readGrant = authorization.resolveOrdinaryRead(MetaContext.getCurrentMemberId(), modelCode, canonical);
            if (readGrant == null || !readGrant.result().granted()
                    || !Objects.equals(readGrant.tenantId(), MetaContext.getCurrentTenantId())
                    || !Objects.equals(readGrant.userId(), MetaContext.getCurrentUserId())
                    || !Objects.equals(readGrant.memberId(), MetaContext.getCurrentMemberId())
                    || !Objects.equals(readGrant.modelCode(), modelCode) || !Objects.equals(readGrant.recordPid(), pid)
                    || observed.stream().anyMatch(field -> !readGrant.canRead(field)))
                throw new AccessDeniedException("FIELD_READ_DENIED: conditional mutation requires matching readable grant fields");
        }
        return related || owningBusinessGrant;
    }

    private static AccessDeniedException denied(String reason) {
        return new AccessDeniedException("FIELD_WRITE_DENIED: " + reason);
    }
}
