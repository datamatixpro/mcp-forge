export interface NormalizedParam {
  name: string;
  in: string;
  required: boolean;
  description: string;
  schema: Record<string, unknown>;
}

export interface EndpointDefinition {
  operationId: string;
  toolName: string;
  method: string;
  path: string;
  summary: string;
  description: string;
  tags: string[];
  deprecated: boolean;
  pathParams: NormalizedParam[];
  queryParams: NormalizedParam[];
  headerParams: NormalizedParam[];
  requestBodySchema: Record<string, unknown> | null;
  requestBodyRequired: boolean;
  inputSchema: Record<string, unknown>;
  security: unknown[];
}

export interface ParsedOpenApiSpec {
  openapi: string;
  title: string;
  version: string;
  description: string;
  baseUrl: string;
  endpoints: EndpointDefinition[];
}

export type EndpointClassification = "READ_ONLY" | "GATED_WRITE";
export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export interface ClassifiedEndpoint extends EndpointDefinition {
  classification: EndpointClassification;
  riskLevel: RiskLevel;
  riskReasons: string[];
  requiresApproval: boolean;
  toolDescription: string;
}

export interface ClassificationSummary {
  total: number;
  excludedWrites: number;
  readOnly: number;
  gatedWrite: number;
  readonlyDefault: boolean;
  byRisk: Record<RiskLevel, number>;
}

export interface ClassificationResult {
  endpoints: ClassifiedEndpoint[];
  summary: ClassificationSummary;
}

export interface GenerateOptions {
  outDir: string;
  rateLimitRpm?: number;
  maxRetries?: number;
  baseUrl?: string;
}

export interface GeneratedFiles {
  manifestPath: string;
  serverPath: string;
  testPath: string;
  packagePath: string;
}

export function parseSimpleYaml(text: string): Record<string, unknown>;
export function resolveRefs(node: unknown, doc: Record<string, unknown>, seen?: Set<string>): unknown;
export function deriveToolName(method: string, path: string, operationId?: string): string;
export function parseOpenApiDocument(rawDoc: Record<string, unknown>): ParsedOpenApiSpec;
export function parseOpenApiFile(filePath: string): ParsedOpenApiSpec;
export function classifyEndpoint(endpoint: EndpointDefinition, options?: { readonlyDefault?: boolean }): ClassifiedEndpoint;
export function classifySpec(parsedSpec: ParsedOpenApiSpec, options?: { readonlyDefault?: boolean; excludeWrites?: boolean }): ClassificationResult;
export function buildToolsManifest(parsedSpec: ParsedOpenApiSpec, classified: ClassificationResult, options?: Partial<GenerateOptions>): Record<string, unknown>;
export function generateMcpServer(parsedSpec: ParsedOpenApiSpec, classified: ClassificationResult, options: GenerateOptions): { manifest: Record<string, unknown>; files: GeneratedFiles };
