package com.auraboot.framework.rag.service;

import java.math.BigDecimal;
import java.util.*;
import java.util.regex.Pattern;

/** Evaluation only. Independent of the retrieval score, excerpt selector and production guard. */
public final class SemanticFactScore {
    private SemanticFactScore() {}
    private static final Pattern MEASURE=Pattern.compile("([<>≤≥±]?)([+-]?[0-9]{1,15}(?:[.][0-9]{1,12})?)(mV|mA|mW|kW|mm|ms|kHz|MHz|V|A|W|m|s|Hz)");
    private static final Map<String,String> UNITS=Map.of("伏特","V","安培","A","毫秒","ms","千瓦","kW","毫米","mm","赫兹","Hz","摄氏度","℃");
    private static String normalize(String s) {
        String x=s.replaceAll("[\\s\\p{Zs}]","").replace("°C","℃").replace('−','-')
                .replaceAll("(?<=[0-9℃])(?:至|到|–|—|～)(?=[+-]?[0-9])","~")
                .replace("不超过","≤").replace("不低于","≥").replace("小于","<").replace("大于",">")
                .replace("<=","≤").replace(">=","≥");
        for (var e:UNITS.entrySet()) x=x.replace(e.getKey(),e.getValue());
        return x;
    }

    private static String quantity(String s) {
        var m=MEASURE.matcher(s);
        if (!m.matches()) return s;
        String unit=m.group(3);
        int shift=switch(unit) {
            case "mV","mA","mW","mm","ms" -> -3;
            case "kW","kHz" -> 3;
            case "MHz" -> 6;
            default -> 0;
        };
        return m.group(1)+new BigDecimal(m.group(2)).scaleByPowerOfTen(shift).stripTrailingZeros().toPlainString()
                +(shift==0?unit:unit.substring(1));
    }

    /** One complete assertion per clause. Reject extras, unknown qualifiers and ambiguous correspondence. */
    public static boolean matches(String expected,String answer) {
        if (expected==null || !expected.startsWith("@fact ") || expected.length()>256
                || answer==null || answer.length()>1500) return false;
        List<String> claims=new ArrayList<>();
        String text=answer.strip().replaceFirst("^根据(?:提供的)?(?:资料|信息|原文|知识库信息)[，,]","")
                .replaceFirst("^匹配到以下原文，请核对适用条件。\\s*","");
        for (String part:text.split("[。；;\\n]+")) if (!part.isBlank()) claims.add(normalize(part));
        String[] facts=expected.substring(6).split(";;",-1);
        if (claims.size()!=facts.length || facts.length>5) return false;
        for (String row:facts) {
            String[] f=row.split("[|]",-1);
            if (f.length!=5 || f[0].isBlank() || f[2].isBlank() || f[3].isBlank()) return false;
            String subject=Pattern.quote(normalize(f[0])),axis=Pattern.quote(normalize(f[1]));
            String field=Pattern.quote(normalize(f[2])),value=quantity(normalize(f[3])),cond=normalize(f[4]);
            String when="在"+Pattern.quote(cond)+"(?:下|时)[，,]?";
            String prefix=cond.isEmpty()?subject:"(?:"+subject+when+"|"+when+subject+")";
            Pattern assertion=Pattern.compile("^"+prefix+"的?"+axis+"的?"+field+"(?:是|为|[：:=])(.+?)[.]?$");
            List<String> found=new ArrayList<>();
            for (String claim:claims) {
                var m=assertion.matcher(claim);
                if (m.matches() && quantity(m.group(1)).equals(value)) found.add(claim);
                else if (value.matches("[0-9]+") && f[2].matches(".*(?:通道|接口|端口|数量|个数)$")
                        && claim.matches(prefix+"的?"+axis+"的?(?:"+field+"(?:是|为)"+value+"个|(?:有|具有|包含)"+value+"个"+field+")")) found.add(claim);
                else if (claim.matches("`"+subject+"·(?:PDFp[.]\\d+|Text)·"+(f[1].isEmpty()?"":axis+"·")+field+
                        Pattern.quote(normalize(f[3])+(cond.isEmpty()?"":"(@"+cond+")"))+"`")) found.add(claim);
            }
            if (found.size()!=1) return false;
            claims.remove(found.getFirst());
        }
        return claims.isEmpty();
    }
}
