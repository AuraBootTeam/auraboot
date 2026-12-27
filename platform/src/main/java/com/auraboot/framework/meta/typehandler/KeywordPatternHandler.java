package com.auraboot.framework.meta.typehandler;

import org.apache.ibatis.type.JdbcType;
import org.apache.ibatis.type.StringTypeHandler;
import org.postgresql.PGStatement;
import java.sql.PreparedStatement;
import java.sql.SQLException;

/**
 * Keyword selectivity varies from zero hits to the entire tenant. Keep JDBC
 * parameters, but let PostgreSQL plan for this pattern instead of reusing the
 * same generic plan for an ordered scan and a selective trigram lookup.
 * Opt in only on the first ILIKE binding of the dynamic keyword builder.
 */
public final class KeywordPatternHandler extends StringTypeHandler {
    @Override
    public void setNonNullParameter(PreparedStatement statement, int index, String value, JdbcType type)
            throws SQLException {
        if (statement.isWrapperFor(PGStatement.class)) {
            statement.unwrap(PGStatement.class).setPrepareThreshold(0);
        }
        super.setNonNullParameter(statement, index, value, type);
    }
}
