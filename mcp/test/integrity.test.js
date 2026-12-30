import {it,expect} from "vitest";
import {makeDb} from "../../worker/test/d1shim.js";
import {READ_TOOLS} from "../src/tools.js";
import {sha256hex} from "../src/http.js";
import {token} from "../src/oauth.js";
it("환율 없는 달러 현금과 소수 원화",async()=>{
 const DB=makeDb();
 DB.raw.exec("insert or replace into cash values ('USD',1,'x'),('KRW',0.4,'x')");
 const portfolio=()=>READ_TOOLS.find(t=>t.name==="get_portfolio").run({DB});
 expect((await portfolio()).total.total_krw).toBeNull();
 DB.raw.exec("insert into prices(security_id,date,close) select id,'2027-01-04',1200.4 from securities where ysym='KRW=X'");
 expect((await portfolio()).total.total_krw).toBe(1201);
});
import {s256} from "../src/http.js";
it.each(["refresh_token","authorization_code"])("동시 교환 %s",async grant_type=>{
 const DB=makeDb();
 const future=new Date(Date.now()+60000).toISOString();
 const hash=await sha256hex("dummy");
 DB.raw.prepare("insert into mcp_tokens values(?,'test','refresh',?,'x',null,null)").run(hash,future);
 DB.raw.prepare("insert into mcp_auth_codes values(?,'test','dummy',?,null,?,null,'x')").run(hash,await s256("sample"),future);
 const original=DB.prepare;
 let release;
 const gate=new Promise(resolve=>{release=resolve});
 let reads=0;
 DB.prepare=sql=>{
   const stmt=original(sql);
   if(!sql.startsWith("SELECT *"))return stmt;
   return {bind:(...args)=>({first:async()=>{
     const r=await stmt.bind(...args).first();
     if(++reads===2)release();
     await gate;
     return r;
   }})};
 };
 const send=()=>token({headers:new Headers(),formData:async()=>new URLSearchParams({grant_type,client_id:"test",refresh_token:"dummy",code:"dummy",code_verifier:"sample"})},{DB});
 expect((await Promise.all([send(),send()])).map(x=>x.status).sort()).toEqual([200,400]);
});
it("적자와 자본잠식 배수 및 누락 매출",async()=>{
 const DB=makeDb();
 DB.raw.exec("insert into securities(name,ticker,ysym,market,currency,created_at,updated_at) values('시험','ZZQ','ZZQ','US','USD','x','x');insert into prices(security_id,date,close) values(5,'2027-01-04',100)");
 for(const date of ["2026-03-31","2026-06-30","2026-09-30","2026-12-31"])
 DB.raw.prepare("insert into financials(security_id,period_type,period_end,eps,bps,currency,source,fetched_at) values(5,'Q',?,-2,-1,'USD','test','x')").run(date);
 const r=await READ_TOOLS.find(t=>t.name==="get_company_view").run({DB},{ticker:"ZZQ"});
 expect([r.valuation.per_ttm,r.valuation.pbr,r.ttm.revenue]).toEqual([null,null,null]);
});
