package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.TestApplication;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.integration.BaseIntegrationTest;
import com.auraboot.framework.meta.constant.DataType;
import com.auraboot.framework.meta.constant.Status;
import com.auraboot.framework.meta.entity.*;
import com.auraboot.framework.meta.entity.payload.*;
import com.auraboot.framework.meta.mapper.*;
import com.auraboot.framework.meta.service.*;
import com.auraboot.framework.permission.service.*;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import com.auraboot.framework.plugin.pf4j.ExtensionRegistry;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.annotation.*;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import static org.assertj.core.api.Assertions.*;
import static org.awaitility.Awaitility.await;
import static org.mockito.Mockito.doReturn;

/** Actual queue claims, IAM/pipeline decisions and native checkpoint writes; only the handler is a controlled seam. */
@SpringBootTest(classes=TestApplication.class, properties="spring.data.redis.host=")
@Transactional(propagation=Propagation.NEVER)
class DeferredCommandAuthorizationPostgresIT extends BaseIntegrationTest {
    @Autowired JdbcTemplate jdbc;
    @Autowired MetaModelMapper models;
    @Autowired MetaFieldMapper fields;
    @Autowired MetaModelFieldBindingMapper bindings;
    @Autowired SchemaManagementService schema;
    @Autowired MetaModelService metadata;
    @Autowired CommandMetadataCacheService commands;
    @Autowired AsyncTaskMapper jobs;
    @Autowired AsyncTaskServiceImpl tasks;
    @Autowired CommandHandlerAsyncTaskExecutor worker;
    @Autowired ClaimedCommandRunner claimedCommands;
    @Autowired UserPermissionService permissions;
    @Autowired DataScopeService scopes;
    @Autowired FieldPermissionService fieldPermissions;
    @Autowired ObjectMapper json;
    @Autowired com.auraboot.framework.plugin.pf4j.AuraPluginManager manager;
    @MockitoSpyBean ExtensionRegistry extensions;
    Model model;
    Field field;
    String code, duty, table, root, label;
    final List<Long> jobIds = new ArrayList<>();
    final AtomicInteger calls = new AtomicInteger();
    volatile boolean nestedCheckpoint;
    volatile boolean revokeBetweenSteps;
    volatile Long withdrawnRoleAssignment;
    volatile boolean abortAfterMutation;
    final AtomicInteger secondStep = new AtomicInteger();

    @BeforeEach void fixture(TestInfo info) throws Exception {
        String suffix=Long.toUnsignedString(System.nanoTime());
        String modelCode="da_root_"+suffix;
        label="da_label_"+suffix;code="deferred_fixture:"+suffix;duty="deferred."+suffix+".execute";
        model=new Model();model.setPid(UniqueIdGenerator.generate());model.setTenantId(tenant());
        model.setCode(modelCode);model.setVersion(1);model.setIsCurrent(true);model.setStatus(Status.PUBLISHED.getCode());
        model.setCreatedAt(Instant.now());model.setUpdatedAt(Instant.now());model.setDeletedFlag(false);
        var extension=new ExtensionBean();extension.setExtension(new HashMap<>(Map.of("modelType","entity","softDelete",true)));
        model.setExtension(extension);models.insert(model);
        field=new Field();field.setPid(UniqueIdGenerator.generate());field.setTenantId(tenant());field.setCode(label);
        field.setDataType(DataType.STRING.getCode());field.setVersion(1);field.setIsCurrent(true);field.setStatus(Status.PUBLISHED.getCode());
        field.setCreatedAt(Instant.now());field.setUpdatedAt(Instant.now());field.setDeletedFlag(false);field.setFeature(new FieldFeatureBean());fields.insert(field);
        var binding=new ModelFieldBinding();binding.setTenantId(tenant());binding.setModelId(model.getId());binding.setFieldId(field.getId());binding.setFieldOrder(0);bindings.insert(binding);
        var result=schema.createTableByModel(modelCode);assertThat(result.isSuccess()).as(result.getErrorMessage()).isTrue();
        table=metadata.getModelDefinition(modelCode).orElseThrow().getTableName();assertThat(table).matches("mt_da_root_[0-9]+");
        root=UniqueIdGenerator.generate();
        jdbc.update("INSERT INTO "+table+" (id,pid,tenant_id,created_by,updated_by,row_version,deleted_flag,"+label+") VALUES (?,?,?,?,?,0,false,?)",
                IdWorker.getId(),root,tenant(),getTestUser().getId(),getTestUser().getId(),"draft");
        grantCommittedPermissionToTestRole(duty,"API",modelCode,"execute","Deferred fixture duty");
        for(String action:List.of("read","update")) grantCommittedPermissionToTestRole("model."+modelCode+"."+action,"model",modelCode,action,"Deferred fixture "+action);
        jdbc.update("""
                INSERT INTO ab_command_definition(id,pid,tenant_id,code,model_code,execution_config,version,is_current,row_version,status,deleted_flag,created_at,updated_at)
                VALUES (?,?,?,?,?,?::jsonb,1,true,0,'published',false,now(),now())
                """,IdWorker.getId(),UniqueIdGenerator.generate(),tenant(),code,modelCode,json.writeValueAsString(config(code)));
        commands.evictAll();
        if (info.getTags().contains("pf4j-checkpoint")) return;
        CommandHandlerExtension handler=new CommandHandlerExtension() {
            public String getCommandType(){return code;}
            public boolean supportsDryRun(){return false;}
            public boolean requiresDslPersistence(String c,Map<String,Object> config,com.auraboot.framework.meta.dto.CommandExecuteRequest request){return false;}
            public Object execute(CommandContext context) {
                calls.incrementAndGet();
                assertThat(TransactionSynchronizationManager.isActualTransactionActive()).as("authorization transaction ended before checkpoint work").isFalse();
                assertThat(MetaContext.getCommandAuthority()).isEqualTo(duty);
                assertThat(MetaContext.getCommandPermitScope()).isEqualTo("TARGET");
                assertThat(MetaContext.getCommandExpectedVersion(model.getCode(),root)).isEqualTo(0L);
                assertThat(context.tenantSecretAccessor()).isNull();
                assertThat(context.independentTransactionAccessor()).isNotNull();
                context.independentTransactionAccessor().requiresNew(db->{
                    assertThat(TransactionSynchronizationManager.getCurrentTransactionIsolationLevel()).isEqualTo(java.sql.Connection.TRANSACTION_REPEATABLE_READ);
                    db.update(model.getCode(),root,Map.of(label,context.payload().get(label)));
                    if (nestedCheckpoint) context.independentTransactionAccessor().requiresNew(inner -> {
                        secondStep.incrementAndGet();
                        return null;
                    });
                    if (abortAfterMutation) throw new IllegalStateException("Interrupted before proof");
                    return null;
                });
                if (revokeBetweenSteps) {
                    if (withdrawnRoleAssignment == null) {
                        assertThat(jdbc.update("UPDATE ab_tenant_member SET status='inactive' WHERE tenant_id=? AND id=?",
                                tenant(),getTestTenantMember().getId())).isOne();
                    } else {
                        // Keep the same member and the thread's already populated permission caches.
                        assertThat(jdbc.update("UPDATE ab_user_role SET deleted_flag=true WHERE tenant_id=? AND id=?",
                                tenant(),withdrawnRoleAssignment)).isOne();
                    }
                    context.independentTransactionAccessor().requiresNew(db -> {
                        secondStep.incrementAndGet();
                        return null;
                    });
                }
                afterHandler.run();
                return Map.of("success",true);
            }
        };
        doReturn(Optional.of(handler)).when(extensions).getCommandHandler(code);
    }

