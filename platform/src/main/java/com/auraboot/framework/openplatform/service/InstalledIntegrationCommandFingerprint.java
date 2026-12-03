package com.auraboot.framework.openplatform.service;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import java.io.IOException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/** Fingerprints command authority without coupling independent installation bindings. */
final class InstalledIntegrationCommandFingerprint {
    private static final String BINDINGS = "/handlerParams/installedIntegration/bindings";
    // Cache only digests and verdicts, never command configurations or credentials.
    private static final Cache<LegacyKey, Boolean> LEGACY = Caffeine.newBuilder()
            .maximumSize(2048).expireAfterAccess(Duration.ofMinutes(30)).build();

    private InstalledIntegrationCommandFingerprint() {}

    /** Exact ordered predecessors, not the power set of read grants. Unknown settings remain hashed. */
    static List<Map<String,String>> beforeReadEvolution(ObjectMapper json,Map<String,String> configs,
            Map<String,String> phases,List<com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.CompletedReadEvolution> steps) {
        if(steps==null || steps.size()>4 || steps.isEmpty() || !phases.keySet().equals(java.util.Set.of("accept","process","result"))
                || new java.util.HashSet<>(phases.values()).size()!=3 || !configs.keySet().containsAll(phases.values()))return List.of();
        var previous=new LinkedHashMap<>(configs);var candidates=new ArrayList<Map<String,String>>();
        for(var step:steps) {
            if(step==null)return List.of();
            for(var entry:step.readFieldsByPhase().entrySet()) {
                String code=phases.get(entry.getKey());var config=object(json,previous.get(code));
                for(var model:entry.getValue().entrySet()) {
                    if(!(config.at("/handlerParams/installedMachineData/"+model.getKey()) instanceof ObjectNode grant)
                            || !validReadFields(grant.path("read")))return List.of();
                    var current=new java.util.HashSet<String>();grant.path("read").forEach(field->current.add(field.asText()));
                    if(!current.containsAll(model.getValue()) || current.size()<=model.getValue().size())return List.of();
                    var reads=json.createArrayNode();
                    for(var field:grant.path("read"))if(!model.getValue().contains(field.asText()))reads.add(field.deepCopy());
                    grant.set("read",reads); // Existing mutations and all unrelated configuration remain pinned.
                }
                previous.put(code,config.toString());
            }
            if(!step.processReadModels().isEmpty()) {
                String code=phases.get("process");var config=object(json,previous.get(code));
                if(!(config.at("/handlerParams/installedMachineData") instanceof ObjectNode grants)
                        || !config.path("targetModels").isArray())return List.of();
                var targets=new java.util.HashSet<String>();
                for(var target:config.path("targetModels"))if(!target.isTextual() || !targets.add(target.asText()))return List.of();
                if(!targets.containsAll(step.processReadModels()))return List.of();
                for(String model:step.processReadModels()) {
                    if(!(grants.get(model) instanceof ObjectNode grant) || grant.size()!=1 || !validReadFields(grant.path("read")))return List.of();
                    grants.remove(model);
                }
                var previousTargets=json.createArrayNode();
                for(var target:config.path("targetModels"))if(!step.processReadModels().contains(target.asText()))previousTargets.add(target.deepCopy());
                config.set("targetModels",previousTargets);previous.put(code,config.toString());
            }
            if(!step.processReadSettings().isEmpty()) {
                String code=phases.get("process");var config=object(json,previous.get(code));
                if(!(config.path("handlerParams") instanceof ObjectNode parameters))return List.of();
                for(String setting:step.processReadSettings()) {
                    if(!parameters.path(setting).isBoolean() || !parameters.path(setting).booleanValue())return List.of();
                    parameters.remove(setting);
                }
                previous.put(code,config.toString());
            }
            if(step.originalResultContract()!=null) {
                String code=phases.get("result");var config=object(json,previous.get(code));
                if(!(config.path("handlerParams") instanceof ObjectNode parameters)
                        || !parameters.path("installedOriginalResultContract").isTextual()
                        || !step.originalResultContract().equals(parameters.path("installedOriginalResultContract").asText()))return List.of();
                parameters.remove("installedOriginalResultContract");previous.put(code,config.toString());
            }
            candidates.add(Map.copyOf(previous));
        }
        return List.copyOf(candidates);
    }

