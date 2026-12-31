package com.auraboot.framework.plugin.extension;

import org.pf4j.ExtensionPoint;

import java.util.Map;
import java.util.Set;

/**
 * Extension point for custom command handlers.
 * Plugins can implement this interface to provide custom command processing logic.
 *
 * Example usage:
 * <pre>
 * {@code
 * @Extension
 * public class MyCommandHandler implements CommandHandlerExtension {
 *     @Override
 *     public String getCommandType() {
 *         return "my-plugin:custom-action";
 *     }
 *
 *     @Override
 *     public Object execute(CommandContext context) {
 *         // Custom command logic
 *         return result;
 *     }
 * }
 * }
 * </pre>
 */
public interface CommandHandlerExtension extends ExtensionPoint {

    /**
     * Opt in only for commands whose writes and outbox are fully transactional.
     * The host may repeat one versioned, identified command after SQLSTATE 40001.
     * The primary and every chained handler must opt in for the same command code.
     * Never opt in when a handler performs external or separately committed effects.
     */
    default boolean supportsSerializationRetry(String commandCode) { return false; }

    /** Server-owned transaction requirement; metadata and callers cannot relax it. */
    default BusinessResourceAuthorization.ReadIsolation commandReadIsolation() { return null; }




    /** Well-known key for DataAccessor in the settings map. */
    String DATA_ACCESSOR_KEY = "__dataAccessor";

    /** Opt-in, read-only bridge for tenant-scoped sanitized projection commands. */
    String TENANT_PROJECTION_ACCESSOR_KEY = TenantProjectionAccessor.SETTINGS_KEY;

    /** Well-known key for BiTemporalAccessor in the settings map. */
    String BI_TEMPORAL_ACCESSOR_KEY = "__biTemporalAccessor";

    /** Well-known key for AiProviderAccessor in the settings map. */
    String AI_PROVIDER_ACCESSOR_KEY = AiProviderAccessor.SETTINGS_KEY;

    /** Well-known key for FileAccessor in the settings map. */
    String FILE_ACCESSOR_KEY = FileAccessor.SETTINGS_KEY;

    /** Well-known key for AsyncTaskAccessor in the settings map. */
    String ASYNC_TASK_ACCESSOR_KEY = AsyncTaskAccessor.SETTINGS_KEY;

    /** Well-known key for the nested command dispatch bridge in the settings map. */
    String COMMAND_DISPATCHER_ACCESSOR_KEY = CommandDispatcherAccessor.SETTINGS_KEY;

    /** Well-known key for independently committed, bounded checkpoint work. */
    String INDEPENDENT_TRANSACTION_ACCESSOR_KEY = IndependentTransactionAccessor.SETTINGS_KEY;

    /** Well-known key for the command boundary's tenant-scoped idempotency identity. */
    String CLIENT_REQUEST_ID_KEY = "__clientRequestId";

    /** Well-known key for the target version accepted by the command boundary. */
    String EXPECTED_VERSION_KEY = "__expectedVersion";

    /** Well-known key for the authenticated user's stable public PID. */
    String CURRENT_USER_PID_KEY = "__currentUserPid";

    /** Bound to the authenticated tenant, current target and reviewer. No actor IDs or snapshots leave the host. */
    @FunctionalInterface
    interface PriorTransition {
        String KEY = "__priorTransition";

        /** True only for one matching transition with a known, different actor. */
        boolean byAnotherActor(String command, String field, String from, String to);
    }

    String TENANT_ROLE_ASSIGNMENT_ACCESSOR_KEY = TenantRoleAssignmentAccessor.SETTINGS_KEY;

    /** Server-owned directory for resolving the authenticated actor's display name. */
    String IDENTITY_DIRECTORY_ACCESSOR_KEY = "__identityDirectoryAccessor";

    /**
     * Explicit server-metadata opt-in for a handler-owned target authorization boundary.
     * Invoked after command permission and before idempotency; never grants raw model reads.
     * An older handler fails closed when its command opts in without implementing this contract.
     */
    default boolean authorizeTarget(TargetAuthorizationContext context) {
        throw new UnsupportedOperationException("Handler target authorization is unavailable");
    }

