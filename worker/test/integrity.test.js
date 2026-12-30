import {it,expect} from "vitest";
import {makeDb} from "./d1shim.js";
import {applyDraft} from "../src/routes/drafts.js";
import {parseFred} from "../src/sources/fred.js";
import {parseEcos} from "../src/sources/ecos.js";
import {meter} from "../src/lib/budget.js";
const req = {json:async()=>({})};
function draft(kind,payload) {
  const DB=makeDb();
  DB.raw.prepare("INSERT INTO import_drafts(id,kind,source,proposed_at,payload) VALUES(1,?,'test','2026-12-30',?)").run(kind,JSON.stringify(payload));
  return {DB,apply:()=>applyDraft(req,{DB},{},{id:1})};
}
it("동시 승인 한 번만 반영",async()=>{
  const {DB,apply}=draft("note",{title:"시험 메모",body:"본문"});
  const r=await Promise.allSettled([apply(),apply()]);
  expect(r.filter(x=>x.status==="fulfilled")).toHaveLength(1);
  expect(DB.raw.prepare("select count(*) n from notes").get().n).toBe(1);
});
const row={name:"시험",ticker:"ZZTEST",ysym:"ZZTEST",market:"US",currency:"USD",qty:0.5,avg_price:0};
it("현금 실패 시 종목과 보유도 취소",async()=>{
  const {DB,apply}=draft("portfolio",{rows:[row],cash:[{currency:"USD",amount:-1}]});
  await expect(apply()).rejects.toThrow();
  expect(DB.raw.prepare("select * from securities where ysym='ZZTEST'").get()).toBeUndefined();
});
it("100행 병합도 50문장 이내",async()=>{
  const {DB,apply}=draft("portfolio",{rows:Array.from({length:100},(_,i)=>({...row,ysym:"ZZ"+i,ticker:"ZZ"+i})),cash:[{currency:"USD",amount:0}]});
  const m=meter({DB});
  try {expect((await (await apply()).json()).changes).toHaveLength(100);expect(m.d1).toBeLessThanOrEqual(50)} finally {m.restore()}
});
it("거시 결측과 실제 0 구분",()=>{
  const values=[null," ",0,"0","-1.2"];
  expect(parseFred({observations:values.map(value=>({date:"2027-01-01",value}))}).map(x=>x.value)).toEqual([0,0,-1.2]);
  expect(parseEcos({StatisticSearch:{row:values.map(DATA_VALUE=>({TIME:"20270101",DATA_VALUE}))}}).map(x=>x.value)).toEqual([0,0,-1.2]);
});
import {parseQuoteRow,parseYahooSummary,parseChart} from "../src/sources/yahoo.js";
import {upsertBarsStmt} from "../src/lib/prices.js";
import {upsertEstimatesStmt} from "../src/lib/fundamentals.js";
import {parseDartStatement} from "../src/sources/dart.js";
import {quarterlyFromFacts} from "../src/sources/sec.js";
import {evaluateViews} from "../src/lib/view-evaluation.js";
import {perAt} from "../src/lib/valuation.js";
import {patchView} from "../src/routes/views.js";
import {patchNote} from "../src/routes/notes.js";
it("야후 0원과 빈 시각 제외",()=>{
 expect.soft(parseQuoteRow({regularMarketPrice:0})).toBeNull();
 expect(parseChart({chart:{result:[{timestamp:[null,1798761600],indicators:{quote:[{close:[9,10]}]}}]}})).toHaveLength(1);
});
it("야후 결산연도 누락과 6월 결산 구분",()=>{
 const trend=[null,"2027-06-30"].map(endDate=>({endDate,period:"0y",earningsEstimate:{avg:{raw:-2}}}));
 expect(parseYahooSummary({quoteSummary:{result:[{earningsTrend:{trend}}]}},"2027-01-02").estimates.map(x=>x.fiscal_year)).toEqual([2027]);
});
it("부분 갱신에서 거래량과 추정치 유지",async()=>{
 const env={DB:makeDb()};
 for(const v of [20,null]){
  await upsertBarsStmt(env,[{security_id:1,date:"2027-01-04",open:10,low:10,high:10,close:10,volume:v}]).run();
  await upsertEstimatesStmt(env,1,[{as_of:"2027-01-04",source:"yahoo",fiscal_year:2027,eps:v,revenue:30}]).run();
 }
 expect.soft(env.DB.raw.prepare("select volume from prices").get().volume).toBe(20);
 expect(env.DB.raw.prepare("select eps from estimates").get().eps).toBe(20);
});
it("DART 누적액을 단일 분기로 쓰지 않음",()=>{
 const parse=thstrm_amount=>parseDartStatement({status:"000",list:[{account_id:"ifrs-full_Revenue",thstrm_amount,thstrm_add_amount:"100"}]},2026,{type:"Q",month:9,day:30});
 expect(parse("0").revenue).toBe(0);
 expect(parse(null)).toBeNull();
});
it("SEC 53주 9월 결산 가중평균 주식 수",()=>{
 const f=(start,end,val)=>({start,end,val});
 const facts=[f("2025-09-28","2025-12-27",1e6),f("2025-12-28","2026-03-28",1e6),f("2026-03-29","2026-06-27",1e6),f("2025-09-28","2026-10-03",67e6/53)];
 expect(quarterlyFromFacts(facts,{average:true}).get("2026-09-30")).toBeCloseTo(2e6);
});
function viewDb() {
 const DB=makeDb();
 DB.raw.exec("INSERT INTO views (security_id,created_at,rating,rating_score,target_price,target_ccy,horizon_months,price_at,upside_pct) VALUES (1,'2026-12-04T09:00:00+09:00','매수',3,120,'KRW',1,100,.2);INSERT INTO prices(security_id,date,close,high) VALUES(1,'2026-12-30',105,110)");
 return {DB};
}
it("미국 마감 시 한국의 새 거래일을 미리 평가하지 않음",async()=>{
 const env=viewDb();
 expect(await evaluateViews(env,new Date("2027-01-03T22:00Z"))).toBe(0);
});
it("만기 성적은 목표가와 기간을 고쳐도 그대로 둠",async()=>{
 const env=viewDb(), grade=()=>env.DB.raw.prepare("select evaluated_at,hit,hit_date,price_at_horizon,actual_return,target_return,abs_error from views").get();
 await evaluateViews(env,new Date("2027-01-05T22:00Z"));
 const before=grade();
 expect(before.evaluated_at).toBeTruthy();
 await patchView({json:async()=>({target_price:110,horizon_months:24})},env,{},{id:1});
 await evaluateViews(env,new Date("2027-01-06T22:00Z"));
 expect(grade()).toEqual(before);
});
it("만기 전에 목표가나 기간을 고치면 조기 적중을 다시 봄",async()=>{
 for(const change of [{target_price:130},{horizon_months:2}]){
  const env=viewDb();
  env.DB.raw.exec("UPDATE views SET hit=1, hit_date='2026-12-10'");
  await patchView({json:async()=>change},env,{},{id:1});
  expect(env.DB.raw.prepare("select hit,hit_date from views").get()).toMatchObject({hit:null,hit_date:null});
 }
});
it("평가하는 사이 고친 의견에는 옛 성적을 쓰지 않음",async()=>{
 const env=viewDb(), prepare=env.DB.prepare.bind(env.DB);
 let edited=false;
 env.DB.prepare=sql=>{
  if(!edited && sql.startsWith("WITH due")){ edited=true; env.DB.raw.exec("UPDATE views SET target_price=9999, horizon_months=24"); }
  return prepare(sql);
 };
 await evaluateViews(env,new Date("2027-01-05T22:00Z"));
 expect(edited).toBe(true);
 expect(env.DB.raw.prepare("select evaluated_at,hit from views").get()).toMatchObject({evaluated_at:null,hit:null});
});
it("분할 뒤 옛 단위로 연 폼은 저장하지 않음",async()=>{
 const env=viewDb(), {price_at}=env.DB.raw.prepare("select price_at from views").get();
 env.DB.raw.exec("UPDATE views SET price_at=price_at/2, target_price=target_price/2");
 const save=expected_price_at=>patchView({json:async()=>({thesis:"새 글",expected_price_at})},env,{},{id:1});
 await expect(save(price_at)).rejects.toMatchObject({status:409});
 await save(price_at/2);
});
it.each(["views","notes"])("두 기기의 편집 충돌 %s",async table=>{
 const env=viewDb();
 env.DB.raw.exec("INSERT INTO notes(created_at,title) VALUES('2026-12-30','시험')");
 const save=()=> (table==="views"?patchView:patchNote)({json:async()=>({title:"새글",thesis:"새글",expected_edited_at:null})},env,{},{id:1});
 await save();
 await expect(save()).rejects.toMatchObject({status:409});
});
it("최신 분기 EPS 누락 시 과거 PER 재사용 금지",async()=>{
 const env=viewDb();
 for(const date of ["2025-12-31","2026-03-31","2026-06-30","2026-09-30","2026-12-31"])
 env.DB.raw.prepare("insert into financials(security_id,period_type,period_end,eps,currency,source,fetched_at) select id,'Q',?,?,currency,'test','x' from securities where id=1").run(date,date==="2026-12-31"?null:1);
 expect(await perAt(env,1,10,"2027-01-01")).toBeNull();
});
import {putPosition} from "../src/routes/portfolio.js";
import {putCash} from "../src/routes/securities.js";
it("수량 수정 중 기록 실패는 원상 복원",async()=>{
 const env=viewDb();
 env.DB.raw.exec("CREATE TRIGGER broken BEFORE INSERT ON position_changes BEGIN SELECT raise(abort,'test');END");
 await expect(putPosition({json:async()=>({qty:1,avg_price:0})},env,{},{id:1})).rejects.toThrow();
 expect(env.DB.raw.prepare("select * from positions").get()).toBeUndefined();
});
it("현금과 수량의 오래된 수정 차단",async()=>{
 const env=viewDb();
 const request={json:async()=>({qty:1,avg_price:0,amount:"0",expected_updated_at:null})};
 const pos=()=>putPosition(request,env,{},{id:1});
 const cash=()=>putCash(request,env,{},{currency:"USD"});
 await pos();await cash();
 await expect.soft(pos()).rejects.toMatchObject({status:409});
 await expect(cash()).rejects.toMatchObject({status:409});
});
it("현금과 평단의 빈 값은 0이 아님",async()=>{
 const env=viewDb();
 const request={json:async()=>({qty:1,avg_price:null,amount:" "})};
 await expect.soft(putPosition(request,env,{},{id:1})).rejects.toMatchObject({status:400});
 await expect(putCash(request,env,{},{currency:"USD"})).rejects.toMatchObject({status:400});
});
