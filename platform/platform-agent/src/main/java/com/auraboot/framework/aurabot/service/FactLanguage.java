package com.auraboot.framework.aurabot.service;

import java.util.regex.Pattern;

/** Bounded rewrites for measures and complete clauses. No rounding, unit conversion or bag-of-words matching. */
final class FactLanguage {
    private FactLanguage() {}

    private static final String DIGITS = "零一二三四五六七八九";
    private static final String COUNT = "零〇一二三四五六七八九两十百千万亿";
    private static final String UNIT = "小时|分钟|秒|天|周|个月|件|次|批|套|箱|包|毫米|厘米|千克|公斤|米|克|人|台";
    private static final Pattern QUANTITY = Pattern.compile(
            "(?<![" + COUNT + "点第A-Za-z0-9])([一二三四五六七八九两]?十[一二三四五六七八九]?|[一二三四五六七八九两])(?=个?(" + UNIT + "))");
    private static final Pattern LIMIT = Pattern.compile("(?:至多|最多|不高于|禁止超过|不超过|最高为|小于等于)(?=[0-9])");
    private static final Pattern FLOOR = Pattern.compile("(?:至少|不低于|禁止低于|最低为|大于等于)(?=[0-9])");
    private static final Pattern BEFORE = Pattern.compile("(^|[。；，])未完成([\\p{IsHan}]{2,8})时禁止");
    private static final Pattern FOR_DURATION = Pattern.compile("^需([\\p{IsHan}]{2,6})(?=[0-9]+(?:小时|分钟|秒|天)$)");

    static String normalize(String text) {
        String s = QUANTITY.matcher(text).replaceAll(m -> {
            String value = m.group().replace('两','二');
            int i = value.indexOf('十');
            if (i < 0) return Integer.toString(DIGITS.indexOf(value.charAt(0)));
            return Integer.toString((i == 0 ? 1 : DIGITS.indexOf(value.charAt(0))) * 10
                    + (i + 1 == value.length() ? 0 : DIGITS.indexOf(value.charAt(i + 1))));
        });
        s = s.replaceAll("(?<=[0-9])个(?=小时)", "")
                .replaceAll("(?<=[0-9])\\s{1,256}(?=mm|kg|cm|MPa|℃|%|小时|分钟|天|件)", "");
        s = BEFORE.matcher(s).replaceAll("$1$2完成前禁止");
        s = FOR_DURATION.matcher(s).replaceAll("$1时长为");
        s = s.replaceAll("(最长|最多)(?:可)?(?:存放|存储|放置|放)(?=[0-9]+(?:天|小时|个月|分钟))", "存放至多")
                .replaceAll("(?<![不无])可以(?=[\\p{IsHan}])","允许")
                .replaceAll("(?<=\\p{IsHan})间隔时间(?=为[0-9])","间隔")
                .replaceAll("[；](?=但)", "。");
        return FLOOR.matcher(LIMIT.matcher(s).replaceAll("≤")).replaceAll("≥");
    }
}
