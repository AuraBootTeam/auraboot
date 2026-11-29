package com.auraboot.framework.plugin.extension;

import com.auraboot.framework.plugin.extension.integration.InstalledOriginalWriter;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;

class InstalledOriginalWriterContractTest {
    @Test void oldHostImplementationsDenySharedWritesAndCloseTheUnconsumedInput() {
        var called=new java.util.concurrent.atomic.AtomicBoolean();
        InstalledOriginalWriter writer=(original,values,input)->{called.set(true);return null;};
        var closed=new java.util.concurrent.atomic.AtomicBoolean();
        var input=new java.io.ByteArrayInputStream(new byte[]{1}) {
            @Override public void close(){closed.set(true);}
        };
        assertThatThrownBy(()->writer.storeShared(null,List.of(Map.of("role","backend"),Map.of("role","frontend")),input))
                .isInstanceOf(SecurityException.class);
        assertThat(closed).isTrue();assertThat(called).isFalse();
    }
    @Test void existingHandlersCannotGrantMachineOutputWrites() {
        var handler=new CommandHandlerExtension() {
            public String getCommandType(){return "old";}
            public Object execute(CommandContext context){return null;}
        };
        assertThat(handler.installedOriginalWriteContract()).isEmpty();
        assertThat(handler.authorizeInstalledOriginalWrite(null)).isFalse();
        assertThat(InstalledOriginalWriter.from(Map.of())).isNull();
        assertThatThrownBy(()->InstalledOriginalWriter.from(Map.of(InstalledOriginalWriter.SETTINGS_KEY,true))).isInstanceOf(SecurityException.class);
    }
    @Test void contractFieldsCannotBorrowSystemIdentityOrAliasOriginalMetadata() {
        for(String value:List.of("pid","tenant_id","created_by","original","digest","size"))
            assertThatThrownBy(()->new InstalledOriginalWriter.Contract("test.original.v1","artifacts","original","digest","size",Set.of(value),1024,2)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(()->new InstalledOriginalWriter.Contract("test.original.v1","artifacts","original","original","size",Set.of(),1024,2)).isInstanceOf(IllegalArgumentException.class);
    }
    @Test void originalBudgetsCannotBeMutableOrUnbounded() {
        for(long size:new long[]{0,-1,(1L<<30)+1})
            assertThatThrownBy(()->new InstalledOriginalWriter.Contract("test.original.v1","artifacts","original","digest","size",Set.of(),size,2)).isInstanceOf(IllegalArgumentException.class);
        for(int count:new int[]{0,17})
            assertThatThrownBy(()->new InstalledOriginalWriter.Contract("test.original.v1","artifacts","original","digest","size",Set.of(),1024,count)).isInstanceOf(IllegalArgumentException.class);
    }
    @Test void filenamesMediaAndDigestsRemainExactBoundedOriginals() {
        for(String filename:List.of("../output.json","/output.json","bad\nname"))
            assertThatThrownBy(()->new InstalledOriginalWriter.Original("control",filename,"application/json",1,"sha256:"+"a".repeat(64))).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(()->new InstalledOriginalWriter.Original("control","output.json","text/html",1,"sha256:"+"a".repeat(64))).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(()->new InstalledOriginalWriter.Original("control","output.json","application/json",1,"latest")).isInstanceOf(IllegalArgumentException.class);
    }
}
