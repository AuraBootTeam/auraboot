package com.auraboot.framework.aurabot.service;

import com.auraboot.framework.rag.service.EvidenceRecovery;
import java.text.Normalizer;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.regex.Pattern;

/** Conservative extractive contract for tool-free KB turns. Never infer equivalence by unit conversion. */
public final class KnowledgeFactGuard {
    // A standalone integer part also detects decimals and grouped numbers.
    // Require verification for unusually long runs even when surrounded by letters.
    private static final Pattern NUMBER = Pattern.compile(
            "(?<![A-Za-z0-9])[-+−]?[0-9]{1,32}(?![a-zA-Z0-9])|[0-9]{33}"
            + "|[0-9](?:kg|mg|mm|cm|ml|MPa|kPa|rpm|°C|Hz|kW|ms|g|m|h|s)\\b"
            + "|[零〇一二三四五六七八九十百千万两半](?:个|工作日|小时|分钟|秒|天|日|周|月|年|件|次|套|包|箱|批|米|克|公斤|度|人|倍|成)|百分之");
    private static final Pattern POLICY = Pattern.compile(
            "不要|不建议|不得|不许|不准|禁止|严禁|不可|不能|无需|不必|不应|不用|不允许|不可以|无须|未获|未通过|"
            + "允许|可以|必须|应当|需要|须|许可|获准|准许|可(?:以|在|从|直接|正常|执行|使用|出|入|放|发|计|转)|"
            + "不须|能否|是否|能不能|可否|禁止|无权|不准|不得|不需|不得不|吗$|吗？|吗\\?|"
            + "(?i:\\b(?:not|no|never|must|mustn't|may|shall|cannot|can't|allowed|prohibited|forbidden|required|permitted)\\b)");
    private static final Pattern QUANTITY = Pattern.compile("多少|多久|多长|多重|多高|几[个件次台天小时分钟包套米克箱]|上限|下限|阈值|公差|周期|时限|间隔|频率|温度|速度|压力值|扭矩");
    private static final String UNITS = "个工作日|工作日|自然日|个小时|小时|分钟|毫秒|个月|毫米|厘米|千克|公斤|毫升|"
            + "千米|微米|摄氏度|升|米|克|秒|日|天|周|月|年|件|次|套|包|箱|批|个|人|倍|度|台|吨|"
            + "毫安|毫伏|兆赫兹|欧姆|mA|mV|MHz|kHz|Ω|Ω|μF|µF|V|A|mil|N·m|MPa|kPa|Pa|rpm|kg|mg|mm|cm|ml|kW|Hz|ms|°C|℃|%|％|g|m|h|s";
    private static final Pattern REQUESTED = Pattern.compile("(?:多少|几)\\s*(" + UNITS + ")");
    private static final Pattern MEASURE = Pattern.compile(
            "(?<![A-Za-z0-9])(?:[<>≤≥±]=?\\s{0,128})?[+−-]?(?:[0-9]{1,32}+(?:[.,][0-9]{1,32}+){0,12}+|[零〇一二三四五六七八九十百千万两半]{1,32})"
                    + "\\s{0,128}(" + UNITS + ")");
    private static final Pattern NEGATIVE = Pattern.compile(
            "不要|不建议|不得|禁止|不准|不许|不应|不能|不可以|不可|不允许|严禁|不必|无需|未获|无须|不需|无权|"
                    + "(?i:\\b(?:not|no|never|cannot|can't|mustn't|prohibited|forbidden)\\b)");

    enum Verdict { FREE_TEXT, EXACT_SOURCE, EQUIVALENT, UNSUPPORTED_MEASURE, POLARITY_CHANGE, UNVERIFIED_CONTEXT }

