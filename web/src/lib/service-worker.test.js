// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

it("같은 URL의 새 정적 파일 우선, 연결 실패 시 캐시", async () => {
  const handlers = {};
  let offline = false;
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), {
    URL,
    self: { location: { origin:"https://app.test" }, addEventListener: (name, fn) => {handlers[name]=fn} },
    caches: { match: async () => new Response("old"), open: async () => ({put: async () => {}}) },
    fetch: async () => {
      if (offline) throw Error("offline");
      return new Response("new");
    },
  });
  const load = async () => {
    let result;
    handlers.fetch({request:new Request("https://app.test/icon.svg"),respondWith:r=>{result=r}});
    return (await result).text();
  };
  expect(await load()).toBe("new");
  offline = true;
  expect(await load()).toBe("old");
});
