package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension;
import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.Registration;
import com.auraboot.framework.plugin.pf4j.AuraPluginManager;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import java.util.*;

@Component
@RequiredArgsConstructor
public class InstalledIntegrationRegistry {
    private final AuraPluginManager plugins;
    public List<Registration> registrations() {
        Set<String> sources = new HashSet<>();
        for (var extension : plugins.getExtensionsOfType(ExternalEventIngressExtension.class)) sources.add(extension.registration().sourceCode());
        return sources.stream().sorted().map(source -> registration(source).orElseThrow().getKey()).toList();
    }
    public Optional<Map.Entry<Registration,String>> registration(String source) {
        List<Map.Entry<Registration,String>> matches = new ArrayList<>();
        // Validate the exact object obtained from this discovery call, not a second factory instance.
        for (ExternalEventIngressExtension extension : plugins.getExtensionsOfType(ExternalEventIngressExtension.class)) {
            Registration registration = Objects.requireNonNull(extension.registration());
            if (!registration.sourceCode().equals(source)) continue;
            var artifact = plugins.observeLoadedArtifact(extension.getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
            if (!registration.providerPluginId().equals(artifact.pluginId())) throw denied();
            matches.add(Map.entry(registration, artifact.digest()));
        }
        if (matches.size() > 1) throw new SecurityException("Duplicate installed integration source");
        return matches.stream().findFirst();
    }

    /** Adapt only through the exact discovered provider and its loaded artifact. */
    public Optional<ExternalEventIngressExtension.BusinessRequest> prepareBusinessRequest(String source,Map<String,Object> input) {
        record Provider(ExternalEventIngressExtension extension,Registration registration) {}
        var matches=new ArrayList<Provider>();
        for(var extension:plugins.getExtensionsOfType(ExternalEventIngressExtension.class)) {
            var declared=Objects.requireNonNull(extension.registration());
            if(!source.equals(declared.sourceCode()))continue;
            var artifact=plugins.observeLoadedArtifact(extension.getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
            if(!declared.providerPluginId().equals(artifact.pluginId()))throw denied();
            matches.add(new Provider(extension,declared));
        }
        if(matches.size()!=1)throw denied();
        var provider=matches.getFirst();
        var result=Objects.requireNonNull(provider.extension().prepareBusinessRequest(Collections.unmodifiableMap(new LinkedHashMap<>(input))));
        if(result.isPresent() && !provider.registration().eventTypes().contains(result.get().eventType()))throw denied();
        return result;
    }

    public Optional<ExternalEventIngressExtension.RequestNormalizer> requestNormalizer(String source) {
        var current = registration(source);
        if (current.isEmpty()) return Optional.empty();
        var matches = plugins.getExtensionsOfType(ExternalEventIngressExtension.class).stream()
                .filter(extension -> source.equals(extension.registration().sourceCode())).toList();
        if (matches.size() != 1 || !current.get().getKey().equals(matches.getFirst().registration())) throw denied();
        var artifact = plugins.observeLoadedArtifact(matches.getFirst().getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
        if (!artifact.digest().equals(current.get().getValue())
                || !artifact.pluginId().equals(current.get().getKey().providerPluginId())) throw denied();
        return Objects.requireNonNull(matches.getFirst().requestNormalizer());
    }

    public Set<Registration> completedReceiptRegistrations(String source) {
        var current = registration(source).orElseThrow(InstalledIntegrationRegistry::denied).getKey();
        var matches = plugins.getExtensionsOfType(ExternalEventIngressExtension.class).stream()
                .filter(extension -> source.equals(extension.registration().sourceCode())).toList();
        if (matches.size() != 1 || !current.equals(matches.getFirst().registration())) throw denied();
        var sets = Objects.requireNonNull(matches.getFirst().completedReceiptEventTypeSets());
        if (sets.size() > 4) throw denied();
        Set<Registration> result = new HashSet<>();
        for (var events : sets) {
            if (events == null || events.isEmpty() || events.equals(current.eventTypes())
                    || !current.eventTypes().containsAll(events)) throw denied();
            result.add(new Registration(current.sourceCode(), current.capability(), events,
                    current.requiredScope(), current.commandPermission(), current.providerPluginId(),
                    current.commandOwnerPluginId(), current.acceptCommand(), current.processCommand(),
                    current.resultCommand(), current.serverActorParameter()));
        }
        return Set.copyOf(result);
    }

    /** Read compatibility must come from the exact currently authenticated provider artifact. */
    public Set<String> completedReceiptProcessReadAdditions(Registration current,String expectedArtifact) {
        var matches=new ArrayList<ExternalEventIngressExtension>();
        for(var extension:plugins.getExtensionsOfType(ExternalEventIngressExtension.class)) {
            var declared=Objects.requireNonNull(extension.registration());
            if(!current.sourceCode().equals(declared.sourceCode()))continue;
            var artifact=plugins.observeLoadedArtifact(extension.getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
            if(!current.equals(declared) || !current.providerPluginId().equals(artifact.pluginId())
                    || !Objects.equals(expectedArtifact,artifact.digest()))throw denied();
            matches.add(extension);
        }
        if(matches.size()!=1)throw denied();
        var additions=matches.getFirst().completedReceiptProcessReadAdditions();
        if(additions==null || additions.size()>16
                || additions.stream().anyMatch(model->model==null || !model.matches("[a-z][a-z0-9_]{1,99}")))throw denied();
        return Set.copyOf(additions);
    }

    /** Field-level declarations have the same current artifact/registration pin as model additions. */
    public Map<String,Set<String>> completedReceiptProcessReadFieldAdditions(Registration current,String expectedArtifact) {
        var matches=new ArrayList<ExternalEventIngressExtension>();
        for(var extension:plugins.getExtensionsOfType(ExternalEventIngressExtension.class)) {
            var declared=Objects.requireNonNull(extension.registration());
            if(!current.sourceCode().equals(declared.sourceCode()))continue;
            var artifact=plugins.observeLoadedArtifact(extension.getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
            if(!current.equals(declared) || !current.providerPluginId().equals(artifact.pluginId())
                    || !Objects.equals(expectedArtifact,artifact.digest()))throw denied();
            matches.add(extension);
        }
        if(matches.size()!=1)throw denied();
        Map<?,?> additions=matches.getFirst().completedReceiptProcessReadFieldAdditions();
        if(additions==null || additions.size()>16)throw denied();
        var result=new LinkedHashMap<String,Set<String>>();
        for(var entry:additions.entrySet()) {
            if(!(entry.getKey() instanceof String model) || !model.matches("[a-z][a-z0-9_]{1,99}")
                    || !(entry.getValue() instanceof Set<?> fields) || fields.isEmpty() || fields.size()>64)throw denied();
            var names=new HashSet<String>();
            for(var value:fields) {
                if(!(value instanceof String field) || !field.matches("[A-Za-z_][A-Za-z0-9_.]{0,127}"))throw denied();
                names.add(field);
            }
            result.put(model,Set.copyOf(names));
        }
        return Map.copyOf(result);
    }

    public boolean completedReceiptProcessSecretReadAddition(Registration current,String expectedArtifact) {
        var matches=new ArrayList<ExternalEventIngressExtension>();
        for(var extension:plugins.getExtensionsOfType(ExternalEventIngressExtension.class)) {
            var declared=Objects.requireNonNull(extension.registration());
            if(!current.sourceCode().equals(declared.sourceCode()))continue;
            var artifact=plugins.observeLoadedArtifact(extension.getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
            if(!current.equals(declared) || !current.providerPluginId().equals(artifact.pluginId())
                    || !Objects.equals(expectedArtifact,artifact.digest()))throw denied();
            matches.add(extension);
        }
        if(matches.size()!=1)throw denied();
        return matches.getFirst().completedReceiptProcessSecretReadAddition();
    }

    public Optional<ExternalEventIngressExtension.CompletedProcessCapabilityAddition> completedReceiptProcessCapabilityAddition(
            Registration current,String expectedArtifact) {
        var matches=new ArrayList<ExternalEventIngressExtension>();
        for(var extension:plugins.getExtensionsOfType(ExternalEventIngressExtension.class)) {
            var declared=Objects.requireNonNull(extension.registration());
            if(!current.sourceCode().equals(declared.sourceCode()))continue;
            var artifact=plugins.observeLoadedArtifact(extension.getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
            if(!current.equals(declared) || !current.providerPluginId().equals(artifact.pluginId())
                    || !Objects.equals(expectedArtifact,artifact.digest()))throw denied();
            matches.add(extension);
        }
        if(matches.size()!=1)throw denied();
        var addition=matches.getFirst().completedReceiptProcessCapabilityAddition();
        if(addition==null)throw denied();
        return addition;
    }

    public List<ExternalEventIngressExtension.CompletedReadEvolution> completedReceiptReadEvolution(Registration current,String expectedArtifact) {
        var matches=new ArrayList<ExternalEventIngressExtension>();
        for(var extension:plugins.getExtensionsOfType(ExternalEventIngressExtension.class)) {
            if(!current.sourceCode().equals(extension.registration().sourceCode()))continue;
            var artifact=plugins.observeLoadedArtifact(extension.getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
            if(!current.equals(extension.registration()) || !current.providerPluginId().equals(artifact.pluginId())
                    || !Objects.equals(expectedArtifact,artifact.digest()))throw denied();
            matches.add(extension);
        }
        if(matches.size()!=1)throw denied();
        var extension=matches.getFirst();var steps=extension.completedReceiptReadEvolution();
        if(steps==null || steps.size()>4 || steps.stream().anyMatch(Objects::isNull))throw denied();
        for(var step:steps)if(step.originalResultContract()!=null
                && !extension.originalResultContract().map(contract -> contract.id().equals(step.originalResultContract())).orElse(false))throw denied();
        return List.copyOf(steps);
    }

    public Optional<com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer.Contract> originalResultContract(String source) {
        var current = registration(source);
        return current.isEmpty() ? Optional.empty() : originalResultContract(current.get().getKey(),current.get().getValue());
    }

    public Optional<com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer.Contract> originalResultContract(
            Registration current, String expectedArtifact) {
        var matches = new ArrayList<ExternalEventIngressExtension>();
        for (var extension : plugins.getExtensionsOfType(ExternalEventIngressExtension.class)) {
            var declared = Objects.requireNonNull(extension.registration());
            if (!current.sourceCode().equals(declared.sourceCode())) continue;
            var artifact = plugins.observeLoadedArtifact(extension.getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
            if (!current.equals(declared) || !current.providerPluginId().equals(artifact.pluginId())
                    || !Objects.equals(expectedArtifact,artifact.digest())) throw denied();
            matches.add(extension);
        }
        if (matches.size() != 1) throw denied();
        return Objects.requireNonNull(matches.getFirst().originalResultContract());
    }

    public Optional<com.auraboot.framework.plugin.extension.integration.InstalledOriginalInput.Contract> originalSubmissionContract(String source) {
        var current=registration(source);
        if(current.isEmpty())return Optional.empty();
        var matches=plugins.getExtensionsOfType(ExternalEventIngressExtension.class).stream()
                .filter(extension->source.equals(extension.registration().sourceCode())).toList();
        if(matches.size()!=1 || !current.get().getKey().equals(matches.getFirst().registration()))throw denied();
        var provider=matches.getFirst();
        var artifact=plugins.observeLoadedArtifact(provider.getClass()).orElseThrow(InstalledIntegrationRegistry::denied);
        if(!artifact.digest().equals(current.get().getValue()) || !artifact.pluginId().equals(current.get().getKey().providerPluginId()))throw denied();
        if(!(provider instanceof com.auraboot.framework.plugin.extension.CommandHandlerExtension handler)
                || !handler.supports(current.get().getKey().processCommand()))return Optional.empty();
        var input=Objects.requireNonNull(handler.installedOriginalInputContract());
        if(input.isPresent() && handler.installedOriginalWriteContract().isEmpty())throw denied();
        return input;
    }

    private static SecurityException denied() { return new SecurityException("Installed integration provider denied"); }
}