    static String unit(String name) {
        return switch (name) {
            case "个小时" -> "小时";
            case "毫米" -> "mm";
            case "厘米" -> "cm";
            case "千克", "公斤" -> "kg";
            case "毫升" -> "ml";
            case "毫秒" -> "ms";
            case "摄氏度", "℃" -> "°C";
            case "％" -> "%";
            case "毫安" -> "mA";
            case "毫伏" -> "mV";
            case "兆赫兹" -> "MHz";
            case "欧姆", "Ω" -> "Ω";
            case "µF" -> "μF";
            default -> name;
        };
    }

    /** No implicit conversions. A question expressed in another unit needs explicit clarification. */
    public static boolean unitMismatch(String question, String source) {
        var requested = REQUESTED.matcher(question);
        var observed = MEASURE.matcher(source);
        Set<String> units = observed.results().map(m -> unit(m.group(1))).collect(Collectors.toSet());
        return requested.results().anyMatch(m -> !units.isEmpty() && !units.contains(unit(m.group(1))));
    }

    public static boolean singleRequestedMeasure(String question, String source) {
        var requested = REQUESTED.matcher(question);
        var observed = MEASURE.matcher(source);
        return requested.find() && observed.find() && unit(requested.group(1)).equals(unit(observed.group(1)))
                && !requested.find() && !observed.find();
    }

    private static Set<String> quantities(String text) {
        return MEASURE.matcher(text).results().map(m -> m.group().replace(" ", "")).collect(Collectors.toSet());
    }

    private static final Pattern OPERATING_POINT = Pattern.compile(
            "(?<![a-zA-Z0-9_.])([+-]?\\d{1,12}(?:[.]\\d{1,9})?)\\s*(" + UNITS + ")\\s*(?:模式|档位?|工况|条件下|时|下)");

    static boolean wrongOperatingPoint(String question, String answer) {
        var expected = OPERATING_POINT.matcher(question);
        while (expected.find()) {
            var stated = OPERATING_POINT.matcher(answer);
            while (stated.find()) {
                if (unit(expected.group(2)).equals(unit(stated.group(2)))
                        && new java.math.BigDecimal(expected.group(1)).compareTo(new java.math.BigDecimal(stated.group(1)))!=0)
                    return true;
            }
        }
        return false;
    }

    private KnowledgeFactGuard() {}

    public static boolean quantitative(String text) {
        return QUANTITY.matcher(text).find();
    }

    public static boolean sensitive(String text) {
        return quantitative(text) || POLICY.matcher(text).find() || NUMBER.matcher(normalize(text)).find()
                || MEASURE.matcher(text).find();
    }

    private static String normalize(String text) {
        return Normalizer.normalize(text, Normalizer.Form.NFC).strip();
    }

    static Verdict check(String question, String answer, List<String> evidence) {
        if (answer == null || answer.isBlank()) return Verdict.UNVERIFIED_CONTEXT;
        if (wrongOperatingPoint(question,answer)) return Verdict.UNSUPPORTED_MEASURE;
        if (OperationalRisk.requiresSource(question,answer) && !OperationalRisk.supported(question,answer,evidence)
                && !StatementEquivalence.supported(answer,evidence)) return Verdict.UNVERIFIED_CONTEXT;
        if (!sensitive(answer) && !sensitive(question) && evidence.stream().noneMatch(s -> NEGATIVE.matcher(s).find())) {
            return Verdict.FREE_TEXT;
        }
        // Exact source matching keeps conditions and exceptions intact. A bag of matching
        // quantities cannot prove which object, operation or threshold they describe.
        if (evidence.stream().anyMatch(source -> normalize(source).equals(normalize(answer))
                && !unitMismatch(question, source))) return Verdict.EXACT_SOURCE;
        if (!unitMismatch(question, answer) && StatementEquivalence.supported(answer, evidence)) {
            return Verdict.EQUIVALENT;
        }
        Set<String> claimed = quantities(answer);
        if (unitMismatch(question, answer) || (!claimed.isEmpty()
                && evidence.stream().noneMatch(s -> quantities(s).containsAll(claimed)))) {
            return Verdict.UNSUPPORTED_MEASURE;
        }
        boolean denied = NEGATIVE.matcher(answer).find();
        if (!evidence.isEmpty() && evidence.stream().noneMatch(s -> NEGATIVE.matcher(s).find() == denied)) {
            return Verdict.POLARITY_CHANGE;
        }
        return Verdict.UNVERIFIED_CONTEXT;
    }

