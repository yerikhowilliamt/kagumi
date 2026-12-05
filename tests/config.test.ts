import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import playwrightConfig from "../playwright.config";

// TD-001: config values that lint, typecheck, build and the e2e run would not miss if they changed.
describe("required config values (TD-001)", () => {
  const { compilerOptions } = JSON.parse(readFileSync(join(import.meta.dirname, "../tsconfig.json"), "utf8"));

  it("tsconfig.json is strict", () => {
    expect(compilerOptions.strict).toBe(true);
  });

  it("tsconfig.json maps @/* to ./src/*", () => {
    expect(compilerOptions.paths["@/*"]).toEqual(["./src/*"]);
  });

  it("Vitest runs in the node environment", () => {
    expect(typeof window).toBe("undefined");
  });

  it("Playwright has a project 360 px wide", () => {
    expect(playwrightConfig.projects?.map((project) => project.use?.viewport?.width)).toContain(360);
  });

  it("Playwright assertions wait at least the app's own budget for a server result (M5.7)", () => {
    // maxWait 10 s to start a transaction (TD-007) + Prisma's default 5 s transaction timeout.
    expect(playwrightConfig.expect?.timeout).toBeGreaterThanOrEqual(15_000);
  });

  it("Playwright runs at most two workers (M5.8: four at once made the app's requests slow on the network)", () => {
    expect(playwrightConfig.workers).toBeTypeOf("number");
    expect(playwrightConfig.workers).toBeGreaterThanOrEqual(1);
    expect(playwrightConfig.workers).toBeLessThanOrEqual(2);
  });
});
