import {it,expect,vi,afterEach} from "vitest";
import {makeDb} from "./d1shim.js";
import {runTick} from "../src/cron/tick.js";
import {meter} from "../src/lib/budget.js";
import {kindIrSchedule} from "../src/sources/kind.js";
import {parseDartStatement,parseDisclosureList} from "../src/sources/dart.js";
import {naverNumber,naverFundamentals} from "../src/sources/naver.js";
import {createEvent} from "../src/routes/calendar.js";
import {noteAsOf} from "../src/routes/notes.js";
import {evaluateViews} from "../src/lib/view-evaluation.js";
import {runMisc} from "../src/cron/misc.js";
afterEach(()=>vi.unstubAllGlobals());
it("KIND 오류 페이지와 빈 표 구분",async()=>{
 vi.stubGlobal("fetch",async()=>new Response("<html>error</html>"));
 await expect(kindIrSchedule("000000","2026-12-30","2027-01-01")).rejects.toThrow();
 vi.stubGlobal("fetch",async()=>new Response("<table><tr><td>조회된 내역이 없습니다</td></tr></table>"));
 expect(await kindIrSchedule("000000","2026-12-30","2027-01-01")).toEqual([]);
});
it("DART 자료 없음과 형식 오류 구분",()=>{
 expect(parseDartStatement({status:"013"})).toBeNull();
 expect(parseDisclosureList({status:"013"})).toEqual([]);
 expect.soft(()=>parseDartStatement({status:"000"})).toThrow();
 expect(()=>parseDisclosureList({status:"000"})).toThrow();
});
it("네이버 분기 실패에도 컨센서스 보존",async()=>{
 vi.stubGlobal("fetch",async url=>url.endsWith("quarter")?new Response("",{status:503}):Response.json({consensusInfo:{priceTargetMean:"100"}}));
 expect.soft(naverNumber(" ")).toBeNull();
 expect(naverNumber("0")).toBe(0);
 const r=await naverFundamentals("000000");
 expect(r.errors).toHaveLength(1);
 expect(r.estimates[0].target_price).toBe(100);
});
it("존재하지 않는 날짜와 시간",async()=>{
 const env={DB:makeDb()};
 const save=(date,time)=>createEvent({json:async()=>({date,time,title:"시험"})},env,{});
 expect((await save("2028-02-29","00:00")).status).toBe(200);
 await expect.soft(save("2027-02-29","00:00")).rejects.toMatchObject({status:400});
 await expect.soft(save("2027-01-01","24:61")).rejects.toMatchObject({status:400});
 expect(()=>noteAsOf("2026-02-30","2027-01-02")).toThrow();
});
it("겹친 계량기를 먼저 시작한 순서로 해제",()=>{
 const fetchBefore=globalThis.fetch;
 const env={DB:makeDb()};
 const first=meter(env),second=meter(env);
 first.restore();second.restore();
 expect(globalThis.fetch).toBe(fetchBefore);
});
it("빈 거시 응답 실패 기록",async()=>{
 const env={DB:makeDb(),FRED_API_KEY:"dummy",ECOS_API_KEY:"dummy"};
 vi.stubGlobal("fetch",async()=>Response.json({}));
 const r=await runMisc(env,new Date("2026-12-31T23:30Z"));
 expect(r.errors.length).toBeGreaterThan(0);
});
it("동시 틱은 마감을 한 번만 처리",async()=>{
 const env={DB:makeDb()};
 vi.stubGlobal("fetch",async()=>{throw Error("offline")});
 const now=new Date("2026-12-31T07:00Z");
 const r=await Promise.all([runTick(env,now),runTick(env,now)]);
 expect(r.flatMap(x=>x.ran).filter(x=>x==="close:kr")).toHaveLength(1);
});
it("100건 뒤 만기 의견도 평가",async()=>{
 const env={DB:makeDb()};
 const insert=env.DB.raw.prepare("INSERT INTO views(security_id,created_at,rating,rating_score,target_price,target_ccy,horizon_months,price_at,upside_pct) VALUES(1,'2026-12-04T09:00:00+09:00','매수',3,120,'KRW',?,100,.2)");
 for(let i=0;i<100;i++)insert.run(12);
 insert.run(1);
 env.DB.raw.exec("INSERT INTO prices(security_id,date,close,high) VALUES(1,'2027-01-04',105,110)");
 await evaluateViews(env,new Date("2027-01-04T22:00Z"));
 expect(env.DB.raw.prepare("select evaluated_at from views where id=101").get().evaluated_at).toBeTruthy();
});

import {runDaily} from "../src/cron/daily.js";
import {upsertFinancialsStmt} from "../src/lib/fundamentals.js";

