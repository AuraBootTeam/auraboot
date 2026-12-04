package com.auraboot.framework.notification.sourcebinding;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.meta.service.ModelMutationObserver;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/** Processes newly committed sources promptly. The durable source remains available to the polling worker. */
@Component
public class RegisteredSourceCreationObserver implements ModelMutationObserver {
    private static final Logger LOG = LoggerFactory.getLogger(RegisteredSourceCreationObserver.class);
    private final HostSourceBindingProperties properties;
    private final RegisteredSourcePlanResolver planner;
    private final RegisteredSourceWorker worker;
    private final ApplicationEventPublisher events;

    public RegisteredSourceCreationObserver(HostSourceBindingProperties properties, RegisteredSourcePlanResolver planner,
            RegisteredSourceWorker worker, ApplicationEventPublisher events) {
        this.properties = properties;
        this.planner = planner;
        this.worker = worker;
        this.events = events;
    }

    record Created(long tenantId, String modelCode, String sourcePid) {}

    @Override
    public void observe(ModelDefinition model, String pid, Operation operation) {
        if (operation != Operation.CREATED || !properties.getWorker().isEnabled()) return;
        Long tenantId = MetaContext.getCurrentTenantId();
        if (tenantId != null && !bindings(tenantId, model.getCode()).isEmpty()) {
            events.publishEvent(new Created(tenantId, model.getCode(), pid));
        }
    }

    @Async("eventTaskExecutor")
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public void process(Created created) {
        for (var binding : bindings(created.tenantId(), created.modelCode())) {
            try {
                var result = worker.processCreated(binding, created.sourcePid());
                if (!result.failures().isEmpty()) {
                    LOG.warn("New notification source has unavailable deliveries: binding={}, failures={}",
                            binding.code(), result.failures());
                }
            } catch (RuntimeException failure) {
                LOG.error("New notification source processing failed: binding={}, source={}",
                        binding.code(), created.sourcePid(), failure);
            }
        }
    }

    private List<SourceBindingTypes.Binding> bindings(long tenantId, String modelCode) {
        return planner.bindings(tenantId).stream()
                .filter(binding -> binding.source().entity().modelCode().equals(modelCode)).toList();
    }
}
