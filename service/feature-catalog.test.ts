import { expect, test } from "bun:test";
import { featureCatalog } from "./feature-catalog.ts";
import type { Hub } from "./hub.ts";

test("service catalog routes the versioned request through only the selected trusted link", async () => {
  const calls: any[] = [];
  const hub = { call: async (method: string, params: any) => {
    calls.push({ method, params });
    const payload = JSON.parse(params.argv.at(-1));
    return { code: 0, stderr: "", stdout: Buffer.from(JSON.stringify({
      version: 1, owner: payload.owner, space: payload.space,
      capabilities: { catalog: 1, featureTemplatePresent: true, approvalHelperPresent: false, remoteLaunch: false }
    })).toString("base64") };
  }} as unknown as Hub;
  const catalog = featureCatalog(hub);
  expect(await catalog.call({ machine: "alpha>beta", owner: "core-beta", space: "alpha>beta/sp1" }, "capabilities"))
    .toMatchObject({ catalog: 1, remoteLaunch: false });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ method: "machine.exec", params: { on: "alpha" } });
  expect(calls[0].params.argv.slice(0, 4)).toEqual(["hc", "exec", "--on", "beta"]);
  expect(JSON.parse(calls[0].params.argv.at(-1))).toEqual({
    version: 1, owner: "core-beta", space: "sp1", op: "capabilities"
  });
});
