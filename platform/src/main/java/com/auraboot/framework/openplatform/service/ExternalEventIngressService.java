package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.application.security.ExternalMachineAuthenticator.MachinePrincipal;
import com.auraboot.framework.openplatform.mapper.ApplicationInstallationMapper;
import com.auraboot.framework.openplatform.mapper.OpenApiIdempotencyMapper;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;
import com.auraboot.framework.plugin.extension.integration.ReliableIntegrationAccessor;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.slf4j.MDC;
import org.springframework.dao.CannotSerializeTransactionException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.Supplier;
import java.util.regex.Pattern;

@Service
@RequiredArgsConstructor
public class ExternalEventIngressService {
    private static final Pattern SOURCE_CODE = Pattern.compile("[a-z][a-z0-9-]{2,63}");
    private static final Pattern EVENT_TYPE = Pattern.compile("[a-z][a-z0-9.-]{2,100}");
    private static final Pattern IDEMPOTENCY_KEY = Pattern.compile("[!-~]{8,255}");

    private final ApplicationInstallationMapper installationMapper;
    private final OpenApiIdempotencyMapper idempotencyMapper;
    private final ReliableIntegrationAccessor integrationAccessor;
    private final OpenPlatformSecretCodec secretCodec;
    private final ObjectMapper objectMapper;
    private final OpenApiProtocolHash protocolHash;

    private InstalledIntegrationService installedIntegrations;
    private ExternalIngressNormalizer normalizer;

    @org.springframework.beans.factory.annotation.Autowired
    public void setNormalizer(ExternalIngressNormalizer normalizer) { this.normalizer = normalizer; }


    @org.springframework.beans.factory.annotation.Autowired
    public void setInstalledIntegrations(InstalledIntegrationService installedIntegrations) {
        this.installedIntegrations = installedIntegrations;
    }