it("스냅샷 실패에도 의견 평가와 오류 기록",async()=>{
 const env={DB:makeDb()};
 vi.stubGlobal("fetch",async()=>{throw Error("offline")});
 env.DB.raw.exec("INSERT INTO positions VALUES(1,1,100,'KRW','manual','2026-12-30');INSERT INTO prices(security_id,date,close) VALUES(1,'2027-01-04',105);INSERT INTO views (security_id,created_at,rating,rating_score,target_price,target_ccy,horizon_months,price_at,upside_pct) VALUES(1,'2026-12-04','매수',3,120,'KRW',1,100,.2);CREATE TRIGGER broken BEFORE INSERT ON position_snapshots BEGIN SELECT raise(abort,'test');END");
 const at=new Date("2027-01-04T22:00Z");
 // 나머지를 마친 뒤 실패로 끝나야 다음 틱이 마감을 다시 한다
 await expect(runDaily(env,"us",at)).rejects.toThrow("스냅샷");
 const report=JSON.parse(env.DB.raw.prepare("select value from meta where key='cron:us'").get().value);
 expect(report.views_evaluated).toBe(1);
 env.DB.raw.exec("DROP TRIGGER broken");
 expect((await runDaily(env,"us",at)).snapshots).toBe(1);
});
it("통화가 다른 부분 재무 갱신으로 정상 값 단위를 바꾸지 않음",async()=>{
 const env={DB:makeDb()};
 const row={period_end:"2026-12-31",period_type:"Q",source:"yahoo"};
 await upsertFinancialsStmt(env,1,[{...row,currency:"USD",source_currency:"USD",eps:1,revenue:200}],"2027-01-01").run();
 await upsertFinancialsStmt(env,1,[{...row,currency:null,source_currency:"EUR",revenue:300}],"2027-01-02").run();
 expect(env.DB.raw.prepare("select currency,revenue,eps from financials").get()).toMatchObject({currency:"USD",eps:1,revenue:200});
});
import {handleQuotes} from "../src/routes/market.js";
it("세션 갱신 뒤 종목별 시세도 외부 요청 한도 이내",async()=>{
 const env={DB:makeDb()};
 let calls=0, chunks=0;
 vi.stubGlobal("fetch",async url=>{
   calls++;
   if (url.includes("fc.yahoo")) return new Response(null,{headers:{"Set-Cookie":"A1=sample"}});
   if (url.includes("getcrumb")) return new Response("sample");
   if (url.includes("/v7/")) {
     if (++chunks % 2 === 1) return new Response(null,{status:401});
     return Response.json({quoteResponse:{result:[]}});
   }
   return new Response(null,{status:503});
 });
 const symbols=Array.from({length:200},(_,i)=>"ZZ"+i).join(",");
 await handleQuotes(new URL("https://app.test/quotes?symbols="+symbols),env,{});
 expect(calls).toBeLessThanOrEqual(50);
});
import {normalizeYahooFinancials,yahooFundamentals} from "../src/sources/yahoo.js";
it("통화가 다르면 환율을 1로 간주하지 않음",()=>{
 const rows=[{period_end:"2026-12-31",eps:10}];
 const currencies={sourceCurrency:"EUR",listingCurrency:"USD",adrRatio:1};
 expect.soft(normalizeYahooFinancials(rows,currencies)[0].currency).toBeNull();
 expect(normalizeYahooFinancials(rows,{...currencies,endRateForDate:()=>2,incomeRateForDate:()=>3})[0]).toMatchObject({currency:"USD",eps:30});
});
it("야후 재무 요청 실패에도 정상 목표가 보존",async()=>{
 const env={DB:makeDb()};
 env.DB.raw.prepare("INSERT INTO meta(key,value,updated_at) VALUES('yahoo:session',?,'2027-01-01')").run(JSON.stringify({crumb:"sample",cookie:"A1=sample",at:Date.now()}));
 vi.stubGlobal("fetch",async url=>url.includes("quoteSummary")
   ? Response.json({quoteSummary:{result:[{financialData:{targetMeanPrice:{raw:123}}}]}})
   : new Response(null,{status:503}));
 const result=await yahooFundamentals(env,"ZZTEST",new Date("2027-01-04"),{listingCurrency:"USD"});
 expect(result.estimates[0].target_price).toBe(123);
 expect(result.errors).toHaveLength(1);
});
import {impliedTarget} from "../src/lib/valuation.js";
it("EV 목표에서 순부채 결측과 0 구분",()=>{
 const assumptions={metric:"ev_ebitda",value:10,multiple:5,shares:10};
 expect(impliedTarget(assumptions)).toBeNull();
 expect(impliedTarget({...assumptions,net_debt:0})).toBe(5);
});
it("만기 직전 가격이 빠졌으면 오래된 종가로 확정하지 않음",async()=>{
 const env={DB:makeDb()};
 env.DB.raw.exec("INSERT INTO prices(security_id,date,close) VALUES(1,'2026-12-15',105);INSERT INTO views (security_id,created_at,rating,rating_score,target_price,target_ccy,horizon_months,price_at,upside_pct) VALUES(1,'2026-12-04','매수',3,120,'KRW',1,100,.2)");
 expect(await evaluateViews(env,new Date("2027-01-04T22:00Z"))).toBe(0);
 env.DB.raw.exec("INSERT INTO prices(security_id,date,close) VALUES(1,'2027-01-04',108)");
 expect(await evaluateViews(env,new Date("2027-01-05T22:00Z"))).toBe(1);
});
