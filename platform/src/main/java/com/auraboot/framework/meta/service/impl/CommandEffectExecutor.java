package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.entity.BindingRule;
import com.auraboot.framework.meta.entity.CommandAuditLog;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.event.CommandExecutedEvent;
import com.auraboot.framework.meta.event.StateTransitionEvent;
import com.auraboot.framework.meta.mapper.CommandAuditLogMapper;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.EventStore;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.OutboxWriter;
import com.auraboot.framework.observability.TraceCorrelation;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.tracing.Tracer;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Handles EFFECT phase of the command execution pipeline.
 * Writes events to outbox and event store, records audit logs.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class CommandEffectExecutor {

    private final OutboxWriter outboxWriter;
    private final EventStore eventStore;
    private final CommandAuditLogMapper commandAuditLogMapper;
    private final DynamicDataMapper dynamicDataMapper;
    private final MetaModelService metaModelService;
    private final ObjectMapper objectMapper;
    private final Tracer tracer;

    public void executeEffectPhase(List<BindingRule> effectRules,
                            CommandDefinition command,
                            Map<String, Object> payload,
                            Map<String, Object> results,
                            Long tenantId, Long userId,
                            CommandExecuteRequest request,
                            String targetState) {
        for (BindingRule rule : effectRules) {
            String eventType = StringUtils.hasText(rule.getEventType())
                    ? rule.getEventType()
                    : "CommandExecuted";

            CommandExecutedEvent event = new CommandExecutedEvent(
                    command.getCode(), command.getModelCode(),
                    payload, results, tenantId, userId);

            // Write to outbox (same transaction) for delivery
            outboxWriter.write(event, command.getCode(), tenantId);

            // Write to event store (same transaction) for permanent history
            appendToEventStore(event, command, tenantId, userId, request);

            log.debug("Wrote event {} to outbox and event store for command {}", eventType, command.getCode());
        }

        // Record state transition event if a state change occurred
        if (targetState != null && request != null && StringUtils.hasText(request.getTargetRecordId())) {
            recordStateTransitionEvent(command, tenantId, userId, request, targetState);
        }
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void saveAuditLog(Long tenantId, String commandCode, String commandPid,
                      Long userId, Map<String, Object> requestPayload,
                      Map<String, Object> executionResult,
                      boolean success, String errorMessage,
                      long executionTimeMs, String phaseReached,
                      Map<String, Long> phaseTimings) {
        try {
            insertAudit(tenantId,commandCode,commandPid,userId,requestPayload,executionResult,
                    success,errorMessage,executionTimeMs,phaseReached,phaseTimings);
        } catch (Exception e) {
            // CATCH: safe — the audit insert owns a REQUIRES_NEW transaction, so a failed
            // business command cannot roll the evidence back with its domain transaction.
            // Audit log failure must not mask the original command error.
            log.warn("Failed to save audit log for command {}: {}", commandCode, e.getMessage());
        }
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void saveJoinedAudit(Long tenantId,String commandCode,String commandPid,Long userId,
                                Map<String,Object> payload,Map<String,Object> result,long duration,
                                String phase,Map<String,Long> timings) {
        try {
            insertAudit(tenantId,commandCode,commandPid,userId,payload,result,true,null,duration,phase,timings);
        } catch (JsonProcessingException failure) {
            throw new IllegalStateException("Cannot serialize command audit",failure);
        }
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void saveJoinedVersionRejection(Long tenantId, String commandCode, Long userId,
                                           Map<String,Object> payload, String taskCode, String reason, long duration) {
        try {
            insertAudit(tenantId, commandCode, null, userId, payload,
                    Map.of("taskCode", taskCode, "errorCode", "COMMAND_TARGET_VERSION_CONFLICT"),
                    false, reason, duration, "async_handler", Map.of());
        } catch (JsonProcessingException failure) {
            throw new IllegalStateException("Cannot serialize version rejection audit", failure);
        }
    }

    private void insertAudit(Long tenantId,String commandCode,String commandPid,Long userId,
                             Map<String,Object> requestPayload,Map<String,Object> executionResult,
                             boolean success,String errorMessage,long executionTimeMs,String phaseReached,
                             Map<String,Long> phaseTimings) throws JsonProcessingException {
        CommandAuditLog auditLog = new CommandAuditLog();
        auditLog.setTenantId(tenantId);
        auditLog.setCommandCode(commandCode);
        auditLog.setCommandPid(commandPid);
        auditLog.setUserId(userId);
        auditLog.setRequestPayload(requestPayload != null ? objectMapper.writeValueAsString(requestPayload) : null);
        auditLog.setExecutionResult(executionResult != null ? objectMapper.writeValueAsString(executionResult) : null);
        auditLog.setSuccess(success);
        auditLog.setErrorMessage(errorMessage);
        auditLog.setExecutionTimeMs(executionTimeMs);
        auditLog.setPhaseReached(phaseReached);
        auditLog.setPhaseTimings(phaseTimings != null ? objectMapper.writeValueAsString(phaseTimings) : null);
        auditLog.setCreatedAt(Instant.now());
        // Anchor the audit row to the request's OTel trace (A-G2, P1). Synchronous
        // command path -> the request span is active on this thread. Null otherwise.
        auditLog.setTraceId(TraceCorrelation.traceId(tracer));
        auditLog.setSpanId(TraceCorrelation.spanId(tracer));
        if (commandAuditLogMapper.insertLog(auditLog)!=1)
            throw new IllegalStateException("Command audit was not persisted");
    }

    private void recordStateTransitionEvent(CommandDefinition command, Long tenantId, Long userId,
                                             CommandExecuteRequest request, String targetState) {
        StateTransitionEvent transitionEvent = new StateTransitionEvent(
                command.getModelCode(), request.getTargetRecordId(),
                null, targetState, command.getCode(), tenantId, userId);
        try {
            String eventPayload = objectMapper.writeValueAsString(transitionEvent);
            Map<String, Object> metadata = new HashMap<>();
            metadata.put("userId", userId != null ? userId : 0L);
            metadata.put("commandCode", command.getCode());
            metadata.put("fromState", "");
            metadata.put("toState", targetState);

            eventStore.append(tenantId, "StateTransition", command.getModelCode(),
                    request.getTargetRecordId(), eventPayload, metadata);
        } catch (JsonProcessingException e) {
            // CATCH: JSON serialization only, no SQL — safe to log and skip
            log.warn("Failed to serialize state transition event: {}", e.getMessage());
        }
    }

    private void appendToEventStore(CommandExecutedEvent event, CommandDefinition command,
                                     Long tenantId, Long userId, CommandExecuteRequest request) {
        String aggregateType = command.getModelCode();
        String aggregateId = deriveAggregateId(event, request);
        try {
            String payload = objectMapper.writeValueAsString(event);
            Map<String, Object> metadata = new HashMap<>();
            metadata.put("userId", userId != null ? userId : 0L);
            metadata.put("commandCode", command.getCode());
            metadata.put("eventId", event.getEventId());
            metadata.put("source", "CommandExecutor");

            eventStore.append(tenantId, event.getEventType(), aggregateType, aggregateId, payload, metadata);
        } catch (EventStoreImpl.ConcurrencyException e) {
            log.warn("EventStore version conflict during EFFECT phase: {}", e.getMessage());
            throw new BusinessException(ResponseCode.BadParam,
                    "Concurrent modification detected: " + e.getMessage());
        } catch (JsonProcessingException e) {
            // CATCH: JSON serialization only, no SQL — safe to log and skip
            if (AsyncTaskExecutionContext.pipelineReview()!=null)
                throw new IllegalStateException("Cannot serialize pipeline event",e);
            log.warn("Failed to serialize event payload: {}", e.getMessage());
        }
    }

    private String deriveAggregateId(CommandExecutedEvent event, CommandExecuteRequest request) {
        if (request != null && StringUtils.hasText(request.getTargetRecordId())) {
            return request.getTargetRecordId();
        }
        if (event.getPayload() != null) {
            Object id = event.getPayload().get("id");
            if (id != null && !id.toString().isEmpty()) {
                return id.toString();
            }
        }
        return event.getEventId();
    }
}
