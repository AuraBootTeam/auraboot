package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class RoleTableTest {
    private static List<String> project(String... rows) {
        var out=new ArrayList<String>();
        RoleTable.visual(8,Arrays.stream(rows).map(s->List.of(s.split(";",-1))).toList(),out);
        return out;
    }

    @Test void rolesCanMoveAndHolesNeverShiftValues() {
        var tables=project("Unit;Parameter;8RX77;Symbol;8RX78","V;Rated input voltage;32;Vin;57",
                "A;Output current;;Io;5","Hz;Frequency;180;f;200");
        assertThat(tables).containsExactlyInAnyOrder(
                "# Specification: 8RX77\tPDF p.8\n额定输入电压\t32V\n频率\t180Hz",
                "# Specification: 8RX78\tPDF p.8\n额定输入电压\t57V\n输出电流\t5A\n频率\t200Hz");
        assertThat(SpecificationTable.subjects("8RX77的频率")).containsExactly("8RX77");
        assertThat(new KnowledgeScope("8RX78的额定输入电压").searchText("8RX78的额定输入电压")).contains("voltage","input");
    }

    @Test void pointAndUnitAreNeverInterchangeable() {
        var rows=project("Model;Parameter;Value;Unit;Condition","AZ-90;Pressure;22;kPa;30℃",
                "AZ-90;Pressure;40;kPa;80℃","AZ-90;Pressure(V);111;kPa;20℃",
                "AZ-90;Pressure;71V;kPa;15℃","AZ-90;Pressure;45;kPa;except dry");
        assertThat(rows).containsExactly("# Specification: AZ-90\tPDF p.8\n压力\t22kPa(@30℃)\n压力\t40kPa(@80℃)");
    }

    @Test void duplicateAmbiguousAndScopedColumnsFailClosed() {
        assertThat(project("Parameter;Unit;Unit;AL-52","Mass;g;kg;21","Length;m;mm;3")).isEmpty();
        assertThat(project("Parameter;Unit;AL-52","Mass;g;21","Mass;g;25","Length;m;3")).isEmpty();
        assertThat(project("Parameter;Unit;AL-52","Mass;g;21","Length;m;3","@scope plant;g;2")).isEmpty();
        assertThat(EngineeringLexicon.field("Non-operating input voltage")).isEqualTo("Non-operating input voltage");
    }

    @Test void repeatedStatisticsHaveDifferentRoles() {
        var rows=project("Subject;Parameter;Unit;Min;Typ;Max","DR-88;Length;m;2;3;4","DR-89;Length;m;3;4;5");
        assertThat(rows).isEmpty();
        assertThat(project("Model;Parameter;Unit;Min;Typ;Max","DR-88;Length;m;2;3;4","DR-89;Length;m;3;4;5"))
                .contains("# Specification: DR-88\tPDF p.8\n最小长度\t2m\n典型长度\t3m\n最大长度\t4m");
    }

    @Test void acceptsOnlyOneToOneClaimBindings() {
        String q="7ZX42的额定电压和最大电流分别是多少？";
        var docs=List.of("# Specification: 7ZX42\tPDF p.8\n额定电压\t16V\n最大电流\t12µA");
        String direct="匹配到以下原文，请核对适用条件。\n\n\1407ZX42 · PDF p.8 · 额定电压 16V\140\n\1407ZX42 · PDF p.8 · 最大电流 12µA\140";
        assertThat(KnowledgeFactGuard.preferModel(q,"7ZX42的电流最大为12μA，额定电压为16V。",direct,docs)).isTrue();
        for(String bad:List.of("7ZX42的电流最大为16μA，额定电压为12V。","7ZX42的电流最大为12mA，额定电压为16V。",
                "7ZX42的电流最大为12μA，7ZX43的额定电压为16V。","7ZX42的电流最大为12μA，电流最大为12μA。"))
            assertThat(KnowledgeFactGuard.preferModel(q,bad,direct,docs)).isFalse();
    }

    @Test void stackedModelSuffixesKeepTheOperatingMode() {
        var tables=project(";KM-23;KM-45;KM-56","Ratings(ECO);BX.3;BX.3;BX.3",
                "Speed(rpm);230;340;590","Temperature(℃);19;26;38");
        assertThat(tables).hasSize(3).contains("# Specification: KM-45BX.3\tPDF p.8\n速度\t340rpm(@ECO)\n温度\t26℃(@ECO)");
    }

    @Test void conflictingParenthesisCannotReplaceDeclaredUnit() {
        var rows=new ArrayList<List<CoordinateTable.Box>>();
        for(String line:List.of("QG-92","参数;最小;典型;最大;单位","速率(SR);5;10;15;Hz","电压(V);2;4;6;V")) {
            var row=new ArrayList<CoordinateTable.Box>();
            for(String s:line.split(";")) {
                int x=row.size()*60;
                row.add(new CoordinateTable.Box(x,x+20,rows.size()*10,s));
            }
            rows.add(row);
        }
        var out=new ArrayList<String>();
        CoordinateTable.project(1,rows,out);
        assertThat(out).containsExactly("# Specification: QG-92\tPDF p.1\n最小电压\t2V\n典型电压\t4V\n最大电压\t6V");
    }
}
