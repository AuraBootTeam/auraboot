package com.auraboot.framework.application.security;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.openplatform.mapper.OpenApiCallAuditMapper;
import com.auraboot.framework.openplatform.security.OpenApiRequestIdFilter;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

class ExternalMachineAuthenticationFilterTest {

    @AfterEach
    void clearContext() {
        MetaContext.clear();
        SecurityContextHolder.clearContext();
    }

    @Test
    void supportedRequestEstablishesTenantAuthenticationAndAlwaysClearsIt() throws Exception {
        AtomicBoolean audited = new AtomicBoolean();
        ExternalMachineAuthenticator authenticator = new ExternalMachineAuthenticator() {
            public boolean supports(jakarta.servlet.http.HttpServletRequest request) { return true; }
            public MachinePrincipal authenticate(jakarta.servlet.http.HttpServletRequest request) {
                return new MachinePrincipal(42L, "token-pid", "ERP application", Set.of("openapi.profile.read"));
            }
            public void recordCall(MachinePrincipal principal,
                                   jakarta.servlet.http.HttpServletRequest request,
                                   int status, long durationMillis) {
                audited.set(status == 200 && principal.tenantId() == 42L);
            }
        };
        var filter = new ExternalMachineAuthenticationFilter(List.of(authenticator), new ObjectMapper());
        var request = new MockHttpServletRequest("GET", "/api/open/v1/whoami");
        request.setServletPath("/api/open/v1/whoami");
        var response = new MockHttpServletResponse();
        FilterChain chain = (req, res) -> {
            assertEquals(42L, MetaContext.getCurrentTenantId());
            assertNull(MetaContext.getCurrentUserId());
            assertNull(MetaContext.getCurrentUserPid());
            assertNull(MetaContext.getCurrentUsername());
            assertEquals("token-pid", MachineDataAccessContext.principal().subjectPid());
            assertTrue(SecurityContextHolder.getContext().getAuthentication().isAuthenticated());
            assertTrue(Boolean.TRUE.equals(request.getAttribute(
                    ExternalMachineAuthenticationFilter.AUTHENTICATED_ATTRIBUTE)));
        };

        filter.doFilter(request, response, chain);

        assertTrue(audited.get());
        assertFalse(MetaContext.exists());
        assertNull(SecurityContextHolder.getContext().getAuthentication());
    }

    @Test
    void policyRejectionDoesNotReachController() throws Exception {
        AtomicBoolean failureAudited = new AtomicBoolean();
        ExternalMachineAuthenticator authenticator = new ExternalMachineAuthenticator() {
            public boolean supports(jakarta.servlet.http.HttpServletRequest request) { return true; }
            public MachinePrincipal authenticate(jakarta.servlet.http.HttpServletRequest request) {
                throw new ExternalMachineAuthException(429, "rate_limit_exceeded");
            }
            public void recordAuthenticationFailure(jakarta.servlet.http.HttpServletRequest request,
                                                    int status, String code, long durationMillis) {
                assertEquals(429, status);
                assertEquals("rate_limit_exceeded", code);
                assertTrue(durationMillis >= 0);
                assertNull(MachineDataAccessContext.principal());
                failureAudited.set(true);
            }
        };
        var filter = new ExternalMachineAuthenticationFilter(List.of(authenticator), new ObjectMapper());
        var request = new MockHttpServletRequest("GET", "/api/open/v1/whoami");
        request.setServletPath("/api/open/v1/whoami");
        var response = new MockHttpServletResponse();
        AtomicBoolean chained = new AtomicBoolean();

        filter.doFilter(request, response, (req, res) -> chained.set(true));

        assertEquals(429, response.getStatus());
        assertTrue(response.getContentAsString().contains("rate_limit_exceeded"));
        assertFalse(chained.get());
        assertTrue(failureAudited.get());
    }

