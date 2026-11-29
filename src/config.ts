import { z } from "zod";
import { OperationError } from "./http.js";
import { assignee, customFieldId, name, numericId, positiveInt, projectKey, richText, strict } from "./schemas.js";

const squadEndpoint = "https://prod-api.zephyr4jiracloud.com/connect";
const fieldValueSchemas = {
  text: richText,
  adf: richText,
  number: z.number(),
  select: numericId,
  multi_select: z.array(numericId).max(50),
};
const fieldTypes = z.enum(["text", "adf", "number", "select", "multi_select"]);
const fieldDefinitions = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).refine((key) => !Object.hasOwn(Object.prototype, key)),
  strict({ id: customFieldId, type: fieldTypes }),
).refine((fields) => Object.keys(fields).length <= 30);

function invalid(variable: string): never {
  throw new OperationError(`Invalid or missing configuration: ${variable}`);
}

function parse<S extends z.ZodType>(schema: S, value: unknown, variable: string): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) return invalid(variable);
  return result.data;
}

function json(value: string | undefined, variable: string): unknown {
  try {
    if (value && value.length > 32_000) return invalid(variable);
    return JSON.parse(value || "{}");
  } catch {
    return invalid(variable);
  }
}

function baseUrl(value: string, variable: string, allowPath = false) {
  try {
    const url = new URL(value);
    const local = url.protocol === "http:" && url.hostname === "127.0.0.1";
    if ((!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash ||
      (!allowPath && url.pathname !== "/")) return invalid(variable);
    return url.href.replace(/\/+$/, "");
  } catch {
    return invalid(variable);
  }
}

export type ZephyrConfig = { baseUrl: string; accountId: string; accessKey: string; secretKey: string };

export function loadConfig(env: NodeJS.ProcessEnv) {
  const read = (variable: string) => env[variable]?.trim() || undefined;
  const optional = <S extends z.ZodType>(schema: S, variable: string) => parse(schema.optional(), read(variable), variable);
  const credential = z.string().min(1).max(4096).regex(/^[!-~]+$/);
  const host = read("JIRA_HOST");
  const jiraUrl = read("JIRA_BASE_URL");
  if (host && jiraUrl) return invalid("set only one of JIRA_HOST or JIRA_BASE_URL");
  if (host && !/^[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(host)) return invalid("JIRA_HOST");
  const jira = {
    baseUrl: baseUrl(jiraUrl ?? (host ? `https://${host}` : ""), jiraUrl ? "JIRA_BASE_URL" : "JIRA_HOST or JIRA_BASE_URL"),
    username: parse(credential.refine((value) => !value.includes(":")), read("JIRA_USERNAME"), "JIRA_USERNAME"),
    token: parse(credential, read("JIRA_API_TOKEN"), "JIRA_API_TOKEN"),
  };

  const definitions = parse(fieldDefinitions, json(read("JIRA_CUSTOM_FIELDS"), "JIRA_CUSTOM_FIELDS"), "JIRA_CUSTOM_FIELDS");
  const sprintField = optional(customFieldId, "JIRA_SPRINT_FIELD");
  const fieldIds = new Set(sprintField ? [sprintField] : []);
  const shape: Record<string, z.ZodOptional<(typeof fieldValueSchemas)[keyof typeof fieldValueSchemas]>> = {};
  for (const [alias, { id, type }] of Object.entries(definitions)) {
    if (fieldIds.has(id)) return invalid("JIRA_CUSTOM_FIELDS and JIRA_SPRINT_FIELD must not share field IDs");
    fieldIds.add(id);
    shape[alias] = fieldValueSchemas[type].optional();
  }
  const customFieldsSchema = strict(shape);
  const createDefaults = parse(customFieldsSchema, json(read("JIRA_CREATE_FIELD_DEFAULTS"), "JIRA_CREATE_FIELD_DEFAULTS"), "JIRA_CREATE_FIELD_DEFAULTS");

  const accessKey = read("ZAPI_ACCESS_KEY");
  const secretKey = read("ZAPI_SECRET_KEY");
  const accountId = read("ZAPI_ACCOUNT_ID");
  const zephyr: ZephyrConfig | undefined = accessKey || secretKey || accountId ? {
    baseUrl: baseUrl(read("ZAPI_BASE_URL") ?? squadEndpoint, "ZAPI_BASE_URL", true),
    accountId: parse(credential, accountId, "ZAPI_ACCOUNT_ID"),
    accessKey: parse(credential, accessKey, "ZAPI_ACCESS_KEY"),
    secretKey: parse(credential, secretKey, "ZAPI_SECRET_KEY"),
  } : undefined;

  const testIssueType = optional(name.max(100), "JIRA_TEST_ISSUE_TYPE");
  const testLinkType = optional(name, "JIRA_TEST_LINK_TYPE");
  const testProject = optional(projectKey, "JIRA_TEST_PROJECT_KEY");
  if ((testIssueType || testLinkType || testProject) && !(testIssueType && testLinkType)) {
    return invalid("configure both JIRA_TEST_ISSUE_TYPE and JIRA_TEST_LINK_TYPE for linked Test creation");
  }
  return {
    jira, zephyr, definitions, customFieldsSchema, createDefaults, sprintField,
    project: optional(projectKey, "JIRA_PROJECT_KEY"),
    issueType: optional(name.max(100), "JIRA_DEFAULT_ISSUE_TYPE") ?? "Task",
    defaultAssignee: optional(assignee, "JIRA_DEFAULT_ASSIGNEE_ACCOUNT_ID"),
    sprintBoard: parse(numericId.transform(Number).pipe(positiveInt).optional(), read("JIRA_SPRINT_BOARD_ID"), "JIRA_SPRINT_BOARD_ID"),
    writesEnabled: optional(z.enum(["true", "false"]), "JIRA_ENABLE_WRITES") === "true",
    linkedTest: testIssueType && testLinkType ? { issueType: testIssueType, linkType: testLinkType, project: testProject } : undefined,
  };
}

export type Config = ReturnType<typeof loadConfig>;

export function loadHttpConfig(env: NodeJS.ProcessEnv) {
  return {
    port: parse(numericId.transform(Number).pipe(positiveInt.max(65535)), env.MCP_HTTP_PORT ?? "3000", "MCP_HTTP_PORT"),
    token: parse(z.string().regex(/^[A-Za-z0-9_-]{24,256}$/), env.MCP_HTTP_TOKEN, "MCP_HTTP_TOKEN"),
  };
}