    Map<String,Object> config(String handler){return Map.of("type","custom","handler",handler,"permissions",List.of(duty),"handlerParams",Map.of("async",false,"dslPersistence",false));}
    Long tenant(){return getTestTenant().getId();}
    Map<String,Object> row(){return jdbc.queryForMap("SELECT * FROM "+table+" WHERE pid=?",root);}
    String grants(){return jdbc.queryForObject("SELECT jsonb_agg(to_jsonb(g) ORDER BY g.id)::text FROM ab_role_permission g JOIN ab_permission p ON p.id=g.permission_id WHERE g.tenant_id=? AND p.resource_code=?",String.class,tenant(),model.getCode());}
    void evict(){permissions.evictRoleUsers(tenant(),getTestRole().getId());permissions.evictUserPermissions(tenant(),getTestUser().getId());}
    AsyncTask queued() {
        var input=json.createObjectNode();input.put("handlerCode",code);input.put("commandCode",code);
        input.put("tenantId",tenant());input.put("userId",getTestUser().getId());input.put("currentUserPid",getTestUser().getPid());
        input.put("modelCode",model.getCode());input.put("recordPid",root);input.put("commandAuthority","old.unrelated.allow");input.put("commandPermitScope","ALL");
        input.set("handlerParams",json.valueToTree(Map.of("tenantSecretRead",true)));
        input.set("payload",json.valueToTree(Map.of(label,"approved")));
        var job=new AsyncTask();job.setTenantId(tenant());job.setTaskCode(UniqueIdGenerator.generate());job.setTaskType("command-handler");job.setTaskName(code);
        job.setStatus("pending");job.setPriority(5);job.setProgress(0);job.setInputParams(input);job.setRetryCount(0);job.setMaxRetries(0);
        job.setCreatedBy(getTestUser().getId());job.setCreatedAt(Instant.now());job.setTimeoutSeconds(30);jobs.insert(job);jobIds.add(job.getId());return job;
    }
    AsyncTask execute(AsyncTask job) {
        tasks.executeTaskAsync(job.getId(),tenant());
        await().atMost(Duration.ofSeconds(20)).until(()->{
            String status=jdbc.queryForObject("SELECT status FROM ab_async_task WHERE id=?",String.class,job.getId());
            return Set.of("completed","failed").contains(status);
        });
        return jobs.selectById(job.getId());
    }
    void deniedWithoutWrite(AsyncTask job){var before=row();String grants=grants();var done=execute(job);assertThat(done.getStatus()).as(done.getErrorMessage()).isEqualTo("failed");assertThat(calls).hasValue(0);assertThat(row()).isEqualTo(before);assertThat(grants()).isEqualTo(grants);}

    @Test void nestedCheckpointFailsBeforeOpeningAnotherTransaction() {
        var before = row();
        nestedCheckpoint = true;
        var result = execute(queued());
        assertThat(result.getStatus()).isEqualTo("failed");
        assertThat(result.getErrorMessage()).contains("Nested checkpoints");
        assertThat(secondStep).hasValue(0);
        assertThat(row()).isEqualTo(before);
    }

    @ParameterizedTest @ValueSource(booleans={false,true})
    void firstStepSurvivesRevocationButSecondCallbackNeverStarts(boolean roleOnly) {
        revokeBetweenSteps = true;
        if (roleOnly) {
            withdrawnRoleAssignment = jdbc.queryForObject("""
                SELECT id FROM ab_user_role WHERE tenant_id=? AND member_id=? AND role_id=?
                AND status='active' AND deleted_flag=false
                """,Long.class,tenant(),getTestTenantMember().getId(),getTestRole().getId());
        }
        try {
            assertThat(execute(queued()).getStatus()).isEqualTo("failed");
            assertThat(calls).hasValue(1);
            assertThat(secondStep).hasValue(0);
            assertThat(row()).containsEntry(label,"approved");
            assertThat(((Number)row().get("row_version")).longValue()).isOne();
        } finally {
            if (roleOnly) {
                jdbc.update("UPDATE ab_user_role SET deleted_flag=false WHERE tenant_id=? AND id=?",tenant(),withdrawnRoleAssignment);
            } else {
                jdbc.update("UPDATE ab_tenant_member SET status='active' WHERE tenant_id=? AND id=?",tenant(),getTestTenantMember().getId());
            }
            evict();
        }
    }

    @Test void independentMutationAndProofCannotSplitOnFailure() {
        var before = row();
        abortAfterMutation = true;
        assertThat(execute(queued()).getStatus()).isEqualTo("failed");
        assertThat(calls).hasValue(1);
        assertThat(row()).isEqualTo(before);
    }

