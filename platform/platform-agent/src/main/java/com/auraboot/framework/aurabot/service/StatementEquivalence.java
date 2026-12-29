package com.auraboot.framework.aurabot.service;

import java.math.BigDecimal;
import java.text.Normalizer;
import java.util.List;
import java.util.regex.Pattern;

/** A conservative equivalence relation over complete statements. Never drop qualifiers or convert units. */
final class StatementEquivalence {
    private static final Pattern INTRO = Pattern.compile(
            "^(?:根据|依据)(?:所提供的|提供的|上述|检索到的)?(?:检索结果|资料|信息|记录|文档|原文|知识库)[，,:：]\\s*");
    private static final Pattern NUMBER = Pattern.compile("(?<![A-Za-z0-9_.+/-])([0-9]{1,12}[.][0-9]{1,9})(?=mm|cm|kg|ml|ms|MPa|℃|%|分钟|小时|天|件|次|箱|米|克)");
    private static final Pattern NOUN = Pattern.compile("(?<=[\\p{IsHan}A-Za-z0-9])的(?=时长|间隔|数量|期限|周期|温度|重量)");
    private static final Pattern INTEGER = Pattern.compile("(?<![零〇一二三四五六七八九十百千万两])[一二三四五六七八九两]?十[一二三四五六七八九]?(?=分钟|小时|天|件|次|箱|米|克)");
    private static final Pattern SENSITIVE_CONTEXT = Pattern.compile("但|除|如|条件|一旦|当|须|仅|限于|不|无|否则|前提|例外|若|禁止|未|\\b(?:if|when|unless|except|only|not|must|never)\\b",Pattern.CASE_INSENSITIVE);

    private StatementEquivalence() {}

    static boolean supported(String answer, List<String> evidence) {
        String target = canonical(answer);
        if (target.length() < 4 || target.length() > 1200) return false;
        for (String raw : evidence) {
            String body = raw.startsWith("@scope ") ? raw.substring(raw.indexOf('\n')+1) : raw;
            if (body.startsWith("# Sheet:") || body.indexOf('\t') >= 0) continue;
            if (canonical(body).equals(target)) return true;
            // Allow an intact independent fact, never an isolated fragment of a conditional rule.
            if (SENSITIVE_CONTEXT.matcher(body).find()) continue;
            for (String sentence : body.split("[。！？\\n]")) {
                if (canonical(sentence).equals(target)) return true;
            }
        }
        return false;
    }

    private static String canonical(String text) {
        String s = INTRO.matcher(Normalizer.normalize(text.strip(), Normalizer.Form.NFC)).replaceFirst("");
        s = s.replaceAll("[。.]$", "").replaceAll("(?<=[\\p{IsHan}])\\s+|\\s+(?=[\\p{IsHan}])", "")
                .replaceAll("(?<=[0-9]) +(?=mm|kg|MPa|℃|°C|%)","")
                .replace("不允许","禁止").replace("不得","禁止").replace("严禁","禁止")
                .replace("°C","℃").replace("摄氏度","℃").replace('％','%').replace('−','-');
        s = NOUN.matcher(s).replaceAll("").replaceAll("(?<=[\\p{IsHan}])(?:是|为|等于)(?=[0-9一二三四五六七八九十])","为");
        s = Pattern.compile("(?<=[0-9])(毫米|厘米|千克|公斤|毫升|毫秒)").matcher(s)
                .replaceAll(m -> KnowledgeFactGuard.unit(m.group()));
        s = NUMBER.matcher(s).replaceAll(m -> new BigDecimal(m.group()).stripTrailingZeros().toPlainString());
        return INTEGER.matcher(s).replaceAll(m -> {
            String digits = "零一二三四五六七八九";
            String value = m.group().replace('两','二');
            int i = value.indexOf('十');
            return Integer.toString((i==0 ? 1 : digits.indexOf(value.charAt(0))) * 10
                    + (i+1==value.length() ? 0 : digits.indexOf(value.charAt(i+1))));
        });
    }
}
