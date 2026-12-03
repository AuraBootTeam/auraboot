package com.auraboot.framework.openplatform.controller;

import com.auraboot.framework.openplatform.service.ExternalEventIngressService;
import com.auraboot.framework.openplatform.service.InstalledIntegrationService;
import com.auraboot.framework.openplatform.security.OpenApiRequestIdFilter;
import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class ExternalEventIngressControllerTest {
    @Test void abortedOriginalEndsTheWireBeforeTheClientDeadline() throws Exception {
        var installed = mock(InstalledIntegrationService.class);
        var original = new com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer.Original(
                "01M76YEKYJB7VBH2DGC2K1C0B8", "01M76YEKYJB7VBH2DGC2K1C0B9",
                "sha256:" + "a".repeat(64), 4000, "original.tar.gz", "application/gzip");
        doAnswer(invocation -> {
            var output = invocation.<com.auraboot.framework.openplatform.service.InstalledOriginalOutput.Sink>getArgument(5).start(original);
            output.write(new byte[1024]);
            output.flush();
            throw new SecurityException("Purpose expired after response commitment");
        }).when(installed).original(isNull(), anyString(), anyString(), anyString(), anyMap(), any());
        var controller = new ExternalEventIngressController(service, installed);
        var server = new org.apache.catalina.startup.Tomcat();
        var directory = java.nio.file.Files.createTempDirectory("original-wire-test-");
        server.setBaseDir(directory.toString());
        server.setPort(0);
        var context = server.addContext("", directory.toString());
        org.apache.catalina.startup.Tomcat.addServlet(context, "original", new jakarta.servlet.http.HttpServlet() {
            @Override protected void doGet(jakarta.servlet.http.HttpServletRequest request,
                    jakarta.servlet.http.HttpServletResponse response) throws java.io.IOException {
                controller.original(null, "source", "claim", "source.original.v1",
                        new org.springframework.util.LinkedMultiValueMap<>(), null, response);
            }
        });
        context.addServletMappingDecoded("/original", "original");
        var connector = server.getConnector();
        connector.setProperty("address", "127.0.0.1");
        try {
            server.start();
            try (var socket = new java.net.Socket("127.0.0.1", connector.getLocalPort())) {
                socket.setSoTimeout(2000);
                socket.getOutputStream().write("GET /original HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n".getBytes(java.nio.charset.StandardCharsets.US_ASCII));
                var input = socket.getInputStream();
                var headers = new java.io.ByteArrayOutputStream();
                while (!headers.toString(java.nio.charset.StandardCharsets.US_ASCII).endsWith("\r\n\r\n")) {
                    int value = input.read();
                    org.junit.jupiter.api.Assertions.assertTrue(value >= 0 && headers.size() < 8192);
                    headers.write(value);
                }
                org.junit.jupiter.api.Assertions.assertTrue(headers.toString(java.nio.charset.StandardCharsets.US_ASCII).startsWith("HTTP/1.1 200"));
                // A timeout is a failure, not evidence that the host ended an incomplete response.
                org.junit.jupiter.api.Assertions.assertEquals(1024, input.readNBytes(4000).length);
            }
        } finally {
            server.stop();
            server.destroy();
            try (var files = java.nio.file.Files.walk(directory)) {
                for (var path : files.sorted(java.util.Comparator.reverseOrder()).toList()) java.nio.file.Files.delete(path);
            }
        }
    }
    @Test void retainedJsonOriginalKeepsItsExactWireLengthWithHostCompressionEnabled() throws Exception {
        var installed = mock(InstalledIntegrationService.class);
        var response = new org.springframework.mock.web.MockHttpServletResponse();
        var original = new com.auraboot.framework.plugin.extension.integration.InstalledOriginalTransfer.Original(
                "01M76YEKYJB7VBH2DGC2K1C0B8", "01M76YEKYJB7VBH2DGC2K1C0B9",
                "sha256:" + "a".repeat(64), 2002, "source-snapshot.json", "application/json");
        doAnswer(invocation -> {
            invocation.<com.auraboot.framework.openplatform.service.InstalledOriginalOutput.Sink>getArgument(5).start(original);
            return null;
        }).when(installed).original(isNull(), anyString(), anyString(), anyString(), anyMap(), any());
        new ExternalEventIngressController(service, installed).original(null, "source", "claim", "source.original.v1",
                new org.springframework.util.LinkedMultiValueMap<>(), null, response);
        var request = new org.apache.coyote.Request();
        request.getMimeHeaders().addValue("Accept-Encoding").setString("gzip");
        var wire = new org.apache.coyote.Response();
        wire.setContentType(response.getContentType());
        wire.setContentLength(response.getContentLengthLong());
        for (String name : response.getHeaderNames()) for (String value : response.getHeaders(name))
            wire.getMimeHeaders().addValue(name).setString(value);
        var compression = new org.apache.coyote.CompressionConfig();
        compression.setCompression("on");
        compression.setCompressionMinSize(1024);
        compression.setCompressibleMimeType("application/json");
        org.junit.jupiter.api.Assertions.assertFalse(compression.useCompression(request, wire));
        org.junit.jupiter.api.Assertions.assertEquals(2002, wire.getContentLengthLong());
        org.junit.jupiter.api.Assertions.assertEquals("identity", response.getHeader("Content-Encoding"));
        org.junit.jupiter.api.Assertions.assertTrue(response.getHeader("Cache-Control").contains("no-transform"));
    }
    private final ExternalEventIngressService service = mock(ExternalEventIngressService.class);
    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(new ExternalEventIngressController(service, mock(InstalledIntegrationService.class)))
            .setCustomArgumentResolvers(new org.springframework.security.web.method.annotation.AuthenticationPrincipalArgumentResolver())
            .addFilters(new OpenApiRequestIdFilter(new ObjectMapper(), org.mockito.Mockito.mock(com.auraboot.framework.openplatform.mapper.OpenApiCallAuditMapper.class)))
            .setMessageConverters(new org.springframework.http.converter.StringHttpMessageConverter(),
                    new org.springframework.http.converter.json.MappingJackson2HttpMessageConverter(new ObjectMapper())).build();
    private static final String PATH = "/api/open/v1/event-sources/kingdee-procurement-orders/events";

    @Test void fieldErrorsAndRequestIdAreReturnedTogether() throws Exception {
        when(service.accept(any(), eq("kingdee-procurement-orders"), isNull(), anyString())).thenThrow(
                new ExternalEventIngressService.InvalidExternalEventException("invalid_business_request", "Correct the listed fields.", List.of(
                        new FieldError("data.orderIds", "required", "A nonempty array is required."),
                        new FieldError("data.order", "unsupported_field", "Send document identities, not business facts."))));
        mvc.perform(post(PATH).header("X-Request-Id", "request-123").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest()).andExpect(header().string("X-Request-Id", "request-123"))
                .andExpect(jsonPath("$.code").value("invalid_business_request"))
                .andExpect(jsonPath("$.message").value("Correct the listed fields."))
                .andExpect(jsonPath("$.requestId").value("request-123"))
                .andExpect(jsonPath("$.errors.length()").value(2))
                .andExpect(jsonPath("$.errors[0].field").value("data.orderIds"))
                .andExpect(jsonPath("$.errors[1].code").value("unsupported_field"));
    }
    @Test void conflictRemains409WithActionableExplanation() throws Exception {
        when(service.accept(any(), anyString(), any(), anyString())).thenThrow(new ExternalEventIngressService.IdempotencyConflictException());
        mvc.perform(post(PATH).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("idempotency_conflict"))
                .andExpect(jsonPath("$.message").isString()).andExpect(jsonPath("$.errors[0].code").value("conflict"))
                .andExpect(jsonPath("$.requestId").isString());
    }
    @Test void forbiddenResponseDoesNotDisclosePrivateBindingReason() throws Exception {
        when(service.accept(any(), anyString(), any(), anyString())).thenThrow(new SecurityException("private SQL / token / installation config"));
        mvc.perform(post(PATH).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("installation_binding_denied"))
                .andExpect(jsonPath("$.requestId").isString())
                .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("private SQL"))));
    }
    @Test void acceptanceKeepsEveryExistingResponseField() throws Exception {
        when(service.accept(any(), anyString(), any(), anyString())).thenReturn(new ExternalEventIngressService.IngressResult("generated-id", false, "request-pid"));
        mvc.perform(post(PATH).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isAccepted()).andExpect(jsonPath("$.eventId").value("generated-id"))
                .andExpect(jsonPath("$.duplicate").value(false)).andExpect(jsonPath("$.recordPid").value("request-pid"));
    }
}
