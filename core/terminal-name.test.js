import { expect, test } from "bun:test";
import { boundedTerminalName } from "./terminal-name.js";
import { terminalName as machineAddName } from "./machine-add.js";

test("generated terminal names respect the core's 32 character bound without shortening valid names", () => {
  expect(boundedTerminalName("herdr-automations")).toBe("herdr-automations");
  expect(boundedTerminalName("a".repeat(32))).toBe("a".repeat(32));
  expect(boundedTerminalName("")).toMatch(/^[a-z0-9_-]{1,32}$/);
  const a = "same-prefix-".repeat(5) + "a";
  const b = "same-prefix-".repeat(5) + "b";
  const name = boundedTerminalName(a);
  expect(name).toMatch(/^[a-z0-9_-]{1,32}$/);
  expect(name).toBe(boundedTerminalName(a));
  expect(name).not.toBe(boundedTerminalName(b));
  expect(machineAddName(a)).not.toBe(machineAddName(b));
  expect(machineAddName("Me@Box.local")).toBe("add-me-box-local");
});