    static Map<String, Object> scoped(ObjectMapper json, Map<String, String> configs, String installation) {
        var result = new LinkedHashMap<String, Object>();
        for (var entry : configs.entrySet()) {
            var config = object(json, entry.getValue());
            JsonNode declaration = config.at("/handlerParams/installedIntegration");
            if (!(declaration instanceof ObjectNode integration)) throw invalid();
            if (integration.has("bindings")) {
                JsonNode bindings = integration.get("bindings");
                int selected = selected(bindings, installation);
                integration.set("bindings", json.createArrayNode().add(bindings.get(selected).deepCopy()));
            } else if (!integration.path("bindingLookup").isObject()) {
                throw invalid();
            }
            // Maps, unlike ObjectNode, honor recursive ORDER_MAP_ENTRIES_BY_KEYS in the host digest.
            result.put(entry.getKey(), json.convertValue(config, Object.class));
        }
        return result;
    }

    static List<Map<String,String>> beforeProcessReadAdditions(ObjectMapper json,Map<String,String> configs,
            String processCommand,java.util.Set<String> additions,Map<String,java.util.Set<String>> fieldAdditions,
            boolean scopedSecretReadAdded) {
        var candidates=new ArrayList<>(beforeProcessReadAdditions(json,configs,processCommand,additions,fieldAdditions));
        if(!scopedSecretReadAdded || !configs.containsKey(processCommand))return List.copyOf(candidates);
        var bases=new ArrayList<>(candidates);bases.add(configs);
        for(var base:bases) {
            var process=object(json,base.get(processCommand));
            if(!(process.path("handlerParams") instanceof ObjectNode params) || !params.path("tenantSecretRead").isBoolean()
                    || !params.path("tenantSecretRead").asBoolean() || !boundedSecretNames(params.path("tenantSecretFields"))
                    || !boundedSecretNames(params.path("tenantSecretServiceTypes")))continue;
            params.remove(java.util.List.of("tenantSecretRead","tenantSecretFields","tenantSecretServiceTypes"));
            var previous=new LinkedHashMap<>(base);previous.put(processCommand,process.toString());candidates.add(Map.copyOf(previous));
        }
        return List.copyOf(candidates);
    }
    /** Reconstruct only the provider's exact new create/secret declarations and read-contract setting.
     * Callers must use these candidates only when the durable receipt is already completed.
     */
    static List<Map<String,String>> beforeProcessCapabilityAddition(ObjectMapper json,Map<String,String> configs,
            String processCommand,com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.CompletedProcessCapabilityAddition addition) {
        if(addition==null || !configs.containsKey(processCommand))return List.of();
        var process=object(json,configs.get(processCommand));
        if(!(process.path("handlerParams") instanceof ObjectNode parameters))return List.of();
        boolean settingsRemoved=false;
        for(String key:addition.readContractSettings())if(parameters.has(key)) {
            var value=parameters.get(key);
            if(!value.isArray() || value.isEmpty() || value.size()>64 || value.toString().length()>65536)return List.of();
            for(var contract:value)if(!contract.isObject() || contract.isEmpty())return List.of();
            parameters.remove(key);settingsRemoved=true;
        }
        var result=new ArrayList<Map<String,String>>();
        if(settingsRemoved) {var previous=new LinkedHashMap<>(configs);previous.put(processCommand,process.toString());result.add(Map.copyOf(previous));}
        if(!parameters.path("tenantSecretRead").isBoolean() || !parameters.path("tenantSecretRead").asBoolean()
                || !exactNames(parameters.path("tenantSecretServiceTypes"),addition.secretServiceTypes())
                || !exactNames(parameters.path("tenantSecretFields"),addition.secretFields())
                || !(parameters.path("installedMachineData") instanceof ObjectNode grants))return List.copyOf(result);
        for(var entry:addition.createFields().entrySet()) {
            if(!(grants.get(entry.getKey()) instanceof ObjectNode grant) || !validReadFields(grant.path("read"))
                    || !exactNames(grant.path("create"),entry.getValue()))return List.copyOf(result);
        }
        for(String model:addition.createFields().keySet())((ObjectNode)grants.get(model)).remove("create");
        parameters.remove(java.util.List.of("tenantSecretRead","tenantSecretServiceTypes","tenantSecretFields"));
        var previous=new LinkedHashMap<>(configs);previous.put(processCommand,process.toString());result.add(Map.copyOf(previous));
        return List.copyOf(result);
    }
    private static boolean exactNames(JsonNode values,java.util.Set<String> expected) {
        if(!values.isArray() || values.size()!=expected.size())return false;
        var actual=new java.util.HashSet<String>();
        for(var value:values)if(!value.isTextual() || !actual.add(value.asText()))return false;
        return actual.equals(expected);
    }

