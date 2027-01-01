package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import com.auraboot.framework.plugin.pf4j.AuraPluginManager;
import com.auraboot.framework.plugin.pf4j.ExtensionRegistry;
import org.springframework.test.context.TestContextManager;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/** Separate test JVM. Terminate only after the real command transaction returned, before queue completion. */
public final class PipelineAttemptProcess {
    public static void main(String[] args) throws Exception {
        var ctx=new TestContextManager(DeferredCommandAuthorizationPostgresIT.class)
                .getTestContext().getApplicationContext();
        var manager=ctx.getBean(AuraPluginManager.class);
        if (!"example.checkpoint".equals(manager.hotLoadPlugin(Path.of(args[0]))))
            throw new IllegalStateException("Missing fixture plugin");
        var extensions=ctx.getBean(ExtensionRegistry.class);
        extensions.refreshAllCaches();
        String code=args[2];
        var handler=extensions.getCommandHandler(code).orElseThrow();
        handler.getClass().getField("joined").setBoolean(null,true);
        var review=new AsyncPipelineReview(code,args[3],args[4],args[5],
                Map.of("type","custom","handler",code,"permissions",List.of(args[6]),
                        "handlerParams",Map.of("async",false,"dslPersistence",false)),args[7],()->{
            var live=extensions.getCommandHandler(code).orElseThrow();
            if (!manager.observeLoadedArtifact(live.getClass()).orElseThrow().digest().equals(args[7]))
                throw new IllegalStateException("Artifact mismatch");
            return live;
        });
        var jobs=ctx.getBean(AsyncTaskMapper.class);
        var task=MetaContext.runWithoutTenantFilter(()->jobs.selectById(Long.valueOf(args[1])));
        if (!task.getTaskCode().equals(args[8]) || !task.getTaskType().equals("command-handler")
                || !task.getStatus().equals("running") || !code.equals(task.getTaskName()))
            throw new IllegalStateException("Unexpected test queue row");
        var claim=new AsyncTaskExecutionContext.Snapshot(task.getId(),task.getTaskCode(),task.getTenantId(),
                task.getCreatedBy(),task.getExecutionToken());
        try (var ignored=AsyncTaskExecutionContext.enter(claim,()->false,task.getInputParams(),jobs)) {
            AsyncTaskExecutionContext.approvePipeline(review);
            var result=ctx.getBean(CommandHandlerAsyncTaskExecutor.class).execute(task.getInputParams(),(p,m)->{});
            if (!result.isSuccess() || handler.getClass().getField("invocations").getInt(null)!=1)
                throw new AssertionError("First command failed: "+result.getErrorMessage());
            Runtime.getRuntime().halt(79);
        }
    }
}
