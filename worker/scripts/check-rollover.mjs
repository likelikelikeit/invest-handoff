// 오프라인에서 UTC 날짜별로 5분 틱을 재생한다.
import assert from "node:assert/strict";
import { planTick } from "../src/cron/tick.js";
import { shouldRunDartSync } from "./lib-dart-schedule.mjs";
import { makeDb } from "../test/d1shim.js";
const done = {};
let slot;
for (let day=Date.parse("2026-12-30");day<=Date.parse("2027-01-08");day+=86400000) {
  const counts = {KR:0,US:0,FX:0,rotate:0,kr:0,us:0,misc:0,dart:0};
  for (let i=0;i<288;i++) {
    const now=new Date(day+i*300000);
    const plan=planTick(now,done);
    for (const key of plan.quotes) counts[key]++;
    if (plan.rotate) counts.rotate++;
    for (const [key,run] of Object.entries({kr:plan.closeKr,us:plan.closeUs,misc:plan.misc})) {
      if (run) { counts[key]++; done[key]=plan.date; }
    }
    const dart=shouldRunDartSync(slot,now);
    if(dart.run){slot=dart.slot;counts.dart++}
  }
  const date=new Date(day).toISOString().slice(0,10);
  console.log(date,JSON.stringify(counts));
  const weekday=Number(new Date(day).getUTCDay()%6!==0);
  assert.equal(counts.kr,weekday);
  assert.equal(counts.us,weekday);
  assert.equal(counts.misc,1);
  assert.equal(counts.rotate+counts.KR+counts.US,288);
}
console.table(makeDb().raw.prepare("SELECT title,count(*) n,min(date) first,max(date) last FROM events WHERE kind='macro' AND date LIKE '2027-%' GROUP BY title").all());
