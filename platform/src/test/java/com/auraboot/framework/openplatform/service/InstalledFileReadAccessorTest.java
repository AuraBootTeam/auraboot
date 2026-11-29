package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.application.security.ExternalMachineAuthenticator.MachinePrincipal;
import com.auraboot.framework.application.security.MachineDataAccessContext;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.file.entity.FileEntity;
import com.auraboot.framework.file.entity.FileRelationEntity;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.plugin.extension.*;
import com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding;
import java.io.*;
import java.sql.Connection;
import java.util.*;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import org.junit.jupiter.api.*;
import org.springframework.jdbc.datasource.ConnectionHolder;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Hermetic capability/lifetime tests. Mock JDBC state is not physical transaction evidence. */
class InstalledFileReadAccessorTest {
    static final String FILE="01M5Z215Q89MM18DCZ9PD8FT30", RECORD="01M5Z215Q89MM18DCZ9PD8FT31", OTHER="01M5Z215Q89MM18DCZ9PD8FT32";
    final String command="requests:read";
    final FileService files=mock(FileService.class);
    final FileAccessor delegate=mock(FileAccessor.class);
    final DataAccessor records=mock(DataAccessor.class);
    final CommandHandlerExtension handler=mock(CommandHandlerExtension.class);
    final InstalledIntegrationBinding binding=new InstalledIntegrationBinding(1L,"app","inst","source","event","durable",1,Map.of());
    final MachinePrincipal principal=new MachinePrincipal(1L,"inst","Integration",Set.of(),"app","inst",null,null);
    final Object resource=new Object();
    final Connection connection=mock(Connection.class);
    final ConnectionHolder holder=new ConnectionHolder(connection);
    FileEntity file;
    FileRelationEntity relation;
    Map<String,Object> settings;
    Object optIn=true;
    String config="""
        {"handlerParams":{"installedFileReadAuthorization":true,
        "installedIntegration":{"sourceCode":"source","bindingLookup":{"version":1}},
        "installedMachineData":{"document":{"read":["pid","tenant_id","deleted_flag","original"]}}}}
        """;

