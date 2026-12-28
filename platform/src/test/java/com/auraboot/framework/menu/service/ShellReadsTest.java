package com.auraboot.framework.menu.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.dto.CustomUserDetails;
import com.auraboot.framework.auth.service.LoginGeneration;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.menu.controller.MenuController;
import com.auraboot.framework.menu.entity.Menu;
import org.springframework.test.util.ReflectionTestUtils;

class ShellReadsTest {
    private final ShellReads reads = new ShellReads();
    private final AtomicInteger count = new AtomicInteger();
    private final Supplier<Integer> query = () -> ShellReads.read(8L, "test", "menu", count::incrementAndGet);

    @AfterEach void clear() {
        SecurityContextHolder.clearContext();
        MetaContext.clear();
    }

    private void authenticate(long revision, long access) {
        MetaContext.setContext(8L, 42L, "actor", "user");
        MetaContext.setMemberId(5L);
        MetaContext.setEnvironmentId(7L);
        var principal = new CustomUserDetails("actor", null, 42L, "actor", null, true, true, true, true);
        principal.setAccessStamp(new LoginGeneration.Stamp(8, 1, 1, 1, access, 1));
        principal.setShell(new LoginGeneration.Shell(1, revision, 1, "2026-12-26", "tenant", null));
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, List.of()));
    }

    private int versioned(LoginGeneration.HomeClock clock, ShellReads.HomeInput input) {
        var principal = (CustomUserDetails) SecurityContextHolder.getContext().getAuthentication().getPrincipal();
        principal.setShell(new LoginGeneration.Shell(1, 1, 1, "2026-12-26", "tenant", clock));
        return reads.initialize(8L, 42L, () -> ShellReads.home(8L, 42L, input, count::incrementAndGet));
    }

    @Test void versionsEachSourceIndependentlyAndBypassesMissingOrForeignProofs() {
        authenticate(1, 1);
        var spaces = ShellReads.HomeInput.SPACES;
        var layout = ShellReads.HomeInput.LAYOUT;
        var bootstrap = ShellReads.HomeInput.BOOTSTRAP;
        var first = new LoginGeneration.HomeClock(1, 1, 1, 1, 1, 42L);
        var edited = new LoginGeneration.HomeClock(1, 1, 2, 1, 1, 42L);
        assertThat(versioned(first, spaces)).isEqualTo(1);
        assertThat(versioned(first, layout)).isEqualTo(2);
        assertThat(versioned(first, bootstrap)).isEqualTo(3);
        assertThat(versioned(edited, layout)).isEqualTo(4);
        assertThat(versioned(edited, spaces)).isEqualTo(1);
        assertThat(versioned(edited, bootstrap)).isEqualTo(3);
        assertThat(versioned(new LoginGeneration.HomeClock(1, 1, 2, 1, 2, 42L), spaces)).isEqualTo(5);
        assertThat(versioned(new LoginGeneration.HomeClock(1, 1, 2, 2, 1, 42L), spaces)).isEqualTo(6);
        assertThat(versioned(new LoginGeneration.HomeClock(1, 2, 2, 1, 1, 42L), bootstrap)).isEqualTo(7);
        for (var clock : List.of(new LoginGeneration.HomeClock(0, 1, 1, 1, 1, 42L),
                new LoginGeneration.HomeClock(1, 1, 1, 1, 1, 43L))) {
            assertThat(versioned(clock, spaces)).isNotEqualTo(versioned(clock, spaces));
        }
    }

    @Test void checksActorAndBothRevisionDomainsOnEveryRequest() {
        authenticate(1, 1);
        assertThat(reads.initialize(8L, 42L, query)).isOne();
        assertThat(reads.initialize(8L, 42L, query)).isOne();
        authenticate(2, 1);
        assertThat(reads.initialize(8L, 42L, query)).isEqualTo(2);
        authenticate(2, 2);
        assertThat(reads.initialize(8L, 42L, query)).isEqualTo(3);
        MetaContext.setEnvironmentId(9L);
        assertThat(reads.initialize(8L, 42L, query)).isEqualTo(4);
        assertThat(reads.initialize(8L, 43L, query)).isEqualTo(5);
        assertThat(reads.initialize(9L, 42L, query)).isEqualTo(6);
    }

    @Test void exceptionCannotLeakAnActiveScopeToNextRequest() {
        authenticate(1, 1);
        assertThatThrownBy(() -> reads.initialize(8L, 42L, () -> {
            query.get();
            throw new IllegalStateException("stop");
        })).isInstanceOf(IllegalStateException.class);
        assertThat(query.get()).isEqualTo(2);
    }

    @Test void platformMarkerNeverSurvivesTheCurrentInitializationOrChangesActors() {
        authenticate(1, 1);
        reads.initialize(8L, 42L, () -> {
            ShellReads.recordPlatformEntry(42L, true);
            assertThat(ShellReads.platformEntry(8L, 42L, () -> false)).isTrue();
            assertThat(ShellReads.platformEntry(8L, 43L, () -> false)).isFalse();
            assertThat(ShellReads.platformEntry(9L, 42L, () -> false)).isFalse();
            return true;
        });
        assertThat(reads.initialize(8L, 42L, () -> ShellReads.platformEntry(8L, 42L, () -> false))).isFalse();
    }

    @Test
    void byPathReusesVersionedInputsButStillChecksPermissionOnEveryCall() {
        var controller = new MenuController();
        var menus = mock(MenuService.class);
        ReflectionTestUtils.setField(controller, "menuService", menus);
        ReflectionTestUtils.setField(controller, "shellReads", reads);
        var menu = new Menu();
        menu.setPermissionCode("orders.read");
        when(menus.getByPath(8L, "/p/orders")).thenAnswer(call -> {
            query.get();
            return menu;
        });
        when(menus.hasMenuPermission(42L, "orders.read", 8L)).thenReturn(true, false, true);
        authenticate(1, 1);
        assertThat(controller.getMenuByPath(42L, "/p/orders").getData()).isSameAs(menu);
        assertThatThrownBy(() -> controller.getMenuByPath(42L, "/p/orders"))
                .isInstanceOf(RootUnCheckedException.class);
        assertThat(count.get()).isOne();
        authenticate(1, 2);
        controller.getMenuByPath(42L, "/p/orders");
        assertThat(count.get()).isEqualTo(2);
        verify(menus, times(3)).hasMenuPermission(42L, "orders.read", 8L);
    }
}
