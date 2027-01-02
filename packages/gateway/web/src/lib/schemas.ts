import { isNativePrivateUseRedirectUri } from "@better-auth/core/utils/redirect-uri"
import { z } from "zod"

const optionalMessage = z.string().min(1).optional().catch(undefined)

export const errorResponse = z.object({
  message: optionalMessage,
  error_description: optionalMessage,
  error: optionalMessage,
})

const catalogSummary = z.object({
  total: z.int().nonnegative(),
  enabled: z.int().nonnegative(),
})

const device = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  online: z.boolean(),
  mcpSummary: catalogSummary.nullable(),
  skillSummary: catalogSummary.nullable().catch(null),
})

export const deviceList = z.array(device)
export type Device = z.infer<typeof device>

export const deviceMcpTool = z.object({
  name: z.string().min(1),
  description: z.string(),
})
export type DeviceMcpTool = z.infer<typeof deviceMcpTool>

export const deviceMcpServer = z.object({
  name: z.string().min(1),
  title: z.string().optional(),
  description: z.string().optional(),
  hasInstructions: z.boolean(),
  instructionsSummary: z.string().optional(),
  connected: z.boolean(),
  enabled: z.boolean(),
  tools: z.array(deviceMcpTool),
})
export type DeviceMcpServer = z.infer<typeof deviceMcpServer>

export const deviceSkillFile = z.object({
  path: z.string().min(1),
  size: z.int().nonnegative(),
})
export type DeviceSkillFile = z.infer<typeof deviceSkillFile>

export const deviceSkill = z.object({
  name: z.string().min(1),
  description: z.string(),
  connected: z.boolean(),
  enabled: z.boolean(),
  files: z.array(deviceSkillFile),
})
export type DeviceSkill = z.infer<typeof deviceSkill>

export const deviceDetail = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  online: z.boolean(),
  mcpCatalogSupported: z.boolean().nullable(),
  mcpServers: z.array(deviceMcpServer),
  skillCatalogSupported: z.boolean().nullable(),
  skills: z.array(deviceSkill),
})
export type DeviceDetail = z.infer<typeof deviceDetail>

export const mcpServerSettingResponse = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
})

export const skillSettingResponse = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
})

export const sessionResponse = z
  .object({
    user: z.object({ id: z.string().min(1) }),
  })
  .nullable()

export const emptyResponse = z.undefined()
export const successResponse = z.object({ success: z.literal(true) })

export const signInForm = z.object({
  email: z.email(),
  password: z.string().min(1),
})

export const signUpForm = signInForm.extend({
  name: z.string().min(1),
  password: z.string().min(8),
})

export const browserUrl = z
  .string()
  .min(1)
  .transform((value) => URL.parse(value, window.location.origin))
  .pipe(z.instanceof(URL))
  .refine(
    (url) =>
      url.protocol === "https:" ||
      url.protocol === "http:" ||
      isNativePrivateUseRedirectUri(url)
  )

export const authRedirect = z.object({
  url: browserUrl.nullish(),
  redirect: z.boolean().optional(),
})

export const deviceCode = z.object({
  status: z.enum(["pending", "approved", "denied"]),
  user_code: z.string().min(1),
  client_id: z.string().optional(),
})
export type DeviceCode = z.infer<typeof deviceCode>
export const pairingCode = z.string().trim().min(1)

const publicMcpAddress = z
  .url({
    protocol: /^https?$/,
    normalize: true,
  })
  .transform((value) => new URL(value))
  .refine(
    (url) =>
      url.pathname.endsWith("/mcp") &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password,
    "The gateway did not publish a valid MCP address."
  )

export const resourceMetadata = z.object({ resource: publicMcpAddress })

export const consentDecision = z.enum(["yes", "no"])