    /** Authenticated host identity and read-only tenant data; no caller payload is exposed. */
    record TargetAuthorizationContext(String commandType, String modelCode, String recordId,
            String action, Long tenantId, String currentUserPid, Map<String,Object> record,
            RecordReadAccessor records) {}

    /** Explicit, per-record related update authorization; older handlers deny. */
    default boolean authorizeRelatedUpdate(RelatedUpdateAuthorizationContext context) {
        return false;
    }

    /** Trusted current records and the exact intended update; no authorization facts from payloads. */
    record RelatedUpdateAuthorizationContext(TargetAuthorizationContext root,
            String modelCode, String recordId, Map<String,Object> record, Map<String,Object> changes) {}

    /** Opt-in creation of command-owned related records; existing handlers deny by default. */
    default boolean authorizeRelatedCreate(RelatedCreateAuthorizationContext context) { return false; }

    record RelatedCreateAuthorizationContext(TargetAuthorizationContext root,
            String modelCode, Map<String,Object> input) {}

    /** Explicit per-related-record delete decision; older handlers cannot grant it. */
    default boolean authorizeRelatedDelete(RelatedDeleteAuthorizationContext context) {
        return false;
    }

    /** Server-loaded root and related record; no caller-supplied authorization data. */
    record RelatedDeleteAuthorizationContext(TargetAuthorizationContext root,
            String modelCode, String recordId, Map<String,Object> record) {}

    /** Installed process commands must authorize every related mutation; older handlers deny. */
    default boolean authorizeInstalledRelatedWrite(InstalledRelatedWriteAuthorizationContext context) {
        return false;
    }

    /** Host-loaded identities and immutable records; creation provenance cannot come from payloads. */
    record InstalledRelatedWriteAuthorizationContext(TargetAuthorizationContext root,
            com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding binding,
            String operation, String modelCode, String recordId, Map<String,Object> record,
            boolean createdInInvocation) {}

    /** Default-off access to this rooted process's original persisted request facts. */
    default boolean authorizeInstalledRequestData(InstalledRequestDataAuthorizationContext context) { return false; }
    record InstalledRequestDataAuthorizationContext(TargetAuthorizationContext root,
            com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding binding) { }

    /** Dedicated new-original writes. Existing handlers cannot opt into generated machine files. */
    default java.util.Optional<com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter.Contract> installedOriginalWriteContract() {
        return java.util.Optional.empty();
    }
    /** Input originals require a separate explicit process contract. */
    default java.util.Optional<com.auraboot.framework.plugin.extension.integration.InstalledOriginalInput.Contract> installedOriginalInputContract() {
        return java.util.Optional.empty();
    }
    default boolean authorizeInstalledOriginalWrite(InstalledOriginalWriteAuthorizationContext context) { return false; }
    record InstalledOriginalWriteAuthorizationContext(TargetAuthorizationContext root,
            com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding binding,
            com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter.Original original,
            Map<String,Object> values) { }

    /** Installed handlers must authorize every retained file relation; older handlers deny. */
    default boolean authorizeInstalledFileRead(InstalledFileReadAuthorizationContext context) {
        return false;
    }

    /** Host-loaded file relation and current machine-scoped records, never caller authority flags. */
    record InstalledFileReadAuthorizationContext(String commandType, String modelCode,
            Map<String,Object> payload,
            com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding binding,
            String filePid, String relatedModelCode, String relatedRecordPid, String fieldCode,
            Map<String,Object> record, RecordReadAccessor records) {}

    /**
     * Get the command type this handler processes.
     * Format: "namespace:command-name" (e.g., "billing:generate-invoice")
     *
     * @return command type identifier
     */
    String getCommandType();

    /** Declare mandatory AI access before the host invokes or enqueues this handler code. */
    default boolean requiresAiProvider(String handlerCode) {
        return false;
    }

    /** Declare mandatory knowledge access; optional/ordinary commands keep the default. */
    default boolean requiresKnowledgeBase(String handlerCode) {
        return false;
    }


