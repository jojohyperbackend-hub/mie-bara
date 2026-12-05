import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: "v8",
      include: ["lib/discount.ts", "lib/queue.ts", "lib/orders.ts", "lib/idempotency.ts", "lib/proofFormat.ts", "lib/checkoutProof.ts", "lib/world/physics.ts"],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
