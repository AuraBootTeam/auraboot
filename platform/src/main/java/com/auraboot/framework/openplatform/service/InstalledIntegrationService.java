package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.application.security.ExternalMachineAuthenticator.MachinePrincipal;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.dto.CommandExecuteResult;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.mapper.CommandDefinitionMapper;
import com.auraboot.framework.meta.service.CommandExecutor;
import com.auraboot.framework.openplatform.mapper.*;
import com.auraboot.framework.plugin.extension.integration.*;
import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension;
import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.Registration;
import com.auraboot.framework.plugin.pf4j.AuraPluginManager;
import com.auraboot.framework.plugin.mapper.PluginRecordMapper;
import com.fasterxml.jackson.databind.*;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.*;

/** Installation-bound ingress using only registered commands and the real command pipeline. */
@Service
@RequiredArgsConstructor
public class InstalledIntegrationService {
    private final InstalledIntegrationRegistry registry;
    private final com.auraboot.framework.plugin.pf4j.ExtensionRegistry handlers;
    private final AuraPluginManager plugins;
    private final ApplicationInstallationMapper installations;
    private final ApplicationScopeGrantMapper scopes;
    private final CommandDefinitionMapper commands;
    private final PluginRecordMapper owners;
    private final InstalledIntegrationReceiptMapper receipts;
    private final CommandExecutor executor;
    private final com.auraboot.framework.user.service.UserService users;
    private final com.auraboot.framework.tenant.service.TenantMemberService members;
    private final ObjectMapper json;
    private final OpenPlatformSecretCodec codec;
    private InstalledIntegrationBindingLookup bindingLookup;

    @org.springframework.beans.factory.annotation.Autowired
    void setBindingLookup(InstalledIntegrationBindingLookup bindingLookup) {
        this.bindingLookup=Objects.requireNonNull(bindingLookup);
    }

    record Resolved(Registration registration, String artifact, InstalledIntegrationBinding binding,
                    Map<String,String> configs, Map<String,Object> handlers, String bindingHash, String commandHash,
                    String legacyCommandHash, Set<String> completedCommandHashes, Set<String> completedReadPredecessorHashes,
                    Set<Registration> completedRegistrations, String conflictMessageKey) {}
    public record Acceptance(String recordPid, boolean duplicate) {}

    public boolean registered(String source) { return registry.registration(source).isPresent(); }
    public Set<String> eventTypes() {
        Set<String> events = new HashSet<>();
        registry.registrations().forEach(registration -> events.addAll(registration.eventTypes()));
        return Set.copyOf(events);
    }

    /** Resolve only current registered code and active grants; callers never supply a machine principal. */
    Resolved recoveryTarget(InstalledIntegrationReceiptMapper.Receipt receipt) {
        return inTenant(receipt.tenantId(),receipt.installationPid(),() -> {
            var registration=registry.registration(receipt.sourceCode()).orElseThrow(InstalledIntegrationService::denied).getKey();
            var identity=installations.findActiveIdentity(receipt.tenantId(),receipt.installationPid());
            if(identity==null)throw denied();
            var principal=new MachinePrincipal(receipt.tenantId(),receipt.installationPid(),receipt.installationPid(),
                    Set.of(registration.requiredScope()),identity.applicationPid(),receipt.installationPid(),null,null);
            return resolve(principal,receipt.sourceCode(),receipt.externalEventId(),receipt.durableEventId());
        });
    }
    void verifyRecoveryEnvelope(Resolved resolved,IntegrationEventEnvelope persisted,InstalledIntegrationReceiptMapper.Receipt receipt) {
        var original=restoreOriginalTime(persisted);
        verifyEnvelope(resolved,original);
        if(!receipt.envelopeSha256().equals(envelopeHash(original)) || !receipt.durableEventId().equals(original.eventId()))throw denied();
    }

