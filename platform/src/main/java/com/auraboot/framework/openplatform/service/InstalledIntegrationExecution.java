package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding;
import com.auraboot.framework.plugin.extension.integration.InstalledIntegrationEvent;
import java.util.Map;
import java.util.Objects;
import java.util.function.Supplier;

/** Host-only, lexical command identity. Not request data and not an independent data permit. */
public final class InstalledIntegrationExecution {
    private record Invocation(String command, String config, InstalledIntegrationBinding binding, boolean query, Object handler, String target, InstalledIntegrationEvent event, Map<String,Object> requestData) {}
    private static final ThreadLocal<Invocation> CURRENT = new ThreadLocal<>();
    private static final ThreadLocal<Invocation> VERIFIED = new ThreadLocal<>();
    private static final ThreadLocal<Invocation> VERIFIED_HANDLER = new ThreadLocal<>();
    private InstalledIntegrationExecution() {}

    static <T> T run(String command, String config, InstalledIntegrationBinding binding, boolean query, Object handler, Supplier<T> work) {
        return run(command,config,binding,query,handler,null,work);
    }

    static <T> T run(String command, String config, InstalledIntegrationBinding binding, boolean query, Object handler,
                     String target, Supplier<T> work) {
        return run(command,config,binding,query,handler,target,null,work);
    }

    static <T> T run(String command, String config, InstalledIntegrationBinding binding, boolean query, Object handler,
                     String target, InstalledIntegrationEvent event, Supplier<T> work) {
        return run(command,config,binding,query,handler,target,event,null,work);
    }

    static <T> T run(String command,String config,InstalledIntegrationBinding binding,boolean query,Object handler,
            String target,InstalledIntegrationEvent event,Map<String,Object> requestData,Supplier<T> work) {
        if (CURRENT.get() != null) throw new SecurityException("Nested installed integration invocation denied");
        CURRENT.set(new Invocation(command, config, binding, query, handler, target, event,
                requestData==null?null:com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope.immutablePayload(requestData)));
        try (var authority = InstalledMachineAuthority.open(binding, config, query)) { return work.get(); }
        finally { VERIFIED_HANDLER.remove(); VERIFIED.remove(); CURRENT.remove(); }
    }

    public static void verify(String command, Long tenant, String config, Map<String,Object> params) {
        Invocation value = CURRENT.get();
        boolean declared = params != null && params.containsKey("installedIntegration");
        if (value == null) {
            if (declared) throw new SecurityException("Installed command requires authenticated installation binding");
            return;
        }
        if (!declared || !value.command().equals(command) || !Objects.equals(tenant, value.binding().tenantId())
                || !value.config().equals(config)) throw new SecurityException("Installed command identity changed");
        VERIFIED.set(value);
    }

    public static void verifyTarget(String command, String target, Map<String,Object> payload) {
        Invocation value = CURRENT.get();
        if (value == null) return;
        if (!value.command().equals(command) || !Objects.equals(value.target(),target)
                || (target != null && (payload == null || !payload.equals(Map.of("requestPid",target)))))
            throw new SecurityException("Installed command target changed");
    }

    public static void install(String command, Long tenant, Map<String,Object> settings) {
        settings.remove(InstalledIntegrationBinding.SETTINGS_KEY);
        settings.remove(InstalledIntegrationEvent.SETTINGS_KEY);
        Invocation value = CURRENT.get();
        if (value == null) return;
        if (!value.command().equals(command) || !Objects.equals(tenant, value.binding().tenantId()))
            throw new SecurityException("Installed handler identity changed");
        settings.put(InstalledIntegrationBinding.SETTINGS_KEY, value.binding());
        if(value.event()!=null)settings.put(InstalledIntegrationEvent.SETTINGS_KEY,value.event());
    }

    public static void verifyHandler(String command, Object handler, java.util.List<?> secondaryHandlers) {
        Invocation value = CURRENT.get();
        if (value == null) return;
        if (!value.command().equals(command) || value.handler() == null || value.handler() != handler
                || !secondaryHandlers.isEmpty()) throw new SecurityException("Installed handler owner changed");
        VERIFIED_HANDLER.set(value);
    }

