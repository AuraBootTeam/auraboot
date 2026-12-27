package com.auraboot.framework.plugin.extension;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;

/**
 * Data access interface for plugin command handlers.
 * Provides a sandboxed subset of DynamicDataService operations
 * that plugins can use to read and write dynamic entity data.
 *
 * All operations are tenant-scoped and run within the same
 * transactional boundary as the command execution.
 *
 * @author AuraBoot Team
 * @since 2.4.0
 */
public interface DataAccessor extends RecordReadAccessor {

    /**
     * Get a single record by ID.
     *
     * @param modelCode the model code (e.g., "pe_warehouse_in")
     * @param recordId  the record ID
     * @return record data map, or null if not found
     */
    Map<String, Object> getById(String modelCode, String recordId);

    /**
     * Bounded detail reads with normal record authorization and masking, without display labels.
     * An empty optional requests scalar fallback. A present map omits missing or denied records.
     * Callers must never retry those omissions through a different authority.
     */
    default Optional<Map<String, Map<String, Object>>> getByPidsForProcessing(
            String modelCode, List<String> pids) {
        return Optional.empty();
    }

    /** Read authorized, masked business fields without expanding display-only reference labels. */
    default Map<String,Object> getByIdForProcessing(String modelCode, String recordId) {
        return getById(modelCode,recordId);
    }


    /**
     * Get a single record by ID, mapping a record-not-found outcome to
     * {@code null} without relying on the platform exception's message text.
     *
     * <p>The default implementation preserves compatibility for existing test
     * doubles by delegating to {@link #getById} and applying a best-effort
     * "not found" message match. Runtime implementations SHOULD override this
     * method and catch the platform's typed not-found exception instead, so a
     * wording change can never turn lookups into spurious {@code null}s (or,
     * worse, hide a genuine failure).
     *
     * @param modelCode the model code
     * @param recordId  the record ID
     * @return record data map, or null if the record does not exist
     * @since 2.8.0
     */
    default Map<String, Object> getByIdOrNull(String modelCode, String recordId) {
        try {
            return getById(modelCode, recordId);
        } catch (RuntimeException e) {
            String msg = e.getMessage();
            if (msg != null && msg.toLowerCase().contains("not found")) {
                return null;
            }
            throw e;
        }
    }

    /**
     * Query records with simple field-value equality filters.
     * Returns all matching records (no pagination).
     *
     * @param modelCode the model code
     * @param filters   field-value pairs for equality matching (e.g., {"pe_wh_in_line_receipt_id": "123"})
     * @return list of matching records
     */
    List<Map<String, Object>> query(String modelCode, Map<String, Object> filters);

    /**
     * Read one database-backed page, including its authorized total count.
     * Filters, ordering and page boundaries must execute in the host query service;
     * loading all matches and paginating in memory does not satisfy this contract.
     * The default preserves compatibility while failing closed on older hosts.
     */
    default DataPage queryPage(String modelCode, DataPageQuery query) {
        throw new UnsupportedOperationException("DataAccessor database pagination is unavailable");
    }

    /**
     * Public scalar views of already-read, owner-authorized records, keyed by the requested PIDs.
     * No row data is accepted from the handler. Requires an explicit host output policy and must
     * run before business writes. Internal reads and derived writes retain their canonical values.
     */
    default Map<String, Map<String, Object>> projectForPublicOutput(String modelCode, List<String> recordIds) {
        throw new UnsupportedOperationException("DataAccessor public output projection is unavailable");
    }

    /**
     * Read original uploaded bytes from one owner-declared attachment field on the authorized root.
     * No caller-selected file identity, URL, storage key or reusable stream is exposed.
     * Available only within the original invocation and transaction; returned bytes are a private copy.
     */
    default byte[] readBusinessSourceFile(String fieldCode) {
        throw new UnsupportedOperationException("Business source file reading is unavailable");
    }

