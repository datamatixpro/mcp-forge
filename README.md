# mcp-forge

**Zero-Dependency OpenAPI 3.x → Hardened MCP Server Compiler**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-success.svg)](package.json)

Built by **[Datamatix.pro](https://datamatix.pro)** — Forward-Deployed AI Engineering for production enterprise systems.

`mcp-forge` compiles any OpenAPI 3.x JSON or YAML specification into a standalone, zero-dependency **Model Context Protocol (MCP) stdio JSON-RPC 2.0 server** with automatic `READ_ONLY` vs `GATED_WRITE` risk classification, write-approval guardrails, sliding-window rate limiting, transient retry backoff, SHA-256 tool manifests, dry-run mode, and a ready-to-run integration test suite.

---

## Architecture

```mermaid
flowchart LR
    A[OpenAPI 3.x JSON / YAML] --> B[parser.mjs<br/>$ref Resolver & Schema Normalizer]
    B --> C[classifier.mjs<br/>READ_ONLY vs GATED_WRITE<br/>LOW / MEDIUM / HIGH / CRITICAL]
    C --> D[generator.mjs<br/>Hardened MCP Compiler]
    D --> E[server.mjs<br/>MCP Stdio JSON-RPC 2.0<br/>Rate Limit + Retries + Dry-Run]
    D --> F[tools.manifest.json<br/>SHA-256 Pinned Schemas]
    D --> G[server.test.mjs<br/>Auto-Generated node:test Suite]
```

---

## Why `mcp-forge`?

Most OpenAPI-to-MCP wrappers blindly expose `DELETE /invoices/{id}` or `PATCH /vendors/{id}/bank-details` alongside safe `GET` endpoints with zero runtime protection. `mcp-forge` treats every generated MCP server as production infrastructure:

- **Zero Runtime Dependencies:** Pure Node.js 20+ ESM with full TypeScript declarations (`src/index.d.ts`).
- **Automatic Risk Classification:** Separates `READ_ONLY` (`GET`/`HEAD`/`OPTIONS`) from `GATED_WRITE` (`POST`/`PUT`/`PATCH`/`DELETE`) and scores each endpoint `LOW`, `MEDIUM`, `HIGH`, or `CRITICAL`.
- **`--readonly-default` Guardrails:** Injects an explicit `_confirm_write: true` schema requirement AND enforces `MCP_FORGE_ALLOW_WRITES=1` at runtime before any mutating endpoint can fire (or omit writes entirely with `--exclude-writes`).
- **Built-in Reliability:** Generated servers ship with a sliding-window rate limiter (`MCP_FORGE_RATE_LIMIT_RPM`), exponential backoff retries for `429`/`502`/`503`/`504`, and `MCP_FORGE_DRY_RUN=1` request previews.
- **Cryptographic Tool Manifest:** Emits `tools.manifest.json` with deterministic SHA-256 hashes per tool and for the entire manifest.

---

## Quick Start

```bash
# 1. Inspect an OpenAPI 3.x spec with --readonly-default guardrails
node src/cli.mjs inspect --spec examples/sample-erp-openapi.json --readonly-default

# 2. Compile a hardened standalone MCP server
node src/cli.mjs generate \
  --spec examples/sample-erp-openapi.json \
  --out ./erp-mcp-server \
  --readonly-default \
  --rate-limit 60 \
  --retries 2

# 3. Verify the generated server's own test suite
node --test ./erp-mcp-server/server.test.mjs
```

### Real CLI Output

```text
$ node src/cli.mjs inspect --spec examples/sample-erp-openapi.json --readonly-default
API: Acme Enterprise ERP & Invoice API v2.1.0 (OpenAPI 3.0.3)
Base URL: https://erp.acme-corp.internal
Endpoints: 8 (4 READ_ONLY, 4 GATED_WRITE) | Guardrail mode: READONLY-DEFAULT

TOOL NAME                    METHOD  CLASSIFICATION RISK      APPROVAL  PATH
--------------------------------------------------------------------------------------------------
list_invoices                GET     READ_ONLY      LOW       none      /v1/invoices
create_invoice               POST    GATED_WRITE    HIGH      REQUIRED  /v1/invoices
get_invoice                  GET     READ_ONLY      LOW       none      /v1/invoices/{invoiceId}
delete_invoice               DELETE  GATED_WRITE    CRITICAL  REQUIRED  /v1/invoices/{invoiceId}
approve_invoice              POST    GATED_WRITE    HIGH      REQUIRED  /v1/invoices/{invoiceId}/approve
list_vendors                 GET     READ_ONLY      LOW       none      /v1/vendors
update_vendor_bank_details   PATCH   GATED_WRITE    CRITICAL  REQUIRED  /v1/vendors/{vendorId}/bank-details
get_ledger_summary           GET     READ_ONLY      LOW       none      /v1/ledger/summary

Risk Breakdown: LOW=4 MEDIUM=0 HIGH=2 CRITICAL=2
```

```text
$ node src/cli.mjs generate --spec examples/sample-erp-openapi.json --out /tmp/mcp-forge-demo --readonly-default
Compiled hardened MCP server for "Acme Enterprise ERP & Invoice API" (v2.1.0)
  Output dir      : /tmp/mcp-forge-demo
  Tools compiled  : 8 (4 READ_ONLY, 4 GATED_WRITE)
  Guardrail mode  : READONLY-DEFAULT (writes gated)
  Rate limit      : 60 req/min (max retries: 2)
  Manifest SHA256 : bf9741352148e488367be67c72508d07cca9ac687e75a28bf8fe455db0cfdb5e
  Files written   :
    - /tmp/mcp-forge-demo/server.mjs
    - /tmp/mcp-forge-demo/tools.manifest.json
    - /tmp/mcp-forge-demo/server.test.mjs
    - /tmp/mcp-forge-demo/package.json
```

---

## Generated Server Runtime Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `API_BASE_URL` | OpenAPI `servers[0].url` | Target API base URL |
| `API_AUTH_TOKEN` | *(empty)* | Bearer token or API key sent on requests |
| `API_KEY_HEADER` | `Authorization` | Custom header name (e.g. `X-API-Key`) |
| `MCP_FORGE_ALLOW_WRITES` | `0` | Must be `1` to permit `GATED_WRITE` calls when compiled with `--readonly-default` |
| `MCP_FORGE_DRY_RUN` | `0` | Set to `1` to return exact HTTP request previews without network I/O |
| `MCP_FORGE_RATE_LIMIT_RPM` | `60` | Sliding-window requests per minute cap |
| `MCP_FORGE_MAX_RETRIES` | `2` | Max retries with exponential backoff on `429`/`502`/`503`/`504` |

---

## Programmatic API

```js
import { parseOpenApiFile, classifySpec, generateMcpServer } from "@datamatix-pro/mcp-forge";

const parsed = parseOpenApiFile("./examples/sample-erp-openapi.json");
const classified = classifySpec(parsed, { readonlyDefault: true });
const { manifest, files } = generateMcpServer(parsed, classified, {
  outDir: "./dist-mcp",
  rateLimitRpm: 120,
  maxRetries: 3,
});

console.log(`Generated ${manifest.tools.length} tools -> ${files.serverPath}`);
```

---

## Running Tests

```bash
npm test
```

---

## Enterprise Forward-Deployed AI Engineering

Need custom MCP integrations, ERP/CRM agent connectors, or hardened production deployments? Visit **[Datamatix.pro](https://datamatix.pro)**.

## License

Apache-2.0 — see [LICENSE](LICENSE).

---

## Enterprise, Pro Packs & Forward-Deployed Engineering

**Start free. Deploy with an engineering partner.** The single-node `mcp-forge` engine is open source under the [Apache License 2.0](LICENSE), and you can use, modify, and self-host it under those terms.

When your team needs to connect agents to CRM, ERP, payments, and internal systems with enterprise controls, **[Datamatix.pro](https://datamatix.pro/)** offers commercial Pro Packs, ready-to-deploy governed agent kits, and **14-day Forward-Deployed Engineering sprints** that take a scoped workflow from discovery to production.

- **Enterprise MCP Connectors:** [Discuss a Pro Pack or enterprise deployment](mailto:info@datamatix.pro?subject=mcp-forge%20-%20Enterprise%20inquiry).
- **Related DMX Pack:** [MCP Server Starter Pack](https://datamatix.pro/product/mcp-server-starter-pack-12-connectors/).
- **Explore the stack:** [All nine Datamatix.pro open-core engines](https://github.com/datamatixpro/datamatixpro).
- **Talk to engineering:** [info@datamatix.pro](mailto:info@datamatix.pro) · [datamatix.pro](https://datamatix.pro/)
