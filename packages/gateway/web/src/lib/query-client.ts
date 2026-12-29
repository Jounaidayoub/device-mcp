import { QueryCache, QueryClient, queryOptions } from "@tanstack/react-query"
import type { z } from "zod"

import { ApiError, request, signInForCurrentPage } from "@/lib/api"
import { sessionResponse } from "@/lib/schemas"

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError(error, query) {
      if (
        query.meta?.requiresSession &&
        error instanceof ApiError &&
        error.status === 401 &&
        window.location.pathname === "/dashboard"
      ) {
        queryClient.clear()
        signInForCurrentPage()
      }
    },
  }),
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 15_000,
    },
  },
})

const sessionKey = ["session"] as const

export const dashboardSessionQuery = queryOptions({
  queryKey: sessionKey,
  staleTime: 0,
  queryFn: async ({ signal }) => {
    const previous =
      queryClient.getQueryData<z.output<typeof sessionResponse>>(sessionKey)
    const session = await request("/api/auth/get-session", sessionResponse, {
      cache: "no-store",
      signal,
    }).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) return null
      throw error
    })
    if (previous?.user.id !== session?.user.id) {
      queryClient.removeQueries({
        predicate: (query) => query.meta?.requiresSession === true,
      })
    }
    return session
  },
})