    /**
     * The ingress admission unit wraps exactly one domain command execution, and the command
     * pipeline requires a coherent REPEATABLE_READ snapshot (the caller's transaction is
     * preserved, never suspended — CommandExecutionTransaction). A default-isolation
     * transaction here fails that resource isolation contract for every machine integration,
     * so the admission unit itself opens at the same coherent level.
     */
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public IngressResult accept(MachinePrincipal principal, String sourceCode,
                                String idempotencyKey, String rawBody) {
        if (!SOURCE_CODE.matcher(sourceCode).matches()) {
            throw new InvalidExternalEventException("invalid_source_code");
        }
        boolean installed = installedIntegrations != null && installedIntegrations.registered(sourceCode);
        boolean defaultsEnabled = normalizer != null && normalizer.supports(sourceCode);
        if ((!installed && idempotencyKey == null)
                || idempotencyKey != null && !IDEMPOTENCY_KEY.matcher(idempotencyKey).matches()) {
            throw new InvalidExternalEventException("invalid_idempotency_key",
                    "Idempotency-Key must contain 8 to 255 printable ASCII characters when supplied.",
                    java.util.List.of(new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError(
                            "Idempotency-Key", "invalid_value", "Use 8 to 255 printable ASCII characters (no spaces or control characters).")));
        }
        var installation = installationMapper.findByTenantAndPid(
                principal.tenantId(), principal.installationPid());
        if (installation == null || !"active".equals(installation.getStatus())) {
            throw new InvalidExternalEventException("installation_not_active");
        }
        if (installed && defaultsEnabled) {
            var replay = retainedBusinessReplay(principal, installation.getId(), sourceCode, idempotencyKey, rawBody);
            if (replay != null) return replay;
        }
        String callerKey = idempotencyKey;
        String effectiveBody = defaultsEnabled
                ? claimInCurrentSnapshot(() -> normalizer.normalize(principal.tenantId(), installation.getId(), sourceCode, callerKey, rawBody))
                : rawBody;
        ExternalEvent event = installed ? parseInstalled(sourceCode,effectiveBody) : parse(effectiveBody);
        if(idempotencyKey==null) {
            if(!defaultsEnabled && !event.businessRequest())throw new InvalidExternalEventException("invalid_idempotency_key");
            idempotencyKey=(event.businessRequest()?"business:":"event:")+event.id();
        }
        String routeCode = "external-event:" + sourceCode;
        String requestHash = installed && event.businessRequest()
                ? businessRequestHash(rawBody) : secretCodec.sha256(rawBody);
        boolean verifyStoredReplay = false;
        if (defaultsEnabled) {
            try {
                Map<String, Object> input = objectMapper.readValue(rawBody, new com.fasterxml.jackson.core.type.TypeReference<LinkedHashMap<String, Object>>() { });
                // A generated id identifies the event, but the original caller still supplied no id.
                if (event.businessRequest() && !input.containsKey("id")) event = event.withoutCallerId();
                String canonicalHash = secretCodec.sha256(normalizer.canonical(normalizer.fingerprintInput(sourceCode,input)));
                String prior = idempotencyMapper.findRequestHash(principal.tenantId(), installation.getId(), routeCode, idempotencyKey);
                if (!requestHash.equals(prior)) requestHash = canonicalHash;
            } catch (com.fasterxml.jackson.core.JsonProcessingException invalid) {
                throw new InvalidExternalEventException("invalid_event_body");
            }
        }
        String claimKey = idempotencyKey;
        String claimHash = requestHash;
        int claimed = claimInCurrentSnapshot(() -> idempotencyMapper.claim(principal.tenantId(), installation.getId(),
                routeCode, claimKey, claimHash, Instant.now().plusSeconds(86_400)));
        if (claimed == 0) {
            String existingHash = idempotencyMapper.findRequestHash(principal.tenantId(), installation.getId(),
                    routeCode, idempotencyKey);
            boolean normalizedBusinessReplay = installed && defaultsEnabled && event.businessRequest();
            var stored = installed && event.businessRequest()
                    && (normalizedBusinessReplay || !event.callerIdProvided() || !requestHash.equals(existingHash))
                    ? idempotencyMapper.findResponse(principal.tenantId(), installation.getId(), routeCode, idempotencyKey) : null;
            if (event.businessRequest() && !event.callerIdProvided()) {
                // A retry must use the identity committed by the first request, not a new UUID.
                String originalId = completedEventId(stored);
                if (originalId == null) throw new IdempotencyConflictException();
                event = event.withId(originalId);
                verifyStoredReplay = true;
            }
            if (normalizedBusinessReplay || !requestHash.equals(existingHash)) {
                // Verify the existing event-bound receipt without rewriting a completed claim.
                // Older raw hashes also require this verification for formatting-only retries.
                if (!installed || !event.businessRequest()
                        || !event.id().equals(completedEventId(stored))) throw new IdempotencyConflictException();
                verifyStoredReplay = true;
            }
            if (installedIntegrations == null || !installedIntegrations.registered(sourceCode))
                return new IngressResult(event.id(), true);
        }

        IntegrationEventEnvelope envelope = envelope(principal, sourceCode, event, installed);
        InstalledIntegrationService.Acceptance acceptance = null;
        if (verifyStoredReplay) {
            acceptance = installedIntegrations.verifyAcceptedReplay(principal, sourceCode, envelope);
            return new IngressResult(event.id(), true, acceptance.recordPid(), true, event.callerIdProvided());
        }
        if (installedIntegrations != null && installedIntegrations.registered(sourceCode)) {
            acceptance = installedIntegrations.accept(principal,sourceCode,envelope);
        }
        if(event.businessRequest() && (acceptance==null || acceptance.recordPid()==null || acceptance.recordPid().isBlank()))
            throw new IllegalStateException("Business acceptance receipt missing");
        if (acceptance == null || !acceptance.duplicate()) integrationAccessor.enqueue(envelope);
        try {
            int completed = idempotencyMapper.complete(principal.tenantId(), installation.getId(), routeCode,
                    idempotencyKey, requestHash,
                    objectMapper.writeValueAsString(Map.of("eventId", event.id(), "accepted", true)));
            if (acceptance != null && completed != 1) throw new IllegalStateException("External acceptance response was not persisted");
        } catch (com.fasterxml.jackson.core.JsonProcessingException exception) {
            throw new IllegalStateException("Could not persist external event response", exception);
        }
        return new IngressResult(event.id(), acceptance != null && acceptance.duplicate(),
                acceptance == null ? null : acceptance.recordPid(),event.businessRequest(),event.callerIdProvided());
    }

    private static <T> T claimInCurrentSnapshot(Supplier<T> claim) {
        try {
            return claim.get();
        } catch (CannotSerializeTransactionException conflict) {
            // CATCH: only pre-handler admission claims may request rollback and a fresh snapshot.
            throw new ConcurrentAdmissionClaimException(conflict);
        }
    }

    public static final class ConcurrentAdmissionClaimException extends CannotSerializeTransactionException {
        public ConcurrentAdmissionClaimException(CannotSerializeTransactionException cause) {
            super("Concurrent external ingress claim changed the transaction snapshot", cause);
        }
    }

