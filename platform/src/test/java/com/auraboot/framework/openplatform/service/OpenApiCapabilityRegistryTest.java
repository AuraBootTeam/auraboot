package com.auraboot.framework.openplatform.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class OpenApiCapabilityRegistryTest {
    @Test
    void serializesHttpMethodAsStablePublicString() throws Exception {
        OpenApiCapabilityRegistry registry = new OpenApiCapabilityRegistry(List.of());

        String json = new ObjectMapper().writeValueAsString(registry.list());

        assertTrue(json.contains("\"method\":\"GET\""));
        assertTrue(json.contains("\"method\":\"POST\""));
    }

    @Test
    void onlyResolvesExplicitMethodAndPathDeclarations() {
        OpenApiCapabilityRegistry registry = new OpenApiCapabilityRegistry(List.of());

        assertEquals("openapi.profile.read",
                registry.resolve("GET", "/api/open/v1/whoami").orElseThrow().requiredScope());
        assertTrue(registry.resolve("POST", "/api/open/v1/whoami").isEmpty());
        assertTrue(registry.resolve("GET", "/api/open/v1/internal/users").isEmpty());
        assertEquals("assets.read", registry.resolve("GET", "/api/open/v1/resources/assets/asset-1")
                .orElseThrow().requiredScope());
        assertEquals("assets.manage", registry.resolve("POST", "/api/open/v1/commands/assets.assign:execute")
                .orElseThrow().requiredScope());
        assertTrue(registry.resolve("GET", "/api/open/v1/resources/tasset_asset/asset-1").isEmpty());
        assertTrue(registry.resolve("POST", "/api/open/v1/commands/tasset:return_asset:execute").isEmpty());
    }

    @Test
    void originalSubmissionRequiresTheExactOptedInSourceCapability() {
        var registry=new OpenApiCapabilityRegistry(List.of());
        var installed=org.mockito.Mockito.mock(InstalledIntegrationRegistry.class);
        var declared=new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.Registration(
                "native-source","native.product",java.util.Set.of("external.native-source.complete.v1"),"native.write",
                "native.execute","native.plugin","native.plugin","example:accept","example:process","example:result");
        org.mockito.Mockito.when(installed.registrations()).thenReturn(List.of(declared));
        org.springframework.test.util.ReflectionTestUtils.setField(registry,"installedIntegrations",installed);
        String path="/api/open/v1/event-sources/native-source/original-submissions/product.output.v1";
        assertTrue(registry.resolve("POST",path).isEmpty());
        org.mockito.Mockito.when(installed.originalSubmissionContract("native-source")).thenReturn(java.util.Optional.of(
                new com.auraboot.framework.plugin.extension.integration.InstalledOriginalInput.Contract(
                        "product.output.v1",java.util.Map.of("images",1024L))));
        assertEquals("native.write",registry.resolve("POST",path).orElseThrow().requiredScope());
        assertTrue(registry.resolve("GET",path).isEmpty());
        assertTrue(registry.resolve("POST",path.replace("product.output.v1","other.output.v1")).isEmpty());
    }

    @Test
    void rejectsDuplicateContributionsAtStartup() {
        OpenApiCapabilityContributor duplicate = () -> List.of(
                new OpenApiCapabilityRegistry.Capability("platform.whoami", HttpMethod.POST,
                        "/api/open/v1/another", "another.read", "tenant-wide", 1));

        assertThrows(IllegalStateException.class,
                () -> new OpenApiCapabilityRegistry(List.of(duplicate)));
    }
}