    @Test
    void unauthenticatedOpenApiResponseRetainsJsonBodyWhenThereIsNoInstallationAuditTarget() throws Exception {
        var mapper = new ObjectMapper();
        var audit = mock(OpenApiCallAuditMapper.class);
        var requestId = new OpenApiRequestIdFilter(mapper, audit);
        var authenticator = new ExternalMachineAuthenticator() {
            public boolean supports(jakarta.servlet.http.HttpServletRequest request) { return true; }
            public MachinePrincipal authenticate(jakarta.servlet.http.HttpServletRequest request) {
                throw new ExternalMachineAuthException(401, "invalid_token");
            }
        };
        var authentication = new ExternalMachineAuthenticationFilter(List.of(authenticator), mapper);
        var request = new MockHttpServletRequest("GET", "/api/open/v1/whoami");
        request.addHeader("X-Request-Id", "procurement-auth-test");
        var response = new MockHttpServletResponse();

        requestId.doFilter(request, response, (req, res) ->
                authentication.doFilter(req, res, (unusedRequest, unusedResponse) -> fail("Controller reached")));

        assertEquals(401, response.getStatus());
        assertEquals("procurement-auth-test", response.getHeader("X-Request-Id"));
        assertEquals("invalid_token", mapper.readTree(response.getContentAsByteArray()).path("code").asText());
        verifyNoInteractions(audit);
    }

    @Test
    void procurementAuthenticationUsesResponseLanguageWithoutChangingItsCode() throws Exception {
        ExternalMachineAuthenticator authenticator = new ExternalMachineAuthenticator() {
            public boolean supports(jakarta.servlet.http.HttpServletRequest request) { return true; }
            public MachinePrincipal authenticate(jakarta.servlet.http.HttpServletRequest request) {
                throw new ExternalMachineAuthException(401, "invalid_token");
            }
        };
        var mapper = new ObjectMapper();
        var filter = new ExternalMachineAuthenticationFilter(List.of(authenticator), mapper);
        String path = "/api/open/v1/event-sources/kingdee-procurement/events";
        var chinese = new MockHttpServletResponse();
        filter.doFilter(new MockHttpServletRequest("POST", path), chinese,
                (request, response) -> { throw new AssertionError("Authentication must fail"); });
        assertEquals(401, chinese.getStatus());
        assertEquals("invalid_token", mapper.readTree(chinese.getContentAsByteArray()).path("code").asText());
        assertEquals("接口令牌缺失或无效，请核对当前环境的令牌。",
                mapper.readTree(chinese.getContentAsByteArray()).path("message").asText());

        var english = new MockHttpServletResponse();
        var request = new MockHttpServletRequest("POST", path);
        request.addHeader("Accept-Language", "en-US");
        filter.doFilter(request, english, (req, response) -> { throw new AssertionError("Authentication must fail"); });
        assertEquals(401, english.getStatus());
        assertEquals("The integration token is missing or invalid. Check the token for this environment.",
                mapper.readTree(english.getContentAsByteArray()).path("message").asText());
    }

    @Test
    void unhandledFailureIsAuditedAsServerErrorAndClearsMachineIdentity() {
        var auditedStatus = new java.util.concurrent.atomic.AtomicInteger();
        ExternalMachineAuthenticator authenticator = new ExternalMachineAuthenticator() {
            public boolean supports(jakarta.servlet.http.HttpServletRequest request) { return true; }
            public MachinePrincipal authenticate(jakarta.servlet.http.HttpServletRequest request) {
                return new MachinePrincipal(42L, "token-pid", "Application", Set.of());
            }
            public void recordCall(MachinePrincipal principal, jakarta.servlet.http.HttpServletRequest request,
                                   int status, long durationMillis) { auditedStatus.set(status); }
        };
        var filter = new ExternalMachineAuthenticationFilter(List.of(authenticator), new ObjectMapper());
        assertThrows(IllegalStateException.class, () -> filter.doFilter(
                new MockHttpServletRequest("GET", "/api/open/v1/whoami"), new MockHttpServletResponse(),
                (request, response) -> { throw new IllegalStateException("Controlled business failure"); }));
        assertEquals(500, auditedStatus.get());
        assertNull(MachineDataAccessContext.principal());
        assertFalse(MetaContext.exists());
        assertNull(SecurityContextHolder.getContext().getAuthentication());
    }
}
