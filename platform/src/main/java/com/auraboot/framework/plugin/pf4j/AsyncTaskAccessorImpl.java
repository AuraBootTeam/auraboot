package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.meta.dto.AsyncTaskDTO;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.AsyncTaskSubmitRequest;
import com.auraboot.framework.meta.service.impl.AsyncTaskServiceImpl;
import com.auraboot.framework.meta.service.impl.CommandHandlerAsyncTaskExecutor;
import com.auraboot.framework.plugin.extension.AsyncTaskAccessor;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.HashMap;
import java.util.Map;

/**
 * Host-side bridge that lets a synchronous plugin command handler offload a
 * follow-up command onto the platform's background async-task queue. Mirrors the
 * way {@code HandlerPhase} dispatches an {@code handlerParams.async} command, so
 * the deferred command runs through the same {@link CommandHandlerAsyncTaskExecutor}
 * path with the originating tenant/user context preserved.
 */
public class AsyncTaskAccessorImpl implements AsyncTaskAccessor {

    private final com.auraboot.framework.meta.service.impl.AsyncTaskExecutionContext.Checkpoint checkpoint =
            new com.auraboot.framework.meta.service.impl.AsyncTaskExecutionContext.Checkpoint();
    private final AsyncTaskServiceImpl asyncTaskService;
    private final ObjectMapper objectMapper;
    private final Long tenantId;
    private final Long userId;

    public AsyncTaskAccessorImpl(AsyncTaskServiceImpl asyncTaskService, ObjectMapper objectMapper,
                                 Long tenantId, Long userId) {
        this.asyncTaskService = asyncTaskService;
        this.objectMapper = objectMapper;
        this.tenantId = tenantId;
        this.userId = userId;
    }

    @Override
    public String submitCommandTask(String commandCode, String modelCode, String recordPid,
                                    Map<String, Object> payload) {
        return submit(commandCode, modelCode, recordPid, payload, false, null, null);
    }

    @Override
    public String submitResumableCommandTask(String commandCode, String modelCode, String recordPid,
                                              Map<String, Object> payload) {
        return submit(commandCode, modelCode, recordPid, payload, true, null, null);
    }

    @Override
    public String submitCheckpointCommandTask(String operationKey, String contractRevision,
            String commandCode, String modelCode, String recordPid, Map<String,Object> payload) {
        var parent = checkpoint.requireParent();
        if (!parent.tenantId().equals(tenantId) || !parent.createdBy().equals(userId)
                || asyncTaskService == null || operationKey == null || contractRevision == null
                || commandCode == null || commandCode.isBlank() || modelCode == null || modelCode.isBlank()
                || recordPid == null || recordPid.isBlank())
            throw new IllegalArgumentException("Incomplete checkpoint child identity");
        return submit(commandCode,modelCode,recordPid,payload,true,operationKey,contractRevision);
    }

    private String submit(String commandCode, String modelCode, String recordPid,
                          Map<String, Object> payload, boolean resumable, String operationKey, String revision) {
        if (asyncTaskService == null || commandCode == null || commandCode.isBlank()) {
            return null;
        }
        Map<String, Object> input = new HashMap<>();
        input.put("handlerCode", commandCode);
        input.put("commandCode", commandCode);
        input.put("tenantId", tenantId);
        input.put("userId", userId);
        input.put("modelCode", modelCode);
        input.put("recordPid", recordPid);
        input.put("payload", payload != null ? payload : Map.of());
        input.put("handlerParams", Map.of("async", true));
        if (resumable) {
            input.put("resumeOnRestart", true);
            input.put("dispatchThroughPipeline", true);
        }

        // Carry only a verdict applicable to this model. Cross-model follow-ups
        // must obtain their own authorization; never widen a caller's row scope.
        boolean sameIdentity = MetaContext.exists()
                && java.util.Objects.equals(tenantId, MetaContext.getCurrentTenantId())
                && java.util.Objects.equals(userId, MetaContext.getCurrentUserId());
        String permit = sameIdentity ? MetaContext.getCommandPermitScopeFor(modelCode) : null;
        if (permit != null && !resumable) {
            input.put("commandPermitScope", permit);
            String authority = MetaContext.getCommandAuthority();
            if (authority != null) input.put("commandAuthority", authority);
        }
        String userPid = sameIdentity ? MetaContext.getCurrentUserPid() : null;
        if (userPid != null) input.put("currentUserPid", userPid);


        AsyncTaskSubmitRequest request = new AsyncTaskSubmitRequest();
        request.setTaskType(CommandHandlerAsyncTaskExecutor.TASK_TYPE);
        request.setTaskName(commandCode);
        request.setInputParams(objectMapper.valueToTree(input));

        if (operationKey != null)
            return asyncTaskService.submitCheckpointChild(request, operationKey, revision, checkpoint);
        AsyncTaskDTO dto = asyncTaskService.submitTask(request, tenantId, userId);
        return dto != null ? dto.getTaskCode() : null;
    }
}
