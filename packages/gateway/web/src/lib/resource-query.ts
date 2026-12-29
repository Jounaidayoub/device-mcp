import { queryOptions } from "@tanstack/react-query"

import { request } from "@/lib/api"
import { resourceMetadata } from "@/lib/schemas"

export const resourceQuery = queryOptions({
  queryKey: ["setup-resource-metadata"],
  queryFn: ({ signal }) =>
    request("/.well-known/oauth-protected-resource/mcp", resourceMetadata, {
      signal,
    }),
})
