package com.auraboot.framework.scheduler.service;

import com.auraboot.framework.scheduler.entity.ScheduledTask;

/** Local dispatch boundary. Returning from a trigger is not a durable receipt. */
@FunctionalInterface
public interface TriggerSink {
    void trigger(ScheduledTask task);
}