    record WriteProof(Invocation invocation, String rootModel, String rootPid,
            com.auraboot.framework.plugin.extension.CommandHandlerExtension handler) {
        String command() { return invocation.command(); }
        InstalledIntegrationBinding binding() { return invocation.binding(); }
        void verify() {
            if (CURRENT.get()!=invocation || VERIFIED.get()!=invocation || VERIFIED_HANDLER.get()!=invocation
                    || invocation.query() || invocation.target()==null || !invocation.target().equals(rootPid)
                    || invocation.handler()!=handler || !Objects.equals(MetaContext.getCurrentUserId(),0L)
                    || !Objects.equals(MetaContext.getCurrentTenantId(),binding().tenantId())
                    || !("installation:"+binding().installationPid()).equals(MetaContext.getCurrentUserPid())
                    || !command().equals(MetaContext.getAuthorizedCommandCode())
                    || !MetaContext.hasCommandPermitScopeFor(rootModel)
                    || !rootPid.equals(MetaContext.getCommandPermitTargetFor(rootModel)))
                throw new SecurityException("Installed related write requires its verified process invocation");
        }
    }

    public static void installRelatedWriter(Map<String,Object> settings,
            com.auraboot.framework.meta.service.DynamicDataService data,
            com.auraboot.framework.plugin.extension.CommandHandlerExtension handler,
            String rootModel, String rootPid) {
        Object opted=settings.get(InstalledRelatedWriteAccessor.OPT_IN);
        if (opted==null || Boolean.FALSE.equals(opted)) return;
        if (!Boolean.TRUE.equals(opted)) throw new SecurityException("Installed related write policy must be boolean");
        Invocation invocation=CURRENT.get();
        if (invocation==null || handler==null || rootModel==null || rootPid==null
                || !(settings.get(com.auraboot.framework.plugin.extension.CommandHandlerExtension.TENANT_PROJECTION_ACCESSOR_KEY)
                     instanceof com.auraboot.framework.plugin.extension.TenantProjectionAccessor reads)
                || settings.get(InstalledIntegrationBinding.SETTINGS_KEY)!=invocation.binding())
            throw new SecurityException("Installed related write policy requires its process and tenant projection");
        WriteProof proof=new WriteProof(invocation,rootModel,rootPid,handler);
        proof.verify();
        settings.put(com.auraboot.framework.plugin.extension.CommandHandlerExtension.DATA_ACCESSOR_KEY,
                new InstalledRelatedWriteAccessor(data,proof,reads));
    }

