package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.plugin.extension.FileAccessor;
import com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer;
import java.io.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.*;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.ArgumentMatchers.*;

/** Hermetic scope/stream/transaction-settlement contracts; not installed HTTP or physical PG proof. */
class InstalledOriginalOutputTest {
    static final String ID="test.source-original.v1";
    final InstalledFileReadAccessorTest fixture=new InstalledFileReadAccessorTest();
    final InstalledOriginalTransfer.Contract contract=new InstalledOriginalTransfer.Contract(ID,
            Map.of("revision",InstalledOriginalTransfer.SelectorType.PUBLIC_PID,"binding",InstalledOriginalTransfer.SelectorType.NAME),1L<<30);
    final Map<String,String> selectors=Map.of("revision",InstalledFileReadAccessorTest.RECORD,"binding","core");
    final ByteArrayOutputStream response=new ByteArrayOutputStream();
    final AtomicBoolean sourceClosed=new AtomicBoolean();
    byte[] bytes;
    @BeforeEach void setup() throws Exception {
        fixture.initialize();fixture.allow();
        fixture.config=fixture.config.replace("\"installedFileReadAuthorization\":true,",
                "\"installedFileReadAuthorization\":true,\"installedOriginalResultContract\":\""+ID+"\",");
        bytes=new byte[3*65536+17];new Random(812).nextBytes(bytes);
        metadata(bytes.length);
        when(fixture.delegate.open(InstalledFileReadAccessorTest.FILE)).thenAnswer(call->new ByteArrayInputStream(bytes) {
            @Override public void close(){sourceClosed.set(true);}
        });
    }
    @AfterEach void clear(){fixture.clear();}
    void metadata(long size) {
        when(fixture.delegate.describe(InstalledFileReadAccessorTest.FILE)).thenReturn(new FileAccessor.FileMetadata(
                InstalledFileReadAccessorTest.FILE,"source.tar.gz",size,"application/gzip","9","success"));
    }
    InstalledOriginalTransfer.Original original(long size,String digest) {
        return new InstalledOriginalTransfer.Original(InstalledFileReadAccessorTest.RECORD,
                InstalledFileReadAccessorTest.FILE,digest,size,"source.tar.gz","application/gzip");
    }
    String digest(){try{return "sha256:"+HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));}
        catch(java.security.NoSuchAlgorithmException impossible){throw new AssertionError(impossible);}}
    InstalledOriginalOutput open() {
        return InstalledOriginalOutput.open(fixture.binding,contract,InstalledFileReadAccessorTest.RECORD,selectors,
                original->response);
    }
    void write(InstalledOriginalTransfer.Original original) {
        fixture.process(true,files->{InstalledOriginalOutput.install(fixture.settings);
            InstalledOriginalTransfer.from(fixture.settings).write(original);});
    }
    void committed() {
        for(var callback:TransactionSynchronizationManager.getSynchronizations())callback.afterCommit();
        for(var callback:TransactionSynchronizationManager.getSynchronizations())callback.afterCompletion(TransactionSynchronization.STATUS_COMMITTED);
    }
    @Test void exactBytesWithholdOnlyBoundedTailUntilAllCommandChecksAndTransactionCommit() {
        try(var output=open()) {
            write(original(bytes.length,digest()));
            assertThat(sourceClosed).isTrue();
            assertThat(response.size()).isBetween(bytes.length-65536,bytes.length-1);
            output.commit(InstalledFileReadAccessorTest.RECORD);
        }
        assertThat(response.size()).isLessThan(bytes.length);
        committed();assertThat(response.toByteArray()).isEqualTo(bytes);
    }
    @Test void laterCommandRejectionOrTransactionRollbackNeverReleasesTheFinalBlock() {
        try(var output=open()){write(original(bytes.length,digest()));}
        committed();assertThat(response.size()).isLessThan(bytes.length);
        response.reset();
        try(var output=open()){write(original(bytes.length,digest()));output.commit(InstalledFileReadAccessorTest.RECORD);}
        for(var callback:TransactionSynchronizationManager.getSynchronizations())callback.afterCompletion(TransactionSynchronization.STATUS_ROLLED_BACK);
        assertThat(response.size()).isLessThan(bytes.length);
    }
    @Test void wrongCurrentRootCannotArmTheResponse() {
        try(var output=open()) {
            write(original(bytes.length,digest()));
            assertThatThrownBy(()->output.commit(InstalledFileReadAccessorTest.OTHER)).isInstanceOf(SecurityException.class);
        }
        committed();assertThat(response.size()).isLessThan(bytes.length);
    }
    @Test void digestMismatchAndTruncationAndTrailingBytesCloseSourceAndRemainIncomplete() {
        for(int variation=0;variation<3;variation++) {
            response.reset();sourceClosed.set(false);
            long size=bytes.length+(variation==1?1:variation==2?-1:0);metadata(size);
            String sha=variation==0?"sha256:"+"0".repeat(64):digest();
            try(var output=open()) {
                assertThatThrownBy(()->write(original(size,sha))).isInstanceOf(UncheckedIOException.class);
            }
            assertThat(sourceClosed).isTrue();assertThat(response.size()).isLessThan((int)size);
        }
    }
    @Test void metadataMismatchDeniesBeforeResponseOrFileOpen() {
        try(var output=open()) {
            assertThatThrownBy(()->write(original(bytes.length-1,digest()))).isInstanceOf(SecurityException.class);
        }
        assertThat(response.size()).isZero();verify(fixture.delegate,never()).open(anyString());
    }
    @Test void outputFailureClosesSourceAndNeverArmsATail() {
        try(var output=InstalledOriginalOutput.open(fixture.binding,contract,InstalledFileReadAccessorTest.RECORD,selectors,
                original->new OutputStream(){@Override public void write(int value)throws IOException{throw new IOException("owned client abort");}})) {
            assertThatThrownBy(()->write(original(bytes.length,digest()))).isInstanceOf(UncheckedIOException.class);
            assertThatThrownBy(()->output.commit(InstalledFileReadAccessorTest.RECORD)).isInstanceOf(SecurityException.class);
        }
        assertThat(sourceClosed).isTrue();
    }
    @Test void permissionPurposeExpiryDuringCopyStopsBeforeACompleteResponse() {
        var allowed=new AtomicBoolean(true);
        when(fixture.handler.authorizeInstalledFileRead(any())).thenAnswer(call->allowed.get());
        when(fixture.delegate.open(InstalledFileReadAccessorTest.FILE)).thenAnswer(call->new ByteArrayInputStream(bytes){
            @Override public synchronized int read(byte[] target,int offset,int length){int n=super.read(target,offset,length);allowed.set(false);return n;}
            @Override public void close(){sourceClosed.set(true);}
        });
        try(var output=open()) {
            assertThatThrownBy(()->write(original(bytes.length,digest()))).isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        }
        assertThat(sourceClosed).isTrue();assertThat(response.size()).isLessThan(bytes.length);
    }
    @Test void capabilityCannotEscapeItsQueryOrThreadAndOnlyOneOriginalCanBeWritten() {
        var captured=new AtomicReference<InstalledOriginalTransfer>();
        try(var output=open()) {
            fixture.process(true,files->{
                InstalledOriginalOutput.install(fixture.settings);var transfer=InstalledOriginalTransfer.from(fixture.settings);captured.set(transfer);
                assertThat(transfer.request().selectors()).isEqualTo(selectors);
                var other=java.util.concurrent.CompletableFuture.runAsync(()->assertThatThrownBy(transfer::request).isInstanceOf(SecurityException.class));other.join();
                transfer.write(original(bytes.length,digest()));
                assertThatThrownBy(()->transfer.write(original(bytes.length,digest()))).isInstanceOf(SecurityException.class);
            });
            assertThatThrownBy(captured.get()::request).isInstanceOf(SecurityException.class);
            assertThatThrownBy(()->captured.get().write(original(bytes.length,digest()))).isInstanceOf(SecurityException.class);
        }
    }
    @Test void missingCurrentCommandOptInAndWriteInvocationCannotReceiveOutputCapability() {
        fixture.config=fixture.config.replace(",\"installedOriginalResultContract\":\""+ID+"\"","");
        try(var output=open()){assertThatThrownBy(()->write(original(bytes.length,digest()))).isInstanceOf(SecurityException.class);}
        fixture.config=fixture.config.replace("\"installedFileReadAuthorization\":true,",
                "\"installedFileReadAuthorization\":true,\"installedOriginalResultContract\":\""+ID+"\",");
        try(var output=open()){assertThatThrownBy(()->fixture.process(false,files->InstalledOriginalOutput.install(fixture.settings))).isInstanceOf(SecurityException.class);}
        assertThat(response.size()).isZero();
    }
    @Test void selectorKeysTypesAndFilenameCannotSmuggleArbitraryFileOrPath() {
        assertThatThrownBy(()->contract.validate(Map.of("revision",InstalledFileReadAccessorTest.RECORD,"filePid",InstalledFileReadAccessorTest.FILE)))
                .isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->contract.validate(Map.of("revision",InstalledFileReadAccessorTest.RECORD,"binding","../core")))
                .isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->new InstalledOriginalTransfer.Original(InstalledFileReadAccessorTest.RECORD,InstalledFileReadAccessorTest.FILE,
                digest(),bytes.length,"../source.tar.gz","application/gzip")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(()->contract.validate(Map.of("revision","42","binding","core"))).isInstanceOf(SecurityException.class);
    }
}
