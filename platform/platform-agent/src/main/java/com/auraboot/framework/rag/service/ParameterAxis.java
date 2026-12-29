package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Keep the measurement, its role and its channel together. No implicit unit conversion. */
final class ParameterAxis {
    private static final Pattern AXIS=Pattern.compile(
            "(?i)(?<![a-z0-9])(?:CH(?:ANNEL)?|Range|通道|档位) *[0-9]{1,3}(?![a-z0-9])");
    private static final Pattern DIMENSION=Pattern.compile("电压|电流|功率|过压保护|过流保护");
    private static final Pattern ROLE=Pattern.compile("额定输入|额定输出|输入|输出|额定|保护");
    private ParameterAxis() {}

    static boolean isAxis(String s) { return AXIS.matcher(s).matches(); }
    static String withoutAxes(String s) { return AXIS.matcher(s).replaceAll(" "); }
    private static String key(String s) {
        return s.replace(" ","").toUpperCase(Locale.ROOT).replace("通道","CH")
                .replace("CHANNEL","CH").replace("档位","RANGE");
    }

    static boolean follows(String a,String b) {
        String x=key(a),y=key(b);
        String prefix=x.replaceAll("[0-9]+$","");
        return y.startsWith(prefix) && Integer.parseInt(x.substring(prefix.length()))+1
                == Integer.parseInt(y.substring(prefix.length()));
    }

    static String qualified(String part,String section) {
        if (part.matches("过压保护|过流保护|(?:额定)?(?:输入|输出|保护|额定)(?:电压|电流|功率)")) return part;
        if (!DIMENSION.matcher(part).matches() || !section.matches("(?:交流|直流)?(?:额定输入|额定输出|输入|输出|保护|额定)(?:[（(][0-9℃°C至~–+−.-]+[）)])?")) return null;
        var role=ROLE.matcher(section);
        if (!role.find()) return null;
        String type=role.group();
        return role.find() ? null : type+part;
    }

    static boolean unitsMatch(String field,String value) {
        String unit=field.contains("电压") || field.contains("过压") ? "V"
                : field.contains("电流") || field.contains("过流") ? "A" : "W";
        if (value.contains("%") || !value.endsWith(unit)) return false;
        var symbols=Pattern.compile("[a-zA-Zµμ]+").matcher(value);
        while (symbols.find()) if (!symbols.group().matches("[mµμkM]?"+unit)) return false;
        return true;
    }

    static Set<String> requested(String query) {
        Set<String> axes=new LinkedHashSet<>(), fields=new LinkedHashSet<>();
        AXIS.matcher(query).results().forEach(m->axes.add(key(m.group())));
        if (axes.isEmpty()) return Set.of();
        if (axes.size()>6) return Set.of("unsupported");
        var dims=DIMENSION.matcher(query);
        String role="";
        int last=0;
        while (dims.find()) {
            var matcher=ROLE.matcher(query.substring(last,dims.start()));
            while (matcher.find()) role=matcher.group();
            String name=dims.group();
            fields.add(name.endsWith("保护") ? name : role+name);
            last=dims.end();
        }
        Set<String> requested=new LinkedHashSet<>();
        for (String axis:axes) for (String field:fields) requested.add(axis+"·"+field);
        return requested;
    }

    static boolean covered(String query,String text) {
        String flat=text.replaceAll("\\s","");
        var fields=Pattern.compile("(?:额定输入|额定输出|输入|输出|额定|保护)(?:电流|电压|功率)|过压保护|过流保护").matcher(query.replaceAll("\\s",""));
        while (fields.find()) {
            if (flat.contains(fields.group())) continue;
            // A single labeled power cell may carry multiple dimensions as unit-bearing values.
            String role=fields.group().substring(0,fields.group().length()-2);
            if (!role.matches("(?:额定)?(?:输入|输出)")) return false;
            String unit=fields.group().endsWith("电压") ? "V" : fields.group().endsWith("电流") ? "A" : "W";
            String dimension=fields.group().substring(role.length());
            // Coordinated quantities can share a role within one clause. Never cross a new role or sentence.
            String coordinated=Pattern.quote(role)+"(?:频率|电压|电流|功率)(?:为|是|[:：])?"
                    +"[0-9a-zA-Zμµ./~～至−-]{1,40}[，,、和及]"+Pattern.quote(dimension)
                    +"(?:为|是|[:：])?[+−-]?[0-9]+(?:[.][0-9]+)?[mµμkM]?"+unit+"(?![a-zA-Z])";
            if (Pattern.compile(coordinated).matcher(flat).find()) continue;
            var cell=Pattern.compile("·(?:电源)?"+Pattern.quote(role)+"([0-9.,，/ +−~至µμkMmVAW-]+)`").matcher(flat);
            boolean supported=false;
            while (cell.find()) {
                if (Pattern.compile("[0-9][mµμkM]?"+unit+"(?=[,，/]|$)").matcher(cell.group(1)).find()) supported=true;
            }
            if (!supported) return false;
        }
        return true;
    }

    static boolean matches(String label,Set<String> requested) {
        return requested.contains(key(label));
    }
}
