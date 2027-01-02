import { useQuery } from "@tanstack/react-query"
import { z } from "zod"

import claudeLogo from "@/assets/models-dev/anthropic.svg?no-inline"
import geminiLogo from "@/assets/models-dev/gemini.svg?no-inline"
import googleLogo from "@/assets/models-dev/google.svg?no-inline"
import openAiLogo from "@/assets/models-dev/openai.svg?no-inline"
import { request } from "@/lib/api"

const knownClientLogos = new Map<string, string>([
  ["chatgpt", openAiLogo],
  ["claude", claudeLogo],
  ["gemini", geminiLogo],
  ["google", googleLogo],
])

export function clientLogoForName(name: string | undefined): string | null {
  if (!name) return null
  const lower = name.trim().toLowerCase()
  for (const [key, logo] of knownClientLogos) {
    if (lower.includes(key)) return logo
  }
  return null
}

const publicClientSchema = z.object({
  client_id: z.string().min(1),
  client_name: z
    .string()
    .nullish()
    .transform((name) =>
      name
        ?.replace(/[\p{Cc}\p{Bidi_Control}]/gu, "")
        .trim()
        .slice(0, 120)
    ),
})

export async function fetchClientNames(
  clientIds: string[],
  signal?: AbortSignal
): Promise<Record<string, string>> {
  const uniqueIds = [...new Set(clientIds)].sort()
  const resolved: Record<string, string> = {}
  let cursor = 0
  const workers = Array.from(
    { length: Math.min(4, uniqueIds.length) },
    async () => {
      while (cursor < uniqueIds.length && !signal?.aborted) {
        const id = uniqueIds[cursor++]
        try {
          const client = await request(
            `/api/auth/oauth2/public-client?${new URLSearchParams({ client_id: id })}`,
            publicClientSchema,
            { signal }
          )
          if (client.client_id === id && client.client_name) {
            resolved[id] = client.client_name
          }
        } catch {
          continue
        }
      }
    }
  )
  await Promise.all(workers)
  return resolved
}

export function useClientNames(ownerId: string, clientIds: string[]) {
  const sortedKey = [...new Set(clientIds.filter(Boolean))].sort()
  return useQuery({
    queryKey: ["oauth-client-names", ownerId, sortedKey.join(",")],
    queryFn: ({ signal }) => fetchClientNames(sortedKey, signal),
    enabled: sortedKey.length > 0,
    staleTime: 5 * 60 * 1000,
    retry: false,
    meta: { requiresSession: true, ownerId },
  })
}
