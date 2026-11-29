import { z } from "zod";

export const projectKey = z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/, "Expected an uppercase Jira project key");
export const issueKey = z.string().regex(/^[A-Z][A-Z0-9_]{1,63}-[1-9]\d{0,19}$/, "Expected a Jira issue key");
export const numericId = z.string().regex(/^[1-9]\d{0,19}$/, "Expected a positive numeric ID");
export const customFieldId = z.string().regex(/^customfield_[1-9]\d{0,19}$/);
export const positiveInt = z.number().int().positive();
export const name = z.string().trim().min(1).max(255)
  .refine((value) => [...value].every((char) => char >= " " && char !== "\x7f"), "Control characters are not allowed");
export const richText = z.string().max(32_000).refine((value) => value.trim().length > 0, "Text must not be blank");
export const assignee = z.string().trim().regex(/^[A-Za-z0-9:_-]{1,128}$/, "Expected an Atlassian account ID, me, or unassigned");

export function strict<S extends z.ZodRawShape>(shape: S) {
  return z.strictObject(shape, { error: (issue) => issue.code === "unrecognized_keys" ? "Unknown argument or field" : undefined });
}
