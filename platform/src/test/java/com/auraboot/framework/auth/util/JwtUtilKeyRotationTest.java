package com.auraboot.framework.auth.util;

import com.auraboot.framework.auth.dto.CustomUserDetails;
import com.auraboot.framework.auth.dto.SessionTokenContext;
import com.auraboot.framework.auth.constant.ExecutionScope;
import com.auraboot.framework.auth.constant.SessionStage;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Collections;

import static org.assertj.core.api.Assertions.*;

/**
 * Tests for JWT kid-based dual-key rotation in JwtUtil.
 */
class JwtUtilKeyRotationTest {

    private static final String SECRET_A = "secret-key-A-must-be-at-least-32-bytes-long!!";
    private static final String SECRET_B = "secret-key-B-must-be-at-least-32-bytes-long!!";
    private static final String KID_A = "key-a";
    private static final String KID_B = "key-b";

    private JwtUtil createUtil(String secret, String kid, String previousSecret, String previousKid) {
        JwtUtil util = new JwtUtil();
        ReflectionTestUtils.setField(util, "secret", secret);
        ReflectionTestUtils.setField(util, "kid", kid);
        ReflectionTestUtils.setField(util, "expiration", 3600L);
        ReflectionTestUtils.setField(util, "previousSecret", previousSecret != null ? previousSecret : "");
        ReflectionTestUtils.setField(util, "previousKid", previousKid != null ? previousKid : "");
        util.validateConfiguration();
        return util;
    }

    private CustomUserDetails mockUser(String userPid) {
        return new CustomUserDetails("testuser", "irrelevant", 1L, userPid,
                Collections.emptyList(), true, true, true, true);
    }

    // --- Token generation includes kid header ---

    @Test
    void generatedTokenContainsKidHeader() {
        JwtUtil util = createUtil(SECRET_A, KID_A, null, null);
        CustomUserDetails user = mockUser("pid-1");

        String token = util.generateTokenWithTenantId(user, "pid-1", 1L);
        String parsedKid = JwtUtil.parseKidFromHeader(token);

        assertThat(parsedKid).isEqualTo(KID_A);
    }

    @Test
    void tokenValidatesWithCurrentKey() {
        JwtUtil util = createUtil(SECRET_A, KID_A, null, null);
        CustomUserDetails user = mockUser("pid-1");

        String token = util.generateTokenWithTenantId(user, "pid-1", 1L);

        assertThat(util.validateToken(token, user)).isTrue();
        assertThat(util.extractUserPid(token)).isEqualTo("pid-1");
        assertThat(util.extractTenantId(token)).isEqualTo(1L);
    }

    @Test
    void twoTokensIssuedInSameSecondAreDistinct() {
        JwtUtil util = createUtil(SECRET_A, KID_A, null, null);
        CustomUserDetails user = mockUser("pid-1");

        String first = util.generateTokenWithTenantId(user, "pid-1", 1L);
        String second = util.generateTokenWithTenantId(user, "pid-1", 1L);

        assertThat(second).isNotEqualTo(first);
        assertThat(util.validateToken(second, user)).isTrue();
    }

    @Test
    void actorContextClaimsRoundTripIndependentlyFromSecurityVersion() {
        JwtUtil util = createUtil(SECRET_A, KID_A, null, null);
        CustomUserDetails user = mockUser("pid-actor");
        SessionTokenContext context = new SessionTokenContext(
                11L, 12L, 13L, 14L, ExecutionScope.PARTY,
                15L, 16L, SessionStage.READY, 7L, 3, false, null, null);

        String token = util.generateTokenWithContext(user, "pid-actor", context);

        assertThat(util.extractTenantId(token)).isEqualTo(11L);
        assertThat(util.extractMemberId(token)).isEqualTo(12L);
        assertThat(util.extractApplicationId(token)).isEqualTo(13L);
        assertThat(util.extractLoginChannelId(token)).isEqualTo(14L);
        assertThat(util.extractExecutionScope(token)).isEqualTo("party");
        assertThat(util.extractActorPartyId(token)).isEqualTo(15L);
        assertThat(util.extractPartyMembershipId(token)).isEqualTo(16L);
        assertThat(util.extractSessionStage(token)).isEqualTo("ready");
        assertThat(util.extractContextVersion(token)).isEqualTo(7L);
        assertThat(util.extractSecurityVersion(token)).isEqualTo(3);
    }

