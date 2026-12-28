export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function request<T>(
  path: string,
  options?: RequestInit
): Promise<T> {
  const headers = new Headers(options?.headers)
  if (options?.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json")
  }

  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers,
  })
  if (response.status === 204) return undefined as T

  const data = await response.json().catch(() => undefined)
  if (!response.ok) {
    const message = [data?.message, data?.error_description, data?.error].find(
      (value): value is string => typeof value === "string" && value.length > 0
    )
    throw new ApiError(
      response.status,
      message ?? `Request failed (${response.status}).`
    )
  }
  if (data === undefined) {
    throw new Error("The gateway returned an unexpected response.")
  }
  return data as T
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

export async function requireSession(signal?: AbortSignal): Promise<boolean> {
  const session = await request<{ user: { id: string } } | null>(
    "/api/auth/get-session",
    { signal }
  )
  if (signal?.aborted) return false
  if (session) return true

  signInForCurrentPage()
  return false
}
