package com.auraboot.framework.notification.wechat.official;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.stereotype.Component;

@Component
class WechatOfficialClient {
    private static final String API = "https://api.weixin.qq.com";
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final ObjectMapper json = new ObjectMapper();
    private final WechatOfficialNotificationProperties properties;
    private String token;
    private Instant expires = Instant.EPOCH;

    WechatOfficialClient(WechatOfficialNotificationProperties properties) {
        this.properties = properties;
    }

    record Follower(boolean following, String unionId) {
        @Override public String toString() { return "WechatFollower[redacted]"; }
    }

    record Result(String status, Long code, String reason) {}

    Follower follower(String openId) {
        var response = request("/cgi-bin/user/info?access_token=" + encode(accessToken())
                + "&openid=" + encode(openId), null);
        if (response.path("errcode").asLong(0) != 0 || !response.path("subscribe").isIntegralNumber()
                || !openId.equals(response.path("openid").asText())) throw unavailable();
        return new Follower(response.path("subscribe").asInt() == 1, response.path("unionid").textValue());
    }

    Result send(String openId, String templateId, String page, String key, Map<String, String> fields) {
        String accessToken;
        try {
            accessToken = accessToken();
        } catch (IllegalStateException failure) {
            return new Result("not_attempted", null, "WECHAT_OFFICIAL_TOKEN_UNAVAILABLE");
        }
        var data = new LinkedHashMap<String, Map<String, String>>();
        fields.forEach((name, value) -> data.put(name, Map.of("value", value)));
        try {
            var body = request("/cgi-bin/message/template/send?access_token=" + encode(accessToken),
                    Map.of("touser", openId, "template_id", templateId, "data", data, "client_msg_id", key,
                            "miniprogram", Map.of("appid", properties.getMiniAppId(), "pagepath", page)));
            if (!body.path("errcode").isIntegralNumber() || !body.path("errcode").canConvertToLong()) {
                return new Result("unknown", null, "WECHAT_OFFICIAL_RESPONSE_UNKNOWN");
            }
            long code = body.path("errcode").longValue();
            return code == 0 ? new Result("accepted", code, null)
                    : new Result("rejected", code, "WECHAT_OFFICIAL_PROVIDER_REJECTED");
        } catch (IllegalStateException failure) {
            return new Result("unknown", null, "WECHAT_OFFICIAL_SEND_UNKNOWN");
        }
    }

    private synchronized String accessToken() {
        if (token != null && expires.isAfter(Instant.now())) return token;
        var body = request("/cgi-bin/stable_token", Map.of("grant_type", "client_credential",
                "appid", properties.getAppId(), "secret", properties.getAppSecret(), "force_refresh", false));
        String value = body.path("access_token").textValue();
        long lifetime = body.path("expires_in").asLong(0);
        if (body.path("errcode").asLong(0) != 0 || value == null || value.isBlank()
                || lifetime <= 0 || lifetime > 86400) throw unavailable();
        token = value;
        expires = Instant.now().plusSeconds(Math.max(1, lifetime - 60));
        return value;
    }

    private JsonNode request(String path, Object body) {
        try {
            var builder = HttpRequest.newBuilder(URI.create(API + path)).timeout(Duration.ofSeconds(8));
            if (body == null) {
                builder.GET();
            } else {
                builder.header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(body)));
            }
            var response = http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200 || response.body().length() > 65536) throw unavailable();
            JsonNode result = json.readTree(response.body());
            if (result == null || !result.isObject()) throw unavailable();
            return result;
        } catch (IOException failure) {
            throw unavailable();
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            throw unavailable();
        }
    }

    @jakarta.annotation.PreDestroy
    void shutdown() { http.shutdown(); }

    private static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }
    private static IllegalStateException unavailable() {
        return new IllegalStateException("WECHAT_OFFICIAL_API_UNAVAILABLE");
    }
}
