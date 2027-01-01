package com.auraboot.framework.scheduler.service.impl;

import com.auraboot.framework.runtime.LocalRuntime;
import com.auraboot.framework.runtime.RuntimeLifecycle;
import static com.auraboot.framework.runtime.RuntimeAdmission.Capability.SCHEDULER;
import static com.auraboot.framework.runtime.RuntimeAdmission.Intent.REGISTER;
import com.auraboot.framework.common.util.TenantClock;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.scheduler.entity.ScheduledTask;
import com.auraboot.framework.scheduler.mapper.ScheduledTaskMapper;
import com.auraboot.framework.scheduler.service.SchedulerEngine;
import com.auraboot.framework.scheduler.service.TaskExecutor;
import jakarta.annotation.PreDestroy;
import com.auraboot.framework.scheduler.service.TriggerSink;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.TaskScheduler;
import org.springframework.scheduling.support.CronTrigger;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledFuture;

/**
 * Database-backed scheduler engine using Spring TaskScheduler.
 * Loads enabled tasks from DB on startup and registers them for scheduling.
 *
 * @since 5.1.0
 */
@Slf4j
@Service
@ConditionalOnProperty(name = "aura.scheduler.engine", havingValue = "local", matchIfMissing = true)
public class DatabaseSchedulerEngine implements SchedulerEngine {
    private final RuntimeLifecycle runtime;


    private static final ZoneId UTC = ZoneId.of("UTC");

    private final ScheduledTaskMapper taskMapper;
    private final TriggerSink triggerSink;
    private final TaskScheduler taskScheduler;
    private final TenantClock tenantClock;

