import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";

import {
  parseOpenApiFile,
  classifySpec,
  generateMcpServer,
} from "../src/index.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const ERP_SPEC = join(ROOT, "examples", "sample-erp-openapi.json");
const CRM_YAML = join(ROOT, "examples", "sample-crm-openapi.yaml");
const CLI_PATH = join(ROOT, "src", "cli.mjs");

function runStdioRpc(serverPath, requests, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        return reject(new Error(`Server exited ${code}: ${stderr}`));
      }
      const parsed = stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      resolve(parsed);
    });
    for (const req of requests) {
      child.stdin.write(JSON.stringify(req) + "\n");
    }
    child.stdin.end();
  });
}

test("parses OpenAPI 3.x JSON spec with $ref resolution across all 8 ERP endpoints", () => {
  const parsed = parseOpenApiFile(ERP_SPEC);
  assert.equal(parsed.title, "Acme Enterprise ERP & Invoice API");
  assert.equal(parsed.version, "2.1.0");
  assert.equal(parsed.baseUrl, "https://erp.acme-corp.internal");
  assert.equal(parsed.endpoints.length, 8);

  const createInv = parsed.endpoints.find((e) => e.toolName === "create_invoice");
  assert.ok(createInv);
  assert.equal(createInv.method, "POST");
  assert.equal(createInv.requestBodyRequired, true);
  assert.ok(createInv.inputSchema.properties.body.properties.vendorId);

  const getInv = parsed.endpoints.find((e) => e.toolName === "get_invoice");
  assert.ok(getInv);
  assert.equal(getInv.pathParams.length, 1);
  assert.equal(getInv.pathParams[0].name, "invoiceId");
});

test("parses OpenAPI 3.x YAML subset spec without external dependencies", () => {
  const parsed = parseOpenApiFile(CRM_YAML);
  assert.equal(parsed.title, "Mini CRM API");
  assert.equal(parsed.baseUrl, "https://crm.example.com");
  assert.equal(parsed.endpoints.length, 2);
  assert.deepEqual(
    parsed.endpoints.map((e) => e.toolName),
    ["list_contacts", "create_contact"]
  );
});

test("classifies READ_ONLY vs GATED_WRITE endpoints and computes accurate risk levels", () => {
  const parsed = parseOpenApiFile(ERP_SPEC);
  const classified = classifySpec(parsed, { readonlyDefault: true });

  assert.equal(classified.summary.total, 8);
  assert.equal(classified.summary.readOnly, 4);
  assert.equal(classified.summary.gatedWrite, 4);
  assert.equal(classified.summary.byRisk.LOW, 4);
  assert.equal(classified.summary.byRisk.HIGH, 2);
  assert.equal(classified.summary.byRisk.CRITICAL, 2);

  const delInv = classified.endpoints.find((e) => e.toolName === "delete_invoice");
  assert.equal(delInv.classification, "GATED_WRITE");
  assert.equal(delInv.riskLevel, "CRITICAL");
  assert.equal(delInv.requiresApproval, true);
  assert.ok(delInv.inputSchema.required.includes("_confirm_write"));

  const bankPatch = classified.endpoints.find((e) => e.toolName === "update_vendor_bank_details");
  assert.equal(bankPatch.riskLevel, "CRITICAL");

  const listInv = classified.endpoints.find((e) => e.toolName === "list_invoices");
  assert.equal(listInv.classification, "READ_ONLY");
  assert.equal(listInv.riskLevel, "LOW");
  assert.equal(listInv.requiresApproval, false);
});

test("supports --exclude-writes to emit a strictly read-only MCP server", () => {
  const parsed = parseOpenApiFile(ERP_SPEC);
  const classified = classifySpec(parsed, { readonlyDefault: true, excludeWrites: true });
  assert.equal(classified.summary.total, 4);
  assert.equal(classified.summary.gatedWrite, 0);
  assert.equal(classified.summary.excludedWrites, 4);
});

