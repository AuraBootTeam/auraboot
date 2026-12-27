package com.auraboot.framework.auth.util;

import com.auraboot.framework.auth.dto.CustomUserDetails;
import com.auraboot.framework.auth.dto.SessionTokenContext;
import com.auraboot.framework.common.util.UlidGenerator;
import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.MACVerifier;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.text.ParseException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.stereotype.Component;

import jakarta.annotation.PostConstruct;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.Clock;
import java.util.Date;
import java.util.HashMap;
import java.util.Map;
import java.util.function.Function;

/**
 * JWT utility with dual-key rotation support via kid (Key ID) header.
 *
 * <p>Rotation flow:
 * <ol>
 *   <li>Normal: single key (secret + kid) signs and verifies all tokens</li>
 *   <li>Rotate: set previous-secret/previous-kid, deploy — new tokens use new key,
 *       old tokens still verify against previous key</li>
 *   <li>After one token lifetime (expiration), remove previous-secret/previous-kid</li>
 * </ol>
 */
@Slf4j
@Component
public class JwtUtil {

    private static final int MIN_SECRET_BYTES = 32; // 256 bits for HMAC-SHA256
    private static final long MAX_EXPIRATION_SECONDS = 7 * 24 * 3600; // 7 days
    private static final String DEV_DEFAULT_SECRET = "dev-only-secret-key-replace-in-production-min-32-chars";

    @Value("${security.jwt.secret}")
    private String secret;

    @Value("${spring.profiles.active:}")
    private String activeProfile;

    @Value("${security.jwt.kid:key-1}")
    private String kid;

    @Value("${security.jwt.expiration}")
    private Long expiration;

    @Value("${security.session.renew-window-seconds:15552000}")
    private long sessionLifetimeSeconds = 15552000L;

    @Value("${security.jwt.previous-secret:}")
    private String previousSecret;

    @Value("${security.jwt.previous-kid:}")
    private String previousKid;

    private Clock clock = Clock.systemUTC();
    private byte[] currentKey;
    private byte[] previousKey; // null when not in rotation

    @PostConstruct
    void validateConfiguration() {
        if (secret == null || secret.isBlank()) {
            throw new IllegalStateException("JWT secret must not be blank. Set security.jwt.secret in application.yml or environment.");
        }
        // Reject the default dev key in non-dev profiles
        if (DEV_DEFAULT_SECRET.equals(secret) && !isDevProfile()) {
            throw new IllegalStateException(
                "JWT secret is the default dev key. Set JWT_SECRET environment variable for non-dev profiles. "
                + "Generate with: openssl rand -base64 64");
        }
        if (DEV_DEFAULT_SECRET.equals(secret)) {
            log.warn("Using default dev JWT secret — DO NOT use in production.");
        }
        validateKeyLength(secret, "security.jwt.secret");
        if (expiration == null || expiration <= 0 || expiration > MAX_EXPIRATION_SECONDS) {
            throw new IllegalStateException(
                String.format("JWT expiration %d seconds exceeds maximum allowed %d seconds (7 days).", expiration, MAX_EXPIRATION_SECONDS));
        }

        if (sessionLifetimeSeconds <= 0) throw new IllegalStateException("Session lifetime must be positive");
        currentKey = secret.getBytes(StandardCharsets.UTF_8);

        if (previousSecret != null && !previousSecret.isBlank()) {
            validateKeyLength(previousSecret, "security.jwt.previous-secret");
            previousKey = previousSecret.getBytes(StandardCharsets.UTF_8);
            log.info("JWT key rotation active: current kid={}, previous kid={}", kid, previousKid);
        } else {
            previousKey = null;
        }
    }

    private void validateKeyLength(String key, String configName) {
        int keyBytes = key.getBytes(StandardCharsets.UTF_8).length;
        if (keyBytes < MIN_SECRET_BYTES) {
            throw new IllegalStateException(
                String.format("%s too short: %d bytes (minimum %d bytes / 256 bits). "
                    + "Use a cryptographically random string of at least 32 characters.", configName, keyBytes, MIN_SECRET_BYTES));
        }
    }

    /**
     * Resolve the signing key for verification based on the token's kid header.
     * Tokens without kid are treated as current key (backward compatible with pre-rotation tokens).
     */
    private byte[] resolveSigningKey(String tokenKid) {

        // No kid in token — legacy token, verify with current key
        if (tokenKid == null) {
            return currentKey;
        }
        if (kid.equals(tokenKid)) {
            return currentKey;
        }
        if (previousKey != null && tokenKid.equals(previousKid)) {
            return previousKey;
        }
        throw new InvalidSignature("Unknown kid");
    }

