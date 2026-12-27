package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.RequiredArgsConstructor;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.util.CellReference;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.io.ByteArrayInputStream;
import java.math.BigDecimal;
import java.util.*;

/** Preserve the original independently of the editable DSL. Never return a source workbook via mapping lookup. */
@Service
@RequiredArgsConstructor
public class WorkbookArchive {
    private final JdbcTemplate db;
    private final RunSecurity security;

    public record Upload(byte[] file, String digest, String structure, JsonNode proof) {}
    public record Receipt(UUID archive, String digest) {}
    public record Mapping(int tab, String ref, String field, String fieldType) {}

    public Receipt store(Upload input) {
        var a = actor();
        require(input.file() != null && input.file().length <= 8388608
                && input.structure() != null && input.structure().matches("[a-f0-9]{64}")
                && input.proof() instanceof ObjectNode, 422, "WORKBOOK_INPUT");
        String digest = hash(input.file());
        require(digest.equals(input.digest()), 422, "WORKBOOK_DIGEST");
        validate(input.file(), input.proof());
        UUID id = UUID.randomUUID();
        ObjectNode proof = input.proof().deepCopy();
        proof.put("archive", id.toString()).put("digest", digest);
        db.update("""
                insert into ab_report_workbook_archive
                (archive_id,tenant_id,env_id,member_id,digest,structure,original,proof)
                values (?,?,?,?,?,?,?,?::jsonb)
                """, id, a.tenantId(), env(a), a.memberId(), digest, input.structure(),
                input.file(), proof.toString());
        return new Receipt(id, digest);
    }

    static void validate(byte[] file, JsonNode proof) {
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(file))) {
            var sheets = proof.path("sheets");
            require(!book.isMacroEnabled() && book.getExternalLinksTable().isEmpty()
                    && sheets.isArray() && sheets.size() == book.getNumberOfSheets()
                    && sheets.size() <= 16, 422, "WORKBOOK_ORIGINAL");
            for (int i = 0; i < sheets.size(); i++) {
                var sheet = book.getSheetAt(i);
                var baseline = sheets.get(i);
                require(sheet.getSheetName().equals(baseline.path("name").asText())
                        && baseline.has("widths") && baseline.has("heights")
                        && !book.isSheetHidden(i) && !book.isSheetVeryHidden(i), 422, "WORKBOOK_ORIGINAL");
                var seen = new HashMap<String, JsonNode>();
                for (var item : baseline.path("checks")) {
                    var ref = new CellReference(item.path("ref").asText());
                    require(seen.put(item.path("ref").asText(),item)==null, 422, "WORKBOOK_ORIGINAL");
                    var row = sheet.getRow(ref.getRow());
                    var cell = row == null ? null : row.getCell(ref.getCol());
                    if (item.has("formula"))
                        require(cell != null && cell.getCellType() == CellType.FORMULA,
                                422, "WORKBOOK_ORIGINAL");
                    if (item.has("original"))
                        require(cell != null && cell.getRawValue() != null
                                && new BigDecimal(cell.getRawValue()).compareTo(
                                        new BigDecimal(item.path("original").asText())) == 0,
                                422, "WORKBOOK_ORIGINAL");
                }
                for (var row : sheet)
                    for (var cell : row)
                        if (cell.getCellType() == CellType.FORMULA) {
                            var item = seen.get(cell.getAddress().formatAsString());
                            require(item != null && item.has("formula")
                                    && "formula".equals(item.at("/content/kind").asText()),
                                    422, "WORKBOOK_ORIGINAL");
                            if (!((org.apache.poi.xssf.usermodel.XSSFCell) cell).getCTCell().getF().isSetSi())
                                require(cell.getCellFormula().equals(item.path("formula").asText()),
                                        422, "WORKBOOK_ORIGINAL");
                        }
            }
        } catch (Problem error) {
            throw error;
        } catch (Exception invalid) {
            throw new Problem(422, "WORKBOOK_ORIGINAL");
        }
    }

    public List<Mapping> mappings(String structure) {
        var a = actor();
        return db.query("""
                with recent as (
                  select proof from ab_report_workbook_archive
                  where tenant_id=? and env_id=? and member_id=? and structure=?
                  and jsonb_path_exists(proof,'$.sheets[*].checks[*].field')
                  order by created_at desc,archive_id desc limit 1
                )
                select n-1,c->>'ref',c->>'field',c->>'fieldType' from recent,
                  jsonb_array_elements(proof->'sheets') with ordinality s(sheet,n),
                  jsonb_array_elements(sheet->'checks') c
                where c->>'field' is not null limit 128
                """, (r, i) -> new Mapping(r.getInt(1), r.getString(2), r.getString(3), r.getString(4)),
                a.tenantId(), env(a), a.memberId(), structure);
    }

    public void verify(JsonNode proof) {
        var a = actor();
        require(proof.path("archive").asText().matches("[0-9a-f-]{36}"), 422, "WORKBOOK_ARCHIVE");
        var originals = db.query("""
                select original from ab_report_workbook_archive
                where tenant_id=? and env_id=? and archive_id::text=? and digest=? and proof=?::jsonb
                """, (r,i) -> r.getBytes(1), a.tenantId(), env(a), proof.path("archive").asText(),
                proof.path("digest").asText(), proof.toString());
        require(originals.size() == 1 && hash(originals.getFirst()).equals(proof.path("digest").asText()),
                422, "WORKBOOK_ARCHIVE");
    }

    Map<String,JsonNode> parameters(JsonNode proof) {
        var params = new LinkedHashMap<String,JsonNode>();
        for (var p : proof.path("inputs"))
            require(params.put(p.path("id").asText(),security.parse(p.path("value").asText(),JsonNode.class)) == null,
                    422, "WORKBOOK_INPUT");
        return params;
    }
}
