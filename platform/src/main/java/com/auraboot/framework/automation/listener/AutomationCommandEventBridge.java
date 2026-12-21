package com.auraboot.framework.automation.listener;

import com.auraboot.framework.automation.EmployeeAuditScope;

import com.auraboot.framework.automation.trigger.AutomationTriggerService;
import com.auraboot.framework.meta.service.impl.CommandStateCheckExecutor;
import com.auraboot.module.meta.event.CommandCompletedEvent;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.util.StringUtils;

import java.util.Map;

/**
 * Bridges {@link CommandCompletedEvent} to {@link AutomationTriggerService}.
 *
 * <p>This is the missing link that makes automations fire when records are
 * created or updated via DSL Commands. Previously, {@code CommandFieldMapExecutor}
 * wrote directly to {@code dynamicDataMapper} and published the event, but no
 * listener forwarded it to the automation engine.
 *
 * <p>Uses {@code @TransactionalEventListener(AFTER_COMMIT)} so automations only
 * run after the command transaction has fully committed — consistent with how
 * the workflow event bridge and the field-change audit listener work.
 *
 * <p>Uses {@code @Async("eventTaskExecutor")} so automation execution is
 * non-blocking and cannot slow down the HTTP response.
 *
 * @author AuraBoot Team
 * @since 6.0.0
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AutomationCommandEventBridge {

    private final AutomationTriggerService automationTriggerService;
    private final CommandStateCheckExecutor commandStateCheckExecutor;
    private final com.auraboot.framework.permission.service.HumanActorContext actors;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private EmployeeAuditScope.Authority employees;

    @Async("eventTaskExecutor")
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public void onCommandCompleted(CommandCompletedEvent event) {
        if (event.getTenantId() == null || event.getTenantId() <= 0) {
            log.error("Automation event requires a positive tenantId: command={}", event.getCommandCode());
            return;
        }
        Map<String, Object> metadata = event.getMetadata();
        Object actor = metadata == null ? null : metadata.get("actorId");
        Long actorId;
        try {
            actorId = actor == null ? null : Long.valueOf(actor.toString());
        } catch (NumberFormatException exception) {
            log.error("Automation event has an invalid actorId: command={}", event.getCommandCode());
            return;
        }
        if (actorId == null || actorId <= 0) {
            // Machine-identity commands (installed integrations run as user 0) have no human
            // actor to resolve membership against; automation rules are human-actor semantics.
            // Skip quietly — this listener is @Async, so throwing here would only surface as an
            // uncaught-exception log storm on every machine command completion.
            log.debug("Skipping automation dispatch for machine-identity command completion: command={}",
                    event.getCommandCode());
            return;
        }
        if (employees != null) {
            try {
                var employee = employees.verified(event.getTenantId(), actorId);
                if (employee.isPresent()) {
                    if ("create".equalsIgnoreCase(event.getOperationType())) {
                        EmployeeAuditScope.run(employees, employee.get(), event.getModelCode(), event.getRecordId(),
                                () -> automationTriggerService.onEmployeeRecordCreate(
                                        event.getModelCode(), event.getRecordId(), event.getPayload()));
                    } else {
                        log.debug("Employee audit does not subscribe to operation {}", event.getOperationType());
                    }
                    return;
                }
            } catch (RuntimeException failure) {
                log.warn("Employee automation stopped: command={}, reason={}", event.getCommandCode(),
                        failure.getClass().getSimpleName());
                return;
            }
        }
        // This committed host event starts new work: resolve live membership, not worker identity
        // or a business payload field. Domain contexts are cleared/restored by the shared scope.
        actors.run(event.getTenantId(), actorId, null, null, () -> dispatch(event));
    }

    private void dispatch(CommandCompletedEvent event) {
        String modelCode = event.getModelCode();
        String recordPid = event.getRecordId();
        String operationType = event.getOperationType();

        if (!StringUtils.hasText(modelCode) || !StringUtils.hasText(operationType)) {
            log.debug("Skipping CommandCompletedEvent — missing modelCode or operationType: command={}",
                    event.getCommandCode());
            return;
        }

        log.debug("Bridging CommandCompletedEvent to automation: command={}, model={}, recordPid={}, op={}",
                event.getCommandCode(), modelCode, recordPid, operationType);

        try {
            switch (operationType.toLowerCase()) {
                case "create" -> handleCreate(event, modelCode, recordPid);
                case "update" -> {
                    if (configuredTransition(event) != null) {
                        handleStateTransition(event, modelCode, recordPid);
                    } else {
                        handleUpdate(event, modelCode, recordPid);
                    }
                }
                case "state_transition" -> handleStateTransition(event, modelCode, recordPid);
                case "delete" -> {
                    // delete triggers are not currently modelled in AutomationTriggerService;
                    // log at trace level so we don't spam logs for every delete command.
                    log.trace("Automation bridge: skipping delete operationType for now (model={}, recordPid={})",
                            modelCode, recordPid);
                }
                default -> log.debug("Automation bridge: unrecognized operationType='{}', skipping (model={}, recordPid={})",
                        operationType, modelCode, recordPid);
            }
        } catch (Exception e) {
            // Automation failures must never propagate back and break the caller.
            // The command already committed — we only lose the automation side-effect.
            log.error("Error bridging CommandCompletedEvent to automation: command={}, model={}, recordPid={}, op={}: {}",
                    event.getCommandCode(), modelCode, recordPid, operationType, e.getMessage(), e);
        }
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private void handleCreate(CommandCompletedEvent event, String modelCode, String recordPid) {
        Map<String, Object> recordData = event.getPayload();
        log.debug("Triggering onRecordCreate automation: model={}, recordPid={}", modelCode, recordPid);
        automationTriggerService.onRecordCreate(modelCode, recordPid, recordData);
    }

    private void handleUpdate(CommandCompletedEvent event, String modelCode, String recordPid) {
        Map<String, Object> metadata = event.getMetadata();

        @SuppressWarnings("unchecked")
        Map<String, Object> beforeData = (metadata != null)
                ? (Map<String, Object>) metadata.get("beforeSnapshot")
                : null;

        Map<String, Object> afterData = event.getPayload();

        log.debug("Triggering onRecordUpdate automation: model={}, recordPid={}", modelCode, recordPid);
        automationTriggerService.onRecordUpdate(modelCode, recordPid, beforeData, afterData);

        // Also fire per-field change triggers for each field that changed
        if (beforeData != null && afterData != null) {
            for (Map.Entry<String, Object> entry : afterData.entrySet()) {
                String fieldCode = entry.getKey();
                Object newValue = entry.getValue();
                Object oldValue = beforeData.get(fieldCode);
                if (!java.util.Objects.equals(oldValue, newValue)) {
                    log.trace("Triggering onFieldChange automation: model={}, recordPid={}, field={}",
                            modelCode, recordPid, fieldCode);
                    automationTriggerService.onFieldChange(modelCode, recordPid, fieldCode, oldValue, newValue);
                }
            }
        }
    }

    private static Map<?, ?> configuredTransition(CommandCompletedEvent event) {
        Object value = event.getMetadata() == null ? null : event.getMetadata().get("commandStateTransition");
        if (value instanceof Map<?, ?> transition
                && transition.get("stateField") instanceof String stateField && StringUtils.hasText(stateField)
                && transition.get("toState") instanceof String toState && StringUtils.hasText(toState)) {
            return transition;
        }
        return null;
    }

    private void handleStateTransition(CommandCompletedEvent event, String modelCode, String recordPid) {
        Map<String, Object> metadata = event.getMetadata();
        Map<String, Object> payload = event.getPayload();

        // Determine the state field for this model so we can extract from/to state values.
        Map<?, ?> transition = configuredTransition(event);
        String stateField = transition != null ? (String) transition.get("stateField")
                : commandStateCheckExecutor.getStateFieldForModel(modelCode);

        String fromState = null;
        String toState = transition != null ? (String) transition.get("toState") : null;

        if (StringUtils.hasText(stateField)) {
            @SuppressWarnings("unchecked")
            Map<String, Object> beforeSnapshot = (metadata != null)
                    ? (Map<String, Object>) metadata.get("beforeSnapshot")
                    : null;

            if (beforeSnapshot != null && beforeSnapshot.get(stateField) != null) {
                fromState = String.valueOf(beforeSnapshot.get(stateField));
            }
            if (toState == null && payload != null && payload.get(stateField) != null) {
                toState = String.valueOf(payload.get(stateField));
            }
        }

        if (!StringUtils.hasText(toState)) {
            // Fallback: try well-known status key names in payload
            for (String candidate : new String[]{"status", "state"}) {
                if (payload != null && payload.get(candidate) != null) {
                    toState = String.valueOf(payload.get(candidate));
                    break;
                }
            }
        }

        // Final fallback (golden FINDING-4): a state_transition command applies the
        // toState from its own config without necessarily echoing it into the event
        // payload, so toState can still be null here. Read the just-committed state
        // from the record. Without this, toState stays null, which (a) makes the
        // on_state_change toStates filter unmatchable and (b) propagates a null trigger
        // variable into the SmartEngine run → "Object.getClass() because value is null"
        // NPE, crashing EVERY on_state_change automation fired by a state transition.
        if (!StringUtils.hasText(toState) && StringUtils.hasText(stateField)) {
            toState = commandStateCheckExecutor.readCurrentState(
                    event.getTenantId(), modelCode, recordPid, stateField);
        }

        log.debug("Triggering onStateChange automation: model={}, recordPid={}, {} -> {}",
                modelCode, recordPid, fromState, toState);
        automationTriggerService.onStateChange(modelCode, recordPid, fromState, toState);

        // Also fire update trigger so automations watching field changes also respond
        @SuppressWarnings("unchecked")
        Map<String, Object> beforeData = (metadata != null)
                ? (Map<String, Object>) metadata.get("beforeSnapshot")
                : null;
        automationTriggerService.onRecordUpdate(modelCode, recordPid, beforeData, payload);
    }
}
