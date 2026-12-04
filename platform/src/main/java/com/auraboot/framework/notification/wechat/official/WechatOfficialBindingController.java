package com.auraboot.framework.notification.wechat.official;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.wechat.WechatOAuthClient;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
class WechatOfficialBindingController {
    private static final String PREFIX = "notification:wechat-official:bind:";
    private final WechatOfficialNotificationProperties properties;
    private final WechatOfficialIdentity identities;
    private final WechatOfficialClient client;
    private final WechatOAuthClient oauth;
    private final StringRedisTemplate redis;

    WechatOfficialBindingController(WechatOfficialNotificationProperties properties, WechatOfficialIdentity identities,
            WechatOfficialClient client, WechatOAuthClient oauth, StringRedisTemplate redis) {
        this.properties = properties;
        this.identities = identities;
        this.client = client;
        this.oauth = oauth;
        this.redis = redis;
    }

    @GetMapping("/api/notifications/wechat-official/binding")
    @AuthenticatedAccess("inspect the current account's service account binding")
    public ApiResponse<Map<String, Boolean>> status() {
        Long tenant = MetaContext.getCurrentTenantId();
        String user = MetaContext.getCurrentUserPid();
        boolean enabled = properties.isEnabled() && tenant != null && tenant == properties.getTenantId()
                && user != null && user.matches("[A-Za-z0-9_-]{1,64}");
        return ApiResponse.success(Map.of("enabled", enabled, "bound", enabled && identities.find(tenant, user).isPresent()));
    }

    @PostMapping("/api/notifications/wechat-official/binding")
    @AuthenticatedAccess("bind the current account after verifying a provider-issued identity and the existing mini-program identity")
    public ApiResponse<Map<String, Object>> start() {
        Long tenant = MetaContext.getCurrentTenantId();
        String user = MetaContext.getCurrentUserPid();
        if (!properties.isEnabled() || tenant == null || tenant != properties.getTenantId() || user == null || !user.matches("[A-Za-z0-9_-]{1,64}"))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        if (identities.find(tenant, user).isPresent()) return ApiResponse.success(Map.of("bound", true));
        String state = UUID.randomUUID().toString().replace("-", "");
        redis.opsForValue().set(stateKey(state), user, Duration.ofMinutes(5));
        String destination = URLEncoder.encode(properties.getBindingCallback().toASCIIString(), StandardCharsets.UTF_8);
        String url = "https://open.weixin.qq.com/connect/oauth2/authorize?appid=" + properties.getAppId()
                + "&redirect_uri=" + destination + "&response_type=code&scope=snsapi_base&state=" + state + "#wechat_redirect";
        return ApiResponse.success(Map.of("bound", false, "authorizationUrl", url));
    }

    private String stateKey(String state) {
        return PREFIX + properties.getTenantId() + ":" + properties.getAppId() + ":" + state;
    }

    @GetMapping(value = "/api/public/wechat-official/notifications/bind", produces = "text/plain;charset=UTF-8")
    public ResponseEntity<String> complete(@RequestParam(required = false) String code,
            @RequestParam(required = false) String state, Locale locale) {
        boolean bound = false;
        if (properties.isEnabled() && state != null && state.matches("[a-f0-9]{32}") && code != null && code.matches("[A-Za-z0-9_-]{1,512}")) {
            String user = redis.opsForValue().getAndDelete(stateKey(state));
            if (user != null && user.matches("[A-Za-z0-9_-]{1,64}")) {
                try {
                    var grant = oauth.exchange(properties.getAppId(), properties.getAppSecret(), code, "snsapi_base");
                    var profile = client.follower(grant.openId());
                    if (profile.following() && profile.unionId() != null) {
                        identities.bind(properties.getTenantId(), user, grant.openId(), profile.unionId());
                        bound = true;
                    }
                } catch (RootUnCheckedException | IllegalArgumentException | IllegalStateException denied) {
                    // Keep provider response text, identity and one-time credentials out of the public response.
                }
            }
        }
        boolean chinese = Locale.CHINESE.getLanguage().equals(locale.getLanguage());
        String message = bound
                ? chinese ? "提醒已绑定，请返回小程序。" : "Notifications linked. Return to the mini program."
                : chinese ? "绑定未完成。请先关注服务号，并使用登录小程序的同一微信重新操作。"
                          : "Linking did not complete. Follow the service account and try again with the same WeChat account.";
        return ResponseEntity.status(bound ? HttpStatus.OK : HttpStatus.BAD_REQUEST)
                .cacheControl(CacheControl.noStore()).header("Referrer-Policy", "no-referrer")
                .contentType(new MediaType("text", "plain", StandardCharsets.UTF_8)).body(message);
    }
}
