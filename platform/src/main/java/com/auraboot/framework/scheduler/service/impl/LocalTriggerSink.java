package com.auraboot.framework.scheduler.service.impl;

import com.auraboot.framework.scheduler.entity.ScheduledTask;
import com.auraboot.framework.scheduler.service.TaskExecutor;
import com.auraboot.framework.scheduler.service.TriggerSink;
import org.springframework.stereotype.Component;

@Component
record LocalTriggerSink(TaskExecutor executor) implements TriggerSink {
    @Override public void trigger(ScheduledTask task) {
        executor.execute(task);
    }
}
