/**
 * OpenAPI 3.x JSON and clean YAML-subset parser with local $ref resolution.
 * Zero external runtime dependencies (Node 20+ ESM).
 */

import { readFileSync } from "node:fs";

const HTTP_METHODS = new Set([
  "get",
  "head",
  "options",
  "post",
  "put",
  "patch",
  "delete",
]);

/**
 * Parse a YAML scalar token into a JS primitive.
 * @param {string} raw
 * @returns {unknown}
 */
function parseYamlScalar(raw) {
  const s = raw.trim();
  if (s === "" || s === "~" || s === "null") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.startsWith('"')) {
      try {
        return JSON.parse(s);
      } catch {
        return s.slice(1, -1);
      }
    }
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if ((s.startsWith("[") && s.endsWith("]")) || (s.startsWith("{") && s.endsWith("}"))) {
    try {
      return JSON.parse(s);
    } catch {
      if (s.startsWith("[") && s.endsWith("]")) {
        const inner = s.slice(1, -1).trim();
        if (!inner) return [];
        return inner.split(",").map((part) => parseYamlScalar(part));
      }
    }
  }
  if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10);
  if (/^-?\d+\.\d+$/.test(s)) return Number.parseFloat(s);
  return s;
}

/**
 * Strip trailing unquoted YAML comments.
 * @param {string} line
 * @returns {string}
 */
function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

/**
 * Parse a clean OpenAPI YAML subset (nested mappings, sequences, inline arrays/objects, scalars).
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
export function parseSimpleYaml(text) {
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const lines = [];
  for (let idx = 0; idx < rawLines.length; idx++) {
    const cleaned = stripYamlComment(rawLines[idx]);
    if (!cleaned.trim() || cleaned.trim() === "---" || cleaned.trim() === "...") continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    lines.push({ indent, text: cleaned.trim(), lineNo: idx + 1 });
  }

  let pos = 0;

  function parseBlock(minIndent) {
    if (pos >= lines.length) return null;
    if (lines[pos].text.startsWith("- ") || lines[pos].text === "-") {
      return parseSequence(minIndent);
    }
    return parseMapping(minIndent);
  }

  function splitKeyValue(str) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle && str[i - 1] !== "\\") inDouble = !inDouble;
      else if (ch === ":" && !inSingle && !inDouble) {
        if (i + 1 === str.length || /\s/.test(str[i + 1])) {
          const rawKey = str.slice(0, i).trim();
          const key = String(parseYamlScalar(rawKey));
          const rest = str.slice(i + 1).trim();
          return { key, rest };
        }
      }
    }
    return null;
  }

  function parseSequence(minIndent) {
    const arr = [];
    while (pos < lines.length) {
      const cur = lines[pos];
      if (cur.indent < minIndent) break;
      if (cur.indent > minIndent) break;
      if (!(cur.text.startsWith("- ") || cur.text === "-")) break;

      const afterDash = cur.text === "-" ? "" : cur.text.slice(2).trim();
      pos++;

      if (!afterDash) {
        if (pos < lines.length && lines[pos].indent > cur.indent) {
          arr.push(parseBlock(lines[pos].indent));
        } else {
          arr.push(null);
        }
        continue;
      }

      const kv = splitKeyValue(afterDash);
      if (kv) {
        const obj = {};
        if (kv.rest !== "") {
          obj[kv.key] = parseYamlScalar(kv.rest);
        } else if (pos < lines.length && lines[pos].indent > cur.indent + 2) {
          obj[kv.key] = parseBlock(lines[pos].indent);
        } else {
          obj[kv.key] = null;
        }
        if (pos < lines.length && lines[pos].indent > cur.indent) {
          const childIndent = lines[pos].indent;
          const extra = parseMapping(childIndent);
          Object.assign(obj, extra);
        }
        arr.push(obj);
      } else {
        arr.push(parseYamlScalar(afterDash));
      }
    }
    return arr;
  }

  function parseMapping(minIndent) {
    const obj = {};
    while (pos < lines.length) {
      const cur = lines[pos];
      if (cur.indent < minIndent) break;
      if (cur.indent > minIndent) break;
      if (cur.text.startsWith("- ") || cur.text === "-") break;

      const kv = splitKeyValue(cur.text);
      if (!kv) {
        throw new Error(`Invalid YAML syntax on line ${cur.lineNo}: "${cur.text}"`);
      }
      pos++;

      if (kv.rest !== "") {
        obj[kv.key] = parseYamlScalar(kv.rest);
      } else if (pos < lines.length && lines[pos].indent > cur.indent) {
        obj[kv.key] = parseBlock(lines[pos].indent);
      } else {
        obj[kv.key] = null;
      }
    }
    return obj;
  }

  const root = parseBlock(lines[0]?.indent ?? 0);
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    throw new Error("OpenAPI YAML root must be a mapping object.");
  }
  return /** @type {Record<string, unknown>} */ (root);
}

/**
 * Resolve a local JSON Pointer ($ref starting with #/).
 * @param {Record<string, unknown>} doc
 * @param {string} ref
 * @returns {unknown}
 */