    public static boolean containsFact(String text, String expected) {
        return text.contains(expected) || StatementEquivalence.contains(text, expected);
    }

    public static boolean supportedCandidate(String question, String answer, String source) {
        if (answer == null || answer.isBlank()) return false;
        return switch (check(question, answer, List.of(source))) {
            case EXACT_SOURCE, EQUIVALENT -> true;
            case FREE_TEXT -> source.contains(answer.strip()) || StatementEquivalence.supported(answer, List.of(source));
            default -> false;
        };
    }

    public record Delivery(String text, String route) {}

    private record Scalar(String model,String location,String axis,String field,String value,String condition,String source) {}
    private static final String QUANTITY_VALUE="[≤≥<>±+−-]?[0-9]+(?:[.][0-9]+)? *(?:[a-zA-ZμµΩ℃°%/]+(?: *[AD]C)?|小时|分钟|秒|片|个)?";
    private static final Pattern SCALAR=Pattern.compile(
            "`([A-Za-z0-9][A-Za-z0-9_.,/-]+(?: [A-Za-z0-9_./-]+){0,2}) · (PDF p[.]\\d+|Text) · (?:(CH[0-9]{1,3}) · )?"
            +"([a-zA-Z0-9/\\p{IsHan}]{2,32})[ \\t]+(("+QUANTITY_VALUE+"(?: *[~～—–×*] *"+QUANTITY_VALUE+")?)"
            +"(?:[（(] *@ *([^（）()]{1,36})[）)]| · ([\\p{IsHan}]{2,12}))?)`");

    private static String surface(String text) {
        return text.replaceAll("[ \\p{Zs}]","").replace("°C","℃").replace('−','-')
                .replace("<=","≤").replace(">=","≥").replaceAll("(?<=[0-9℃])至(?=[+−0-9-])","~").replace('～','~').replace('—','~').replace('–','~');
    }

    /** Build a whole-value predicate. Decimal padding and unit names do not change a quantity. */
    private static String quantityPattern(String text) {
        var m=Pattern.compile("([+±<>≤≥-]?[0-9]{1,12}(?:[.][0-9]{1,8})?)(mm|cm|m|kg|mV|mA|μA|µA|V|A|Hz|℃|MPa|kPa|W|N)").matcher(text);
        if (!m.matches()) return Pattern.quote(text);
        String alias=switch(m.group(2)) {
            case "m" -> "米"; case "cm" -> "厘米"; case "μA","µA" -> "微安";
            case "mm" -> "毫米"; case "kg" -> "千克"; case "mV" -> "毫伏"; case "mA" -> "毫安";
            case "V" -> "伏特"; case "A" -> "安培"; case "Hz" -> "赫兹"; case "℃" -> "摄氏度";
            case "MPa" -> "兆帕"; case "kPa" -> "千帕"; case "W" -> "瓦"; default -> "牛顿";
        };
        String n=m.group(1).replaceFirst("([.][0-9]{0,8}?)0{1,8}$","$1").replaceFirst("[.]$","");
        return Pattern.quote(n)+(n.contains(".")?"0{0,8}":"(?:[.]0{1,8})?")+"(?:"+Pattern.quote(m.group(2))+"|"+alias+")";
    }

