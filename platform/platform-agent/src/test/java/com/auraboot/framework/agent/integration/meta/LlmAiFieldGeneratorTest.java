package com.auraboot.framework.agent.integration.meta;

import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.ai.AiFieldProcessor.AiGenerationRequest;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class LlmAiFieldGeneratorTest {
    @Test
    void forwardsZeroTemperatureAndDoesNotInventDefaults() throws Exception {
        var factory = mock(LlmProviderFactory.class);
        var provider = mock(LlmProvider.class);
        when(factory.resolveConfig(7L, null)).thenReturn(LlmProviderFactory.ProviderConfig.builder()
                .providerCode("local").defaultModel("test").build());
        when(factory.getProvider("local")).thenReturn(provider);
        var generator = new LlmAiFieldGenerator(factory);
        MetaContext.setCurrentTenantId(7L);
        try {
            for (Double temperature : new Double[]{0.0, null}) {
                var request = AiGenerationRequest.builder().operation("generate")
                        .prompt("Propose one projection").temperature(temperature).maxTokens(80).build();
                assertThat(generator.generate(request).isSuccess()).isFalse();
            }
            var sent = ArgumentCaptor.forClass(LlmChatRequest.class);
            verify(provider, times(2)).chat(sent.capture(), isNull(), isNull());
            assertThat(sent.getAllValues()).extracting(LlmChatRequest::getTemperature)
                    .containsExactly(0.0, null);
        } finally {
            MetaContext.clear();
        }
    }
}
