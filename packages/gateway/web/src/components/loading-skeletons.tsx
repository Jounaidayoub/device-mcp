import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"

export function WorkspaceLoadingSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      <p className="sr-only" role="status">
        Loading page…
      </p>
      <Skeleton aria-hidden="true" className="h-8 w-40" />
    </div>
  )
}

export function ActivityLoadingSkeleton() {
  return (
    <section className="flex flex-col gap-6">
      <p className="sr-only" role="status">
        Loading activity page…
      </p>
      <div aria-hidden="true" className="flex flex-col gap-6">
        <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex max-w-full flex-col gap-3">
            <Skeleton className="h-8 w-32" />
            <Skeleton className="h-4 w-64 max-w-full" />
          </div>
          <Skeleton className="h-10 w-24" />
        </div>
        <Card frame="inset">
          <CardHeader>
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-4 w-56 max-w-full" />
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid gap-3 min-[360px]:grid-cols-2 sm:grid-cols-[minmax(0,2fr)_1fr_1fr]">
              <Skeleton className="h-14 min-[360px]:col-span-2 sm:col-span-1" />
              <Skeleton className="h-14" />
              <Skeleton className="h-14" />
            </div>
          </CardContent>
        </Card>
        <ActivityEntriesSkeleton />
      </div>
    </section>
  )
}

export function ActivityEntriesSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-3">
      {Array.from({ length: 3 }, (_, index) => (
        <Card key={index} size="sm">
          <CardHeader className="flex flex-col gap-3">
            <Skeleton className="h-5 w-48 max-w-full" />
            <Skeleton className="h-4 w-64 max-w-full" />
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Skeleton className="h-4 w-52 max-w-full" />
            <Skeleton className="h-4 w-36 max-w-full" />
          </CardContent>
        </Card>
      ))}
    </div>
  )
}