    private static final java.util.Map<String,Integer> SCALE=java.util.Map.ofEntries(
            java.util.Map.entry("mV",-3),java.util.Map.entry("V",0),java.util.Map.entry("kV",3),
            java.util.Map.entry("mA",-3),java.util.Map.entry("A",0),java.util.Map.entry("mW",-3),
            java.util.Map.entry("W",0),java.util.Map.entry("kW",3),java.util.Map.entry("Hz",0),
            java.util.Map.entry("kHz",3),java.util.Map.entry("MHz",6),java.util.Map.entry("Pa",0),
            java.util.Map.entry("kPa",3),java.util.Map.entry("MPa",6),java.util.Map.entry("mm",-3),
            java.util.Map.entry("cm",-2),java.util.Map.entry("m",0));
    private static final Pattern EXACT=Pattern.compile("(-?[0-9]{1,12}(?:[.][0-9]{1,8})?)([a-zA-Z]{1,3})");

    /** Exact SI rescaling only for bound scalar claims without an explicit target unit. */
    private static String equivalentQuantity(String question,String source) {
        String literal=quantityPattern(source);
        if (source.matches("[0-9]+(?:[.][0-9]+)?[μµ]A"))
            literal="(?:"+literal+"|"+quantityPattern(source.replace('μ','µ').equals(source)
                    ? source.replace('µ','μ') : source.replace('μ','µ'))+")";
        var m=EXACT.matcher(source);
        if (!m.matches() || !SCALE.containsKey(m.group(2)) || REQUESTED.matcher(question).find()) return literal;
        String unit=m.group(2);
        String dimension=unit.replaceFirst("^[mkMc](?=.)","");
        var variants=new java.util.StringJoiner("|","(?:",")").add(literal);
        for (var target:SCALE.entrySet()) {
            String suffix=target.getKey();
            if (unit.equals(suffix) || !suffix.replaceFirst("^[mkMc](?=.)","").equals(dimension)) continue;
            var n=new java.math.BigDecimal(m.group(1)).scaleByPowerOfTen(SCALE.get(unit)-target.getValue());
            variants.add(quantityPattern(n.stripTrailingZeros().toPlainString()+suffix));
        }
        return variants.toString();
    }

    /** Align a printed space with a hyphen before a numeric suffix. Never remove a separator. */
    private static String spelledModel(String model,String question) {
        if (question.contains(model)) return model;
        if (model.matches("[A-Za-z]{2,24}-[0-9]{1,8}")) {
            String spaced=model.replace('-',' ');
            if (question.contains(spaced)) return spaced;
        }
        return "";
    }

    private static List<Scalar> scalars(String question,String direct) {
        if (question==null || direct==null || !direct.startsWith("匹配到以下原文") || direct.length()>700) return List.of();
        String[] rows=direct.substring(direct.indexOf('\n')+1).strip().split("\\n");
        if (rows.length>4) return List.of();
        var facts=new java.util.ArrayList<Scalar>();
        String rest=surface(question);
        for (String row:rows) {
            var m=SCALAR.matcher(row);
            if (!m.matches()) return List.of();
            if (!Pattern.compile("[A-Za-z]").matcher(m.group(1)).find()) return List.of();
            String model=spelledModel(m.group(1),question);
            if (model.isEmpty()) return List.of();
            String axis=m.group(3)==null ? "" : m.group(3);
            String condition=m.group(7)!=null ? m.group(7) : m.group(8);
            condition=condition==null ? "" : surface(condition);
            if (!condition.isEmpty()) {
                String phrase="在"+condition+"下";
                if (!surface(question).contains(phrase)) return List.of();
                rest=rest.replace(phrase,"");
            }
            if (!question.contains(axis)) return List.of();
            rest=rest.replace(surface(model),"").replace(axis,"");
            var fact=new Scalar(m.group(1),m.group(2),axis,m.group(4),surface(m.group(6)),condition,m.group(5).replace(" ",""));
            if (facts.stream().anyMatch(f->f.model.equals(fact.model) && f.axis.equals(axis)
                    && f.field.equals(fact.field))) return List.of();
            facts.add(fact);
        }
        for (var fact:facts) {
            String field=fact.field;
            if (!question.contains(field)) {
                // A shared directional modifier may scope coordinated fields on one channel.
                if (fact.axis.isEmpty() || !field.matches("(输入|输出).{2,}")) return List.of();
                String direction=field.substring(0,2);
                if (facts.stream().noneMatch(f->f.model.equals(fact.model) && f.axis.equals(fact.axis)
                        && f.field.startsWith(direction) && question.contains(f.field))) return List.of();
                field=field.substring(2);
                if (!question.contains(field)) return List.of();
            }
            rest=rest.replace(field,"");
        }
        if (!rest.replaceAll("参数表里的|参数表中|分别|是多少|多少|是什么|有几个|[的和与及、，,？?]","").isEmpty()) return List.of();
        return facts;
    }

