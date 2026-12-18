package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.dataset.Preparation.*;
import com.auraboot.framework.bi.report.dataset.PreparationExchange.*;
import com.auraboot.framework.bi.report.runtime.PreparationQueue.*;

import io.swagger.v3.oas.annotations.media.Schema;

import lombok.RequiredArgsConstructor;

import org.springframework.stereotype.Component;

import java.util.*;
import java.util.concurrent.TimeUnit;

@Component
@RequiredArgsConstructor
public class DistributedPreparation {
    private final PreparationQueue queue;
    private final RunSecurity security;

    @Schema(name = "DistributedPreparationStats")
    public record Stats(
            int partitions,
            int reused,
            int sqlOperators,
            int sqlStatements,
            int workers,
            int retries,
            boolean materialized) {}

    record Output(Result result, Stats stats) {}

    private static final int CHUNK = 512;
    private static final Set<String> LOCAL = Set.of("clean", "filter", "calculate");

    Output execute(
            SharedDatasets.Recipe recipe,
            Table input,
            Map<String, Table> extra,
            Integer through,
            boolean preview) {
        var a = actor();
        var scope =
                new Scope(
                        a.tenantId(),
                        env(a),
                        a.userId(),
                        hash(
                                a.memberId()
                                        + "/"
                                        + queue.canonical(recipe.document())
                                        + "/"
                                        + security.encode(recipe.joins())));
        int end = through == null ? recipe.steps().size() : through;
        require(end >= 0 && end <= recipe.steps().size(), 422, "PREP_INDEX");
        var steps = recipe.steps().subList(0, end);
        var policy = recipe.document().path("policy");
        int split = 0;
        while (split < end && LOCAL.contains(steps.get(split).path("kind").asText())) split++;
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
        var stages = new ArrayList<Stage>();
        var workers = new HashSet<UUID>();
        int retries = 0, hits = 0, count = 0, ops = 0, queries = 0;
        var table = input;
        if (split > 0) {
            var tasks = new ArrayList<Task>();
            for (int i = 0; i < Math.max(1, input.rows().size()); i += CHUNK) {
                var slice =
                        new Table(
                                input.fields(),
                                input.grain(),
                                input.rows().subList(i, Math.min(input.rows().size(), i + CHUNK)));
                tasks.add(
                        new Task(
                                Wire.pack(slice),
                                Map.of(),
                                steps.subList(0, split),
                                policy,
                                false));
            }
            count = tasks.size();
            var keys = queue.enqueue(scope, tasks);
            hits = (int) keys.stream().filter(Key::hit).count();
            var parts = queue.await(scope, keys, deadline);
            var rows = new ArrayList<Map<String, Object>>();
            for (var part : parts) {
                rows.addAll(part.page().table().unpack().rows());
                workers.add(part.worker());
                retries += part.attempts() - 1;
            }
            var first = parts.getFirst().page();
            table = new Table(first.table().fields(), first.table().grain(), rows);
            ops = first.operators();
            queries = first.statements();
            if (preview)
                for (int i = 0; i <= split; i++) {
                    int index = i;
                    var all = parts.stream().map(p -> p.page().stages().get(index)).toList();
                    var f = all.getFirst();
                    stages.add(
                            new Stage(
                                    i,
                                    f.kind(),
                                    f.pass(),
                                    all.stream().mapToInt(Stage::input).sum(),
                                    all.stream().mapToInt(Stage::output).sum(),
                                    f.fields(),
                                    f.grain(),
                                    all.stream()
                                            .flatMap(s -> s.sample().stream())
                                            .limit(10)
                                            .toList()));
                }
        }
        boolean materialized = hits == count;
        if (split < end) {
            var sources = new TreeMap<String, Wire>();
            extra.forEach((k, v) -> sources.put(k, Wire.pack(v)));
            var task =
                    new Task(
                            Wire.pack(table),
                            sources,
                            steps.subList(split, end),
                            policy,
                            through == null);
            var keys = queue.enqueue(scope, List.of(task));
            materialized = keys.getFirst().hit();
            Receipt receipt;
            try {
                receipt = queue.await(scope, keys, deadline).getFirst();
            } catch (Problem p) {
                String[] tokens = p.getMessage().split("_", 3);
                if (tokens.length == 3
                        && tokens[0].equals("PREP")
                        && tokens[1].matches("[0-9]{1,2}"))
                    throw new Problem(
                            p.status,
                            "PREP_" + (split + Integer.parseInt(tokens[1])) + "_" + tokens[2]);
                throw p;
            }
            workers.add(receipt.worker());
            retries += receipt.attempts() - 1;
            var page = receipt.page();
            ops += page.operators();
            queries += page.statements();
            table = page.table().unpack();
            int passes = stages.isEmpty() ? 0 : stages.getLast().pass();
            if (preview)
                for (var s : page.stages()) {
                    if (s.index() == 0 && split > 0) continue;
                    stages.add(
                            new Stage(
                                    split + s.index(),
                                    s.kind(),
                                    passes + s.pass(),
                                    s.input(),
                                    s.output(),
                                    s.fields(),
                                    s.grain(),
                                    s.sample()));
                }
        } else if (through == null && end > 0) {
            var seen = new HashSet<List<Object>>();
            for (var row : table.rows()) {
                var key = table.grain().stream().map(row::get).toList();
                require(!key.contains(null) && seen.add(key), 422, "PREP_" + end + "_GRAIN");
            }
        }
        require(
                table.rows().size() <= 50000
                        && (long) table.rows().size() * table.fields().size() <= 1000000,
                413,
                "PREP_LIMIT");
        return new Output(
                new Result(table, stages),
                new Stats(count, hits, ops, queries, workers.size(), retries, materialized));
    }
}
