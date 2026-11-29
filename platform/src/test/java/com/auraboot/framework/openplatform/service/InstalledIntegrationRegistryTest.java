package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension;
import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.Registration;
import com.auraboot.framework.plugin.pf4j.AuraPluginManager;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import java.nio.file.Path;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class InstalledIntegrationRegistryTest {
    @Test void completedReadEvolutionRequiresExactCurrentProviderAndItsOriginalContract() {
        var provider=mock(ExternalEventIngressExtension.class);when(provider.registration()).thenReturn(registration);
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        String digest="sha256:"+"a".repeat(64);
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.of(
                new AuraPluginManager.LoadedPluginArtifact(registration.providerPluginId(),Path.of("provider.jar"),digest)));
        var contract=new com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer.Contract("test.original.v1",
                Map.of("binding",com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer.SelectorType.NAME),1024);
        when(provider.originalResultContract()).thenReturn(Optional.of(contract));
        var step=new ExternalEventIngressExtension.CompletedReadEvolution(Map.of(),contract.id());
        when(provider.completedReceiptReadEvolution()).thenReturn(List.of(step));
        var registry=new InstalledIntegrationRegistry(plugins);
        assertEquals(List.of(step),registry.completedReceiptReadEvolution(registration,digest));
        assertThrows(SecurityException.class,()->registry.completedReceiptReadEvolution(registration,"sha256:"+"b".repeat(64)));
        when(provider.originalResultContract()).thenReturn(Optional.empty());
        assertThrows(SecurityException.class,()->registry.completedReceiptReadEvolution(registration,digest));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider,provider));
        assertThrows(SecurityException.class,()->registry.completedReceiptReadEvolution(registration,digest));
    }
    final Registration registration=new Registration("kingdee-procurement","procurement.inquiry.ingress",
        Set.of("external.kingdee-procurement.inquiry.requested.v1"),"procurement.inquiries.write","qo.procurement.ingress",
        "com.auraboot.quote-engine","com.auraboot.quote-procurement","qo_request:accept","qo_request:process","qo_request:result","ownerUserPid");
    final ExternalEventIngressExtension extension=()->registration;
    final AuraPluginManager plugins=mock(AuraPluginManager.class);
    InstalledIntegrationRegistry registry() {
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(extension));
        when(plugins.observeLoadedArtifact(extension.getClass())).thenReturn(Optional.of(
            new AuraPluginManager.LoadedPluginArtifact("com.auraboot.quote-engine",Path.of("owner.jar"),"sha256:"+"a".repeat(64))));
        return new InstalledIntegrationRegistry(plugins);
    }
    @Test void exactRegisteredRoutesUseBusinessScopeAndExposeItToOfficialScopeGrantCatalog() {
        var registry=registry();var capabilities=new OpenApiCapabilityRegistry(List.of());
        ReflectionTestUtils.setField(capabilities,"installedIntegrations",registry);
        assertEquals("procurement.inquiries.write",capabilities.resolve("POST","/api/open/v1/event-sources/kingdee-procurement/events").orElseThrow().requiredScope());
        assertEquals("procurement.inquiries.write",capabilities.resolve("GET","/api/open/v1/event-sources/kingdee-procurement/events/event-1").orElseThrow().requiredScope());
        assertEquals("automation.events.write",capabilities.resolve("POST","/api/open/v1/event-sources/other/events").orElseThrow().requiredScope());
        assertTrue(capabilities.resolve("GET","/api/open/v1/event-sources/other/events/event-1").isEmpty());
        assertEquals(2,capabilities.list().stream().filter(c->c.requiredScope().equals("procurement.inquiries.write")).count());
    }
    @Test void wrongOrStoppedProviderAndDuplicateSourceAreRejected() {
        var registry=registry();when(plugins.observeLoadedArtifact(extension.getClass())).thenReturn(Optional.empty());
        assertThrows(SecurityException.class,()->registry.registration("kingdee-procurement"));
        when(plugins.observeLoadedArtifact(extension.getClass())).thenReturn(Optional.of(
            new AuraPluginManager.LoadedPluginArtifact("foreign-owner",Path.of("owner.jar"),"sha256:"+"a".repeat(64))));
        assertThrows(SecurityException.class,()->registry.registration("kingdee-procurement"));
        final var duplicateRegistry=registry();
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(extension,extension));
        assertThrows(SecurityException.class,()->duplicateRegistry.registration("kingdee-procurement"));
    }
    @Test void historicalEventSetsCannotChangeAuthorityOrInventUnregisteredEvents() {
        var expanded=new Registration(registration.sourceCode(),registration.capability(),
                Set.of("external.kingdee-procurement.inquiry.requested.v1","external.kingdee-procurement.inquiry.changed.v1"),
                registration.requiredScope(),registration.commandPermission(),registration.providerPluginId(),registration.commandOwnerPluginId(),
                registration.acceptCommand(),registration.processCommand(),registration.resultCommand(),registration.serverActorParameter());
        var provider=mock(ExternalEventIngressExtension.class);when(provider.registration()).thenReturn(expanded);
        when(provider.completedReceiptEventTypeSets()).thenReturn(Set.of(registration.eventTypes()));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.of(
                new AuraPluginManager.LoadedPluginArtifact(registration.providerPluginId(),Path.of("provider.jar"),"sha256:"+"a".repeat(64))));
        var registry=new InstalledIntegrationRegistry(plugins);
        assertEquals(Set.of(registration),registry.completedReceiptRegistrations(registration.sourceCode()));
        when(provider.completedReceiptEventTypeSets()).thenReturn(Set.of(Set.of("external.kingdee-procurement.forged.v1")));
        assertThrows(SecurityException.class,()->registry.completedReceiptRegistrations(registration.sourceCode()));
        when(provider.completedReceiptEventTypeSets()).thenReturn(Set.of(expanded.eventTypes()));
        assertThrows(SecurityException.class,()->registry.completedReceiptRegistrations(registration.sourceCode()));
    }
    @Test void registrationRejectsUnrelatedEventFamilyOrArbitraryCommand() {
        assertThrows(IllegalArgumentException.class,()->new Registration("kingdee-procurement","procurement.inquiry.ingress",
            Set.of("external.other.inquiry.requested.v1"),"scope","permission","provider","owner","qo_request:accept","qo_request:process","qo_request:result"));
        assertThrows(IllegalArgumentException.class,()->new Registration("kingdee-procurement","procurement.inquiry.ingress",
            registration.eventTypes(),"scope","permission","provider","owner","arbitrary command","qo_request:process","qo_request:result"));
    }
    @Test void businessAdapterRequiresTheSameArtifactAndARegisteredEvent() {
        var provider=mock(ExternalEventIngressExtension.class);when(provider.registration()).thenReturn(registration);
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.of(
            new AuraPluginManager.LoadedPluginArtifact(registration.providerPluginId(),Path.of("provider.jar"),"sha256:"+"a".repeat(64))));
        var request=new ExternalEventIngressExtension.BusinessRequest(registration.eventTypes().iterator().next(),
            "purchase-requisition","100001",java.time.Instant.EPOCH,Map.of("snapshot",Map.of("data",Map.of())));
        when(provider.prepareBusinessRequest(anyMap())).thenReturn(Optional.of(request));
        var registry=new InstalledIntegrationRegistry(plugins);
        assertEquals(request,registry.prepareBusinessRequest(registration.sourceCode(),Map.of()).orElseThrow());
        when(provider.prepareBusinessRequest(anyMap())).thenReturn(Optional.of(new ExternalEventIngressExtension.BusinessRequest(
            "external.foreign.changed.v2","purchase-requisition","100001",java.time.Instant.EPOCH,Map.of())));
        assertThrows(SecurityException.class,()->registry.prepareBusinessRequest(registration.sourceCode(),Map.of()));
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.empty());
        assertThrows(SecurityException.class,()->registry.prepareBusinessRequest(registration.sourceCode(),Map.of()));
        verify(provider,times(2)).prepareBusinessRequest(anyMap());
    }
    @Test void legacyProviderDoesNotImplicitlyAcceptBusinessBodiesAndDuplicatesAreDenied() {
        var registry=registry();assertTrue(registry.prepareBusinessRequest(registration.sourceCode(),Map.of()).isEmpty());
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(extension,extension));
        assertThrows(SecurityException.class,()->registry.prepareBusinessRequest(registration.sourceCode(),Map.of()));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of());
        assertThrows(SecurityException.class,()->registry.prepareBusinessRequest(registration.sourceCode(),Map.of()));
    }

    @Test void processReadAdditionsRequireTheExactDeclaredProviderAndLoadedArtifact() {
        var provider=mock(ExternalEventIngressExtension.class);when(provider.registration()).thenReturn(registration);
        when(provider.completedReceiptProcessReadAdditions()).thenReturn(Set.of("internal_address_history"));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        String digest="sha256:"+"a".repeat(64);
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.of(
                new AuraPluginManager.LoadedPluginArtifact(registration.providerPluginId(),Path.of("provider.jar"),digest)));
        var registry=new InstalledIntegrationRegistry(plugins);
        assertEquals(Set.of("internal_address_history"),registry.completedReceiptProcessReadAdditions(registration,digest));
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadAdditions(registration,"sha256:"+"b".repeat(64)));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider,provider));
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadAdditions(registration,digest));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.empty());
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadAdditions(registration,digest));
    }

    @Test void fieldReadAdditionsPinCurrentArtifactAndRejectMalformedDeclarations() {
        String digest="sha256:"+"a".repeat(64);
        assertEquals(Map.of(),registry().completedReceiptProcessReadFieldAdditions(registration,digest));
        var provider=mock(ExternalEventIngressExtension.class);when(provider.registration()).thenReturn(registration);
        when(provider.completedReceiptProcessReadFieldAdditions()).thenReturn(Map.of("native_source",Set.of("project","closed")));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.of(
                new AuraPluginManager.LoadedPluginArtifact(registration.providerPluginId(),Path.of("provider.jar"),digest)));
        var registry=new InstalledIntegrationRegistry(plugins);
        assertEquals(Map.of("native_source",Set.of("project","closed")),registry.completedReceiptProcessReadFieldAdditions(registration,digest));
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadFieldAdditions(registration,"sha256:"+"b".repeat(64)));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider,provider));
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadFieldAdditions(registration,digest));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        var manyFields=new HashSet<String>();for(int i=0;i<65;i++)manyFields.add("field_"+i);
        var manyModels=new HashMap<String,Set<String>>();for(int i=0;i<17;i++)manyModels.put("model_"+i,Set.of("field"));
        for(var invalid:List.<Map<String,Set<String>>>of(Map.of("invalid-model",Set.of("field")),Map.of("native_source",Set.<String>of()),
                Map.of("native_source",Set.of("*")),Map.of("native_source",manyFields),manyModels)) {
            when(provider.completedReceiptProcessReadFieldAdditions()).thenReturn(invalid);
            assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadFieldAdditions(registration,digest));
        }
        when(provider.completedReceiptProcessReadFieldAdditions()).thenReturn(null);
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadFieldAdditions(registration,digest));
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.empty());
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadFieldAdditions(registration,digest));
    }

    @Test void oldProvidersDefaultToNoCompatibilityAndMalformedAdditionsFailClosed() {
        var legacy=registry();String digest="sha256:"+"a".repeat(64);
        assertEquals(Set.of(),legacy.completedReceiptProcessReadAdditions(registration,digest));
        var provider=mock(ExternalEventIngressExtension.class);when(provider.registration()).thenReturn(registration);
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.of(
                new AuraPluginManager.LoadedPluginArtifact(registration.providerPluginId(),Path.of("provider.jar"),digest)));
        var registry=new InstalledIntegrationRegistry(plugins);
        var oversized=new HashSet<String>();for(int i=0;i<17;i++)oversized.add("model_"+i);
        var nullModel=new HashSet<String>();nullModel.add(null);
        for(Set<String> invalid:List.of(Set.of("invalid-model"),Set.of("WrongCase"),oversized,nullModel)) {
            when(provider.completedReceiptProcessReadAdditions()).thenReturn(invalid);
            assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadAdditions(registration,digest));
        }
        when(provider.completedReceiptProcessReadAdditions()).thenReturn(null);
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessReadAdditions(registration,digest));
    }

    @Test void scopedSecretReadCompatibilityRequiresExplicitCurrentArtifactOptIn() {
        var provider=mock(ExternalEventIngressExtension.class);when(provider.registration()).thenReturn(registration);
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        String digest="sha256:"+"a".repeat(64);
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.of(
                new AuraPluginManager.LoadedPluginArtifact(registration.providerPluginId(),Path.of("provider.jar"),digest)));
        var registry=new InstalledIntegrationRegistry(plugins);
        assertFalse(registry.completedReceiptProcessSecretReadAddition(registration,digest));
        when(provider.completedReceiptProcessSecretReadAddition()).thenReturn(true);
        assertTrue(registry.completedReceiptProcessSecretReadAddition(registration,digest));
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessSecretReadAddition(registration,"sha256:"+"b".repeat(64)));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider,provider));
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessSecretReadAddition(registration,digest));
    }
    @Test void terminalCapabilityPredecessorIsPinnedToOneExactCurrentProvider() {
        var provider=mock(ExternalEventIngressExtension.class);when(provider.registration()).thenReturn(registration);
        var addition=new ExternalEventIngressExtension.CompletedProcessCapabilityAddition(Map.of("native_receipt",Set.of("quantity","source_ref")),
                Set.of("integration"),Set.of("password"),Set.of("receiptReadContracts"));
        when(provider.completedReceiptProcessCapabilityAddition()).thenReturn(Optional.of(addition));
        String digest="sha256:"+"a".repeat(64);
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.of(
                new AuraPluginManager.LoadedPluginArtifact(registration.providerPluginId(),Path.of("provider.jar"),digest)));
        var registry=new InstalledIntegrationRegistry(plugins);
        assertEquals(Optional.of(addition),registry.completedReceiptProcessCapabilityAddition(registration,digest));
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessCapabilityAddition(registration,"sha256:"+"b".repeat(64)));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider,provider));
        assertThrows(SecurityException.class,()->registry.completedReceiptProcessCapabilityAddition(registration,digest));
        assertThrows(IllegalArgumentException.class,()->new ExternalEventIngressExtension.CompletedProcessCapabilityAddition(
                Map.of("native_receipt",Set.of("tenant_id")),Set.of("integration"),Set.of("password"),Set.of()));
        assertThrows(IllegalArgumentException.class,()->new ExternalEventIngressExtension.CompletedProcessCapabilityAddition(
                Map.of("native_receipt",Set.of("quantity")),Set.of("integration"),Set.of("password"),Set.of("installedIntegration")));
    }

    @Test void binaryOriginalRouteRequiresExactCurrentProviderAndExplicitContract() {
        var registry=registry();
        assertTrue(registry.originalResultContract(registration.sourceCode()).isEmpty());
        var provider=mock(ExternalEventIngressExtension.class);when(provider.registration()).thenReturn(registration);
        var contract=new com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer.Contract(
                "test.source-original.v1",Map.of("binding",com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer.SelectorType.NAME),1L<<30);
        when(provider.originalResultContract()).thenReturn(Optional.of(contract));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        String digest="sha256:"+"a".repeat(64);
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.of(new AuraPluginManager.LoadedPluginArtifact(
                registration.providerPluginId(),Path.of("provider.jar"),digest)));
        assertEquals(contract,registry.originalResultContract(registration,digest).orElseThrow());
        var capabilities=new OpenApiCapabilityRegistry(List.of());ReflectionTestUtils.setField(capabilities,"installedIntegrations",registry);
        String path="/api/open/v1/event-sources/"+registration.sourceCode()+"/events/event-1/originals/"+contract.id();
        assertEquals(registration.requiredScope(),capabilities.resolve("GET",path).orElseThrow().requiredScope());
        assertTrue(capabilities.resolve("GET",path+"/extra").isEmpty());
        assertThrows(SecurityException.class,()->registry.originalResultContract(registration,"sha256:"+"b".repeat(64)));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider,provider));
        assertThrows(SecurityException.class,()->registry.originalResultContract(registration,digest));
        when(plugins.getExtensionsOfType(ExternalEventIngressExtension.class)).thenReturn(List.of(provider));
        when(plugins.observeLoadedArtifact(provider.getClass())).thenReturn(Optional.empty());
        assertThrows(SecurityException.class,()->registry.originalResultContract(registration,digest));
    }

}
