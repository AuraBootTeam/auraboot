package com.auraboot.framework.organization.service;

import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PhysicalWindow;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.organization.dto.DepartmentTreeNode;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;
import java.util.function.Supplier;

public final class DepartmentOptions {
    private DepartmentOptions() {}

    @io.swagger.v3.oas.annotations.media.Schema(name = "DepartmentOptionQuery")
    public record Query(
            boolean includeRoots, String search, int page, List<String> selected, Position after) {}

    @io.swagger.v3.oas.annotations.media.Schema(name = "DepartmentOptionPosition")
    public record Position(String label, String value) {}

    @io.swagger.v3.oas.annotations.media.Schema(name = "DepartmentOptionItem")
    public record Item(String value, String label, String parent) {}

    @io.swagger.v3.oas.annotations.media.Schema(name = "DepartmentOptionPage")
    public record Page(List<Item> rows, boolean more, List<Item> resolved) {}

    private static final Comparator<Item> ORDER =
            Comparator.comparing(Item::label, DepartmentOptions::compare)
                    .thenComparing(Item::value, DepartmentOptions::compare);

    private static int compare(String a, String b) {
        return Arrays.compareUnsigned(
                a.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                b.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    public static Page read(
            Query query, DynamicDataService data, Supplier<List<DepartmentTreeNode>> tree) {
        String text = Objects.toString(query.search(), "").trim();
        var selected = query.selected() == null ? List.<String>of() : query.selected();
        if (query.page() < 0
                || query.page() > 50000
                || text.length() > 100
                || selected.size() > 100
                || selected.stream()
                        .anyMatch(key -> key == null || key.isBlank() || key.length() > 128))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid department window");
        Position after = query.after();
        if (after != null
                && (query.page() == 0
                        || after.label() == null
                        || after.label().length() > 512
                        || after.value() == null
                        || after.value().isBlank()
                        || after.value().length() > 128))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid department cursor");
        var boundary = after == null ? null : new Item(after.value(), after.label(), null);
        var pins = new LinkedHashSet<>(selected);
        var plan =
                new PhysicalWindow(
                        new PhysicalWindow.Directory(
                                query.includeRoots(),
                                text,
                                query.page(),
                                List.copyOf(pins),
                                after == null ? null : after.label(),
                                after == null ? null : after.value()));
        var page =
                data.list(
                        "org_department",
                        DynamicQueryRequest.builder()
                                .pageNum(1)
                                .pageSize(21)
                                .physicalWindow(plan)
                                .build());
        var rows = new ArrayList<Item>();
        if (plan.applied()) {
            for (var row : page.getRecords()) {
                if (!(row.get("pid") instanceof String pid)
                        || !(row.get("org_dept_name") instanceof String name)
                        || !row.containsKey("org_dept_parent_id"))
                    throw new org.springframework.security.access.AccessDeniedException(
                            "Department fields unavailable");
                rows.add(
                        new Item(pid, name, Objects.toString(row.get("org_dept_parent_id"), null)));
            }
        }
        boolean scoped = plan.applied() && connected(rows, data);
        if (!scoped) {
            rows.clear();
            // Masked labels must be searched only after the normal authorized projection.
            var pending = new ArrayDeque<>(tree.get());
            while (!pending.isEmpty()) {
                var node = pending.remove();
                if (node.name() != null && (query.includeRoots() || node.parentPid() != null))
                    rows.add(new Item(node.pid(), node.name(), node.parentPid()));
                pending.addAll(node.children());
            }
        }
        var needle = text.toLowerCase(Locale.ROOT);
        var matches =
                rows.stream()
                        .filter(
                                item ->
                                        scoped
                                                ? plan.onPage(item.value())
                                                : item.label()
                                                        .toLowerCase(Locale.ROOT)
                                                        .contains(needle))
                        .filter(item -> boundary == null || ORDER.compare(item, boundary) > 0)
                        .sorted(ORDER)
                        .skip(scoped || boundary != null ? 0 : 20L * query.page())
                        .limit(21)
                        .toList();
        return new Page(
                matches.stream().limit(20).toList(),
                matches.size() > 20,
                rows.stream().filter(item -> pins.contains(item.value())).toList());
    }

    // Resolve only ancestors of this page and pinned items. A missing parent must
    // never turn a hidden branch into a root. Recompute via the canonical tree if
    // a gap affects page offsets.
    private static boolean connected(List<Item> rows, DynamicDataService data) {
        var links = new HashMap<String, String>();
        for (var item : rows) links.put(item.value(), item.parent());
        for (int depth = 0; depth < 128; depth++) {
            var missing =
                    links.values().stream()
                            .filter(pid -> pid != null && !pid.isBlank() && !links.containsKey(pid))
                            .distinct()
                            .toList();
            if (missing.isEmpty()) {
                for (var row : rows) {
                    var path = new HashSet<String>();
                    for (String pid = row.value();
                            pid != null && !pid.isBlank();
                            pid = links.get(pid)) if (!path.add(pid)) return false;
                }
                return true;
            }
            var parents = new PhysicalWindow(new PhysicalWindow.Directory(true, "", -1, missing));
            var batch =
                    data.list(
                            "org_department",
                            DynamicQueryRequest.builder()
                                    .pageNum(1)
                                    .pageSize(missing.size())
                                    .physicalWindow(parents)
                                    .build());
            if (!parents.applied() || batch.getRecords().size() != missing.size()) return false;
            for (var row : batch.getRecords()) {
                if (!(row.get("pid") instanceof String key)
                        || !missing.contains(key)
                        || !row.containsKey("org_dept_parent_id")) return false;
                links.put(key, Objects.toString(row.get("org_dept_parent_id"), null));
            }
        }
        return false;
    }
}
