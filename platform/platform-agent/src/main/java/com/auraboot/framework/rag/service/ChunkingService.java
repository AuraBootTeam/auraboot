package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.util.VectorUtils;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;

/**
 * Splits text into chunks for embedding.
 * Uses fixed-size chunking with overlap and paragraph-aware boundaries.
 */
@Slf4j
@Service
public class ChunkingService {

    /**
     * Split text into chunks.
     *
     * @param text       the full document text
     * @param chunkSize  target characters per chunk
     * @param overlap    overlap characters between consecutive chunks
     * @return list of text chunks
     */
    public List<ChunkResult> chunk(String text, int chunkSize, int overlap) {
        return chunk(text,chunkSize,overlap,true);
    }

    public List<ChunkResult> chunk(String text, int chunkSize, int overlap, boolean markdown) {
        if (text == null || text.isBlank()) return List.of();
        if (chunkSize <= 0) chunkSize = 500;
        if (overlap < 0) overlap = 0;
        if (overlap >= chunkSize) overlap = chunkSize / 5;

        if (text.startsWith("# Sheet: ") && text.contains("\n[Row ")) {
            return workbookChunks(text, chunkSize);
        }
        if (text.startsWith("@scope ") && text.contains("\n")) {
            int split = text.indexOf('\n');
            String prefix = text.substring(0, split).strip() + "\n";
            String body = text.substring(split + 1).strip();
            if (prefix.length() > 512 || body.startsWith("@scope ")) {
                throw new IllegalArgumentException("Invalid document scope");
            }
            List<ChunkResult> scoped = new ArrayList<>();
            for (ChunkResult part : chunk(body, Math.max(64, chunkSize - prefix.length()), overlap, markdown)) {
                scoped.add(buildChunk(prefix + part.content(), part.index()));
            }
            return scoped;
        }

        var tables = SpecificationTable.blocks(text,markdown,chunkSize);
        int appendix = text.indexOf(SpecificationTable.APPENDIX);
        String body = appendix<0 || tables.isEmpty() ? text : text.substring(0,appendix);
        var pages=markdown?new String[]{body}:body.split(PageEvidence.SEP);
        if(pages.length==0) return List.of();
        var parts = new ArrayList<>(sections(pages[0],chunkSize,overlap,markdown));
        for(int i=1;i<pages.length;i++)
            for(var part:plain(pages[i],chunkSize,overlap)) parts.add(buildChunk(part.content(),parts.size()));
        for (String table : tables) parts.add(buildChunk(table,parts.size()));
        return parts;
    }

    private List<ChunkResult> sections(String text,int chunkSize,int overlap,boolean markdown) {
        if (!markdown) return plain(text,chunkSize,overlap);
        var sections = ManualSections.split(text,chunkSize,overlap,this);
        if (sections.isEmpty()) return plain(text,chunkSize,overlap);
        List<ChunkResult> chunks = new ArrayList<>();
        for (String section : sections) chunks.add(buildChunk(section,chunks.size()));
        return chunks;
    }

    List<ChunkResult> plain(String text, int chunkSize, int overlap) {
        // Split by paragraphs first for paragraph-aware chunking
        String[] paragraphs = text.split("\\n\\s*\\n");
        List<ChunkResult> chunks = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        int chunkIndex = 0;

        for (String para : paragraphs) {
            String trimmed = para.trim();
            if (trimmed.isEmpty()) continue;

            // If adding this paragraph exceeds chunk size, flush current
            if (current.length() > 0 && current.length() + trimmed.length() + 1 > chunkSize) {
                chunks.add(buildChunk(current.toString(), chunkIndex++));

                // Apply overlap: keep the tail of the current chunk
                if (overlap > 0 && current.length() > overlap && trimmed.length()<=chunkSize) {
                    String tail = current.substring(boundaryAfter(current, current.length() - overlap));
                    current.setLength(0);
                    current.append(tail);
                } else {
                    current.setLength(0);
                }
            }

            if (current.length() > 0) current.append("\n\n");

            // If a single paragraph exceeds chunk size, split it by sentences/hard boundaries
            if (trimmed.length() > chunkSize) {
                // Flush anything accumulated
                if (current.length() > 0) {
                    chunks.add(buildChunk(current.toString(), chunkIndex++));
                    current.setLength(0);
                }
                // Split large paragraph
                for (ChunkResult sub : splitLargeParagraph(trimmed, chunkSize, overlap, chunkIndex)) {
                    chunks.add(sub);
                    chunkIndex++;
                }
            } else {
                current.append(trimmed);
            }
        }

        // Flush remaining
        if (current.length() > 0) {
            chunks.add(buildChunk(current.toString(), chunkIndex));
        }

        return chunks;
    }