    /**
     * Enumerate all command types this handler can process.
     *
     * <p>Runtime dispatch still calls {@link #supports(String)}, but import-time
     * validation needs a finite list of handler codes to register. Handlers that
     * override {@code supports(...)} for aliases must override this method with
     * the same set of supported codes.
     *
     * @return supported command type identifiers
     */
    default Set<String> getSupportedCommandTypes() {
        String commandType = getCommandType();
        return commandType == null ? Set.of() : Set.of(commandType);
    }

    /**
     * Execute the command.
     *
     * @param context command execution context
     * @return command result (can be null)
     * @throws Exception if execution fails
     */
    Object execute(CommandContext context) throws Exception;

    /**
     * Immutable contract identifiers supported for this exact command type, including aliases.
     * Empty means unknown and cannot satisfy release compatibility requirements.
     * Declaring support must cover input/output and transactional side effects.
     */
    default Set<String> getSupportedContracts(String commandType) {
        return Set.of();
    }


    /**
     * Check if this handler supports the given command type.
     *
     * @param commandType the command type to check
     * @return true if this handler can process the command
     */
    default boolean supports(String commandType) {
        return getCommandType().equals(commandType);
    }

    /**
     * Get the priority of this handler.
     * Higher priority handlers are executed first.
     * Default is 0.
     *
     * @return handler priority
     */
    default int getPriority() {
        return 0;
    }

    /**
     * Declare whether this handler chains <i>after</i> the primary handler for a command
     * instead of competing to <i>be</i> the primary.
     *
     * <p>The platform runs exactly one <b>primary</b> handler per command — the highest-priority
     * handler that returns {@code false} here (the historical winner-take-all behaviour). A handler
     * that returns {@code true} is a <b>secondary</b>: it does not participate in primary selection,
     * and instead runs <i>after</i> the primary, within the same command transaction, sharing the
     * same {@link CommandContext} (and therefore the same {@code DataAccessor}). Multiple secondaries
     * run in descending {@link #getPriority()} order.
     *
     * <p>This lets a downstream plugin add behaviour to a command another plugin already owns —
     * e.g. posting a GL journal after a payout is paid, or adding a credit check to an order
     * approval that an incentive plugin already pre-accrues — without inverting the dependency or
     * replacing the primary. A secondary that throws rolls back the whole command (intended
     * atomicity), exactly like the primary.
     *
     * <p>Default is {@code false}: existing handlers are unaffected, so for every command in the
     * platform today this changes nothing.
     *
     * @return {@code true} to run as a chained secondary after the primary; {@code false} (default)
     *         to participate in primary selection
     */
    default boolean chainsAfterPrimary() {
        return false;
    }

    /**
     * Declare whether this handler is safe to execute under
     * {@code CommandExecuteRequest.dryRun=true}.
     *
     * <p>The CommandPipeline transaction rollback only undoes writes made
     * through the pooled JDBC {@code DataSource}. External side effects —
     * outbound HTTP, email, MQ publishes, object-storage uploads, Redis,
     * external DBs, file writes — escape the rollback envelope and will
     * fire for real even when dry-run is requested.
     *
     * <p>Return {@code true} only when the handler either has no such
     * external side effects, or inspects {@link CommandContext#dryRun()}
     * internally and short-circuits every external call.
     *
     * <p>When this method returns {@code false} (default), HandlerPhase
     * skips the handler entirely under dry-run and logs the skip at INFO.
     *
     * @return true if the handler honours dry-run semantics
     * @since PR-56
     */
    default boolean supportsDryRun() {
        return false;
    }

