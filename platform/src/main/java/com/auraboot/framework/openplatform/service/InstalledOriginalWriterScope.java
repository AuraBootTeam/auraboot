package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.file.entity.FileEntity;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.plugin.extension.*;
import com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter;
import java.io.*;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.jdbc.datasource.ConnectionHolder;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.multipart.MultipartFile;

/** Host-created file and record witnesses; no caller-selected existing file can enter this frame. */
public final class InstalledOriginalWriterScope implements InstalledOriginalWriter, AutoCloseable {
    private static final ThreadLocal<Frame> CURRENT=new ThreadLocal<>();
    private final InstalledIntegrationExecution.FileReadProof proof;
    private final InstalledIntegrationExecution.WriteProof write;
    private final Contract contract;
    private final FileService files;
    private final DataAccessor records;
    private final Set<String> keys=new HashSet<>();
    private boolean active=true;
    private static final class Frame {
        final InstalledOriginalWriterScope owner;final Original original;final Map<String,Object> values;
        MultipartFile upload;FileEntity stored;String createdPid;StorageInput storageInput;Map<String,Object> root;
        Frame(InstalledOriginalWriterScope owner,Original original,Map<String,Object> values) {
            this.owner=owner;this.original=original;this.values=values;
        }
        void verify() {owner.verify(this);}
        void refresh() {root=null;verify();}
    }
    InstalledOriginalWriterScope(InstalledIntegrationExecution.FileReadProof proof,
            InstalledIntegrationExecution.WriteProof write,Contract contract,FileService files,DataAccessor records) {
        this.proof=proof;this.write=write;this.contract=contract;this.files=files;this.records=records;
    }
    private void verify(Frame frame) {
        if(!active || CURRENT.get()!=frame || frame.owner!=this || MetaContext.isImpersonating())throw denied();
        proof.verify();write.verify();
        if(TransactionSynchronizationManager.isCurrentTransactionReadOnly())throw denied();
        for(Object resource:TransactionSynchronizationManager.getResourceMap().values()) {
            if(resource instanceof ConnectionHolder holder) {
                try {if(holder.isRollbackOnly() || holder.getConnection().isReadOnly())throw denied();}
                catch(java.sql.SQLException failed){throw new IllegalStateException("Cannot verify installed original write transaction",failed);}
            }
        }
        // Root facts share this physical repeatable-read frame. Refresh at every mutation boundary;
        // stream operations still recheck the live business purpose/lease without one SQL read per byte block.
        if(frame.root==null) {
            var root=records.getById(write.rootModel(),write.rootPid());
            if(root==null || !write.rootPid().equals(root.get("pid"))
                    || !Objects.equals(root.get("tenant_id"),write.binding().tenantId()) || Boolean.TRUE.equals(root.get("deleted_flag")))throw denied();
            frame.root=Collections.unmodifiableMap(new LinkedHashMap<>(root));
        }
        var context=new CommandHandlerExtension.TargetAuthorizationContext(write.command(),write.rootModel(),write.rootPid(),
                "update",write.binding().tenantId(),MetaContext.getCurrentUserPid(),frame.root,records);
        if(!proof.handler().authorizeInstalledOriginalWrite(new CommandHandlerExtension.InstalledOriginalWriteAuthorizationContext(
                context,write.binding(),frame.original,frame.values)))throw denied();
        proof.verify();write.verify();
    }
    @Override public Stored store(Original original,Map<String,Object> values,InputStream input) {
        if(input==null)throw denied();
        Path spool=null;
        try(input) {
            if(CURRENT.get()!=null || original==null || values==null || original.sizeBytes()>contract.maxBytes()
                    || !values.keySet().equals(contract.valueFields()) || keys.size()>=contract.maxOutputs()
                    || !keys.add(original.key()))throw denied();
            for(Object value:values.values())if(!(value instanceof String text && text.length()<=4096
                    || value instanceof Long || value instanceof Integer || value instanceof Boolean))throw denied();
            var frame=new Frame(this,original,Map.copyOf(values));CURRENT.set(frame);frame.verify();
            spool=Files.createTempFile("aura-installed-original-",".upload");
            var digest=MessageDigest.getInstance("SHA-256");long size=0;
            try(OutputStream output=Files.newOutputStream(spool)) {
                byte[] block=new byte[65536];int count;
                while(true) {
                    frame.verify();count=input.read(block);frame.verify();if(count==-1)break;
                    if(count==0)throw new IOException("Original stream made no progress");
                    size+=count;if(size>original.sizeBytes())throw denied();
                    digest.update(block,0,count);output.write(block,0,count);
                }
            }
            if(size!=original.sizeBytes() || !("sha256:"+HexFormat.of().formatHex(digest.digest())).equals(original.sha256()))throw denied();
            frame.refresh();frame.upload=new Spool(spool,original,frame);
            frame.stored=files.persistInstalledOriginal(frame.upload);
            if(frame.stored==null || frame.stored.getId()==null || !Objects.equals(frame.stored.getTenantId(),write.binding().tenantId())
                    || !Objects.equals(frame.stored.getCreatedBy(),0L) || !Boolean.TRUE.equals(frame.stored.getRetentionLocked())
                    || !Objects.equals(frame.stored.getFileSize(),original.sizeBytes()) || !"success".equals(frame.stored.getStatus())
                    || frame.stored.getPid()==null || !frame.stored.getPid().matches("[0-7][0-9A-HJKMNP-TV-Z]{25}"))throw denied();
            frame.refresh();var attributes=new LinkedHashMap<>(frame.values);
            attributes.put(contract.fileField(),frame.stored.getPid());attributes.put(contract.digestField(),original.sha256());attributes.put(contract.sizeField(),original.sizeBytes());
            var created=records.create(contract.model(),attributes);
            if(created==null || !(created.get("pid") instanceof String pid) || !pid.matches("[0-7][0-9A-HJKMNP-TV-Z]{25}"))throw denied();
            var current=records.getById(contract.model(),pid);
            if(current==null || !pid.equals(current.get("pid")) || !Objects.equals(current.get("tenant_id"),write.binding().tenantId())
                    || !Objects.equals(current.get("created_by"),0L) || !(current.get("id") instanceof Number)
                    || !(current.get("row_version") instanceof Number version) || version.longValue()<0
                    || Boolean.TRUE.equals(current.get("deleted_flag"))
                    || attributes.entrySet().stream().anyMatch(entry->!Objects.equals(current.get(entry.getKey()),entry.getValue())))throw denied();
            frame.createdPid=pid;frame.refresh();
            files.linkInstalledOriginal(frame.stored.getPid(),contract.model(),pid,contract.fileField());
            frame.refresh();return new Stored(pid,frame.stored.getPid(),original.sha256(),original.sizeBytes());
        } catch(IOException failed) {rollback();throw new UncheckedIOException(failed);}
        catch(java.security.NoSuchAlgorithmException impossible){rollback();throw new IllegalStateException(impossible);}
        catch(RuntimeException | Error failed){rollback();throw failed;}
        finally {
            CURRENT.remove();
            if(spool!=null)try{Files.deleteIfExists(spool);}catch(IOException failed){rollback();throw new UncheckedIOException("Cannot reclaim installed original spool",failed);}
        }
    }
    /** Server-owned journal metadata; available only inside the verified current writer frame. */
    public static com.auraboot.framework.file.service.InstalledOriginalCompensation.Ownership storageOwnership() {
        Frame frame=CURRENT.get();if(frame==null)throw denied();frame.verify();
        var owner=frame.owner;
        return new com.auraboot.framework.file.service.InstalledOriginalCompensation.Ownership(
                owner.write.binding().tenantId(),owner.write.binding().installationPid(),owner.write.rootModel(),owner.write.rootPid(),
                owner.contract.id(),frame.original.key(),frame.original.sha256(),frame.original.sizeBytes());
    }
    /** Only FileService may persist the exact host-staged MultipartFile in the current frame. */
    public static void verifyStorage(MultipartFile file) {
        Frame frame=CURRENT.get();if(frame==null || frame.upload!=file || frame.stored!=null)throw denied();frame.verify();
    }
    /** Storage providers must consume the exact validated bytes, rather than return an early success. */
    public static InputStream openStorage(MultipartFile file) throws IOException {
        verifyStorage(file);Frame frame=CURRENT.get();
        if(frame.storageInput!=null)throw denied();
        frame.storageInput=new StorageInput(file.getInputStream(),frame);return frame.storageInput;
    }
    public static void verifyStoredBytes(MultipartFile file) {
        verifyStorage(file);Frame frame=CURRENT.get();var consumed=frame.storageInput;
        if(consumed==null || consumed.count!=frame.original.sizeBytes()
                || !("sha256:"+HexFormat.of().formatHex(consumed.digest.digest())).equals(frame.original.sha256()))throw denied();
    }
    private static final class StorageInput extends FilterInputStream {
        final Frame frame;final MessageDigest digest;long count;
        StorageInput(InputStream input,Frame frame){super(input);this.frame=frame;
            try{digest=MessageDigest.getInstance("SHA-256");}catch(java.security.NoSuchAlgorithmException impossible){throw new IllegalStateException(impossible);}}
        @Override public int read()throws IOException {
            frame.verify();int value=in.read();frame.verify();if(value>=0){if(++count>frame.original.sizeBytes())throw denied();digest.update((byte)value);}return value;
        }
        @Override public int read(byte[] bytes,int offset,int length)throws IOException {
            frame.verify();int size=in.read(bytes,offset,length);frame.verify();
            if(size>0){count+=size;if(count>frame.original.sizeBytes())throw denied();digest.update(bytes,offset,size);}return size;
        }
    }
    /** Only the current host-created record may receive the current host-created file. */
    public static FileEntity verifyRelation(String file,String model,String pid,String field) {
        Frame frame=CURRENT.get();if(frame==null || frame.stored==null || frame.createdPid==null
                || !frame.stored.getPid().equals(file) || !frame.owner.contract.model().equals(model)
                || !frame.createdPid.equals(pid) || !frame.owner.contract.fileField().equals(field))throw denied();
        frame.verify();return frame.stored;
    }
    private void rollback(){
        TransactionSynchronizationManager.getResourceMap().values().forEach(resource->{if(resource instanceof ConnectionHolder holder)holder.setRollbackOnly();});
    }
    @Override public void close(){active=false;proof.close();}
    private static SecurityException denied(){return new SecurityException("Current installed original write purpose required");}
    private record Spool(Path path,Original original,Frame frame) implements MultipartFile {
        public String getName(){return "file";}public String getOriginalFilename(){return original.filename();}
        public String getContentType(){return original.mediaType();}public boolean isEmpty(){return false;}
        public long getSize(){return original.sizeBytes();}
        public byte[] getBytes(){throw new UnsupportedOperationException("Originals must remain streaming");}
        public InputStream getInputStream() throws IOException {
            frame.verify();return new FilterInputStream(Files.newInputStream(path)) {
                @Override public int read() throws IOException {frame.verify();return super.read();}
                @Override public int read(byte[] bytes,int offset,int length)throws IOException{frame.verify();return super.read(bytes,offset,length);}
            };
        }
        public void transferTo(File target){throw new UnsupportedOperationException("Only the host storage provider owns original paths");}
    }
}