    private IntegrationEventEnvelope envelope(MachinePrincipal principal, String sourceCode, ExternalEvent event, boolean installed) {
        String durableEventId = "ext:" + principal.installationPid() + ":"
                + (installed ? sourceCode+":" : "") + event.id();
        String publicEventType = "external." + sourceCode + "." + event.type() + ".v" + event.schemaVersion();
        String requestId = MDC.get("requestId");
        Map<String, String> traceHeaders = new LinkedHashMap<>(Map.of(
                "applicationPid", principal.applicationPid(),
                "installationPid", principal.installationPid(),
                "sourceCode", sourceCode,
                "externalEventId", event.id()));
        if (installed) {
            traceHeaders.put("externalSubjectType",event.subjectType());
            traceHeaders.put("externalSubjectPid",event.subjectPid());
            traceHeaders.put(InstalledIntegrationService.ORIGINAL_OCCURRED_AT_HEADER,event.occurredAt().toString());
        }
        if (requestId != null && !requestId.isBlank()) {
            traceHeaders.put("requestId", requestId);
        }
        return new IntegrationEventEnvelope(
                "1.0", durableEventId, publicEventType,
                "open-platform/" + principal.installationPid() + "/" + sourceCode,
                event.subjectType() + "/" + event.subjectPid(), event.occurredAt(), principal.tenantId(),
                requestId == null || requestId.isBlank() ? durableEventId : requestId,
                null, event.subjectType() + "/" + event.subjectPid(),
                event.sequence(), event.data(), traceHeaders);
    }

    /** Read-only verification of an already accepted business receipt; never authorize a new legacy execution. */
    private IngressResult retainedBusinessReplay(MachinePrincipal principal, long installationId,
            String sourceCode, String header, String rawBody) {
        try {
            JsonNode root = objectMapper.reader().with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                    .with(com.fasterxml.jackson.core.JsonParser.Feature.STRICT_DUPLICATE_DETECTION).readTree(rawBody);
            if (root == null || !root.isObject() || root.has("type")) return null;
            String callerId = root.path("id").isTextual() ? root.path("id").asText() : null;
            if (normalizer.hasStoredDefaults(principal.tenantId(), installationId, sourceCode, header, callerId)) return null;
            String key = header;
            if (key == null && root.path("id").isTextual()) key = "business:" + root.path("id").asText();
            if (key == null) return null;
            var stored = idempotencyMapper.findResponse(principal.tenantId(), installationId, "external-event:" + sourceCode, key);
            String originalId = completedEventId(stored);
            if (originalId == null) return null;
            ExternalEvent original;
            try { original = parseBusiness(sourceCode, root); }
            catch (InvalidExternalEventException notLegacyBusiness) { return null; }
            if (original.callerIdProvided() && !originalId.equals(original.id())) throw new IdempotencyConflictException();
            var accepted = installedIntegrations.verifyAcceptedReplay(principal, sourceCode,
                    envelope(principal, sourceCode, original.withId(originalId), true));
            if (accepted == null || accepted.recordPid() == null || accepted.recordPid().isBlank())
                throw new IllegalStateException("Business replay receipt missing");
            return new IngressResult(originalId, true, accepted.recordPid(), true, original.callerIdProvided());
        } catch (com.fasterxml.jackson.core.JsonProcessingException invalidJson) { return null; }
    }

    private String businessRequestHash(String rawBody) {
        try { return protocolHash.fingerprint(objectMapper.readTree(rawBody), false); }
        catch (com.fasterxml.jackson.core.JsonProcessingException invalid) {
            throw new InvalidExternalEventException("invalid_business_request");
        }
    }

    private String completedEventId(OpenApiIdempotencyMapper.StoredResponse stored) {
        if (stored == null || !"completed".equals(stored.status())
                || !Integer.valueOf(202).equals(stored.responseStatus()) || stored.responseBody() == null) return null;
        try {
            JsonNode response = objectMapper.readTree(stored.responseBody());
            if (response == null || !response.path("eventId").isTextual()
                    || !response.path("eventId").asText().matches("[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}")
                    || !response.path("accepted").isBoolean() || !response.path("accepted").booleanValue()) return null;
            return response.path("eventId").asText();
        } catch (com.fasterxml.jackson.core.JsonProcessingException invalid) {
            throw new IllegalStateException("Invalid stored external event response", invalid);
        }
    }