    static final String QUOTE_PREFIX="匹配到以下原文，请核对适用条件。\n\n`";

    // Only compare complete single-record quotations. Never flatten a sheet or a multi-hop chain.
    private static String proseQuote(String question,String direct) {
        if (question==null || question.isBlank() || direct==null || direct.length()>540
                || !direct.startsWith(QUOTE_PREFIX) || !direct.endsWith("`")
                || direct.length()<=QUOTE_PREFIX.length()+1) return "";
        String body=direct.substring(QUOTE_PREFIX.length(),direct.length()-1);
        if (body.isBlank() || body.matches("(?s).*[\\p{Cntrl}`·].*") || body.startsWith("#")
                || body.startsWith("@") || unitMismatch(question,body)) return "";
        return body;
    }

    private static boolean completeQuote(String question,String answer,String body,List<String> evidence) {
        if (body.isEmpty() || evidence.size()!=1) return false;
        String source=evidence.getFirst();
        if (source.startsWith("@scope ") && source.contains("\n")) source=source.substring(source.indexOf('\n')+1);
        if (!body.equals(source.strip()) || answer.contains("`")) return false;
        // Scoped records always require the entire statement, including every qualification.
        String key=StatementEquivalence.canonical(body);
        return key.length()>=4 && (key.equals(StatementEquivalence.canonical(answer))
                || !evidence.getFirst().startsWith("@scope ") && BoundRecord.supported(question,answer,body));
    }

    static boolean canCompare(String question,String direct,List<String> evidence) {
        if (!scalars(question,direct).isEmpty() || SheetClaim.bind(question,direct,evidence)!=null) return true;
        String body=proseQuote(question,direct);
        return evidence!=null && evidence.size()==1 && evidence.getFirst()!=null && completeQuote(question,body,body,evidence);
    }