    @Test
    void impersonationTokenCarriesDualIdentityAndShortDeadline() {
        JwtUtil util = createUtil(SECRET_A, KID_A, null, null);
        CustomUserDetails user = mockUser("customer-pid");
        SessionTokenContext context = new SessionTokenContext(
                11L, 12L, 13L, 14L, ExecutionScope.TENANT,
                null, null, SessionStage.READY, 1L, 2,
                true, 99L, "web");

        Instant before = Instant.now();
        String token = util.generateImpersonationToken(
                user, "customer-pid", context, "session-pid", 1800);

        assertThat(util.extractSessionId(token)).isEqualTo("session-pid");
        assertThat(util.extractImpersonation(token)).isTrue();
        assertThat(util.extractOperatorUserId(token)).isEqualTo(99L);
        assertThat(util.extractClientType(token)).isEqualTo("web");
        assertThat(util.extractExpiration(token).toInstant())
                .isAfter(before.plusSeconds(1790))
                .isBefore(before.plusSeconds(1810));
    }

    @Test
    void impersonationTokenRequiresAnOperatorAndBoundedTtl() {
        JwtUtil util = createUtil(SECRET_A, KID_A, null, null);
        CustomUserDetails user = mockUser("customer-pid");
        SessionTokenContext missingOperator = new SessionTokenContext(
                11L, 12L, null, null, ExecutionScope.TENANT,
                null, null, SessionStage.READY, 1L, 0,
                true, null, "web");

        assertThatThrownBy(() -> util.generateImpersonationToken(
                user, "customer-pid", missingOperator, "sid", 1800))
                .isInstanceOf(IllegalArgumentException.class);
        SessionTokenContext valid = new SessionTokenContext(
                11L, 12L, null, null, ExecutionScope.TENANT,
                null, null, SessionStage.READY, 1L, 0,
                true, 99L, "web");
        assertThatThrownBy(() -> util.generateImpersonationToken(
                user, "customer-pid", valid, "sid", 3601))
                .isInstanceOf(IllegalArgumentException.class);
    }

    // --- Dual-key rotation: old tokens still verify ---

    @Test
    void oldTokenVerifiesWithPreviousKeyDuringRotation() {
        // Phase 1: sign token with key-A
        JwtUtil utilBefore = createUtil(SECRET_A, KID_A, null, null);
        CustomUserDetails user = mockUser("pid-1");
        String oldToken = utilBefore.generateTokenWithTenantId(user, "pid-1", 1L, 1);

        // Phase 2: rotate — key-B is current, key-A is previous
        JwtUtil utilAfter = createUtil(SECRET_B, KID_B, SECRET_A, KID_A);

        // Old token (kid=key-a) should still validate
        assertThat(utilAfter.validateToken(oldToken, user)).isTrue();
        assertThat(utilAfter.extractUserPid(oldToken)).isEqualTo("pid-1");
        assertThat(utilAfter.extractSecurityVersion(oldToken)).isEqualTo(1);
    }

    @Test
    void newTokenUsesNewKeyDuringRotation() {
        JwtUtil util = createUtil(SECRET_B, KID_B, SECRET_A, KID_A);
        CustomUserDetails user = mockUser("pid-2");

        String newToken = util.generateTokenWithTenantId(user, "pid-2", 2L);

        assertThat(JwtUtil.parseKidFromHeader(newToken)).isEqualTo(KID_B);
        assertThat(util.validateToken(newToken, user)).isTrue();
    }

    // --- After rotation complete: old key removed ---

    @Test
    void oldTokenFailsAfterPreviousKeyRemoved() {
        // Sign with key-A
        JwtUtil utilBefore = createUtil(SECRET_A, KID_A, null, null);
        CustomUserDetails user = mockUser("pid-1");
        String oldToken = utilBefore.generateTokenWithTenantId(user, "pid-1", 1L);

        // Rotation complete: only key-B, no previous
        JwtUtil utilFinal = createUtil(SECRET_B, KID_B, null, null);

        assertThatThrownBy(() -> utilFinal.extractUserPid(oldToken))
                .isInstanceOf(JwtUtil.InvalidSignature.class);
    }

    // --- Backward compatibility: tokens without kid ---

    @Test
    void legacyTokenWithoutKidVerifiesWithCurrentKey() {
        // Simulate a pre-rotation token (no kid header) signed with current secret
        // Issued by JJWT 0.13.0 with SECRET_A, no kid and expiration in 2100.
        String legacyToken = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwaWQtbGVnYWN5IiwidGVuYW50SWQiOjEsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjo0MTAyNDQ0ODAwfQ.ZZgrczqwIzvAQEH_Pg_4iQKOqDrkY2lzrxGU29BCXto";

        JwtUtil util = createUtil(SECRET_A, KID_A, null, null);
        assertThat(JwtUtil.parseKidFromHeader(legacyToken)).isNull();
        assertThat(util.extractUserPid(legacyToken)).isEqualTo("pid-legacy");
        assertThat(util.extractTenantId(legacyToken)).isEqualTo(1L);
    }

