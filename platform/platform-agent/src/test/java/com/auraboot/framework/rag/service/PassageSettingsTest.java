package com.auraboot.framework.rag.service;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class PassageSettingsTest {
    @Test void requireOneValueAndRetainTheWarning() {
        String q="配置选项 motor_delay 设置成多少？";
        String answer="motor_delay 的示例值为 35。";
        String source="motor_delay: 35 单位为毫秒。仅用于测试示例。";
        assertThat(PassageAlignment.locate(q,answer,List.of(source))).contains(source);
        assertThat(PassageAlignment.locate(q,answer,List.of(source,"motor_delay: 50"))).isEmpty();
        assertThat(PassageAlignment.locate(q,answer,List.of("motor_delay: 3 单位为毫秒。仅用于测试示例。"))).isEmpty();
    }
}
