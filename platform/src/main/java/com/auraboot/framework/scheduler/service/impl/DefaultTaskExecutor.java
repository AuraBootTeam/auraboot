package com.auraboot.framework.scheduler.service.impl;

import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.scheduler.entity.ScheduledTask;
import com.auraboot.framework.scheduler.entity.ScheduledTaskLog;
import com.auraboot.framework.scheduler.mapper.ScheduledTaskLogMapper;
import com.auraboot.framework.scheduler.mapper.ScheduledTaskMapper;
import com.auraboot.framework.scheduler.service.TaskExecutor;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationContext;
import org.springframework.stereotype.Service;

import java.lang.reflect.Method;
import java.time.Instant;
import java.util.concurrent.*;
import com.auraboot.framework.common.constant.StatusConstants;

/**
 * Default task executor that uses reflection to invoke handler beans.
 *
 * @since 5.1.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DefaultTaskExecutor implements TaskExecutor {

    private final ApplicationContext applicationContext;
    private final ScheduledTaskLogMapper logMapper;
    private final ScheduledTaskMapper taskMapper;
    /**
     * Bounded handler pool. A task storm on a cached pool would create threads
     * without limit; here excess tasks queue and, once the queue is full, the
     * calling (scheduler) thread runs the task itself — natural backpressure
     * instead of resource exhaustion.
     */
    private final ExecutorService executorService = new java.util.concurrent.ThreadPoolExecutor(
            4, Math.max(8, Runtime.getRuntime().availableProcessors() * 2),
            60L, TimeUnit.SECONDS,
            new java.util.concurrent.LinkedBlockingQueue<>(100),
            r -> {
                Thread t = new Thread(r, "scheduled-task-handler");
                t.setDaemon(true);
                return t;
            },
            new java.util.concurrent.ThreadPoolExecutor.CallerRunsPolicy());

    @jakarta.annotation.PreDestroy
    void shutdownExecutor() {
        executorService.shutdown();
    }

    @Override
    public void execute(ScheduledTask task) {
        // Whole method is scheduler-plane state (task row + run log). The handler
        // is invoked on a separate executorService thread whose ThreadLocal scope
        // is NOT inherited — handlers stay fail-closed (tenant-exemption W3).
        MetaContext.runWithoutTenantFilter(() -> executeScoped(task));
    }

    private void recordCompletion(ScheduledTask task, Instant finished) {
        if (task.getDefinitionRevision() != null) {
            taskMapper.recordCompletion(task.getPid(), task.getDefinitionRevision(), finished);
        }
    }

    private void executeScoped(ScheduledTask task) {
        ScheduledTaskLog logEntry = new ScheduledTaskLog();
        logEntry.setTenantId(task.getTenantId());
        logEntry.setTaskPid(task.getPid());
        logEntry.setStatus(StatusConstants.RUNNING);
        logEntry.setStartedAt(Instant.now());
        logEntry.setTriggerType("scheduled");
        logEntry.setRetryCount(0);
        logMapper.insert(logEntry);

        int retries = 0;
        int maxRetries = task.getMaxRetries() != null ? task.getMaxRetries() : 0;

        while (retries <= maxRetries) {
            try {
                long timeout = task.getTimeoutMs() != null ? task.getTimeoutMs() : 300000L;
                Future<?> future = executorService.submit(() -> invokeHandler(task));
                future.get(timeout, TimeUnit.MILLISECONDS);

                logEntry.setStatus(StatusConstants.SUCCESS);
                break;
            } catch (TimeoutException e) {
                logEntry.setStatus("timeout");
                logEntry.setErrorMessage("Task timed out after " + task.getTimeoutMs() + "ms");
                break;
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                logEntry.setStatus("timeout");
                logEntry.setErrorMessage("Interrupted while waiting for scheduled task");
                break;
            } catch (Exception e) {
                retries++;
                String errorMsg = e.getCause() != null ? e.getCause().getMessage() : e.getMessage();
                if (retries > maxRetries) {
                    logEntry.setStatus(StatusConstants.FAILED);
                    logEntry.setErrorMessage(errorMsg);
                    break;
                }
                log.warn("Task {} failed (retry {}/{}): {}", task.getPid(), retries, maxRetries, errorMsg);
            }
        }

        // A history or projection failure must never rerun a completed business handler.
        Instant now = Instant.now();
        logEntry.setFinishedAt(now);
        logEntry.setDurationMs(now.toEpochMilli() - logEntry.getStartedAt().toEpochMilli());
        logEntry.setRetryCount(retries);
        logMapper.updateById(logEntry);

        recordCompletion(task, now);
    }

    /**
     * Allowed handler bean name prefix. Only beans whose name starts with one of these
     * prefixes can be invoked as scheduled task handlers — prevents arbitrary bean invocation.
     */
    private static final java.util.Set<String> ALLOWED_HANDLER_PREFIXES = java.util.Set.of(
            "scheduledTask", "taskHandler", "jobHandler", "cronHandler",
            "idempotent", "cleanup", "sync", "digest", "sla", "decisionAlarm", "invariantAlarm",
            // System task handlers registered by SystemTaskInitializer whose bean names
            // don't follow the *-prefix convention above. Listed by exact name so this
            // stays a tight allowlist, not a broadened prefix (these are concrete beans
            // defined in framework code, never tenant-supplied). Before this, none of
            // them matched a prefix, so every one silently failed the allowlist on each
            // trigger and never ran — outbox dispatch included.
            "outboxWorkerImpl", "idempotencyServiceImpl", "fieldUsageServiceImpl",
            "inboxCleanupTask", "embeddingRetryService", "documentReconcileService"
    );

    private void invokeHandler(ScheduledTask task) {
        String beanName = task.getHandlerBean();
        String methodName = task.getHandlerMethod() != null ? task.getHandlerMethod() : "execute";

        // Security: only allow whitelisted handler bean prefixes to prevent arbitrary bean invocation
        boolean allowed = ALLOWED_HANDLER_PREFIXES.stream()
                .anyMatch(prefix -> beanName.startsWith(prefix));
        if (!allowed) {
            throw new BusinessException("Scheduled task handler not in allowlist: " + beanName
                    + ". Handler bean names must start with one of: " + ALLOWED_HANDLER_PREFIXES);
        }

        // Only the reserved system job can iterate tenants. An unscoped call
        // to the normal service must never implicitly expand to all tenants.
        if ("fieldUsageServiceImpl".equals(beanName) && "refreshAllUsageCache".equals(methodName)
                && "sys-field-usage-refresh".equals(task.getPid()) && task.getTenantId() == null) {
            applicationContext.getBean(com.auraboot.framework.meta.service.impl.FieldUsageRefresh.class)
                    .refreshActiveTenants();
            return;
        }
        Object bean = applicationContext.getBean(beanName);
        try {
            Method method = bean.getClass().getMethod(methodName);
            method.invoke(bean);
        } catch (NoSuchMethodException e) {
            // Try with task parameter
            try {
                Method method = bean.getClass().getMethod(methodName, ScheduledTask.class);
                method.invoke(bean, task);
            } catch (Exception ex) {
                throw new BusinessException("Failed to invoke handler: " + beanName + "." + methodName, ex);
            }
        } catch (Exception e) {
            throw new BusinessException("Failed to invoke handler: " + beanName + "." + methodName, e);
        }
    }
}
