package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.service.QueryBuilderService.QueryType;
import com.auraboot.framework.meta.service.impl.QueryBuilderServiceImpl.QueryBuilderImpl;
import com.zaxxer.hikari.HikariDataSource;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import static org.assertj.core.api.Assertions.assertThat;

/** Real concurrent commits and repeatable-read list snapshots on a disposable Flyway database. */
@EnabledIfEnvironmentVariable(named="AURA_MIXED_DB",matches="aura_native_test_[a-z0-9_]+")
class MixedListPostgresTest {
    private static final int WRITERS=8, READERS=4, OPS=Integer.parseInt(System.getenv().getOrDefault("AURA_MIXED_OPS","24000"));
    private final int batch=Integer.parseInt(System.getenv().getOrDefault("AURA_MIXED_BATCH","1"));
    private final boolean saturated=System.getenv("AURA_MIXED_SATURATED")!=null;
    private final int dirtyEvery=Integer.parseInt(System.getenv().getOrDefault("AURA_MIXED_DIRTY_EVERY","0"));
    private final int moveEvery=Integer.parseInt(System.getenv().getOrDefault("AURA_MIXED_MOVE_EVERY","20"));
    private JdbcTemplate jdbc;
    private NamedParameterJdbcTemplate named;
    private TransactionTemplate read;
    private String table;
    private int size;
    private final StringBuilder evidence=new StringBuilder();
    private final LongAdder selects=new LongAdder(), counts=new LongAdder();

    private static String bind(String query) {
        return query.replace(",typeHandler=com.auraboot.framework.meta.typehandler.KeywordPatternHandler","")
                .replaceAll("#\\{params\\.(\\w+)\\}",":$1");
    }

    @SuppressWarnings("unchecked")
    private final DynamicDataMapper mapper=(DynamicDataMapper)Proxy.newProxyInstance(
            DynamicDataMapper.class.getClassLoader(),new Class<?>[]{DynamicDataMapper.class},(p,m,a)->{
                var sql=bind((String)a[0]);
                var args=(Map<String,Object>)a[1];
                if (m.getName().equals("countByQuery")) {
                    counts.increment();
                    return named.queryForObject(sql,args,Long.class);
                }
                if (!m.getName().equals("selectByQuery")) throw new AssertionError(m);
                selects.increment();
                return named.queryForList(sql,args);
            });

    private void sample(int start, boolean search, boolean check) {
        sample(start, search, check, false);
    }

    private void sample(int start, boolean search, boolean check, boolean exact) {
        read.executeWithoutResult(tx->{
            var q=new QueryBuilderImpl(table,QueryType.SELECT);
            q.addCondition("tenant_id","EQ",(long)size);
            if (search) {
                q.planKeywordForExecution();
                q.addKeywordCondition(List.of("name","code","status","description","priority","category"),"%draft%");
            }
            q.addOrderBy("updated_at","DESC").addOrderBy("pid","ASC").setLimit(50).setOffset(start);
            q.setSelectFields(List.of("pid","updated_at"));
            String reference=q.getSql();
            if (!exact) q.setLimit(51);
            var page=PhysicalListPage.fetch(mapper,exact ? q : null,q.getSql(),q.getParameterMap(),start,50,search?"draft":null);
            var result=exact ? PaginationResult.of(page.rows(),
                    page.total()==null?mapper.countByQuery(q.exactCountSql(),q.getParameterMap()):page.total(),start/50+1,50)
                    : PaginationResult.slice(page.rows(),start/50+1,50);
            if (result.getRecords().size()!=50 || result.isHasNext()!=(start+50<size)
                    || !Objects.equals(result.getTotal(),exact || start+50==size ? Long.valueOf(size) : null))
                throw new AssertionError("inconsistent total or page");
            if(check) {
                var truth=named.queryForList(bind(reference),q.getParameterMap());
                assertThat(result.getRecords()).isEqualTo(truth);
            }
        });
    }

    private void setup() {
        jdbc.execute("UPDATE "+table+" SET updated_at=timestamptz '2026-01-01'-pid::int*interval '1 second' "+
                "WHERE updated_at>timestamptz '2026-01-01'");
        jdbc.execute("VACUUM ANALYZE "+table);
        sample(size/2,false,true);
        sample(0,true,true);
        selects.reset();
        counts.reset();
    }

