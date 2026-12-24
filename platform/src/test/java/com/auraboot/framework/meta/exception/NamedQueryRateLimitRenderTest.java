package com.auraboot.framework.meta.exception;

import com.auraboot.framework.i18n.service.I18nService;
import com.auraboot.framework.i18n.util.I18nLocaleResolver;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class NamedQueryRateLimitRenderTest {
    private final MetaApiExceptionHandler advice = new MetaApiExceptionHandler();

    @Test
    void usesTheLocaleAndKeepsQueryDetailsOffTheWire() {
        var request = new MockHttpServletRequest();
        request.addHeader("X-Locale", "en-US");
        var translations = mock(I18nService.class);
        when(translations.getValue(eq("en-US"), eq("common.error.queryRateLimit"), anyString()))
                .thenReturn("Please retry in one minute.");
        ReflectionTestUtils.setField(advice, "localeResolver", new I18nLocaleResolver());
        ReflectionTestUtils.setField(advice, "i18nService", translations);
        var response = advice.handleQueryRateLimit(new NamedQueryRateLimitException("private_query", 120), request);
        assertThat(response.getStatusCode().value()).isEqualTo(429);
        assertThat(response.getHeaders().getFirst("Retry-After")).isEqualTo("60");
        assertThat(response.getBody().getCode()).isEqualTo("429");
        assertThat(response.getBody().getMessage()).isEqualTo("Please retry in one minute.");
        assertThat(response.getBody().getContext()).isNull();
    }

    @Test
    void messageTextAloneCannotReclassifyBusinessFailures() {
        var response = advice.handleMetaServiceException(new MetaServiceException("Rate limit exceeded"));
        assertThat(response.getStatusCode().value()).isEqualTo(400);
        assertThat(response.getBody().getCode()).isEqualTo("40000");
    }
}