    /** Read the verified persisted envelope, without replacing the command's requestPid payload. */
    public static FileReadScope installRequestReader(Map<String,Object> settings,
            com.auraboot.framework.plugin.extension.CommandHandlerExtension handler,String model,String target,Map<String,Object> payload) {
        String key=com.auraboot.framework.plugin.extension.integration.InstalledIntegrationRequestData.SETTINGS_KEY;
        settings.remove(key);Object opted=settings.get("installedRequestDataAuthorization");
        if(opted==null || Boolean.FALSE.equals(opted))return null;
        Invocation invocation=CURRENT.get();
        if(!Boolean.TRUE.equals(opted) || invocation==null || invocation.event()==null || invocation.requestData()==null
                || target==null || handler==null || payload==null
                || settings.get(InstalledIntegrationBinding.SETTINGS_KEY)!=invocation.binding()
                || !(settings.get(com.auraboot.framework.plugin.extension.CommandHandlerExtension.DATA_ACCESSOR_KEY)
                     instanceof com.auraboot.framework.plugin.extension.DataAccessor records))throw new SecurityException("Verified persisted process input required");
        try {
            var configured=new com.fasterxml.jackson.databind.ObjectMapper().readTree(invocation.config())
                    .path("handlerParams").path("installedRequestDataAuthorization");
            if(!configured.isBoolean() || !configured.booleanValue())throw new SecurityException("Undeclared process input reader");
        }catch(com.fasterxml.jackson.core.JsonProcessingException malformed){throw new SecurityException("Malformed process input policy",malformed);}
        var write=new WriteProof(invocation,model,target,handler);write.verify();
        var proof=new FileReadProof(invocation,handler,model,payload,records);proof.verify();
        settings.put(key,new com.auraboot.framework.plugin.extension.integration.InstalledIntegrationRequestData() {
            @Override public Map<String,Object> read() {
                proof.verify();write.verify();if(MetaContext.isImpersonating())throw new SecurityException("Installed request identity changed");
                var row=records.getById(model,target);
                if(row==null || !target.equals(row.get("pid")) || !Objects.equals(row.get("tenant_id"),invocation.binding().tenantId())
                        || Boolean.TRUE.equals(row.get("deleted_flag")))throw new SecurityException("Current process root unavailable");
                var root=new com.auraboot.framework.plugin.extension.CommandHandlerExtension.TargetAuthorizationContext(invocation.command(),model,target,
                        "update",invocation.binding().tenantId(),MetaContext.getCurrentUserPid(),java.util.Collections.unmodifiableMap(new java.util.LinkedHashMap<>(row)),records);
                if(!handler.authorizeInstalledRequestData(new com.auraboot.framework.plugin.extension.CommandHandlerExtension.InstalledRequestDataAuthorizationContext(root,invocation.binding())))
                    throw new SecurityException("Current persisted request purpose denied");
                proof.verify();write.verify();return invocation.requestData();
            }
        });
        return new FileReadScope(proof);
    }

    /** Default-off process-only new originals, distinct from the immutable input reader. */
    public static InstalledOriginalWriterScope installOriginalWriter(Map<String,Object> settings,
            com.auraboot.framework.file.service.FileService files,
            com.auraboot.framework.plugin.extension.CommandHandlerExtension handler,String model,String target,Map<String,Object> payload) {
        settings.remove(com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter.SETTINGS_KEY);
        Object declared=settings.get("installedOriginalWriteContract");
        if(declared==null)return null;
        Invocation invocation=CURRENT.get();
        if(invocation==null || handler==null || files==null || target==null || payload==null
                || settings.get(InstalledIntegrationBinding.SETTINGS_KEY)!=invocation.binding()
                || !(settings.get(com.auraboot.framework.plugin.extension.CommandHandlerExtension.DATA_ACCESSOR_KEY)
                     instanceof com.auraboot.framework.plugin.extension.DataAccessor records))throw new SecurityException("Verified installed writer required");
        var contract=handler.installedOriginalWriteContract().orElseThrow(()->new SecurityException("Original writer contract is unavailable"));
        try {
            var configured=new com.fasterxml.jackson.databind.ObjectMapper().readTree(invocation.config()).path("handlerParams").path("installedOriginalWriteContract");
            if(!configured.isTextual() || !contract.id().equals(configured.textValue()) || !contract.id().equals(declared))
                throw new SecurityException("Exact installed original writer contract required");
        }catch(com.fasterxml.jackson.core.JsonProcessingException malformed){throw new SecurityException("Malformed original writer policy",malformed);}
        if(handler.commandReadIsolation()!=com.auraboot.framework.plugin.extension.BusinessResourceAuthorization.ReadIsolation.REPEATABLE_READ
                && handler.commandReadIsolation()!=com.auraboot.framework.plugin.extension.BusinessResourceAuthorization.ReadIsolation.SERIALIZABLE)
            throw new SecurityException("Installed original writes require a physical snapshot transaction");
        var write=new WriteProof(invocation,model,target,handler);write.verify();
        var proof=new FileReadProof(invocation,handler,model,payload,records);proof.verify();
        var writer=new InstalledOriginalWriterScope(proof,write,contract,files,records);
        settings.put(com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter.SETTINGS_KEY,writer);
        return writer;
    }