    /**
     * Whether the generic DSL FIELD_MAP persistence should still run before
     * this custom handler.
     *
     * <p>Most plugin handlers extend normal create/update/delete/state_transition
     * persistence, so the default preserves the existing behavior. Handlers that
     * own their full state mutation, such as Agent approval commands, should
     * return {@code false} to avoid the generic state transition mutating the
     * row before domain-specific authorization and side effects run.
     */
    default boolean requiresDslPersistence(
            String commandType,
            Map<String, Object> execConfig,
            com.auraboot.framework.meta.dto.CommandExecuteRequest request) {
        if (execConfig == null || execConfig.isEmpty()) {
            return false;
        }
        // An explicit `handlerParams.dslPersistence` flag wins: a command whose
        // handler owns its persistence (and accepts non-model command inputs) can
        // set it false to opt out of the generic field-map + field-edit permission
        // path while still being declared type=create (so its CRUD create resolves
        // into schema.commands and forms can submit it without an explicit
        // ?commandCode). handlerParams is the import-preserved config slot.
        Object handlerParams = execConfig.get("handlerParams");
        if (handlerParams instanceof Map<?, ?> hp) {
            Object explicit = hp.get("dslPersistence");
            if (explicit instanceof Boolean dslPersist) {
                return dslPersist;
            }
        }
        String operationType = request != null ? request.getOperationType() : null;
        if ("delete".equalsIgnoreCase(operationType) || "state_transition".equalsIgnoreCase(operationType)) {
            return true;
        }
        Object type = execConfig.get("type");
        if (type instanceof String typeValue) {
            String normalizedType = typeValue.trim().toLowerCase(java.util.Locale.ROOT);
            if (Set.of("create", "update", "delete", "state_transition").contains(normalizedType)) {
                return true;
            }
        }
        return execConfig.containsKey("inputFields") || execConfig.containsKey("autoSetFields");
    }

