package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.jar.*;
import javax.tools.ToolProvider;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** Build a real, test-only PF4J artifact without linking host implementation classes. */
final class CheckpointPluginFixture {
    private CheckpointPluginFixture() {}

    static Path build(Path dir, String code, String model, String root, String field) throws Exception {
        for (var value : java.util.List.of(code, model, root, field)) {
            if (!value.matches("[a-zA-Z0-9:_-]+")) throw new IllegalArgumentException("Unexpected fixture identifier");
        }
        Path source = dir.resolve("Approve.java");
        Files.writeString(source, """
            package example.checkpoint;
            import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
            import java.util.Map;
            import com.auraboot.framework.plugin.extension.BusinessResourceAuthorization.ReadIsolation;
            public final class Approve implements CommandHandlerExtension {
                public static volatile boolean joined;
                public static int invocations;
                public ReadIsolation commandReadIsolation() { return joined ? ReadIsolation.REPEATABLE_READ : null; }
                public static volatile Runnable afterFirstCommit;
                public static volatile boolean failAfterWrite;
                public String getCommandType() { return "%s"; }
                public boolean supportsDryRun() { return false; }
                public Object execute(CommandContext ctx) {
                    String model = "%s", root = "%s", field = "%s";
                    if (joined) {
                        invocations++;
                        ctx.dataAccessor().update(model,root,Map.of(field,ctx.payload().get(field)));
                        return Map.of("reference",root);
                    }
                    var proof = ctx.independentTransactionAccessor().requiresNewSerialized(model,root,db -> {
                        var row = db.getById(model,root);
                        String previous = String.valueOf(row.get(field));
                        String requested = String.valueOf(ctx.payload().get(field));
                        if ("draft".equals(previous)) {
                            db.update(model,root,Map.of(field,requested));
                            if (failAfterWrite) throw new IllegalStateException("Before checkpoint commit");
                        } else if (!previous.equals(requested)) {
                            throw new IllegalStateException("Approval input conflict");
                        }
                        return Map.of("reference",root,"decision",requested,"replayed",!"draft".equals(previous));
                    });
                    Runnable barrier = afterFirstCommit;
                    if (barrier != null && Boolean.FALSE.equals(proof.get("replayed"))) barrier.run();
                    return proof;
                }
            }
            """.formatted(code,model,root,field));
        String path = java.util.stream.Stream.of(CommandHandlerExtension.class,org.pf4j.ExtensionPoint.class)
                .map(t -> Path.of(java.net.URI.create(t.getProtectionDomain().getCodeSource().getLocation().toString())).toString())
                .collect(java.util.stream.Collectors.joining(java.io.File.pathSeparator));
        var errors = new java.io.ByteArrayOutputStream();
        path += java.io.File.pathSeparator + System.getProperty("java.class.path");
        assertEquals(0, ToolProvider.getSystemJavaCompiler().run(null,null,errors,
                "-proc:none","-classpath",path,"-d",dir.toString(),source.toString()), errors::toString);
        Manifest manifest = new Manifest();
        var attributes = manifest.getMainAttributes();
        attributes.put(Attributes.Name.MANIFEST_VERSION,"1.0");
        attributes.putValue("Plugin-Id","example.checkpoint");
        attributes.putValue("Plugin-Version","1.0.0");
        attributes.putValue("Plugin-Class","org.pf4j.Plugin");
        Path file = dir.resolve("checkpoint.jar");
        try (var out = new JarOutputStream(Files.newOutputStream(file),manifest)) {
            String name = "example/checkpoint/Approve.class";
            out.putNextEntry(new JarEntry(name));
            Files.copy(dir.resolve(name),out);
            out.closeEntry();
            out.putNextEntry(new JarEntry("META-INF/extensions.idx"));
            out.write("example.checkpoint.Approve\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));
            out.closeEntry();
        }
        return file;
    }
}
