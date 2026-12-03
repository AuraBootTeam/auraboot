package com.auraboot.framework.openplatform.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import java.time.Instant;
import java.util.List;
import java.util.Set;

public final class OpenPlatformDtos {
    private OpenPlatformDtos() {
    }

    public record CreateApplicationRequest(
            @NotBlank @Size(max = 160) String name,
            @Size(max = 1000) String description) {
    }

    public record InstallApplicationRequest(
            @NotBlank @Pattern(regexp = "development|staging|production") String environment,
            @NotEmpty Set<@Pattern(regexp = "[a-z][a-z0-9._:-]{2,159}") String> scopes,
            @Min(1) @Max(100000) Integer rateLimitPerMinute) {
    }

    public record UpdateInstallationScopesRequest(
            @NotEmpty Set<@Pattern(regexp = "[a-z][a-z0-9._:-]{2,159}") String> scopes) {
    }

    public record ApplicationView(String pid, String name, String description, String status,
                                  Instant createdAt, String accessRole, ApplicationPermissions permissions,
                                  List<ApplicationMemberView> members,
                                  List<InstallationView> installations) {
    }

    public record OpenPlatformAccessView(boolean platformAdmin, boolean canCreateApplications,
                                        boolean canManageModelNotifications) { }

    public record ApplicationPermissions(boolean manageMembers, boolean disableApplication,
                                         boolean manageRuntime, boolean readOperations) { }

    public record ApplicationMemberView(String userPid, String displayName, String email,
                                        String role, Instant createdAt) { }

    public record UpsertApplicationMemberRequest(
            @NotBlank @Pattern(regexp = "owner|maintainer|viewer") String role) { }

    public record InstallationView(String pid, String environment, String status,
                                   Set<String> scopes, Integer rateLimitPerMinute, Instant installedAt) {
    }

    public record CredentialSecret(String credentialPid, String clientId, String clientSecret,
                                   Instant createdAt, Instant expiresAt) {
    }

    public record CredentialView(String pid, String clientId, String status,
                                 Instant createdAt, Instant expiresAt, Instant lastUsedAt) {
    }

    public record RotateCredentialRequest(@Min(5) @Max(10080) Integer graceMinutes) { }

    public record RotatedCredentialSecret(CredentialSecret credential, String replacedCredentialPid,
                                          Instant replacedCredentialExpiresAt) { }

    public record OperationsOverview(int windowHours, Instant since, long totalCalls,
                                     long errorCalls, long throttledCalls, double errorRate,
                                     double p95DurationMs, long deadLetterCount) { }

    public record CallAuditFilters(String eventId, String recordPid, String auditPid, Instant since, Instant until,
                                   Long minDurationMs) { }

    public record CallAuditView(String requestId, String method, String path, Integer status,
                                Long durationMs, Instant occurredAt, String actorKind, String applicationPid,
                                String installationPid, String capability, String resource, String operation,
                                String recordPid, Boolean idempotentReplay, String auditPid, String eventId) { }

    public record CallAuditOutcome(String receiptState, String processingDeliveryState, String observedOutcome) { }

    public record CallAuditDetail(String auditPid, String requestId, String method, String path,
                                  Integer status, Long durationMs, Instant occurredAt,
                                  String remoteAddress, String captureState,
                                  com.fasterxml.jackson.databind.JsonNode httpDetails) { }

    public record WebhookOperationsQuery(String status, String deliveryPid, String subscriptionPid, String eventId,
            String requestId, String keyword, Instant since, Instant until, Integer offset, Integer limit) { }

    public record WebhookDeliveryView(String pid, String subscriptionName, String eventId, String requestId,
                                      String status, Integer retryCount, Integer maxRetries,
                                      Integer responseStatus, String failureReason,
                                      Instant nextRetryAt, Instant lastAttemptAt, Instant deliveredAt,
                                      Integer replayCount, Instant lastReplayedAt, Instant createdAt,
                                      boolean replayable, String subscriptionPid, boolean testDelivery) { }

    public record WebhookSubscriptionHealthView(String pid, String name, String eventType,
                                                Integer eventVersion, Integer catalogCurrentVersion,
                                                boolean compatible, String rotationStatus,
                                                Instant secretRotatedAt, Instant rotationDueAt,
                                                boolean enabled, boolean canTest, Integer maxRetries, Integer timeoutMs) { }

    public record TokenResponse(
            @JsonProperty("access_token") String accessToken,
            @JsonProperty("token_type") String tokenType,
            @JsonProperty("expires_in") long expiresIn,
            String scope) {
    }
}