    /** Opt-in retained-original reads; the host never exposes the underlying mutable file bridge. */
    public static FileReadScope installFileReader(Map<String,Object> settings,
            com.auraboot.framework.file.service.FileService files,
            com.auraboot.framework.plugin.extension.CommandHandlerExtension handler,
            String model, Map<String,Object> payload) {
        Object opted=settings.get(InstalledFileReadAccessor.OPT_IN);
        if (opted==null || Boolean.FALSE.equals(opted)) return null;
        if (!Boolean.TRUE.equals(opted)) throw new SecurityException("Installed original file policy must be boolean");
        Invocation invocation=CURRENT.get();
        if (invocation==null || files==null || handler==null || model==null || payload==null
                || settings.get(InstalledIntegrationBinding.SETTINGS_KEY)!=invocation.binding()
                || !(settings.get(com.auraboot.framework.plugin.extension.CommandHandlerExtension.DATA_ACCESSOR_KEY)
                     instanceof com.auraboot.framework.plugin.extension.DataAccessor records)
                || !(settings.get(com.auraboot.framework.plugin.extension.FileAccessor.SETTINGS_KEY)
                     instanceof com.auraboot.framework.plugin.extension.FileAccessor delegate))
            throw new SecurityException("Installed original file policy requires its verified host capabilities");
        try {
            var declared=new com.fasterxml.jackson.databind.ObjectMapper().readTree(invocation.config())
                    .path("handlerParams").path(InstalledFileReadAccessor.OPT_IN);
            if (!declared.isBoolean() || !declared.booleanValue())
                throw new SecurityException("Installed original file policy must be declared by the command");
        } catch (com.fasterxml.jackson.core.JsonProcessingException malformed) {
            throw new SecurityException("Invalid installed original file command policy",malformed);
        }
        FileReadProof proof=new FileReadProof(invocation,handler,model,payload,records);
        proof.verify();
        settings.put(com.auraboot.framework.plugin.extension.FileAccessor.SETTINGS_KEY,
                new InstalledFileReadAccessor(proof,files,delegate));
        return new FileReadScope(proof);
    }

    /** Lexically owned by HandlerPhase; it closes before subsequent command phases run. */
    public static final class FileReadScope implements AutoCloseable {
        private final FileReadProof proof;
        private FileReadScope(FileReadProof proof) {this.proof=proof;}
        @Override public void close() {proof.close();}
    }