test("generates a runnable MCP server, lists all 8 tools over stdio, and enforces write guardrails", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "mcp-forge-test-"));
  try {
    const parsed = parseOpenApiFile(ERP_SPEC);
    const classified = classifySpec(parsed, { readonlyDefault: true });
    const { manifest, files } = generateMcpServer(parsed, classified, {
      outDir: tmpDir,
      rateLimitRpm: 30,
      maxRetries: 1,
    });

    assert.ok(existsSync(files.serverPath));
    assert.ok(existsSync(files.manifestPath));
    assert.ok(existsSync(files.testPath));
    assert.ok(existsSync(files.packagePath));
    assert.match(manifest.manifestSha256, /^[a-f0-9]{64}$/);

    // 1. Initialize + tools/list
    const initAndList = await runStdioRpc(files.serverPath, [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    ]);
    assert.equal(initAndList[0].result.serverInfo.name, "Acme Enterprise ERP & Invoice API");
    assert.equal(initAndList[1].result.tools.length, 8);

    // 2. READ_ONLY tool works in dry-run mode
    const readRes = await runStdioRpc(
      files.serverPath,
      [
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "get_invoice",
            arguments: { invoiceId: "INV-2026-0042" },
          },
        },
      ],
      { MCP_FORGE_DRY_RUN: "1" }
    );
    assert.equal(readRes[0].result.isError, false);
    const readPayload = JSON.parse(readRes[0].result.content[0].text);
    assert.equal(readPayload.request.url, "https://erp.acme-corp.internal/v1/invoices/INV-2026-0042");

    // 3. GATED_WRITE blocked when MCP_FORGE_ALLOW_WRITES is not set
    const blockedRes = await runStdioRpc(
      files.serverPath,
      [
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "delete_invoice",
            arguments: { invoiceId: "INV-2026-0042", _confirm_write: true },
          },
        },
      ],
      { MCP_FORGE_DRY_RUN: "1", MCP_FORGE_ALLOW_WRITES: "0" }
    );
    assert.equal(blockedRes[0].result.isError, true);
    assert.equal(JSON.parse(blockedRes[0].result.content[0].text).error, "GUARDRAIL_BLOCKED_WRITE");

    // 4. GATED_WRITE blocked when MCP_FORGE_ALLOW_WRITES=1 but _confirm_write missing
    const unapprovedRes = await runStdioRpc(
      files.serverPath,
      [
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "delete_invoice",
            arguments: { invoiceId: "INV-2026-0042" },
          },
        },
      ],
      { MCP_FORGE_DRY_RUN: "1", MCP_FORGE_ALLOW_WRITES: "1" }
    );
    assert.equal(unapprovedRes[0].result.isError, true);
    assert.equal(
      JSON.parse(unapprovedRes[0].result.content[0].text).error,
      "GUARDRAIL_APPROVAL_REQUIRED"
    );

    // 5. GATED_WRITE succeeds when both env opt-in AND _confirm_write: true are provided
    const approvedRes = await runStdioRpc(
      files.serverPath,
      [
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "approve_invoice",
            arguments: {
              invoiceId: "INV-2026-0042",
              body: { approverEmail: "cfo@acme-corp.internal" },
              _confirm_write: true,
            },
          },
        },
      ],
      { MCP_FORGE_DRY_RUN: "1", MCP_FORGE_ALLOW_WRITES: "1" }
    );
    assert.equal(approvedRes[0].result.isError, false);
    const approvedPayload = JSON.parse(approvedRes[0].result.content[0].text);
    assert.equal(approvedPayload.request.method, "POST");
    assert.equal(approvedPayload.request.body.approverEmail, "cfo@acme-corp.internal");

    // 6. Generated starter server.test.mjs passes on its own
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const testOut = execFileSync(process.execPath, ["--test", files.testPath], {
      encoding: "utf8",
      env: cleanEnv,
    });
    assert.match(testOut, /pass 3/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI inspect and generate commands work end-to-end", () => {
  const inspectOut = execFileSync(
    process.execPath,
    [CLI_PATH, "inspect", "--spec", ERP_SPEC, "--readonly-default"],
    { encoding: "utf8" }
  );
  assert.match(inspectOut, /Acme Enterprise ERP & Invoice API/);
  assert.match(inspectOut, /READONLY-DEFAULT/);
  assert.match(inspectOut, /delete_invoice/);

  const tmpDir = mkdtempSync(join(tmpdir(), "mcp-forge-cli-"));
  try {
    const genOut = execFileSync(
      process.execPath,
      [CLI_PATH, "generate", "--spec", ERP_SPEC, "--out", tmpDir, "--readonly-default"],
      { encoding: "utf8" }
    );
    assert.match(genOut, /Compiled hardened MCP server/);
    const manifest = JSON.parse(readFileSync(join(tmpDir, "tools.manifest.json"), "utf8"));
    assert.equal(manifest.tools.length, 8);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
