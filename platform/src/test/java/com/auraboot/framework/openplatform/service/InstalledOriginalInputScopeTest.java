package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.plugin.extension.integration.InstalledOriginalInput;
import com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;

class InstalledOriginalInputScopeTest {
    private static final String ID="test.submission.v1";
    private final InstalledFileReadAccessorTest fixture=new InstalledFileReadAccessorTest();
    private final byte[] data=new byte[2*65536+5];

    @BeforeEach void setup() throws Exception {fixture.initialize();new java.util.Random(3).nextBytes(data);}
    @AfterEach void clear(){fixture.clear();}

    private InstalledOriginalWriter.Original original() throws Exception {
        return new InstalledOriginalWriter.Original("images","images.tar.gz","application/gzip",data.length,
                "sha256:"+HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data)));
    }
    private Set<Path> stagedDirectories() throws Exception {
        try(var paths=Files.list(Path.of(System.getProperty("java.io.tmpdir")))){
            return paths.filter(path->path.getFileName().toString().startsWith("installed-original-input-"))
                    .collect(java.util.stream.Collectors.toSet());
        }
    }

    @Test void exactBytesReopenOnlyInTheCurrentInstalledProcessorAndCleanupEvenIfNotClosed() throws Exception {
        var original=original();
        var before=stagedDirectories();
        var record=InstalledFileReadAccessorTest.RECORD;
        var leaked=new AtomicReference<InputStream>();
        try(var machine=com.auraboot.framework.application.security.MachineDataAccessContext.begin(fixture.principal);
            var staged=InstalledOriginalInputScope.stage(fixture.binding,ID,record,List.of(original),new ByteArrayInputStream(data))){
            assertEquals(before.size()+1,stagedDirectories().size());
            var settings=new HashMap<String,Object>();
            settings.put("installedOriginalInputContract",ID);
            settings.put(InstalledOriginalWriter.SETTINGS_KEY,mock(InstalledOriginalWriter.class));
            assertThrows(SecurityException.class,()->InstalledOriginalInputScope.install(settings));
            InstalledIntegrationExecution.run(fixture.command,fixture.config,fixture.binding,false,fixture.handler,record,()->{
                InstalledIntegrationExecution.verify(fixture.command,1L,fixture.config,Map.of("installedIntegration",Map.of()));
                InstalledIntegrationExecution.verifyHandler(fixture.command,fixture.handler,List.of());
                InstalledOriginalInputScope.install(settings);
                var input=InstalledOriginalInput.from(settings);
                assertEquals(original,input.describe("images"));
                assertThrows(SecurityException.class,()->input.open("foreign"));
                try(var first=input.open("images")){assertArrayEquals(data,first.readAllBytes());}
                catch(java.io.IOException failure){throw new AssertionError(failure);}
                leaked.set(input.open("images"));
                return null;
            });
            assertThrows(SecurityException.class,()->leaked.get().read());
        }
        assertEquals(before,stagedDirectories());
    }

    @Test void alteredTruncatedAndTrailingBytesReclaimTheWholeTemporarySubmission() throws Exception {
        var before=stagedDirectories();
        var altered=data.clone();
        altered[0]^=1;
        for(var bytes:List.of(altered,Arrays.copyOf(data,data.length-1),Arrays.copyOf(data,data.length+1))) {
            assertThrows(SecurityException.class,()->InstalledOriginalInputScope.stage(fixture.binding,ID,
                    InstalledFileReadAccessorTest.RECORD,List.of(original()),new ByteArrayInputStream(bytes)));
            assertEquals(before,stagedDirectories());
        }
    }

    @Test void exactIntegralDeclaredSizeAndCompleteSetAreRequiredBeforeReading() throws Exception {
        var original=original();
        var declaration=new InstalledOriginalInput.Contract(ID,Map.of("images",(long)data.length));
        var fields=new HashMap<String,Object>(Map.of("key","images","filename",original.filename(),
                "mediaType",original.mediaType(),"sizeBytes",data.length,"sha256",original.sha256()));
        assertEquals(List.of(original),InstalledOriginalInputScope.descriptors(Map.of("originals",List.of(fields)),declaration));
        fields.put("sizeBytes",(double)data.length);
        assertThrows(SecurityException.class,()->InstalledOriginalInputScope.descriptors(Map.of("originals",List.of(fields)),declaration));
        fields.put("sizeBytes",data.length+1);
        assertThrows(SecurityException.class,()->InstalledOriginalInputScope.descriptors(Map.of("originals",List.of(fields)),declaration));
    }
}