    private static boolean boundedSecretNames(JsonNode values) {
        if(!values.isArray() || values.isEmpty() || values.size()>32)return false;
        var seen=new java.util.HashSet<String>();
        for(var value:values)if(!value.isTextual() || !value.asText().matches("[A-Za-z][A-Za-z0-9_]{0,63}") || !seen.add(value.asText()))return false;
        return true;
    }

    /** Reconstruct only provider-declared process read additions. Every other command byte/field
     * remains part of the digest; callers may use these candidates only for completed receipts.
     */
    static List<Map<String,String>> beforeProcessReadAdditions(ObjectMapper json,Map<String,String> configs,
            String processCommand,java.util.Set<String> additions) {
        return beforeProcessReadAdditions(json,configs,processCommand,additions,Map.of());
    }

    static List<Map<String,String>> beforeProcessReadAdditions(ObjectMapper json,Map<String,String> configs,
            String processCommand,java.util.Set<String> additions,Map<String,java.util.Set<String>> fieldAdditions) {
        if(additions==null || fieldAdditions==null || additions.size()>16 || fieldAdditions.size()>16
                || additions.isEmpty() && fieldAdditions.isEmpty() || !configs.containsKey(processCommand)
                || !java.util.Collections.disjoint(additions,fieldAdditions.keySet()))return List.of();
        var process=object(json,configs.get(processCommand));
        if(!(process.path("handlerParams") instanceof ObjectNode parameters)
                || !(parameters.path("installedMachineData") instanceof ObjectNode grants))return List.of();
        for(String model:additions) {
            JsonNode access=grants.get(model);
            if(!(access instanceof ObjectNode grant) || grant.size()!=1 || !validReadFields(grant.path("read")))return List.of();
        }
        for(var entry:fieldAdditions.entrySet()) {
            String model=entry.getKey();var added=entry.getValue();
            if(model==null || !model.matches("[a-z][a-z0-9_]{1,99}") || added==null || added.isEmpty() || added.size()>64
                    || added.stream().anyMatch(field->field==null || !field.matches("[A-Za-z_][A-Za-z0-9_.]{0,127}")))return List.of();
            if(!(grants.get(model) instanceof ObjectNode grant) || !validReadFields(grant.path("read")))return List.of();
            var current=new java.util.HashSet<String>();grant.path("read").forEach(field->current.add(field.asText()));
            // This declaration extends an existing read array, rather than creating its container.
            if(!current.containsAll(added) || current.size()<=added.size())return List.of();
            var previousReads=json.createArrayNode();
            for(var field:grant.path("read"))if(!added.contains(field.asText()))previousReads.add(field.deepCopy());
            grant.set("read",previousReads); // Existing create/update/delete and every other model key stay pinned.
        }
        additions.forEach(grants::remove);
        var candidates=new ArrayList<Map<String,String>>();
        var previous=new LinkedHashMap<>(configs);previous.put(processCommand,process.toString());
        candidates.add(Map.copyOf(previous));
        if(grants.isEmpty()) {
            // A first read scope may introduce its container as well as its sole model grant.
            parameters.remove("installedMachineData");previous=new LinkedHashMap<>(configs);
            previous.put(processCommand,process.toString());candidates.add(Map.copyOf(previous));
        }
        return List.copyOf(candidates);
    }

    private static boolean validReadFields(JsonNode raw) {
        if(!raw.isArray() || raw.isEmpty())return false;
        var fields=new java.util.HashSet<String>();
        for(var field:raw)if(!field.isTextual() || !field.asText().matches("[A-Za-z_][A-Za-z0-9_.]{0,127}")
                || !fields.add(field.asText()))return false;
        return true;
    }

