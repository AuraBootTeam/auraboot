package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Keep ATX headings and Markdown pipe-table headers local to their section. */
final class ManualSections {
    private static final Pattern HEADING = Pattern.compile("^(#{1,6})[ \\t]+\\S.*");
    private static final Pattern DIVIDER = Pattern.compile("^\\|(?:\\s*:?-{3,}:?\\s*\\|)+$");
    private ManualSections() {}

    static List<String> split(String text, int target, int overlap, ChunkingService chunker) {
        if (!text.contains("# ") && !text.contains("|---") && !text.contains("| ---")) return List.of();
        if (text.contains("```") || text.contains("~~~")) return List.of();
        List<String> lines = text.lines().toList();
        List<String> result = new ArrayList<>();
        var headings = new TreeMap<Integer,String>();
        int start = 0;
        boolean pending = false;
        for (int i=0;i<=lines.size();i++) {
            boolean last = i==lines.size();
            String line = last ? "" : lines.get(i);
            var heading = HEADING.matcher(line);
            boolean table = line.startsWith("|") && line.endsWith("|") && i+1<lines.size()
                    && DIVIDER.matcher(lines.get(i+1)).matches();
            if (!last && !heading.matches() && !table) continue;
            if (last && start==0) return List.of();
            String title = String.join("\n",headings.values());
            String prefix = title.isEmpty() ? "" : title+"\n";
            String body = String.join("\n",lines.subList(start,i)).strip();
            if (!body.isEmpty()) {
                int size = Math.max(32,target-prefix.length());
                for (var piece : chunker.plain(body,size,Math.min(overlap,size-1)))
                    result.add(prefix+piece.content());
            } else if (pending && !title.isEmpty() && (last || (!table && heading.group(1).length()<=headings.lastKey())))
                result.add(title);
            if (last) break;
            pending = !table;
            if (table) {
                String header = prefix+line+"\n"+lines.get(++i);
                StringBuilder block = new StringBuilder(header);
                while (i+1<lines.size() && lines.get(i+1).startsWith("|") && lines.get(i+1).endsWith("|")) {
                    String row = lines.get(++i);
                    if (block.length()>header.length() && block.length()+1+row.length()>target) {
                        result.add(block.toString());
                        block = new StringBuilder(header);
                    }
                    block.append('\n').append(row);
                }
                result.add(block.toString());
            } else {
                int depth = heading.group(1).length();
                headings.tailMap(depth).clear();
                headings.put(depth,line);
            }
            start=i+1;
        }
        return result;
    }
}
