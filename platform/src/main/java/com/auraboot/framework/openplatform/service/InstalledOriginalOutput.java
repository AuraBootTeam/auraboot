package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.plugin.extension.FileAccessor;
import com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding;
import com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.Map;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** One synchronous response; only its bounded final block survives handler scope until commit. */
public final class InstalledOriginalOutput implements AutoCloseable {
    public interface Sink { OutputStream start(InstalledOriginalTransfer.Original original) throws IOException; }
    private static final ThreadLocal<InstalledOriginalOutput> CURRENT = new ThreadLocal<>();
    private static final int BLOCK_BYTES = 65536;
    private final Thread owner = Thread.currentThread();
    private final InstalledIntegrationBinding binding;
    private final InstalledOriginalTransfer.Contract contract;
    private final InstalledOriginalTransfer.Request request;
    private final Sink sink;
    private boolean active = true, attempted, staged, armed, completed;
    private byte[] tail;
    private OutputStream output;

    static InstalledOriginalOutput open(InstalledIntegrationBinding binding, InstalledOriginalTransfer.Contract contract,
            String recordPid, Map<String,String> selectors, Sink sink) {
        if (CURRENT.get() != null || binding == null || contract == null || sink == null
                || recordPid == null || !recordPid.matches("[A-Za-z0-9_-]{1,100}")
                || !TransactionSynchronizationManager.isActualTransactionActive()
                || !TransactionSynchronizationManager.isSynchronizationActive()) throw denied();
        var value = new InstalledOriginalOutput(binding,contract,recordPid,contract.validate(selectors),sink);
        CURRENT.set(value);
        return value;
    }
    private InstalledOriginalOutput(InstalledIntegrationBinding binding, InstalledOriginalTransfer.Contract contract,
            String recordPid, Map<String,String> selectors, Sink sink) {
        this.binding = binding; this.contract = contract; this.sink = sink;
        this.request = new InstalledOriginalTransfer.Request(contract.id(),recordPid,selectors);
    }
    private void verify() {
        if (!active || Thread.currentThread() != owner || CURRENT.get() != this) throw denied();
        InstalledIntegrationExecution.verifyOriginalOutput(binding,contract.id());
    }
    public static void install(Map<String,Object> settings) {
        settings.remove(InstalledOriginalTransfer.SETTINGS_KEY);
        var current = CURRENT.get();
        if (current == null) return;
        current.verify();
        if (!(settings.get(FileAccessor.SETTINGS_KEY) instanceof InstalledFileReadAccessor files)) throw denied();
        files.verifyInvocation();
        settings.put(InstalledOriginalTransfer.SETTINGS_KEY,new InstalledOriginalTransfer() {
            @Override public Request request() { current.verify(); files.verifyInvocation(); return current.request; }
            @Override public void write(Original original) {
                current.verify(); files.verifyInvocation(); current.stage(files,original);
            }
        });
    }
    private void stage(FileAccessor files, InstalledOriginalTransfer.Original original) {
        verify();
        if (attempted || original == null || !request.recordPid().equals(original.recordPid())
                || original.sizeBytes() > contract.maxBytes()) throw denied();
        attempted = true;
        var metadata = files.describe(original.filePid());
        if (metadata == null || !original.filePid().equals(metadata.fileId())
                || original.sizeBytes() != metadata.size()) throw denied();
        try (var input = files.open(original.filePid())) {
            output = sink.start(original);
            if (output == null) throw denied();
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] pending = new byte[BLOCK_BYTES], next = new byte[BLOCK_BYTES];
            int count = input.read(pending); long total = 0;
            if (count < 1) throw new IOException("Original is empty or unavailable");
            while (true) {
                digest.update(pending,0,count); total += count;
                if (total > original.sizeBytes()) throw new IOException("Original exceeds its exact length");
                int following = input.read(next);
                if (following == 0) throw new IOException("Original made no read progress");
                if (following == -1) {
                    if (total != original.sizeBytes()
                            || !original.sha256().equals("sha256:" + HexFormat.of().formatHex(digest.digest())))
                        throw new IOException("Original length or digest changed");
                    // Never emit a complete body before all later command/root/transaction checks.
                    tail = Arrays.copyOf(pending,count); staged = true; return;
                }
                if (total == original.sizeBytes()) throw new IOException("Original has trailing bytes");
                output.write(pending,0,count);
                byte[] swap = pending; pending = next; next = swap; count = following;
            }
        } catch (IOException failure) { throw new UncheckedIOException("Installed original transfer failed",failure); }
        catch (java.security.NoSuchAlgorithmException unavailable) { throw new IllegalStateException("SHA-256 unavailable",unavailable); }
    }
    void commit(String recordPid) {
        if (!active || Thread.currentThread() != owner || CURRENT.get() != this || armed || !staged
                || !request.recordPid().equals(recordPid) || tail == null
                || !TransactionSynchronizationManager.isActualTransactionActive()
                || !TransactionSynchronizationManager.isSynchronizationActive()) throw denied();
        armed = true;
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCommit() {
                if (Thread.currentThread() != owner || completed || !armed || tail == null) throw denied();
                try { output.write(tail); output.flush(); completed = true; }
                catch (IOException failure) { throw new UncheckedIOException("Installed original response failed",failure); }
                finally { discard(); }
            }
            @Override public void afterCompletion(int status) { discard(); }
        });
    }
    private void discard() { if (tail != null) { Arrays.fill(tail,(byte)0); tail = null; } output = null; }
    @Override public void close() {
        active = false;
        if (CURRENT.get() == this) CURRENT.remove();
        if (!armed) discard();
    }
    private static SecurityException denied() { return new SecurityException("Installed original response denied"); }
}
