import { queryOptions } from "@tanstack/react-query"

import { request } from "@/lib/api"
import { deviceDetail, deviceList } from "@/lib/schemas"

export const devicesQuery = (ownerId: string) =>
  queryOptions({
    queryKey: ["devices", ownerId],
    queryFn: ({ signal }) =>
      request("/api/devices", deviceList, { cache: "no-store", signal }),
    meta: { requiresSession: true },
  })

export const deviceDetailQuery = (ownerId: string, deviceId: string) =>
  queryOptions({
    queryKey: ["device", ownerId, deviceId],
    queryFn: ({ signal }) =>
      request(`/api/devices/${encodeURIComponent(deviceId)}`, deviceDetail, {
        cache: "no-store",
        signal,
      }),
    meta: { requiresSession: true },
  })