    private Resolved resolve(MachinePrincipal principal, String source, String eventId, String durableId) {
        var entry = registry.registration(source).orElseThrow(InstalledIntegrationService::denied);
        Registration registration = entry.getKey();
        var installation = installations.findByTenantAndPid(principal.tenantId(), principal.installationPid());
        if (principal.tenantId() == null || principal.tenantId() <= 0 || installation == null
                || !principal.tenantId().equals(installation.getTenantId())
                || !principal.installationPid().equals(installation.getPid())
                || !"active".equals(installation.getStatus()) || installation.getId() == null
                || !principal.scopes().contains(registration.requiredScope())
                || !scopes.findScopes(principal.tenantId(), installation.getId()).contains(registration.requiredScope()))
            throw denied();
        var identity = installations.findActiveIdentity(principal.tenantId(),principal.installationPid());
        if (identity == null || !Objects.equals(identity.applicationPid(),principal.applicationPid())
                || !Objects.equals(identity.installationId(),installation.getId())) throw denied();
        Map<String,String> configs = new LinkedHashMap<>();
        Map<String,Object> approvedHandlers = new LinkedHashMap<>();
        JsonNode common = null;
        for (String code : List.of(registration.acceptCommand(), registration.processCommand(), registration.resultCommand())) {
            CommandDefinition command = commands.findCurrentByCode(code);
            if (command == null || !principal.tenantId().equals(command.getTenantId())
                    || !code.equals(command.getCode()) || !code.substring(0,code.indexOf(':')).equals(command.getModelCode())
                    || !Boolean.TRUE.equals(command.getIsCurrent())
                    || !Boolean.FALSE.equals(command.getDeletedFlag()) || !"published".equals(command.getStatus())
                    || command.getPluginPid() == null || command.getExecutionConfig() == null) throw denied();
            var owner = owners.findByPid(command.getPluginPid());
            if (owner == null || !principal.tenantId().equals(owner.getTenantId())
                    || !registration.commandOwnerPluginId().equals(owner.getPluginId())
                    || !Boolean.FALSE.equals(owner.getDeletedFlag()) || owner.getManifest() == null
                    || (!registration.providerPluginId().equals(owner.getPluginId())
                        && !owner.getManifest().getDependencies().contains(registration.providerPluginId()))) throw denied();
            JsonNode config = parse(command.getExecutionConfig());
            if (!config.path("permissions").equals(json.valueToTree(List.of(registration.commandPermission())))
                    || !config.path("handler").asText().equals(code)
                    || config.path("handlerParams").path("async").asBoolean(false)) throw denied();
            JsonNode declared = config.path("handlerParams").path("installedIntegration");
            if (!declared.isObject() || !bindingDeclaration(declared)
                    || !source.equals(declared.path("sourceCode").asText())
                    || !registration.capability().equals(declared.path("capability").asText())) throw denied();
            if (declared.has("conflictMessageKey") && (!declared.get("conflictMessageKey").isTextual()
                    || !declared.get("conflictMessageKey").asText().matches("[a-z][a-zA-Z0-9_.-]{2,159}"))) throw denied();
            if (common != null && !common.equals(declared)) throw denied();
            common = declared;
            var handler = handlers.getCommandHandler(code).orElseThrow(InstalledIntegrationService::denied);
            var artifact = plugins.observeLoadedArtifact(handler.getClass()).orElseThrow(InstalledIntegrationService::denied);
            if (!registration.providerPluginId().equals(artifact.pluginId()) || !entry.getValue().equals(artifact.digest())
                    || !handlers.getSecondaryCommandHandlers(code).isEmpty()) throw denied();
            approvedHandlers.put(code,handler);
            configs.put(code, command.getExecutionConfig());
        }
        long bindingRevision;
        Map<String,Object> parameters;
        if(common.has("bindingLookup")) {
            if(bindingLookup==null || registration.serverActorParameter()!=null)throw denied();
            var selected=bindingLookup.resolve(principal,registration.commandOwnerPluginId(),common.get("bindingLookup"));
            if(selected==null)throw denied();
            bindingRevision=selected.revision();parameters=selected.parameters();
        } else {
            JsonNode selected = null;
            Set<String> unique = new HashSet<>();
            for (JsonNode binding : common.path("bindings")) {
                if (!keys(binding).equals(Set.of("installationPid","revision","parameters"))
                        || !binding.path("installationPid").isTextual()
                        || !unique.add(binding.path("installationPid").asText())
                        || !binding.path("revision").isIntegralNumber() || !binding.path("revision").canConvertToLong()
                        || binding.path("revision").asLong() <= 0 || !binding.path("parameters").isObject()) throw denied();
                if (principal.installationPid().equals(binding.path("installationPid").asText())) selected = binding;
            }
            if (selected == null) throw denied();
            @SuppressWarnings("unchecked") Map<String,Object> converted = json.convertValue(selected.get("parameters"), Map.class);
            bindingRevision=selected.get("revision").asLong();parameters=converted;
        }
        if (registration.serverActorParameter() != null) {
            Object actor = parameters.get(registration.serverActorParameter());
            if (!(actor instanceof String pid) || pid.isBlank()) throw denied();
            var user = users.findByPid(pid);
            if (user == null || !pid.equals(user.getPid()) || user.getId() == null || !user.isEnabled()
                    || !user.isAccountNonExpired() || !user.isAccountNonLocked()
                    || !Boolean.FALSE.equals(user.getDeletedFlag())) throw denied();
            var member = members.findByTenantIdAndUserId(principal.tenantId(),user.getId());
            if (member == null || !principal.tenantId().equals(member.getTenantId())
                    || !user.getId().equals(member.getUserId()) || !"active".equals(member.getStatus())
                    || !Boolean.FALSE.equals(member.getDeletedFlag())) throw denied();
        }
        InstalledIntegrationBinding binding = new InstalledIntegrationBinding(principal.tenantId(), principal.applicationPid(),
                principal.installationPid(), source, eventId, durableId, bindingRevision, parameters);
        var previousRegistrations=registry.completedReceiptRegistrations(source);
        var previousReadHashes=new HashSet<String>();
        var readAdditions=registry.completedReceiptProcessReadAdditions(registration,entry.getValue());
        var readFieldAdditions=registry.completedReceiptProcessReadFieldAdditions(registration,entry.getValue());
        var declarations=new HashSet<>(previousRegistrations);declarations.add(registration);
        for(var previous:InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,configs,
                Map.of("accept",registration.acceptCommand(),"process",registration.processCommand(),"result",registration.resultCommand()),
                registry.completedReceiptReadEvolution(registration,entry.getValue()))) {
            for(var declaration:declarations) {
                previousReadHashes.add(commandHash(declaration,previous));
                previousReadHashes.add(scopedCommandHash(declaration,previous,principal.installationPid()));
            }
        }
        for(var previous:InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(
                json,configs,registration.processCommand(),readAdditions,readFieldAdditions,
                registry.completedReceiptProcessSecretReadAddition(registration,entry.getValue()))) {
            for(var declaration:declarations) {
                previousReadHashes.add(commandHash(declaration,previous));
                previousReadHashes.add(scopedCommandHash(declaration,previous,principal.installationPid()));
            }
        }