    private ExternalEvent parseInstalled(String sourceCode,String rawBody) {
        try {
            JsonNode root = objectMapper.reader().with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                    .with(com.fasterxml.jackson.core.JsonParser.Feature.STRICT_DUPLICATE_DETECTION).readTree(rawBody);
            if(root!=null && root.isObject() && !root.has("type"))return parseBusiness(sourceCode,root);
            if (root == null || !root.isObject() || !keys(root).equals(java.util.Set.of(
                    "id","type","schemaVersion","occurredAt","subject","sequence","data")))
                throw new InvalidExternalEventException("invalid_event_body");
            for (String field : java.util.List.of("id","type","occurredAt"))
                if (!root.path(field).isTextual()) throw new InvalidExternalEventException("invalid_"+field);
            if (!root.path("schemaVersion").isIntegralNumber() || !root.path("schemaVersion").canConvertToInt()
                    || root.path("schemaVersion").asInt() < 1) throw new InvalidExternalEventException("invalid_schema_version");
            if (!root.path("sequence").isIntegralNumber() || !root.path("sequence").canConvertToLong()
                    || root.path("sequence").asLong() < 0) throw new InvalidExternalEventException("invalid_sequence");
            JsonNode subject = root.path("subject");
            if (!subject.isObject() || !keys(subject).equals(java.util.Set.of("type","pid"))
                    || !subject.path("type").isTextual() || !subject.path("pid").isTextual())
                throw new InvalidExternalEventException("invalid_subject");
            // Reuse existing length, event code, Instant and payload checks after exact typing.
            return parse(objectMapper.writeValueAsString(root));
        } catch (InvalidExternalEventException failure) { throw failure; }
        catch (com.fasterxml.jackson.core.JsonProcessingException failure) {
            throw new InvalidExternalEventException("invalid_event_body");
        }
    }

    private ExternalEvent parseBusiness(String sourceCode,JsonNode root) {
        if(!java.util.Set.of("id","occurredAt","data").containsAll(keys(root))
                || !root.has("occurredAt") || !root.path("occurredAt").isTextual()
                || !root.path("occurredAt").asText().endsWith("Z") || !root.path("data").isObject()
                || root.has("id") && (!root.path("id").isTextual() || !root.path("id").asText().matches("[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}")))
            throw new InvalidExternalEventException("invalid_business_request");
        try {
            @SuppressWarnings("unchecked") Map<String,Object> input=objectMapper.convertValue(root,LinkedHashMap.class);
            var prepared=installedIntegrations.prepareBusinessRequest(sourceCode,input)
                    .orElseThrow(()->new InvalidExternalEventException("business_contract_not_registered"));
            if(!Instant.parse(root.path("occurredAt").asText()).equals(prepared.occurredAt()))
                throw new InvalidExternalEventException("invalid_business_request");
            String prefix="external."+sourceCode+".";String type=prepared.eventType();
            if(!type.startsWith(prefix))throw new SecurityException("Business event source denied");
            int suffix=type.lastIndexOf(".v");
            return new ExternalEvent(root.has("id")?root.path("id").asText():java.util.UUID.randomUUID().toString(),
                    type.substring(prefix.length(),suffix),Integer.parseInt(type.substring(suffix+2)),prepared.occurredAt(),
                    prepared.subjectType(),prepared.subjectPid(),0,prepared.payload(),true,root.has("id"));
        } catch(DateTimeParseException | IllegalArgumentException invalid) {throw new InvalidExternalEventException("invalid_business_request");}
    }

    private java.util.Set<String> keys(JsonNode node) {
        java.util.Set<String> result = new java.util.HashSet<>();node.fieldNames().forEachRemaining(result::add);return result;
    }

    private ExternalEvent parse(String rawBody) {
        try {
            JsonNode root = objectMapper.readTree(rawBody);
            String id = requiredText(root, "id", 160);
            String type = requiredText(root, "type", 100);
            if (!EVENT_TYPE.matcher(type).matches()) {
                throw new InvalidExternalEventException("invalid_event_type");
            }
            int schemaVersion = root.path("schemaVersion").asInt(0);
            if (schemaVersion < 1) {
                throw new InvalidExternalEventException("invalid_schema_version");
            }
            Instant occurredAt = Instant.parse(requiredText(root, "occurredAt", 64));
            JsonNode subject = root.path("subject");
            String subjectType = requiredText(subject, "type", 80);
            String subjectPid = requiredText(subject, "pid", 160);
            long sequence = root.path("sequence").asLong(0);
            if (sequence < 0) {
                throw new InvalidExternalEventException("invalid_sequence");
            }
            JsonNode dataNode = root.path("data");
            if (!dataNode.isObject()) {
                throw new InvalidExternalEventException("invalid_data");
            }
            @SuppressWarnings("unchecked")
            Map<String, Object> data = objectMapper.convertValue(dataNode, LinkedHashMap.class);
            return new ExternalEvent(id, type, schemaVersion, occurredAt, subjectType, subjectPid,
                    sequence, data);
        } catch (InvalidExternalEventException exception) {
            throw exception;
        } catch (DateTimeParseException exception) {
            throw new InvalidExternalEventException("invalid_occurred_at");
        } catch (Exception exception) {
            throw new InvalidExternalEventException("invalid_event_body");
        }
    }

