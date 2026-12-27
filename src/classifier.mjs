/**
 * Automatic READ_ONLY vs GATED_WRITE endpoint classifier and risk scorer.
 * Zero external runtime dependencies (Node 20+ ESM).
 */

const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const CRITICAL_KEYWORDS = [
  "delete",
  "destroy",
  "purge",
  "void",
  "bank",
  "payout",
  "wire",
  "transfer",
  "refund",
  "secret",
  "credential",
  "token",
  "key",
  "role",
  "permission",
  "admin",
];

const HIGH_KEYWORDS = [
  "approve",
  "reject",
  "pay",
  "charge",
  "billing",
  "invoice",
  "webhook",
  "bulk",
  "import",
  "export",
  "publish",
  "deploy",
  "cancel",
];

/**
 * Classify a single normalized OpenAPI endpoint.
 * @param {Record<string, unknown>} endpoint
 * @param {{ readonlyDefault?: boolean }} [options]
 */
export function classifyEndpoint(endpoint, options = {}) {
  const readonlyDefault = Boolean(options.readonlyDefault);
  const method = String(endpoint.method ?? "GET").toUpperCase();
  const path = String(endpoint.path ?? "").toLowerCase();
  const opId = String(endpoint.operationId ?? "").toLowerCase();
  const desc = String(endpoint.description ?? "").toLowerCase();
  const haystack = `${path} ${opId} ${desc}`;

  const isReadOnly = READ_ONLY_METHODS.has(method);
  const classification = isReadOnly ? "READ_ONLY" : "GATED_WRITE";

  const matchedCritical = CRITICAL_KEYWORDS.filter((kw) => haystack.includes(kw));
  const matchedHigh = HIGH_KEYWORDS.filter((kw) => haystack.includes(kw));

  let riskLevel = "LOW";
  const riskReasons = [];

  if (isReadOnly) {
    if (matchedCritical.some((kw) => ["secret", "credential", "token", "key", "bank"].includes(kw))) {
      riskLevel = "MEDIUM";
      riskReasons.push(`Read endpoint accesses sensitive fields (${matchedCritical.join(", ")})`);
    } else {
      riskLevel = "LOW";
      riskReasons.push("Safe idempotent read operation");
    }
  } else if (method === "DELETE") {
    riskLevel = "CRITICAL";
    riskReasons.push("Destructive HTTP DELETE operation");
    if (matchedCritical.length > 0) {
      riskReasons.push(`Touches sensitive resource (${matchedCritical.join(", ")})`);
    }
  } else if (matchedCritical.length > 0) {
    riskLevel = "CRITICAL";
    riskReasons.push(`Mutating ${method} touches critical resource (${matchedCritical.join(", ")})`);
  } else if (matchedHigh.length > 0 || method === "PUT" || method === "PATCH") {
    riskLevel = "HIGH";
    riskReasons.push(
      matchedHigh.length > 0
        ? `Mutating ${method} performs high-impact action (${matchedHigh.join(", ")})`
        : `Mutating ${method} modifies existing state`
    );
  } else {
    riskLevel = "MEDIUM";
    riskReasons.push(`Mutating ${method} creates or triggers state changes`);
  }

  const requiresApproval = !isReadOnly && readonlyDefault;
  const inputSchema = structuredClone(
    /** @type {Record<string, unknown>} */ (endpoint.inputSchema)
  );
  const properties = /** @type {Record<string, unknown>} */ (inputSchema.properties ?? {});
  const required = Array.isArray(inputSchema.required) ? [...inputSchema.required] : [];

  if (requiresApproval) {
    properties._confirm_write = {
      type: "boolean",
      description:
        "GUARDRAIL: Explicit write confirmation required because this MCP server was compiled with --readonly-default. Must be true AND MCP_FORGE_ALLOW_WRITES=1 must be set.",
    };
    if (!required.includes("_confirm_write")) {
      required.push("_confirm_write");
    }
    inputSchema.properties = properties;
    inputSchema.required = required;
  }

  const guardrailTag = isReadOnly
    ? "[READ_ONLY]"
    : requiresApproval
    ? `[GATED_WRITE | ${riskLevel} RISK | APPROVAL REQUIRED]`
    : `[GATED_WRITE | ${riskLevel} RISK]`;

  return {
    ...endpoint,
    classification,
    riskLevel,
    riskReasons,
    requiresApproval,
    toolDescription: `${guardrailTag} ${endpoint.description}`,
    inputSchema,
  };
}

/**
 * Classify every endpoint in a parsed OpenAPI spec.
 * @param {{ endpoints: Array<Record<string, unknown>> }} parsedSpec
 * @param {{ readonlyDefault?: boolean, excludeWrites?: boolean }} [options]
 */
export function classifySpec(parsedSpec, options = {}) {
  const readonlyDefault = Boolean(options.readonlyDefault);
  const excludeWrites = Boolean(options.excludeWrites);

  const allClassified = parsedSpec.endpoints.map((ep) =>
    classifyEndpoint(ep, { readonlyDefault })
  );

  const included = excludeWrites
    ? allClassified.filter((ep) => ep.classification === "READ_ONLY")
    : allClassified;

  const excludedCount = allClassified.length - included.length;

  const byRisk = { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
  let readOnly = 0;
  let gatedWrite = 0;

  for (const ep of included) {
    if (ep.classification === "READ_ONLY") readOnly++;
    else gatedWrite++;
    byRisk[ep.riskLevel] = (byRisk[ep.riskLevel] ?? 0) + 1;
  }

  return {
    endpoints: included,
    summary: {
      total: included.length,
      excludedWrites: excludedCount,
      readOnly,
      gatedWrite,
      readonlyDefault,
      byRisk,
    },
  };
}
