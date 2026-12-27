package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.exception.MetaRecordNotFoundException;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.impl.pipeline.CommandAuthorizationVerdict;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import com.auraboot.framework.permission.engine.evaluator.DataScopeEvaluator;
import com.auraboot.framework.permission.engine.model.EvaluationStep;
import com.auraboot.framework.permission.engine.model.EvaluationVerdict;
import com.auraboot.framework.permission.engine.model.PermissionResult;
import com.auraboot.framework.permission.service.PermissionFacade;
import com.auraboot.framework.permission.mapper.HumanActorMapper;
import com.auraboot.framework.permission.service.HumanActorContext;
import com.auraboot.framework.rbac.mapper.RoleMapper;
import com.auraboot.framework.event.context.ThreadContextScopes;
import com.auraboot.framework.permission.service.RecordShareService;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.Configuration;
import org.apache.ibatis.session.SqlSessionFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.context.ApplicationContext;
import org.springframework.jdbc.datasource.ConnectionHolder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import javax.sql.DataSource;
import java.sql.Connection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Hermetic scope and capability lifetime checks; real policy/cache/PG checks are separate. */
class CommandRecordActionScopeAccessorFactoryTest {
    private final ApplicationContext beans = mock(ApplicationContext.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final DynamicDataService data = mock(DynamicDataService.class);
    private final DataPermissionEngine rowPermissions = mock(DataPermissionEngine.class);
    private final PermissionFacade permissions = mock(PermissionFacade.class);
    private final DataScopeEvaluator scopes = mock(DataScopeEvaluator.class);
    private final RecordShareService shares = mock(RecordShareService.class);
    private final DataSource source = mock(DataSource.class);
    private final Connection connection = mock(Connection.class);
    private CommandRecordActionScopeAccessorFactory factory;
    private CommandPipelineContext context;
    private Map<String,Object> row;

    @BeforeEach void prepare() {
        identity();
        context = CommandPipelineContext.builder().tenantId(7L).userId(20L)
                .authorizationVerdict(CommandAuthorizationVerdict.authorized("domain.configure")).build();
        var sessions = mock(SqlSessionFactory.class); var config = new Configuration();
        config.setEnvironment(new Environment("unit", mock(org.apache.ibatis.transaction.TransactionFactory.class), source));
        when(sessions.getConfiguration()).thenReturn(config);
        factory = new CommandRecordActionScopeAccessorFactory(beans, transactions, sessions);
        when(beans.getBean(DynamicDataService.class)).thenReturn(data);
        when(beans.getBean(PermissionFacade.class)).thenReturn(permissions);
        when(beans.getBean(DataPermissionEngine.class)).thenReturn(rowPermissions);
        when(beans.getBean(DataScopeEvaluator.class)).thenReturn(scopes);
        when(beans.getBean(RecordShareService.class)).thenReturn(shares);
        when(transactions.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
        row = new HashMap<>(Map.of("pid", "parent-1", "tenant_id", 7L, "deleted_flag", false));
        when(data.getByIdForProcessing("parent", "parent-1")).thenAnswer(call -> row);
        when(rowPermissions.canAccessRecord(7L, "parent", 20L, row)).thenReturn(true);
        when(permissions.canOperate(30L, "parent", "read", row)).thenReturn(PermissionResult.allow(List.of()));
        when(scopes.evaluate(30L, "parent", "update", row)).thenReturn(step(EvaluationVerdict.DENY));
    }
    private void identity() { MetaContext.setContext(7L,20L,"actor","Actor"); MetaContext.setMemberId(30L); }
    private static EvaluationStep step(EvaluationVerdict verdict) { return new EvaluationStep("DataScope", verdict, "unit"); }
    @AfterEach void clear() {
        if(TransactionSynchronizationManager.hasResource(source)) TransactionSynchronizationManager.unbindResource(source);
        if(TransactionSynchronizationManager.isSynchronizationActive()) TransactionSynchronizationManager.clearSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(false);
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(false); MetaContext.clear();
    }
    private void physicalTransaction() {
        TransactionSynchronizationManager.setActualTransactionActive(true);
        TransactionSynchronizationManager.initSynchronization();
        var holder = new ConnectionHolder(connection); holder.setSynchronizedWithTransaction(true);
        TransactionSynchronizationManager.bindResource(source, holder);
    }
    @Test void displayExpansionIsSkippedButTheSameRecordIsReauthorizedAfterTenantChanges() {
        try (var scope = factory.forInvocation(context)) {
            var accessor = scope.accessor();
            assertTrue(accessor.permits("parent", "parent-1", "read"));
            MetaContext.setContext(8L, 20L, "actor", "Actor");
            MetaContext.setMemberId(30L);
            assertFalse(accessor.permits("parent", "parent-1", "read"));
            identity();
            when(rowPermissions.canAccessRecord(7L, "parent", 20L, row)).thenReturn(false);
            assertFalse(accessor.permits("parent", "parent-1", "read"));
        }
        verify(data, times(2)).getByIdForProcessing("parent", "parent-1");
        verify(data, never()).getById(anyString(), anyString());
        verify(data, never()).getByIdForAuthorization(anyString(), anyString());
    }

    @Test void concurrentTenantsSharingAnActorAndPublicIdNeverShareReadDecisions() throws Exception {
        var rendezvous = new java.util.concurrent.CyclicBarrier(2);
        doAnswer(call -> {
            long tenant = MetaContext.getCurrentTenantId();
            rendezvous.await(5, java.util.concurrent.TimeUnit.SECONDS);
            return Map.<String,Object>of("pid", "parent-1", "tenant_id", tenant, "deleted_flag", false);
        }).when(data).getByIdForProcessing("parent", "parent-1");
        when(rowPermissions.canAccessRecord(eq(8L), eq("parent"), eq(20L), anyMap())).thenReturn(false);
        when(permissions.canOperate(eq(30L), eq("parent"), eq("read"), anyMap()))
                .thenReturn(PermissionResult.allow(List.of()));
        try (var workers = Executors.newFixedThreadPool(2)) {
            var allowed = workers.submit(() -> tenantRead(7L));
            var denied = workers.submit(() -> tenantRead(8L));
            assertTrue(allowed.get());
            assertFalse(denied.get());
        }
        for (long tenant : List.of(7L, 8L)) {
            verify(rowPermissions).canAccessRecord(eq(tenant), eq("parent"), eq(20L),
                    argThat(record -> Long.valueOf(tenant).equals(record.get("tenant_id"))));
        }
    }

    private boolean tenantRead(long tenant) {
        MetaContext.setContext(tenant, 20L, "actor", "Actor");
        MetaContext.setMemberId(30L);
        var invocation = CommandPipelineContext.builder().tenantId(tenant).userId(20L)
                .authorizationVerdict(CommandAuthorizationVerdict.authorized("domain.configure")).build();
        try (var scope = factory.forInvocation(invocation)) {
            return scope.accessor().permits("parent", "parent-1", "read");
        } finally {
            MetaContext.clear();
        }
    }

    @Test void currentReadsNeverBorrowAnAmbientCommandPermitAndRestoreItAfterSuccess() {
        when(data.getByIdForProcessing("parent","parent-1")).thenAnswer(call->{
            assertFalse(MetaContext.hasCommandPermitScope(),"Current read checks must evaluate ordinary row and Rule Center policy");
            return row;
        });
        try(var scope=factory.forInvocation(context)) {
            MetaContext.runWithCommandPermitScope("ALL",()->{
                assertTrue(scope.accessor().permits("parent","parent-1","read"));
                assertTrue(MetaContext.hasCommandPermitScopeFor("parent"));
            });
        }
        assertFalse(MetaContext.hasCommandPermitScope());
    }
    @Test void currentReadRefusalRestoresTheAmbientCommandPermitWithoutGrantingTheRecord() {
        when(data.getByIdForProcessing("parent","parent-1")).thenAnswer(call->{
            assertFalse(MetaContext.hasCommandPermitScope());
            throw new org.springframework.security.access.AccessDeniedException("Current row denied");
        });
        try(var scope=factory.forInvocation(context)) {
            MetaContext.runWithCommandPermitScope("ALL",()->{
                assertThrows(org.springframework.security.access.AccessDeniedException.class,
                        ()->scope.accessor().permits("parent","parent-1","read"));
                assertTrue(MetaContext.hasCommandPermitScopeFor("parent"));
            });
        }
        assertFalse(MetaContext.hasCommandPermitScope());
    }
    @Test void readAllCannotReplaceUpdateNoneAndNoGenericUpdatePermissionIsGranted() {
        try(var scope = factory.forInvocation(context)) {
            assertFalse(scope.accessor().permits("parent","parent-1","update"));
            when(scopes.evaluate(30L,"parent","update",row)).thenReturn(step(EvaluationVerdict.NOT_APPLICABLE));
            assertTrue(scope.accessor().permits("parent","parent-1","update"));
        }
        verify(permissions,never()).canOperate(anyLong(),anyString(),eq("update"),any());
        verify(scopes,never()).evaluate(anyLong(),anyString(),eq("read"),any());
        verify(transactions,times(2)).getTransaction(argThat(t -> t.isReadOnly()
                && t.getIsolationLevel()==TransactionDefinition.ISOLATION_REPEATABLE_READ
                && t.getPropagationBehavior()==TransactionDefinition.PROPAGATION_REQUIRES_NEW));
    }
    @Test void scopedReferenceCannotUseTheCommandGradeToBypassActorRowPolicies() {
        when(rowPermissions.canAccessRecord(7L, "parent", 20L, row)).thenAnswer(call -> {
            assertFalse(MetaContext.hasCommandPermitScope());
            return false;
        });
        try (var scope = factory.forInvocation(context)) {
            MetaContext.runWithCommandPermitScope("ALL", () -> {
                assertFalse(scope.accessor().permits("parent", "parent-1", "read"));
                assertFalse(scope.accessor().permits("parent", "parent-1", "update"));
                assertEquals("ALL", MetaContext.getCommandPermitScope());
            });
        }
        verify(scopes, never()).evaluate(30L, "parent", "update", row);
    }

    @Test void exactActionSharingIsRecheckedOnEveryCallAndDoesNotBecomeReadAuthority() {
        try(var scope = factory.forInvocation(context)) {
            when(shares.isSharedByPid(7L,"parent","parent-1",30L,"actor","read")).thenReturn(true);
            assertFalse(scope.accessor().permits("parent","parent-1","update"));
            when(shares.isSharedByPid(7L,"parent","parent-1",30L,"actor","update")).thenReturn(true);
            assertTrue(scope.accessor().permits("parent","parent-1","update"));
            when(shares.isSharedByPid(7L,"parent","parent-1",30L,"actor","update")).thenReturn(false);
            assertFalse(scope.accessor().permits("parent","parent-1","update"));
            when(permissions.canOperate(30L,"parent","read",row)).thenReturn(PermissionResult.deny("Read scope denied",List.of()));
            assertFalse(scope.accessor().permits("parent","parent-1","read"));
        }
    }
    @ParameterizedTest @ValueSource(strings={"wrong-pid","numeric-alias","wrong-tenant","missing-tenant","deleted","missing"})
    void rejectsUntrustedOrUnavailableRowIdentity(String fault) {
        switch(fault) {
            case "wrong-pid" -> row.put("pid","other");
            case "numeric-alias" -> when(data.getByIdForProcessing("parent","123")).thenReturn(row);
            case "wrong-tenant" -> row.put("tenant_id",8L);
            case "missing-tenant" -> row.remove("tenant_id");
            case "deleted" -> row.put("deleted_flag",true);
            case "missing" -> when(data.getByIdForProcessing("parent","parent-1")).thenThrow(new MetaRecordNotFoundException("parent","parent-1"));
        }
        try(var scope=factory.forInvocation(context)) {
            assertFalse(scope.accessor().permits("parent","numeric-alias".equals(fault)?"123":"parent-1","read"));
        }
        verifyNoInteractions(permissions);
    }
    @Test void storageAndScopeFailuresAreNotConvertedIntoPermissionOrFallbackQueries() {
        try(var scope=factory.forInvocation(context)) {
            when(data.getByIdForProcessing("parent","parent-1")).thenThrow(new IllegalStateException("storage unavailable"));
            assertThrows(IllegalStateException.class,()->scope.accessor().permits("parent","parent-1","update"));
            doAnswer(call->row).when(data).getByIdForProcessing("parent","parent-1");
            when(scopes.evaluate(30L,"parent","update",row)).thenReturn(null);
            assertFalse(scope.accessor().permits("parent","parent-1","update"));
        }
        verifyNoInteractions(shares);
    }
    @Test void absentOrDifferentTrustedActorsNeverReceiveTheBridge() {
        context.setAuthorizationVerdict(null); assertNull(factory.forInvocation(context).accessor());
        context.setAuthorizationVerdict(CommandAuthorizationVerdict.authorized("domain.configure"));
        MetaContext.setContext(7L,99L,"other-user","Other"); MetaContext.setMemberId(30L);
        assertNull(factory.forInvocation(context).accessor());
        MetaContext.setContext(99L,20L,"actor","Actor"); MetaContext.setMemberId(30L);
        assertNull(factory.forInvocation(context).accessor());
        MetaContext.clear(); assertNull(factory.forInvocation(context).accessor());
        verifyNoInteractions(data);
    }
    @Test void callbackBridgeExpiresOnCloseActorChangeOrAnotherThread() throws Exception {
        var scope=factory.forInvocation(context); var bridge=scope.accessor();
        assertTrue(bridge.permits("parent","parent-1","read"));
        MetaContext.setMemberId(99L); assertFalse(bridge.permits("parent","parent-1","read")); identity();
        try(var executor=Executors.newSingleThreadExecutor()) {
            assertFalse(executor.submit(()-> {identity(); try{return bridge.permits("parent","parent-1","read");}
                finally{MetaContext.clear();}}).get());
        }
        scope.close(); assertFalse(bridge.permits("parent","parent-1","read"));
        verify(data,times(1)).getByIdForProcessing("parent","parent-1");
    }
    @ParameterizedTest @ValueSource(strings={"no-tx","read-only","no-sync","foreign-resource","not-synchronized","autocommit","physical-read-only","closed"})
    void commandBridgeRequiresItsWritablePhysicalCoreTransaction(String fault) throws Exception {
        physicalTransaction();
        switch(fault) {
            case "no-tx" -> TransactionSynchronizationManager.setActualTransactionActive(false);
            case "read-only" -> TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
            case "no-sync" -> TransactionSynchronizationManager.clearSynchronization();
            case "foreign-resource" -> TransactionSynchronizationManager.unbindResource(source);
            case "not-synchronized" -> ((ConnectionHolder)TransactionSynchronizationManager.getResource(source)).setSynchronizedWithTransaction(false);
            case "autocommit" -> when(connection.getAutoCommit()).thenReturn(true);
            case "physical-read-only" -> when(connection.isReadOnly()).thenReturn(true);
            case "closed" -> when(connection.isClosed()).thenReturn(true);
        }
        assertNull(factory.forCommand(context)); verifyNoInteractions(data);
    }
    @Test void commandBridgeCannotSurviveTheOriginalSynchronizationEvenWithTheSameConnection() {
        physicalTransaction(); var bridge=factory.forCommand(context); assertNotNull(bridge);
        assertTrue(bridge.permits("parent","parent-1","read"));
        TransactionSynchronizationManager.clearSynchronization(); TransactionSynchronizationManager.initSynchronization();
        assertFalse(bridge.permits("parent","parent-1","read"));
        assertTrue(factory.forCommand(context).permits("parent","parent-1","read"));
    }
    @Test void assigneeReadRequiresBothCurrentMembershipsAndRestoresCaller() {
        var people = mock(HumanActorMapper.class);
        var roles = mock(RoleMapper.class);
        var actors = new HumanActorContext(people, roles, new ThreadContextScopes(List.of()));
        when(beans.getBean(HumanActorContext.class)).thenReturn(actors);
        when(people.findActive(7L, null, "recipient")).thenReturn(List.of(Map.of(
                "user_id", 21L, "user_pid", "recipient", "member_id", 31L)));
        when(permissions.canOperate(31L, "parent", "read", row)).thenReturn(PermissionResult.allow(List.of()));
        when(rowPermissions.canAccessRecord(7L, "parent", 21L, row)).thenAnswer(call -> {
            assertEquals(31L, MetaContext.getCurrentMemberId());
            assertEquals("recipient", MetaContext.getCurrentUserPid());
            return true;
        }).thenReturn(false);
        try (var scope = factory.forInvocation(context)) {
            assertFalse(scope.accessor().canAssignReader("parent", "parent-1", "recipient", 31L));
        }
        physicalTransaction();
        var bridge = factory.forCommand(context);
        var caller = MetaContext.snapshot();
        assertFalse(bridge.canAssignReader("parent", "parent-1", "recipient", 99L));
        assertTrue(bridge.canAssignReader("parent", "parent-1", "recipient", 31L));
        assertEquals(caller, MetaContext.snapshot());
        assertFalse(bridge.canAssignReader("parent", "parent-1", "recipient", 31L));
        assertEquals(caller, MetaContext.snapshot());
        clearInvocations(people);
        when(rowPermissions.canAccessRecord(7L, "parent", 20L, row)).thenReturn(false);
        assertFalse(bridge.canAssignReader("parent", "parent-1", "recipient", 31L));
        TransactionSynchronizationManager.clearSynchronization();
        assertFalse(bridge.canAssignReader("parent", "parent-1", "recipient", 31L));
        verifyNoInteractions(people);
    }

    @Test void malformedModelPidOrActionsNeverReachHostData() {
        try(var scope=factory.forInvocation(context)) {
            for(String bad:new String[]{"", " padded", "bad\n", "a\u200bb", "x".repeat(129)})
                assertThrows(IllegalArgumentException.class,()->scope.accessor().permits(bad,"parent-1","read"));
            for(String bad:new String[]{"", "parent ", "bad\n", "a\u200bb", "x".repeat(65)})
                assertThrows(IllegalArgumentException.class,()->scope.accessor().permits("parent",bad,"read"));
            assertThrows(IllegalArgumentException.class,()->scope.accessor().permits("parent","parent-1",null));
            assertThrows(IllegalArgumentException.class,()->scope.accessor().permits("parent","parent-1","create"));
        }
        verifyNoInteractions(data);
    }

    @Test void batchNeverFallsBackForFilteredRowsAndRechecksProjectedIdentity() {
        var scope = factory.forInvocation(context);
        var batch = (com.auraboot.framework.plugin.extension.RecordActionScopeAccessor.BatchRead) scope.accessor();
        var keys = List.of("parent-1", "missing", "mismatch");
        when(data.getByPidsForProcessing("parent", keys)).thenReturn(
                java.util.Optional.of(Map.of("parent-1", row, "mismatch", row)),
                java.util.Optional.of(Map.of()));
        assertEquals(java.util.Set.of("parent-1"), batch.readablePids("parent", keys));
        assertTrue(batch.readablePids("parent", keys).isEmpty());
        verify(data, never()).getByIdForProcessing(anyString(), anyString());
        verify(rowPermissions).canAccessRecord(7L, "parent", 20L, row);
        scope.close();
    }

    @Test void batchIsBoundedScopedAndRechecksEveryNewSnapshot() {
        var scope = factory.forInvocation(context);
        var batch = (com.auraboot.framework.plugin.extension.RecordActionScopeAccessor.BatchRead) scope.accessor();
        var denied = new HashMap<>(row);
        denied.put("pid", "denied");
        when(data.getByIdForProcessing("parent", "denied")).thenReturn(denied);
        when(permissions.canOperate(30L, "parent", "read", denied)).thenReturn(PermissionResult.allow(List.of()));
        when(rowPermissions.canAccessRecord(7L, "parent", 20L, denied)).thenReturn(false);
        when(data.getByIdForProcessing("parent", "blocked")).thenThrow(
                new org.springframework.security.access.AccessDeniedException("denied"));
        var keys = List.of("denied", "blocked", "parent-1", "missing", "parent-1");
        assertEquals(java.util.Set.of("parent-1"), batch.readablePids("parent", keys));
        verify(transactions, times(1)).getTransaction(any());
        verify(data, times(1)).getByIdForProcessing("parent", "parent-1");
        assertThrows(IllegalArgumentException.class, () -> batch.readablePids("parent",
                java.util.Collections.nCopies(101, "parent-1")));
        assertThrows(IllegalArgumentException.class, () -> batch.readablePids("parent", List.of(" bad")));
        when(rowPermissions.canAccessRecord(7L, "parent", 20L, row)).thenReturn(false);
        assertTrue(batch.readablePids("parent", keys).isEmpty());
        MetaContext.setContext(8L, 20L, "actor", "Actor");
        assertTrue(batch.readablePids("parent", keys).isEmpty());
        identity();
        scope.close();
        assertTrue(batch.readablePids("parent", keys).isEmpty());
        verify(transactions, times(2)).getTransaction(any());
    }
}
