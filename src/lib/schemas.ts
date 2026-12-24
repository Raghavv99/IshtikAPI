import { z } from "zod";

export const providerKind = z.enum(["openai", "anthropic", "gemini", "openrouter", "custom"]);
export const providerSchema = z.object({
  name: z.string().trim().min(1).max(64),
  kind: providerKind,
  apiKey: z.string().trim().min(1).max(4096),
  baseUrl: z.string().trim().url().optional().or(z.literal("")),
}).superRefine((provider, context) => {
  if (provider.kind === "custom" && !provider.baseUrl) {
    context.addIssue({ code: "custom", path: ["baseUrl"], message: "Custom providers require a base URL" });
  }
  if (provider.baseUrl) {
    const url = new URL(provider.baseUrl);
    const localDevelopment = process.env.NODE_ENV !== "production" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname.replace(/^\[|\]$/g, ""));
    if (url.protocol !== "https:" && !localDevelopment) {
      context.addIssue({ code: "custom", path: ["baseUrl"], message: "Provider base URLs must use HTTPS" });
    }
  }
});
export const aliasSchema = z.object({
  name: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9._:-]+$/, "Use letters, numbers, dots, underscores, colons, or hyphens for model aliases"),
  providerId: z.string().uuid(),
  targetModel: z.string().trim().min(1).max(256),
  fallbackProviderId: z.string().uuid().optional().or(z.literal("")),
  fallbackModel: z.string().trim().max(256).optional(),
  enabled: z.boolean().default(true),
});