    /**
     * Save one generated artifact to an owner-declared file field of this command's exact root.
     * Atomically updates that field together with the supplied root changes, retains the bytes,
     * and establishes their relation. Requires prior public projection of every declared source.
     * No caller-selected model/PID, arbitrary file reads, or cloud URL signing is exposed.
     * One artifact per invocation; the capability has the same lifetime as this DataAccessor.
     */
    default FileAccessor.SavedFile savePublicArtifact(String fieldCode, String originalName, String contentType,
                                                     byte[] bytes, Map<String, Object> rootChanges) {
        throw new UnsupportedOperationException("DataAccessor public artifact persistence is unavailable");
    }

    /**
     * Match all exact filters and any of at most 100 values under normal read permissions.
     * Empty optional means unsupported. An empty input matches no rows.
     */
    default Optional<List<Map<String, Object>>> queryMatchingAny(String modelCode,
            Map<String, Object> exactFilters, String fieldName, List<String> values) {
        return Optional.empty();
    }

    /**
     * Query records where a single field is in the provided value set.
     *
     * <p>The default implementation preserves binary/source compatibility for
     * existing plugin test doubles by delegating to {@link #query} once per
     * distinct non-null value. Runtime platform implementations should override
     * this method and issue a single dynamic query with an {@code IN} condition.
     *
     * @param modelCode the model code
     * @param fieldName field code or supported system field name
     * @param values    candidate values; duplicates and nulls are ignored
     * @return list of matching records
     */
    default List<Map<String, Object>> queryIn(String modelCode, String fieldName, Collection<?> values) {
        if (fieldName == null || fieldName.isBlank()) {
            throw new IllegalArgumentException("fieldName cannot be null or blank");
        }
        List<Object> queryValues = distinctNonNullValues(values);
        if (queryValues.isEmpty()) {
            return List.of();
        }
        List<Map<String, Object>> records = new ArrayList<>();
        for (Object value : queryValues) {
            records.addAll(query(modelCode, Map.of(fieldName, value)));
        }
        return records;
    }

    private static List<Object> distinctNonNullValues(Collection<?> values) {
        if (values == null || values.isEmpty()) {
            return List.of();
        }
        LinkedHashSet<Object> distinct = new LinkedHashSet<>();
        for (Object value : values) {
            if (value != null) {
                distinct.add(value);
            }
        }
        return List.copyOf(distinct);
    }

    /**
     * Create a new record.
     *
     * @param modelCode the model code
     * @param data      the record data
     * @return the created record with generated ID
     */
    Map<String, Object> create(String modelCode, Map<String, Object> data);

    /**
     * Create with the ordinary write checks and lifecycle, without returning record contents.
     * Does not provide a created-record file-link proof. Older hosts may perform extra readback.
     */
    default void createWithoutResult(String modelCode, Map<String, Object> data) {
        create(modelCode, data);
    }

    /**
     * Insert a record idempotently.
     *
     * <p>The default preserves source compatibility for plugin test doubles. Runtime accessors
     * should override this method and return {@link Optional#empty()} when a unique constraint
     * rejects a duplicate logical operation.
     *
     * @since 2.8.0
     */
    default Optional<Map<String, Object>> tryCreate(String modelCode, Map<String, Object> data) {
        return Optional.of(create(modelCode, data));
    }

    /**
     * Update an existing record.
     *
     * @param modelCode the model code
     * @param recordId  the record ID
     * @param data      the fields to update
     * @return the updated record
     */
    Map<String, Object> update(String modelCode, String recordId, Map<String, Object> data);

    /**
     * Atomically replace one field only when its stored value still equals {@code expectedValue}.
     *
     * <p>The default preserves compatibility with existing plugin test doubles through a guarded
     * read/update fallback. Runtime implementations should override this with one scoped
     * compare-and-set statement. This is intended for narrow ledger/control-state transitions,
     * not for general record updates that require automation or change-log side effects.
     *
     * @since 2.8.0
     */
    default boolean compareAndSet(String modelCode,
                                  String recordId,
                                  String fieldCode,
                                  Object expectedValue,
                                  Object nextValue) {
        Map<String, Object> nextValues = new java.util.HashMap<>();
        nextValues.put(fieldCode, nextValue);
        return compareAndSet(modelCode, recordId, fieldCode, expectedValue, nextValues);
    }