    private long[] pooled;
    private long[] steady;
    private final int ramp=OPS/10;
    private final List<Long> pageSeries=new ArrayList<>();
    private final List<Long> searchSeries=new ArrayList<>();
    private static long percentile(long[] sorted,int percent) {
        return sorted[(int)Math.ceil(sorted.length*percent/100.)-1]/1000;
    }
    private static long percentile(Collection<Long> series,int percent) {
        if (series.isEmpty()) return 0;
        var sorted=series.stream().mapToLong(i->i).sorted().toArray();
        return sorted[(int)Math.ceil(sorted.length*percent/100.)-1]/1000;
    }

    private void run(int round) throws Exception {
        setup();
        long prior=jdbc.queryForObject("SELECT sum(qty) FROM "+table,Long.class);
        long[] writes=new long[WRITERS*OPS];
        var pages=new ConcurrentLinkedQueue<Long>();
        var searches=new ConcurrentLinkedQueue<Long>();
        var start=new CyclicBarrier(WRITERS+READERS);
        var done=new CountDownLatch(WRITERS);
        var checked=new AtomicInteger();
        var stmts=new ArrayList<Future<?>>();
        try(var pool=Executors.newFixedThreadPool(WRITERS+READERS)) {
            for(int w=0;w<WRITERS;w++){
                int writer=w;
                String predicate=batch==1 ? "pid=?" :
                        "pid IN (SELECT (CAST(? AS int)+i)::text FROM generate_series(0,"+(batch-1)+") i)";
                stmts.add(pool.submit(()->{
                    try(Connection c=Objects.requireNonNull(jdbc.getDataSource()).getConnection();
                        var qty=c.prepareStatement("UPDATE "+table+" SET qty=qty+1 WHERE "+predicate);
                        var dirty=c.prepareStatement("UPDATE "+table+" SET qty=qty+1,description=qty::text,updated_at=clock_timestamp() WHERE "+predicate);
                        var move=c.prepareStatement("UPDATE "+table+" SET qty=qty+1,updated_at=clock_timestamp() WHERE "+predicate)){
                        if(!c.getAutoCommit()) throw new AssertionError("separate commits required");
                        start.await(30,TimeUnit.SECONDS);
                        for(int i=0;i<OPS;i++){
                            var statement=dirtyEvery>0 && i%dirtyEvery==0?dirty:i%moveEvery==0?move:qty;
                            // Disjoint keys across writers; orders move from across the full tenant.
                            statement.setString(1,String.valueOf(1+batch*(writer+WRITERS*((i*7919+round*31)%(size/(batch*WRITERS))))));
                            long t=System.nanoTime();
                            if (statement.executeUpdate()!=batch) throw new AssertionError("write");
                            writes[writer*OPS+i]=System.nanoTime()-t;
                        }
                    } finally { done.countDown(); }
                    return null;
                }));
            }
            for(int r=0;r<READERS;r++) {
                int reader=r;
                stmts.add(pool.submit(()->{
                    var random=new Random(73+reader);
                    start.await(30,TimeUnit.SECONDS);
                    int i=0;
                    do {
                        boolean search=reader==0;
                        int offset=search?0:4096+random.nextInt(size-4200);
                        boolean verify=!search && i++%100==1;
                        long t=System.nanoTime();
                        sample(offset,search,verify);
                        if (verify) checked.incrementAndGet();
                        else (search?searches:pages).add(System.nanoTime()-t);
                        if (!saturated) {
                            long gap=(search?350_000_000L:75_000_000L)-(System.nanoTime()-t);
                            if (gap>0) java.util.concurrent.locks.LockSupport.parkNanos(gap);
                        }
                    } while(done.getCount()>0);
                    return null;
                }));
            }
            for(var f:stmts) f.get(120,TimeUnit.SECONDS);
        }
        int executed=pages.size()+searches.size()+checked.get();
        assertThat(counts.sum()).isZero();
        assertThat(selects.sum()).isEqualTo(executed);
        assertThat(jdbc.queryForObject("SELECT sum(qty) FROM "+table,Long.class)).isEqualTo(prior+(long)WRITERS*OPS*batch);
        sample(size/2,false,true);
        System.arraycopy(writes,0,pooled,round*writes.length,writes.length);
        // Keep the full cohort as the acceptance metric. Also report the
        // final 90% per writer to expose activation and sustained costs.
        for(int w=0;w<WRITERS;w++)
            System.arraycopy(writes,w*OPS+ramp,steady,(round*WRITERS+w)*(OPS-ramp),OPS-ramp);
        Arrays.sort(writes);
        evidence.append(String.format(Locale.ROOT,
            "MIX n=%d round=%d writes=%d us50=%d us95=%d us99=%d pages=%d verified=%d search=%d countSql=%d pageSql=%d%n",
            size,round,writes.length,percentile(writes,50),percentile(writes,95),percentile(writes,99),
            pages.size(),checked.get(),searches.size(),0,executed));
        pageSeries.addAll(pages);
        searchSeries.addAll(searches);
    }

