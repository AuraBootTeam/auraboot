package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.application.security.ExternalMachineAuthenticator.MachinePrincipal;
import com.auraboot.framework.application.security.MachineDataAccessContext;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.file.dao.mapper.*;
import com.auraboot.framework.file.entity.*;
import com.auraboot.framework.file.service.impl.*;
import com.auraboot.framework.file.service.InstalledOriginalCompensation;
import com.auraboot.framework.file.service.InstalledOriginalCompensationState;
import com.auraboot.framework.file.constant.StorageType;
import com.auraboot.framework.infrastructure.storage.StorageProvider;
import com.auraboot.framework.plugin.extension.*;
import com.auraboot.framework.plugin.extension.integration.*;
import java.io.*;
import java.nio.file.*;
import java.sql.Connection;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.datasource.ConnectionHolder;
import org.springframework.transaction.support.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Real streaming/storage files and FileService; mocked record/JDBC boundaries are not PG evidence. */
class InstalledOriginalWriterScopeTest {
    static final String ROOT="01M5Z215Q89MM18DCZ9PD8FT30",COMMAND="requests:write";
    static final byte[] BYTES="{\"ok\":true}".getBytes(java.nio.charset.StandardCharsets.UTF_8);
    final InstalledOriginalWriter.Contract contract=new InstalledOriginalWriter.Contract("test.output-original.v1","artifacts","original","digest","size",Set.of("label","provenance"),512*1024,2);
    final InstalledIntegrationBinding binding=new InstalledIntegrationBinding(1L,"app","inst","source","event","durable",1,Map.of());
    final MachinePrincipal principal=new MachinePrincipal(1L,"inst","Integration",Set.of(),"app","inst",null,null);
    final CommandHandlerExtension handler=mock(CommandHandlerExtension.class);
    final DataAccessor records=mock(DataAccessor.class);
    final FileMapper mapper=mock(FileMapper.class);
    final FileRelationMapper relations=mock(FileRelationMapper.class);
    final StorageProvider storage=mock(StorageProvider.class);
    final FileRelationMutationGuard ordinaryGuard=mock(FileRelationMutationGuard.class);
    final InstalledOriginalCompensationState compensationState=mock(InstalledOriginalCompensationState.class);
    final InstalledOriginalCompensation compensation=new InstalledOriginalCompensation(mapper,compensationState,storage);
    int databaseOutcome=TransactionSynchronization.STATUS_UNKNOWN;
    final FileServiceImpl files=new FileServiceImpl(mapper,relations,storage,ordinaryGuard);
    final Connection connection=mock(Connection.class);
    final ConnectionHolder holder=new ConnectionHolder(connection);
    final Object resource=new Object();
    final AtomicBoolean allowed=new AtomicBoolean(true);
    final List<FileEntity> saved=new ArrayList<>();
    final List<FileRelationEntity> linked=new ArrayList<>();
    @TempDir Path directory;
    String config="""
        {"handlerParams":{"installedOriginalWriteContract":"test.output-original.v1",
         "installedIntegration":{"sourceCode":"source","bindingLookup":{"version":1}},
         "installedMachineData":{"requests":{"read":["pid","tenant_id","row_version"]},
           "artifacts":{"read":["id","pid","tenant_id","row_version","created_by","original","digest","size","label","provenance"],
                        "create":["original","digest","size","label","provenance"]}}}}
        """;
    @BeforeEach void setup() throws Exception {
        MetaContext.setContext(1L,0L,"installation:inst","Integration");
        when(connection.getAutoCommit()).thenReturn(false);when(connection.getTransactionIsolation()).thenReturn(Connection.TRANSACTION_REPEATABLE_READ);
        holder.setSynchronizedWithTransaction(true);TransactionSynchronizationManager.initSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(true);TransactionSynchronizationManager.bindResource(resource,holder);
        when(handler.commandReadIsolation()).thenReturn(BusinessResourceAuthorization.ReadIsolation.REPEATABLE_READ);
        when(handler.installedOriginalWriteContract()).thenReturn(Optional.of(contract));
        when(handler.authorizeInstalledOriginalWrite(any())).thenAnswer(call->allowed.get());
        when(records.getById("requests",ROOT)).thenReturn(Map.of("pid",ROOT,"tenant_id",1L,"row_version",1L));
        when(storage.type()).thenReturn(StorageType.LOCAL);
        org.springframework.test.util.ReflectionTestUtils.setField(files,"installedOriginalCompensation",compensation);
        when(storage.compensationNamespaceIdentity()).thenReturn(Optional.of("1".repeat(64)));
        when(mapper.currentPhysicalTransactionIdentity()).thenReturn("111");
        when(mapper.currentOriginalStorageConnectionIdentity()).thenReturn("111:222:333:444");
        when(compensationState.currentConnectionIdentity()).thenReturn("111:222:333:444");
        when(storage.exists(anyString())).thenAnswer(call->Files.exists(directory.resolve((String)call.getArgument(0)),LinkOption.NOFOLLOW_LINKS));
        doAnswer(call->{
            if(!storage.compensationNamespaceIdentity().orElseThrow().equals(call.getArgument(1)))throw new SecurityException("Changed fixture namespace");
            storage.delete(call.getArgument(0));return null;
        }).when(storage).deleteCompensatedOriginal(anyString(),anyString());
        when(compensationState.currentOwner()).thenReturn(new InstalledOriginalCompensation.OwnerTransaction("111","222","333"));
        // Only the database outcome decision is a collaborator. Actual namespace checking and deletion stay real.
        when(compensationState.reconcile(any(),any())).thenAnswer(call->{
            var ticket=(InstalledOriginalCompensation.Ticket)call.getArgument(0);
            var provider=(InstalledOriginalCompensation.QualifiedStorage)call.getArgument(1);
            if(databaseOutcome==TransactionSynchronization.STATUS_ROLLED_BACK) {
                if(!provider.matches(ticket))return new InstalledOriginalCompensationState.Outcome(ticket.filePid(),"review","namespace-changed");
                provider.reclaim(ticket);return new InstalledOriginalCompensationState.Outcome(ticket.filePid(),"reclaimed","aborted");
            }
            return new InstalledOriginalCompensationState.Outcome(ticket.filePid(),databaseOutcome==TransactionSynchronization.STATUS_COMMITTED?"retained":"pending","fixture-database-outcome");
        });
        when(storage.upload(anyString(),any(),anyLong(),anyString())).thenAnswer(call->{
            Path target=directory.resolve((String)call.getArgument(0));
            Files.copy((InputStream)call.getArgument(1),target);return target.toString();
        });
        doAnswer(call->{Files.deleteIfExists(directory.resolve((String)call.getArgument(0)));return null;}).when(storage).delete(anyString());
        when(mapper.insert(any(FileEntity.class))).thenAnswer(call->{FileEntity file=call.getArgument(0);file.setId((long)saved.size()+1);saved.add(file);return 1;});
        when(relations.insert(any(FileRelationEntity.class))).thenAnswer(call->{linked.add(call.getArgument(0));return 1;});
        var sequence=new AtomicInteger();
        when(records.create(eq("artifacts"),anyMap())).thenAnswer(call->{
            var row=new LinkedHashMap<String,Object>((Map<String,Object>)call.getArgument(1));
            String pid="01M5Z215Q89MM18DCZ9PD8FT4"+sequence.incrementAndGet();
            row.putAll(Map.of("pid",pid,"id",100L+sequence.get(),"tenant_id",1L,"created_by",0L,"row_version",1L));
            when(records.getById("artifacts",pid)).thenReturn(row);return row;
        });
    }
    @AfterEach void clear() {
        if(TransactionSynchronizationManager.hasResource(resource))TransactionSynchronizationManager.unbindResource(resource);
        if(TransactionSynchronizationManager.isSynchronizationActive())TransactionSynchronizationManager.clearSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(false);TransactionSynchronizationManager.setCurrentTransactionReadOnly(false);MetaContext.clear();
    }
    InstalledOriginalWriter.Original original(String key) {
        try{return new InstalledOriginalWriter.Original(key,"output.json","application/json",BYTES.length,
                "sha256:"+HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(BYTES)));}
        catch(Exception impossible){throw new AssertionError(impossible);}
    }
    Map<String,Object> values(){return Map.of("label","Built original","provenance","build:owned-intent");}
    void process(Consumer<InstalledOriginalWriter> work){process(false,contract.id(),work);}
    void process(boolean query,Object optIn,Consumer<InstalledOriginalWriter> work) {
        try(var machine=MachineDataAccessContext.begin(principal)) {
            InstalledIntegrationExecution.run(COMMAND,config,binding,query,handler,ROOT,()->{
                InstalledIntegrationExecution.verify(COMMAND,1L,config,Map.of("installedIntegration",Map.of()));
                InstalledIntegrationExecution.verifyHandler(COMMAND,handler,List.of());
                return MetaContext.runWithCommandPermitPlan("TARGET",1L,"requests",ROOT,
                        ()->MetaContext.runWithAuthorizedCommandCode(COMMAND,()->{
                            var settings=new HashMap<String,Object>();if(optIn!=null)settings.put("installedOriginalWriteContract",optIn);
                            settings.put(CommandHandlerExtension.DATA_ACCESSOR_KEY,records);settings.put(InstalledIntegrationBinding.SETTINGS_KEY,binding);
                            try(var scope=InstalledIntegrationExecution.installOriginalWriter(settings,files,handler,"requests",ROOT,Map.of("requestPid",ROOT))) {
                                InstalledIntegrationExecution.finishSettings(settings);work.accept(InstalledOriginalWriter.from(settings));return null;
                            }
                        }));
            });
        }
    }
    void complete(int status){databaseOutcome=status;for(var callback:TransactionSynchronizationManager.getSynchronizations())callback.afterCompletion(status);}
    List<Map<String,Object>> imageRecords() {
        return List.of("backend","frontend-bff","gerber-sidecar").stream()
                .map(role->Map.<String,Object>of("label",role,"provenance","build:owned-intent")).toList();
    }
    void sharedContract() {
        when(handler.installedOriginalWriteContract()).thenReturn(Optional.of(new InstalledOriginalWriter.Contract(
                contract.id(),contract.model(),contract.fileField(),contract.digestField(),contract.sizeField(),contract.valueFields(),contract.maxBytes(),4)));
    }
    @Test void sharesOnePhysicalOriginalAcrossThreeFreshRecordsAndWitnesses() throws Exception {
        sharedContract();
        process(writer->{
            var result=writer.storeShared(original("images"),imageRecords(),new ByteArrayInputStream(BYTES));
            assertThat(result).hasSize(3);
            assertThat(result.stream().map(InstalledOriginalWriter.Stored::filePid).distinct()).hasSize(1);
            assertThat(result.stream().map(InstalledOriginalWriter.Stored::recordPid).distinct()).hasSize(3);
            writer.store(original("control"),values(),new ByteArrayInputStream(BYTES));
        });
        assertThat(saved).hasSize(2);assertThat(linked).hasSize(4);
        assertThat(linked.subList(0,3)).allSatisfy(relation->assertThat(relation.getFileId()).isEqualTo("1"));
        verify(storage,times(2)).upload(anyString(),any(),anyLong(),anyString());
        verify(compensationState,times(2)).reserve(any());verify(compensationState,times(4)).attach(any(),any());
        verifyNoInteractions(ordinaryGuard);complete(TransactionSynchronization.STATUS_COMMITTED);
        for(var file:saved)assertThat(Files.readAllBytes(Path.of(file.getLocalPath()))).isEqualTo(BYTES);
    }
    @Test void everySharedRecordPurposeIsAuthorizedBeforeAnyUpload() {
        sharedContract();
        when(handler.authorizeInstalledOriginalWrite(any())).thenAnswer(call->{
            var purpose=(CommandHandlerExtension.InstalledOriginalWriteAuthorizationContext)call.getArgument(0);
            return !"frontend-bff".equals(purpose.values().get("label"));
        });
        process(writer->assertThatThrownBy(()->writer.storeShared(original("images"),imageRecords(),new ByteArrayInputStream(BYTES)))
                .isInstanceOf(SecurityException.class));
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());verify(compensationState,never()).reserve(any());
        assertThat(holder.isRollbackOnly()).isTrue();
    }
    @Test void laterSharedRelationFailurePoisonsTheTransactionAndCompensatesTheOnePhysicalFile() {
        sharedContract();
        when(relations.insert(any(FileRelationEntity.class))).thenAnswer(call->{
            linked.add(call.getArgument(0));if(linked.size()==2)throw new IllegalStateException("second relation failed");return 1;
        });
        process(writer->assertThatThrownBy(()->writer.storeShared(original("images"),imageRecords(),new ByteArrayInputStream(BYTES)))
                .isInstanceOf(IllegalStateException.class).hasMessage("second relation failed"));
        assertThat(saved).hasSize(1);assertThat(holder.isRollbackOnly()).isTrue();
        verify(storage,times(1)).upload(anyString(),any(),anyLong(),anyString());
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);
        assertThat(Path.of(saved.getFirst().getLocalPath())).doesNotExist();
    }
    @Test void sharedRecordCountAndDuplicateValuesAreRejectedBeforeStorage() {
        sharedContract();
        var tooMany=new ArrayList<>(imageRecords());tooMany.add(values());tooMany.add(Map.of("label","extra","provenance","build:owned-intent"));
        process(writer->assertThatThrownBy(()->writer.storeShared(original("images"),tooMany,new ByteArrayInputStream(BYTES)))
                .isInstanceOf(SecurityException.class));
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void identicalSharedRecordsAreRejectedBeforeStorage() {
        sharedContract();
        process(writer->assertThatThrownBy(()->writer.storeShared(original("images"),List.of(values(),values()),new ByteArrayInputStream(BYTES)))
                .isInstanceOf(SecurityException.class));
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void callerDefinedListCannotBypassTheActualRecordIterationBudget() {
        sharedContract();var generated=new AtomicInteger();
        var supplied=new AbstractList<Map<String,Object>>() {
            @Override public int size(){return 1;}
            @Override public Map<String,Object> get(int index){throw new UnsupportedOperationException();}
            @Override public Iterator<Map<String,Object>> iterator() {
                return java.util.stream.Stream.generate(()->Map.<String,Object>of(
                        "label","role-"+generated.incrementAndGet(),"provenance","build:owned-intent")).iterator();
            }
        };
        process(writer->assertThatThrownBy(()->writer.storeShared(original("images"),supplied,new ByteArrayInputStream(BYTES)))
                .isInstanceOf(SecurityException.class));
        assertThat(generated.get()).isLessThanOrEqualTo(5);
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void streamsTwoOwnedOriginalsCreatesWitnessesAndRetainsBothWithoutOrdinaryWriterAuthority() throws Exception {
        process(writer->{
            var first=writer.store(original("control"),values(),new ByteArrayInputStream(BYTES));
            var second=writer.store(original("images"),values(),new ByteArrayInputStream(BYTES));
            assertThat(first.recordPid()).isNotEqualTo(second.recordPid());assertThat(first.filePid()).isNotEqualTo(second.filePid());
            assertThat(first.sha256()).isEqualTo(original("control").sha256());
        });
        var order=inOrder(compensationState,storage,mapper,relations);
        order.verify(compensationState).reserve(any());order.verify(storage).upload(anyString(),any(),anyLong(),anyString());
        order.verify(mapper).insert(any(FileEntity.class));order.verify(relations).insert(any(FileRelationEntity.class));
        order.verify(compensationState).attach(any(),any());
        assertThat(saved).hasSize(2).allSatisfy(file->{assertThat(file.getCreatedBy()).isZero();assertThat(file.getTenantId()).isEqualTo(1L);assertThat(file.getRetentionLocked()).isTrue();});
        assertThat(linked).hasSize(2);assertThat(linked.getFirst().getFileId()).isEqualTo("1");
        assertThat(linked.getFirst().getEntityType()).isEqualTo("artifacts");assertThat(linked.getFirst().getFieldName()).isEqualTo("original");
        verifyNoInteractions(ordinaryGuard);complete(TransactionSynchronization.STATUS_COMMITTED);
        for(var file:saved)assertThat(Files.readAllBytes(Path.of(file.getLocalPath()))).isEqualTo(BYTES);
        verify(storage,never()).delete(anyString());
    }
    @Test void largeStreamRechecksPurposeWithoutAQueryForEveryBlock() throws Exception {
        var httpLimits=new org.springframework.boot.servlet.autoconfigure.MultipartProperties();
        httpLimits.setMaxFileSize(org.springframework.util.unit.DataSize.ofBytes(1));
        org.springframework.test.util.ReflectionTestUtils.setField(files,"multipartProperties",httpLimits);
        byte[] bytes=("{\"padding\":\""+"x".repeat(200000)+"\"}").getBytes(java.nio.charset.StandardCharsets.UTF_8);
        String digest="sha256:"+HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes));
        var original=new InstalledOriginalWriter.Original("control","output.json","application/json",bytes.length,digest);
        process(writer->writer.store(original,values(),new ByteArrayInputStream(bytes)));
        assertThat(Files.readAllBytes(Path.of(saved.getFirst().getLocalPath()))).isEqualTo(bytes);
        verify(records,atMost(8)).getById("requests",ROOT);
        verify(handler,atLeast(20)).authorizeInstalledOriginalWrite(any());
        assertThatThrownBy(()->files.uploadFile(new org.springframework.mock.web.MockMultipartFile("file","output.json","application/json",bytes),0L))
                .isInstanceOf(com.auraboot.framework.exception.BusinessException.class).hasMessageContaining("File too large");
    }
    @Test void ownRootChangesDuringStagingAreRecheckedBeforeStorage() {
        when(handler.authorizeInstalledOriginalWrite(any())).thenAnswer(call->{
            var context=(CommandHandlerExtension.InstalledOriginalWriteAuthorizationContext)call.getArgument(0);
            return Long.valueOf(1).equals(context.root().record().get("row_version"));
        });
        var changed=new ByteArrayInputStream(BYTES) {
            @Override public synchronized int read(byte[] bytes,int offset,int length) {
                when(records.getById("requests",ROOT)).thenReturn(Map.of("pid",ROOT,"tenant_id",1L,"row_version",2L));
                return super.read(bytes,offset,length);
            }
        };
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),changed)).isInstanceOf(SecurityException.class));
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void largeSourceDoesNotPassTheBoundedPrefixBeforeDurableReservation() throws Exception {
        byte[] bytes=("{\"padding\":\""+"x".repeat(200000)+"\"}").getBytes(java.nio.charset.StandardCharsets.UTF_8);
        var read=new AtomicInteger();
        var input=new ByteArrayInputStream(bytes) {
            @Override public synchronized int read(byte[] value,int offset,int length) {
                int count=super.read(value,offset,length);if(count>0)read.addAndGet(count);return count;
            }
        };
        doAnswer(call->{assertThat(read.get()).isLessThanOrEqualTo(65536);return null;}).when(compensationState).reserve(any());
        var original=new InstalledOriginalWriter.Original("control","output.json","application/json",bytes.length,
                "sha256:"+HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));
        process(writer->writer.store(original,values(),input));
        assertThat(read.get()).isEqualTo(bytes.length);
        assertThat(Files.readAllBytes(Path.of(saved.getFirst().getLocalPath()))).isEqualTo(bytes);
    }
    @Test void nullInputMarksTheOriginalTransactionForRollback() {
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),null)).isInstanceOf(SecurityException.class));
        assertThat(holder.isRollbackOnly()).isTrue();verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void expiredWriterDoesNotPoisonASubsequentTransaction() {
        InstalledOriginalWriter[] retained={null};process(writer->retained[0]=writer);
        var unrelated=new ConnectionHolder(mock(Connection.class));
        TransactionSynchronizationManager.unbindResource(resource);TransactionSynchronizationManager.bindResource(resource,unrelated);
        TransactionSynchronizationManager.clearSynchronization();TransactionSynchronizationManager.initSynchronization();
        assertThatThrownBy(()->retained[0].store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class);
        assertThat(unrelated.isRollbackOnly()).isFalse();assertThat(holder.isRollbackOnly()).isFalse();
    }
    @Test void replacingAHolderCannotRollbackEitherTheForeignHolderOrDetachedOriginal() {
        var unrelated=new ConnectionHolder(mock(Connection.class));
        process(writer->{
            TransactionSynchronizationManager.unbindResource(resource);TransactionSynchronizationManager.bindResource(resource,unrelated);
            assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class);
            assertThat(unrelated.isRollbackOnly()).isFalse();assertThat(holder.isRollbackOnly()).isFalse();
        });
    }
    byte[] largeBytes(){return ("{\"padding\":\""+"x".repeat(200000)+"\"}").getBytes(java.nio.charset.StandardCharsets.UTF_8);}
    InstalledOriginalWriter.Original described(byte[] bytes) throws Exception {
        return new InstalledOriginalWriter.Original("control","output.json","application/json",bytes.length,
                "sha256:"+HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes)));
    }
    void assertUnpublishedAndReclaimed() throws Exception {
        assertThat(saved).isEmpty();verify(records,never()).create(anyString(),anyMap());assertThat(holder.isRollbackOnly()).isTrue();
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);try(var entries=Files.list(directory)){assertThat(entries.count()).isZero();}
    }
    @Test void largeWrongDigestCannotPublishMetadataAndItsPrivateBytesAreReclaimed() throws Exception {
        byte[] bytes=largeBytes();var original=described(bytes);bytes[100000]='y';
        process(writer->assertThatThrownBy(()->writer.store(original,values(),new ByteArrayInputStream(bytes))).isInstanceOf(SecurityException.class));
        verify(compensationState).reserve(any());verify(storage).upload(anyString(),any(),anyLong(),anyString());assertUnpublishedAndReclaimed();
    }
    @Test void truncatedLargeSourceCannotPublishMetadata() throws Exception {
        byte[] bytes=largeBytes();var original=described(bytes);
        process(writer->assertThatThrownBy(()->writer.store(original,values(),new ByteArrayInputStream(Arrays.copyOf(bytes,100000)))).isInstanceOf(SecurityException.class));
        assertUnpublishedAndReclaimed();
    }
    @Test void providerReadingOnlyDeclaredLengthCannotHideAnExtraTailByte() throws Exception {
        byte[] bytes=largeBytes();var original=described(bytes);
        // The provider explicitly reads exactly its declared length and does not consume/probe the tail.
        doAnswer(call->{Path target=directory.resolve((String)call.getArgument(0));InputStream input=call.getArgument(1);
            try(var output=Files.newOutputStream(target)){byte[] buffer=new byte[8192];int left=bytes.length;
                while(left>0){int count=input.read(buffer,0,Math.min(left,buffer.length));assertThat(count).isPositive();output.write(buffer,0,count);left-=count;}}
            return target.toString();}).when(storage).upload(anyString(),any(),anyLong(),anyString());
        process(writer->assertThatThrownBy(()->writer.store(original,values(),new ByteArrayInputStream(Arrays.copyOf(bytes,bytes.length+1)))).isInstanceOf(SecurityException.class));
        assertUnpublishedAndReclaimed();
    }
    @Test void exactLengthProviderUsesHostEofProbeAndSourceIsClosedOnce() throws Exception {
        byte[] bytes=largeBytes();var original=described(bytes);var closes=new AtomicInteger();
        InputStream input=new ByteArrayInputStream(bytes){@Override public void close(){closes.incrementAndGet();}};
        doAnswer(call->{Path target=directory.resolve((String)call.getArgument(0));InputStream stream=call.getArgument(1);
            try(var output=Files.newOutputStream(target)){byte[] buffer=new byte[8192];int left=bytes.length;
                while(left>0){int count=stream.read(buffer,0,Math.min(left,buffer.length));assertThat(count).isPositive();output.write(buffer,0,count);left-=count;}}
            return target.toString();}).when(storage).upload(anyString(),any(),anyLong(),anyString());
        process(writer->writer.store(original,values(),input));
        assertThat(closes.get()).isEqualTo(1);assertThat(Files.readAllBytes(Path.of(saved.getFirst().getLocalPath()))).isEqualTo(bytes);
    }
    @Test void providerClosingBeforeHostCanVerifyEofCannotPublishMetadata() throws Exception {
        byte[] bytes=largeBytes();var original=described(bytes);
        doAnswer(call->{Path target=directory.resolve((String)call.getArgument(0));InputStream stream=call.getArgument(1);
            try(var output=Files.newOutputStream(target)){byte[] buffer=new byte[8192];int left=bytes.length;
                while(left>0){int count=stream.read(buffer,0,Math.min(left,buffer.length));assertThat(count).isPositive();output.write(buffer,0,count);left-=count;}}
            stream.close();return target.toString();}).when(storage).upload(anyString(),any(),anyLong(),anyString());
        process(writer->assertThatThrownBy(()->writer.store(original,values(),new ByteArrayInputStream(bytes))).isInstanceOf(SecurityException.class));
        assertUnpublishedAndReclaimed();
    }
    @Test void providerClosingAfterObservedEofIsValidAndDoesNotDoubleCloseTheSource() throws Exception {
        byte[] bytes=largeBytes();var original=described(bytes);var closes=new AtomicInteger();
        InputStream input=new ByteArrayInputStream(bytes){@Override public void close(){closes.incrementAndGet();}};
        doAnswer(call->{Path target=directory.resolve((String)call.getArgument(0));InputStream stream=call.getArgument(1);
            Files.copy(stream,target);stream.close();return target.toString();}).when(storage).upload(anyString(),any(),anyLong(),anyString());
        process(writer->writer.store(original,values(),input));assertThat(closes.get()).isEqualTo(1);assertThat(saved).hasSize(1);
    }
    @Test void zeroProgressAfterReservationFailsInsteadOfSpinningAndReclaimsThePrivateKey() throws Exception {
        byte[] bytes=largeBytes();var original=described(bytes);
        InputStream input=new ByteArrayInputStream(bytes){@Override public synchronized int read(byte[] buffer,int offset,int length){
            return pos>=65536?0:super.read(buffer,offset,length);
        }};
        process(writer->assertThatThrownBy(()->writer.store(original,values(),input)).isInstanceOf(IllegalStateException.class).hasMessageContaining("Cannot read installed original"));
        assertUnpublishedAndReclaimed();
    }
    @Test void sourceCloseFailureMarksOnlyOriginalRollbackAndReclaimsItsWrittenKey() throws Exception {
        InputStream input=new ByteArrayInputStream(BYTES){@Override public void close()throws IOException{throw new IOException("owned source close failure");}};
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),input)).isInstanceOf(UncheckedIOException.class));
        assertThat(holder.isRollbackOnly()).isTrue();complete(TransactionSynchronization.STATUS_ROLLED_BACK);
        for(var file:saved)assertThat(Path.of(file.getLocalPath())).doesNotExist();
    }
    @Test void newlyBoundUnrelatedHolderIsNotMarkedByAnOriginalFailure() {
        Object anotherKey=new Object();var unrelated=new ConnectionHolder(mock(Connection.class));
        process(writer->{TransactionSynchronizationManager.bindResource(anotherKey,unrelated);
            try{assertThatThrownBy(()->writer.store(original("control"),values(),null)).isInstanceOf(SecurityException.class);
                assertThat(holder.isRollbackOnly()).isTrue();assertThat(unrelated.isRollbackOnly()).isFalse();}
            finally{TransactionSynchronizationManager.unbindResource(anotherKey);}
        });
    }
    @Test void unknownTransactionOutcomePreservesPotentiallyCommittedOriginal() {
        process(writer->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES)));
        complete(TransactionSynchronization.STATUS_UNKNOWN);
        assertThat(Path.of(saved.getFirst().getLocalPath())).exists();verify(storage,never()).delete(anyString());
    }
    @Test void aDifferentPhysicalMapperConnectionCannotReserveDespiteAnEqualXid() {
        when(mapper.currentOriginalStorageConnectionIdentity()).thenReturn("111:222:333:445");
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class));
        verify(compensationState,never()).reserve(any());verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void anExistingUnreservedStorageObjectCannotBeAdoptedOrReclaimed() {
        when(storage.exists(anyString())).thenReturn(true);
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class));
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);
        verify(compensationState,never()).reserve(any());verify(compensationState,never()).reconcile(any(),any());verify(storage,never()).delete(anyString());
    }
    @Test void missingCompensationServiceCannotFallBackToAnUnjournaledUpload() {
        org.springframework.test.util.ReflectionTestUtils.setField(files,"installedOriginalCompensation",null);
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class));
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());verify(compensationState,never()).reserve(any());
    }
    @Test void unavailableDurableReservationRefusesBeforeProviderIo() {
        doThrow(new IllegalStateException("durable reservation unavailable")).when(compensationState).reserve(any());
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES)))
                .isInstanceOf(IllegalStateException.class).hasMessage("durable reservation unavailable"));
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());verify(mapper,never()).insert(any(FileEntity.class));
    }
    @Test void unqualifiedStorageCannotBeginAnInstalledOriginal() {
        when(storage.compensationNamespaceIdentity()).thenReturn(Optional.empty());
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class));
        verify(compensationState,never()).reserve(any());verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void changedStorageNamespacePreservesTheFailedOriginalForReview() {
        process(writer->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES)));
        when(storage.compensationNamespaceIdentity()).thenReturn(Optional.of("2".repeat(64)));
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);
        assertThat(Path.of(saved.getFirst().getLocalPath())).exists();verify(storage,never()).delete(anyString());
    }
    @Test void digestAndSizeMismatchRefuseBeforeStorageOrRecordCreation() {
        process(writer->{var expected=original("control");
            var bad=new InstalledOriginalWriter.Original("control",expected.filename(),expected.mediaType(),expected.sizeBytes(),"sha256:"+"0".repeat(64));
            assertThatThrownBy(()->writer.store(bad,values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class);
        });
        assertThat(holder.isRollbackOnly()).isTrue();verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());verify(records,never()).create(anyString(),anyMap());
    }
    @Test void partialStorageAndRecordInsertFailuresReclaimOnlyTheCurrentFileOnRollback() throws Exception {
        doThrow(new IllegalStateException("late insert failed")).when(records).create(eq("artifacts"),anyMap());
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES)))
                .isInstanceOf(IllegalStateException.class).hasMessage("late insert failed"));
        assertThat(holder.isRollbackOnly()).isTrue();assertThat(saved).hasSize(1);assertThat(linked).isEmpty();
        Path target=Path.of(saved.getFirst().getLocalPath());assertThat(target).exists();
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);assertThat(target).doesNotExist();
    }
    @Test void changedPurposeDuringStorageReadFailsAndPartialStorageIsReclaimed() throws Exception {
        doAnswer(call->{
            Path target=directory.resolve((String)call.getArgument(0));InputStream input=call.getArgument(1);
            Files.write(target,new byte[]{(byte)input.read()});allowed.set(false);input.read();throw new AssertionError("A read after revoked purpose must not return");
        }).when(storage).upload(anyString(),any(),anyLong(),anyString());
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class));
        assertThat(holder.isRollbackOnly()).isTrue();assertThat(saved).isEmpty();
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);try(var entries=Files.list(directory)){assertThat(entries.count()).isZero();}
    }
    @Test void storageCannotReportSuccessWithoutConsumingTheValidatedOriginal() throws Exception {
        doAnswer(call->{Path target=directory.resolve((String)call.getArgument(0));Files.createFile(target);return target.toString();})
                .when(storage).upload(anyString(),any(),anyLong(),anyString());
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class));
        assertThat(saved).isEmpty();assertThat(holder.isRollbackOnly()).isTrue();
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);try(var entries=Files.list(directory)){assertThat(entries.count()).isZero();}
    }
    @Test void readCommittedCannotBorrowSnapshotRootFacts() throws Exception {
        when(handler.commandReadIsolation()).thenReturn(BusinessResourceAuthorization.ReadIsolation.READ_COMMITTED);
        when(connection.getTransactionIsolation()).thenReturn(Connection.TRANSACTION_READ_COMMITTED);
        assertThatThrownBy(()->process(writer->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES)))).isInstanceOf(SecurityException.class);
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void readOnlyPhysicalTransactionsCannotWriteEvenWhenTheHandlerAllows() throws Exception {
        when(connection.isReadOnly()).thenReturn(true);
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class));
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void excessBytesCannotEnterStorage() {
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(Arrays.copyOf(BYTES,BYTES.length+1)))).isInstanceOf(SecurityException.class));
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void impersonationCannotBorrowTheSameInstallationIdentity() {
        MetaContext.setSessionContext(null,null,"tenant",null,null,"active",1,true,99L,"test");
        assertThatThrownBy(()->process(writer->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES)))).isInstanceOf(SecurityException.class);
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void callerSuppliedFileIdentitiesCannotEnterStorage() {
        var changed=new HashMap<>(values());changed.put("original","foreign-file");
        process(writer->assertThatThrownBy(()->writer.store(original("control"),changed,new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class));
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());verify(records,never()).create(anyString(),anyMap());
    }
    @Test void declaredOutputCountBoundsAllWritesInThisInvocation() {
        process(writer->{
            writer.store(original("control"),values(),new ByteArrayInputStream(BYTES));
            writer.store(original("images"),values(),new ByteArrayInputStream(BYTES));
            assertThatThrownBy(()->writer.store(original("extra"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class);
        });
        assertThat(holder.isRollbackOnly()).isTrue();assertThat(saved).hasSize(2);
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);
        for(var file:saved)assertThat(Path.of(file.getLocalPath())).doesNotExist();
    }
    @Test void foreignCreatedRecordWitnessCannotRetainTheFreshFile() throws Exception {
        doAnswer(call->{
            var row=new LinkedHashMap<String,Object>((Map<String,Object>)call.getArgument(1));
            String pid="01M5Z215Q89MM18DCZ9PD8FT49";
            row.putAll(Map.of("pid",pid,"id",100L,"tenant_id",1L,"created_by",99L,"row_version",1L));
            when(records.getById("artifacts",pid)).thenReturn(row);return row;
        }).when(records).create(eq("artifacts"),anyMap());
        process(writer->assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class));
        assertThat(saved).hasSize(1);assertThat(linked).isEmpty();assertThat(holder.isRollbackOnly()).isTrue();
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);assertThat(Path.of(saved.getFirst().getLocalPath())).doesNotExist();
    }
    @Test void duplicateOutputKeyMarksTheWholeInvocationForRollback() {
        process(writer->{
            writer.store(original("control"),values(),new ByteArrayInputStream(BYTES));
            assertThatThrownBy(()->writer.store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class);
        });
        assertThat(holder.isRollbackOnly()).isTrue();assertThat(saved).hasSize(1);
        complete(TransactionSynchronization.STATUS_ROLLED_BACK);assertThat(Path.of(saved.getFirst().getLocalPath())).doesNotExist();
    }
    @Test void absentWrongAndQueryPoliciesCannotExposeWriter() {
        process(false,null,writer->assertThat(writer).isNull());
        assertThatThrownBy(()->process(false,"other.v1",writer->fail("not admitted"))).isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->process(true,contract.id(),writer->fail("query cannot write"))).isInstanceOf(SecurityException.class);
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
    @Test void retainedCapabilityAndForeignFileLinksAreDenied() {
        InstalledOriginalWriter[] retained={null};process(writer->retained[0]=writer);
        assertThatThrownBy(()->retained[0].store(original("control"),values(),new ByteArrayInputStream(BYTES))).isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->files.linkInstalledOriginal("foreign","artifacts",ROOT,"original")).isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->files.persistInstalledOriginal(new org.springframework.mock.web.MockMultipartFile("file","output.json","application/json",BYTES))).isInstanceOf(SecurityException.class);
        verify(storage,never()).upload(anyString(),any(),anyLong(),anyString());
    }
}
