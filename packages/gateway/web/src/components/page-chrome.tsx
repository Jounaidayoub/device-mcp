import { CheckIcon, CopyIcon, RefreshCwIcon } from "lucide-react"
import { useRef, useState, type ReactNode } from "react"

import { HeaderBackdrop, type HeaderArtVariant } from "@/components/artwork"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

export function PageHeader({
  title,
  meta,
  description,
  leading,
  actions,
  art,
}: {
  title: string
  meta?: ReactNode
  description?: ReactNode
  leading?: ReactNode
  actions?: ReactNode
  art?: HeaderArtVariant
}) {
  return (
    <div className="relative flex flex-col gap-5">
      {art ? <HeaderBackdrop variant={art} /> : null}
      <div className="relative z-10 flex flex-col items-start gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          {leading}
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="workspace-title wrap-anywhere">{title}</h1>
            {meta}
          </div>
          {description ? (
            <p className="max-w-xl text-sm text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </div>
      <div aria-hidden="true" className="page-header-rule" />
    </div>
  )
}

export function RefreshButton({
  pending,
  disabled = false,
  onClick,
}: {
  pending: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      disabled={disabled || pending}
      onClick={onClick}
    >
      {pending ? (
        <Spinner data-icon="inline-start" aria-hidden="true" />
      ) : (
        <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
      )}
      {pending ? "Refreshing…" : "Refresh"}
    </Button>
  )
}

export function ErrorAlert({
  message,
  onRetry,
  retryDisabled = false,
  retryLabel = "Try again",
}: {
  message: string
  onRetry?: () => void
  retryDisabled?: boolean
  retryLabel?: string
}) {
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>{message}</span>
        {onRetry ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={retryDisabled}
            onClick={onRetry}
          >
            {retryLabel}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  )
}

export function CopyButton({
  value,
  label = "Copy",
  copiedLabel = "Copied",
  fallbackLabel = "Value to copy",
  size = "default",
  variant = "outline",
  className,
  onStatus,
}: {
  value: string
  label?: string
  copiedLabel?: string
  fallbackLabel?: string
  size?: "sm" | "default" | "lg"
  variant?: "default" | "outline" | "secondary" | "ghost"
  className?: string
  onStatus?: (ok: boolean) => void
}) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null)
  const fallbackInput = useRef<HTMLInputElement>(null)

  async function copy() {
    setResult(null)
    try {
      await navigator.clipboard.writeText(value)
      setResult("copied")
      onStatus?.(true)
    } catch {
      setResult("failed")
      onStatus?.(false)
      requestAnimationFrame(() => fallbackInput.current?.focus())
    }
  }

  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={cn("shrink-0", className)}
        onClick={() => void copy()}
      >
        {result === "copied" ? (
          <CheckIcon data-icon="inline-start" aria-hidden="true" />
        ) : (
          <CopyIcon data-icon="inline-start" aria-hidden="true" />
        )}
        {result === "copied" ? copiedLabel : label}
      </Button>
      {result === "failed" ? (
        <Input
          ref={fallbackInput}
          aria-label={fallbackLabel}
          readOnly
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className="font-mono"
        />
      ) : null}
      <span className="sr-only" role="status">
        {result === "copied"
          ? `${copiedLabel}.`
          : result === "failed"
            ? "Could not copy automatically. Select and copy the value."
            : ""}
      </span>
    </>
  )
}

export function ClientIdDisclosure({ clientId }: { clientId: string }) {
  return (
    <details className="w-fit">
      <summary className="w-fit cursor-pointer py-1 text-xs text-muted-foreground hover:text-foreground">
        Client ID
      </summary>
      <div className="flex flex-col items-start gap-2 pt-1">
        <code className="font-mono text-xs wrap-anywhere">{clientId}</code>
        <CopyButton
          value={clientId}
          label="Copy ID"
          fallbackLabel="Client ID to copy"
          size="sm"
        />
      </div>
    </details>
  )
}
