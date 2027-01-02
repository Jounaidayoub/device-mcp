import {
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CopyIcon,
  RefreshCwIcon,
} from "lucide-react"
import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react"

import { HeaderBackdrop } from "@/components/artwork"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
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
  art?: "activity"
}) {
  return (
    <div className="relative flex flex-col gap-5">
      {art === "activity" ? <HeaderBackdrop /> : null}
      <div className="relative z-10 flex flex-col items-start gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          {leading}
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="workspace-title wrap-anywhere">{title}</h1>
            {meta}
          </div>
          {description ? (
            <p className="max-w-2xl text-sm text-muted-foreground">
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
      size="sm"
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
      <CircleAlertIcon aria-hidden="true" />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>{message}</span>
        {onRetry ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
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
  size?: "xs" | "sm" | "default" | "lg"
  variant?: "default" | "outline" | "secondary" | "ghost"
  className?: string
  onStatus?: (ok: boolean) => void
}) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null)
  const fallbackInput = useRef<HTMLInputElement>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  async function copy() {
    if (timerRef.current) clearTimeout(timerRef.current)
    setResult(null)
    try {
      await navigator.clipboard.writeText(value)
      setResult("copied")
      onStatus?.(true)
      timerRef.current = setTimeout(() => {
        setResult(null)
      }, 2000)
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

export function CopyableField({
  value,
  label = "Copy",
  fallbackLabel = "Value to copy",
  multiline = false,
  className,
}: {
  value: string
  label?: string
  fallbackLabel?: string
  multiline?: boolean
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-sm border border-border bg-code-bg p-2.5 sm:flex-row",
        multiline ? "sm:items-start" : "sm:items-center",
        className
      )}
    >
      <code
        className={cn(
          "min-w-0 flex-1 font-mono text-xs leading-relaxed text-foreground",
          multiline
            ? "wrap-anywhere whitespace-pre-wrap"
            : "overflow-x-auto py-0.5 whitespace-nowrap"
        )}
      >
        {value}
      </code>
      <CopyButton
        value={value}
        label={label}
        fallbackLabel={fallbackLabel}
        size="xs"
        variant="outline"
        className="self-start sm:self-auto"
      />
    </div>
  )
}

export function ClientLogo({
  src,
  className,
}: {
  src: string
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-4 shrink-0 bg-current mask-contain mask-center mask-no-repeat",
        className
      )}
      style={{ maskImage: `url("${src}")` }}
    />
  )
}

export function ClientIdDisclosure({ clientId }: { clientId: string }) {
  return (
    <Collapsible className="w-fit">
      <CollapsibleTrigger
        className={cn(
          "group inline-flex cursor-pointer items-center gap-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        )}
      >
        <ChevronRightIcon
          aria-hidden="true"
          className="size-3.5 transition-transform duration-150 group-data-panel-open:rotate-90"
        />
        Client ID
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-code-bg px-2.5 py-2">
          <code className="font-mono text-xs text-foreground wrap-anywhere">
            {clientId}
          </code>
          <CopyButton
            value={clientId}
            label="Copy ID"
            fallbackLabel="Client ID to copy"
            size="xs"
            variant="ghost"
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function ConfirmRevokeDialog({
  trigger,
  title,
  description,
  confirmLabel,
  pendingLabel = "Revoking…",
  pending,
  error,
  open,
  onOpenChange,
  onConfirm,
}: {
  trigger: ReactElement
  title: string
  description: ReactNode
  confirmLabel: string
  pendingLabel?: string
  pending: boolean
  error?: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogTrigger render={trigger} />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <ErrorAlert message={error} /> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={onConfirm}
          >
            {pending && <Spinner data-icon="inline-start" aria-hidden="true" />}
            {pending ? pendingLabel : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
