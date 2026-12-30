import {it,expect,vi,afterEach} from "vitest";
import {mount,flushSync,unmount} from "svelte";
import {api,settings} from "./api.js";
import {data,refreshQuotes,loadViews,loadDrafts} from "./data.svelte.js";
import {cashParts,holdingFromPosition} from "./calc/portfolio.js";
import AssetSummary from "../components/AssetSummary.svelte";
import SecuritySearch from "../components/SecuritySearch.svelte";
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();localStorage.clear()});
const response=body=>({ok:true,status:200,json:async()=>body});
it("빈 성공 본문은 저장 실패",async()=>{
 await expect(api("/test",{method:"POST",fetchImpl:async()=>response(null)})).rejects.toThrow();
});
it("토큰 교체 중 이전 응답 무시",async()=>{
 settings.token="first";
 await expect(api("/test",{fetchImpl:async()=>{settings.token="second";return response({ok:true})}})).rejects.toThrow();
});
it("과거 응답이 최신 시세와 환율을 덮지 않음",async()=>{
 const old=Promise.withResolvers();
 const quotes=price=>response({quotes:{ZZ:{price}},fx:{USDKRW:price},at:"2027-01-04"});
 vi.stubGlobal("fetch",vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(quotes(2)));
 const first=refreshQuotes(["ZZ"]);
 await refreshQuotes(["ZZ"]);
 old.resolve(quotes(1));await first;
 expect([data.quotes.ZZ.price,data.fx]).toEqual([2,2]);
});
it("나중 요청이 못 받은 종목과 환율은 먼저 보낸 요청의 값으로 채움",async()=>{
 data.quotes={};data.fx=null;
 const old=Promise.withResolvers();
 vi.stubGlobal("fetch",vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(response({quotes:{ZZA:{price:2}},fx:{USDKRW:null},at:"x"})));
 const first=refreshQuotes(["ZZA","ZZB"]);
 await refreshQuotes(["ZZA","ZZB"]);
 old.resolve(response({quotes:{ZZA:{price:1},ZZB:{price:5}},fx:{USDKRW:1300},at:"x"}));await first;
 expect([data.quotes.ZZA.price,data.quotes.ZZB?.price,data.fx]).toEqual([2,5,1300]);
});
it("시세는 있는데 환율이 없으면 원화 평단이어도 합계를 비움",()=>{
 const h=holdingFromPosition({security_id:1,security:{name:"시험",ticker:"ZZ",currency:"USD"},qty:2,avg_price:10000,avg_ccy:"KRW"},{price:12,currency:"USD"},null);
 expect(h.missingFx).toBe(true);
});
it("의견과 초안 실패 표시",async()=>{
 vi.stubGlobal("fetch",async()=>{throw Error()});
 await loadViews();await loadDrafts();
 expect.soft(data.viewsError).toBeTruthy();
 expect(data.draftsError).toBeTruthy();
});
it("환율 없는 현금과 소수 원화",()=>{
 expect.soft(cashParts([{currency:"USD",amount:1}],null).total).toBeNull();
 expect(cashParts([{currency:"KRW",amount:0.4}],1).total).toBe(0.4);
});
it.each([["KRW",null,"100원"],["USD",null,"—"]])("시세 없는 %s 보유",async(currency,fx,shown)=>{
 const h=holdingFromPosition({security_id:1,security:{name:"시험",ticker:"ZZ",currency},qty:1,avg_price:100,avg_ccy:currency},null,fx);
 const target=document.createElement("div");
 const app=mount(AssetSummary,{target,props:{holdings:[h],cash:cashParts([],null)}});
 flushSync();
 expect(target.querySelector(".total").textContent).toContain(shown);
 expect(target.textContent.includes("1종목은 평단으로")).toBe(currency==="KRW");
 await unmount(app);
});
it("이번에 못 받은 시세와 환율은 앞의 값을 둔다",async()=>{
 data.quotes={ZZ:{price:2}};data.fx=1300;
 vi.stubGlobal("fetch",async()=>response({quotes:{},fx:{USDKRW:null},at:"x"}));
 await refreshQuotes(["ZZ"]);
 expect([data.quotes.ZZ.price,data.fx]).toEqual([2,1300]);
});
it("뒤늦은 자동완성 응답 무시",async()=>{
 vi.useFakeTimers();
 const old=Promise.withResolvers();
 vi.stubGlobal("fetch",vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(response({results:[{symbol:"BBB",name:"새결과"}]})));
 const target=document.createElement("div");
 const app=mount(SecuritySearch,{target});
 const input=target.querySelector("input");
 for(const name of ["AA","BB"]){
   input.value=name;input.dispatchEvent(new Event("input",{bubbles:true}));flushSync();
   await vi.advanceTimersByTimeAsync(310);
 }
 old.resolve(response({results:[{symbol:"AAA",name:"옛결과"}]}));
 await vi.advanceTimersByTimeAsync(1);flushSync();
 expect(target.textContent).toContain("새결과");
 await unmount(app);
});
import AddSheet from "../components/AddSheet.svelte";
import {ui} from "./ui.svelte.js";
it("다른 종목의 늦은 가격 무시",async()=>{
 const old=Promise.withResolvers();
 const quote=(ysym,price)=>response({quotes:{[ysym]:{price,currency:"KRW"}}});
 vi.stubGlobal("fetch",vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(quote("BBB",22)));
 const target=document.createElement("div");
 HTMLDialogElement.prototype.showModal=function(){this.open=true};
 HTMLDialogElement.prototype.close=function(){this.open=false};
 const app=mount(AddSheet,{target});
 for(const ysym of ["AAA","BBB"]){ui.add={prefill:{ysym}};flushSync()}
 await new Promise(r=>setTimeout(r,0));
 old.resolve(quote("AAA",11));
 await new Promise(r=>setTimeout(r,0));flushSync();
 const prices=[...target.querySelectorAll("input")].map(i=>i.value);
 await unmount(app);ui.add=null;
 expect(prices).toContain("22");
});
import ViewForm from "../components/ViewForm.svelte";
import Security from "../routes/Security.svelte";
const security={id:7,name:"시험",ticker:"ZZ",ysym:"ZZ",market:"US",currency:"USD",band_default:"pbr",asset_class:"equity"};
function prepareForm(){
 settings.token="dummy";
 HTMLDialogElement.prototype.showModal=function(){this.open=true};
 HTMLDialogElement.prototype.close=function(){this.open=false};
 data.loaded=true;
 data.positions=[{security_id:7,security,qty:0.01,avg_ccy:"USD",avg_price:2.1234,updated_at:"2026-12-30"}];
 data.quotes={ZZ:{price:3,currency:"USD"}};
 data.fx=null;
 vi.stubGlobal("fetch",async()=>response({ok:true,security,financials:[],estimates:[],rows:[],views:[],calls:[],notes:[],events:[],scenarios:[]}));
}
it("평단 입력은 원래 통화 유지",async()=>{
 prepareForm();
 const target=document.createElement("div");
 const app=mount(Security,{target,props:{id:7}});
 flushSync();await new Promise(r=>setTimeout(r,10));flushSync();
 const inputs=[...target.querySelectorAll("input")].map(i=>i.value);
 await unmount(app);
 expect(inputs).toContain("2.1234");
});
it("의견을 편집할 때 수동 목표와 기존 배수 기준 유지",async()=>{
 prepareForm();
 const target=document.createElement("div");
 ui.viewForm={edit:{security_id:7,name:"시험",price_at:1,rating:"매수",target_price:123,horizon_months:12,valuation:{metric:"per",value:10,multiple:10}}};
 const app=mount(ViewForm,{target});
 flushSync();await new Promise(r=>setTimeout(r,10));flushSync();
 const inputs=[...target.querySelectorAll("input")].map(i=>i.value);
 const eps=target.querySelector('[aria-label="EPS"]');
 await unmount(app);ui.viewForm=null;
 expect.soft(inputs).toContain("123");
 expect(eps).toBeTruthy();
});
import NotesBlock from "../components/NotesBlock.svelte";
import MyViews from "../components/MyViews.svelte";
import TechCalls from "../components/TechCalls.svelte";
it.each([NotesBlock,MyViews,TechCalls])("목록 요청 실패를 명시",async Component=>{
 vi.stubGlobal("fetch",async()=>{throw Error("offline")});
 const target=document.createElement("div");
 const app=mount(Component,{target,props:{id:7,fmt:String}});
 await new Promise(r=>setTimeout(r,0));flushSync();
 const message=target.textContent;
 await unmount(app);
 expect(message).toContain("불러오지 못했어요");
});
import TechSheet from "../components/TechSheet.svelte";
it("이전 종목의 판정 오류가 새 판정을 덮지 않음", async () => {
 prepareForm();
 const old = Promise.withResolvers();
 vi.stubGlobal("fetch",vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(response({ok:false,error:"새 종목 시세 부족"})));
 const target=document.createElement("div");
 const app=mount(TechSheet,{target});
 for(const securityId of [7,8]){ui.tech={securityId};flushSync()}
 await new Promise(r=>setTimeout(r,0));
 old.resolve(response({ok:false,error:"이전 종목 오류"}));
 await new Promise(r=>setTimeout(r,0));flushSync();
 const content=target.textContent;
 await unmount(app);ui.tech=null;
 expect(content).toContain("새 종목 시세 부족");
});
