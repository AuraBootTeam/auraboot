package com.auraboot.framework.notification.wechat.official;

import java.net.URI;
import java.time.Instant;
import java.util.Map;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

@Component
@ConfigurationProperties(prefix = "aura.notification.wechat-official", ignoreUnknownFields = false)
public class WechatOfficialNotificationProperties {
    private boolean enabled;
    private long tenantId;
    private String appId;
    private String appSecret;
    private String miniAppId;
    private URI bindingCallback;
    private Instant notBefore;
    private Map<String, Route> routes = Map.of();

    public record Route(String templateId, Map<String, String> fields) {
        public Route {
            fields = Map.copyOf(fields);
            if (templateId == null || !templateId.matches("[A-Za-z0-9_-]{1,128}") || fields.isEmpty()
                    || fields.size() > 16 || fields.keySet().stream().anyMatch(key -> !key.matches("[a-z][a-z0-9_]{0,31}"))
                    || fields.values().stream().anyMatch(field -> !field.matches("[A-Za-z][A-Za-z0-9_]{0,31}"))) {
                throw new IllegalArgumentException("WECHAT_OFFICIAL_TEMPLATE_INVALID");
            }
        }
    }

    @jakarta.annotation.PostConstruct
    void validate() {
        if (!enabled) return;
        if (tenantId <= 0 || !validApp(appId) || !validApp(miniAppId) || appId.equals(miniAppId) || appSecret == null
                || appSecret.isBlank() || routes.isEmpty() || bindingCallback == null || notBefore == null
                || !"https".equals(bindingCallback.getScheme()) || bindingCallback.getHost() == null
                || bindingCallback.getUserInfo() != null || bindingCallback.getRawQuery() != null
                || bindingCallback.getRawFragment() != null || !bindingCallback.getPath().endsWith(
                        "/api/public/wechat-official/notifications/bind")) {
            throw new IllegalArgumentException("WECHAT_OFFICIAL_CONFIGURATION_INVALID");
        }
    }

    private static boolean validApp(String value) {
        return value != null && value.matches("wx[0-9a-fA-F]{16}");
    }

    public boolean isEnabled() { return enabled; }
    public void setEnabled(boolean value) { enabled = value; }
    public long getTenantId() { return tenantId; }
    public void setTenantId(long value) { tenantId = value; }
    public String getAppId() { return appId; }
    public void setAppId(String value) { appId = value; }
    public String getAppSecret() { return appSecret; }
    public void setAppSecret(String value) { appSecret = value; }
    public String getMiniAppId() { return miniAppId; }
    public void setMiniAppId(String value) { miniAppId = value; }
    public URI getBindingCallback() { return bindingCallback; }
    public void setBindingCallback(URI value) { bindingCallback = value; }
    public Instant getNotBefore() { return notBefore; }
    public void setNotBefore(Instant value) { notBefore = value; }
    public Map<String, Route> getRoutes() { return routes; }
    public void setRoutes(Map<String, Route> value) { routes = Map.copyOf(value); }
}