    /**
     * Parse kid from JWT header without verifying signature.
     * Safe because kid is only used to select which key to verify with —
     * a tampered kid simply causes signature verification to fail.
     */
    static String parseKidFromHeader(String token) {
        try {
            return SignedJWT.parse(token).getHeader().getKeyID();
        } catch (ParseException | IllegalArgumentException e) {
            return null;
        }
    }

    public static class TokenException extends RuntimeException {
        TokenException(String message) { super(message); }
        TokenException(String message, Exception cause) { super(message, cause); }
    }

    public static final class ExpiredToken extends IllegalArgumentException {
        public ExpiredToken() { super("Token expired"); }
    }

    public static final class InvalidSignature extends TokenException {
        InvalidSignature(String message) { super(message); }
    }

    // Match the algorithm previously selected by JJWT for the configured key length.
    private static JWSAlgorithm algorithm(byte[] key) {
        if (key.length >= 64) return JWSAlgorithm.HS512;
        if (key.length >= 48) return JWSAlgorithm.HS384;
        return JWSAlgorithm.HS256;
    }

    private JWTClaimsSet extractAllClaims(String token) {
        try {
            SignedJWT signed = SignedJWT.parse(token);
            JWSHeader header = signed.getHeader();
            byte[] key = resolveSigningKey(header.getKeyID());
            if (!algorithm(key).equals(header.getAlgorithm()) || !header.isBase64URLEncodePayload()
                    || header.getCustomParams().containsKey("zip") || !signed.verify(new MACVerifier(key))) {
                throw new InvalidSignature("Invalid signed session token");
            }
            JWTClaimsSet claims = signed.getJWTClaimsSet();
            Instant now = clock.instant();
            if (claims.getExpirationTime() == null || claims.getSubject() == null) {
                throw new TokenException("Missing required session claims");
            }
            Instant expiry = claims.getExpirationTime().toInstant();
            if (!expiry.isAfter(now)) throw new ExpiredToken();
            if (claims.getNotBeforeTime() != null && now.isBefore(claims.getNotBeforeTime().toInstant())) {
                throw new TokenException("Session token is not yet valid");
            }
            return claims;
        } catch (ParseException | JOSEException e) {
            throw new TokenException("Invalid session token", e);
        }
    }

    private String sign(Map<String, Object> claims, String subject, Instant issued, Instant expires) {
        JWTClaimsSet.Builder builder = new JWTClaimsSet.Builder();
        claims.forEach(builder::claim);
        SignedJWT signed = new SignedJWT(new JWSHeader.Builder(algorithm(currentKey)).keyID(kid).build(),
                builder.subject(subject).issueTime(Date.from(issued)).expirationTime(Date.from(expires)).build());
        try {
            signed.sign(new MACSigner(currentKey));
            return signed.serialize();
        } catch (JOSEException e) {
            throw new TokenException("Unable to sign session token", e);
        }
    }

    public <T> T extractClaim(String token, Function<JWTClaimsSet, T> claimsResolver) {
        final JWTClaimsSet claims = extractAllClaims(token);
        return claimsResolver.apply(claims);
    }

    public Date extractExpiration(String token) {
        return extractClaim(token, JWTClaimsSet::getExpirationTime);
    }

    public String extractIdentifier(String token) {
        return extractClaim(token, JWTClaimsSet::getSubject);
    }

    public String extractUserPid(String token) {
        return extractIdentifier(token);
    }

    public Long extractTenantId(String token) {
        return extractClaim(token, claims -> {
            Object tenantId = claims.getClaim("tenantId");
            return tenantId != null ? Long.valueOf(tenantId.toString()) : null;
        });
    }

    public Long extractMemberId(String token) {
        return extractClaim(token, claims -> {
            Object memberId = claims.getClaim("memberId");
            return memberId != null ? Long.valueOf(memberId.toString()) : null;
        });
    }

    public Long extractApplicationId(String token) {
        return extractLongClaim(token, "applicationId");
    }

    public Long extractLoginChannelId(String token) {
        return extractLongClaim(token, "loginChannelId");
    }

    public Long extractActorPartyId(String token) {
        return extractLongClaim(token, "actorPartyId");
    }

    public Long extractPartyMembershipId(String token) {
        return extractLongClaim(token, "partyMembershipId");
    }

    public boolean extractImpersonation(String token) {
        return extractClaim(token, claims -> Boolean.TRUE.equals(claims.getClaim("impersonation")));
    }

    public Long extractOperatorUserId(String token) {
        return extractLongClaim(token, "operatorUserId");
    }

    public String extractClientType(String token) {
        return extractStringClaim(token, "clientType");
    }

