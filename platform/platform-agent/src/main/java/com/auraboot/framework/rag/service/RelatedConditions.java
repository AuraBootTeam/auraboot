package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;
import java.util.regex.Pattern;

/** Preserve explicit conditions immediately around a policy. Never follow an edge into another version. */
final class RelatedConditions {
    private RelatedConditions() {}

    private static final Pattern ACTION = Pattern.compile("允许|许可|可用|可以|方可|必须|禁止|不得|应当|可在|可由|应在|严禁|准许");
    private static final Pattern EXCEPTION = Pattern.compile("^(?:但|除非|例外|特殊情况|补充限制|注意[：:]|否则|然而|若|如果|仅当|以下情况|上述|此时|限制[：:])");
    private static final Pattern PRECONDITION = Pattern.compile("^(?:前提|条件|前置条件|适用条件|仅当|只有|必须先|适用范围|若|如果)");
    private static String header(String text) {
        return text.startsWith("@scope ") ? text.lines().findFirst().orElse("") : "";
    }
    private static String body(String text) {
        return text.substring(header(text).length()).strip();
    }

    static String complete(String[] parts, int index) {
        int start = index, end = index;
        while (start > 0 && (EXCEPTION.matcher(parts[start].strip()).find()
                || PRECONDITION.matcher(parts[start-1].strip()).find())) start--;
        while (end+1 < parts.length && (EXCEPTION.matcher(parts[end+1].strip()).find()
                || PRECONDITION.matcher(parts[end].strip()).find())) end++;
        return String.join("\n\n", java.util.Arrays.copyOfRange(parts, start, end+1)).strip();
    }

    static void attach(JdbcTemplate db, long tenant, List<RetrievalResult> hits) {
        for (var hit : hits) {
            String raw = hit.getContent();
            if (raw == null || raw.startsWith("# Sheet:") || hit.getDocumentVersionPid() == null
                    || hit.getIndexReleasePid() == null || hit.getDocumentPid() == null
                    || !ACTION.matcher(raw).find()) continue;
            String main = body(raw);
            String first = main.split("\\n\\s*\\n",2)[0];
            String last = main.substring(main.lastIndexOf('\n')+1);
            boolean before = hit.getChunkIndex() > 0 && (ACTION.matcher(first).find() || EXCEPTION.matcher(first).find());
            boolean after = ACTION.matcher(last).find() || PRECONDITION.matcher(last).find();
            if (!before && !after) continue;
            var neighbors = db.query("""
                    select c.chunk_index, c.content from ab_kb_chunk c
                    join ab_knowledge_base k on k.tenant_id=c.tenant_id and k.pid=c.kb_id
                        and k.active_index_release_pid=c.index_release_pid
                    join ab_kb_document d on d.tenant_id=c.tenant_id and d.kb_id=c.kb_id and d.pid=c.doc_id
                    where c.tenant_id=? and c.kb_id=? and c.doc_id=? and c.document_version_pid=?
                      and c.index_release_pid=? and c.chunk_index in (?,?) and coalesce(d.deleted_flag,false)=false
                    """, (rs,n) -> new Neighbor(rs.getInt(1),rs.getString(2)), tenant, hit.getKbPid(),
                    hit.getDocumentPid(), hit.getDocumentVersionPid(), hit.getIndexReleasePid(),
                    hit.getChunkIndex()-1, hit.getChunkIndex()+1);
            for (var neighbor : neighbors) {
                if (!header(raw).equals(header(neighbor.text()))) continue;
                String[] parts = body(neighbor.text()).split("\\n\\s*\\n");
                if (neighbor.index() < hit.getChunkIndex() && before) {
                    String prefix = complete(parts,parts.length-1);
                    if ((PRECONDITION.matcher(prefix).find() || EXCEPTION.matcher(first).find()) && !main.startsWith(prefix))
                        main = prefix+"\n\n"+main;
                } else if (neighbor.index() > hit.getChunkIndex() && after) {
                    String suffix = complete(parts,0);
                    if (EXCEPTION.matcher(suffix).find() && !main.endsWith(suffix)) main += "\n\n"+suffix;
                }
            }
            if (!main.equals(body(raw))) hit.setContent((header(raw).isEmpty() ? "" : header(raw)+"\n")+main);
        }
    }

    private record Neighbor(int index, String text) {}
}
