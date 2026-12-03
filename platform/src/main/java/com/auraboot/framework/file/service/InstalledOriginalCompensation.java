package com.auraboot.framework.file.service;

import com.auraboot.framework.file.dao.mapper.FileMapper;
import com.auraboot.framework.file.entity.FileEntity;
import com.auraboot.framework.infrastructure.storage.StorageProvider;
import com.auraboot.framework.openplatform.service.InstalledOriginalWriterScope;
import java.util.Objects;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

/** Host-owned reservation and completion hooks. This component never schedules recovery. */
@Service
public class InstalledOriginalCompensation {
    private final FileMapper files;
    private final InstalledOriginalCompensationState state;
    private final StorageProvider storage;
    public InstalledOriginalCompensation(FileMapper files, InstalledOriginalCompensationState state, StorageProvider storage) {
        this.files=files;this.state=state;this.storage=storage;
    }
    public record Ownership(long tenantId,String installationPid,String rootModel,String rootPid,
            String contractId,String outputKey,String sha256,long sizeBytes) {
        public Ownership {
            if(tenantId<=0 || installationPid==null || installationPid.isBlank() || installationPid.length()>100
                    || rootModel==null || !rootModel.matches("[a-z][a-z0-9_]{1,99}")
                    || rootPid==null || rootPid.isBlank() || rootPid.length()>100
                    || contractId==null || !contractId.matches("[a-z][a-z0-9.-]{1,99}\\.v[1-9][0-9]*")
                    || outputKey==null || !outputKey.matches("[a-z][a-z0-9-]{0,63}")
                    || sha256==null || !sha256.matches("sha256:[a-f0-9]{64}") || sizeBytes<1 || sizeBytes>(1L<<30))
                throw new SecurityException("Exact generated-original ownership required");
        }
    }
    public record OwnerTransaction(String xid,String cluster,String databaseOid) {
        public OwnerTransaction {
            for(String value:new String[]{xid,cluster,databaseOid})
                if(value==null || !value.matches("[1-9][0-9]{0,19}"))throw new SecurityException("Physical original transaction required");
        }
    }
    public record Ticket(Ownership ownership,OwnerTransaction owner,String filePid,String storageType,String namespace) {
        public Ticket {
            if(ownership==null || owner==null || filePid==null || !filePid.matches("[0-7][0-9A-HJKMNP-TV-Z]{25}")
                    || storageType==null || !storageType.matches("[a-z]{1,24}")
                    || namespace==null || !namespace.matches("[a-f0-9]{64}"))throw new SecurityException("Durable original reservation required");
        }
        public String key(){return "installed-original-"+filePid;}
    }
    public record Relation(String model,String recordPid,String field) {
        public Relation {
            if(model==null || !model.matches("[a-z][a-z0-9_]{1,99}") || field==null || !field.matches("[a-z][a-z0-9_]{1,99}")
                    || recordPid==null || !recordPid.matches("[0-7][0-9A-HJKMNP-TV-Z]{25}"))throw new SecurityException("Exact fresh original relation required");
        }
    }
    public interface QualifiedStorage {
        boolean matches(Ticket ticket);
        void reclaim(Ticket ticket);
    }
    private Ticket current(FileEntity file) {
        var purpose=InstalledOriginalWriterScope.storageOwnership();
        var transaction=state.currentOwner();
        String connection=state.currentConnectionIdentity();
        if(connection==null || !connection.startsWith(transaction.xid()+":"+transaction.cluster()+":"+transaction.databaseOid()+":")
                || !connection.equals(files.currentOriginalStorageConnectionIdentity())
                || !transaction.xid().equals(files.currentPhysicalTransactionIdentity())
                || !Objects.equals(file.getTenantId(),purpose.tenantId()) || !Objects.equals(file.getCreatedBy(),0L)
                || !Boolean.TRUE.equals(file.getRetentionLocked()) || !Objects.equals(file.getFileSize(),purpose.sizeBytes())
                || file.getStorageType()!=storage.type())throw new SecurityException("Original reservation identity changed");
        String namespace=storage.compensationNamespaceIdentity().orElseThrow(()->new SecurityException("Original storage namespace is not qualified"));
        var ticket=new Ticket(purpose,transaction,file.getPid(),storage.type().getCode(),namespace);
        if(!ticket.key().equals(file.getFileName()))throw new SecurityException("Original storage key is not privately allocated");
        return ticket;
    }
    public Ticket reserve(MultipartFile input,FileEntity file) {
        InstalledOriginalWriterScope.verifyStorage(input);
        Ticket ticket=current(file);
        if(storage.exists(ticket.key()))throw new SecurityException("Original storage key already exists without this reservation");
        state.reserve(ticket);InstalledOriginalWriterScope.verifyStorage(input);return ticket;
    }
    public void attach(FileEntity file,String model,String recordPid,String field) {
        if(InstalledOriginalWriterScope.verifyRelation(file.getPid(),model,recordPid,field)!=file)
            throw new SecurityException("Original relation witness changed");
        state.attach(current(file),new Relation(model,recordPid,field));
    }
    public InstalledOriginalCompensationState.Outcome reconcile(Ticket ticket) {
        return state.reconcile(ticket,new QualifiedStorage() {
            public boolean matches(Ticket current) {
                return storage.type().getCode().equals(current.storageType())
                        && storage.compensationNamespaceIdentity().filter(current.namespace()::equals).isPresent();
            }
            public void reclaim(Ticket current) {
                if(!matches(current))throw new SecurityException("Original storage namespace changed");
                storage.deleteCompensatedOriginal(current.key(),current.namespace());
                if(!matches(current))throw new SecurityException("Original storage namespace changed during cleanup");
                if(storage.exists(current.key()))throw new IllegalStateException("Original cleanup did not remove its owned key");
            }
        });
    }
    public record Batch(java.util.List<InstalledOriginalCompensationState.Outcome> outcomes,String nextCursor) { }
    /** Internal bounded entry for the authorized external maintenance adapter, not a scheduler. */
    public Batch reconcilePending(String afterFilePid,int limit) {
        var selected=state.pending(afterFilePid,limit);
        var outcomes=selected.stream().map(this::reconcile).toList();
        return new Batch(outcomes,selected.size()==limit?selected.getLast().filePid():null);
    }
}
