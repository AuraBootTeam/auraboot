package com.auraboot.framework.openplatform.controller;

import com.auraboot.framework.openplatform.service.ExternalEventIngressService;
import com.auraboot.framework.openplatform.service.InstalledIntegrationService;
import com.auraboot.framework.openplatform.service.InstalledIntegrationRegistry;
import com.auraboot.framework.openplatform.security.OpenApiRequestIdFilter;
import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension;
import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.dao.CannotSerializeTransactionException;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class ExternalEventIngressControllerTest {
    private final ExternalEventIngressService service = mock(ExternalEventIngressService.class);
    private final InstalledIntegrationRegistry registry = mock(InstalledIntegrationRegistry.class);
    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(new ExternalEventIngressController(service, mock(InstalledIntegrationService.class), registry))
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
                .andExpect(jsonPath("$.message").value("业务数据校验失败，请按字段提示修改后重新发送。"))
                .andExpect(jsonPath("$.requestId").value("request-123"))
                .andExpect(jsonPath("$.errors.length()").value(2))
                .andExpect(jsonPath("$.errors[0].field").value("data.orderIds"))
                .andExpect(jsonPath("$.errors[1].code").value("unsupported_field"));
    }

    @Test void providerWarningIsTranslatedAtResponseTimeWithoutLeakingTheKey() throws Exception {
        String key = "qo_pr.error.requisition_order_already_created";
        var provider = mock(ExternalEventIngressExtension.class);
        when(registry.errorMessageProvider("kingdee-procurement-orders")).thenReturn(Optional.of(provider));
        when(provider.ingressErrorMessage(key, "zh-CN")).thenReturn(Optional.of("采购订单已创建，不支持重新询价。"));
        when(provider.ingressErrorMessage(key, "en-US")).thenReturn(Optional.of("A purchase order has already been created."));
        when(service.accept(any(), anyString(), isNull(), anyString())).thenThrow(
                new ExternalEventIngressService.InvalidExternalEventException("invalid_business_request", "source_conflict",
                        "Business request conflict", List.of(FieldError.localized("data.requisition.requisitionId",
                        "requisition_order_already_created", key))));
        mvc.perform(post(PATH).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors[0].message").value("采购订单已创建，不支持重新询价。"))
                .andExpect(jsonPath("$.errors[0].messageKey").doesNotExist());
        mvc.perform(post(PATH).header("Accept-Language", "fr-FR, zh;q=0.5, en-GB;q=0.9")
                        .header("X-Locale", "zh-CN").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("invalid_business_request"))
                .andExpect(jsonPath("$.errors[0].code").value("requisition_order_already_created"))
                .andExpect(jsonPath("$.errors[0].message").value("A purchase order has already been created."));
    }

    @Test void otherIntegrationKeepsOriginalErrorText() throws Exception {
        when(service.accept(any(), anyString(), isNull(), anyString())).thenThrow(
                new ExternalEventIngressService.InvalidExternalEventException("invalid_business_request", "Original message", List.of()));
        mvc.perform(post("/api/open/v1/event-sources/another-source/events")
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.message").value("Original message"));
    }
    @Test void conflictRemains409WithActionableExplanation() throws Exception {
        when(service.accept(any(), anyString(), any(), anyString())).thenThrow(new ExternalEventIngressService.IdempotencyConflictException());
        mvc.perform(post(PATH).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("idempotency_conflict"))
                .andExpect(jsonPath("$.message").isString()).andExpect(jsonPath("$.errors[0].code").value("conflict"))
                .andExpect(jsonPath("$.requestId").isString());
    }
    @Test void serializationCollisionReevaluatesTheSameRequestAgainstTheCommittedClaim() throws Exception {
        when(service.accept(any(), anyString(), eq("stable-key"), eq("{}")))
                .thenThrow(new ExternalEventIngressService.ConcurrentAdmissionClaimException(
                        new CannotSerializeTransactionException("stale snapshot")))
                .thenThrow(new ExternalEventIngressService.IdempotencyConflictException());
        mvc.perform(post(PATH).header("Idempotency-Key", "stable-key")
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("idempotency_conflict"));
        verify(service, times(2)).accept(any(), eq("kingdee-procurement-orders"), eq("stable-key"), eq("{}"));
    }
    @Test void forbiddenResponseDoesNotDisclosePrivateBindingReason() throws Exception {
        when(service.accept(any(), anyString(), any(), anyString())).thenThrow(new SecurityException("private SQL / token / installation config"));
        mvc.perform(post(PATH).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("installation_binding_denied"))
                .andExpect(jsonPath("$.requestId").isString())
                .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("private SQL"))));
    }

    @Test void serializationFailureOutsideTheAdmissionClaimIsNotReplayed() {
        var controller = new ExternalEventIngressController(service, mock(InstalledIntegrationService.class), registry);
        var failure = new org.springframework.dao.CannotSerializeTransactionException("handler serialization");
        when(service.accept(null, "kingdee-procurement-orders", null, "{}")).thenThrow(failure);

        org.junit.jupiter.api.Assertions.assertSame(failure, org.junit.jupiter.api.Assertions.assertThrows(
                org.springframework.dao.CannotSerializeTransactionException.class,
                () -> controller.accept(null, "kingdee-procurement-orders", null, "{}")));
        verify(service).accept(null, "kingdee-procurement-orders", null, "{}");
    }

    @Test void acceptanceKeepsEveryExistingResponseField() throws Exception {
        when(service.accept(any(), anyString(), any(), anyString())).thenReturn(new ExternalEventIngressService.IngressResult("generated-id", false, "request-pid"));
        mvc.perform(post(PATH).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isAccepted()).andExpect(jsonPath("$.eventId").value("generated-id"))
                .andExpect(jsonPath("$.duplicate").value(false)).andExpect(jsonPath("$.recordPid").value("request-pid"));
    }
}
