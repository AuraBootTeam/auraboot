package com.auraboot.framework.application.security;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.openplatform.ProcurementIngressErrors;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.MDC;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Establishes an authenticated tenant context for module-declared external API paths. */
@Component
public class ExternalMachineAuthenticationFilter extends OncePerRequestFilter {

    public static final String AUTHENTICATED_ATTRIBUTE =
            ExternalMachineAuthenticationFilter.class.getName() + ".authenticated";

    private final List<ExternalMachineAuthenticator> authenticators;
    private final ObjectMapper objectMapper;

    public ExternalMachineAuthenticationFilter(List<ExternalMachineAuthenticator> authenticators,
                                               ObjectMapper objectMapper) {
        this.authenticators = authenticators;
        this.objectMapper = objectMapper;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                    FilterChain filterChain) throws ServletException, IOException {
        ExternalMachineAuthenticator authenticator = authenticators.stream()
                .filter(candidate -> candidate.supports(request))
                .findFirst()
                .orElse(null);
        if (authenticator == null) {
            filterChain.doFilter(request, response);
            return;
        }

        long startedAt = System.nanoTime();
        ExternalMachineAuthenticator.MachinePrincipal principal;
        try {
            principal = authenticator.authenticate(request);
        } catch (ExternalMachineAuthException exception) {
            authenticator.recordAuthenticationFailure(request, exception.status(), exception.code(),
                    (System.nanoTime() - startedAt) / 1_000_000L);
            writeError(request, response, exception.status(), exception.code());
            return;
        } catch (RuntimeException exception) {
            authenticator.recordAuthenticationFailure(request, HttpServletResponse.SC_UNAUTHORIZED, "invalid_token",
                    (System.nanoTime() - startedAt) / 1_000_000L);
            writeError(request, response, HttpServletResponse.SC_UNAUTHORIZED, "invalid_token");
            return;
        }

        if (principal == null || principal.tenantId() == null || principal.subjectPid() == null) {
            authenticator.recordAuthenticationFailure(request, HttpServletResponse.SC_UNAUTHORIZED, "invalid_token",
                    (System.nanoTime() - startedAt) / 1_000_000L);
            writeError(request, response, HttpServletResponse.SC_UNAUTHORIZED, "invalid_token");
            return;
        }

        var authorities = principal.scopes().stream()
                .map(scope -> new SimpleGrantedAuthority("SCOPE_" + scope))
                .toList();
        var authentication = new UsernamePasswordAuthenticationToken(
                principal, null, authorities);
        SecurityContextHolder.getContext().setAuthentication(authentication);
        MetaContext.setContext(principal.tenantId(), null, null, null);
        MetaContext.setMemberId(null);
        request.setAttribute(AUTHENTICATED_ATTRIBUTE, Boolean.TRUE);
        MDC.put("tenantId", String.valueOf(principal.tenantId()));

        boolean completed = false;
        try (var machineScope = MachineDataAccessContext.begin(principal)) {
            filterChain.doFilter(request, response);
            completed = true;
        } finally {
            long durationMillis = (System.nanoTime() - startedAt) / 1_000_000L;
            try {
                authenticator.recordCall(principal, request,
                        completed ? response.getStatus() : HttpServletResponse.SC_INTERNAL_SERVER_ERROR, durationMillis);
            } finally {
                MetaContext.clear();
                MDC.remove("tenantId");
                SecurityContextHolder.clearContext();
            }
        }
    }

    private void writeError(HttpServletRequest request, HttpServletResponse response, int status, String code) throws IOException {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("success", false);
        body.put("code", code);
        String language = ProcurementIngressErrors.language(request.getHeader("Accept-Language"));
        body.put("message", ProcurementIngressErrors.source(request) == null ? code
                : ProcurementIngressErrors.message(language, code, code));
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write(objectMapper.writeValueAsString(body));
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return "OPTIONS".equalsIgnoreCase(request.getMethod());
    }
}
