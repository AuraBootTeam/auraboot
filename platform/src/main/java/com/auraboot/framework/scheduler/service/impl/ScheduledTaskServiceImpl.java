package com.auraboot.framework.scheduler.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.scheduler.dto.ScheduledTaskCreateRequest;
import com.auraboot.framework.scheduler.entity.ScheduledTask;
import com.auraboot.framework.scheduler.entity.ScheduledTaskLog;
import com.auraboot.framework.scheduler.mapper.ScheduledTaskMapper;
import com.auraboot.framework.scheduler.service.ScheduledTaskService;
import com.auraboot.framework.scheduler.service.SchedulerEngine;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

/**
 * Implementation of ScheduledTaskService.
 *
 * @since 5.1.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ScheduledTaskServiceImpl implements ScheduledTaskService {

    private final ScheduledTaskMapper taskMapper;
    private final SchedulerEngine schedulerEngine;
    private final ScheduleChangeListener changes;

    @Override
    @Transactional
    public ScheduledTask create(ScheduledTaskCreateRequest request) {
        // Validate cron expression syntax before persisting
        if ("cron".equals(request.getTaskType()) && request.getCronExpression() != null) {
            try {
                org.springframework.scheduling.support.CronExpression.parse(request.getCronExpression());
            } catch (IllegalArgumentException e) {
                throw new IllegalArgumentException("Invalid cron expression: " + e.getMessage());
            }
        }

        Long tenantId = MetaContext.getCurrentTenantId();
        if (tenantId == null || tenantId <= 0) {
            throw new IllegalStateException("Scheduled task creation requires an authenticated tenant");
        }
        ScheduledTask entity = new ScheduledTask();
        entity.setTenantId(tenantId);
        entity.setPid(UniqueIdGenerator.generate());
        entity.setName(request.getName());
        entity.setDescription(request.getDescription());
        entity.setTaskType(request.getTaskType());
        entity.setCronExpression(request.getCronExpression());
        entity.setTimezone(request.getTimezone());
        entity.setIntervalMs(request.getIntervalMs());
        entity.setNextRunAt(request.getNextRunAt());
        entity.setHandlerBean(request.getHandlerBean());
        entity.setHandlerMethod(request.getHandlerMethod());
        entity.setParams(request.getParams());
        entity.setMaxRetries(request.getMaxRetries());
        entity.setTimeoutMs(request.getTimeoutMs());
        entity.setEnabled(request.isEnabled());

        taskMapper.insert(entity);

        entity.setDefinitionRevision(1L);
        if (entity.getEnabled()) changes.changed(entity.getPid());

        log.info("Created scheduled task: pid={}, name={}, type={}", entity.getPid(), entity.getName(), entity.getTaskType());
        return entity;
    }

    @Override
    public ScheduledTask getByPid(String pid) {
        return taskMapper.findByPid(pid);
    }

    @Override
    public List<ScheduledTask> listAll() {
        return taskMapper.findAll();
    }

    @Override
    @Transactional
    public ScheduledTask update(String pid, ScheduledTaskCreateRequest request) {
        ScheduledTask existing = taskMapper.findByPid(pid);
        if (existing == null) {
            throw new IllegalArgumentException("Scheduled task not found: " + pid);
        }

        // G-7: validate cron expression syntax before persisting (mirrors create()).
        if ("cron".equals(request.getTaskType()) && request.getCronExpression() != null) {
            try {
                org.springframework.scheduling.support.CronExpression.parse(request.getCronExpression());
            } catch (IllegalArgumentException e) {
                throw new IllegalArgumentException("Invalid cron expression: " + e.getMessage());
            }
        }

        checkRevision(existing, request.getExpectedRevision());
        existing.setName(request.getName());
        existing.setDescription(request.getDescription());
        existing.setTaskType(request.getTaskType());
        existing.setCronExpression(request.getCronExpression());
        existing.setTimezone(request.getTimezone());
        existing.setIntervalMs(request.getIntervalMs());
        existing.setNextRunAt(request.getNextRunAt());
        existing.setHandlerBean(request.getHandlerBean());
        existing.setHandlerMethod(request.getHandlerMethod());
        existing.setParams(request.getParams());
        existing.setMaxRetries(request.getMaxRetries());
        existing.setTimeoutMs(request.getTimeoutMs());
        existing.setEnabled(request.isEnabled());

        requireChange(taskMapper.editDefinition(existing));
        changes.changed(pid);
        return taskMapper.findByPid(pid);
    }

    private static void checkRevision(ScheduledTask task, Long expected) {
        if (task.getDefinitionRevision() == null || (expected != null && !expected.equals(task.getDefinitionRevision())))
            throw new org.springframework.dao.OptimisticLockingFailureException("Stale scheduled task definition");
    }

    private static void requireChange(int rows) {
        if (rows != 1)
            throw new org.springframework.dao.OptimisticLockingFailureException("Scheduled task changed concurrently");
    }

    private void changeState(String pid, Long expected, Boolean enabled) {
        var task = taskMapper.findByPid(pid);
        if (task == null) {
            if (expected != null) requireChange(0);
            return;
        }
        checkRevision(task, expected);
        long revision = task.getDefinitionRevision();
        requireChange(enabled == null ? taskMapper.deleteDefinition(pid, revision)
                : taskMapper.updateEnabled(pid, enabled, revision));
        changes.changed(pid);
    }

    @Override @Transactional
    public void delete(String pid) { delete(pid, null); }

    @Override @Transactional
    public void delete(String pid, Long expectedRevision) { changeState(pid, expectedRevision, null); }

    @Override @Transactional
    public void enable(String pid) { enable(pid, null); }

    @Override @Transactional
    public void enable(String pid, Long expectedRevision) { changeState(pid, expectedRevision, true); }

    @Override @Transactional
    public void disable(String pid) { disable(pid, null); }

    @Override @Transactional
    public void disable(String pid, Long expectedRevision) { changeState(pid, expectedRevision, false); }

    @Override
    public ScheduledTaskLog triggerManually(String pid) {
        ScheduledTask task = taskMapper.findByPid(pid);
        if (task == null) {
            throw new IllegalArgumentException("Scheduled task not found: " + pid);
        }
        if (!Boolean.TRUE.equals(task.getEnabled())) throw new IllegalStateException("Scheduled task is disabled");
        if ("cluster".equals(task.getSchedulerType())) throw new IllegalStateException("Cluster request ID required");
        log.info("Manually triggering task: pid={}, name={}", pid, task.getName());
        schedulerEngine.triggerTask(task);
        return null; // Log is created within the executor
    }
}
