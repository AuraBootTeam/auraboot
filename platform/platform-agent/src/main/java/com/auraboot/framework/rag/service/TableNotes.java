package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Closed-set notes on a measured column. Resolve every exception before assigning any default. */
final class TableNotes {
    private TableNotes() {}
    private static final Pattern CONDITION=Pattern.compile("(?<![0-9.+−-])[+−-]?[0-9]+(?:[.][0-9]+)?(?:℃|°C|[mμkM]?(?:V|A|Hz|Pa|W))(?=条件下|下|时)");
    private static final Pattern ROLE=Pattern.compile("(?:均为|为|取|按)(最大|最小|典型|额定|标称)值");
    private static final Pattern OTHER=Pattern.compile("(?:其余|其他|其它|剩余)(?:产品|型号|机型|规格)?");
    private static final Pattern IDS=Pattern.compile("[A-Za-z][a-zA-Z0-9_./-]*[0-9][a-zA-Z0-9_./-]*");
    record Binding(String condition,Map<String,String> roles) {}

    static Optional<Binding> resolve(String text,String field,Set<String> models) {
        String s=text.replace(" ","");
        if (s.length()>260 || models.size()<2 || !s.contains(field)
                || s.matches(".*(?:不|非|未|除外|禁止|或|[<>≤≥~～±]).*")) return Optional.empty();
        var conditions=CONDITION.matcher(s).results().toList();
        var roles=ROLE.matcher(s).results().toList();
        var other=OTHER.matcher(s).results().toList();
        if (conditions.size()!=1 || roles.size()!=2 || other.size()!=1
                || roles.getFirst().end()>other.getFirst().start() || roles.getLast().start()!=other.getFirst().end()
                || !s.substring(roles.getLast().end()).matches("[。.]?")) return Optional.empty();
        String scope=s.substring(0,roles.getFirst().start()).replace(conditions.getFirst().group(),"");
        if (!scope.contains(field) || !s.substring(roles.getFirst().end(),other.getFirst().start()).matches("[,，；;。]"))
            return Optional.empty();
        Set<String> selected=new HashSet<>();
        for (var match:IDS.matcher(scope).results().toList()) {
            String id=match.group();
            if (models.contains(id)) { selected.add(id); continue; }
            String[] parts=id.split("/",-1);
            if (parts.length<2 || !models.contains(parts[0])) return Optional.empty();
            selected.add(parts[0]);
            for (String suffix:Arrays.copyOfRange(parts,1,parts.length)) {
                int cut=Math.max(parts[0].lastIndexOf('-'),parts[0].lastIndexOf('_'));
                String expanded=parts[0].substring(0,cut+1)+suffix;
                if (cut<1 || suffix.isBlank() || !models.contains(expanded)) return Optional.empty();
                selected.add(expanded);
            }
        }
        if (selected.isEmpty() || selected.size()==models.size()) return Optional.empty();
        Map<String,String> assigned=new LinkedHashMap<>();
        for (var model:models) assigned.put(model,roles.get(selected.contains(model)?0:1).group(1));
        return Optional.of(new Binding(conditions.getFirst().group(),Map.copyOf(assigned)));
    }
}
