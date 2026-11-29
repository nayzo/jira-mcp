import type { ZephyrConfig } from "../config.js";
import { OperationError, requestJson } from "../http.js";
import { issuePath, JiraClient } from "../jira/api.js";
import { numericId } from "../schemas.js";
import { generateZephyrJwt } from "./auth.js";

type Step = { step: string; data?: string; result?: string };
type StoredStep = Step & { id: number; orderId: number };

export async function getJiraTestIds(jira: JiraClient, ticketKey: string) {
  const operation = "resolve Jira test ticket IDs";
  const issue = await jira.get<{ id?: string; fields?: { project?: { id?: string } } }>(
    operation, issuePath(ticketKey), { fields: "project" },
  );
  const issueId = numericId.safeParse(issue?.id);
  const projectId = numericId.safeParse(issue?.fields?.project?.id);
  if (!issueId.success || !projectId.success) throw new OperationError(`${operation}: issue ID or project ID is invalid`, undefined, operation);
  return { issueId: issueId.data, projectId: projectId.data };
}

function zephyr<T>(config: ZephyrConfig, operation: string, method: "GET" | "POST", issueId: string, projectId: string, step?: Step) {
  // Zephyr signs the REST path relative to the Connect base URL.
  const path = `/public/rest/api/1.0/teststep/${issueId}`;
  const params = new URLSearchParams({ projectId });
  const token = generateZephyrJwt(config, method, path, params);
  return requestJson<T>(`${config.baseUrl}${path}?${params}`, operation, method, {
    zapiAccessKey: config.accessKey, Authorization: `JWT ${token}`,
  }, step && { projectId, ...step }, method === "GET");
}

export async function getZephyrTestSteps(config: ZephyrConfig, issueId: string, projectId: string) {
  const operation = "get Zephyr test steps";
  const steps = await zephyr<StoredStep[]>(config, operation, "GET", issueId, projectId);
  if (!Array.isArray(steps)) throw new OperationError(`${operation}: unexpected response from Zephyr`, undefined, operation);
  return steps.map(({ id, orderId, step, data = "", result = "" }) => ({ id, orderId, step, data, result }));
}

export function addZephyrTestStep(config: ZephyrConfig, issueId: string, projectId: string, { step, data = "", result = "" }: Step) {
  return zephyr<void>(config, "add Zephyr test step", "POST", issueId, projectId, { step, data, result });
}
