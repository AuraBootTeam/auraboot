package com.auraboot.framework.automation.trigger;

import java.util.Map;

/**
 * Optional host replacement for the in-memory after-commit record notification.
 * Append synchronously to the same transaction or throw. Do not execute automation
 * actions here. The caller still owns the supplied row images.
 */
@FunctionalInterface
public interface RecordAutomationPublisher {
    enum Operation { CREATE, UPDATE }

    void append(Operation operation, String model, String recordPid,
                Map<String,Object> before, Map<String,Object> after);
}