    public DatabaseSchedulerEngine(ScheduledTaskMapper mapper, TaskExecutor executor,
                                   TaskScheduler scheduler, TenantClock tenantClock) {
        this(mapper, new LocalTriggerSink(executor), scheduler, tenantClock, new LocalRuntime());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public DatabaseSchedulerEngine(ScheduledTaskMapper mapper, TriggerSink triggerSink,
                                   TaskScheduler scheduler, TenantClock tenantClock, RuntimeLifecycle runtime) {
        this.taskMapper = mapper;
        this.triggerSink = triggerSink;
        this.taskScheduler = scheduler;
        this.tenantClock = tenantClock;
        this.runtime = runtime;
    }

    /** Operational exclusion only; persisted task definitions are left intact. */
    @Value("${aura.scheduler.excluded-task-pids:}")
    private Set<String> excludedTaskPids = Set.of();

    private final Map<String, ScheduledFuture<?>> scheduledFutures = new ConcurrentHashMap<>();

    /**
     * Optional cross-instance trigger claim. The engine schedules every
     * enabled task into local memory, so a second instance would fire each
     * task again; a short-lived Redis claim per trigger (SET NX EX) lets only
     * one instance run a given tick. Absent Redis (single-instance dev) the
     * claim is skipped — behavior is unchanged from before.
     */
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private org.springframework.data.redis.core.StringRedisTemplate claimRedis;

    private static final java.time.Duration CLAIM_TTL = java.time.Duration.ofSeconds(60);
    private static final String CLAIM_KEY_PREFIX = "aura:sched:claim:";

    @Value("${aura.scheduler.claim-key-prefix:${REDIS_KEY_PREFIX:aura:}sched:claim:}")
    private String claimKeyPrefix = CLAIM_KEY_PREFIX;

    private boolean currentLocal(ScheduledTask task) {
        Long revision = task.getDefinitionRevision();
        return revision != null && !excludedTaskPids.contains(task.getPid())
                && MetaContext.runWithoutTenantFilter(() -> taskMapper.currentLocal(task.getPid(), revision)) == 1;
    }

    private boolean claimTrigger(ScheduledTask task) {
        if (claimRedis == null) {
            return true; // single-instance: nothing to compete with
        }
        try {
            String holder = java.net.InetAddress.getLocalHost().getHostName()
                    + "-" + ProcessHandle.current().pid();
            Boolean won = claimRedis.opsForValue().setIfAbsent(
                    claimKeyPrefix + task.getPid(), holder, claimDuration(task));
            return Boolean.TRUE.equals(won);
        } catch (Exception e) {
            // Fail open: Redis unavailability must not silently disable all
            // scheduled tasks; duplicate suppression simply degrades until it
            // recovers (same exposure as before this guard existed).
            log.warn("Trigger claim unavailable for task {} ({}); proceeding without cross-instance guard",
                    task.getPid(), e.getMessage());
            return true;
        }
    }

    private Duration claimDuration(ScheduledTask task) {
        // The distributed duplicate guard must not turn a short configured interval into a one-minute cooldown.
        if ("interval".equals(task.getTaskType()) && task.getIntervalMs() != null && task.getIntervalMs() > 0) {
            return Duration.ofMillis(Math.min(CLAIM_TTL.toMillis(), task.getIntervalMs()));
        }
        return CLAIM_TTL;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void init() {
        start();
    }

    @PreDestroy
    public void destroy() {
        stop();
    }

    @Override
    public synchronized void start() {
        if (!runtime.evaluate(SCHEDULER, REGISTER).allowed()) return;
        log.info("Starting database scheduler engine...");
        // Engine lifecycle threads have no MetaContext; the task registry itself
        // is scheduler-plane state (tenant-exemption cleanup W3).
        List<ScheduledTask> tasks = MetaContext.runWithoutTenantFilter(
                () -> taskMapper.findAllEnabled());
        int scheduled = 0;
        for (ScheduledTask task : tasks) {
            try {
                scheduleTask(task);
                if (scheduledFutures.containsKey(task.getPid())) scheduled++;
            } catch (Exception e) {
                log.error("Failed to schedule task: pid={}, type={}, error={}",
                        task.getPid(), task.getTaskType(), e.getMessage(), e);
            }
        }
        log.info("Scheduler engine started: {}/{} tasks scheduled", scheduled, tasks.size());
    }

    @Override
    public synchronized void stop() {
        log.info("Stopping scheduler engine...");
        scheduledFutures.values().forEach(future -> future.cancel(false));
        scheduledFutures.clear();
    }

    @Override
    public synchronized void reload() {
        stop();
        start();
    }

    @Override
    public synchronized void scheduleTask(ScheduledTask task) {
        if (task == null || task.getPid() == null) return;

        if (!runtime.evaluate(SCHEDULER, REGISTER).allowed()) return;
        // Remove existing schedule if present
        unscheduleTask(task.getPid());
        if ("cluster".equals(task.getSchedulerType())) return;

        if (excludedTaskPids.contains(task.getPid())) {
            log.warn("Scheduled task excluded by startup configuration: pid={}", task.getPid());
            return;
        }

        Runnable runnable = () -> {
            var permit = runtime.begin(SCHEDULER);
            if (permit.isEmpty()) return;
            try (var trigger = permit.get()) {
                if (!currentLocal(task)) return;
                if (!claimTrigger(task)) {
                    log.debug("Task tick claimed by another instance: pid={}", task.getPid());
                    return;
                }
                triggerSink.trigger(task);
            } catch (Exception e) {
                log.error("Task execution failed: pid={}, error={}", task.getPid(), e.getMessage());
            }
        };

        ScheduledFuture<?> future = null;
        String taskType = task.getTaskType();

        if ("cron".equals(taskType) && task.getCronExpression() != null) {
            // Resolve effective timezone: task-level → tenant-level → UTC
            TimeZone effectiveTimeZone = resolveTimeZone(task);
            // Validate CRON expression before scheduling
            try {
                new CronTrigger(task.getCronExpression(), effectiveTimeZone);
            } catch (IllegalArgumentException e) {
                log.error("Invalid CRON expression for task {}: '{}'", task.getPid(), task.getCronExpression());
                return;
            }
            future = taskScheduler.schedule(runnable, new CronTrigger(task.getCronExpression(), effectiveTimeZone));
            log.debug("Scheduled CRON task: pid={}, cron='{}', timezone={}",
                    task.getPid(), task.getCronExpression(), effectiveTimeZone.getID());
        } else if ("interval".equals(taskType) && task.getIntervalMs() != null) {
            future = taskScheduler.scheduleAtFixedRate(runnable, Duration.ofMillis(task.getIntervalMs()));
        } else if ("one_time".equals(taskType)) {
            // Use task's next_run_at time if available, otherwise run after 1s
            java.time.Instant nextRunAt = task.getNextRunAt();
            if (nextRunAt != null && nextRunAt.isAfter(java.time.Instant.now())) {
                future = taskScheduler.schedule(runnable, nextRunAt);
            } else {
                future = taskScheduler.schedule(runnable, java.time.Instant.now().plusMillis(1000));
            }
        }

        if (future != null) {
            scheduledFutures.put(task.getPid(), future);
            log.debug("Scheduled task: pid={}, type={}", task.getPid(), taskType);
        }
    }

    @Override
    public synchronized void unscheduleTask(String taskPid) {
        ScheduledFuture<?> future = scheduledFutures.remove(taskPid);
        if (future != null) {
            future.cancel(false);
            log.debug("Unscheduled task: pid={}", taskPid);
        }
    }

    @Override
    public void triggerTask(ScheduledTask task) {
        if (task == null || task.getPid() == null) {
            return;
        }
        try (var trigger = runtime.begin(SCHEDULER)
                .orElseThrow(() -> new IllegalStateException("Scheduler is not accepting new triggers"))) {
            if (!currentLocal(task)) throw new IllegalStateException("Inactive scheduled task definition");
            triggerSink.trigger(task);
        }
    }

    /**
     * Resolves the effective {@link TimeZone} for a CRON task using a 3-level fallback:
     * <ol>
     *   <li>Task-level {@code timezone} column (explicit override)</li>
     *   <li>Tenant's configured timezone via {@link TenantClock} (requires {@code tenantId})</li>
     *   <li>UTC (safe default)</li>
     * </ol>
     * <p>
     * NOTE: This method is called from the scheduler initialization thread, where
     * {@code MetaContext} may be empty. We therefore bypass MetaContext and query
     * {@link TenantClock} directly with the task's {@code tenantId}.
     */
    private TimeZone resolveTimeZone(ScheduledTask task) {
        // 1. Task-level explicit timezone
        if (task.getTimezone() != null && !task.getTimezone().isBlank()) {
            try {
                ZoneId zoneId = ZoneId.of(task.getTimezone());
                return TimeZone.getTimeZone(zoneId);
            } catch (Exception e) {
                log.warn("Invalid timezone '{}' on task {}, falling back to tenant timezone",
                        task.getTimezone(), task.getPid());
            }
        }

        // 2. Tenant-level timezone from TenantClock (bypasses MetaContext)
        if (task.getTenantId() != null) {
            try {
                ZoneId tenantZone = tenantClock.getZoneId(task.getTenantId());
                if (tenantZone != null) {
                    return TimeZone.getTimeZone(tenantZone);
                }
            } catch (Exception e) {
                log.warn("Failed to resolve tenant timezone for tenantId={}, falling back to UTC",
                        task.getTenantId());
            }
        }

        // 3. UTC fallback
        return TimeZone.getTimeZone(UTC);
    }
}
