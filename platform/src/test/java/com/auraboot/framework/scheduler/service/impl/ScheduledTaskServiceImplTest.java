package com.auraboot.framework.scheduler.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.scheduler.dto.ScheduledTaskCreateRequest;
import com.auraboot.framework.scheduler.entity.ScheduledTask;
import com.auraboot.framework.scheduler.mapper.ScheduledTaskMapper;
import com.auraboot.framework.scheduler.service.SchedulerEngine;
import com.auraboot.framework.scheduler.service.TaskExecutor;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class ScheduledTaskServiceImplTest {

    @Mock
    private ScheduledTaskMapper taskMapper;
    @Mock
    private SchedulerEngine schedulerEngine;
    @Mock
    private TaskExecutor taskExecutor;

    @Mock private ScheduleChangeListener changes;

    @InjectMocks
    private ScheduledTaskServiceImpl service;

    @BeforeEach
    void tenantContext() { MetaContext.setContext(71L, null, null, "test"); }

    @AfterEach
    void clearTenantContext() { MetaContext.clear(); }

    @Test
    void create_persistsAuthenticatedTenant() {
        ScheduledTask task = service.create(baseRequest());
        assertThat(task.getTenantId()).isEqualTo(71L);
        verify(taskMapper).insert(argThat((ScheduledTask row) -> Long.valueOf(71L).equals(row.getTenantId())));
    }

    @Test
    void create_withoutTenant_rejectsBeforePersistenceOrScheduling() {
        MetaContext.setContext(null, null, null, "test");
        assertThatThrownBy(() -> service.create(baseRequest()))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("tenant");
        verifyNoInteractions(taskMapper, schedulerEngine);
    }

    @Test
    void create_withoutContext_rejectsBeforePersistenceOrScheduling() {
        MetaContext.clear();
        assertThatThrownBy(() -> service.create(baseRequest()))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("MetaContext");
        verifyNoInteractions(taskMapper, schedulerEngine);
    }

    private ScheduledTaskCreateRequest baseRequest() {
        ScheduledTaskCreateRequest r = new ScheduledTaskCreateRequest();
        r.setName("nightly");
        r.setTaskType("cron");
        r.setCronExpression("0 0 0 * * *");
        r.setHandlerBean("cleanupHandler");
        r.setHandlerMethod("run");
        r.setEnabled(true);
        return r;
    }

    @Test
    void create_validCron_persistsAndSchedules() {
        ScheduledTask result = service.create(baseRequest());
        assertThat(result.getName()).isEqualTo("nightly");
        assertThat(result.getPid()).isNotBlank();
        verify(taskMapper).insert(any(ScheduledTask.class));
        verify(changes).changed(anyString());
        verifyNoInteractions(schedulerEngine);
    }

    @Test
    void create_disabledTask_doesNotSchedule() {
        ScheduledTaskCreateRequest req = baseRequest();
        req.setEnabled(false);
        service.create(req);
        verify(schedulerEngine, never()).scheduleTask(any());
    }

    @Test
    void create_oneTimeTask_persistsNextRunAtAndSchedules() {
        Instant nextRunAt = Instant.parse("2026-06-07T09:10:11Z");
        ScheduledTaskCreateRequest req = baseRequest();
        req.setTaskType("one_time");
        req.setCronExpression(null);
        req.setNextRunAt(nextRunAt);

        ScheduledTask result = service.create(req);

        assertThat(result.getTaskType()).isEqualTo("one_time");
        assertThat(result.getNextRunAt()).isEqualTo(nextRunAt);
        verify(taskMapper).insert(any(ScheduledTask.class));
        verify(changes).changed(result.getPid());
    }

    @Test
    void create_invalidCron_throws() {
        ScheduledTaskCreateRequest req = baseRequest();
        req.setCronExpression("not-a-cron");
        assertThatThrownBy(() -> service.create(req))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Invalid cron expression");
    }

    @Test
    void getByPid_delegates() {
        ScheduledTask t = new ScheduledTask();
        when(taskMapper.findByPid("p")).thenReturn(t);
        assertThat(service.getByPid("p")).isSameAs(t);
    }

    @Test
    void listAll_delegates() {
        when(taskMapper.findAll()).thenReturn(java.util.List.of());
        assertThat(service.listAll()).isEmpty();
    }

    @Test
    void update_existing_reschedules() {
        ScheduledTask existing = new ScheduledTask();
        existing.setPid("p");
        existing.setDefinitionRevision(1L);
        when(taskMapper.editDefinition(existing)).thenReturn(1);
        existing.setEnabled(true);
        when(taskMapper.findByPid("p")).thenReturn(existing);

        ScheduledTask result = service.update("p", baseRequest());
        assertThat(result.getName()).isEqualTo("nightly");
        verify(changes).changed("p");
        verifyNoInteractions(schedulerEngine);
    }

    @Test
    void update_oneTimeTask_updatesNextRunAt() {
        ScheduledTask existing = new ScheduledTask();
        existing.setPid("p");
        existing.setDefinitionRevision(1L);
        when(taskMapper.editDefinition(existing)).thenReturn(1);
        existing.setEnabled(true);
        when(taskMapper.findByPid("p")).thenReturn(existing);
        ScheduledTaskCreateRequest req = baseRequest();
        Instant nextRunAt = Instant.parse("2026-06-07T09:10:11Z");
        req.setTaskType("one_time");
        req.setCronExpression(null);
        req.setNextRunAt(nextRunAt);

        ScheduledTask result = service.update("p", req);

        assertThat(result.getNextRunAt()).isEqualTo(nextRunAt);
        verify(taskMapper).editDefinition(existing);
        verify(changes).changed("p");
        verifyNoInteractions(schedulerEngine);
    }

    @Test
    void update_disabled_skipsScheduling() {
        ScheduledTask existing = new ScheduledTask();
        existing.setPid("p");
        existing.setDefinitionRevision(1L);
        when(taskMapper.editDefinition(existing)).thenReturn(1);
        when(taskMapper.findByPid("p")).thenReturn(existing);
        ScheduledTaskCreateRequest req = baseRequest();
        req.setEnabled(false);

        service.update("p", req);
        verify(changes).changed("p");
        verify(schedulerEngine, never()).scheduleTask(any());
    }

    @Test
    void update_missing_throws() {
        when(taskMapper.findByPid("missing")).thenReturn(null);
        assertThatThrownBy(() -> service.update("missing", baseRequest()))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void update_invalidCron_throws() {
        ScheduledTask existing = new ScheduledTask();
        when(taskMapper.findByPid("p")).thenReturn(existing);
        ScheduledTaskCreateRequest req = baseRequest();
        req.setCronExpression("???");
        assertThatThrownBy(() -> service.update("p", req))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void delete_unschedulesAndDeletes() {
        var task = new ScheduledTask();
        task.setDefinitionRevision(4L);
        when(taskMapper.findByPid("p")).thenReturn(task);
        when(taskMapper.deleteDefinition("p",4L)).thenReturn(1);
        service.delete("p");
        verify(changes).changed("p");
        verify(taskMapper).deleteDefinition("p",4L);
    }

    @Test
    void enable_updatesAndSchedules() {
        ScheduledTask t = new ScheduledTask();
        when(taskMapper.findByPid("p")).thenReturn(t);
        t.setDefinitionRevision(1L);
        when(taskMapper.updateEnabled("p",true,1L)).thenReturn(1);
        service.enable("p");
        verify(taskMapper).updateEnabled("p",true,1L);
        verify(changes).changed("p");
    }

    @Test
    void enable_taskMissing_skipsScheduling() {
        when(taskMapper.findByPid("p")).thenReturn(null);
        service.enable("p");
        verify(schedulerEngine, never()).scheduleTask(any());
    }

    @Test
    void disable_updatesAndUnschedules() {
        var task = new ScheduledTask();
        task.setDefinitionRevision(1L);
        when(taskMapper.findByPid("p")).thenReturn(task);
        when(taskMapper.updateEnabled("p",false,1L)).thenReturn(1);
        service.disable("p");
        verify(taskMapper).updateEnabled("p",false,1L);
        verify(changes).changed("p");
    }

    @Test
    void triggerManually_existingTask_executes() {
        ScheduledTask t = new ScheduledTask();
        t.setName("n");
        t.setEnabled(true);
        when(taskMapper.findByPid("p")).thenReturn(t);
        service.triggerManually("p");
        verify(schedulerEngine).triggerTask(t);
        verifyNoInteractions(taskExecutor);
    }

    @Test
    void triggerManually_missingTask_throws() {
        when(taskMapper.findByPid("missing")).thenReturn(null);
        assertThatThrownBy(() -> service.triggerManually("missing"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
