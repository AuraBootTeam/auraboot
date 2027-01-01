package com.auraboot.framework.rag.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.rag.entity.KnowledgeBase;
import com.auraboot.framework.rag.service.DocumentProcessingService;
import com.auraboot.framework.rag.service.KnowledgeBaseAccessPolicy;
import com.auraboot.framework.rag.service.KnowledgeBaseService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.io.IOException;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

class KnowledgePreviewTest {
    private final KnowledgeBaseAccessPolicy access = mock(KnowledgeBaseAccessPolicy.class);
    private final KnowledgeBaseService service = mock(KnowledgeBaseService.class);
    private final DocumentProcessingService documents = mock(DocumentProcessingService.class);
    private final FileService storage = mock(FileService.class);
    private final KnowledgeBaseController controller = new KnowledgeBaseController(
            service, documents, null, null, null, null, storage, null, access, null);
    private final MockMultipartFile file = new MockMultipartFile("file", "data.txt", "text/plain", new byte[]{1});

    @BeforeEach
    void setUp() {
        MetaContext.setContext(1L, 7L, null, "reviewer");
    }

    @AfterEach
    void clear() {
        MetaContext.clear();
        verifyNoInteractions(storage);
    }

    @Test
    void requiresManagementRightsBeforeRead() {
        doThrow(new IllegalStateException("denied")).when(access).requireActiveManage(1L, "private");
        assertThatThrownBy(() -> controller.previewDocument("private", file)).hasMessage("denied");
        verifyNoInteractions(service, documents);
    }

    @Test
    void previewsWithActiveSettingsAndDoesNotPersist() throws IOException {
        var kb = new KnowledgeBase();
        when(service.requireActiveKnowledgeBase(1L, "kb")).thenReturn(kb);
        var expected = new DocumentProcessingService.TextPreview("sample", 6, 0, List.of());
        when(documents.preview(any(), eq("txt"), same(kb))).thenReturn(expected);
        assertThat(controller.previewDocument("kb", file).getData()).isEqualTo(expected);
        verify(access).requireActiveManage(1L, "kb");
        verify(service).requireActiveKnowledgeBase(1L, "kb");
        verify(documents).preview(any(), eq("txt"), same(kb));
        verifyNoMoreInteractions(service, documents);
    }

    @Test
    void rejectsImageEmptyAndOversizeBeforeParsing() {
        var huge = spy(file);
        doReturn(10L * 1024 * 1024 + 1).when(huge).getSize();
        for (var input : List.of(huge, new MockMultipartFile("file", "a.png", "image/png", new byte[]{1}),
                new MockMultipartFile("file", "empty.txt", "text/plain", new byte[0]))) {
            assertThat(controller.previewDocument("kb", input).getCode()).isNotEqualTo("0");
        }
        verifyNoInteractions(documents);
    }
}
