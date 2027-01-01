package com.auraboot.framework.meta.service;

import com.auraboot.framework.meta.dto.AsyncTaskSubmitRequest;

/** Submit the pipeline's authorized command in its transaction. Return the durable tracking code. */
@FunctionalInterface
public interface CommandTaskSubmission {
    String submit(AsyncTaskSubmitRequest task, long tenantId, long userId);
}
