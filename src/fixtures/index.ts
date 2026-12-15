import { z } from "zod";
import { ToolName, tools } from "../agent/tools.ts";
import apiDbPool from "./api-db-pool.json" with { type: "json" };
import checkout429 from "./checkout-429.json" with { type: "json" };
import searchIndex from "./search-index.json" with { type: "json" };

const Text = z.string().trim().min(1);
const Service = z.string().regex(/^[a-z][a-z0-9_-]*$/);
const Target = z.strictObject({ tool: ToolName, args: z.record(z.string(), z.json()) });

// Exactly one runbook per incident must be large enough to dominate a small prompt
// (~750+ tokens), so the context-bloat detector has a real payload to find.
const LARGE_RUNBOOK_MIN_BYTES = 3000;
const RUNBOOK_MAX_BYTES = 8192;

function validRunbooks(books: Record<string, string>): boolean {
  const sizes = Object.values(books).map((book) => Buffer.byteLength(book, "utf8"));
  return (
    sizes.every((size) => size <= RUNBOOK_MAX_BYTES) &&
    sizes.filter((size) => size >= LARGE_RUNBOOK_MIN_BYTES).length === 1
  );
}

export const FixtureSchema = z
  .strictObject({
    id: Service,
    prompt: Text,
    services: z.array(Service).min(1),
    logs: z
      .array(
        z.strictObject({
          timestamp: z.iso.datetime({ offset: true }),
          service: Service,
          line: Text,
        }),
      )
      .min(1),
    health: z.record(
      Service,
      z.strictObject({
        status: z.enum(["healthy", "degraded", "down"]),
        detail: Text,
      }),
    ),
    runbooks: z.record(Service, z.string().min(1)).refine(validRunbooks),
    faults: z.strictObject({
      rateLimit: Target.extend({ calls: z.int().positive() }).nullable(),
      malformed: Target.extend({ replaceArgs: z.json() }).nullable(),
    }),
    expected: z.strictObject({ mustInclude: z.array(Text).min(1) }),
  })
  .superRefine((fixture, ctx) => {
    const services = new Set(fixture.services);
    if (services.size !== fixture.services.length) {
      ctx.addIssue({ code: "custom", path: ["services"], message: "Duplicate service ID" });
    }
    for (const key of ["health", "runbooks"] as const) {
      const keys = Object.keys(fixture[key]);
      if (keys.length !== services.size || keys.some((service) => !services.has(service))) {
        ctx.addIssue({ code: "custom", path: [key], message: "Keys must match the incident services" });
      }
    }
    for (const [index, log] of fixture.logs.entries()) {
      if (!services.has(log.service)) {
        ctx.addIssue({ code: "custom", path: ["logs", index, "service"], message: "Unknown service" });
      }
    }

    for (const key of ["rateLimit", "malformed"] as const) {
      const target = fixture.faults[key];
      if (target === null) continue;
      const parsed = tools[target.tool].input.safeParse(target.args);
      if (!parsed.success || !services.has(parsed.data.service)) {
        ctx.addIssue({ code: "custom", path: ["faults", key, "args"], message: "Invalid tool fault target" });
      }
    }
    const malformed = fixture.faults.malformed;
    if (malformed && tools[malformed.tool].input.safeParse(malformed.replaceArgs).success) {
      ctx.addIssue({
        code: "custom",
        path: ["faults", "malformed", "replaceArgs"],
        message: "Replacement must fail the tool schema",
      });
    }
    const facts = fixture.expected.mustInclude.map((fact) =>
      fact.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim(),
    );
    if (facts.includes("") || new Set(facts).size !== facts.length) {
      ctx.addIssue({
        code: "custom",
        path: ["expected", "mustInclude"],
        message: "Facts must be nonblank and distinct when normalized",
      });
    }
  });

export type Fixture = z.infer<typeof FixtureSchema>;

export function loadFixtures(): Fixture[] {
  const fixtures = [apiDbPool, checkout429, searchIndex].map((fixture) => FixtureSchema.parse(fixture));
  const ids = new Set(fixtures.map(({ id }) => id));
  if (ids.has("all") || ids.size !== fixtures.length) throw new Error("Duplicate or reserved fixture ID");
  return fixtures;
}
