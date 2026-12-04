package com.auraboot.framework.notification.wechat.official;

import com.auraboot.framework.auth.dao.entity.AuthIdentity;
import com.auraboot.framework.auth.mapper.AuthIdentityMapper;
import com.auraboot.framework.notification.mapper.NotificationMapper;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import java.util.List;
import java.util.Optional;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
class WechatOfficialIdentity {
    private static final String OFFICIAL = "wechat_official";
    private final WechatOfficialNotificationProperties properties;
    private final AuthIdentityMapper identities;
    private final NotificationMapper recipients;

    WechatOfficialIdentity(WechatOfficialNotificationProperties properties, AuthIdentityMapper identities,
            NotificationMapper recipients) {
        this.properties = properties;
        this.identities = identities;
        this.recipients = recipients;
    }

    Optional<AuthIdentity> find(long tenant, String userPid) {
        Long user = recipients.findActiveRecipient(tenant, userPid);
        if (user == null) return Optional.empty();
        var rows = identitiesFor(OFFICIAL, properties.getAppId(), user);
        if (rows.size() != 1) return Optional.empty();
        return Optional.of(rows.getFirst()).filter(row -> !blank(row.getUnionid()) && !blank(row.getOpenid()) && !blank(row.getPid())
                && miniUnion(user).filter(row.getUnionid()::equals).isPresent());
    }

    @Transactional
    public void bind(long tenant, String userPid, String openId, String unionId) {
        if (!properties.isEnabled() || tenant != properties.getTenantId() || blank(openId) || blank(unionId)) throw denied();
        Long user = recipients.findActiveRecipient(tenant, userPid);
        if (user == null) throw denied();
        identities.lockWechatIdentity("wechat-union:" + unionId);
        identities.lockWechatIdentity("wechat-official-user:" + properties.getAppId() + ":" + user);
        if (miniUnion(user).filter(unionId::equals).isEmpty()) throw denied();
        var open = identities.selectList(new QueryWrapper<AuthIdentity>().eq("provider", OFFICIAL)
                .eq("app_id", properties.getAppId()).eq("openid", openId));
        if (!open.isEmpty()) {
            if (open.size() != 1 || !user.equals(open.getFirst().getUserId())
                    || !unionId.equals(open.getFirst().getUnionid())) throw denied();
            return;
        }
        if (!identitiesFor(OFFICIAL, properties.getAppId(), user).isEmpty()) throw denied();
        AuthIdentity row = new AuthIdentity();
        row.setPid(com.baomidou.mybatisplus.core.toolkit.IdWorker.getIdStr());
        row.setUserId(user);
        row.setProvider(OFFICIAL);
        row.setAppId(properties.getAppId());
        row.setOpenid(openId);
        row.setUnionid(unionId);
        if (identities.insert(row) != 1) throw denied();
    }

    private Optional<String> miniUnion(long user) {
        var rows = identitiesFor("wechat_mini", properties.getMiniAppId(), user);
        return rows.size() == 1 ? Optional.ofNullable(rows.getFirst().getUnionid()).filter(value -> !blank(value))
                : Optional.empty();
    }

    private List<AuthIdentity> identitiesFor(String provider, String app, long user) {
        return identities.selectList(new QueryWrapper<AuthIdentity>().eq("provider", provider)
                .eq("app_id", app).eq("user_id", user));
    }

    private static IllegalArgumentException denied() {
        return new IllegalArgumentException("WECHAT_OFFICIAL_IDENTITY_UNVERIFIED");
    }
    private static boolean blank(String value) { return value == null || value.isBlank(); }
}