    public String extractExecutionScope(String token) {
        return extractStringClaim(token, "executionScope");
    }

    public String extractSessionStage(String token) {
        return extractStringClaim(token, "sessionStage");
    }

    public long extractContextVersion(String token) {
        Long value = extractLongClaim(token, "cv");
        return value == null ? 1 : value;
    }

    private Long extractLongClaim(String token, String name) {
        return extractClaim(token, claims -> {
            Object value = claims.getClaim(name);
            return value == null ? null : Long.valueOf(value.toString());
        });
    }

    private String extractStringClaim(String token, String name) {
        return extractClaim(token, claims -> {
            Object value = claims.getClaim(name);
            return value == null ? null : value.toString();
        });
    }

    /**
     * Extract security version from token. Returns 0 if not present (backward compatible).
     */
    public int extractSecurityVersion(String token) {
        return extractClaim(token, claims -> {
            Object sv = claims.getClaim("sv");
            return sv != null ? Integer.parseInt(sv.toString()) : 0;
        });
    }

    public String extractSessionId(String token) {
        return extractStringClaim(token, "sid");
    }

    /** Preserve the authenticated login deadline when changing execution context. */
    public String inheritSessionLifetime(String newToken, String previousToken) {
        JWTClaimsSet previous = extractAllClaims(previousToken);
        Map<String, Object> next = new HashMap<>(extractAllClaims(newToken).getClaims());
        if (!previous.getSubject().equals(next.get("sub"))) {
            throw new IllegalArgumentException("Session subject mismatch");
        }
        copyLifetime(previous, next);
        return createToken(next, previous.getSubject());
    }

    /** Verification rejects expired tokens; renewal never revives one. */
    public String renewSessionToken(String token, String sessionPid) {
        JWTClaimsSet previous = extractAllClaims(token);
        if (!previous.getExpirationTime().toInstant().isAfter(clock.instant())) throw new IllegalArgumentException("Token expired");
        if (previous.getClaim("scope") != null) throw new IllegalArgumentException("Scoped tokens cannot renew login sessions");
        Map<String, Object> claims = new HashMap<>(previous.getClaims());
        copyLifetime(previous, claims);
        claims.put("sid", sessionPid);
        return createToken(claims, previous.getSubject());
    }

    private void copyLifetime(JWTClaimsSet previous, Map<String, Object> next) {
        Object started = previous.getClaim("auth_time");
        long origin = started == null ? previous.getIssueTime().toInstant().getEpochSecond()
                : Long.parseLong(started.toString());
        Object deadline = previous.getClaim("session_exp");
        next.put("auth_time", origin);
        next.put("session_exp", deadline == null ? origin + sessionLifetimeSeconds
                : Long.parseLong(deadline.toString()));
    }

    private String createToken(Map<String, Object> claims, String subjectByUserPid) {
        Instant now = clock.instant();
        claims.putIfAbsent("sid", UlidGenerator.generate());
        claims.putIfAbsent("auth_time", now.getEpochSecond());
        claims.putIfAbsent("session_exp", now.plusSeconds(sessionLifetimeSeconds).getEpochSecond());
        Instant deadline = Instant.ofEpochSecond(Long.parseLong(claims.get("session_exp").toString()));
        if (!deadline.isAfter(now)) throw new IllegalArgumentException("Absolute session deadline reached");
        Instant tokenExpiry = now.plusSeconds(expiration);
        if (tokenExpiry.isAfter(deadline)) tokenExpiry = deadline;
        claims.put("jti", java.util.UUID.randomUUID().toString());
        return sign(claims, subjectByUserPid, now, tokenExpiry);
    }

    /**
     * The {@code scope} claim, or null when the token does not carry one.
     *
     * <p>A token without a scope is an ordinary user token and gets the full authenticated
     * surface. A token with a scope is confined to whatever {@code TokenScopePolicy} declares
     * for it — see {@code ScopeRestrictionFilter}.
     */
    public String extractScope(String token) {
        return extractClaim(token, claims -> {
            Object scope = claims.getClaim("scope");
            return scope != null ? scope.toString() : null;
        });
    }

