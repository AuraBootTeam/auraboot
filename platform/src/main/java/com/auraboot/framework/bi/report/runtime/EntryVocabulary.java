package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.meta.dto.DictDataResult;
import com.auraboot.framework.meta.service.DictService;
import com.auraboot.framework.meta.service.ModelFieldBindingService;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.*;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Component;

/** Resolve only authorized entry columns. Keep labels separate from the wire values. */
@Component
@RequiredArgsConstructor
class EntryVocabulary {
    private final ModelFieldBindingService bindings;
    private final DictService dictionaries;
    private final JdbcTemplate db;

    void bind(EntryRows.Form form, String dataset, String model, String pid,
              Map<String, DictDataResult> cache, long tenant) {
        var fields = form.fields().get(dataset);
        var codes = new HashMap<String, String>();
        for (var f : bindings.getModelFields(pid))
            if (fields.containsKey(f.getCode()) && f.getDictCode() != null && !f.getDictCode().isBlank())
                codes.put(f.getCode(), f.getDictCode());

        Map<String, List<ObjectNode>> translations = new HashMap<>();
        for (var table : form.config().path("tables")) {
            if (!dataset.equals(table.path("dataset").asText())) continue;
            for (var column : table.path("columns")) {
                String id = column.path("field").asText();
                var field = (ObjectNode) fields.get(id);
                translations.computeIfAbsent("model." + model + "." + id + ".label", k -> new ArrayList<>())
                        .add(field.putObject("labels"));
                var code = codes.get(id);
                if (code == null || !"string".equals(field.path("type").asText())) continue;
                var data = cache.computeIfAbsent(code, key -> dictionaries.loadDictData(key, "latest", null));
                require(data != null && Boolean.TRUE.equals(data.getSuccess()) && data.getItems() != null,
                        422, "ENTRY_DICTIONARY");
                var choices = column.path("choices");
                var allowed = new HashSet<String>();
                for (var value : choices) allowed.add(value.asText());
                var selected = ((ObjectNode) column).putArray("choices");
                var options = field.putArray("options");
                var seen = new HashSet<String>();
                for (var item : data.getItems()) {
                    String value = item.getValue();
                    if (Boolean.FALSE.equals(item.getEnabled()) || value == null || value.isBlank()
                            || (choices.isArray() && !allowed.contains(value)) || !seen.add(value)) continue;
                    require(seen.size() <= 1000, 422, "ENTRY_DICTIONARY");
                    selected.add(value);
                    var option = options.addObject().put("code", value).put("label", item.getLabel());
                    var labels = option.putObject("labels");
                    if (item.getExtension() instanceof Map<?, ?> extra && extra.get("labels") instanceof Map<?, ?> map)
                        for (String lang : List.of("zh-CN", "en-US"))
                            if (map.get(lang) instanceof String text && !text.isBlank()) labels.put(lang, text);
                    translations.computeIfAbsent("dict." + code + "." + value + ".label", k -> new ArrayList<>()).add(labels);
                }
            }
        }
        if (translations.isEmpty()) return;
        new NamedParameterJdbcTemplate(db).query(
                "select i18n_key,lang,value from ab_i18n_resource where tenant_id=:tenant "
                        + "and not deleted_flag and status='approved' and lang in ('zh-CN','en-US') "
                        + "and i18n_key in (:keys)",
                Map.of("tenant", tenant, "keys", translations.keySet()), rs -> {
                    String lang = rs.getString(2), label = rs.getString(3);
                    if (label != null && !label.isBlank())
                        for (var target : translations.get(rs.getString(1))) target.put(lang, label);
                });
    }
}