    /** Preserve order-independent complete claims. Never discard a condition, sign or duplicate a field. */
    public static boolean preferModel(String question,String answer,String direct,List<String> evidence) {
        if (answer==null || answer.length()>500 || evidence==null || evidence.isEmpty()) return false;
        if (question==null || OperationalRisk.requiresSource(question,answer)
                && !OperationalRisk.supported(question,answer,evidence)) return false;
        var facts=scalars(question,direct);
        if (evidence.size()>8 || evidence.stream().anyMatch(s->s==null || s.length()>16000)) return false;
        if (facts.isEmpty()) {
            var cell=SheetClaim.bind(question,direct,evidence);
            return cell!=null ? cell.matches(answer) : completeQuote(question,answer,proseQuote(question,direct),evidence);
        }
        var remaining=new java.util.ArrayList<>(facts);
        Scalar first=facts.getFirst();
        boolean shared=!first.axis.isEmpty() && facts.stream().allMatch(f->
                f.model.equals(first.model) && f.axis.equals(first.axis));
        boolean sameSubject=facts.size()>1 && facts.stream().allMatch(f->f.model.equals(first.model)
                && f.axis.isEmpty() && f.condition.isEmpty());
        String body=surface(answer.strip());
        body=body.replaceFirst("^根据(?:提供的)?(?:知识库信息|资料|信息|原文|检索结果|检索到的信息|表格数据)[，,]","");
        if (!first.condition.isEmpty() && facts.size()==1)
            body=body.replaceFirst("^在"+Pattern.quote(first.condition)+"下[，,]","在"+java.util.regex.Matcher.quoteReplacement(first.condition)+"下");
        String[] claims=body.split("(?:[。；;，\\n]|(?<![0-9]),|,(?![0-9]))+");
        if (claims.length!=facts.size()) return false;
        for (String claim:claims) {
            Scalar bound=null;
            for (var fact:remaining) {
                if (unitMismatch(question,fact.value)) return false;
                String literal=Pattern.quote(surface(fact.model));
                String printed=spelledModel(fact.model,question);
                if (!printed.equals(fact.model)) {
                    if (evidence.stream().anyMatch(s->s.startsWith("# Specification: "+printed+"\t"))) return false;
                    String alias=Pattern.quote(printed).replace(" ","\\E +\\Q");
                    if (answer.matches("(?s).*"+alias+".*"))
                        literal="(?:"+literal+"|"+Pattern.quote(surface(printed))+")";
                }
                String prefix=literal+"的?"+Pattern.quote(fact.axis);
                if ((shared || sameSubject) && remaining.size()<facts.size()) prefix="(?:"+prefix+")?";
                if (shared && remaining.size()==facts.size()) prefix="(?:"+Pattern.quote(surface(fact.model))+"的?)?"+Pattern.quote(fact.axis)+"的?";
                if (facts.size()==1 && fact.axis.isEmpty()) prefix="(?:"+prefix+")?";
                if (!fact.condition.isEmpty())
                    prefix="(?:"+Pattern.quote(surface(fact.model))+"在"+Pattern.quote(fact.condition)+"下的?"
                            +"|在"+Pattern.quote(fact.condition)+"下"+Pattern.quote(surface(fact.model))+"的?)"+Pattern.quote(fact.axis);
                String field=Pattern.quote(fact.field);
                if (fact.field.matches("(?:最小|最大|最低|最高|典型).{2,}")) {
                    String qualifier=Pattern.quote(fact.field.substring(0,2));
                    String subject=Pattern.quote(fact.field.substring(2));
                    field="(?:"+field+"|"+subject+"的?"+qualifier+"值)";
                }
                String value=equivalentQuantity(question,fact.value);
                if (fact.value.matches("[1-9][0-9]{3,11}[a-zA-ZμµΩ%]+")) {
                    String grouped=fact.value.replaceAll("(?<=[0-9])(?=(?:[0-9]{3})+[a-zA-ZμµΩ%])",",");
                    value="(?:"+value+"|"+Pattern.quote(grouped)+")";
                }
                String predicate=field+"(?:的?数值)?(?:是|为|[:：])"+value;
                if (fact.field.matches(".{2,}(最大|最小|典型|最低|最高)值")) {
                    String base=Pattern.quote(fact.field.substring(0,fact.field.length()-3));
                    String modifier=Pattern.quote(fact.field.substring(fact.field.length()-3,fact.field.length()-1));
                    predicate="(?:"+predicate+"|"+modifier+base+"(?:是|为|[:：])"+value+")";
                }
                if (fact.field.matches("(?:最小|最大|最低|最高|典型).{2,}")) {
                    String base=Pattern.quote(fact.field.substring(2));
                    String modifier=Pattern.quote(fact.field.substring(0,2));
                    predicate="(?:"+predicate+"|"+base+"的?"+modifier+"(?:是|为|[:：])"+value+")";
                }
                if (fact.value.contains("~")) {
                    // Normalize connectors only inside an already bound two-endpoint claim.
                    String[] limits=fact.value.split("~",-1);
                    if (limits.length==2 && !limits[0].isEmpty() && !limits[1].isEmpty())
                        predicate=field+"(?:的?范围)?(?:是|为|[:：])"+quantityPattern(limits[0])
                                +"(?:~|至|到)"+quantityPattern(limits[1]);
                }
                if (fact.value.matches("[≤≥<>][0-9].+")) {
                    String boundWord=switch(fact.value.charAt(0)) {
                        case '<' -> "小于";
                        case '>' -> "大于";
                        case '≤' -> "(?:不大于|不超过)";
                        default -> "(?:不低于|不少于)";
                    };
                    predicate="(?:"+predicate+"|"+field+"(?:是|为)?"+boundWord+Pattern.quote(fact.value.substring(1))+")";
                }
                if (fact.value.matches("[0-9]{1,6}") && fact.field.matches(".*(?:通道|接口|端口|个数|数量|自由度)$"))
                    predicate="(?:"+predicate+"个?|"+field+"数量(?:是|为)"+value+"个?|(?:有|包含|具有)"+value+"个"+field+")";
                boolean matched=claim.matches(prefix+predicate+"[.]?");
                if (!matched && !fact.condition.isEmpty() && fact.axis.isEmpty()) {
                    // A trailing condition must be explicit and cover the whole predicate.
                    String point=Pattern.quote(fact.condition);
                    matched=claim.matches(literal+"的?"+predicate+"(?:（@?"+point+"）|[(]@?"+point+"[)])[.]?");
                }
                if (!matched) continue;
                boolean verified=evidence.stream().anyMatch(source -> source.lines().findFirst().orElse("")
                        .equals("# Specification: "+fact.model+"\t"+fact.location) && source.lines()
                        .anyMatch(s->s.replace(" ","").equals((fact.axis.isEmpty() ? "" : fact.axis+"·")+fact.field+"\t"+fact.source)));
                if (!verified || conflicts(fact,evidence)) return false;
                bound=fact;
                break;
            }
            if (bound==null) return false;
            remaining.remove(bound);
        }
        return remaining.isEmpty();
    }