    /**
     * Mint a scoped token for a subject that is <em>not</em> a platform user — an embedded-widget
     * visitor, say. Such a subject cannot be resolved by {@code UnifiedUserDetailsService}, so a
     * scoped token must never reach {@code JwtAuthenticationFilter}; {@code ScopeRestrictionFilter}
     * confines it to the paths its policy allows.
     *
     * <p>TTL is explicit rather than the global {@code security.jwt.expiration} (24h): a token
     * handed to an anonymous browser on a third-party origin should live minutes, not a day.
     */
    public String generateScopedToken(String subject, String scope, Map<String, Object> extraClaims, long ttlSeconds) {
        if (scope == null || scope.isBlank()) {
            throw new IllegalArgumentException("scope is required for a scoped token");
        }
        Map<String, Object> claims = new HashMap<>();
        if (extraClaims != null) {
            claims.putAll(extraClaims);
        }
        claims.put("scope", scope);
        Instant now = clock.instant();
        return sign(claims, subject, now, now.plusSeconds(ttlSeconds));
    }

    public String generateTokenWithTenantId(UserDetails userDetails, String userPid, Long tenantId) {
        return generateTokenWithTenantId(userDetails, userPid, tenantId, null, 0);
    }

    public String generateTokenWithTenantId(UserDetails userDetails, String userPid, Long tenantId, int securityVersion) {
        return generateTokenWithTenantId(userDetails, userPid, tenantId, null, securityVersion);
    }

    public String generateTokenWithTenantId(UserDetails userDetails, String userPid, Long tenantId, Long memberId, int securityVersion) {
        return generateTokenWithContext(
                userDetails,
                userPid,
                SessionTokenContext.tenant(tenantId, memberId, securityVersion));
    }

    public String generateTokenWithContext(
            UserDetails userDetails,
            String userPid,
            SessionTokenContext context) {
        return createToken(claimsForContext(userDetails, context), userPid);
    }

    /** Mint a non-renewable login token with an explicit short absolute lifetime. */
    public String generateImpersonationToken(
            UserDetails userDetails,
            String userPid,
            SessionTokenContext context,
            String sessionPid,
            long ttlSeconds) {
        if (!context.impersonation()) {
            throw new IllegalArgumentException("Impersonation context is required");
        }
        if (ttlSeconds <= 0 || ttlSeconds > 3600) {
            throw new IllegalArgumentException("Impersonation TTL must be between 1 and 3600 seconds");
        }
        Instant now = clock.instant();
        Map<String, Object> claims = claimsForContext(userDetails, context);
        claims.put("sid", sessionPid);
        claims.put("auth_time", now.getEpochSecond());
        claims.put("session_exp", now.plusSeconds(ttlSeconds).getEpochSecond());
        return createToken(claims, userPid);
    }

    private Map<String, Object> claimsForContext(UserDetails userDetails, SessionTokenContext context) {
        Map<String, Object> claims = new HashMap<>();
        claims.put("name", userDetails.getUsername());
        if (context.tenantId() != null) claims.put("tenantId", context.tenantId());
        if (context.memberId() != null) claims.put("memberId", context.memberId());
        if (context.applicationId() != null) claims.put("applicationId", context.applicationId());
        if (context.loginChannelId() != null) claims.put("loginChannelId", context.loginChannelId());
        if (context.executionScope() != null) claims.put("executionScope", context.executionScope().getCode());
        if (context.actorPartyId() != null) claims.put("actorPartyId", context.actorPartyId());
        if (context.partyMembershipId() != null) claims.put("partyMembershipId", context.partyMembershipId());
        if (context.sessionStage() != null) claims.put("sessionStage", context.sessionStage().getCode());
        claims.put("cv", Math.max(1, context.contextVersion()));
        if (context.securityVersion() > 0) claims.put("sv", context.securityVersion());
        if (context.impersonation()) {
            if (context.operatorUserId() == null) {
                throw new IllegalArgumentException("Impersonation token requires an operator user");
            }
            claims.put("impersonation", true);
            claims.put("operatorUserId", context.operatorUserId());
            if (context.clientType() != null && !context.clientType().isBlank()) {
                claims.put("clientType", context.clientType());
            }
        }
        return claims;
    }

    public Boolean validateToken(String token, UserDetails userDetails) {
        final String tokenUserPid = extractUserPid(token);
        final String userPid = ((CustomUserDetails) userDetails).getUserPid();
        return (tokenUserPid.equals(userPid) && !isTokenExpired(token));
    }

    private Boolean isTokenExpired(String token) {
        return extractExpiration(token).before(Date.from(clock.instant()));
    }

    /** Visible for testing — returns the current kid. */
    String getCurrentKid() {
        return kid;
    }

    /** Visible for testing — returns whether rotation is active. */
    boolean isRotationActive() {
        return previousKey != null;
    }

    private boolean isDevProfile() {
        if (activeProfile == null || activeProfile.isBlank()) {
            return true; // No profile = local dev
        }
        return activeProfile.contains("dev") || activeProfile.contains("local")
                || activeProfile.contains("test") || activeProfile.contains("integration-test");
    }
}
