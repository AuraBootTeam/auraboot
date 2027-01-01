package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.AsyncTaskSubmitRequest;
import com.auraboot.framework.meta.entity.AsyncTask;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import com.auraboot.framework.meta.service.AsyncTaskDispatcher;
import com.auraboot.framework.runtime.RuntimeIdentity;
import org.junit.jupiter.api.*;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import java.util.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class AsyncTaskSubmissionCatalogTest {
    final AsyncTaskMapper mapper=mock(AsyncTaskMapper.class);
    final AsyncTaskDispatcher wake=mock(AsyncTaskDispatcher.class);
    final RuntimeIdentity api=new RuntimeIdentity(RuntimeIdentity.Topology.CLUSTER,"api",UUID.randomUUID(),
            Set.of(RuntimeIdentity.Role.API));
    final AsyncTaskSubmissionCatalog.Definition definition=new AsyncTaskSubmissionCatalog.Definition("fixture","v1",
            request->{if(!"allowed".equals(request.getTaskName())) throw new IllegalArgumentException("Invalid input");});
    final AsyncTaskSubmissionCatalog catalog=new AsyncTaskSubmissionCatalog(api,List.of(definition),mapper,wake);
    final AsyncTaskSubmitRequest request=new AsyncTaskSubmitRequest();

    @BeforeEach void begin() {
        request.setTaskType("fixture");
        request.setTaskName("allowed");
        MetaContext.setContext(1L,2L,"user","User");
        TransactionSynchronizationManager.initSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(true);
    }

    @AfterEach void clear() {
        TransactionSynchronizationManager.clear();
        MetaContext.clear();
    }

    @Test void apiOnlyPersistsWithoutExecutorAndSignalsAfterCommit() {
        when(mapper.insert(any(AsyncTask.class))).thenAnswer(call->{
            call.<AsyncTask>getArgument(0).setId(99L);
            return 1;
        });
        var task=catalog.enqueue("v1",request,1,2);
        assertThat(task.getStatus()).isEqualTo("pending");
        assertThat(task.getCreatedBy()).isEqualTo(2L);
        assertThat(task.getTenantId()).isEqualTo(1L);
        verifyNoInteractions(wake);
        TransactionSynchronizationManager.getSynchronizations().forEach(s->s.afterCommit());
        verify(wake).signal(1L,99L);
    }

    @Test void duplicateOrNonApiRegistrationFails() {
        assertThatIllegalArgumentException().isThrownBy(()->new AsyncTaskSubmissionCatalog(api,List.of(definition,definition),mapper,wake));
        var worker=new RuntimeIdentity(RuntimeIdentity.Topology.CLUSTER,"worker",UUID.randomUUID(),Set.of(RuntimeIdentity.Role.WORKER));
        assertThatIllegalArgumentException().isThrownBy(()->new AsyncTaskSubmissionCatalog(worker,List.of(definition),mapper,wake));
    }

    @Test void unknownContractTypeOrInvalidInputNeverInserts() {
        assertThatIllegalArgumentException().isThrownBy(()->catalog.enqueue("v2",request,1,2));
        request.setTaskName("bad");
        assertThatIllegalArgumentException().isThrownBy(()->catalog.enqueue("v1",request,1,2));
        request.setTaskType("unknown");
        assertThatIllegalArgumentException().isThrownBy(()->catalog.enqueue("v1",request,1,2));
        verifyNoInteractions(mapper,wake);
    }

    @Test void ownerAndWritableTransactionRequired() {
        assertThatThrownBy(()->catalog.enqueue("v1",request,1,3)).isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        assertThatThrownBy(()->catalog.enqueue("v1",request,9,2)).isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
        assertThatIllegalStateException().isThrownBy(()->catalog.enqueue("v1",request,1,2));
        TransactionSynchronizationManager.clear();
        assertThatIllegalStateException().isThrownBy(()->catalog.enqueue("v1",request,1,2));
        verifyNoInteractions(mapper,wake);
    }
}
