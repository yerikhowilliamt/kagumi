// Read-only network probe of guide §3 (M5 plan D6, D14): times ten one-statement transactions on the development
// branch and prints `ok` when the ones after the first (a new connection's start, ERR-003) all take under 200 ms.
// Run: `node scripts/probe-db.ts` before run 1 of a close or a check against production. Exit 1 on `slow`.
import { assertDevelopmentDatabase } from "../prisma/seed.ts";

try {
  process.loadEnvFile();
} catch {}
assertDevelopmentDatabase();
// Dynamic import: db.ts reads DATABASE_URL on load, so .env must be loaded and checked first.
const { db } = await import("../src/lib/db.ts");

const timings: number[] = [];
try {
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    await db.$transaction((tx) => tx.$queryRaw`SELECT 1`, { maxWait: 10_000 });
    timings.push(Math.round(performance.now() - start));
  }
} finally {
  await db.$disconnect();
}
const ok = timings.slice(1).every((ms) => ms < 200);
console.log(`${timings.map((ms) => `${ms} ms`).join(", ")}\n${ok ? "ok" : "slow"}`);
if (!ok) process.exitCode = 1;
