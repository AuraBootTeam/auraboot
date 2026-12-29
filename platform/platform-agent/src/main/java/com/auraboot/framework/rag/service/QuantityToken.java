package com.auraboot.framework.rag.service;

import java.util.regex.Pattern;

/** Distinguish attached physical units from required lookup identifiers. */
final class QuantityToken {
    private QuantityToken() {}
    private static final Pattern DIMENSION=Pattern.compile(
            "[0-9]{1,12}(?:[.][0-9]{1,9})?(?:[pnumkMG]?(?:Hz|Pa|V|A|W|F|H|J|N|m|g|s|Wh|Ah)|"
            +"cm|mm[23]|m[23]|rpm|fps|bar|psi|mil|dB|dBm|mL|ml|L|min|mm/s|m/s|km/h|L/min|kA/m)");
    private static final Pattern ID=Pattern.compile("(?i)(?:编号|编码|批次|料号|序列号|工单|型号|设备号|代码|批号|订单|图号|"
            +"serial|order|lot|part|model|code|id)(?:号|\\s{1,28}no[.]?)?\\s{0,28}[:：#=]?\\s{0,28}$");
    static boolean isMeasure(String original,int from,int to) {
        if (to>original.length() || !DIMENSION.matcher(original.substring(from,to)).matches()) return false;
        String before=original.substring(Math.max(0,from-28),from);
        return !ID.matcher(before).find() && !original.substring(to).matches("^(?:型设备|号工单|号订单|号批次).*");
    }
}
