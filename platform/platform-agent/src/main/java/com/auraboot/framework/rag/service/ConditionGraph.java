package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Local adjacency index. A binding belongs to a subject/axis/field and a single evidence row. */
final class ConditionGraph<T> {
    private record Node(String model,String field) {}
    private final Map<Node,Map<String,List<T>>> edges=new LinkedHashMap<>();
    private static final Pattern AT=Pattern.compile("^(.+?)[（(] *@ *([^()（）]{1,50})[）)]$");
    private static final Pattern QUERY=Pattern.compile("在([^，,。？?]{1,50}?)(?:条件下|工况下|下|时)(?:的)?");
    private static final Pattern SIMPLE=Pattern.compile("[一-龥]{2,15}条件、[0-9]{1,6}[a-zA-Z]{1,5}档|[一-龥]{1,10}[<≤>≥][0-9.]+[a-zA-Z]{1,6}|[一-龥]{2,10}为[0-9]+:[0-9]+|[一-龥]{1,6}[0-9.]+[a-zA-Z]{1,6}|[一-龥]{2,6}[0-9]{1,5}(?:分钟|小时|秒)后|[+−-]?[0-9]+(?:[.][0-9]+)?[a-zA-ZμµΩ℃%]{1,10}[\\p{IsHan}]{0,8}|[\\p{IsHan}]{2,12}");

    private static final Pattern POINT=Pattern.compile("[+−-]?[0-9]+(?:[.][0-9]+)?[a-zA-ZμµΩ℃°%/]{1,10}");

    private static String normalized(String part) {
        part=part.replace("°C","℃").replace("−","-").replace(">=","≥").replace("<=","≤");
        if (SIMPLE.matcher(part).matches() || part.matches("[A-Z]{2,8}") || part.matches("[A-Za-z]{1,10}[=≤≥<>][+−-]?[0-9]{1,9}(?:[.][0-9]{1,6})?[a-zA-ZμµΩ℃%/]{1,8}")
                || part.matches("[0-9]{1,6}(?:[.][0-9]+)?[a-zA-Z]{1,5}[A-Z]{2,4}-[0-9]{1,3}")) return part;
        String[] points=part.split("[、和及与]",-1);
        if (points.length<2 || points.length>3 || !Arrays.stream(points).allMatch(s->POINT.matcher(s).matches()))
            return "";
        return String.join("、",points);
    }

    static String condition(String value) {
        var m=AT.matcher(value);
        String part=m.matches()?m.group(2):value.contains(" · ")?value.substring(value.indexOf(" · ")+3):"";
        part=part.replace(" ","");
        return normalized(part);
    }

    static String requested(String query) {
        var matcher=QUERY.matcher(query.replace(" ",""));
        if (!matcher.find()) return "";
        String part=matcher.group(1);
        if (matcher.group().contains("条件下") && part.matches("[一-龥]{2,10}")) part+="条件";
        return matcher.find()?"":normalized(part);
    }

    static String withoutCondition(String query,String condition) {
        if (condition.isEmpty()) return query;
        return QUERY.matcher(query).replaceFirst("");
    }

    void add(String model,String field,String value,T source) {
        edges.computeIfAbsent(new Node(model,field),k->new LinkedHashMap<>())
                .computeIfAbsent(condition(value),k->new ArrayList<>()).add(source);
    }

    List<T> select(String query) {
        String requested=requested(query);
        List<T> result=new ArrayList<>();
        for (var branches:edges.values()) {
            if (!requested.isEmpty() && !branches.containsKey("") && branches.containsKey(requested))
                result.addAll(branches.get(requested));
            else branches.values().forEach(result::addAll);
        }
        return result;
    }
}