    @Test @Tag("pf4j-checkpoint")
    void realPluginCommitsOnceAndReconstructsTheResult(@org.junit.jupiter.api.io.TempDir java.nio.file.Path folder) throws Exception {
        var plugin = CheckpointPluginFixture.build(folder,code,model.getCode(),root,label);
        assertThat(manager.hotLoadPlugin(plugin)).isEqualTo("example.checkpoint");
        try {
            extensions.refreshAllCaches();
            assertThat(manager.getExtensionsOfType(CommandHandlerExtension.class,"example.checkpoint"))
                    .extracting(CommandHandlerExtension::getCommandType).containsExactly(code);
            var handler = extensions.getCommandHandler(code).orElseThrow();
            assertThat(manager.observeLoadedArtifact(handler.getClass()).orElseThrow().pluginId()).isEqualTo("example.checkpoint");
            var first = execute(queued());
            assertThat(first.getStatus()).as(first.getErrorMessage()).isEqualTo("completed");
            assertThat(first.getResultData().required("replayed").asBoolean()).isFalse();
            var next = execute(queued());
            assertThat(next.getStatus()).as(next.getErrorMessage()).isEqualTo("completed");
            assertThat(next.getResultData().required("replayed").asBoolean()).isTrue();
            assertThat(next.getResultData().required("reference").asText()).isEqualTo(root);

            var conflict = queued();
            ((com.fasterxml.jackson.databind.node.ObjectNode) conflict.getInputParams().required("payload"))
                    .put(label,"declined");
            assertThat(jobs.updateById(conflict)).isOne();
            var rejected = execute(conflict);
            assertThat(rejected.getStatus()).isEqualTo("failed");
            assertThat(rejected.getErrorMessage()).contains("Approval input conflict");
            assertThat(row()).containsEntry(label,"approved");
            assertThat(((Number)row().get("row_version")).longValue()).isEqualTo(1);
        } finally {
            assertThat(manager.hotUnloadPlugin("example.checkpoint")).isTrue();
            extensions.refreshAllCaches();
        }
    }

