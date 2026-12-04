package com.auraboot.framework.notification.wechat.official;

import com.auraboot.framework.auth.dao.entity.AuthIdentity;
import com.auraboot.framework.auth.mapper.AuthIdentityMapper;
import com.auraboot.framework.notification.mapper.NotificationMapper;
import java.util.List;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

class WechatOfficialIdentityTest {
    @Test
    void mismatchedWechatUserCannotBindEvenWithAValidProviderOpenId() {
        var mapper = mock(AuthIdentityMapper.class);
        var users = mock(NotificationMapper.class);
        var settings = new WechatOfficialNotificationProperties();
        settings.setEnabled(true);
        settings.setTenantId(1);
        settings.setAppId("official-app");
        settings.setMiniAppId("mini-app");
        var service = new WechatOfficialIdentity(settings, mapper, users);
        AuthIdentity mini = new AuthIdentity();
        mini.setUnionid("current-supplier");
        when(users.findActiveRecipient(1, "supplier")).thenReturn(4L);
        when(mapper.selectList(any())).thenReturn(List.of(mini), List.of(), List.of());
        when(mapper.insert(any(AuthIdentity.class))).thenAnswer(invocation -> {
            AuthIdentity saved = invocation.getArgument(0);
            assertThat(saved.getUserId()).isEqualTo(4L);
            assertThat(saved.getProvider()).isEqualTo("wechat_official");
            assertThat(saved.getPid()).isNotBlank();
            return 1;
        });

        assertThatThrownBy(() -> service.bind(1, "supplier", "provider-openid", "different-user"))
                .isInstanceOf(IllegalArgumentException.class);
        verify(mapper, never()).insert(any(AuthIdentity.class));

        when(mapper.selectList(any())).thenReturn(List.of(mini), List.of(), List.of());
        service.bind(1, "supplier", "provider-openid", "current-supplier");
        verify(mapper).insert(any(AuthIdentity.class));
    }
}