    @BeforeEach void initialize() throws Exception {
        MetaContext.setContext(1L,0L,"installation:inst","Integration");
        when(connection.getAutoCommit()).thenReturn(false);
        when(connection.getTransactionIsolation()).thenReturn(Connection.TRANSACTION_REPEATABLE_READ);
        holder.setSynchronizedWithTransaction(true);
        TransactionSynchronizationManager.initSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(true);
        TransactionSynchronizationManager.bindResource(resource,holder);
        when(handler.commandReadIsolation()).thenReturn(BusinessResourceAuthorization.ReadIsolation.REPEATABLE_READ);
        file=new FileEntity();file.setId(7L);file.setPid(FILE);file.setTenantId(1L);
        file.setDeletedFlag(false);file.setStatus("success");file.setRetentionLocked(true);
        relation=relation(RECORD);when(files.getFileById(FILE)).thenReturn(file);
        when(files.getFileRelations(FILE)).thenAnswer(i->List.of(relation));
        when(records.getById("document",RECORD)).thenReturn(row(RECORD));
        when(records.getById("document",OTHER)).thenReturn(row(OTHER));
        when(delegate.describe(FILE)).thenReturn(new FileAccessor.FileMetadata(FILE,"original.json",3,"application/json","9","success"));
        when(delegate.open(FILE)).thenAnswer(i->new ByteArrayInputStream(new byte[]{1,2,3}));
    }
    @AfterEach void clear() {
        if(TransactionSynchronizationManager.hasResource(resource))TransactionSynchronizationManager.unbindResource(resource);
        if(TransactionSynchronizationManager.isSynchronizationActive())TransactionSynchronizationManager.clearSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(false);MetaContext.clear();
    }
    static Map<String,Object> row(String pid) {return Map.of("pid",pid,"tenant_id",1L,"deleted_flag",false,"original",FILE);}
    static FileRelationEntity relation(String pid) {
        return new FileRelationEntity().setId("relation-"+pid).setTenantId(1L).setFileId("7")
                .setEntityType("document").setEntityId(pid).setFieldName("original").setDeletedFlag(false);
    }
    void allow(){when(handler.authorizeInstalledFileRead(any())).thenReturn(true);}
    void process(Consumer<FileAccessor> work) {process(false,work);}
    void process(boolean query,Consumer<FileAccessor> work) {
        try(var machine=MachineDataAccessContext.begin(principal)) {
            InstalledIntegrationExecution.run(command,config,binding,query,handler,null,()->{
                InstalledIntegrationExecution.verify(command,1L,config,Map.of("installedIntegration",Map.of()));
                InstalledIntegrationExecution.verifyHandler(command,handler,List.of());
                java.util.function.Supplier<Void> operation=()->{
                    settings=new HashMap<>();
                    if(optIn!=null)settings.put(InstalledFileReadAccessor.OPT_IN,optIn);
                    settings.put(CommandHandlerExtension.DATA_ACCESSOR_KEY,records);
                    settings.put(FileAccessor.SETTINGS_KEY,delegate);
                    InstalledIntegrationExecution.install(command,1L,settings);
                    try (var scope=InstalledIntegrationExecution.installFileReader(settings,files,handler,"requests",Map.of("requestId","event"))) {
                    InstalledIntegrationExecution.finishSettings(settings);
                    work.accept((FileAccessor)settings.get(FileAccessor.SETTINGS_KEY));return null;
                    }
                };
                return query?operation.get():MetaContext.runWithCommandPermitPlan("ALL",null,"requests",null,
                        ()->MetaContext.runWithAuthorizedCommandCode(command,operation));
            });
        }
    }
    @Test void exactRetainedOriginalRequiresHostAndHandlerAndPreservesOpaqueStorage() {
        allow();process(accessor->{
            assertThat(accessor).isNotSameAs(delegate);
            assertThat(accessor.describe(FILE).fileId()).isEqualTo(FILE);
            assertThat(accessor.isLinkedTo(FILE,"document",RECORD,"original")).isTrue();
            assertThat(accessor.isLinkedTo(FILE,"document",OTHER,"original")).isFalse();
            try(var input=accessor.open(FILE)){assertThat(input.readAllBytes()).containsExactly(1,2,3);}
            catch(IOException failure){throw new AssertionError(failure);}
        });
        verify(handler,atLeastOnce()).authorizeInstalledFileRead(argThat(c->c.binding()==binding
                && c.commandType().equals(command) && c.relatedRecordPid().equals(RECORD)
                && c.fieldCode().equals("original") && c.filePid().equals(FILE) && c.records()==records));
    }
    @FunctionalInterface interface OriginalRead { void run(InputStream input) throws IOException; }
    @Test void alreadyOpenOriginalRechecksEveryRelationPurposeBeforeEveryReadOperation() {
        var allowed=new java.util.concurrent.atomic.AtomicBoolean(true);
        when(files.getFileRelations(FILE)).thenReturn(List.of(relation,relation(OTHER)));
        when(handler.authorizeInstalledFileRead(any())).thenAnswer(call -> {
            var purpose=call.<CommandHandlerExtension.InstalledFileReadAuthorizationContext>getArgument(0);
            return RECORD.equals(purpose.relatedRecordPid()) || allowed.get();
        });
        List<OriginalRead> operations=List.of(input->input.read(),input->input.read(new byte[2]),
                InputStream::readAllBytes,input->input.readNBytes(1),input->input.readNBytes(new byte[2],0,1),
                input->input.skip(1),input->input.skipNBytes(1),input->input.transferTo(new ByteArrayOutputStream()),
                InputStream::available,input->input.mark(1),InputStream::reset);
        for(var operation:operations) {
            allowed.set(true);
            var original=new ByteArrayInputStream(new byte[]{1,2,3});when(delegate.open(FILE)).thenReturn(original);
            process(accessor->{
                try(var input=accessor.open(FILE)) {
                    assertThat(input.read()).isEqualTo(1);
                    allowed.set(false);
                    assertThatThrownBy(()->operation.run(input)).isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
                    assertThat(original.available()).isEqualTo(2);
                } catch(IOException failure){throw new AssertionError(failure);}
            });
        }
    }

