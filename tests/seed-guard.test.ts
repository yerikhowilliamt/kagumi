// TR-M0.3-02: the seed and tests/db refuse any DATABASE_URL that is not the named development branch.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { assertDevelopmentDatabase } from "../prisma/seed.ts";

const DEV = "ep-dev-1.example.test";
const url = (host: string) => `postgresql://u:p@${host}/db?sslmode=require`;

describe("assertDevelopmentDatabase", () => {
  it("accepts the pooled and the direct URL of the development host", () => {
    expect(() => assertDevelopmentDatabase({ DEV_DATABASE_HOST: DEV, DATABASE_URL: url("ep-dev-1-pooler.example.test") })).not.toThrow();
    expect(() => assertDevelopmentDatabase({ DEV_DATABASE_HOST: DEV, DATABASE_URL: url(DEV) })).not.toThrow();
  });

  it("refuses another host, a missing DEV_DATABASE_HOST and a missing DATABASE_URL", () => {
    expect(() => assertDevelopmentDatabase({ DEV_DATABASE_HOST: DEV, DATABASE_URL: url("ep-prod-1-pooler.example.test") })).toThrow(/refusing/);
    expect(() => assertDevelopmentDatabase({ DATABASE_URL: url(DEV) })).toThrow(/refusing/);
    expect(() => assertDevelopmentDatabase({ DEV_DATABASE_HOST: DEV })).toThrow(/refusing/);
  });

  // SEC-M5-08: an unparsable URL is refused like any other, and no part of it reaches the error or the output.
  const SECRET = "FAKESECRET";
  const unparsable = {
    "a password with an unencoded /": `postgresql://fakeuser:${SECRET}/x@${DEV}/db`,
    "a pasted psql snippet": `psql 'postgresql://fakeuser:${SECRET}@${DEV}/db?sslmode=require'`,
  };

  for (const [name, DATABASE_URL] of Object.entries(unparsable)) {
    it(`refuses ${name} without quoting it`, () => {
      let error: unknown;
      try {
        assertDevelopmentDatabase({ DEV_DATABASE_HOST: DEV, DATABASE_URL });
      } catch (e) {
        error = e;
      }
      expect(String(error)).toMatch(/refusing/);
      const printed = inspect(error);
      expect(printed).not.toContain(SECRET);
      expect(printed).not.toContain("fakeuser");
    });
  }

  it("scripts/probe-db.ts exits 1 on an unparsable URL and prints no part of it", () => {
    const cwd = mkdtempSync(join(tmpdir(), "kagumi-guard-")); // no .env here, so only the fake values below are set
    const run = spawnSync(process.execPath, [join(import.meta.dirname, "../scripts/probe-db.ts")], {
      cwd,
      env: { PATH: process.env.PATH, NODE_ENV: "test", DEV_DATABASE_HOST: DEV, DATABASE_URL: unparsable["a pasted psql snippet"] },
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/refusing/);
    expect(run.stdout + run.stderr).not.toContain(SECRET);
    expect(run.stdout + run.stderr).not.toContain("fakeuser");
  });
});