    static boolean legacyPrefixMatches(ObjectMapper json, Map<String, String> configs, String installation,
            String currentLegacyHash, String originalHash, Function<Map<String, String>, String> legacyHash) {
        if (originalHash == null || !originalHash.matches("[0-9a-f]{64}")) return false;
        var key = new LegacyKey(currentLegacyHash, installation, originalHash);
        return LEGACY.get(key, ignored -> prefixMatches(json, configs, installation, originalHash, legacyHash));
    }

    private static boolean prefixMatches(ObjectMapper json, Map<String, String> configs, String installation,
            String originalHash, Function<Map<String, String>, String> legacyHash) {
        var projections = new LinkedHashMap<String, Projection>();
        JsonNode common = null;
        int first = -1;
        for (var entry : configs.entrySet()) {
            JsonNode bindings = object(json, entry.getValue()).at(BINDINGS);
            if (bindings.isMissingNode()) return false; // Lookup bindings have no inline-prefix ancestry.
            int selected = selected(bindings, installation);
            if (common != null && !common.equals(bindings)) return false;
            common = bindings;
            first = selected + 1; // A historical prefix must still contain this installation.
            projections.put(entry.getKey(), projection(json, entry.getValue()));
        }
        if (common == null) return false;
        // Only remove an appended suffix. Every other byte stays pinned by the original digest.
        for (int size = common.size() - 1; size >= first; size--) {
            var candidate = new LinkedHashMap<String, String>();
            for (var entry : projections.entrySet()) candidate.put(entry.getKey(), entry.getValue().prefix(size));
            if (originalHash.equals(legacyHash.apply(candidate))) return true;
        }
        return false;
    }

    private static int selected(JsonNode bindings, String installation) {
        if (!bindings.isArray() || bindings.isEmpty() || bindings.size() > 1000) throw invalid();
        int selected = -1;
        for (int index = 0; index < bindings.size(); index++) {
            JsonNode value = bindings.get(index);
            if (!value.isObject() || !value.path("installationPid").isTextual()) throw invalid();
            if (installation.equals(value.path("installationPid").asText())) {
                if (selected >= 0) throw invalid();
                selected = index;
            }
        }
        if (selected < 0) throw invalid();
        return selected;
    }

    private static ObjectNode object(ObjectMapper json, String text) {
        try {
            JsonNode value = json.reader().with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                    .readTree(text);
            if (value instanceof ObjectNode object) return object;
            throw invalid();
        } catch (IOException badConfiguration) {
            throw new IllegalArgumentException("Invalid installed command fingerprint configuration", badConfiguration);
        }
    }

    private static Projection projection(ObjectMapper json, String text) {
        try (JsonParser parser = json.createParser(text)) {
            while (parser.nextToken() != null) {
                if (parser.currentToken() != JsonToken.START_ARRAY
                        || !BINDINGS.equals(parser.getParsingContext().pathAsPointer().toString())) continue;
                var ends = new ArrayList<Integer>();
                while (parser.nextToken() != JsonToken.END_ARRAY) {
                    if (parser.currentToken() != JsonToken.START_OBJECT) throw invalid();
                    parser.skipChildren();
                    ends.add(Math.toIntExact(parser.currentLocation().getCharOffset()));
                }
                if (ends.isEmpty()) throw invalid();
                int close = Math.toIntExact(parser.currentTokenLocation().getCharOffset());
                return new Projection(text, List.copyOf(ends), close,
                        text.substring(ends.getLast(), close));
            }
            throw invalid();
        } catch (IOException badConfiguration) {
            throw new IllegalArgumentException("Invalid installed command fingerprint configuration", badConfiguration);
        }
    }

    private record Projection(String source, List<Integer> ends, int close, String trailingWhitespace) {
        String prefix(int size) {
            return source.substring(0, ends.get(size - 1)) + trailingWhitespace + source.substring(close);
        }
    }
    private record LegacyKey(String current, String installation, String original) {}
    private static IllegalArgumentException invalid() {
        return new IllegalArgumentException("Invalid installed command fingerprint configuration");
    }
}