    static final class FileReadProof {
        private final Invocation invocation;
        private final com.auraboot.framework.plugin.extension.CommandHandlerExtension handler;
        private final String model;
        private final Map<String,Object> payload;
        private final com.auraboot.framework.plugin.extension.DataAccessor records;
        private final Thread thread=Thread.currentThread();
        private boolean active=true;
        private final java.util.Set<java.io.InputStream> streams=java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
        private final Object machineScope=com.auraboot.framework.application.security.MachineDataAccessContext.requiredReferenceReadScope();
        private final org.springframework.transaction.support.TransactionSynchronization lifetime=
                new org.springframework.transaction.support.TransactionSynchronization() {};
        private final Map<Object,org.springframework.jdbc.datasource.ConnectionHolder> transactions;
        private final Map<Object,java.sql.Connection> connections;
        FileReadProof(Invocation invocation,com.auraboot.framework.plugin.extension.CommandHandlerExtension handler,
                String model,Map<String,Object> payload,com.auraboot.framework.plugin.extension.DataAccessor records) {
            this.invocation=invocation;this.handler=handler;this.model=model;
            this.payload=java.util.Collections.unmodifiableMap(new java.util.LinkedHashMap<>(payload));this.records=records;
            var resources=org.springframework.transaction.support.TransactionSynchronizationManager.getResourceMap();
            var holders=new java.util.HashMap<Object,org.springframework.jdbc.datasource.ConnectionHolder>();
            var physical=new java.util.HashMap<Object,java.sql.Connection>();
            resources.forEach((key,value)->{
                if (value instanceof org.springframework.jdbc.datasource.ConnectionHolder holder) {
                    holders.put(key,holder);physical.put(key,holder.getConnection());
                }
            });
            transactions=Map.copyOf(holders);connections=Map.copyOf(physical);
            if (org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive())
                org.springframework.transaction.support.TransactionSynchronizationManager.registerSynchronization(lifetime);
        }
        String command() {return invocation.command();}
        String model() {return model;}
        Map<String,Object> payload() {return payload;}
        InstalledIntegrationBinding binding() {return invocation.binding();}
        com.auraboot.framework.plugin.extension.CommandHandlerExtension handler() {return handler;}
        com.auraboot.framework.plugin.extension.DataAccessor records() {return records;}
        /** Failure can mark only the still-bound original transaction, even after authority is revoked. */
        void rollbackOriginalTransaction() {
            if(!active || Thread.currentThread()!=thread
                    || !org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive()
                    || !org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations().contains(lifetime))return;
            for(var entry:transactions.entrySet()) {
                var holder=entry.getValue();
                if(org.springframework.transaction.support.TransactionSynchronizationManager.getResource(entry.getKey())==holder
                        && holder.isSynchronizedWithTransaction() && holder.getConnection()==connections.get(entry.getKey()))
                    holder.setRollbackOnly();
            }
        }
        synchronized void track(java.io.InputStream stream) {
            verify();
            if (streams.size()>=64) throw new SecurityException("Installed original open-stream budget exceeded");
            streams.add(stream);
        }
        synchronized void closeStream(java.io.InputStream stream) throws java.io.IOException {
            if (streams.contains(stream)) {stream.close();streams.remove(stream);}
        }
        synchronized void close() {
            active=false;RuntimeException failure=null;
            for (var stream:java.util.List.copyOf(streams)) {
                try {closeStream(stream);}
                catch (java.io.IOException | RuntimeException closeFailure) {
                    if (failure==null) failure=new IllegalStateException("An installed original stream could not be closed");
                    failure.addSuppressed(closeFailure);
                }
            }
            if (failure!=null) throw failure;
        }
        void verify() {
            if (!active || Thread.currentThread()!=thread || CURRENT.get()!=invocation || VERIFIED.get()!=invocation
                    || VERIFIED_HANDLER.get()!=invocation || invocation.handler()!=handler
                    || !com.auraboot.framework.application.security.MachineDataAccessContext.isActive()
                    || machineScope==null || machineScope!=com.auraboot.framework.application.security.MachineDataAccessContext.requiredReferenceReadScope()
                    || !Objects.equals(MetaContext.getCurrentUserId(),0L)
                    || !Objects.equals(MetaContext.getCurrentTenantId(),binding().tenantId())
                    || !("installation:"+binding().installationPid()).equals(MetaContext.getCurrentUserPid())
                    || ((!invocation.query() || MetaContext.getAuthorizedCommandCode()!=null)
                        && !command().equals(MetaContext.getAuthorizedCommandCode())) || transactions.isEmpty()
                    || !org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()
                    || !org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive()
                    || !org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations().contains(lifetime))
                throw new SecurityException("Installed original file invocation has expired or changed");
            for (var entry:transactions.entrySet()) {
                var holder=entry.getValue();
                if (org.springframework.transaction.support.TransactionSynchronizationManager.getResource(entry.getKey())!=holder
                        || !holder.isSynchronizedWithTransaction() || holder.getConnection()!=connections.get(entry.getKey()))
                    throw new SecurityException("Installed original file transaction changed");
                try {
                    var connection=holder.getConnection();
                    var isolation=handler.commandReadIsolation();
                    if (connection.isClosed() || connection.getAutoCommit() || isolation==null
                            || connection.getTransactionIsolation()!=isolation.jdbcLevel())
                        throw new SecurityException("Installed original file transaction is unavailable");
                } catch (java.sql.SQLException unavailable) {
                    throw new IllegalStateException("Cannot verify installed original file transaction",unavailable);
                }
            }
        }
    }