function resolveJsonPointer(doc, ref) {
  if (!ref.startsWith("#/")) {
    throw new Error(`Unsupported external $ref: ${ref}. Only local #/ references are supported.`);
  }
  const segments = ref
    .slice(2)
    .split("/")
    .map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current = /** @type {unknown} */ (doc);
  for (const seg of segments) {
    if (current && typeof current === "object" && seg in current) {
      current = /** @type {Record<string, unknown>} */ (current)[seg];
    } else {
      throw new Error(`Unresolved $ref pointer: ${ref}`);
    }
  }
  return current;
}

/**
 * Deeply resolve local $ref nodes with cycle protection.
 * @param {unknown} node
 * @param {Record<string, unknown>} doc
 * @param {Set<string>} [seen]
 * @returns {unknown}
 */
export function resolveRefs(node, doc, seen = new Set()) {
  if (Array.isArray(node)) {
    return node.map((item) => resolveRefs(item, doc, new Set(seen)));
  }
  if (!node || typeof node !== "object") {
    return node;
  }
  const record = /** @type {Record<string, unknown>} */ (node);
  if (typeof record.$ref === "string") {
    const ref = record.$ref;
    if (seen.has(ref)) {
      return { type: "object", description: `Recursive reference to ${ref}` };
    }
    const nextSeen = new Set(seen);
    nextSeen.add(ref);
    const target = resolveJsonPointer(doc, ref);
    const resolvedTarget = resolveRefs(target, doc, nextSeen);
    if (resolvedTarget && typeof resolvedTarget === "object" && !Array.isArray(resolvedTarget)) {
      const siblingOverrides = {};
      for (const [k, v] of Object.entries(record)) {
        if (k !== "$ref") siblingOverrides[k] = resolveRefs(v, doc, nextSeen);
      }
      return { .../** @type {Record<string, unknown>} */ (resolvedTarget), ...siblingOverrides };
    }
    return resolvedTarget;
  }

  const out = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = resolveRefs(v, doc, new Set(seen));
  }
  return out;
}

/**
 * Convert an operationId or HTTP method+path into a valid MCP tool name (snake_case).
 * @param {string} method
 * @param {string} path
 * @param {string} [operationId]
 * @returns {string}
 */
export function deriveToolName(method, path, operationId) {
  if (operationId && operationId.trim()) {
    return operationId
      .trim()
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toLowerCase();
  }
  const cleanPath = path
    .replace(/^\/v\d+\//i, "")
    .replace(/\{([^}]+)\}/g, "by_$1")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return `${method.toLowerCase()}_${cleanPath || "root"}`;
}

/**
 * Normalize a JSON Schema object for MCP tool inputSchema compatibility.
 * @param {Record<string, unknown> | undefined} schema
 * @returns {Record<string, unknown>}
 */
function sanitizeSchema(schema) {
  if (!schema || typeof schema !== "object") {
    return { type: "string" };
  }
  const copy = /** @type {Record<string, unknown>} */ ({ ...schema });
  delete copy.xml;
  delete copy.externalDocs;
  if (!copy.type && copy.properties) copy.type = "object";
  if (copy.properties && typeof copy.properties === "object") {
    const cleanProps = {};
    for (const [k, v] of Object.entries(copy.properties)) {
      cleanProps[k] = sanitizeSchema(/** @type {Record<string, unknown>} */ (v));
    }
    copy.properties = cleanProps;
  }
  if (copy.items && typeof copy.items === "object") {
    copy.items = sanitizeSchema(/** @type {Record<string, unknown>} */ (copy.items));
  }
  return copy;
}

/**
 * Parse an OpenAPI 3.x document object into normalized spec metadata and endpoint definitions.
 * @param {Record<string, unknown>} rawDoc
 * @returns {{
 *   openapi: string,
 *   title: string,
 *   version: string,
 *   description: string,
 *   baseUrl: string,
 *   endpoints: Array<Record<string, unknown>>
 * }}
 */