    @Test @Tag("pf4j-checkpoint")
    void realPluginLosingAttemptCannotOverwriteARecoveredCheckpoint(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path folder) throws Exception {
        var plugin = CheckpointPluginFixture.build(folder,code,model.getCode(),root,label);
        assertThat(manager.hotLoadPlugin(plugin)).isEqualTo("example.checkpoint");
        var committed = new java.util.concurrent.CountDownLatch(1);
        var release = new java.util.concurrent.CountDownLatch(1);
        String oldToken = null;
        try {
            extensions.refreshAllCaches();
            var handler = extensions.getCommandHandler(code).orElseThrow().getClass();
            var fail = handler.getField("failAfterWrite");
            fail.setBoolean(null,true);
            var before = row();
            var rejected = execute(queued());
            assertThat(rejected.getStatus()).isEqualTo("failed");
            assertThat(rejected.getErrorMessage()).contains("Before checkpoint commit");
            assertThat(row()).isEqualTo(before);
            fail.setBoolean(null,false);
            handler.getField("afterFirstCommit").set(null,(Runnable) () -> {
                committed.countDown();
                try {
                    if (!release.await(20,java.util.concurrent.TimeUnit.SECONDS))
                        throw new IllegalStateException("Recovery observer timed out");
                } catch (InterruptedException stopped) {
                    Thread.currentThread().interrupt();
                }
            });
            var job = queued();
            job.setMaxRetries(1);
            assertThat(jobs.updateById(job)).isOne();
            tasks.executeTaskAsync(job.getId(),tenant());
            assertThat(committed.await(15,java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            var seen = jobs.selectById(job.getId());
            assertThat(seen.getStatus()).isEqualTo("running");
            oldToken = seen.getExecutionToken();
            assertThat(row()).containsEntry(label,"approved");
            assertThat(((Number)row().get("row_version")).longValue()).isOne();
            assertThat(jdbc.update("""
                UPDATE ab_async_task SET lease_until=clock_timestamp()-interval '1 second'
                WHERE tenant_id=? AND id=? AND execution_token=?
                """,tenant(),job.getId(),oldToken)).isOne();
            seen = jobs.selectById(job.getId());
            var replacement = java.util.UUID.randomUUID().toString();
            assertThat(jobs.replaceExpiredAttempt(seen,replacement)).isOne();
            var current = jobs.selectById(job.getId());
            var claim = new AsyncTaskExecutionContext.Snapshot(current.getId(),current.getTaskCode(),
                    tenant(),current.getCreatedBy(),replacement);
            try (var ignored = AsyncTaskExecutionContext.enter(claim,()->false,current.getInputParams(),jobs)) {
                var result = worker.execute(current.getInputParams(),(progress,message) ->
                        assertThat(jobs.updateOwnedProgress(current.getId(),tenant(),replacement,
                                Math.min(99,progress),message)).isOne());
                assertThat(result.isSuccess()).as(result.getErrorMessage()).isTrue();
                assertThat(result.getData().required("replayed").asBoolean()).isTrue();
                assertThat(result.getData().required("reference").asText()).isEqualTo(root);
                current.setResultData(result.getData());
                current.setStatus("completed");
                current.setProgress(100);
                current.setCompletedAt(Instant.now());
                assertThat(jobs.finishOwned(current)).isOne();
            }
            release.countDown();
            awaitExit(oldToken);
            assertThat(jobs.selectById(job.getId()).getResultData()).isEqualTo(current.getResultData());
            assertThat(((Number)row().get("row_version")).longValue()).isOne();
        } finally {
            release.countDown();
            if (oldToken != null) awaitExit(oldToken);
            assertThat(manager.hotUnloadPlugin("example.checkpoint")).isTrue();
            extensions.refreshAllCaches();
        }
    }

    private void awaitExit(String token) {
        var active = (Map<?,?>)org.springframework.test.util.ReflectionTestUtils.getField(tasks,"executions");
        await().atMost(Duration.ofSeconds(10)).until(() -> !active.containsKey(token));
    }

    private AsyncTaskExecutionContext.Snapshot acquire(AsyncTask job) {
        String token=UUID.randomUUID().toString();
        assertThat(jobs.claimPending(job.getId(),tenant(),token)).isOne();
        return new AsyncTaskExecutionContext.Snapshot(job.getId(),job.getTaskCode(),tenant(),job.getCreatedBy(),token);
    }

    private void finishClaim(AsyncTask job, AsyncTaskExecutionContext.Snapshot claim, AsyncTaskResult result) {
        job.setExecutionToken(claim.token());
        job.setStatus(result.isSuccess()?"completed":"failed");
        job.setResultData(result.getData());
        job.setCompletedAt(Instant.now());
        assertThat(jobs.finishOwned(job)).isOne();
    }

    private String projection(AsyncTask job) {
        return jdbc.queryForObject("SELECT input_params::text FROM ab_async_task WHERE id=?",String.class,job.getId());
    }

    @Test @Tag("pf4j-checkpoint")
    void claimedDirectRealPluginCommitsOnlyOnce(@org.junit.jupiter.api.io.TempDir java.nio.file.Path folder) throws Exception {
        var plugin=CheckpointPluginFixture.build(folder,code,model.getCode(),root,label);
        assertThat(manager.hotLoadPlugin(plugin)).isEqualTo("example.checkpoint");
        try {
            extensions.refreshAllCaches();
            var approved=extensions.getCommandHandler(code).orElseThrow();
            assertThat(manager.observeLoadedArtifact(approved.getClass()).orElseThrow().pluginId()).isEqualTo("example.checkpoint");
            var checkpoints=new org.springframework.jdbc.datasource.DataSourceTransactionManager(jdbc.getDataSource());
            for (boolean replay:List.of(false,true)) {
                var job=queued();
                var claim=acquire(job);
                var result=claimedCommands.execute(claim,projection(job),checkpoints,()->false,()->{
                    assertThat(AsyncTaskExecutionContext.require()).isEqualTo(claim);
                    assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
                    return approved;
                });
                assertThat(result.isSuccess()).as(result.getErrorMessage()).isTrue();
                assertThat(result.getData().required("replayed").asBoolean()).isEqualTo(replay);
                assertThat(result.getData().required("reference").asText()).isEqualTo(root);
                assertThat(AsyncTaskExecutionContext.isActive()).isFalse();
                finishClaim(job,claim,result);
            }
            assertThat(row()).containsEntry(label,"approved");
            assertThat(((Number)row().get("row_version")).longValue()).isEqualTo(1);
        } finally {
            assertThat(manager.hotUnloadPlugin("example.checkpoint")).isTrue();
            extensions.refreshAllCaches();
        }
    }

    private Runnable afterHandler = () -> {};

    @Test void claimedTerminalCommitsUnderOriginalIdentity() {
        var job=queued();
        var claim=acquire(job);
        var handler=extensions.getCommandHandler(code).orElseThrow();
        var published=new AtomicInteger();
        var result=claimedCommands.executeWithTerminal(claim,projection(job),
                new org.springframework.jdbc.datasource.DataSourceTransactionManager(jdbc.getDataSource()),()->false,
                ()->handler,(command,modelCode,input,output)->{
                    assertThat(new AsyncTaskExecutionContext.Checkpoint().requireParent()).isEqualTo(claim);
                    assertThat(TransactionSynchronizationManager.getCurrentTransactionIsolationLevel())
                            .isEqualTo(java.sql.Connection.TRANSACTION_REPEATABLE_READ);
                    assertThat(command).isEqualTo(code);
                    assertThat(modelCode).isEqualTo(model.getCode());
                    assertThat(input).containsEntry(label,"approved");
                    assertThat(output).containsEntry("success",true);
                    output.clear();
                    published.incrementAndGet();
                });
        assertThat(result.isSuccess()).as(result.getErrorMessage()).isTrue();
        assertThat(result.getData().path("success").asBoolean()).isTrue();
        assertThat(published).hasValue(1);
        assertThat(AsyncTaskExecutionContext.isActive()).isFalse();
        finishClaim(job,claim,result);
    }

    @Test void claimedTerminalFailureRollsBackOnlyLastStep() {
        var job=queued();
        var claim=acquire(job);
        var invoked=new AtomicInteger();
        var result=claimedCommands.executeWithTerminal(claim,projection(job),
                new org.springframework.jdbc.datasource.DataSourceTransactionManager(jdbc.getDataSource()),()->false,
                ()->extensions.getCommandHandler(code).orElseThrow(),(c,m,p,r)->{
                    assertThat(jdbc.update("UPDATE ab_async_task SET progress=92 WHERE id=? AND execution_token=?",
                            job.getId(),claim.token())).isOne();
                    invoked.incrementAndGet();
                    throw new IllegalStateException("Simulated terminal failure");
                });
        assertThat(result.isSuccess()).isFalse();
        assertThat(invoked).hasValue(1);
        assertThat(jobs.selectById(job.getId()).getProgress()).isZero();
        assertThat(row()).containsEntry(label,"approved");
        assertThat(AsyncTaskExecutionContext.isActive()).isFalse();
        finishClaim(job,claim,result);
    }

    @Test void claimedTerminalRejectsMembershipLostAfterPlugin() {
        var job=queued();
        var claim=acquire(job);
        var member=getTestTenantMember().getId();
        afterHandler=()->assertThat(jdbc.update("UPDATE ab_tenant_member SET status='inactive' WHERE tenant_id=? AND id=?",
                tenant(),member)).isOne();
        try {
            var result=claimedCommands.executeWithTerminal(claim,projection(job),
                    new org.springframework.jdbc.datasource.DataSourceTransactionManager(jdbc.getDataSource()),()->false,
                    ()->extensions.getCommandHandler(code).orElseThrow(),
                    (c,m,p,r)->{throw new AssertionError("Revoked actor reached terminal");});
            assertThat(result.isSuccess()).isFalse();
            assertThat(ClaimedCommandRunner.isMembershipRejection(result)).isFalse();
            assertThat(calls).hasValue(1);
            assertThat(row()).containsEntry(label,"approved");
            assertThat(AsyncTaskExecutionContext.isActive()).isFalse();
            finishClaim(job,claim,result);
        } finally {
            jdbc.update("UPDATE ab_tenant_member SET status='active' WHERE tenant_id=? AND id=?",tenant(),member);
        }
    }

    @Test void claimedDirectUsesCurrentIamAndNativeWriter() {
        var job=queued();
        var claim=acquire(job);
        var handler=extensions.getCommandHandler(code).orElseThrow();
        var result=claimedCommands.execute(claim,projection(job),
                new org.springframework.jdbc.datasource.DataSourceTransactionManager(jdbc.getDataSource()),()->false,()->handler);
        assertThat(result.isSuccess()).as(result.getErrorMessage()).isTrue();
        assertThat(calls).hasValue(1);
        assertThat(row()).containsEntry(label,"approved");
        assertThat(jdbc.queryForObject("SELECT status='running' AND checkpoint_at IS NOT NULL FROM ab_async_task WHERE id=?",
                Boolean.class,job.getId())).isTrue();
        assertThat(AsyncTaskExecutionContext.isActive()).isFalse();
        finishClaim(job,claim,result);
    }

    @Test void claimedDirectMarksOnlyRejectedMembershipBeforePlugin() {
        var job=queued();
        var claim=acquire(job);
        var member=getTestTenantMember().getId();
        assertThat(jdbc.update("UPDATE ab_tenant_member SET status='inactive' WHERE tenant_id=? AND id=?",
                tenant(),member)).isOne();
        try {
            var result=claimedCommands.execute(claim,projection(job),
                    new org.springframework.jdbc.datasource.DataSourceTransactionManager(jdbc.getDataSource()),()->false,
                    ()->{throw new AssertionError("Inactive actor reached the plugin gate");});
            assertThat(ClaimedCommandRunner.isMembershipRejection(result)).isTrue();
            assertThat(ClaimedCommandRunner.isMembershipRejection(
                    AsyncTaskResult.nonRetryableFailure(result.getErrorMessage()))).isFalse();
            assertThat(calls).hasValue(0);
            finishClaim(job,claim,result);
        } finally {
            jdbc.update("UPDATE ab_tenant_member SET status='active' WHERE tenant_id=? AND id=?",tenant(),member);
        }
    }

    @Test void claimedDirectRefusesRevokedPermissionBeforePlugin() {
        var job=queued();
        var claim=acquire(job);
        jdbc.update("UPDATE ab_role_permission SET status='inactive' WHERE role_id=? AND permission_id IN(SELECT id FROM ab_permission WHERE tenant_id=? AND code=?)",
                getTestRole().getId(),tenant(),duty);
        evict();
        var original=row();
        var result=claimedCommands.execute(claim,projection(job),
                new org.springframework.jdbc.datasource.DataSourceTransactionManager(jdbc.getDataSource()),()->false,
                ()->{throw new AssertionError("Denied command reached the plugin gate");});
        assertThat(ClaimedCommandRunner.isMembershipRejection(result)).isFalse();
        assertThat(result.isSuccess()).isFalse();
        assertThat(calls).hasValue(0);
        assertThat(row()).isEqualTo(original);
        assertThat(AsyncTaskExecutionContext.isActive()).isFalse();
        finishClaim(job,claim,result);
    }

    @Test void claimedDirectRefusesChangedRegistryInstance() {
        var job=queued();
        var claim=acquire(job);
        var handler=extensions.getCommandHandler(code).orElseThrow();
        var checks=new AtomicInteger();
        var result=claimedCommands.execute(claim,projection(job),
                new org.springframework.jdbc.datasource.DataSourceTransactionManager(jdbc.getDataSource()),()->false,()->{
                    checks.incrementAndGet();
                    doReturn(Optional.empty()).when(extensions).getCommandHandler(code);
                    return handler;
                });
        assertThat(result.isSuccess()).isFalse();
        assertThat(checks).hasValue(1);
        assertThat(calls).hasValue(0);
        assertThat(AsyncTaskExecutionContext.isActive()).isFalse();
        finishClaim(job,claim,result);
    }

    @Test void claimedDirectRejectsStaleLeaseChangedInputPipelineAndOuterTransaction() {
        var job=queued();
        var claim=acquire(job);
        var input=projection(job);
        var manager=new org.springframework.jdbc.datasource.DataSourceTransactionManager(jdbc.getDataSource());
        java.util.function.Supplier<CommandHandlerExtension> guard=()->{throw new AssertionError("unexpected plugin");};
        assertThatThrownBy(()->claimedCommands.execute(claim,"{}",manager,()->false,guard))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        new org.springframework.transaction.support.TransactionTemplate(manager).executeWithoutResult(tx->
                assertThatThrownBy(()->claimedCommands.execute(claim,input,manager,()->false,guard)).isInstanceOf(IllegalStateException.class));
        jdbc.update("UPDATE ab_async_task SET input_params=jsonb_set(input_params,'{dispatchThroughPipeline}','true') WHERE id=?",job.getId());
        assertThatThrownBy(()->claimedCommands.execute(claim,projection(job),manager,()->false,guard))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        jdbc.update("UPDATE ab_async_task SET lease_until=clock_timestamp(),input_params=?::jsonb WHERE id=?",input,job.getId());
        assertThatThrownBy(()->claimedCommands.execute(claim,input,manager,()->false,guard))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        assertThat(calls).hasValue(0);
        assertThat(AsyncTaskExecutionContext.isActive()).isFalse();
        job.setExecutionToken(claim.token());
        job.setStatus("completed");
        assertThat(jobs.finishOwned(job)).isZero();
        assertThat(jdbc.update("""
                UPDATE ab_async_task SET status='failed',execution_token=NULL,lease_until=NULL,completed_at=clock_timestamp()
                WHERE id=? AND status='running' AND execution_token=? AND lease_until<=clock_timestamp()
                """,job.getId(),claim.token())).isOne();
    }

    @Test void actualClaimUsesCurrentPolicyAndCommitsAnIndependentNativeCheckpoint() {
        String grants=grants();var done=execute(queued());assertThat(done.getStatus()).as(done.getErrorMessage()).isEqualTo("completed");
        assertThat(calls).hasValue(1);assertThat(row()).containsEntry(label,"approved");assertThat(((Number)row().get("row_version")).longValue()).isEqualTo(1L);
        assertThat(grants()).isEqualTo(grants);
    }
    @ParameterizedTest @ValueSource(booleans={false,true})
    void revokedCommandDutyCannotBeRestoredFromTheQueuedAllow(boolean domain) throws Exception {
        if(domain) rootDomainDuty();
        var job=queued();jdbc.update("UPDATE ab_role_permission SET status='inactive' WHERE role_id=? AND permission_id IN(SELECT id FROM ab_permission WHERE tenant_id=? AND code=?)",getTestRole().getId(),tenant(),duty);evict();deniedWithoutWrite(job);
    }
    @Test void narrowedRecordScopeCannotBeRestoredFromQueuedAll() {
        var job=queued();scopes.setScope(tenant(),getTestRole().getId(),model.getCode(),"read","none","MAX");evict();deniedWithoutWrite(job);
    }
    @Test void expiredCommandDutyCannotBeRestoredFromTheQueuedAllow() {
        var job=queued();jdbc.update("UPDATE ab_role_permission SET expiry_date=CURRENT_DATE-1 WHERE role_id=? AND permission_id IN(SELECT id FROM ab_permission WHERE tenant_id=? AND code=?)",getTestRole().getId(),tenant(),duty);evict();deniedWithoutWrite(job);
    }
    @Test void checkpointWritesStillHonorCurrentFiniteFieldAllowances() throws Exception {
        var job=queued();
        String constraint=json.writeValueAsString(Map.of("modelCode",model.getCode(),"readFields",List.of(label),"writeFields",List.of()));
        jdbc.update("UPDATE ab_role_permission SET field_scope=?::jsonb WHERE role_id=? AND permission_id IN(SELECT id FROM ab_permission WHERE tenant_id=? AND code=?)",
                constraint,getTestRole().getId(),tenant(),"model."+model.getCode()+".update");
        evict();var before=row();String grantBytes=grants();var done=execute(job);
        assertThat(done.getStatus()).as(done.getErrorMessage()).isEqualTo("failed");
        assertThat(calls).hasValue(1);assertThat(row()).isEqualTo(before);assertThat(grants()).isEqualTo(grantBytes);
    }

    void rootBusinessDuty() {
        jdbc.update("UPDATE ab_permission SET resource_type='operation',action='manage' WHERE tenant_id=? AND code=?",tenant(),duty);
        scopes.setScope(tenant(),getTestRole().getId(),model.getCode(),"manage","self","MAX");
        permissions.evictPermissionDefinitions(tenant());evict();
    }
    void rootDomainDuty() throws Exception {
        jdbc.update("UPDATE ab_permission SET resource_type='operation',action='write',extension=?::jsonb WHERE tenant_id=? AND code=?",
                json.writeValueAsString(Map.of("domainModels",Map.of(model.getCode(),List.of("read")))),tenant(),duty);
        jdbc.update("UPDATE ab_role SET default_data_scope_type=NULL WHERE id=?",getTestRole().getId());
        scopes.setScope(tenant(),getTestRole().getId(),model.getCode(),"read","self","MAX");
        permissions.evictPermissionDefinitions(tenant());evict();
    }
    @ParameterizedTest @ValueSource(booleans={false,true})
    void anOwningBusinessDutyNeedsNoTechnicalModelUpdateGrant(boolean domain) throws Exception {
        if(domain) rootDomainDuty(); else rootBusinessDuty();
        jdbc.update("UPDATE ab_role_permission SET status='inactive' WHERE role_id=? AND permission_id IN(SELECT id FROM ab_permission WHERE tenant_id=? AND code=?)",getTestRole().getId(),tenant(),"model."+model.getCode()+".update");
        evict();String grants=grants();var done=execute(queued());
        assertThat(done.getStatus()).as(done.getErrorMessage()).isEqualTo("completed");
        assertThat(calls).hasValue(1);assertThat(row()).containsEntry(label,"approved");assertThat(grants()).isEqualTo(grants);
    }
    @ParameterizedTest @ValueSource(booleans={false,true})
    void completeBusinessCheckpointRetainsMetadataFieldRolesWithoutRequiringModelCrud(boolean domain) throws Exception {
        if(domain) rootDomainDuty(); else rootBusinessDuty();
        jdbc.update("UPDATE ab_role_permission SET status='inactive' WHERE role_id=? AND permission_id IN(SELECT id FROM ab_permission WHERE tenant_id=? AND code=?)",getTestRole().getId(),tenant(),"model."+model.getCode()+".update");
        var restriction=new ExtensionBean();restriction.setExtension(new HashMap<>(Map.of("fieldPermission",Map.of("edit",List.of("unassigned_"+model.getCode())))));
        field.setExtension(restriction);fields.updateById(field);metadata.clearAllCache();evict();
        assertThat(fieldPermissions.getFieldPermissions(getTestTenantMember().getId(),model.getCode()).editableFields()).doesNotContain(label);
        var before=row();String original=grants();var rejected=execute(queued());var after=row();
        assertThat(rejected.getStatus()).as("Current metadata role constraint; row=%s",after).isEqualTo("failed");
        assertThat(calls).hasValue(1);assertThat(after).isEqualTo(before);assertThat(grants()).isEqualTo(original);
        var unrestricted=new ExtensionBean();unrestricted.setExtension(new HashMap<>());
        field.setExtension(unrestricted);fields.updateById(field);metadata.clearAllCache();evict();
        var accepted=execute(queued());assertThat(accepted.getStatus()).as(accepted.getErrorMessage()).isEqualTo("completed");
        assertThat(calls).hasValue(2);assertThat(row()).containsEntry(label,"approved");assertThat(grants()).isEqualTo(original);
    }

    @ParameterizedTest @ValueSource(booleans={false,true})
    void owningBusinessFieldsCannotBeBypassedByAnUnrestrictedModelGrant(boolean domain) throws Exception {
        if(domain) rootDomainDuty(); else rootBusinessDuty();
        jdbc.update("UPDATE ab_role_permission SET field_scope=?::jsonb WHERE role_id=? AND permission_id IN(SELECT id FROM ab_permission WHERE tenant_id=? AND code=?)",
                json.writeValueAsString(Map.of("modelCode",model.getCode(),"readFields",List.of(label),"writeFields",List.of())),getTestRole().getId(),tenant(),duty);
        evict();var before=row();String grants=grants();var done=execute(queued());
        assertThat(done.getStatus()).as(done.getErrorMessage()).isEqualTo("failed");assertThat(calls).hasValue(1);
        assertThat(row()).isEqualTo(before);assertThat(grants()).isEqualTo(grants);
    }
    @ParameterizedTest @ValueSource(booleans={false,true})
    void owningBusinessScopeRefusalCannotFallBackToAnUnrestrictedModelGrant(boolean domain) throws Exception {
        if(domain) rootDomainDuty(); else rootBusinessDuty();
        scopes.setScope(tenant(),getTestRole().getId(),model.getCode(),domain ? "update" : "manage","none","MAX");evict();
        var before=row();String grants=grants();var done=execute(queued());
        assertThat(done.getStatus()).as(done.getErrorMessage()).isEqualTo("failed");assertThat(calls).hasValue(1);
        assertThat(row()).isEqualTo(before);assertThat(grants()).isEqualTo(grants);
    }

    @Test void queuedPidCannotSubstituteAnotherHumanIdentity() {
        var job=queued();var input=(com.fasterxml.jackson.databind.node.ObjectNode)job.getInputParams();
        input.put("currentUserPid",UniqueIdGenerator.generate());job.setInputParams(input);jobs.updateById(job);
        deniedWithoutWrite(job);
    }

    @ParameterizedTest @ValueSource(strings={"handler","model","unpublished","business"})
    void currentDefinitionCannotBeSubstitutedByQueuedMetadata(String change) throws Exception {
        var job=queued();
        if("handler".equals(change))jdbc.update("UPDATE ab_command_definition SET execution_config=?::jsonb WHERE tenant_id=? AND code=?",json.writeValueAsString(config("another:handler")),tenant(),code);
        if("model".equals(change))jdbc.update("UPDATE ab_command_definition SET model_code='foreign_model' WHERE tenant_id=? AND code=?",tenant(),code);
        if("unpublished".equals(change))jdbc.update("UPDATE ab_command_definition SET status='draft' WHERE tenant_id=? AND code=?",tenant(),code);
        if("business".equals(change))jdbc.update("UPDATE ab_command_definition SET execution_config=jsonb_set(execution_config,'{handlerParams,targetRecordAuthorization}','\"business\"') WHERE tenant_id=? AND code=?",tenant(),code);
        commands.evictAll();deniedWithoutWrite(job);
    }

    @Test @Tag("pf4j-checkpoint")
    void reviewedPipelineRecoversCommittedEffects(@org.junit.jupiter.api.io.TempDir java.nio.file.Path folder) throws Exception {
        var plugin=CheckpointPluginFixture.build(folder,code,model.getCode(),root,label);
        assertThat(manager.hotLoadPlugin(plugin)).isEqualTo("example.checkpoint");
        try {
            extensions.refreshAllCaches();
            var handler=extensions.getCommandHandler(code).orElseThrow();
            handler.getClass().getField("joined").setBoolean(null,true);
            assertThat(jdbc.update("""
                    INSERT INTO ab_binding_rule(id,pid,tenant_id,command_id,rule_type,event_type)
                    SELECT ?,?,tenant_id,id,'effect','CommandExecuted' FROM ab_command_definition
                     WHERE tenant_id=? AND code=?
                    """,IdWorker.getId(),UniqueIdGenerator.generate(),tenant(),code)).isOne();
            commands.evictAll();
            String definition=jdbc.queryForObject("SELECT pid FROM ab_command_definition WHERE tenant_id=? AND code=?",String.class,tenant(),code);
            String effect=jdbc.queryForObject("SELECT pid FROM ab_binding_rule WHERE tenant_id=? AND command_id IN (SELECT id FROM ab_command_definition WHERE tenant_id=? AND code=?)",String.class,tenant(),tenant(),code);
            var artifact=manager.observeLoadedArtifact(handler.getClass()).orElseThrow();
            java.util.function.Supplier<AsyncPipelineReview> approval=()->new AsyncPipelineReview(code,model.getCode(),
                    definition,effect,config(code),artifact.digest(),()->{
                        var loaded=extensions.getCommandHandler(code).orElseThrow();
                        assertThat(manager.observeLoadedArtifact(loaded.getClass()).orElseThrow()).isEqualTo(artifact);
                        return loaded;
                    });
            var job=queued();
            var input=(com.fasterxml.jackson.databind.node.ObjectNode)job.getInputParams();
            input.put("dispatchThroughPipeline",true).put("resumeOnRestart",true);
            job.setMaxRetries(1);
            assertThat(jobs.updateById(job)).isOne();
            var first=java.util.UUID.randomUUID().toString();
            assertThat(jobs.claimPending(job.getId(),tenant(),first)).isOne();
            try {
                var rejected=new AsyncPipelineReview(code,model.getCode(),definition,"different-effect",
                        config(code),artifact.digest(),()->handler);
                assertRejectedPipeline(job.getId(),first,rejected,"Command execution failed. Reference:");
                assertThat(handler.getClass().getField("invocations").getInt(null)).isZero();
                var interrupted=new java.util.concurrent.atomic.AtomicBoolean();
                var expiry=new AsyncPipelineReview(code,model.getCode(),definition,effect,config(code),artifact.digest(),()->{
                    if (TransactionSynchronizationManager.isActualTransactionActive() && !interrupted.get()
                            && jdbc.queryForObject("SELECT count(*) FROM ab_command_audit_log WHERE tenant_id=? AND command_code=? AND success",
                                    Integer.class,tenant(),code)==1) {
                        assertThat(jdbc.update("""
                                UPDATE ab_async_task SET lease_until=clock_timestamp()-interval '1 second'
                                 WHERE id=? AND execution_token=?
                                """,job.getId(),first)).isOne();
                        interrupted.set(true);
                    }
                    return handler;
                });
                assertRejectedPipeline(job.getId(),first,expiry,"Checkpoint lease expired");
                assertThat(interrupted).isTrue();
                assertThat(handler.getClass().getField("invocations").getInt(null)).isOne();
                assertThat(row()).containsEntry(label,"draft");
                assertThat(jdbc.queryForList("""
                        SELECT count(*) FROM ab_command_audit_log WHERE tenant_id=? AND command_code=? AND success
                        UNION ALL SELECT count(*) FROM ab_outbox WHERE tenant_id=? AND command_code=?
                        UNION ALL SELECT count(*) FROM ab_event_store WHERE tenant_id=? AND aggregate_id=?
                        UNION ALL SELECT count(*) FROM ab_idempotency_record WHERE tenant_id=? AND client_request_id=?
                        """,Integer.class,tenant(),code,tenant(),code,tenant(),root,tenant(),"@async-pipeline-v1:attempt-"+job.getId()))
                        .containsExactly(0,0,0,0);
                var entries=new LinkedHashSet<String>();
                for (ClassLoader loader=getClass().getClassLoader();loader!=null;loader=loader.getParent()) {
                    if (loader instanceof java.net.URLClassLoader urls)
                        for (var url:urls.getURLs()) if ("file".equals(url.getProtocol()))
                            entries.add(java.nio.file.Path.of(url.toURI()).toString());
                }
                entries.add(System.getProperty("java.class.path"));
                var process=new ProcessBuilder(java.nio.file.Path.of(System.getProperty("java.home"),"bin","java").toString(),
                        "-XX:TieredStopAtLevel=1","-Xmx512m","-cp",String.join(java.io.File.pathSeparator,entries),
                        PipelineAttemptProcess.class.getName(),plugin.toString(),job.getId().toString(),code,
                        model.getCode(),definition,effect,duty,artifact.digest(),job.getTaskCode())
                        .directory(folder.toFile()).inheritIO().start();
                try {
                    assertThat(process.waitFor(100,java.util.concurrent.TimeUnit.SECONDS)).isTrue();
                    assertThat(process.exitValue()).isEqualTo(79);
                } finally {
                    if (process.isAlive()) process.destroyForcibly().waitFor();
                }
                var original=json.readTree(jdbc.queryForObject("""
                        SELECT outcome::text FROM ab_idempotency_record WHERE tenant_id=? AND client_request_id=?
                        """,String.class,tenant(),"@async-pipeline-v1:attempt-"+job.getId()));
                assertThat(original.isEmpty()).isFalse();
                assertThat(row()).containsEntry(label,"approved");
                assertThat(jdbc.update("""
                        UPDATE ab_async_task SET lease_until=clock_timestamp()-interval '1 second'
                        WHERE id=? AND execution_token=? AND status='running'
                        """,job.getId(),first)).isOne();
                var next=java.util.UUID.randomUUID().toString();
                assertThat(jobs.replaceExpiredAttempt(jobs.selectById(job.getId()),next)).isOne();
                var replayed=runPipeline(job.getId(),next,approval.get());
                assertThat(replayed).isEqualTo(original);
                assertThat(handler.getClass().getField("invocations").getInt(null)).isOne();
                assertThat(row()).containsEntry(label,"approved");
                assertThat(((Number)row().get("row_version")).longValue()).isOne();
                assertThat(jdbc.queryForObject("SELECT count(*) FROM ab_command_audit_log WHERE tenant_id=? AND command_code=? AND success",Integer.class,tenant(),code)).isOne();
                assertThat(jdbc.queryForObject("SELECT count(*) FROM ab_outbox WHERE tenant_id=? AND command_code=?",Integer.class,tenant(),code)).isOne();
                assertThat(jdbc.queryForObject("SELECT count(*) FROM ab_event_store WHERE tenant_id=? AND aggregate_id=?",Integer.class,tenant(),root)).isOne();
                var xid=jdbc.queryForObject("SELECT xmin::text FROM "+table+" WHERE pid=?",String.class,root);
                assertThat(jdbc.queryForList("""
                        SELECT xmin::text FROM ab_command_audit_log WHERE tenant_id=? AND command_code=? AND success
                        UNION ALL SELECT xmin::text FROM ab_outbox WHERE tenant_id=? AND command_code=?
                        UNION ALL SELECT xmin::text FROM ab_event_store WHERE tenant_id=? AND aggregate_id=?
                        UNION ALL SELECT xmin::text FROM ab_idempotency_record WHERE tenant_id=? AND client_request_id=?
                            AND expires_at='infinity'::timestamptz AND status='completed'
                        """,String.class,tenant(),code,tenant(),code,tenant(),root,tenant(),"@async-pipeline-v1:attempt-"+job.getId()))
                        .containsExactly(xid,xid,xid,xid);
                var current=jobs.selectById(job.getId());
                current.setResultData(replayed);
                current.setStatus("completed");
                current.setProgress(100);
                current.setCompletedAt(Instant.now());
                assertThat(jobs.finishOwned(current)).isOne();
            } finally {
                jdbc.update("UPDATE ab_async_task SET status='failed',execution_token=NULL,lease_until=NULL WHERE id=? AND status='running'",job.getId());
            }
        } finally {
            jdbc.update("DELETE FROM ab_outbox WHERE tenant_id=? AND command_code=?",tenant(),code);
            jdbc.update("DELETE FROM ab_event_store WHERE tenant_id=? AND aggregate_id=?",tenant(),root);
            for (Long id:jobIds) jdbc.update("DELETE FROM ab_idempotency_record WHERE tenant_id=? AND client_request_id=?",
                    tenant(),"@async-pipeline-v1:attempt-"+id);
            jdbc.update("DELETE FROM ab_binding_rule WHERE tenant_id=? AND command_id IN (SELECT id FROM ab_command_definition WHERE tenant_id=? AND code=?)",tenant(),tenant(),code);
            assertThat(manager.hotUnloadPlugin("example.checkpoint")).isTrue();
            extensions.refreshAllCaches();
        }
    }

    private void assertRejectedPipeline(Long id,String token,AsyncPipelineReview review,String expected) {
        var task=jobs.selectById(id);
        var claim=new AsyncTaskExecutionContext.Snapshot(id,task.getTaskCode(),tenant(),task.getCreatedBy(),token);
        try (var ignored=AsyncTaskExecutionContext.enter(claim,()->false,task.getInputParams(),jobs)) {
            AsyncTaskExecutionContext.approvePipeline(review);
            var result=worker.execute(task.getInputParams(),(progress,message)->{});
            assertThat(result.isSuccess()).isFalse();
            assertThat(result.getErrorMessage()).contains(expected);
        }
    }

    private com.fasterxml.jackson.databind.JsonNode runPipeline(Long id,String token,AsyncPipelineReview review) {
        var task=jobs.selectById(id);
        var claim=new AsyncTaskExecutionContext.Snapshot(id,task.getTaskCode(),tenant(),task.getCreatedBy(),token);
        try (var ignored=AsyncTaskExecutionContext.enter(claim,()->false,task.getInputParams(),jobs)) {
            AsyncTaskExecutionContext.approvePipeline(review);
            var result=worker.execute(task.getInputParams(),(progress,message)->{});
            assertThat(result.isSuccess()).as(result.getErrorMessage()).isTrue();
            return result.getData();
        }
    }

    @AfterEach void cleanupFixture() {
        for(Long id:jobIds){assertThat(jdbc.queryForObject("SELECT status FROM ab_async_task WHERE id=?",String.class,id)).isIn("completed","failed","pending");jdbc.update("DELETE FROM ab_async_task WHERE id=?",id);}
        if(model!=null){
            jdbc.update("DELETE FROM ab_command_audit_log WHERE tenant_id=? AND command_code=?",tenant(),code);
            jdbc.update("DELETE FROM ab_command_definition WHERE tenant_id=? AND code=?",tenant(),code);
            jdbc.update("DELETE FROM ab_role_data_scope WHERE tenant_id=? AND resource_code=?",tenant(),model.getCode());
            jdbc.update("DELETE FROM ab_role_permission WHERE tenant_id=? AND permission_id IN(SELECT id FROM ab_permission WHERE tenant_id=? AND resource_code=?)",tenant(),tenant(),model.getCode());
            jdbc.update("DELETE FROM ab_permission WHERE tenant_id=? AND resource_code=?",tenant(),model.getCode());
            if(table!=null){assertThat(table).matches("mt_da_root_[0-9]+");jdbc.execute("DROP TABLE "+table);}
            jdbc.update("DELETE FROM ab_meta_model_field_binding WHERE tenant_id=? AND model_id=?",tenant(),model.getId());
            jdbc.update("DELETE FROM ab_meta_model WHERE tenant_id=? AND id=?",tenant(),model.getId());
        }
        if(field!=null)jdbc.update("DELETE FROM ab_meta_field WHERE tenant_id=? AND id=?",tenant(),field.getId());
        commands.evictAll();metadata.clearAllCache();evict();
    }
}