    /**
     * Atomically apply several stored control-field values when one compare field still matches.
     */
    default boolean compareAndSet(String modelCode,
                                  String recordId,
                                  String fieldCode,
                                  Object expectedValue,
                                  Map<String, Object> nextValues) {
        Map<String, Object> current = getById(modelCode, recordId);
        if (current == null || !Objects.equals(current.get(fieldCode), expectedValue)) {
            return false;
        }
        return update(modelCode, recordId, nextValues) != null;
    }

    /**
     * Apply an entire control-state batch atomically, or throw without committing any row.
     * Implementations must retain tenant, field, row-scope and optimistic-version guards.
     * A batch that only assigns every compare field to its expected value is an identity lock:
     * retain ordered row locks until the active transaction ends without changing data, audit
     * fields, row versions, mutation observers or the command's expected version. A missing or
     * unauthorized target still conflicts. Mixed/changing batches retain their write semantics.
     * There is deliberately no read/update or per-row fallback for this atomic contract.
     */
    default void compareAndSetBatch(String modelCode, String fieldCode, List<CompareAndSetUpdate> updates) {
        throw new UnsupportedOperationException("Atomic compare-and-set batch is not supported");
    }

    /**
     * Batch create multiple records.
     *
     * @param modelCode the model code
     * @param dataList  list of record data
     * @return list of created records
     */
    List<Map<String, Object>> batchCreate(String modelCode, List<Map<String, Object>> dataList);

    /**
     * Bulk create — single-statement fast path: one multi-row INSERT in a single transaction,
     * skipping the per-row select-back / change-log / automation / SLA / virtual-field tail that
     * {@link #create}/{@link #batchCreate} run. Per-row validation, system-field enrichment,
     * primary-key generation and type conversion still run. Intended for mechanical bulk loads
     * (e.g. importing many BOM rows) where per-row side effects are neither needed nor wanted.
     *
     * <p>The default delegates to {@link #batchCreate} so existing implementors and test doubles
     * keep working unchanged; runtime implementations override it for the real fast path.
     *
     * @return created records with generated ids, in input order (enables caller-side id correlation)
     * @since 2.8.0
     */
    default List<Map<String, Object>> bulkCreate(String modelCode, List<Map<String, Object>> dataList) {
        return batchCreate(modelCode, dataList);
    }

    /** Same atomic write and public read projection, without display-only reference labels. */
    default List<Map<String,Object>> bulkCreateForProcessing(String modelCode,List<Map<String,Object>> rows) {
        return bulkCreate(modelCode,rows);
    }


    /**
     * Delete a record by ID.
     *
     * @param modelCode the model code
     * @param recordId  the record ID to delete
     */
    void delete(String modelCode, String recordId);

    /**
     * Delete multiple records in one model.
     *
     * <p>The default preserves compatibility with existing plugin test doubles by delegating to
     * {@link #delete} once per distinct non-blank id. Runtime implementations should override this
     * method and issue one tenant- and data-scope-guarded batch delete.
     *
     * @since 2.8.0
     */
    default void batchDelete(String modelCode, Collection<String> recordIds) {
        if (recordIds == null || recordIds.isEmpty()) {
            return;
        }
        LinkedHashSet<String> distinct = new LinkedHashSet<>();
        for (String recordId : recordIds) {
            if (recordId != null && !recordId.isBlank()) {
                distinct.add(recordId);
            }
        }
        for (String recordId : distinct) {
            delete(modelCode, recordId);
        }
    }

    /**
     * Atomically increment one numeric field, optionally bounded by another
     * numeric field. Runtime implementations execute one UPDATE ... RETURNING;
     * the default fails closed so plugins cannot silently fall back to a racy
     * read-modify-write sequence.
     *
     * @since 2.7.0
     */
    default Optional<Long> incrementWithinCap(String modelCode,
                                              String recordId,
                                              String counterCode,
                                              long delta,
                                              String capCode) {
        throw new UnsupportedOperationException("Atomic increment is not supported by this DataAccessor");
    }

    /** Atomically increment one numeric field without a cap. */
    default Optional<Long> increment(String modelCode,
                                     String recordId,
                                     String counterCode,
                                     long delta) {
        return incrementWithinCap(modelCode, recordId, counterCode, delta, null);
    }
}
