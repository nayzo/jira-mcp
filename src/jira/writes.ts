import { OperationError } from "../http.js";
import type { Config } from "../config.js";
import { issueKey } from "../schemas.js";
import { JiraClient } from "./api.js";
import { formatJiraContent } from "./formatting.js";

export type IssueFields = Record<string, unknown>;

export function customIssueFields(definitions: Config["definitions"], values: Config["createDefaults"]): IssueFields {
  return Object.fromEntries(Object.entries(values).flatMap(([alias, value]) => {
    if (value === undefined) return [];
    const { id, type } = definitions[alias];
    const formatted = type === "adf" && typeof value === "string" ? formatJiraContent(value)
      : type === "select" ? { id: value }
      : type === "multi_select" && Array.isArray(value) ? value.map((id) => ({ id })) : value;
    return [[id, formatted]];
  }));
}

export async function createIssue(jira: JiraClient, fields: IssueFields, operation = "create ticket") {
  const result = await jira.post<{ key?: string }>(operation, "/rest/api/3/issue", { fields });
  const key = issueKey.safeParse(result?.key);
  if (!key.success) {
    throw new OperationError(`${operation}: Jira did not return a valid key; check whether the issue exists before retrying`,
      undefined, operation, "uncertain");
  }
  return { key: key.data };
}

export function linkIssues(jira: JiraClient, outward: string, inward: string, type: string, operation = "link tickets") {
  return jira.command(operation, "/rest/api/3/issueLink", {
    outwardIssue: { key: outward }, inwardIssue: { key: inward }, type: { name: type },
  });
}

export async function getMyself(jira: JiraClient) {
  const result = await jira.get<{ accountId: string; displayName?: string }>("get current Jira user", "/rest/api/3/myself");
  if (!result?.accountId) throw new OperationError("get current Jira user: accountId is missing");
  return { accountId: result.accountId, displayName: result.displayName };
}

export async function resolveAssignee(jira: JiraClient, value: string) {
  const assignee = value.trim();
  if (!assignee) throw new OperationError("assignee must not be blank; use unassigned to remove the assignee");
  if (assignee === "me") return (await getMyself(jira)).accountId;
  return assignee === "unassigned" ? null : assignee;
}
