package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.file.entity.FileEntity;
import com.auraboot.framework.file.entity.FileRelationEntity;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension.InstalledFileReadAuthorizationContext;
import com.auraboot.framework.plugin.extension.FileAccessor;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import org.springframework.security.access.AccessDeniedException;

/** Retained originals only: current installed purpose and every live relation must authorize. */
final class InstalledFileReadAccessor implements FileAccessor {
    static final String OPT_IN = "installedFileReadAuthorization";
    private static final int MAX_RELATIONS = 256;
    private final InstalledIntegrationExecution.FileReadProof proof;
    private final FileService files;
    private final FileAccessor delegate;

    InstalledFileReadAccessor(InstalledIntegrationExecution.FileReadProof proof,
            FileService files, FileAccessor delegate) {
        this.proof = Objects.requireNonNull(proof);
        this.files = Objects.requireNonNull(files);
        this.delegate = Objects.requireNonNull(delegate);
    }

    void verifyInvocation() { proof.verify(); }

    private List<FileRelationEntity> authorize(String filePid) { return authorize(filePid,null); }

    private List<FileRelationEntity> authorize(String filePid, List<InstalledFileReadAuthorizationContext> purposes) {
        proof.verify();
        if (!publicPid(filePid)) throw denied();
        FileEntity file = files.getFileById(filePid);
        if (file == null || !filePid.equals(file.getPid()) || file.getId() == null
                || !Objects.equals(proof.binding().tenantId(), file.getTenantId())
                || !Boolean.FALSE.equals(file.getDeletedFlag())
                || !"success".equals(file.getStatus()) || !Boolean.TRUE.equals(file.getRetentionLocked())
                || file.getArtifactAuthorization() != null) throw denied();
        List<FileRelationEntity> relations = files.getFileRelations(filePid);
        if (relations == null || relations.isEmpty() || relations.size() > MAX_RELATIONS) throw denied();
        var seen = new HashSet<List<String>>();
        for (FileRelationEntity relation : relations) {
            if (relation == null || !Boolean.FALSE.equals(relation.getDeletedFlag())
                    || !Objects.equals(file.getTenantId(), relation.getTenantId())
                    || !String.valueOf(file.getId()).equals(relation.getFileId())
                    || !identifier(relation.getEntityType()) || !publicPid(relation.getEntityId())
                    || !identifier(relation.getFieldName())
                    || !seen.add(List.of(relation.getEntityType(), relation.getEntityId(), relation.getFieldName())))
                throw denied();
            String model = relation.getEntityType(), recordPid = relation.getEntityId(), field = relation.getFieldName();
            InstalledMachineAuthority.requireCompareField(model, field);
            // The authoritative accessor filters soft-deleted rows for models that enable it.
            // Hard-delete dynamic models have no marker column; an exposed marker must be false.
            var record = proof.records().getById(model, recordPid);
            if (record == null || !recordPid.equals(record.get("pid"))
                    || !Objects.equals(file.getTenantId(), record.get("tenant_id"))
                    || (record.containsKey("deleted_flag") && !Boolean.FALSE.equals(record.get("deleted_flag")))
                    || !filePid.equals(record.get(field)))
                throw denied();
            var request = new InstalledFileReadAuthorizationContext(proof.command(), proof.model(),
                    proof.payload(), proof.binding(), filePid, model, recordPid, field,
                    java.util.Collections.unmodifiableMap(new java.util.HashMap<>(record)), proof.records());
            if (!proof.handler().authorizeInstalledFileRead(request)) throw denied();
            proof.verify();
            if (purposes != null) purposes.add(request);
        }
        return List.copyOf(relations);
    }

    @Override public FileMetadata describe(String filePid) {
        authorize(filePid);
        var result = delegate.describe(filePid);
        proof.verify();
        if (result == null || !filePid.equals(result.fileId())) throw denied();
        return result;
    }

    @Override public boolean isLinkedTo(String filePid, String model, String recordPid, String field) {
        return authorize(filePid).stream().anyMatch(r -> Objects.equals(model, r.getEntityType())
                && Objects.equals(recordPid, r.getEntityId()) && Objects.equals(field, r.getFieldName()));
    }

    @Override public InputStream open(String filePid) {
        var purposes = new java.util.ArrayList<InstalledFileReadAuthorizationContext>();
        authorize(filePid,purposes);
        var currentPurposes = List.copyOf(purposes);
        InputStream input = delegate.open(filePid);
        if (input == null) throw denied();
        try { proof.track(input); }
        catch (RuntimeException expired) {
            try { input.close(); } catch (IOException | RuntimeException closeFailure) { expired.addSuppressed(closeFailure); }
            throw expired;
        }
        return new FilterInputStream(input) {
            private void verifyReadPurpose() {
                proof.verify();
                // Relation/record facts share this repeatable-read snapshot; business purposes
                // (including a lease clock) must remain valid for each operation on an open stream.
                for (var purpose : currentPurposes) {
                    if (!proof.handler().authorizeInstalledFileRead(purpose)) throw denied();
                    proof.verify();
                }
            }
            @Override public void close() throws IOException { proof.closeStream(in); }
            @Override public int read() throws IOException { verifyReadPurpose(); return in.read(); }
            @Override public int read(byte[] b, int off, int len) throws IOException { verifyReadPurpose(); return in.read(b, off, len); }
            @Override public long skip(long n) throws IOException { verifyReadPurpose(); return in.skip(n); }
            @Override public void skipNBytes(long n) throws IOException { verifyReadPurpose(); super.skipNBytes(n); }
            @Override public byte[] readAllBytes() throws IOException { verifyReadPurpose(); return super.readAllBytes(); }
            @Override public byte[] readNBytes(int n) throws IOException { verifyReadPurpose(); return super.readNBytes(n); }
            @Override public int readNBytes(byte[] b, int off, int len) throws IOException { verifyReadPurpose(); return super.readNBytes(b, off, len); }
            @Override public long transferTo(java.io.OutputStream output) throws IOException {
                verifyReadPurpose();
                byte[] buffer=new byte[8192];long total=0;int count;
                while ((count=read(buffer))!=-1) { output.write(buffer,0,count);total+=count; }
                return total;
            }
            @Override public int available() throws IOException { verifyReadPurpose(); return in.available(); }
            @Override public synchronized void mark(int limit) { verifyReadPurpose(); in.mark(limit); }
            @Override public synchronized void reset() throws IOException { verifyReadPurpose(); in.reset(); }
        };
    }

    @Override public SavedFile save(String name, String type, byte[] bytes) { throw denied(); }
    @Override public boolean retain(String filePid) { throw denied(); }

    private static boolean publicPid(String value) { return value != null && value.matches("[0-7][0-9A-HJKMNP-TV-Z]{25}"); }
    private static boolean identifier(String value) { return value != null && value.matches("[A-Za-z_][A-Za-z0-9_]{0,127}"); }
    private static AccessDeniedException denied() { return new AccessDeniedException("Installed original file read is not authorized"); }
}