    @Test void resultQueriesRetainOnlyTheExplicitReadBridgeAndReadOnlyData() {
        allow();process(true,accessor->{
            assertThat(MetaContext.getAuthorizedCommandCode()).isNull();
            assertThat(accessor.describe(FILE).fileId()).isEqualTo(FILE);
            var data=(DataAccessor)settings.get(CommandHandlerExtension.DATA_ACCESSOR_KEY);
            assertThatThrownBy(()->data.create("document",Map.of())).isInstanceOf(RuntimeException.class);
        });verify(records,never()).create(anyString(),anyMap());
    }
    @Test void actualHandlerPhaseInstallsOnlyTheGuardedReader() throws Exception {
        var registry=mock(com.auraboot.framework.plugin.pf4j.ExtensionRegistry.class);
        var metadata=mock(com.auraboot.framework.meta.service.MetaModelService.class);
        var nativeData=mock(com.auraboot.framework.meta.service.DynamicDataService.class);
        var phase=new com.auraboot.framework.meta.service.impl.pipeline.phases.HandlerPhase(
                mock(org.springframework.context.ApplicationContext.class),registry,new com.fasterxml.jackson.databind.ObjectMapper(),
                nativeData,mock(com.auraboot.framework.meta.mapper.DynamicDataMapper.class),metadata,
                mock(com.auraboot.framework.meta.service.impl.pipeline.RecordSnapshotReader.class),
                mock(com.auraboot.framework.meta.service.DataPermissionEngine.class),mock(com.auraboot.framework.meta.service.DataDomainService.class));
        org.springframework.test.util.ReflectionTestUtils.setField(phase,"fileService",files);
        org.springframework.test.util.ReflectionTestUtils.setField(phase,"storageProvider",mock(com.auraboot.framework.infrastructure.storage.StorageProvider.class));
        org.springframework.test.util.ReflectionTestUtils.setField(phase,"handlerTransactions",mock(com.auraboot.framework.plugin.pf4j.CommandHandlerTransactionGuard.class));
        var definition=new com.auraboot.framework.meta.entity.CommandDefinition();
        definition.setCode(command);definition.setModelCode("requests");
        var request=new com.auraboot.framework.meta.dto.CommandExecuteRequest();request.setPayload(Map.of("requestId","event"));
        @SuppressWarnings("unchecked") Map<String,Object> execution=new com.fasterxml.jackson.databind.ObjectMapper().readValue(config,Map.class);
        execution.put("type","custom");execution.put("handler",command);
        var context=com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext.builder()
                .commandCode(command).command(definition).request(request).tenantId(1L).userId(0L)
                .payload(new HashMap<>(request.getPayload())).execConfig(execution).rulesByType(new HashMap<>())
                .fieldMapResults(new HashMap<>()).handlerResults(new HashMap<>()).build();
        when(registry.getCommandHandler(command)).thenReturn(Optional.of(handler));
        when(registry.getSecondaryCommandHandlers(command)).thenReturn(List.of());
        when(metadata.getModelDefinition("requests")).thenReturn(Optional.empty());
        var phaseFiles=new AtomicReference<FileAccessor>();
        when(handler.execute(any())).thenAnswer(i->{
            var received=i.<CommandHandlerExtension.CommandContext>getArgument(0);
            assertThat(received.fileAccessor()).isInstanceOf(InstalledFileReadAccessor.class);
            phaseFiles.set(received.fileAccessor());
            assertThatThrownBy(()->received.fileAccessor().retain(FILE)).isInstanceOf(RuntimeException.class);
            return Map.of("ok",true);
        });
        process(a->{
            phase.execute(context);
            assertThatThrownBy(()->phaseFiles.get().describe(FILE)).isInstanceOf(SecurityException.class);
        });
        assertThat(context.getHandlerResults()).containsEntry("ok",true);
    }
    @Test void missingAndFalseOptInKeepOriginalCapabilityRemoval() {
        for(Object value:new Object[]{null,false}){optIn=value;process(accessor->assertThat(accessor).isNull());}
        verifyNoInteractions(files,delegate);
    }
    @Test void nonBooleanAndUndeclaredServerPoliciesCannotInstallTheBridge() {
        optIn="true";assertThatThrownBy(()->process(a->fail("No bridge"))).isInstanceOf(SecurityException.class);
        optIn=true;config=config.replace("\"installedFileReadAuthorization\":true","\"installedFileReadAuthorization\":false");
        assertThatThrownBy(()->process(a->fail("No bridge"))).isInstanceOf(SecurityException.class);
        verifyNoInteractions(files,delegate);
    }
    @Test void anOlderHandlerCannotReadOrEvenDescribeAnOriginal() {
        process(accessor->assertThatThrownBy(()->accessor.describe(FILE)).isInstanceOf(RuntimeException.class));
        verifyNoInteractions(delegate);
    }
    @Test void managedMachineReferenceAuthorityIsMandatory() {
        config=config.replace(",\"bindingLookup\":{\"version\":1}","");
        assertThatThrownBy(()->process(a->fail("No bridge"))).isInstanceOf(SecurityException.class);
    }
    @Test void everySharedRelationMustPassBeforeAnyBytesOrMetadataAreReturned() {
        when(files.getFileRelations(FILE)).thenReturn(List.of(relation,relation(OTHER)));
        when(handler.authorizeInstalledFileRead(any())).thenAnswer(i->RECORD.equals(i.<CommandHandlerExtension.InstalledFileReadAuthorizationContext>getArgument(0).relatedRecordPid()));
        process(a->assertThatThrownBy(()->a.open(FILE)).isInstanceOf(RuntimeException.class));
        verifyNoInteractions(delegate);
    }
    @Test void absentAndExcessiveOrDuplicateRelationsAreRefused() {
        allow();for(List<FileRelationEntity> links:List.of(List.<FileRelationEntity>of(),Collections.nCopies(257,relation),List.of(relation,relation))){
            when(files.getFileRelations(FILE)).thenReturn(links);
            process(a->assertThatThrownBy(()->a.describe(FILE)).isInstanceOf(RuntimeException.class));
        }verifyNoInteractions(delegate);
    }
    @Test void crossTenantDeletedUnfinalizedOrUnretainedFilesAreRefused() {
        allow();for(int mode=0;mode<4;mode++){
            file.setTenantId(1L);file.setDeletedFlag(false);file.setStatus("success");file.setRetentionLocked(true);
            if(mode==0)file.setTenantId(2L);if(mode==1)file.setDeletedFlag(true);
            if(mode==2)file.setStatus("uploading");if(mode==3)file.setRetentionLocked(false);
            process(a->assertThatThrownBy(()->a.open(FILE)).isInstanceOf(RuntimeException.class));
        }verifyNoInteractions(delegate);
    }
    @Test void storageKeysNumericIdsAndMismatchedPublicFilesAreRefused() {
        allow();process(a->{for(String invalid:List.of("7","/private/file-storage/input.json","../input"))
            assertThatThrownBy(()->a.describe(invalid)).isInstanceOf(RuntimeException.class);});
        file.setPid(OTHER);process(a->assertThatThrownBy(()->a.open(FILE)).isInstanceOf(RuntimeException.class));
        verifyNoInteractions(delegate);
    }
    @Test void malformedDeletedAndForeignRelationsAreRefused() {
        allow();for(int mode=0;mode<6;mode++){
            relation=relation(RECORD);
            if(mode==0)relation.setTenantId(2L);if(mode==1)relation.setDeletedFlag(true);
            if(mode==2)relation.setFileId("8");if(mode==3)relation.setEntityType("document;drop");
            if(mode==4)relation.setEntityId("7");if(mode==5)relation.setFieldName("*");
            process(a->assertThatThrownBy(()->a.describe(FILE)).isInstanceOf(RuntimeException.class));
        }verifyNoInteractions(delegate);
    }
    @Test void currentRecordIdentityTenantActivityAndExactFileFieldAreRequired() {
        allow();for(Map<String,Object> invalid:List.<Map<String,Object>>of(Map.of("pid",OTHER),Map.of("pid",RECORD,"tenant_id",2L),
                Map.of("pid",RECORD,"tenant_id",1L,"deleted_flag",true,"original",FILE),
                Map.of("pid",RECORD,"tenant_id",1L,"deleted_flag",false,"original",OTHER))){
            when(records.getById("document",RECORD)).thenReturn(invalid);
            process(a->assertThatThrownBy(()->a.describe(FILE)).isInstanceOf(RuntimeException.class));
        }verifyNoInteractions(delegate);
    }
    @Test void currentHardDeleteModelsDoNotRequireAnInventedSoftDeleteColumn() {
        allow();config=config.replace(",\"deleted_flag\"","");
        when(records.getById("document",RECORD)).thenReturn(Map.of("pid",RECORD,"tenant_id",1L,"original",FILE));
        process(a->assertThat(a.describe(FILE).fileId()).isEqualTo(FILE));
        verify(handler).authorizeInstalledFileRead(any());
    }
    @Test void anExposedNullOrMalformedDeletionMarkerIsNotTreatedAsAnActiveRecord() {
        allow();for(Object value:new Object[]{null,"false",0}) {
            var record=new java.util.HashMap<>(row(RECORD));record.put("deleted_flag",value);
            when(records.getById("document",RECORD)).thenReturn(record);
            process(a->assertThatThrownBy(()->a.describe(FILE)).isInstanceOf(RuntimeException.class));
        }verifyNoInteractions(delegate);
    }
    @Test void aFieldOutsideTheMachineContractCannotBeReadThroughAnApprovingHandler() {
        allow();config=config.replace(",\"original\"","");
        process(a->assertThatThrownBy(()->a.open(FILE)).isInstanceOf(RuntimeException.class));
        verifyNoInteractions(delegate);
    }
    @Test void payloadAndHostLoadedRecordGivenToTheAuthorizerAreImmutable() {
        when(handler.authorizeInstalledFileRead(any())).thenAnswer(i->{
            var c=i.<CommandHandlerExtension.InstalledFileReadAuthorizationContext>getArgument(0);
            assertThatThrownBy(()->c.payload().put("authorized",true)).isInstanceOf(UnsupportedOperationException.class);
            assertThatThrownBy(()->c.record().put("original",OTHER)).isInstanceOf(UnsupportedOperationException.class);return true;
        });process(a->assertThat(a.describe(FILE).fileId()).isEqualTo(FILE));
        verify(handler).authorizeInstalledFileRead(any());
    }
    @Test void aHumanIntrinsicArtifactDoesNotAcquireMachineReadAuthorization() {
        allow();file.setArtifactAuthorization("{\"kind\":\"document\"}");
        process(a->assertThatThrownBy(()->a.open(FILE)).isInstanceOf(RuntimeException.class));
        verifyNoInteractions(delegate);
    }
    @Test void identityChangesDuringTheHandlerDecisionCannotReachStorage() {
        when(handler.authorizeInstalledFileRead(any())).thenAnswer(i->{
            MetaContext.setContext(2L,0L,"installation:inst","Changed");return true;
        });process(a->assertThatThrownBy(()->a.open(FILE)).isInstanceOf(SecurityException.class));
        verifyNoInteractions(delegate);
    }
    @Test void allMutationMethodsRemainUnavailable() {
        allow();process(a->{
            assertThatThrownBy(()->a.save("x","text/plain",new byte[]{1})).isInstanceOf(RuntimeException.class);
            assertThatThrownBy(()->a.retain(FILE)).isInstanceOf(RuntimeException.class);
            assertThatThrownBy(()->a.delete(FILE,"0")).isInstanceOf(RuntimeException.class);
            assertThatThrownBy(()->a.linkExisting(FILE,"document",RECORD,"original")).isInstanceOf(RuntimeException.class);
            assertThatThrownBy(()->a.saveAndLink("x","text/plain",new byte[]{1},"document",RECORD,"original")).isInstanceOf(RuntimeException.class);
            assertThatThrownBy(()->a.appendAndRetainExistingToTarget(FILE,"original")).isInstanceOf(RuntimeException.class);
        });verifyNoInteractions(delegate);
    }
    @Test void escapedAccessorAndEveryBulkStreamEntryPointExpireWithTheInvocation() throws Exception {
        allow();var saved=new AtomicReference<FileAccessor>();var stream=new AtomicReference<InputStream>();
        process(a->{saved.set(a);stream.set(a.open(FILE));});
        assertThatThrownBy(()->saved.get().describe(FILE)).isInstanceOf(SecurityException.class);
        var input=stream.get();assertThatThrownBy(input::read).isInstanceOf(SecurityException.class);
        assertThatThrownBy(input::readAllBytes).isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->input.readNBytes(1)).isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->input.transferTo(new ByteArrayOutputStream())).isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->input.skip(1)).isInstanceOf(SecurityException.class);input.close();
    }
    @Test void anotherThreadOrInstalledInvocationCannotBorrowTheCapability() {
        allow();var saved=new AtomicReference<FileAccessor>();
        process(a->{
            saved.set(a);var failure=new AtomicReference<Throwable>();var thread=new Thread(()->{
                try{a.describe(FILE);}catch(Throwable rejected){failure.set(rejected);}
            });thread.start();try{thread.join();}catch(InterruptedException interrupted){throw new AssertionError(interrupted);}
            assertThat(failure.get()).isInstanceOf(SecurityException.class);
        });process(a->assertThatThrownBy(()->saved.get().describe(FILE)).isInstanceOf(SecurityException.class));
        verifyNoInteractions(delegate);
    }
    @Test void replacedTransactionAndMachineScopeCannotBorrowTheCapability() {
        allow();process(a->{
            TransactionSynchronizationManager.unbindResource(resource);
            TransactionSynchronizationManager.bindResource(resource,new ConnectionHolder(connection));
            assertThatThrownBy(()->a.describe(FILE)).isInstanceOf(SecurityException.class);
            TransactionSynchronizationManager.unbindResource(resource);TransactionSynchronizationManager.bindResource(resource,holder);
            try(var changed=MachineDataAccessContext.authorizeRequiredReferenceReads(Map.of())){
                assertThatThrownBy(()->a.describe(FILE)).isInstanceOf(SecurityException.class);
            }
        });verifyNoInteractions(delegate);
    }
    @Test void inactiveAutocommitAndWrongIsolationTransactionsCannotInstallTheBridge() throws Exception {
        TransactionSynchronizationManager.setActualTransactionActive(false);
        assertThatThrownBy(()->process(a->fail("No bridge"))).isInstanceOf(SecurityException.class);
        TransactionSynchronizationManager.setActualTransactionActive(true);when(connection.getAutoCommit()).thenReturn(true);
        assertThatThrownBy(()->process(a->fail("No bridge"))).isInstanceOf(SecurityException.class);
        when(connection.getAutoCommit()).thenReturn(false);when(connection.getTransactionIsolation()).thenReturn(Connection.TRANSACTION_READ_COMMITTED);
        assertThatThrownBy(()->process(a->fail("No bridge"))).isInstanceOf(SecurityException.class);
        verifyNoInteractions(delegate);
    }
    @Test void aNewSynchronizationOnTheSameConnectionDoesNotExtendTheOriginalLifetime() {
        allow();process(a->{
            TransactionSynchronizationManager.clearSynchronization();
            TransactionSynchronizationManager.initSynchronization();
            assertThatThrownBy(()->a.describe(FILE)).isInstanceOf(SecurityException.class);
        });verifyNoInteractions(delegate);
    }
    @Test void scopeClosesTheRealFileDescriptorOfAnUnclosedOriginal(@org.junit.jupiter.api.io.TempDir java.nio.file.Path directory) throws Exception {
        allow();var path=directory.resolve("original");java.nio.file.Files.write(path,new byte[]{1,2,3});
        var descriptor=new FileInputStream(path.toFile());when(delegate.open(FILE)).thenReturn(descriptor);
        process(a->{a.open(FILE);assertThat(descriptor.getChannel().isOpen()).isTrue();});
        assertThat(descriptor.getChannel().isOpen()).isFalse();
    }
    @Test void closingInsideTheHandlerDoesNotDoubleCloseDuringScopeCleanup() throws Exception {
        allow();var input=mock(InputStream.class);when(delegate.open(FILE)).thenReturn(input);
        process(a->{try(var stream=a.open(FILE)){}catch(IOException failure){throw new AssertionError(failure);}});
        verify(input,times(1)).close();
    }
    @Test void aFailedCloseDoesNotPreventOtherOriginalsFromBeingClosed() throws Exception {
        allow();
        for (Exception failure:List.of(new IOException("owned close probe"),new IllegalStateException("owned close probe"))) {
            var first=mock(InputStream.class);var second=mock(InputStream.class);
            doThrow(failure).when(first).close();when(delegate.open(FILE)).thenReturn(first,second);
            assertThatThrownBy(()->process(a->{a.open(FILE);a.open(FILE);})).isInstanceOf(IllegalStateException.class);
            verify(first).close();verify(second).close();
        }
    }
    @Test void theConcurrentStreamBudgetClosesTheRejectedStreamAndAllLeakedStreams() {
        allow();var closed=new java.util.concurrent.atomic.AtomicInteger();
        when(delegate.open(FILE)).thenAnswer(i->new ByteArrayInputStream(new byte[]{1}){
            @Override public void close(){closed.incrementAndGet();}
        });
        process(a->{for(int i=0;i<64;i++)a.open(FILE);
            assertThatThrownBy(()->a.open(FILE)).isInstanceOf(SecurityException.class);
            assertThat(closed.get()).isEqualTo(1);
        });assertThat(closed.get()).isEqualTo(65);
    }
}
