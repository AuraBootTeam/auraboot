package com.auraboot.framework.openplatform.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/** Pure fingerprint algorithm checks; no persistence or delivery claim. */
class InstalledIntegrationCommandFingerprintTest {
    @Test void orderedReadEvolutionKeepsEveryUndeclaredByteOfAuthority() throws Exception {
        var previous=commands(config("own"));
        for(String code:previous.keySet()) {
            var root=(ObjectNode)json.readTree(previous.get(code));
            var grant=((ObjectNode)root.get("handlerParams")).putObject("installedMachineData").putObject("native_source");
            grant.putArray("read").add("pid").add("value");grant.putArray("update").add("value");
            previous.put(code,root.toString());
        }
        var current=new LinkedHashMap<>(previous);
        for(String code:current.keySet()) {
            var root=(ObjectNode)json.readTree(current.get(code));
            ((ArrayNode)root.at("/handlerParams/installedMachineData/native_source/read")).add("source_identity");
            if(code.equals("result"))((ObjectNode)root.get("handlerParams")).put("installedOriginalResultContract","test.original.v1");
            current.put(code,root.toString());
        }
        var phases=Map.of("accept","accept","process","process","result","result");
        var flag=new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.CompletedReadEvolution(Map.of(),"test.original.v1");
        var reads=new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.CompletedReadEvolution(Map.of(
                "accept",Map.of("native_source",java.util.Set.of("source_identity")),
                "process",Map.of("native_source",java.util.Set.of("source_identity")),
                "result",Map.of("native_source",java.util.Set.of("source_identity"))),null);
        var chain=List.of(flag,reads);
        var candidates=InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,current,phases,chain);
        assertEquals(2,candidates.size());assertEquals(previous,candidates.getLast());
        // No removal combinations or omission of undeclared settings/writes are accepted.
        for(String command:current.keySet()) {
            var changed=new LinkedHashMap<>(current);var root=(ObjectNode)json.readTree(changed.get(command));
            ((ObjectNode)root.at("/handlerParams/installedMachineData/native_source")).putArray("delete").add("value");
            changed.put(command,root.toString());
            assertFalse(InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,changed,phases,chain).contains(previous));
        }
        assertTrue(InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,current,phases,List.of(flag,flag)).isEmpty());
        assertTrue(InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,previous,phases,chain).isEmpty());
    }
    @Test void processRequestReadEvolutionCannotDropWriterOrUnknownSettings() throws Exception {
        var previous=Map.of("accept",config("inst"),"process",config("inst"),"result",config("inst"));
        var root=(ObjectNode)json.readTree(previous.get("process"));
        ((ObjectNode)root.get("handlerParams")).put("installedRequestDataAuthorization",true);
        var current=new LinkedHashMap<>(previous);current.put("process",root.toString());
        var step=new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.CompletedReadEvolution(
                Map.of(),null,java.util.Set.of("installedRequestDataAuthorization"));
        var phases=Map.of("accept","accept","process","process","result","result");
        assertEquals(List.of(previous),InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,current,phases,List.of(step)));
        ((ObjectNode)root.get("handlerParams")).put("installedOriginalWriteContract","unrelated.writer.v1");current.put("process",root.toString());
        assertFalse(InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,current,phases,List.of(step)).contains(previous));
        assertThrows(IllegalArgumentException.class,()->new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.CompletedReadEvolution(
                Map.of(),null,java.util.Set.of("installedOriginalWriteContract")));
    }
    @Test void processReadModelsRemoveOnlyTheirReadGrantAndExactTarget() throws Exception {
        var previous=new LinkedHashMap<>(Map.of("accept",config("inst"),"process",config("inst"),"result",config("inst")));
        var old=(ObjectNode)json.readTree(previous.get("process"));old.putArray("targetModels").add("requests");
        ((ObjectNode)old.get("handlerParams")).putObject("installedMachineData").putObject("requests").putArray("read").add("pid");
        previous.put("process",old.toString());var root=old.deepCopy();
        ((ArrayNode)root.path("targetModels")).add("originals");
        ((ObjectNode)root.path("handlerParams").path("installedMachineData")).putObject("originals").putArray("read").add("pid").add("file");
        ((ObjectNode)root.path("handlerParams")).put("installedFileReadAuthorization",true).put("installedRequestDataAuthorization",true);
        var current=new LinkedHashMap<>(previous);current.put("process",root.toString());
        var step=new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.CompletedReadEvolution(
                Map.of(),null,java.util.Set.of("installedFileReadAuthorization","installedRequestDataAuthorization"),java.util.Set.of("originals"));
        var phases=Map.of("accept","accept","process","process","result","result");
        assertEquals(List.of(previous),InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,current,phases,List.of(step)));
        ((ObjectNode)root.at("/handlerParams/installedMachineData/originals")).putArray("create").add("file");
        current.put("process",root.toString());assertTrue(InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,current,phases,List.of(step)).isEmpty());
    }
    @Test void readEvolutionPinsUnrelatedTargetsAndRequiresTrueReadPolicy() throws Exception {
        var previous=commands(config("inst"));var root=(ObjectNode)json.readTree(previous.get("process"));
        ((ObjectNode)root.get("handlerParams")).put("installedFileReadAuthorization",false);
        var current=new LinkedHashMap<>(previous);current.put("process",root.toString());
        var step=new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.CompletedReadEvolution(
                Map.of(),null,java.util.Set.of("installedFileReadAuthorization"));
        assertTrue(InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,current,Map.of("accept","accept","process","process","result","result"),List.of(step)).isEmpty());
        ((ObjectNode)root.get("handlerParams")).put("installedFileReadAuthorization",true);root.putArray("targetModels").add("unrelated");current.put("process",root.toString());
        assertFalse(InstalledIntegrationCommandFingerprint.beforeReadEvolution(json,current,Map.of("accept","accept","process","process","result","result"),List.of(step)).contains(previous));
    }
    private final ObjectMapper json = new ObjectMapper();

    private String config(String... installations) throws Exception {
        var root = json.createObjectNode();
        root.put("handler", "fixed-handler");
        root.putArray("permissions").add("business.write");
        root.put("description", "中文\\\" bindings: [ not an array ]");
        var declaration = root.putObject("handlerParams").putObject("installedIntegration");
        declaration.put("sourceCode", "source");
        declaration.put("capability", "capability");
        ArrayNode bindings = declaration.putArray("bindings");
        for (String installation : installations) bindings.addObject().put("installationPid", installation)
                .put("revision", 1).putObject("parameters").put("connectionPid", installation + "-connection");
        return json.writeValueAsString(root);
    }

    private Map<String, String> commands(String config) {
        var result = new LinkedHashMap<String, String>();
        for (String command : List.of("accept", "process", "result")) result.put(command, config);
        return result;
    }

    @Test void exactProcessReadFieldsReconstructAnExistingMutatingGrantOnly() throws Exception {
        var original=commands(config("own"));
        var root=(ObjectNode)json.readTree(original.get("process"));
        var source=((ObjectNode)root.get("handlerParams")).putObject("installedMachineData").putObject("native_source");
        source.putArray("read").add("pid").add("tenant_id").add("value");source.putArray("update").add("value");
        original.put("process",root.toString());
        ((ArrayNode)source.get("read")).add("closed").add("project").add("organization_snapshot");
        var current=new LinkedHashMap<>(original);current.put("process",root.toString());
        var candidates=InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,current,"process",java.util.Set.of(),
                Map.of("native_source",java.util.Set.of("closed","project","organization_snapshot")));
        assertEquals(1,candidates.size());
        assertEquals(InstalledIntegrationCommandFingerprint.scoped(json,original,"own"),
                InstalledIntegrationCommandFingerprint.scoped(json,candidates.getFirst(),"own"));
        assertEquals(current.get("accept"),candidates.getFirst().get("accept"));
        assertEquals(current.get("result"),candidates.getFirst().get("result"));
        assertEquals(List.of("value"),json.convertValue(json.readTree(candidates.getFirst().get("process"))
                .at("/handlerParams/installedMachineData/native_source/update"),List.class));
    }

    @Test void missingEmptyOverlappingOrUnboundedReadFieldDeclarationsHaveNoPredecessor() throws Exception {
        var root=(ObjectNode)json.readTree(config("own"));
        var grant=((ObjectNode)root.get("handlerParams")).putObject("installedMachineData").putObject("native_source");
        grant.putArray("read").add("pid").add("value").add("project");
        var configs=commands(config("own"));configs.put("process",root.toString());
        for(var declaration:List.of(Map.of("missing",java.util.Set.of("project")),Map.of("native_source",java.util.Set.<String>of()),
                Map.of("native_source",java.util.Set.of("absent")),Map.of("native_source",java.util.Set.of("pid","value","project")),
                Map.of("native_source",java.util.Set.of("*")))) {
            assertTrue(InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,configs,"process",java.util.Set.of(),declaration).isEmpty());
        }
        assertTrue(InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,configs,"process",java.util.Set.of("native_source"),
                Map.of("native_source",java.util.Set.of("project"))).isEmpty());
    }

    private String digest(Map<String, String> configs) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(json.writeValueAsBytes(configs)));
        } catch (java.security.NoSuchAlgorithmException | java.io.IOException failure) {
            throw new AssertionError(failure);
        }
    }

    private boolean legacy(Map<String, String> current, Map<String, String> original, String installation) {
        return InstalledIntegrationCommandFingerprint.legacyPrefixMatches(json, current, installation,
                digest(current), digest(original), this::digest);
    }

    @Test void scopedAuthorityIgnoresOtherBindingsButPinsTheSelectedBindingAndCommand() throws Exception {
        var original = InstalledIntegrationCommandFingerprint.scoped(json, commands(config("own")), "own");
        assertEquals(original, InstalledIntegrationCommandFingerprint.scoped(json,
                commands(config("other-before", "own", "other-after")), "own"));
        var changed = (ObjectNode) json.readTree(config("own", "other"));
        var selected = (ObjectNode) changed.at("/handlerParams/installedIntegration/bindings/0");
        selected.put("revision", 2);
        assertNotEquals(original, InstalledIntegrationCommandFingerprint.scoped(json,
                commands(changed.toString()), "own"));
        changed = (ObjectNode) json.readTree(config("own"));
        changed.put("handler", "substituted");
        assertNotEquals(original, InstalledIntegrationCommandFingerprint.scoped(json,
                commands(changed.toString()), "own"));
        changed = (ObjectNode) json.readTree(config("own"));
        changed.putArray("permissions").add("different.permission");
        assertNotEquals(original, InstalledIntegrationCommandFingerprint.scoped(json,
                commands(changed.toString()), "own"));
    }

    @Test void legacySuffixProjectionPreservesCompactSpacedAndPrettyJsonExactly() throws Exception {
        for (int format = 0; format < 3; format++) {
            String old = config("before", "own");
            String current = config("before", "own", "appended", "another-appended");
            if (format == 1) {
                old = old.replace(":", ": ").replace(",", ", ");
                current = current.replace(":", ": ").replace(",", ", ");
            } else if (format == 2) {
                old = json.writerWithDefaultPrettyPrinter().writeValueAsString(json.readTree(old));
                current = json.writerWithDefaultPrettyPrinter().writeValueAsString(json.readTree(current));
            }
            assertTrue(legacy(commands(current), commands(old), "own"), "format " + format);
        }
    }

    @Test void legacyCannotRemoveTheSelectedInstallationOrReorderEarlierBindings() throws Exception {
        assertFalse(legacy(commands(config("before", "own", "after")), commands(config("before")), "own"));
        assertFalse(legacy(commands(config("own", "before", "after")), commands(config("before", "own")), "own"));
    }

    @Test void legacyCannotAcceptChangedEarlierAuthorityOrDifferentCommandBytes() throws Exception {
        var original = commands(config("own"));
        String current = config("own", "after");
        assertFalse(legacy(commands(current.replace("fixed-handler", "substituted")), original, "own"));
        assertFalse(legacy(commands(current.replace("own-connection", "another-connection")), original, "own"));
        assertFalse(legacy(commands(current.replace("business.write", "business.admin")), original, "own"));
        var inconsistent = commands(current);
        inconsistent.put("result", config("own", "different-after"));
        assertFalse(legacy(inconsistent, original, "own"));
    }

    @Test void missingDuplicateAndMalformedSelectedBindingsAreRejected() throws Exception {
        for (String value : List.of(config("other"), config("own", "own"), config())) {
            assertThrows(IllegalArgumentException.class,
                    () -> InstalledIntegrationCommandFingerprint.scoped(json, commands(value), "own"));
        }
        assertThrows(IllegalArgumentException.class, () -> InstalledIntegrationCommandFingerprint.scoped(json,
                commands(config("own") + " {}"), "own"));
    }

    @Test void lookupConfigurationRemainsPinnedAndHasNoInlineLegacyAncestry() throws Exception {
        var root = (ObjectNode) json.readTree(config("own"));
        var declaration = (ObjectNode) root.at("/handlerParams/installedIntegration");
        declaration.remove("bindings");
        declaration.putObject("bindingLookup").put("reader", "owned-reader");
        var original = InstalledIntegrationCommandFingerprint.scoped(json, commands(root.toString()), "own");
        ((ObjectNode) declaration.get("bindingLookup")).put("reader", "another-reader");
        assertNotEquals(original, InstalledIntegrationCommandFingerprint.scoped(json, commands(root.toString()), "own"));
        assertFalse(legacy(commands(root.toString()), commands(config("own")), "own"));
    }

    @Test void arbitraryOrInvalidOriginalDigestIsNeverAnAuthority() throws Exception {
        var current = commands(config("own", "other"));
        for (String original : List.of("changed", "a".repeat(64))) {
            assertFalse(InstalledIntegrationCommandFingerprint.legacyPrefixMatches(json, current, "own",
                    digest(current), original, this::digest));
        }
    }
    @Test void processReadPredecessorPreservesOtherCommandsAndExistingGrants() throws Exception {
        var old=commands(config("own"));var process=(ObjectNode)json.readTree(old.get("process"));
        var grants=((ObjectNode)process.get("handlerParams")).putObject("installedMachineData");
        grants.putObject("existing_model").putArray("read").add("pid");old.put("process",process.toString());
        grants.putObject("new_model").putArray("read").add("pid").add("tenant_id");var current=new LinkedHashMap<>(old);
        current.put("process",process.toString());var exactCurrent=current.get("process");
        var previous=InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,current,"process",java.util.Set.of("new_model"));
        assertEquals(1,previous.size());assertEquals(old.get("accept"),previous.getFirst().get("accept"));
        assertEquals(old.get("result"),previous.getFirst().get("result"));
        assertEquals(InstalledIntegrationCommandFingerprint.scoped(json,old,"own"),
                InstalledIntegrationCommandFingerprint.scoped(json,previous.getFirst(),"own"));
        assertEquals(exactCurrent,current.get("process"));
    }

    @Test void firstReadScopeCanProveTheOldAbsentContainerWithoutDroppingOtherSettings() throws Exception {
        var old=commands(config("own"));var current=new LinkedHashMap<>(old);var process=(ObjectNode)json.readTree(old.get("process"));
        ((ObjectNode)process.get("handlerParams")).putObject("installedMachineData")
                .putObject("new_model").putArray("read").add("pid");current.put("process",process.toString());
        var previous=InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,current,"process",java.util.Set.of("new_model"));
        assertEquals(2,previous.size());var original=InstalledIntegrationCommandFingerprint.scoped(json,old,"own");
        assertTrue(previous.stream().anyMatch(p->original.equals(InstalledIntegrationCommandFingerprint.scoped(json,p,"own"))));
        assertTrue(InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,current,"process",java.util.Set.of()).isEmpty());
        assertTrue(InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,current,"process",java.util.Set.of("absent_model")).isEmpty());
    }

    @Test void malformedReadOrAnyWriteOnTheDeclaredAdditionDoesNotProduceCompatibility() throws Exception {
        for(String access:List.of("{}","{\"read\":[]}","{\"read\":[1]}","{\"read\":[\"*\"]}",
                "{\"read\":[\"pid\",\"pid\"]}","{\"read\":[\"pid\"],\"update\":[\"value\"]}","{\"read\":[\"pid\"],\"filter\":{}}")) {
            var commands=commands(config("own"));var process=(ObjectNode)json.readTree(commands.get("process"));
            ((ObjectNode)process.get("handlerParams")).putObject("installedMachineData").set("new_model",json.readTree(access));
            commands.put("process",process.toString());
            assertTrue(InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,commands,"process",java.util.Set.of("new_model")).isEmpty(),access);
        }
    }

    @Test void explicitScopedSecretReadPredecessorPinsAllOtherAuthority() throws Exception {
        var original=commands(config("own"));var node=(ObjectNode)json.readTree(original.get("process"));
        var params=(ObjectNode)node.get("handlerParams");params.put("tenantSecretRead",true);
        params.putArray("tenantSecretFields").add("appSecret").add("password");params.putArray("tenantSecretServiceTypes").add("integration");
        params.putObject("installedMachineData").putObject("native_order").putArray("update").add("quantity");
        var current=new LinkedHashMap<>(original);current.put("process",node.toString());
        assertTrue(InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,current,"process",java.util.Set.of(),Map.of(),false).isEmpty());
        var candidates=InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,current,"process",java.util.Set.of(),Map.of(),true);
        assertEquals(1,candidates.size());var previous=json.readTree(candidates.getFirst().get("process"));
        assertFalse(previous.at("/handlerParams").has("tenantSecretRead"));
        assertEquals(node.at("/handlerParams/installedMachineData"),previous.at("/handlerParams/installedMachineData"));
        assertEquals(current.get("accept"),candidates.getFirst().get("accept"));assertEquals(current.get("result"),candidates.getFirst().get("result"));
        params.put("tenantSecretFields","*");current.put("process",node.toString());
        assertTrue(InstalledIntegrationCommandFingerprint.beforeProcessReadAdditions(json,current,"process",java.util.Set.of(),Map.of(),true).isEmpty());
    }
    @Test void exactCreateSecretAndReadContractAdditionPreservesOnlyTheKnownProcessPredecessor() throws Exception {
        var original=commands(config("own"));
        var root=(ObjectNode)json.readTree(original.get("process"));
        var params=(ObjectNode)root.get("handlerParams");
        var grant=params.putObject("installedMachineData").putObject("native_receipt");
        grant.putArray("read").add("pid").add("quantity");original.put("process",root.toString());
        grant.putArray("create").add("quantity").add("source_ref");
        params.put("tenantSecretRead",true);params.putArray("tenantSecretServiceTypes").add("integration");params.putArray("tenantSecretFields").add("password");
        var withoutPolicy=new LinkedHashMap<>(original);withoutPolicy.put("process",root.toString());
        params.putArray("receiptReadContracts").addObject().put("connectionPid","own-connection");
        var current=new LinkedHashMap<>(original);current.put("process",root.toString());
        var declaration=new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.CompletedProcessCapabilityAddition(
                Map.of("native_receipt",java.util.Set.of("quantity","source_ref")),java.util.Set.of("integration"),java.util.Set.of("password"),java.util.Set.of("receiptReadContracts"));
        var expected=InstalledIntegrationCommandFingerprint.scoped(json,original,"own");
        var candidates=InstalledIntegrationCommandFingerprint.beforeProcessCapabilityAddition(json,current,"process",declaration);
        assertEquals(2,candidates.size());
        assertTrue(candidates.stream().anyMatch(c->expected.equals(InstalledIntegrationCommandFingerprint.scoped(json,c,"own"))));
        assertTrue(candidates.stream().anyMatch(c->InstalledIntegrationCommandFingerprint.scoped(json,withoutPolicy,"own")
                .equals(InstalledIntegrationCommandFingerprint.scoped(json,c,"own"))));
        for(String mutation:List.of("extra-create","missing-create","extra-secret","other-service","old-read","undeclared-setting","handler","accept","result","selected-binding","invalid-policy")) {
            var changed=new LinkedHashMap<>(current);var value=(ObjectNode)json.readTree(changed.get("process"));var hp=(ObjectNode)value.get("handlerParams");
            switch(mutation) {
                case "extra-create" -> ((ArrayNode)hp.at("/installedMachineData/native_receipt/create")).add("arbitrary");
                case "missing-create" -> ((ArrayNode)hp.at("/installedMachineData/native_receipt/create")).remove(0);
                case "extra-secret" -> ((ArrayNode)hp.get("tenantSecretFields")).add("arbitrary");
                case "other-service" -> hp.putArray("tenantSecretServiceTypes").add("other");
                case "old-read" -> ((ArrayNode)hp.at("/installedMachineData/native_receipt/read")).add("arbitrary");
                case "undeclared-setting" -> hp.put("undeclared",true);
                case "handler" -> value.put("handler","different");
                case "accept" -> changed.put("accept",changed.get("accept").replace("business.write","business.admin"));
                case "result" -> changed.put("result",changed.get("result").replace("fixed-handler","different"));
                case "selected-binding" -> ((ObjectNode)hp.at("/installedIntegration/bindings/0")).put("revision",2);
                case "invalid-policy" -> hp.put("receiptReadContracts","unbounded");
            }
            changed.put("process",value.toString());
            assertFalse(InstalledIntegrationCommandFingerprint.beforeProcessCapabilityAddition(json,changed,"process",declaration).stream()
                    .anyMatch(c->expected.equals(InstalledIntegrationCommandFingerprint.scoped(json,c,"own"))),mutation);
        }
        assertTrue(InstalledIntegrationCommandFingerprint.beforeProcessCapabilityAddition(json,current,"process",null).isEmpty());
    }

}
