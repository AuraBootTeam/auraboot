package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.file.entity.FileEntity;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.plugin.extension.*;
import com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter;
import java.io.*;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.jdbc.datasource.ConnectionHolder;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.multipart.MultipartFile;

/** Host-created file and record witnesses; no caller-selected existing file can enter this frame. */
public final class InstalledOriginalWriterScope implements InstalledOriginalWriter, AutoCloseable {
    private static final ThreadLocal<Frame> CURRENT=new ThreadLocal<>();
    private static final int PREFIX_BYTES=65536;
    private final InstalledIntegrationExecution.FileReadProof proof;
    private final InstalledIntegrationExecution.WriteProof write;
    private final Contract contract;
    private final FileService files;
    private final DataAccessor records;
    private final Set<String> keys=new HashSet<>();
    private int outputCount;
    private boolean active=true;
    private static final class Frame {
        final InstalledOriginalWriterScope owner;final Original original;final List<Map<String,Object>> values;
        MultipartFile upload;FileEntity stored;String createdPid;StorageInput storageInput;Map<String,Object> root;
        Frame(InstalledOriginalWriterScope owner,Original original,List<Map<String,Object>> values) {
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
        for(var values:frame.values)
            if(!proof.handler().authorizeInstalledOriginalWrite(new CommandHandlerExtension.InstalledOriginalWriteAuthorizationContext(
                    context,write.binding(),frame.original,values)))throw denied();
        proof.verify();write.verify();
    }
    @Override public Stored store(Original original,Map<String,Object> values,InputStream input) {
        return storeShared(original,Collections.singletonList(values),input).getFirst();
    }
    @Override public List<Stored> storeShared(Original original,List<Map<String,Object>> values,InputStream input) {
        Frame previous=CURRENT.get();
        try(input) {
            if(input==null)throw denied();
            if(CURRENT.get()!=null || original==null || values==null || values.isEmpty() || values.size()>16
                    || original.sizeBytes()>contract.maxBytes() || outputCount+values.size()>contract.maxOutputs()
                    || !keys.add(original.key()))throw denied();
            var checked=new ArrayList<Map<String,Object>>();
            for(var attributes:values) {
                if(checked.size()>=16 || outputCount+checked.size()>=contract.maxOutputs())throw denied();
                if(attributes==null || !attributes.keySet().equals(contract.valueFields()))throw denied();
                for(Object value:attributes.values())if(!(value instanceof String text && text.length()<=4096
                        || value instanceof Long || value instanceof Integer || value instanceof Boolean))throw denied();
                checked.add(Map.copyOf(attributes));
            }
            if(checked.isEmpty() || new HashSet<>(checked).size()!=checked.size())throw denied();
            outputCount+=checked.size();
            var frame=new Frame(this,original,List.copyOf(checked));CURRENT.set(frame);frame.verify();
            // Only a bounded in-memory prefix exists before the durable storage reservation.
            byte[] prefix=new byte[(int)Math.min(PREFIX_BYTES,original.sizeBytes())];int offset=0;
            while(offset<prefix.length) {
                frame.verify();int count=input.read(prefix,offset,prefix.length-offset);frame.verify();
                if(count==-1)throw denied();
                if(count<=0 || count>prefix.length-offset)throw new IOException("Original stream made invalid progress");
                offset+=count;
            }
            if(original.sizeBytes()<=PREFIX_BYTES) {
                frame.verify();int extra=input.read();frame.verify();
                if(extra!=-1 || !("sha256:"+HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(prefix))).equals(original.sha256()))throw denied();
            }
            frame.refresh();frame.upload=new StreamingOriginal(prefix,input,original,frame);
            frame.stored=files.persistInstalledOriginal(frame.upload);
            if(frame.stored==null || frame.stored.getId()==null || !Objects.equals(frame.stored.getTenantId(),write.binding().tenantId())
                    || !Objects.equals(frame.stored.getCreatedBy(),0L) || !Boolean.TRUE.equals(frame.stored.getRetentionLocked())
                    || !Objects.equals(frame.stored.getFileSize(),original.sizeBytes()) || !"success".equals(frame.stored.getStatus())
                    || frame.stored.getPid()==null || !frame.stored.getPid().matches("[0-7][0-9A-HJKMNP-TV-Z]{25}"))throw denied();
            var result=new ArrayList<Stored>();
            for(var valuesForRecord:frame.values) {
                frame.refresh();var attributes=new LinkedHashMap<>(valuesForRecord);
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
                frame.refresh();result.add(new Stored(pid,frame.stored.getPid(),original.sha256(),original.sizeBytes()));
            }
            return List.copyOf(result);
        } catch(IOException failed) {rollback();throw new UncheckedIOException(failed);}
        catch(java.security.NoSuchAlgorithmException impossible){rollback();throw new IllegalStateException(impossible);}
        catch(RuntimeException | Error failed){rollback();throw failed;}
        finally {
            if(previous==null)CURRENT.remove();else CURRENT.set(previous);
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
    /** Only FileService may persist the exact host-created MultipartFile in the current frame. */
    public static void verifyStorage(MultipartFile file) {
        Frame frame=CURRENT.get();if(frame==null || frame.upload!=file || frame.stored!=null)throw denied();frame.verify();
    }
    /** Storage providers must consume the exact validated bytes, rather than return an early success. */
    public static InputStream openStorage(MultipartFile file) throws IOException {
        verifyStorage(file);Frame frame=CURRENT.get();
        if(frame.storageInput!=null)throw denied();
        if(!(file instanceof StreamingOriginal original))throw denied();
        frame.storageInput=new StorageInput(original.body(),frame);return frame.storageInput;
    }
    public static void verifyStoredBytes(MultipartFile file) throws IOException {
        verifyStorage(file);Frame frame=CURRENT.get();var consumed=frame.storageInput;
        if(consumed==null || consumed.count!=frame.original.sizeBytes())throw denied();
        // A provider may read exactly its advertised length. Probe the original EOF before publishing metadata.
        if(!consumed.eof && consumed.read()!=-1)throw denied();
        if(!("sha256:"+HexFormat.of().formatHex(consumed.digest.digest())).equals(frame.original.sha256()))throw denied();
    }
    private static final class StorageInput extends FilterInputStream {
        final Frame frame;final MessageDigest digest;long count;boolean eof,closed;
        StorageInput(InputStream input,Frame frame){super(input);this.frame=frame;
            try{digest=MessageDigest.getInstance("SHA-256");}catch(java.security.NoSuchAlgorithmException impossible){throw new IllegalStateException(impossible);}}
        private void verifyOpen(){frame.verify();if(closed)throw denied();}
        @Override public int read()throws IOException {
            verifyOpen();int value=in.read();frame.verify();
            if(value==-1)eof=true;else{if(++count>frame.original.sizeBytes())throw denied();digest.update((byte)value);}return value;
        }
        @Override public int read(byte[] bytes,int offset,int length)throws IOException {
            Objects.checkFromIndexSize(offset,length,bytes.length);verifyOpen();if(length==0)return 0;
            int requested=Math.min(length,PREFIX_BYTES);int size=in.read(bytes,offset,requested);frame.verify();
            if(size==-1)eof=true;
            else {
                if(size<=0 || size>requested)throw new IOException("Original stream made invalid progress");
                count+=size;if(count>frame.original.sizeBytes())throw denied();digest.update(bytes,offset,size);
            }
            return size;
        }
        @Override public long skip(long count){throw new UnsupportedOperationException("Original bytes must be consumed");}
        @Override public boolean markSupported(){return false;}
        @Override public void reset(){throw new UnsupportedOperationException("Original streams cannot rewind");}
        // The outer writer owns and closes the source exactly once, including all provider failure paths.
        @Override public void close(){closed=true;}
    }
    /** Only the current host-created record may receive the current host-created file. */
    public static FileEntity verifyRelation(String file,String model,String pid,String field) {
        Frame frame=CURRENT.get();if(frame==null || frame.stored==null || frame.createdPid==null
                || !frame.stored.getPid().equals(file) || !frame.owner.contract.model().equals(model)
                || !frame.createdPid.equals(pid) || !frame.owner.contract.fileField().equals(field))throw denied();
        frame.verify();return frame.stored;
    }
    private void rollback(){proof.rollbackOriginalTransaction();}
    @Override public void close(){active=false;proof.close();}
    private static SecurityException denied(){return new SecurityException("Current installed original write purpose required");}
    /** Header inspection sees only the bounded prefix; only openStorage can reach the single source body. */
    private record StreamingOriginal(byte[] prefix,InputStream source,Original original,Frame frame) implements MultipartFile {
        public String getName(){return "file";}public String getOriginalFilename(){return original.filename();}
        public String getContentType(){return original.mediaType();}public boolean isEmpty(){return false;}
        public long getSize(){return original.sizeBytes();}
        public byte[] getBytes(){throw new UnsupportedOperationException("Originals must remain streaming");}
        public InputStream getInputStream() {
            frame.verify();return new FilterInputStream(new ByteArrayInputStream(prefix)) {
                @Override public int read() throws IOException {frame.verify();return super.read();}
                @Override public int read(byte[] bytes,int offset,int length)throws IOException{frame.verify();return super.read(bytes,offset,length);}
            };
        }
        private InputStream body() {
            frame.verify();return new InputStream() {
                int offset;
                @Override public int read() throws IOException {return offset<prefix.length?prefix[offset++]&255:source.read();}
                @Override public int read(byte[] bytes,int start,int length)throws IOException {
                    Objects.checkFromIndexSize(start,length,bytes.length);if(length==0)return 0;
                    if(offset>=prefix.length)return source.read(bytes,start,length);
                    int count=Math.min(length,prefix.length-offset);System.arraycopy(prefix,offset,bytes,start,count);offset+=count;return count;
                }
            };
        }
        public void transferTo(File target){throw new UnsupportedOperationException("Only the host storage provider owns original paths");}
    }
}