    // Overlap starts and hard cuts must not split a UTF-16 surrogate pair.
    private static int boundaryAfter(CharSequence text, int index) {
        if (index > 0 && index < text.length()
                && Character.isSurrogatePair(text.charAt(index - 1), text.charAt(index))) {
            return index + 1;
        }
        return index;
    }

    private List<ChunkResult> splitLargeParagraph(String text, int chunkSize, int overlap, int startIndex) {
        List<ChunkResult> results = new ArrayList<>();
        int idx = startIndex;
        int pos = 0;

        while (pos < text.length()) {
            int end = Math.min(pos + chunkSize, text.length());

            // Try to break at a sentence boundary
            if (end < text.length()) {
                int sentenceBreak = findSentenceBreak(text, pos + chunkSize / 2, end);
                if (sentenceBreak > pos) {
                    end = sentenceBreak;
                }
            }

            end = boundaryAfter(text, end);
            results.add(buildChunk(text.substring(pos, end).trim(), idx++));

            // If we've reached the end, stop
            if (end >= text.length()) break;

            // Advance with overlap
            int nextPos = end - overlap;
            // Avoid starting the next passage halfway through a line of a structured manual.
            if (end < text.length() && text.charAt(end)=='\n') {
                int boundary = text.indexOf('\n', Math.max(pos, nextPos-1));
                if (boundary >= 0 && boundary <= end) nextPos = boundary+1;
            }
            if (nextPos <= pos || nextPos > end+1) {
                nextPos = end; // Safety: avoid infinite loop
            }
            pos = boundaryAfter(text, nextPos);
        }
        return results;
    }

    /**
     * Find a sentence-ending position (. ! ? 。！？) within [start, end].
     */
    private int findSentenceBreak(String text, int start, int end) {
        int lineEnd = text.lastIndexOf('\n',end);
        if (lineEnd>=start && lineEnd>0 && "。！？.!?".indexOf(text.charAt(lineEnd-1))>=0) return lineEnd;
        for (int i = end; i >= start; i--) {
            if (i==0) break;
            char c = text.charAt(i - 1);
            if (c == '.' && i<text.length() && Character.isLetterOrDigit(text.charAt(i))) continue;
            if (c == '.' || c == '!' || c == '?' || c == '。' || c == '！' || c == '？') {
                return i;
            }
        }
        // Fallback: try to break at a space
        for (int i = end; i >= start; i--) {
            if (i>0 && Character.isWhitespace(text.charAt(i - 1))) {
                return i;
            }
        }
        return end; // No good break found
    }

    // Keep a wide row intact even if it exceeds the target. Overlap would
    // duplicate records or produce partial values, so repeat only the header.
    private List<ChunkResult> workbookChunks(String text, int size) {
        List<ChunkResult> result = new ArrayList<>();
        String header = null;
        StringBuilder rows = new StringBuilder();
        for (String line : text.lines().toList()) {
            if (line.startsWith("# Sheet: ")) {
                if (!rows.isEmpty()) result.add(buildChunk(rows.toString(), result.size()));
                rows = new StringBuilder(line);
                header = null;
            } else if (header == null) {
                rows.append('\n').append(line);
                header = rows.toString();
            } else {
                if (rows.length() > header.length() && rows.length() + line.length() + 1 > size) {
                    result.add(buildChunk(rows.toString(), result.size()));
                    rows = new StringBuilder(header);
                }
                rows.append('\n').append(line);
            }
        }
        if (!rows.isEmpty()) result.add(buildChunk(rows.toString(), result.size()));
        return result;
    }

    private ChunkResult buildChunk(String content, int index) {
        return new ChunkResult(index, content, content.length(), VectorUtils.estimateTokens(content));
    }

    public record ChunkResult(int index, String content, int charCount, int tokenCount) {}
}
