import { queryOptions } from "@tanstack/react-query"

import { request } from "@/lib/api"
import { deviceList } from "@/lib/schemas"

export const devicesQuery = (ownerId: string) =>
  queryOptions({
    queryKey: ["devices", ownerId],
    queryFn: ({ signal }) =>
      request("/api/devices", deviceList, { cache: "no-store", signal }),
    meta: { requiresSession: true },
  })
