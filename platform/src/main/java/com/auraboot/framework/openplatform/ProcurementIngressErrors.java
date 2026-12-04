package com.auraboot.framework.openplatform;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Objects;
import java.util.Properties;
import java.util.Set;
import java.util.regex.Pattern;

/** Response language and host-owned messages for the five procurement notification routes. */
public final class ProcurementIngressErrors {
    private static final String PREFIX = "/api/open/v1/event-sources/";
    private static final String SUFFIX = "/events";
    private static final Set<String> SOURCES = Set.of(
            "kingdee-procurement", "kingdee-procurement-orders", "kingdee-procurement-order-changes",
            "kingdee-procurement-requisition-deletions", "kingdee-procurement-order-deletions");
    private static final Pattern LANGUAGE_RANGE = Pattern.compile(
            "([a-z]{2,8})(?:-[a-z0-9]{1,8})*(?:\\s*;\\s*q=(0(?:\\.[0-9]{0,3})?|1(?:\\.0{0,3})?))?");
    private static final Properties CHINESE = load("zh-CN");
    private static final Properties ENGLISH = load("en-US");

    static {
        if (!CHINESE.stringPropertyNames().equals(ENGLISH.stringPropertyNames())
                || CHINESE.values().stream().anyMatch(value -> value.toString().isBlank())
                || ENGLISH.values().stream().anyMatch(value -> value.toString().isBlank())) {
            throw new IllegalStateException("Incomplete procurement ingress translations");
        }
    }

    private ProcurementIngressErrors() {}

    public static String source(HttpServletRequest request) {
        String path = request.getRequestURI().substring(request.getContextPath().length());
        if (!"POST".equals(request.getMethod()) || path.length() <= PREFIX.length() + SUFFIX.length()
                || !path.startsWith(PREFIX) || !path.endsWith(SUFFIX)) return null;
        String source = path.substring(PREFIX.length(), path.length() - SUFFIX.length());
        return SOURCES.contains(source) ? source : null;
    }

    public static String language(String acceptLanguage) {
        String selected = "zh-CN";
        double best = 0;
        if (acceptLanguage == null) return selected;
        for (String item : acceptLanguage.toLowerCase(Locale.ROOT).split(",")) {
            var range = LANGUAGE_RANGE.matcher(item.strip());
            if (!range.matches()) continue;
            String family = range.group(1);
            if (!"zh".equals(family) && !"en".equals(family)) continue;
            double weight = range.group(2) == null ? 1 : Double.parseDouble(range.group(2));
            if (weight > best) {
                best = weight;
                selected = "en".equals(family) ? "en-US" : "zh-CN";
            }
        }
        return selected;
    }

    public static String message(String language, String key, String fallback) {
        return ("en-US".equals(language) ? ENGLISH : CHINESE).getProperty(key, fallback);
    }

    private static Properties load(String language) {
        String resource = "/i18n/procurement-ingress-" + language + ".properties";
        try (var stream = Objects.requireNonNull(ProcurementIngressErrors.class.getResourceAsStream(resource), resource);
             var reader = new InputStreamReader(stream, StandardCharsets.UTF_8)) {
            var messages = new Properties();
            messages.load(reader);
            return messages;
        } catch (IOException failure) {
            throw new IllegalStateException("Cannot load " + resource, failure);
        }
    }
}