    private void baseline() {
        for (int offset : new int[]{0,size/2,size-50,-1}) for (boolean exact : new boolean[]{true,false}) {
            List<Long> samples=new ArrayList<>();
            sample(Math.max(0,offset),offset<0,true,exact);
            counts.reset();
            selects.reset();
            for(int i=0;i<20;i++) {
                long start=System.nanoTime();
                sample(Math.max(0,offset),offset<0,false,exact);
                samples.add(System.nanoTime()-start);
            }
            assertThat(counts.sum()).isEqualTo(exact ? 20 : 0);
            assertThat(selects.sum()).isEqualTo(20);
            evidence.append("READ n="+size+" exact="+exact+" countSql="+counts.sum()+" pageSql="+selects.sum()+" offset="+offset+" us50="+percentile(samples,50)
                    +" us95="+percentile(samples,95)+"\n");
        }
    }

    @Test void mixed() throws Exception {
        evidence.append("WORKLOAD writers="+WRITERS+" readers="+READERS+" moveEvery="+moveEvery
                +" batch="+batch+" dirtyEvery="+dirtyEvery+" saturated="+saturated+" ops="+OPS+"\n");
        if (batch<1 || batch>1000 || OPS<=0 || moveEvery<=0 || dirtyEvery<0) throw new IllegalArgumentException("Invalid workload");
        var env=System.getenv();
        var db=env.get("AURA_MIXED_DB");
        try(var source=new HikariDataSource()) {
            source.setJdbcUrl("jdbc:postgresql://127.0.0.1:"+env.get("PGPORT")+"/"+db);
            source.setUsername(env.get("PGUSER"));source.setPassword(env.get("PGPASSWORD"));
            source.setMaximumPoolSize(16);
            source.setConnectionInitSql("SET jit=off; SET max_parallel_workers_per_gather=0");
            jdbc=new JdbcTemplate(source);
            named=new NamedParameterJdbcTemplate(jdbc);
            read=new TransactionTemplate(new DataSourceTransactionManager(source));
            read.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
            read.setReadOnly(true);
            for(int n:List.of(100000,1000000)) {
                size=n;table="mt_mix"+n;
                jdbc.execute("CREATE TABLE "+table+" (tenant_id bigint NOT NULL,pid varchar(64) NOT NULL UNIQUE,updated_at timestamptz,"+
                        "name text,code text,status text,description text,category text,priority text,qty int) WITH(fillfactor=80)");
                jdbc.update("INSERT INTO ab_meta_model(id,pid,tenant_id,table_name,code,version,status,is_current) VALUES(?,?,?,?,?,1,'published',true)",
                        n,table,n,table,table.substring(3));
                jdbc.execute("INSERT INTO "+table+" SELECT "+n+"::bigint tenant_id,i::text pid,"+
                        "timestamptz '2026-01-01'-i*interval '1 second' updated_at,'part'||i AS name,'A'||i AS code,"+
                        "'draft'::text status,'desc'::text description,'cat'::text category,'low'::text priority,0 AS qty FROM generate_series(1,"+n+") i");
                jdbc.execute("CREATE INDEX ON "+table+"(tenant_id,updated_at DESC,pid ASC)");
                jdbc.execute("VACUUM ANALYZE "+table);
                baseline();
                pooled=new long[4*WRITERS*OPS];
                steady=new long[4*WRITERS*(OPS-ramp)];
                for(int round=0;round<4;round++) run(round);
                Arrays.sort(pooled);
                Arrays.sort(steady);
                evidence.append("POOLED n="+n+" writes="+pooled.length+" p95ns="+pooled[pooled.length*95/100-1]
                        +" page95us="+percentile(pageSeries,95)+" search95us="+percentile(searchSeries,95)
                        +" steady95ns="+steady[(int)Math.ceil(steady.length*0.95)-1]+"\n");
                pageSeries.clear();
                searchSeries.clear();
            }
            var directory=Files.createDirectories(Path.of("build/reports/native-list"));
            Files.writeString(directory.resolve(db+".log"),evidence);
        }
    }
}
