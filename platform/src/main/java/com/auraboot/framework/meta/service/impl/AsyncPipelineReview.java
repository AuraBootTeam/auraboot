package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.dto.CommandExecuteResult;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.sql.Connection;
import java.util.Map;
import java.util.Objects;
import java.util.function.Supplier;

/**
 * Single-use host approval for a short, database-only command. No request attribute enables it.
 * A new attempt must independently obtain the same review before it can use the retained outcome.
 */
public final class AsyncPipelineReview {
    public static final String OPERATION="@async-pipeline-v1";
    private final String command, model, definitionPid, effectPid, contract;
    private final Map<String,Object> configuration;
    private final Supplier<CommandHandlerExtension> verified;
    private final CommandHandlerExtension pinned;
    private CommandExecuteRequest request;
    private CommandPipelineContext context;
    private boolean entered, completed;

    AsyncPipelineReview(String command,String model,String definitionPid,String effectPid,
                        Map<String,Object> configuration,String contract,Supplier<CommandHandlerExtension> verified) {
        this.command=Objects.requireNonNull(command);
        this.model=Objects.requireNonNull(model);
        this.definitionPid=Objects.requireNonNull(definitionPid);
        this.effectPid=Objects.requireNonNull(effectPid);
        if (!(configuration.get("permissions") instanceof java.util.List<?> permissions)
                || permissions.isEmpty() || permissions.stream().anyMatch(v->!(v instanceof String duty) || duty.isBlank()))
            throw new IllegalArgumentException("Explicit command permissions required");
        this.configuration=Map.of("type","custom","handler",command,"permissions",java.util.List.copyOf(permissions),
                "handlerParams",Map.of("async",false,"dslPersistence",false));
        this.contract=Objects.requireNonNull(contract);
        this.verified=verified;
        pinned=Objects.requireNonNull(verified.get());
        if (contract.isBlank() || !this.configuration.equals(configuration))
            throw new IllegalArgumentException("Unsupported pipeline contract");
    }

    void bind(CommandExecuteRequest submitted, String code, CommandHandlerExtension handler) {
        if (request!=null || !command.equals(code) || handler!=pinned || pinned!=verified.get()
                || TransactionSynchronizationManager.isActualTransactionActive())
            throw new IllegalStateException("Unapproved pipeline entry");
        request=submitted;
        submitted.setClientRequestId("attempt-"+AsyncTaskExecutionContext.require().taskId());
    }

    CommandExecuteResult execute(String code,CommandExecuteRequest submitted,Supplier<CommandExecuteResult> operation) {
        if (entered || request==null || submitted!=request || !command.equals(code) || request.isDryRun()
                || !Objects.equals(TransactionSynchronizationManager.getCurrentTransactionIsolationLevel(),
                        Connection.TRANSACTION_REPEATABLE_READ))
            throw new IllegalStateException("Invalid pipeline transaction");
        entered=true;
        return new AsyncTaskExecutionContext.Checkpoint().apply(() -> {
            var result=operation.get();
            if (context==null || result==null || !"completed".equals(result.getPhaseReached())
                    || completed==result.isIdempotentReplay() || pinned!=verified.get())
                throw new IllegalStateException("Incomplete pipeline outcome");
            return result;
        });
    }

    public Map<String,Object> intent(CommandPipelineContext ctx,Map<String,Object> original) {
        var rules=ctx.getRulesByType();
        if (!entered || context!=null || ctx.getRequest()!=request || !command.equals(ctx.getCommandCode())
                || !model.equals(ctx.getCommand().getModelCode()) || !definitionPid.equals(ctx.getCommand().getPid())
                || !configuration.equals(ctx.getExecConfig()) || rules.size()!=1 || !rules.containsKey("effect")
                || rules.get("effect").size()!=1 || !effectPid.equals(rules.get("effect").getFirst().getPid())
                || !"CommandExecuted".equals(rules.get("effect").getFirst().getEventType())
                || pinned!=verified.get())
            throw new IllegalStateException("Unapproved pipeline definition");
        context=ctx;
        return Map.of("command",original,"definition",definitionPid,"effect",effectPid,
                "contract",contract,"task",AsyncTaskExecutionContext.require().taskCode(),"configuration",configuration);
    }

    public void checkHandler(CommandPipelineContext ctx,CommandHandlerExtension handler,boolean chained) {
        if (context==null || ctx!=context || handler!=pinned || chained || verified.get()!=pinned)
            throw new IllegalStateException("Unapproved pipeline handler");
    }

    public void completed(CommandPipelineContext ctx) {
        if (context==null || ctx!=context || completed) throw new IllegalStateException("Unexpected completion");
        completed=true;
    }
}
