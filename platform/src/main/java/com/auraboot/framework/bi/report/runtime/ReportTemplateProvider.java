package com.auraboot.framework.bi.report.runtime;

import java.util.Set;

/**
 * Optional professional template engines. This is independent of the report DSL package version.
 */
public interface ReportTemplateProvider {
    String engine();

    int apiVersion();

    Set<String> formats();
}
