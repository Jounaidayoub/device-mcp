import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"

export function WorkspaceLoadingSkeleton() {
  return (
    <section className="flex flex-col gap-6">
      <p className="sr-only" role="status">
        Loading page…
      </p>
      <div aria-hidden="true" className="flex flex-col gap-4">
        <div className="flex items-end justify-between gap-4">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-4 w-64 max-w-full" />
          </div>
          <Skeleton className="h-8 w-24" />
        </div>
        <Separator />
      </div>
      <Card aria-hidden="true" className="gap-0 p-0">
        <div className="flex flex-col divide-y divide-border">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="flex items-center gap-3 p-4">
              <Skeleton className="size-9 rounded-sm" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-44 max-w-full" />
                <Skeleton className="h-3.5 w-60 max-w-full" />
              </div>
              <Skeleton className="h-8 w-16" />
            </div>
          ))}
        </div>
      </Card>
    </section>
  )
}

export function ActivityLoadingSkeleton() {
  return (
    <section className="flex flex-col gap-6">
      <p className="sr-only" role="status">
        Loading activity page…
      </p>
      <div aria-hidden="true" className="flex flex-col gap-6">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex max-w-full flex-col gap-2">
              <Skeleton className="h-8 w-32" />
              <Skeleton className="h-4 w-64 max-w-full" />
            </div>
            <Skeleton className="h-8 w-24" />
          </div>
          <Separator />
        </div>
        <Card size="sm">
          <CardContent className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <Skeleton className="h-9 flex-1" />
            <Skeleton className="h-9 w-full sm:w-44" />
            <Skeleton className="h-9 w-full sm:w-36" />
          </CardContent>
        </Card>
        <ActivityEntriesSkeleton />
      </div>
    </section>
  )
}

export function ActivityEntriesSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-2">
      {Array.from({ length: 3 }, (_, index) => (
        <Card key={index} size="sm" brackets={false}>
          <CardHeader className="flex flex-col gap-2.5">
            <Skeleton className="h-4 w-48 max-w-full" />
            <Skeleton className="h-3.5 w-64 max-w-full" />
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Skeleton className="h-3.5 w-52 max-w-full" />
            <Skeleton className="h-3.5 w-36 max-w-full" />
          </CardContent>
        </Card>
      ))}
    </div>
  )
}
