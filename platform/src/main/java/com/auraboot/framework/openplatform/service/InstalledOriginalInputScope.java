package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding;
import com.auraboot.framework.plugin.extension.integration.InstalledOriginalInput;
import com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Semaphore;

/** Single-request staging. A partial, foreign or changed stream never becomes a process input. */
final class InstalledOriginalInputScope implements AutoCloseable {
    private static final Semaphore SLOTS=new Semaphore(2);
    private static final ThreadLocal<InstalledOriginalInputScope> CURRENT=new ThreadLocal<>();
    private final Thread thread=Thread.currentThread();
    private final InstalledIntegrationBinding binding;
    private final String contractId,rootPid;
    private final Path directory;
    private final Map<String,InstalledOriginalWriter.Original> descriptors;
    private final Set<InputStream> streams=new HashSet<>();
    private boolean closed;

    static List<InstalledOriginalWriter.Original> descriptors(Map<String,Object> payload,InstalledOriginalInput.Contract contract) {
        if(!(payload.get("originals") instanceof List<?> list) || list.size()!=contract.maximumBytes().size())throw denied();
        var originals=new ArrayList<InstalledOriginalWriter.Original>();
        var seen=new HashSet<String>();
        long total=0;
        for(var value:list) {
            if(!(value instanceof Map<?,?> map) || !map.keySet().equals(Set.of("key","filename","mediaType","sizeBytes","sha256"))
                    || !(map.get("key") instanceof String key) || !(map.get("filename") instanceof String filename)
                    || !(map.get("mediaType") instanceof String media) || !(map.get("sha256") instanceof String digest)
                    || !(map.get("sizeBytes") instanceof Integer || map.get("sizeBytes") instanceof Long)
                    || !contract.maximumBytes().containsKey(key) || !seen.add(key))throw denied();
            long size=((Number)map.get("sizeBytes")).longValue();
            if(size<1 || size>contract.maximumBytes().get(key) || (total+=size)>(2L<<30))throw denied();
            try {originals.add(new InstalledOriginalWriter.Original(key,filename,media,size,digest));}
            catch(IllegalArgumentException invalid){throw denied();}
        }
        return List.copyOf(originals);
    }

    static InstalledOriginalInputScope stage(InstalledIntegrationBinding binding,String contractId,String rootPid,
            List<InstalledOriginalWriter.Original> originals,InputStream body) {
        if(CURRENT.get()!=null || !SLOTS.tryAcquire())throw denied();
        Path directory=null;
        try {
            directory=Files.createTempDirectory("installed-original-input-",PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
            for(var original:originals)stageOne(directory,body,original);
            if(body.read()!=-1)throw denied();
            var scope=new InstalledOriginalInputScope(binding,contractId,rootPid,directory,originals);
            CURRENT.set(scope);
            return scope;
        } catch(IOException | RuntimeException | Error failure) {
            try {discard(directory,originals);}
            catch(IOException cleanup){failure.addSuppressed(cleanup);}
            finally {SLOTS.release();}
            if(failure instanceof RuntimeException runtime)throw runtime;
            if(failure instanceof Error fatal)throw fatal;
            throw new UncheckedIOException("Installed original submission failed",(IOException)failure);
        }
    }

    private static void stageOne(Path directory,InputStream body,InstalledOriginalWriter.Original original) throws IOException {
        MessageDigest hash;
        try {hash=MessageDigest.getInstance("SHA-256");}
        catch(java.security.NoSuchAlgorithmException impossible){throw new IllegalStateException(impossible);}
        byte[] buffer=new byte[65536];
        long remaining=original.sizeBytes();
        try(var sink=Files.newOutputStream(directory.resolve(original.key()),StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE)) {
            while(remaining>0) {
                int count=body.read(buffer,0,(int)Math.min(buffer.length,remaining));
                if(count<1 || count>remaining)throw denied();
                hash.update(buffer,0,count);sink.write(buffer,0,count);remaining-=count;
            }
        }
        if(!original.sha256().equals("sha256:"+HexFormat.of().formatHex(hash.digest())))throw denied();
    }

    private InstalledOriginalInputScope(InstalledIntegrationBinding binding,String contractId,String rootPid,
            Path directory,List<InstalledOriginalWriter.Original> originals) {
        this.binding=binding;this.contractId=contractId;this.rootPid=rootPid;this.directory=directory;
        var values=new java.util.HashMap<String,InstalledOriginalWriter.Original>();
        originals.forEach(original->values.put(original.key(),original));
        descriptors=Map.copyOf(values);
    }

    static void install(Map<String,Object> settings) {
        settings.remove(InstalledOriginalInput.SETTINGS_KEY);
        var scope=CURRENT.get();
        Object declared=settings.get("installedOriginalInputContract");
        if(scope==null && declared==null)return;
        if(scope==null || !scope.contractId.equals(declared)
                || !(settings.get(InstalledOriginalWriter.SETTINGS_KEY) instanceof InstalledOriginalWriter))throw denied();
        scope.verify();
        settings.put(InstalledOriginalInput.SETTINGS_KEY,new InstalledOriginalInput() {
            @Override public InstalledOriginalWriter.Original describe(String key){return scope.descriptor(key);}
            @Override public InputStream open(String key){return scope.open(key);}
        });
    }
    private InstalledOriginalWriter.Original descriptor(String key) {
        verify();
        var original=descriptors.get(key);
        if(original==null)throw denied();
        return original;
    }
    private InputStream open(String key) {
        descriptor(key);
        if(streams.size()>=8)throw denied();
        try {
            var stream=new FilterInputStream(Files.newInputStream(directory.resolve(key),java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                @Override public int read() throws IOException {verify();return super.read();}
                @Override public int read(byte[] data,int offset,int length) throws IOException {verify();return super.read(data,offset,length);}
                @Override public long skip(long count) throws IOException {verify();return super.skip(count);}
                @Override public int available() throws IOException {verify();return super.available();}
                @Override public void close() throws IOException {
                    if(Thread.currentThread()!=thread)throw denied();
                    try{super.close();}finally{streams.remove(this);}
                }
            };
            streams.add(stream);return stream;
        } catch(IOException failure){throw new UncheckedIOException(failure);}
    }
    private void verify() {
        if(closed || CURRENT.get()!=this || Thread.currentThread()!=thread)throw denied();
        InstalledIntegrationExecution.verifyOriginalInput(binding,rootPid);
    }

    @Override public void close() {
        if(closed || CURRENT.get()!=this || Thread.currentThread()!=thread)throw denied();
        closed=true;CURRENT.remove();
        IOException failure=null;
        try {
            for(var stream:List.copyOf(streams))try{stream.close();}
            catch(IOException close){if(failure==null)failure=close;else failure.addSuppressed(close);}
            try{discard(directory,descriptors.values());}
            catch(IOException cleanup){if(failure==null)failure=cleanup;else failure.addSuppressed(cleanup);}
            if(failure!=null)throw new UncheckedIOException(failure);
        } finally {SLOTS.release();}
    }
    private static void discard(Path path,Iterable<InstalledOriginalWriter.Original> originals) throws IOException {
        if(path==null)return;
        IOException failure=null;
        for(var original:originals)try{Files.deleteIfExists(path.resolve(original.key()));}
        catch(IOException cleanup){if(failure==null)failure=cleanup;else failure.addSuppressed(cleanup);}
        try{Files.delete(path);}
        catch(IOException cleanup){if(failure==null)failure=cleanup;else failure.addSuppressed(cleanup);}
        if(failure!=null)throw failure;
    }
    private static SecurityException denied(){return new SecurityException("Installed original submission denied");}
}
