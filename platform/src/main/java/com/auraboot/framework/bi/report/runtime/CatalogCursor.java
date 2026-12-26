package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;

/** A navigation hint only. Every page must independently reapply live permissions. */
record CatalogCursor(String stamp, String title, String key) {
    static void validate(int size, String query, String cursor) {
        require(
                size > 0 && size <= 50 && query.length() <= 512 && cursor.length() <= 8192,
                422,
                "CATALOG");
    }

    static String stamp(Object... parts) {
        var a = actor();
        return hash(List.of(a.tenantId(), env(a), a.memberId(), List.of(parts)).toString());
    }

    static CatalogCursor read(RunSecurity security, String token, String stamp) {
        if (token.isEmpty()) return new CatalogCursor(stamp, "", "");
        CatalogCursor cursor;
        try {
            cursor =
                    security.parse(
                            new String(
                                    Base64.getUrlDecoder().decode(token), StandardCharsets.UTF_8),
                            CatalogCursor.class);
        } catch (RuntimeException invalid) {
            throw new Problem(422, "CURSOR");
        }
        require(cursor != null && cursor.title() != null && cursor.key() != null, 422, "CURSOR");
        require(stamp.equals(cursor.stamp()), 409, "CATALOG_CHANGED");
        return cursor;
    }

    String token(RunSecurity security) {
        return Base64.getUrlEncoder()
                .withoutPadding()
                .encodeToString(security.encode(this).getBytes(StandardCharsets.UTF_8));
    }

    static int bytes(RunSecurity security, Object item) {
        return security.encode(item).getBytes(StandardCharsets.UTF_8).length + 1;
    }
}
