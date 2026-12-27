#!/usr/bin/env node
/**
 * mcp-forge CLI — Zero-dependency OpenAPI 3.x to Hardened MCP Server Compiler.
 */

import { parseOpenApiFile } from "./parser.mjs";
import { classifySpec } from "./classifier.mjs";
import { generateMcpServer } from "./generator.mjs";

const VERSION = "0.1.0";

function printHelp() {
  console.log(`mcp-forge v${VERSION} — OpenAPI 3.x → Hardened MCP Server Compiler (https://datamatix.pro)

Usage:
  mcp-forge inspect  --spec <openapi.json|yaml> [--readonly-default] [--exclude-writes] [--json]
  mcp-forge generate --spec <openapi.json|yaml> --out <dir> [--readonly-default] [--exclude-writes] [--rate-limit <rpm>] [--retries <n>] [--base-url <url>]

Options:
  --spec <file>        Path to OpenAPI 3.x JSON or YAML specification
  --out <dir>          Output directory for generated MCP server package
  --readonly-default   Require MCP_FORGE_ALLOW_WRITES=1 and _confirm_write: true for GATED_WRITE tools
  --exclude-writes     Omit all GATED_WRITE endpoints from the compiled MCP server
  --rate-limit <rpm>   Requests per minute limit (default: 60)
  --retries <n>        Max retries for 429/502/503/504 responses (default: 2)
  --base-url <url>     Override API base URL from OpenAPI servers[0].url
  --json               Emit machine-readable JSON output
  -v, --version        Show version
  -h, --help           Show help`);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-h" || token === "--help") args.help = true;
    else if (token === "-v" || token === "--version") args.version = true;
    else if (token === "--readonly-default") args.readonlyDefault = true;
    else if (token === "--exclude-writes") args.excludeWrites = true;
    else if (token === "--json") args.json = true;
    else if (token.startsWith("--")) {
      const key = token.slice(2);
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("--")) {
        throw new Error(`Flag --${key} requires a value.`);
      }
      args[key] = val;
      i++;
    } else {
      args._.push(token);
    }
  }
  return args;
}

function pad(str, len) {
  const s = String(str);
  return s.length >= len ? s.slice(0, len) : s + " ".repeat(len - s.length);
}

function printInspectTable(parsed, classified) {
  console.log(`API: ${parsed.title} v${parsed.version} (OpenAPI ${parsed.openapi})`);
  console.log(`Base URL: ${parsed.baseUrl}`);
  console.log(
    `Endpoints: ${classified.summary.total} (${classified.summary.readOnly} READ_ONLY, ${classified.summary.gatedWrite} GATED_WRITE${
      classified.summary.excludedWrites ? `, ${classified.summary.excludedWrites} excluded` : ""
    }) | Guardrail mode: ${classified.summary.readonlyDefault ? "READONLY-DEFAULT" : "STANDARD"}`
  );
  console.log("");
  console.log(
    `${pad("TOOL NAME", 28)} ${pad("METHOD", 7)} ${pad("CLASSIFICATION", 14)} ${pad("RISK", 9)} ${pad("APPROVAL", 9)} PATH`
  );
  console.log("-".repeat(98));
  for (const ep of classified.endpoints) {
    console.log(
      `${pad(ep.toolName, 28)} ${pad(ep.method, 7)} ${pad(ep.classification, 14)} ${pad(ep.riskLevel, 9)} ${pad(
        ep.requiresApproval ? "REQUIRED" : "none",
        9
      )} ${ep.path}`
    );
  }
  console.log("");
  console.log(
    `Risk Breakdown: LOW=${classified.summary.byRisk.LOW} MEDIUM=${classified.summary.byRisk.MEDIUM} HIGH=${classified.summary.byRisk.HIGH} CRITICAL=${classified.summary.byRisk.CRITICAL}`
  );
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.version) {
      console.log(VERSION);
      return;
    }
    if (args.help || args._.length === 0) {
      printHelp();
      return;
    }

    const command = args._[0];
    if (!args.spec) {
      throw new Error("Missing required flag: --spec <file>");
    }

    const parsed = parseOpenApiFile(args.spec);
    const classified = classifySpec(parsed, {
      readonlyDefault: Boolean(args.readonlyDefault),
      excludeWrites: Boolean(args.excludeWrites),
    });

    if (command === "inspect") {
      if (args.json) {
        console.log(JSON.stringify({ api: parsed.title, version: parsed.version, ...classified }, null, 2));
      } else {
        printInspectTable(parsed, classified);
      }
      return;
    }

    if (command === "generate") {
      if (!args.out) {
        throw new Error("Missing required flag: --out <dir>");
      }
      const { manifest, files } = generateMcpServer(parsed, classified, {
        outDir: args.out,
        rateLimitRpm: args["rate-limit"] ? Number(args["rate-limit"]) : 60,
        maxRetries: args.retries ? Number(args.retries) : 2,
        baseUrl: args["base-url"] || parsed.baseUrl,
      });

      if (args.json) {
        console.log(JSON.stringify({ files, manifestSha256: manifest.manifestSha256, summary: manifest.summary }, null, 2));
      } else {
        console.log(`Compiled hardened MCP server for "${parsed.title}" (v${parsed.version})`);
        console.log(`  Output dir      : ${args.out}`);
        console.log(`  Tools compiled  : ${manifest.summary.total} (${manifest.summary.readOnly} READ_ONLY, ${manifest.summary.gatedWrite} GATED_WRITE)`);
        console.log(`  Guardrail mode  : ${manifest.guardrails.readonlyDefault ? "READONLY-DEFAULT (writes gated)" : "STANDARD"}`);
        console.log(`  Rate limit      : ${manifest.guardrails.rateLimitRpm} req/min (max retries: ${manifest.guardrails.maxRetries})`);
        console.log(`  Manifest SHA256 : ${manifest.manifestSha256}`);
        console.log("  Files written   :");
        console.log(`    - ${files.serverPath}`);
        console.log(`    - ${files.manifestPath}`);
        console.log(`    - ${files.testPath}`);
        console.log(`    - ${files.packagePath}`);
      }
      return;
    }

    throw new Error(`Unknown command "${command}". Run "mcp-forge --help" for usage.`);
  } catch (err) {
    console.error(`[mcp-forge] Error: ${err.message}`);
    process.exitCode = 1;
  }
}

main();