    /**
     * Command execution context.
     */
    record CommandContext(
            Long tenantId,
            String pluginId,
            String namespace,
            String commandType,
            String modelCode,
            String recordId,
            Map<String, Object> payload,
            Map<String, Object> settings,
            boolean dryRun
    ) {
        /**
         * Get the DataAccessor from the settings map.
         * Returns null if not available.
         */
        /** Present only during a host-authorized installed integration command. */
        public com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding installedIntegration() {
            Object binding = settings == null ? null : settings.get(
                    com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding.SETTINGS_KEY);
            return binding instanceof com.auraboot.framework.plugin.extension.integration.InstalledIntegrationBinding value
                    ? value : null;
        }

        public DataAccessor dataAccessor() {
            Object da = settings != null ? settings.get(DATA_ACCESSOR_KEY) : null;
            return da instanceof DataAccessor ? (DataAccessor) da : null;
        }

        /** Returns the host-owned projection reader only for commands that explicitly opt in. */
        public TenantProjectionAccessor tenantProjectionAccessor() {
            Object accessor = settings != null ? settings.get(TENANT_PROJECTION_ACCESSOR_KEY) : null;
            return accessor instanceof TenantProjectionAccessor value ? value : null;
        }

        /** Host-owned tenant-scoped role bridge; never supplied by command payloads. */
        public TenantRoleAssignmentAccessor tenantRoleAssignmentAccessor() {
            Object accessor = settings != null ? settings.get(TENANT_ROLE_ASSIGNMENT_ACCESSOR_KEY) : null;
            return accessor instanceof TenantRoleAssignmentAccessor value ? value : null;
        }

        /** Present only for an explicitly opted-in host-owned financial reader. */
        public DocumentCurrencyAccessor documentCurrencyAccessor() {
            Object accessor=settings!=null?settings.get(DocumentCurrencyAccessor.SETTINGS_KEY):null;
            return accessor instanceof DocumentCurrencyAccessor value?value:null;
        }

        /** Available only through explicit server-owned secret scope metadata. */
        public TenantSecretAccessor tenantSecretAccessor() {
            Object accessor = settings != null ? settings.get(TenantSecretAccessor.SETTINGS_KEY) : null;
            return accessor instanceof TenantSecretAccessor value ? value : null;
        }

        /** Available only to an explicitly opted-in synchronous authenticated host command. */
        public VerifiedPhoneGrantAccessor verifiedPhoneGrantAccessor() {
            Object accessor = settings != null ? settings.get(VerifiedPhoneGrantAccessor.SETTINGS_KEY) : null;
            return accessor instanceof VerifiedPhoneGrantAccessor value ? value : null;
        }

        public IdentityDirectoryAccessor identityDirectoryAccessor() {
            Object accessor = settings != null ? settings.get(IDENTITY_DIRECTORY_ACCESSOR_KEY) : null;
            return accessor instanceof IdentityDirectoryAccessor value ? value : null;
        }

        /**
         * Get the BiTemporalAccessor from the settings map.
         * Returns null if BiTemporalService is not available (optional module).
         */
        public BiTemporalAccessor biTemporalAccessor() {
            Object bta = settings != null ? settings.get(BI_TEMPORAL_ACCESSOR_KEY) : null;
            return bta instanceof BiTemporalAccessor ? (BiTemporalAccessor) bta : null;
        }

        /**
         * Get the platform LLM provider accessor from the settings map.
         * Returns null if the host application has no provider bridge.
         */
        public AiProviderAccessor aiProviderAccessor() {
            Object accessor = settings != null ? settings.get(AI_PROVIDER_ACCESSOR_KEY) : null;
            return accessor instanceof AiProviderAccessor ? (AiProviderAccessor) accessor : null;
        }

        /**
         * Get the host file byte bridge from the settings map.
         * Returns null if the host application has no file service bridge.
         */
        /** Exact published content proof, available only from a supporting original command host. */
        public AnnouncementSealedContentAccessor announcementSealedContentAccessor() {
            Object value = settings != null ? settings.get(AnnouncementSealedContentAccessor.SETTINGS_KEY) : null;
            return value instanceof AnnouncementSealedContentAccessor accessor ? accessor : null;
        }

        public FileAccessor fileAccessor() {
            Object accessor = settings != null ? settings.get(FILE_ACCESSOR_KEY) : null;
            return accessor instanceof FileAccessor ? (FileAccessor) accessor : null;
        }

        /**
         * Get the host async-task submission bridge from the settings map.
         * Returns null if the host application has no async-task bridge, in which
         * case handlers should fall back to running the follow-up work inline.
         */
        public AsyncTaskAccessor asyncTaskAccessor() {
            Object accessor = settings != null ? settings.get(ASYNC_TASK_ACCESSOR_KEY) : null;
            return accessor instanceof AsyncTaskAccessor ? (AsyncTaskAccessor) accessor : null;
        }

    /** Returns the host-owned REQUIRES_NEW bridge for bounded progress checkpoints. */
    public IndependentTransactionAccessor independentTransactionAccessor() {
        Object accessor = settings != null
                ? settings.get(INDEPENDENT_TRANSACTION_ACCESSOR_KEY) : null;
        return accessor instanceof IndependentTransactionAccessor
                ? (IndependentTransactionAccessor) accessor : null;
    }

    /**
     * Returns the host-owned nested command dispatch bridge, or {@code null} on
     * older hosts — in which case handlers chaining a follow-up command fall
     * back to direct handler execution (unaudited legacy behaviour).
     */
    public CommandDispatcherAccessor commandDispatcherAccessor() {
        Object accessor = settings != null ? settings.get(COMMAND_DISPATCHER_ACCESSOR_KEY) : null;
        return accessor instanceof CommandDispatcherAccessor value ? value : null;
    }

        /** Returns the host-owned record-share bridge, or {@code null} on older hosts. */
        public RecordShareAccessor recordShareAccessor() {
            Object accessor = settings != null ? settings.get(RecordShareAccessor.SETTINGS_KEY) : null;
            return accessor instanceof RecordShareAccessor value ? value : null;
        }

        /** Current actor record-action scopes; no generic data or mutation permission is granted. */
        public RecordActionScopeAccessor recordActionScopes() {
            Object value = settings != null ? settings.get(RecordActionScopeAccessor.SETTINGS_KEY) : null;
            return value instanceof RecordActionScopeAccessor accessor ? accessor : null;
        }

        /** Transaction-bound locks for records the caller can already read. */
        public CommandRecordReadLockAccessor commandRecordReadLockAccessor() {
            Object value = settings != null ? settings.get(CommandRecordReadLockAccessor.SETTINGS_KEY) : null;
            return value instanceof CommandRecordReadLockAccessor accessor ? accessor : null;
        }

        /** Exact identity locks in the caller's Core transaction, or null if no host bridge is installed. */
        public CommandMembershipLockAccessor commandMembershipLockAccessor() {
            Object value = settings != null ? settings.get(CommandMembershipLockAccessor.SETTINGS_KEY) : null;
            return value instanceof CommandMembershipLockAccessor accessor ? accessor : null;
        }

        /** Exact-version recipient proof, available only on supporting hosts. */
        public AnnouncementAcknowledgementAccessor announcementAcknowledgementAccessor() {
            Object value = settings != null ? settings.get(AnnouncementAcknowledgementAccessor.SETTINGS_KEY) : null;
            return value instanceof AnnouncementAcknowledgementAccessor accessor ? accessor : null;
        }

        /** Current server-resolved subject proof, or null on a host without the original command scope. */
        public AnnouncementSubjectAcknowledgementAccessor announcementSubjectAcknowledgementAccessor() {
            Object value = settings != null ? settings.get(AnnouncementSubjectAcknowledgementAccessor.SETTINGS_KEY) : null;
            return value instanceof AnnouncementSubjectAcknowledgementAccessor accessor ? accessor : null;
        }

        /** Returns the authenticated user's stable public PID. */
        public String currentUserPid() {
            Object value = settings != null ? settings.get(CURRENT_USER_PID_KEY) : null;
            if (value == null) return null;
            String text = String.valueOf(value).trim();
            return text.isEmpty() ? null : text;
        }

        /**
         * Returns the client request identity already authenticated and scoped by
         * the command pipeline's idempotency boundary.
         *
         * <p>Handlers must prefer this server-owned value over a similarly named
         * business-payload field. Older hosts omit the setting, in which case
         * security-sensitive handlers should fail closed.</p>
         */
        public String clientRequestId() {
            Object value = settings != null ? settings.get(CLIENT_REQUEST_ID_KEY) : null;
            if (value == null) {
                return null;
            }
            String text = String.valueOf(value).trim();
            return text.isEmpty() ? null : text;
        }

        /**
         * Returns the target row version accepted by the command pipeline's
         * optimistic-concurrency boundary, or {@code null} when the command did
         * not name a versioned target.
         */
        public Long expectedVersion() {
            Object value = settings != null ? settings.get(EXPECTED_VERSION_KEY) : null;
            if (value instanceof Number number) {
                return number.longValue();
            }
            if (value == null) {
                return null;
            }
            try {
                return Long.parseLong(String.valueOf(value).trim());
            } catch (NumberFormatException ignored) {
                return null;
            }
        }

        public static Builder builder() {
            return new Builder();
        }

        public static class Builder {
            private Long tenantId;
            private String pluginId;
            private String namespace;
            private String commandType;
            private String modelCode;
            private String recordId;
            private Map<String, Object> payload;
            private Map<String, Object> settings;
            private boolean dryRun;

            public Builder tenantId(Long tenantId) {
                this.tenantId = tenantId;
                return this;
            }

            public Builder pluginId(String pluginId) {
                this.pluginId = pluginId;
                return this;
            }

            public Builder namespace(String namespace) {
                this.namespace = namespace;
                return this;
            }

            public Builder commandType(String commandType) {
                this.commandType = commandType;
                return this;
            }

            public Builder modelCode(String modelCode) {
                this.modelCode = modelCode;
                return this;
            }

            public Builder recordId(String recordId) {
                this.recordId = recordId;
                return this;
            }

            public Builder payload(Map<String, Object> payload) {
                this.payload = payload;
                return this;
            }

            public Builder settings(Map<String, Object> settings) {
                this.settings = settings;
                return this;
            }

            /**
             * When true, the enclosing CommandPipeline transaction will roll
             * back DB writes. Plugin handlers MUST early-return or switch to
             * a side-effect-free branch — external effects (HTTP / email /
             * MQ / file / cache) escape the rollback boundary.
             */
            public Builder dryRun(boolean dryRun) {
                this.dryRun = dryRun;
                return this;
            }

            public CommandContext build() {
                return new CommandContext(tenantId, pluginId, namespace, commandType, modelCode, recordId, payload, settings, dryRun);
            }
        }
    }
}