export function parseOpenApiDocument(rawDoc) {
  if (!rawDoc || typeof rawDoc !== "object") {
    throw new Error("OpenAPI specification must be a JSON or YAML object.");
  }
  const openapi = String(rawDoc.openapi ?? "");
  if (!openapi.startsWith("3.")) {
    throw new Error(`Unsupported OpenAPI version "${openapi || "missing"}". Expected OpenAPI 3.x.`);
  }

  const info = /** @type {Record<string, unknown>} */ (rawDoc.info ?? {});
  const servers = Array.isArray(rawDoc.servers) ? rawDoc.servers : [];
  const baseUrl =
    servers.length > 0 && typeof servers[0]?.url === "string"
      ? servers[0].url.replace(/\/+$/, "")
      : "https://api.example.com";

  const paths = /** @type {Record<string, unknown>} */ (rawDoc.paths ?? {});
  const endpoints = [];
  const usedToolNames = new Set();

  for (const [pathKey, rawPathItem] of Object.entries(paths)) {
    if (!rawPathItem || typeof rawPathItem !== "object") continue;
    const pathItem = /** @type {Record<string, unknown>} */ (resolveRefs(rawPathItem, rawDoc));
    const pathLevelParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const [methodKey, rawOperation] of Object.entries(pathItem)) {
      const methodLower = methodKey.toLowerCase();
      if (!HTTP_METHODS.has(methodLower)) continue;
      if (!rawOperation || typeof rawOperation !== "object") continue;

      const operation = /** @type {Record<string, unknown>} */ (resolveRefs(rawOperation, rawDoc));
      const opParams = Array.isArray(operation.parameters) ? operation.parameters : [];

      // Merge path-level and operation-level parameters (operation overrides path on name+in)
      const mergedParamMap = new Map();
      for (const p of [...pathLevelParams, ...opParams]) {
        if (!p || typeof p !== "object") continue;
        const param = /** @type {Record<string, unknown>} */ (p);
        if (typeof param.name !== "string" || typeof param.in !== "string") continue;
        mergedParamMap.set(`${param.in}:${param.name}`, param);
      }

      const pathParams = [];
      const queryParams = [];
      const headerParams = [];
      const properties = {};
      const required = [];

      for (const param of mergedParamMap.values()) {
        const schema = sanitizeSchema(/** @type {Record<string, unknown> | undefined} */ (param.schema));
        if (typeof param.description === "string" && !schema.description) {
          schema.description = param.description;
        }
        const normalizedParam = {
          name: String(param.name),
          in: String(param.in),
          required: Boolean(param.required || param.in === "path"),
          description: typeof param.description === "string" ? param.description : "",
          schema,
        };
        if (param.in === "path") pathParams.push(normalizedParam);
        else if (param.in === "query") queryParams.push(normalizedParam);
        else if (param.in === "header") headerParams.push(normalizedParam);

        properties[normalizedParam.name] = schema;
        if (normalizedParam.required && !required.includes(normalizedParam.name)) {
          required.push(normalizedParam.name);
        }
      }

      let requestBodySchema = null;
      let requestBodyRequired = false;
      if (operation.requestBody && typeof operation.requestBody === "object") {
        const reqBody = /** @type {Record<string, unknown>} */ (operation.requestBody);
        requestBodyRequired = Boolean(reqBody.required);
        const content = /** @type {Record<string, unknown>} */ (reqBody.content ?? {});
        const jsonMedia =
          /** @type {Record<string, unknown> | undefined} */ (
            content["application/json"] ?? Object.values(content)[0]
          );
        if (jsonMedia && typeof jsonMedia.schema === "object") {
          requestBodySchema = sanitizeSchema(/** @type {Record<string, unknown>} */ (jsonMedia.schema));
          properties.body = {
            ...requestBodySchema,
            description:
              typeof reqBody.description === "string"
                ? reqBody.description
                : String(requestBodySchema.description ?? "JSON request payload"),
          };
          if (requestBodyRequired && !required.includes("body")) {
            required.push("body");
          }
        }
      }

      let toolName = deriveToolName(
        methodLower,
        pathKey,
        typeof operation.operationId === "string" ? operation.operationId : undefined
      );
      let suffix = 2;
      while (usedToolNames.has(toolName)) {
        toolName = `${toolName}_${suffix++}`;
      }
      usedToolNames.add(toolName);

      const summary = typeof operation.summary === "string" ? operation.summary.trim() : "";
      const description =
        typeof operation.description === "string"
          ? operation.description.trim()
          : summary || `${methodLower.toUpperCase()} ${pathKey}`;

      endpoints.push({
        operationId: typeof operation.operationId === "string" ? operation.operationId : toolName,
        toolName,
        method: methodLower.toUpperCase(),
        path: pathKey,
        summary,
        description,
        tags: Array.isArray(operation.tags) ? operation.tags.map(String) : [],
        deprecated: Boolean(operation.deprecated),
        pathParams,
        queryParams,
        headerParams,
        requestBodySchema,
        requestBodyRequired,
        inputSchema: {
          type: "object",
          properties,
          required,
          additionalProperties: false,
        },
        security: Array.isArray(operation.security)
          ? operation.security
          : Array.isArray(rawDoc.security)
          ? rawDoc.security
          : [],
      });
    }
  }

  return {
    openapi,
    title: typeof info.title === "string" ? info.title : "Untitled API",
    version: typeof info.version === "string" ? info.version : "1.0.0",
    description: typeof info.description === "string" ? info.description : "",
    baseUrl,
    endpoints,
  };
}

/**
 * Load and parse an OpenAPI 3.x spec from a JSON or YAML file on disk.
 * @param {string} filePath
 */
export function parseOpenApiFile(filePath) {
  const rawText = readFileSync(filePath, "utf8");
  const trimmed = rawText.trim();
  const doc =
    trimmed.startsWith("{")
      ? JSON.parse(trimmed)
      : parseSimpleYaml(rawText);
  return parseOpenApiDocument(doc);
}