        // Exact new write declarations may explain old terminal result authority, never pending delivery.
        var capability=registry.completedReceiptProcessCapabilityAddition(registration,entry.getValue());
        if(capability.isPresent()) {
            var bases=new ArrayList<Map<String,String>>();bases.add(configs);
            bases.addAll(InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,configs,registration.processCommand(),
                    readAdditions,readFieldAdditions,registry.completedReceiptProcessSecretReadAddition(registration,entry.getValue())));
            for(var base:bases)for(var previous:InstalledIntegrationCommandFingerprint.beforeProcessCapabilityAddition(
                    json,base,registration.processCommand(),capability.get()))for(var declaration:declarations) {
                previousReadHashes.add(commandHash(declaration,previous));
                previousReadHashes.add(scopedCommandHash(declaration,previous,principal.installationPid()));
            }
        }

        return new Resolved(registration, entry.getValue(), binding, Map.copyOf(configs), Map.copyOf(approvedHandlers), hash(binding),
                scopedCommandHash(registration,configs,principal.installationPid()), commandHash(registration,configs),
                previousRegistrations.stream().flatMap(previous -> java.util.stream.Stream.of(
                        commandHash(previous,configs),scopedCommandHash(previous,configs,principal.installationPid())))
                        .collect(java.util.stream.Collectors.toUnmodifiableSet()),
                Set.copyOf(previousReadHashes),Set.copyOf(previousRegistrations),common.path("conflictMessageKey").asText(null));
    }

    public Optional<ExternalEventIngressExtension.BusinessRequest> prepareBusinessRequest(String source,Map<String,Object> input) {
        return registry.prepareBusinessRequest(source,input);
    }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Acceptance accept(MachinePrincipal principal, String source, IntegrationEventEnvelope envelope) {
        return inTenant(principal.tenantId(), principal.installationPid(), () -> {
            String external = envelope.headers().get("externalEventId");
            String durable = "ext:" + principal.installationPid() + ":" + source + ":" + external;
            Resolved resolved = resolve(principal, source, external, durable);
            if(parse(resolved.configs().get(resolved.registration().processCommand())).path("handlerParams")
                    .has("installedOriginalInputContract"))throw denied();
            verifyEnvelope(resolved, envelope);
            var r = new InstalledIntegrationReceiptMapper.Receipt(principal.tenantId(), principal.installationPid(),
                    source, external, durable, envelopeHash(envelope), resolved.bindingHash(), resolved.commandHash(),
                    resolved.artifact(), null, "accepting");
            if (receipts.claim(r) == 0) {
                var original = receipts.find(r.tenantId(), r.installationPid(), source, external);
                verifyReceipt(resolved, envelope, original, true);
                if (!Set.of("accepted","completed").contains(original.state()) || original.requestPid() == null) throw denied();
                return new Acceptance(original.requestPid(), true);
            }
            Map<String,Object> payload = installedPayload(envelope, external);
            Map<String,Object> data;
            try (var machine = com.auraboot.framework.application.security.MachineDataAccessContext.begin(principal)) {
                data = execute(resolved, resolved.registration().acceptCommand(), payload, null, false, envelope);
            }
            Object record = data.get("recordPid");
            if (!(record instanceof String pid) || !pid.matches("[A-Za-z0-9_-]{1,100}")
                    || !"accepted".equals(data.get("state"))) throw new IllegalStateException("Invalid native acceptance result");
            if (receipts.accepted(r.tenantId(),r.installationPid(),source,external,pid) != 1) throw denied();
            return new Acceptance(pid,false);
        });
    }

    /** Verifies an already accepted event without claiming a receipt or running a command. */
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Acceptance verifyAcceptedReplay(MachinePrincipal principal, String source, IntegrationEventEnvelope envelope) {
        return inTenant(principal.tenantId(), principal.installationPid(), () -> {
            String external = envelope.headers().get("externalEventId");
            String durable = "ext:" + principal.installationPid() + ":" + source + ":" + external;
            Resolved resolved = resolve(principal, source, external, durable);
            if(parse(resolved.configs().get(resolved.registration().processCommand())).path("handlerParams")
                    .has("installedOriginalInputContract"))throw denied();
            verifyEnvelope(resolved, envelope);
            var original = receipts.findSnapshot(principal.tenantId(), principal.installationPid(), source, external);
            if (original == null || !Set.of("accepted", "completed").contains(original.state())
                    || !validRequestPid(original.requestPid()))
                throw new ExternalEventIngressService.IdempotencyConflictException();
            verifyReceipt(resolved, envelope, original, true);
            return new Acceptance(original.requestPid(), true);
        });
    }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public void consume(IntegrationEventEnvelope persisted) {
        IntegrationEventEnvelope envelope = restoreOriginalTime(persisted);
        String installation = envelope.headers().get("installationPid");
        String source = envelope.headers().get("sourceCode");
        String external = envelope.headers().get("externalEventId");
        inTenant(envelope.tenantId(), installation, () -> {
            var r = receipts.find(envelope.tenantId(),installation,source,external);
            if (r == null) throw denied();
            var candidate = registry.registration(source).orElseThrow(InstalledIntegrationService::denied).getKey();
            MachinePrincipal principal = new MachinePrincipal(envelope.tenantId(), installation, installation,
                    Set.of(candidate.requiredScope()), envelope.headers().get("applicationPid"), installation, null, null);
            Resolved resolved = resolve(principal,source,external,r.durableEventId());
            verifyEnvelope(resolved,envelope); verifyReceipt(resolved,envelope,r,false);
            if ("completed".equals(r.state())) return null;
            if (!"accepted".equals(r.state()) || r.requestPid() == null) throw denied();
            try (var machine = com.auraboot.framework.application.security.MachineDataAccessContext.begin(principal)) {
                execute(resolved,candidate.processCommand(),Map.of("requestPid",r.requestPid()),r.requestPid(),false,envelope);
            }
            if (receipts.completed(r.tenantId(),installation,source,external,r.requestPid()) != 1) throw denied();
            return null;
        });
    }

    /** Runs the installed business boundary in the caller transaction without enqueueing work. */
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String,Object> executeSynchronously(MachinePrincipal principal, String source,
            IntegrationEventEnvelope envelope) {
        return executeSynchronouslyWithReceipt(principal, source, envelope).data();
    }

    public record SynchronousResult(Map<String,Object> data, boolean replay) { }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public SynchronousResult executeSynchronouslyWithReceipt(MachinePrincipal principal, String source,
            IntegrationEventEnvelope envelope) {
        return executeSynchronous(principal,source,envelope,null,null);
    }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public SynchronousResult submitOriginals(MachinePrincipal principal,String source,IntegrationEventEnvelope envelope,
            String contractId,java.io.InputStream body) {
        if(contractId==null || body==null)throw denied();
        return executeSynchronous(principal,source,envelope,contractId,body);
    }

    private SynchronousResult executeSynchronous(MachinePrincipal principal,String source,IntegrationEventEnvelope envelope,
            String contractId,java.io.InputStream body) {
        if (principal == null || envelope == null) throw denied();
        return inTenant(principal.tenantId(), principal.installationPid(), () -> {
            String external = envelope.headers().get("externalEventId");
            Resolved resolved = resolve(principal, source, external, envelope.eventId());
            verifyEnvelope(resolved, envelope);
            var process=resolved.registration().processCommand();
            var parameters=parse(resolved.configs().get(process)).path("handlerParams");
            java.util.List<com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter.Original> originals=null;
            if(contractId!=null) {
                var handler=(com.auraboot.framework.plugin.extension.CommandHandlerExtension)resolved.handlers().get(process);
                var contract=handler.installedOriginalInputContract().orElseThrow(InstalledIntegrationService::denied);
                var writer=handler.installedOriginalWriteContract().orElseThrow(InstalledIntegrationService::denied);
                if(registry.originalSubmissionContract(source).filter(contract::equals).isEmpty()
                        || !contractId.equals(contract.id()) || !contractId.equals(parameters.path("installedOriginalInputContract").asText())
                        || !writer.id().equals(parameters.path("installedOriginalWriteContract").asText()))throw denied();
                originals=InstalledOriginalInputScope.descriptors(envelope.payload(),contract);
            } else if(parameters.has("installedOriginalInputContract"))throw denied();
            var receipt = new InstalledIntegrationReceiptMapper.Receipt(principal.tenantId(), principal.installationPid(),
                    source, external, envelope.eventId(), envelopeHash(envelope), resolved.bindingHash(),
                    resolved.commandHash(), resolved.artifact(), null, "accepting");
            if (receipts.claim(receipt) == 0) {
                var original = receipts.find(receipt.tenantId(), receipt.installationPid(), source, external);
                verifyReceipt(resolved, envelope, original, true);
                // Never take over a pending asynchronous request or repeat an unknown write.
                if (!"completed".equals(original.state()) || !validRequestPid(original.requestPid()))
                    throw new ExternalEventIngressService.IdempotencyConflictException();
                if(originals!=null)try(var inputs=InstalledOriginalInputScope.stage(resolved.binding(),contractId,original.requestPid(),originals,body)) {
                    // A replay is successful only after the caller resends the same originals.
                }
                return new SynchronousResult(completedResult(resolved, external, original.requestPid()), true);
            }
            Map<String,Object> payload = installedPayload(envelope, external);
            Map<String,Object> accepted;
            if(originals==null)accepted=execute(resolved,resolved.registration().acceptCommand(),payload,null,false,envelope);
            else try(var machine=com.auraboot.framework.application.security.MachineDataAccessContext.begin(principal)) {
                accepted=execute(resolved,resolved.registration().acceptCommand(),payload,null,false,envelope);
            }
            Object record = accepted.get("recordPid");
            if (!(record instanceof String pid) || !validRequestPid(pid) || !"accepted".equals(accepted.get("state")))
                throw new IllegalStateException("Invalid native acceptance result");
            if (receipts.accepted(receipt.tenantId(), receipt.installationPid(), source, external, pid) != 1) throw denied();
            try (var machine = com.auraboot.framework.application.security.MachineDataAccessContext.begin(principal)) {
                if(originals==null)execute(resolved, process, Map.of("requestPid", pid), pid, false, envelope);
                else try(var inputs=InstalledOriginalInputScope.stage(resolved.binding(),contractId,pid,originals,body)) {
                    execute(resolved, process, Map.of("requestPid", pid), pid, false, envelope);
                }
            }
            Map<String,Object> result = completedResult(resolved, external, pid);
            if (receipts.completed(receipt.tenantId(), receipt.installationPid(), source, external, pid) != 1) throw denied();
            return new SynchronousResult(result, false);
        });
    }

    private Map<String,Object> completedResult(Resolved resolved, String external, String pid) {
        Map<String,Object> result = execute(resolved, resolved.registration().resultCommand(), Map.of("requestId", external), null, true);
        if (!pid.equals(result.get("recordPid")) || !"completed".equals(result.get("state")))
            throw new IllegalStateException("Installed synchronous business result is not complete");
        return Collections.unmodifiableMap(new LinkedHashMap<>(result));
    }

    private Map<String,Object> installedPayload(IntegrationEventEnvelope envelope, String external) {
        if (envelope.payload().containsKey("requestId") && !Objects.equals(external, envelope.payload().get("requestId")))
            throw new IllegalArgumentException("External event id must equal business requestId");
        if (envelope.payload().containsKey("externalSubject"))
            throw new IllegalArgumentException("External subject is host-owned");
        Map<String,Object> payload = new LinkedHashMap<>(envelope.payload());
        payload.put("requestId", external);
        payload.put("externalSubject", Map.of("type", envelope.headers().get("externalSubjectType"),
                "pid", envelope.headers().get("externalSubjectPid")));
        return payload;
    }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String,Object> result(MachinePrincipal principal, String source, String eventId) {
        return inTenant(principal.tenantId(),principal.installationPid(), () -> {
            var r = receipts.findSnapshot(principal.tenantId(),principal.installationPid(),source,eventId);
            if (r == null) throw denied();
            Resolved resolved = resolve(principal,source,eventId,r.durableEventId());
            if (!r.bindingSha256().equals(resolved.bindingHash()) || !commandMatches(resolved,r)
                    || !providerMatches(resolved,r) || !validRequestPid(r.requestPid())) throw denied();
            Map<String,Object> result = new LinkedHashMap<>(execute(resolved,resolved.registration().resultCommand(),Map.of("requestId",eventId),null,true));
            if (!r.requestPid().equals(result.get("recordPid"))) throw denied();
            var observation = receipts.delivery(r.tenantId(),r.durableEventId());
            String delivery = observation == null ? "unavailable" : observation.status();
            if (!Set.of("pending","processing","delivered","failed","unavailable").contains(delivery)) throw denied();
            result.put("deliveryStatus",delivery);
            result.remove("deliveryFailureCode");
            // A queued retry must not hide its preceding failed attempt. Never expose raw last_error.
            if ("failed".equals(delivery) || observation != null && observation.failedAttempt()
                    && Set.of("pending","processing").contains(delivery))
                result.put("deliveryFailureCode","integration_delivery_failed");
            return Collections.unmodifiableMap(result);
        });
    }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public void original(MachinePrincipal principal, String source, String eventId, String contractId,
            Map<String,String> selectors, InstalledOriginalOutput.Sink sink) {
        inTenant(principal.tenantId(),principal.installationPid(),() -> {
            var receipt = receipts.findSnapshot(principal.tenantId(),principal.installationPid(),source,eventId);
            if (receipt == null) throw denied();
            var resolved = resolve(principal,source,eventId,receipt.durableEventId());
            if (!receipt.bindingSha256().equals(resolved.bindingHash()) || !currentCommandMatches(resolved,receipt)
                    || !receipt.providerSha256().equals(resolved.artifact()) || !validRequestPid(receipt.requestPid())) throw denied();
            var contract = registry.originalResultContract(resolved.registration(),resolved.artifact()).orElseThrow(InstalledIntegrationService::denied);
            if (!contract.id().equals(contractId)) throw denied();
            var selected = contract.validate(selectors);
            String command = resolved.registration().resultCommand();
            var before = execute(resolved,command,Map.of("requestId",eventId),null,true);
            if (!receipt.requestPid().equals(before.get("recordPid"))) throw denied();
            try (var output = InstalledOriginalOutput.open(resolved.binding(),contract,receipt.requestPid(),selected,sink)) {
                var result = execute(resolved,command,Map.of("requestId",eventId),null,true);
                if (!receipt.requestPid().equals(result.get("recordPid"))) throw denied();
                output.commit(receipt.requestPid());
            }
            return null;
        });
    }

    private Map<String,Object> execute(Resolved resolved, String code, Map<String,Object> payload, String target, boolean query) {
        return execute(resolved,code,payload,target,query,null);
    }

    private Map<String,Object> execute(Resolved resolved, String code, Map<String,Object> payload, String target,
            boolean query, IntegrationEventEnvelope envelope) {
        CommandExecuteRequest request = new CommandExecuteRequest();
        request.setPayload(payload); request.setTargetRecordPid(target);
        request.setOperationType(query ? "QUERY" : target == null ? "CREATE" : "UPDATE");
        if (code.equals(resolved.registration().processCommand())) {
            JsonNode parameters = parse(resolved.configs().get(code)).path("handlerParams");
            if (target == null || !payload.equals(Map.of("requestPid",target))
                    || parameters.has("targetRecordAction") || parameters.has("targetRecordAuthorization")) throw denied();
            var handler = (com.auraboot.framework.plugin.extension.CommandHandlerExtension) resolved.handlers().get(code);
            @SuppressWarnings("unchecked") Map<String,Object> config = json.convertValue(parse(resolved.configs().get(code)),Map.class);
            if (handler.requiresDslPersistence(code,config,request)) throw denied();
        }
        if (!query) request.setClientRequestId("ii-" + hash(List.of(resolved.binding().durableEventId(),code)).substring(0,48));
        InstalledIntegrationEvent event=envelope==null?null:new InstalledIntegrationEvent(envelope.eventType(),envelope.sequence(),
                envelope.occurredAt(),envelope.headers().get("externalSubjectType"),envelope.headers().get("externalSubjectPid"));
        return InstalledIntegrationExecution.run(code,resolved.configs().get(code),resolved.binding(),query,resolved.handlers().get(code), target, event, envelope==null?null:envelope.payload(), () ->
            MetaContext.runWithExternalCommandPermission(resolved.registration().commandPermission(), () -> {
                CommandExecuteResult result;
                try { result = executor.execute(code,request); }
                catch (com.auraboot.framework.exception.BusinessException failure) {
                    if (code.equals(resolved.registration().acceptCommand())
                            && failure.getCause() instanceof ExternalEventIngressExtension.RequestValidationException invalid)
                        throw new ExternalEventIngressService.InvalidExternalEventException("invalid_business_request",
                                "The business request conflicts with this integration's configured source. Check the listed fields.", invalid.errors());
                    if (code.equals(resolved.registration().acceptCommand()) && resolved.conflictMessageKey() != null
                            && failure.getCause() instanceof com.auraboot.framework.plugin.extension.PluginCommandRejectionException rejection
                            && rejection.code() == com.auraboot.framework.plugin.extension.PluginCommandRejectionException.Code.BUSINESS_RULE_BLOCKED
                            && resolved.conflictMessageKey().equals(rejection.messageKey()))
                        throw new ExternalEventIngressService.IdempotencyConflictException();
                    throw failure;
                }
                if (result == null || !"completed".equals(result.getPhaseReached()) || result.getData() == null)
                    throw new IllegalStateException("Installed command did not complete synchronously");
                return result.getData();
            }));
    }

    static final String ORIGINAL_OCCURRED_AT_HEADER = "externalOccurredAt";

    private IntegrationEventEnvelope restoreOriginalTime(IntegrationEventEnvelope persisted) {
        String value = persisted.headers().get(ORIGINAL_OCCURRED_AT_HEADER);
        if (value == null) return persisted;
        try {
            java.time.Instant original = java.time.Instant.parse(value);
            // PostgreSQL stores timestamps to microseconds. Preserve the exact
            // server-owned event time for receipt verification and business facts.
            java.time.Instant projected = original.plusNanos(500)
                    .truncatedTo(java.time.temporal.ChronoUnit.MICROS);
            if (!persisted.occurredAt().equals(original) && !persisted.occurredAt().equals(projected)) throw denied();
            return new IntegrationEventEnvelope(persisted.schemaVersion(), persisted.eventId(), persisted.eventType(),
                    persisted.source(), persisted.subject(), original, persisted.tenantId(), persisted.correlationId(),
                    persisted.causationId(), persisted.orderingKey(), persisted.sequence(), persisted.payload(), persisted.headers());
        } catch (java.time.DateTimeException failure) {
            throw denied();
        }
    }

    private void verifyEnvelope(Resolved resolved, IntegrationEventEnvelope event) {
        var binding = resolved.binding();
        if (!"1.0".equals(event.schemaVersion()) || event.tenantId() != binding.tenantId()
                || !resolved.registration().eventTypes().contains(event.eventType())
                || !binding.durableEventId().equals(event.eventId())
                || !("open-platform/" + binding.installationPid() + "/" + binding.sourceCode()).equals(event.source())
                || !binding.installationPid().equals(event.headers().get("installationPid"))
                || !Objects.equals(binding.applicationPid(),event.headers().get("applicationPid"))
                || !binding.sourceCode().equals(event.headers().get("sourceCode"))
                || event.headers().get("externalSubjectType") == null || event.headers().get("externalSubjectPid") == null
                || !(event.headers().get("externalSubjectType")+"/"+event.headers().get("externalSubjectPid")).equals(event.subject())
                || !event.subject().equals(event.orderingKey())) throw denied();
    }
    private void verifyReceipt(Resolved resolved, IntegrationEventEnvelope event, InstalledIntegrationReceiptMapper.Receipt r, boolean replay) {
        if (r != null && !r.envelopeSha256().equals(envelopeHash(event))) {
            if (replay) throw new ExternalEventIngressService.IdempotencyConflictException();
            throw denied();
        }
        if (r == null || !r.bindingSha256().equals(resolved.bindingHash())
                || !commandMatches(resolved,r) || !providerMatches(resolved,r)
                || !r.durableEventId().equals(event.eventId())) throw denied();
    }
    private boolean commandMatches(Resolved resolved, InstalledIntegrationReceiptMapper.Receipt receipt) {
        if(currentCommandMatches(resolved,receipt))return true;
        if(!"completed".equals(receipt.state()) || !validRequestPid(receipt.requestPid()))return false;
        return resolved.completedReadPredecessorHashes().contains(receipt.commandSha256())
                || resolved.completedCommandHashes().contains(receipt.commandSha256())
                || resolved.completedRegistrations().stream()
                        .anyMatch(previous -> legacyCommandPrefixMatches(previous,resolved,receipt.commandSha256()));
    }
    private boolean currentCommandMatches(Resolved resolved, InstalledIntegrationReceiptMapper.Receipt receipt) {
        return receipt.commandSha256().equals(resolved.commandHash())
                || receipt.commandSha256().equals(resolved.legacyCommandHash())
                || legacyCommandPrefixMatches(resolved.registration(),resolved,receipt.commandSha256());
    }
    private boolean legacyCommandPrefixMatches(Registration registration, Resolved resolved, String original) {
        return InstalledIntegrationCommandFingerprint.legacyPrefixMatches(json,resolved.configs(),
                resolved.binding().installationPid(),commandHash(registration,resolved.configs()),original,
                candidate -> commandHash(registration,candidate));
    }
    private boolean providerMatches(Resolved resolved, InstalledIntegrationReceiptMapper.Receipt receipt) {
        // Terminal replay never invokes old business code; the current result query is PID-bound.
        return receipt.providerSha256().equals(resolved.artifact())
                || ("completed".equals(receipt.state()) && validRequestPid(receipt.requestPid()));
    }
    private boolean validRequestPid(String pid) {
        return pid != null && pid.matches("[A-Za-z0-9_-]{1,100}");
    }
    private <T> T inTenant(Long tenant, String installation, java.util.function.Supplier<T> work) {
        if (tenant == null || tenant <= 0 || installation == null || !installation.matches("[A-Za-z0-9_-]{1,100}")) throw denied();
        java.util.concurrent.atomic.AtomicReference<T> result = new java.util.concurrent.atomic.AtomicReference<>();
        MetaContext.runWithSnapshot(null, () -> {
            MetaContext.setContext(tenant,0L,"installation:"+installation,"installed-integration");
            result.set(work.get());
        });
        return result.get();
    }
    private JsonNode parse(String value) {
        try { return json.reader().with(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readTree(value); }
        catch (com.fasterxml.jackson.core.JsonProcessingException failure) { throw denied(); }
    }
    private Set<String> keys(JsonNode node) {
        Set<String> result = new HashSet<>(); node.fieldNames().forEachRemaining(result::add); return result;
    }
    private String envelopeHash(IntegrationEventEnvelope event) {
        // Request trace/correlation are transport metadata and can change on a valid retry.
        return hash(List.of(event.schemaVersion(),event.eventId(),event.eventType(),event.source(),event.subject(),
                event.occurredAt().toString(),event.tenantId(),event.orderingKey(),event.sequence(),event.payload(),
                Map.of("applicationPid",event.headers().get("applicationPid"),"installationPid",event.headers().get("installationPid"),
                       "sourceCode",event.headers().get("sourceCode"),"externalEventId",event.headers().get("externalEventId"),
                       "externalSubjectType",event.headers().get("externalSubjectType"),"externalSubjectPid",event.headers().get("externalSubjectPid"))));
    }
    String commandHash(Registration registration,Map<String,String> configs) {
        JsonNode tree=json.valueToTree(registration);
        if(!(tree instanceof com.fasterxml.jackson.databind.node.ObjectNode declaration) || !declaration.has("eventTypes"))
            throw new IllegalStateException("Invalid installed integration registration");
        // Sets have no stable JVM iteration order; preserve legacy record layout and sort only this set.
        declaration.set("eventTypes",json.valueToTree(registration.eventTypes().stream().sorted().toList()));
        return hash(Map.of("registration",declaration,"configs",configs));
    }
    String scopedCommandHash(Registration registration,Map<String,String> configs,String installation) {
        var declaration=(com.fasterxml.jackson.databind.node.ObjectNode)json.valueToTree(registration);
        declaration.set("eventTypes",json.valueToTree(registration.eventTypes().stream().sorted().toList()));
        return hash(Map.of("scheme","installation-command-v1","registration",declaration,
                "configs",InstalledIntegrationCommandFingerprint.scoped(json,configs,installation)));
    }
    private boolean bindingDeclaration(JsonNode declaration) {
        Set<String> fields=keys(declaration);
        boolean inline=fields.equals(Set.of("sourceCode","capability","bindings")) || fields.equals(Set.of("sourceCode","capability","bindings","conflictMessageKey"));
        if(inline)return declaration.path("bindings").isArray() && declaration.path("bindings").size()<=1000;
        boolean lookup=fields.equals(Set.of("sourceCode","capability","bindingLookup")) || fields.equals(Set.of("sourceCode","capability","bindingLookup","conflictMessageKey"));
        return lookup && declaration.path("bindingLookup").isObject();
    }
    String hash(Object value) {
        try { return codec.sha256(json.copy().configure(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS,true).writeValueAsString(value)); }
        catch (com.fasterxml.jackson.core.JsonProcessingException failure) { throw new IllegalStateException("Invalid installed integration value"); }
    }
    private static SecurityException denied() { return new SecurityException("Installed integration binding denied"); }
}