    private String requiredText(JsonNode node, String field, int maxLength) {
        String value = node.path(field).asText(null);
        if (value == null || value.isBlank() || value.length() > maxLength) {
            throw new InvalidExternalEventException("invalid_" + field);
        }
        return value;
    }

    private record ExternalEvent(String id, String type, int schemaVersion, Instant occurredAt,
                                 String subjectType, String subjectPid, long sequence,
                                 Map<String, Object> data,boolean businessRequest,boolean callerIdProvided) {
        ExternalEvent(String id,String type,int schemaVersion,Instant occurredAt,String subjectType,String subjectPid,
                      long sequence,Map<String,Object> data) {
            this(id,type,schemaVersion,occurredAt,subjectType,subjectPid,sequence,data,false,true);
        }
        ExternalEvent withoutCallerId() {
            return new ExternalEvent(id,type,schemaVersion,occurredAt,subjectType,subjectPid,sequence,data,businessRequest,false);
        }
        ExternalEvent withId(String retainedId) {
            return new ExternalEvent(retainedId,type,schemaVersion,occurredAt,subjectType,subjectPid,sequence,data,businessRequest,callerIdProvided);
        }
    }

    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public record IngressResult(String eventId, boolean duplicate, String recordPid,
                                @com.fasterxml.jackson.annotation.JsonIgnore boolean businessRequest,
                                @com.fasterxml.jackson.annotation.JsonIgnore boolean callerIdProvided) {
        public IngressResult(String eventId,boolean duplicate,String recordPid){this(eventId,duplicate,recordPid,false,true);}
        public IngressResult(String eventId, boolean duplicate) { this(eventId,duplicate,null); }
        public Map<String,Object> publicReceipt() {
            var result=new LinkedHashMap<String,Object>();
            result.put("eventId",eventId);
            if(recordPid!=null)result.put("recordPid",recordPid);
            if(!businessRequest)result.put("duplicate",duplicate);
            else if(recordPid==null || recordPid.isBlank())throw new IllegalStateException("Business acceptance receipt missing");
            return java.util.Collections.unmodifiableMap(result);
        }
    }

    public static class InvalidExternalEventException extends RuntimeException {
        private final String code;
        private final java.util.List<com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError> errors;
        private final String explanation;
        private final String messageKey;
        public InvalidExternalEventException(String code) {
            this(code, "Request validation failed. Check the field constraints in the API documentation.",
                    java.util.List.of(new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError(
                            fieldFor(code), code, "The supplied value is missing, invalid or not supported.")));
        }
        public InvalidExternalEventException(String code, String explanation,
                java.util.List<com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError> errors) {
            this(code, code, explanation, errors);
        }
        public InvalidExternalEventException(String code, String messageKey, String explanation,
                java.util.List<com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError> errors) {
            super(code); this.code = code; this.explanation = explanation; this.errors = java.util.List.copyOf(errors);
            this.messageKey = messageKey;
        }
        public String code() { return code; }
        public String explanation() { return explanation; }
        public String messageKey() { return messageKey; }
        public java.util.List<com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError> errors() { return errors; }
        private static String fieldFor(String code) {
            return switch (code) {
                case "invalid_idempotency_key" -> "Idempotency-Key";
                case "invalid_source_code" -> "sourceCode";
                case "invalid_schema_version" -> "schemaVersion";
                case "invalid_occurred_at" -> "occurredAt";
                case "invalid_sequence" -> "sequence";
                case "invalid_id" -> "id";
                case "invalid_event_type", "invalid_type" -> "type";
                case "invalid_subject", "invalid_pid" -> "subject";
                case "invalid_data" -> "data";
                default -> "$";
            };
        }
    }

    public static class IdempotencyConflictException extends RuntimeException {
    }
}