    static void verifyOriginalOutput(InstalledIntegrationBinding binding, String contract) {
        Invocation value = CURRENT.get();
        if (value == null || !value.query() || value.binding() != binding
                || VERIFIED.get() != value || VERIFIED_HANDLER.get() != value) throw new SecurityException("Unverified original result query");
        try {
            var declared = new com.fasterxml.jackson.databind.ObjectMapper().readTree(value.config())
                    .path("handlerParams").path("installedOriginalResultContract");
            if (!declared.isTextual() || !contract.equals(declared.textValue())) throw new SecurityException("Undeclared original result contract");
        } catch (com.fasterxml.jackson.core.JsonProcessingException malformed) {
            throw new SecurityException("Malformed original result contract",malformed);
        }
    }

    static void verifyOriginalInput(InstalledIntegrationBinding binding,String target) {
        Invocation value=CURRENT.get();
        if(value==null || value.query() || value.binding()!=binding || !Objects.equals(value.target(),target)
                || VERIFIED.get()!=value || VERIFIED_HANDLER.get()!=value
                || !com.auraboot.framework.application.security.MachineDataAccessContext.isActive()
                || !Objects.equals(MetaContext.getCurrentTenantId(),binding.tenantId())
                || !("installation:"+binding.installationPid()).equals(MetaContext.getCurrentUserPid())
                || !org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()
                || !org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive())
            throw new SecurityException("Unverified installed original input");
    }

    public static void installOriginalInput(Map<String,Object> settings) {
        InstalledOriginalInputScope.install(settings);
    }

    public static void finishSettings(Map<String,Object> settings) {
        if (CURRENT.get() == null) return;
        for (String key : java.util.List.of("__independentTransactionAccessor","__asyncTaskAccessor",
                com.auraboot.framework.plugin.extension.NativeBusinessCodeAccessor.SETTINGS_KEY,
                com.auraboot.framework.plugin.extension.CommandDispatcherAccessor.SETTINGS_KEY,"__tenantRoleAssignmentAccessor","__verifiedPhoneGrantAccessor",
                "__biTemporalAccessor","__aiProviderAccessor","__fileAccessor","__recordShareAccessor",
                com.auraboot.framework.plugin.extension.AnnouncementAcknowledgementAccessor.SETTINGS_KEY,
                com.auraboot.framework.plugin.extension.CommandRecordReadLockAccessor.SETTINGS_KEY,
                com.auraboot.framework.plugin.extension.CommandMembershipLockAccessor.SETTINGS_KEY,
                com.auraboot.framework.plugin.extension.RecordActionScopeAccessor.SETTINGS_KEY)) {
            if (com.auraboot.framework.plugin.extension.FileAccessor.SETTINGS_KEY.equals(key)
                    && settings.get(key) instanceof InstalledFileReadAccessor reader) {
                reader.verifyInvocation();
                continue;
            }
            settings.remove(key);
        }
        if (query()) {
            settings.remove(com.auraboot.framework.plugin.extension.TenantSecretAccessor.SETTINGS_KEY);
            Object data = settings.get(com.auraboot.framework.plugin.extension.CommandHandlerExtension.DATA_ACCESSOR_KEY);
            if (!(data instanceof com.auraboot.framework.plugin.extension.DataAccessor accessor))
                throw new SecurityException("Installed result reader unavailable");
            settings.put(com.auraboot.framework.plugin.extension.CommandHandlerExtension.DATA_ACCESSOR_KEY,
                    InstalledIntegrationReadOnly.wrap(accessor));
        }
    }

    static void verifyDataAuthority() {
        Invocation invocation=CURRENT.get();
        if (invocation==null || VERIFIED.get()!=invocation || VERIFIED_HANDLER.get()!=invocation
                || !Objects.equals(MetaContext.getCurrentTenantId(),invocation.binding().tenantId())
                || !Objects.equals(MetaContext.getCurrentUserId(),0L)
                || !("installation:"+invocation.binding().installationPid()).equals(MetaContext.getCurrentUserPid())
                || !invocation.command().equals(MetaContext.getAuthorizedCommandCode()))
            throw new org.springframework.security.access.AccessDeniedException("Verified installed data invocation required");
    }

    public static boolean active() { return CURRENT.get() != null; }
    public static boolean query() { return CURRENT.get() != null && CURRENT.get().query(); }
}
