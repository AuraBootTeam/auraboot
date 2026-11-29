package com.auraboot.framework.infrastructure.storage.local;

import com.auraboot.framework.infrastructure.storage.StorageProperties;
import com.auraboot.framework.file.constant.StorageType;
import java.io.*;
import java.nio.file.*;
import java.time.Duration;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

/** Actual local bytes and namespaces; Linux directory-handle behavior is exercised by the same tests on Linux. */
class LocalStorageProviderTest {
    @TempDir Path root;
    static final String PRIVATE="installed-original-01M5Z215Q89MM18DCZ9PD8FT30";
    static final byte[] BYTES={1,2,3,4};
    LocalStorageProvider provider(Path base) {var properties=new StorageProperties();properties.getLocal().setBasePath(base.toString());return new LocalStorageProvider(properties);}
    void upload(LocalStorageProvider storage,String key){storage.upload(key,new ByteArrayInputStream(BYTES),BYTES.length,"application/octet-stream");}
    @Test void ordinaryObjectsStillUploadDownloadAndDeleteByTheirExactKey() throws Exception {
        var storage=provider(root);assertEquals(StorageType.LOCAL,storage.type());assertFalse(storage.exists("ordinary.bin"));upload(storage,"ordinary.bin");
        try(var input=storage.download("ordinary.bin")){assertArrayEquals(BYTES,input.readAllBytes());}
        assertTrue(storage.exists("ordinary.bin"));assertEquals("/api/files/download?key=ordinary.bin",storage.getPresignedUrl("ordinary.bin",Duration.ofSeconds(1)));
        storage.delete("ordinary.bin");storage.delete("ordinary.bin");assertFalse(storage.exists("ordinary.bin"));
    }
    @Test void ordinaryUploadNeverOverwritesAnExistingObject() throws Exception {
        var storage=provider(root);upload(storage,"ordinary.bin");assertThrows(UncheckedIOException.class,()->upload(storage,"ordinary.bin"));
        assertArrayEquals(BYTES,Files.readAllBytes(root.resolve("ordinary.bin")));
    }
    @Test void allObjectEntrypointsRefuseEscapingTheConfiguredRoot() {
        var storage=provider(root);String key="../outside.bin";
        assertThrows(SecurityException.class,()->upload(storage,key));assertThrows(SecurityException.class,()->storage.download(key));
        assertThrows(SecurityException.class,()->storage.delete(key));assertThrows(SecurityException.class,()->storage.exists(key));
        assertThrows(SecurityException.class,()->storage.getPresignedUrl(key,Duration.ofSeconds(1)));
    }
    @Test void namespaceReadDoesNotProvisionAMissingStorageRoot() {
        Path absent=root.resolve("not-provisioned");var storage=provider(absent);assertTrue(storage.compensationNamespaceIdentity().isEmpty());assertFalse(Files.exists(absent));
        assertThrows(SecurityException.class,()->storage.deleteCompensatedOriginal(PRIVATE,"0".repeat(64)));assertFalse(Files.exists(absent));
    }
    @Test void symbolicRootCannotQualifyOrBorrowAnotherProvidersNamespace() throws Exception {
        Path actual=Files.createDirectory(root.resolve("physical")),alias=root.resolve("alias");Files.createSymbolicLink(alias,actual);
        var physical=provider(actual);upload(physical,PRIVATE);var linked=provider(alias);assertTrue(linked.compensationNamespaceIdentity().isEmpty());
        assertThrows(SecurityException.class,()->linked.deleteCompensatedOriginal(PRIVATE,physical.compensationNamespaceIdentity().orElseThrow()));
        assertTrue(physical.exists(PRIVATE));
    }
    @Test void privateCleanupIsIdempotentAndCannotConsumeAnOrdinaryKey() {
        var storage=provider(root);String namespace=storage.compensationNamespaceIdentity().orElseThrow();upload(storage,"ordinary.bin");upload(storage,PRIVATE);
        assertEquals(namespace,storage.compensationNamespaceIdentity().orElseThrow());
        assertThrows(SecurityException.class,()->storage.deleteCompensatedOriginal("ordinary.bin",namespace));assertTrue(storage.exists("ordinary.bin"));
        storage.deleteCompensatedOriginal(PRIVATE,namespace);storage.deleteCompensatedOriginal(PRIVATE,namespace);assertFalse(storage.exists(PRIVATE));assertTrue(storage.exists("ordinary.bin"));
    }
    @Test void invalidOrForeignNamespaceCannotDeleteTheOwnedFile() {
        var storage=provider(root);upload(storage,PRIVATE);
        assertThrows(SecurityException.class,()->storage.deleteCompensatedOriginal(PRIVATE,"invalid"));
        assertThrows(SecurityException.class,()->storage.deleteCompensatedOriginal(PRIVATE,"0".repeat(64)));assertTrue(storage.exists(PRIVATE));
    }
    @Test void cleanupNeverRecursivelyPrunesADirectoryAtAnOwnedKey() throws Exception {
        var storage=provider(root);Path child=Files.createDirectory(root.resolve(PRIVATE));Files.write(child.resolve("protected.bin"),BYTES);
        String namespace=storage.compensationNamespaceIdentity().orElseThrow();assertThrows(RuntimeException.class,()->storage.deleteCompensatedOriginal(PRIVATE,namespace));
        assertArrayEquals(BYTES,Files.readAllBytes(child.resolve("protected.bin")));
    }
    @Test void anAbsentOrDanglingObjectIsDistinguishedWithoutFollowingItsTarget() throws Exception {
        var storage=provider(root);Files.createSymbolicLink(root.resolve(PRIVATE),root.resolve("absent-target"));assertTrue(storage.exists(PRIVATE));
        storage.deleteCompensatedOriginal(PRIVATE,storage.compensationNamespaceIdentity().orElseThrow());assertFalse(storage.exists(PRIVATE));
        assertThrows(UncheckedIOException.class,()->storage.download("absent.bin"));
    }
    @Test void replacingThePhysicalDirectoryChangesItsQualifiedIdentity() throws Exception {
        Path base=Files.createDirectory(root.resolve("store"));var storage=provider(base);upload(storage,PRIVATE);String old=storage.compensationNamespaceIdentity().orElseThrow();
        Path retained=root.resolve("retained");Files.move(base,retained);Files.createDirectory(base);upload(storage,PRIVATE);
        assertNotEquals(old,storage.compensationNamespaceIdentity().orElseThrow());assertThrows(SecurityException.class,()->storage.deleteCompensatedOriginal(PRIVATE,old));
        assertArrayEquals(BYTES,Files.readAllBytes(retained.resolve(PRIVATE)));assertArrayEquals(BYTES,Files.readAllBytes(base.resolve(PRIVATE)));
    }
}
