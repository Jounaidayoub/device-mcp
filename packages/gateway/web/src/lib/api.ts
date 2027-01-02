import type { z } from "zod"

import { errorResponse, sessionResponse } from "@/lib/schemas"

const invalidJson = Symbol()

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function request<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  options?: RequestInit
): Promise<z.output<Schema>> {
  const headers = new Headers(options?.headers)
  if (options?.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json")
  }

  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers,
  })
  let data: unknown
  if (response.status !== 204) {
    const text = await response.text()
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = invalidJson
      }
    }
  }
  if (!response.ok) {
    const { data: error } = errorResponse.safeParse(data)
    const message = error?.message ?? error?.error_description ?? error?.error
    throw new ApiError(
      response.status,
      message ?? `Request failed (${response.status}).`
    )
  }
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    throw new Error("The gateway returned an unexpected response.")
  }
  return parsed.data
}

export function errorMessage(error: unknown): string {
  if (error instanceof TypeError) {
    return "Could not reach the gateway. Check your connection and try again."
  }
  return error instanceof Error
    ? error.message
    : "Something went wrong. Try again."
}

export function signInForCurrentPage(callbackURL?: string) {
  const { pathname, search } = window.location
  const signIn = new URL("/sign-in", window.location.origin)
  signIn.searchParams.set("callbackURL", callbackURL ?? `${pathname}${search}`)
  if (pathname === "/consent") {
    signIn.searchParams.set("oauth_query", search.slice(1))
  }
  window.location.assign(signIn)
}

export async function requireSession(
  signal?: AbortSignal,
  callbackURL?: string
): Promise<boolean> {
  const session = await request("/api/auth/get-session", sessionResponse, {
    signal,
  })
  if (signal?.aborted) return false
  if (session) return true

  signInForCurrentPage(callbackURL)
  return false
}
