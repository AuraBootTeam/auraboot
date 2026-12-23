package com.auraboot.framework.application.tenant;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.access.AccessDeniedException;

import static com.auraboot.framework.application.tenant.MetaContext.CommandExecutionMode.*;
import static org.assertj.core.api.Assertions.*;

class CommandExecutionModeTest {
    @BeforeEach void setup() {
        MetaContext.setContext(1L, 7L, "actor", "Actor");
        MetaContext.setMemberId(8L);
    }
    @AfterEach void clear() { MetaContext.clear(); }

    @Test void modeFollowsOnlyTheBoundModelAndRestoresAfterThrow() {
        assertThat(MetaContext.commandModeFor("leave")).isEqualTo(USER);
        MetaContext.runWithCommandPermitPlan("SELF", 4L, "leave", "a", () -> {
            assertThat(MetaContext.commandModeFor("leave")).isEqualTo(SYSTEM_WITH_SHARING);
            assertThat(MetaContext.commandModeFor("balance")).isEqualTo(USER);
            assertThatThrownBy(() -> MetaContext.readRuleContext("balance", () -> {
                assertThat(MetaContext.hasCommandPermitScope()).isFalse();
                throw new IllegalStateException("cancel");
            })).isInstanceOf(IllegalStateException.class);
            assertThat(MetaContext.commandModeFor("leave")).isEqualTo(SYSTEM_WITH_SHARING);
        });
        assertThat(MetaContext.commandModeFor("leave")).isEqualTo(USER);
    }

    @Test void singleTargetStaysPinnedButBroadAndLegacyPlansDoNotAuthorizeLookup() {
        MetaContext.runWithCommandPermitPlan("TARGET", null, "leave", "a", () -> {
            assertThat(MetaContext.commandModeFor("leave")).isEqualTo(SYSTEM_WITHOUT_SHARING);
            assertThat(MetaContext.readRuleContext("leave", () -> MetaContext.getCommandPermitTargetFor("leave"))).isEqualTo("a");
        });
        for (String model : new String[]{null, "leave"}) {
            MetaContext.runWithCommandPermitPlan("ALL", null, model, null, () -> {
                assertThat(MetaContext.readRuleContext("leave", MetaContext::hasCommandPermitScope)).isFalse();
                assertThat(MetaContext.hasCommandPermitScope()).isTrue();
            });
        }
    }

    @Test void changingIdentityCannotReusePermission() {
        MetaContext.runWithCommandPermitPlan("SELF", null, "leave", null, () -> {
            MetaContext.setContext(2L, 7L, "actor", "Actor");
            assertThatThrownBy(() -> MetaContext.getCommandPermitScopeFor("leave")).isInstanceOf(AccessDeniedException.class);
            MetaContext.setContext(1L, 7L, "actor", "Actor");
            MetaContext.setMemberId(9L);
            assertThatThrownBy(() -> MetaContext.commandModeFor("leave")).isInstanceOf(AccessDeniedException.class);
        });
    }
}
