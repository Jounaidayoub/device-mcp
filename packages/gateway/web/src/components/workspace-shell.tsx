import type { ComponentProps, ReactNode } from "react"

import { FooterPlate } from "@/components/artwork"
import { cn } from "@/lib/utils"

type WorkspaceWidth = "narrow" | "wide"

const railPositions = [
  "outer-start",
  "inner-start",
  "inner-end",
  "outer-end",
] as const

function RailMarks({ edge }: { edge: "top" | "bottom" }) {
  return (
    <div aria-hidden="true" data-edge={edge} className="rail-marks">
      {railPositions.map((position) => (
        <span key={position} data-pos={position} className="rail-mark" />
      ))}
    </div>
  )
}

export function WorkspaceShell({
  width,
  stickyHeader = false,
  children,
}: {
  width: WorkspaceWidth
  stickyHeader?: boolean
  children: ReactNode
}) {
  return (
    <div
      data-width={width}
      data-sticky-header={stickyHeader || undefined}
      className="workspace-shell"
    >
      {children}
    </div>
  )
}

export function WorkspaceHeader({
  sticky = false,
  children,
}: {
  sticky?: boolean
  children: ReactNode
}) {
  return (
    <header
      className={cn(
        "workspace-header border-b border-border bg-background",
        sticky && "sticky top-0 z-30"
      )}
    >
      <div className="workspace-header-inner flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-8">
        {children}
      </div>
      <RailMarks edge="bottom" />
    </header>
  )
}

export function WorkspaceMain({
  className,
  children,
  ...props
}: ComponentProps<"main">) {
  return (
    <main
      className={cn("workspace-frame mx-auto grow px-4 sm:px-8", className)}
      {...props}
    >
      <div aria-hidden="true" className="surface-grid-wash">
        <div className="surface-grid-dots" />
      </div>
      {children}
    </main>
  )
}

export function WorkspaceEndcap() {
  return (
    <footer aria-label="Device MCP" className="workspace-endcap">
      <RailMarks edge="top" />
      <FooterPlate />
    </footer>
  )
}