    // Fixed test-only JJWT 0.13.0 fixtures, signed before rotation with 32, 48 and 64 byte keys.
    @Test
    void existingSessionsSurviveProviderChangeAndKeyRotation() {
        String[] tokens = {
            "eyJraWQiOiJrZXktYSIsImFsZyI6IkhTMjU2In0.eyJzdWIiOiJwaWQtbGVnYWN5Iiwic2lkIjoiZXhpc3Rpbmctc2Vzc2lvbiIsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjoxNzAwMDAzNjAwfQ.fCWShDzb9eFFQnoAghHQ5z0c23Iy71Ed2OMyBipEKmc",
            "eyJraWQiOiJrZXktYSIsImFsZyI6IkhTMzg0In0.eyJzdWIiOiJwaWQtbGVnYWN5Iiwic2lkIjoiZXhpc3Rpbmctc2Vzc2lvbiIsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjoxNzAwMDAzNjAwfQ.0vWxNJfCX107c6a2dK9GLbGJ8BUlD-_BrpFmKYKUAhnXnCfPQjHNZiAVhcpXuL0M",
            "eyJraWQiOiJrZXktYSIsImFsZyI6IkhTNTEyIn0.eyJzdWIiOiJwaWQtbGVnYWN5Iiwic2lkIjoiZXhpc3Rpbmctc2Vzc2lvbiIsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjoxNzAwMDAzNjAwfQ.vkXAJsGqP7QCzhQN1byS6DI5bWhniMxJiPXCLifILaUcR-SxAaOugnjfTV5LIQ-0X9-7LtOoNjO7H3lQki3m2w"
        };
        for (int i = 0; i < tokens.length; i++) {
            JwtUtil util = createUtil(SECRET_B, KID_B, "a".repeat(32 + 16 * i), KID_A);
            ReflectionTestUtils.setField(util, "clock", java.time.Clock.fixed(
                    Instant.ofEpochSecond(1700000010L), java.time.ZoneOffset.UTC));
            assertThat(util.extractSessionId(tokens[i])).isEqualTo("existing-session");
            String renewed = util.renewSessionToken(tokens[i], "existing-session");
            assertThat(JwtUtil.parseKidFromHeader(renewed)).isEqualTo(KID_B);
            assertThat(util.extractUserPid(renewed)).isEqualTo("pid-legacy");
            assertThat(util.extractSessionId(renewed)).isEqualTo("existing-session");
        }
    }

    // --- Unknown kid is rejected ---

    @Test
    void unknownKidIsRejected() {
        // Sign with a completely different key/kid
        String rogueToken = createUtil("rogue-key-must-be-at-least-32-bytes-long!!!", "rogue-kid", null, null)
                .generateTokenWithTenantId(mockUser("pid-rogue"), "pid-rogue", 1L);

        JwtUtil util = createUtil(SECRET_A, KID_A, null, null);

        assertThatThrownBy(() -> util.extractUserPid(rogueToken))
                .isInstanceOf(JwtUtil.InvalidSignature.class)
                .hasMessageContaining("Unknown kid");
    }

    // --- Tampered kid causes signature failure ---

    @Test
    void tamperedKidCausesSignatureFailure() {
        // Sign with key-A / kid-A
        JwtUtil util = createUtil(SECRET_A, KID_A, SECRET_B, KID_B);
        CustomUserDetails user = mockUser("pid-1");
        String token = util.generateTokenWithTenantId(user, "pid-1", 1L);

        // Tamper: replace kid-A with kid-B in the header so it routes to key-B,
        // but the signature was made with key-A → verification fails
        String[] parts = token.split("\\.");
        String headerJson = new String(java.util.Base64.getUrlDecoder().decode(parts[0]), StandardCharsets.UTF_8);
        String tampered = headerJson.replace(KID_A, KID_B);
        String newHeader = java.util.Base64.getUrlEncoder().withoutPadding()
                .encodeToString(tampered.getBytes(StandardCharsets.UTF_8));
        String tamperedToken = newHeader + "." + parts[1] + "." + parts[2];

        assertThatThrownBy(() -> util.extractUserPid(tamperedToken))
                .isInstanceOf(JwtUtil.InvalidSignature.class);
    }

    // --- parseKidFromHeader edge cases ---

    @Test
    void parseKidFromMalformedTokenReturnsNull() {
        assertThat(JwtUtil.parseKidFromHeader("not-a-jwt")).isNull();
        assertThat(JwtUtil.parseKidFromHeader("")).isNull();
        assertThat(JwtUtil.parseKidFromHeader(".payload.sig")).isNull();
    }

    // --- Rotation state inspection ---

    @Test
    void rotationStateReflectsConfiguration() {
        JwtUtil single = createUtil(SECRET_A, KID_A, null, null);
        assertThat(single.isRotationActive()).isFalse();
        assertThat(single.getCurrentKid()).isEqualTo(KID_A);

        JwtUtil rotating = createUtil(SECRET_B, KID_B, SECRET_A, KID_A);
        assertThat(rotating.isRotationActive()).isTrue();
        assertThat(rotating.getCurrentKid()).isEqualTo(KID_B);
    }
}