    private static boolean conflicts(Scalar fact,List<String> evidence) {
        String label=(fact.axis.isEmpty() ? "" : fact.axis+"·")+fact.field;
        for (String block:evidence) {
            if (!block.startsWith("# Specification: "+fact.model+"\t")) continue;
            for (String row:block.lines().skip(1).toList()) {
                String[] parts=row.split("\t",-1);
                if (parts.length!=2 || !surface(parts[0]).equals(label)) continue;
                String value=surface(parts[1]);
                if (value.equals(surface(fact.source))) continue;
                int at=value.lastIndexOf("(@");
                if (!fact.condition.isEmpty() && at>0 && value.endsWith(")")
                        && !value.substring(at+2,value.length()-1).equals(fact.condition)) continue;
                return true;
            }
        }
        return false;
    }

    public static String verify(String question, String answer, List<String> evidence) {
        return deliver(question,answer,evidence).text();
    }

    public static Delivery deliver(String question, String answer, List<String> evidence) {
        if (OperationalRisk.requiresSource(question,answer) && !OperationalRisk.supported(question,answer,evidence))
            return new Delivery(decline(question),"blocked");
        return switch (check(question, answer, evidence)) {
            case FREE_TEXT, EXACT_SOURCE, EQUIVALENT -> new Delivery(answer,"model");
            default -> EvidenceRecovery.find(question,answer,evidence)
                    .map(text -> new Delivery(text,"recovered"))
                    .orElseGet(() -> new Delivery(decline(question),"blocked"));
        };
    }

    private static String decline(String question) {
        return question.codePoints().anyMatch(c -> Character.UnicodeScript.of(c) == Character.UnicodeScript.HAN)
                ? "暂未找到可逐字核验的依据，请核对原文中的数值、单位和适用条件。"
                : "No verifiable evidence was found. Check the source values, units and conditions.";
    }
}
