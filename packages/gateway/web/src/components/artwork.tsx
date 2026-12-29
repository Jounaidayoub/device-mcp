import { useId } from "react"

import { cn } from "@/lib/utils"

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-[18px] shrink-0", className)}
    >
      <path
        d="M2.5 12h3.75M17.75 12h3.75"
        stroke="currentColor"
        strokeOpacity="0.65"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle
        cx="3.5"
        cy="12"
        r="1.5"
        fill="var(--action)"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <circle
        cx="20.5"
        cy="12"
        r="1.5"
        fill="var(--action)"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M12 4.25 19.75 12 12 19.75 4.25 12Z"
        fill="var(--action)"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M12 8.75 15.25 12 12 15.25 8.75 12Z" fill="currentColor" />
    </svg>
  )
}

export function CardBrackets({ className }: { className?: string }) {
  const plus = (
    <svg
      viewBox="0 0 9 9"
      fill="none"
      className="size-[9px] text-(--rail-mark-stroke)/75"
    >
      <path d="M4.5 0.5v8M0.5 4.5h8" stroke="currentColor" strokeWidth="1" />
    </svg>
  )
  return (
    <div
      aria-hidden="true"
      className={cn("pointer-events-none absolute inset-0 z-10", className)}
    >
      <span className="absolute top-0 left-0 -translate-x-1/2 -translate-y-1/2">
        {plus}
      </span>
      <span className="absolute top-0 right-0 translate-x-1/2 -translate-y-1/2">
        {plus}
      </span>
      <span className="absolute bottom-0 left-0 -translate-x-1/2 translate-y-1/2">
        {plus}
      </span>
      <span className="absolute right-0 bottom-0 translate-x-1/2 translate-y-1/2">
        {plus}
      </span>
    </div>
  )
}

export function HeaderBackdrop() {
  const fillId = useId()
  return (
    <div aria-hidden="true" className="page-header-plate hidden sm:block">
      <svg
        aria-hidden="true"
        viewBox="0 0 420 120"
        fill="none"
        className="h-full w-full"
      >
        <defs>
          <linearGradient
            id={fillId}
            x1="0"
            y1="20"
            x2="0"
            y2="104"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.2" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
          </linearGradient>
        </defs>

        <g stroke="var(--grid-accent)" strokeOpacity="0.16" strokeWidth="1">
          <path d="M24 24h396M24 50h396M24 76h396M24 102h396" />
          <path
            d="M84 18v90M156 18v90M228 18v90M300 18v90M372 18v90"
            strokeDasharray="2 5"
          />
        </g>

        <g
          stroke="var(--rail-mark-stroke)"
          strokeOpacity="0.45"
          strokeWidth="1"
        >
          <path d="M48 102v5M72 102v4M96 102v5M120 102v4M144 102v5M168 102v4M192 102v5M216 102v4M240 102v5M264 102v4M288 102v5M312 102v4M336 102v5M360 102v4M384 102v5" />
        </g>

        <path
          d="M24 76h58l14-26 16 40 14-14h42l12-38 14 54 12-16h44l10-12 12 12h28l14-46 14 58 10-12h42v26H24Z"
          fill={`url(#${fillId})`}
        />
        <path
          d="M24 76h58l14-26 16 40 14-14h42l12-38 14 54 12-16h44l10-12 12 12h28l14-46 14 58 10-12h42"
          stroke="var(--primary)"
          strokeOpacity="0.58"
          strokeWidth="1.25"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <path
          d="M24 76h58l14-26 16 40 14-14h42l12-38 14 54 12-16h44l10-12 12 12h28l14-46 14 58 10-12h42"
          stroke="var(--primary)"
          strokeOpacity="0.85"
          strokeWidth="1.5"
          strokeDasharray="16 120"
          className="artwork-signal-flow"
        />

        {[
          [96, 50],
          [180, 38],
          [260, 64],
          [326, 30],
        ].map(([cx, cy]) => (
          <path
            key={`${cx}-${cy}`}
            d={`M${cx} ${cy - 4.5} ${cx + 4.5} ${cy} ${cx} ${cy + 4.5} ${cx - 4.5} ${cy}Z`}
            fill="var(--background)"
            stroke="var(--primary)"
            strokeOpacity="0.85"
            strokeWidth="1.25"
          />
        ))}
      </svg>
    </div>
  )
}

export function EmptyStateArt({
  variant,
}: {
  variant: "devices" | "activity" | "clients"
}) {
  return (
    <div aria-hidden="true" className="mb-1 flex w-full justify-center">
      <svg viewBox="0 0 220 88" fill="none" className="h-[88px] w-[220px]">
        <g stroke="var(--grid-accent)" strokeOpacity="0.16" strokeWidth="1">
          <path d="M12 44h196" strokeDasharray="2 4" />
          <path d="M110 8v72" strokeDasharray="2 4" />
        </g>

        {variant === "devices" ? (
          <>
            <rect
              x="26"
              y="22"
              width="52"
              height="36"
              rx="4"
              fill="var(--background)"
              stroke="var(--rail-mark-stroke)"
              strokeWidth="1"
            />
            <path d="M26 31h52" stroke="var(--border)" strokeWidth="1" />
            <path
              d="M36 42l5 4-5 4M45 50h12"
              stroke="var(--primary)"
              strokeOpacity="0.65"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
            <path
              d="M18 62h68"
              stroke="var(--rail-mark-stroke)"
              strokeOpacity="0.55"
              strokeWidth="1.25"
              strokeLinecap="round"
            />

            <path
              d="M78 44h64"
              stroke="var(--primary)"
              strokeOpacity="0.45"
              strokeWidth="1.25"
              strokeDasharray="4 6"
            />
            <path
              d="M110 34 120 44 110 54 100 44Z"
              fill="var(--action)"
              stroke="var(--primary)"
              strokeOpacity="0.7"
              strokeWidth="1"
            />
            <circle
              cx="110"
              cy="44"
              r="2.2"
              fill="var(--primary)"
              className="artwork-pulse-dot"
            />

            <rect
              x="142"
              y="22"
              width="52"
              height="40"
              rx="4"
              fill="var(--background)"
              stroke="var(--border)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <path
              d="M158 42h20M168 32v20"
              stroke="var(--rail-mark-stroke)"
              strokeOpacity="0.6"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
          </>
        ) : variant === "activity" ? (
          <>
            <rect
              x="28"
              y="16"
              width="164"
              height="56"
              rx="4"
              fill="var(--background)"
              stroke="var(--border)"
              strokeWidth="1"
            />
            <path
              d="M40 32h140M40 44h140M40 56h140"
              stroke="var(--grid-accent)"
              strokeOpacity="0.16"
              strokeWidth="1"
            />
            <path
              d="M40 44h48l8-11 10 22 8-11h66"
              stroke="var(--primary)"
              strokeOpacity="0.68"
              strokeWidth="1.25"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <path
              d="M110 18v52"
              stroke="var(--grid-accent)"
              strokeOpacity="0.3"
              strokeDasharray="2 3"
            />
            <path
              d="M110 38 116 44 110 50 104 44Z"
              fill="var(--action)"
              stroke="var(--primary)"
              strokeOpacity="0.75"
              strokeWidth="1"
            />
          </>
        ) : (
          <>
            <circle
              cx="110"
              cy="44"
              r="30"
              stroke="var(--grid-accent)"
              strokeOpacity="0.22"
              strokeDasharray="3 4"
            />
            <path
              d="M56 44h36M128 44h36"
              stroke="var(--grid-accent)"
              strokeOpacity="0.3"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <rect
              x="34"
              y="33"
              width="22"
              height="22"
              rx="5"
              fill="var(--background)"
              stroke="var(--rail-mark-stroke)"
              strokeWidth="1"
            />
            <rect
              x="164"
              y="33"
              width="22"
              height="22"
              rx="5"
              fill="var(--background)"
              stroke="var(--rail-mark-stroke)"
              strokeWidth="1"
              strokeDasharray="3 2"
            />
            <path
              d="M110 26 128 44 110 62 92 44Z"
              fill="var(--action)"
              stroke="var(--primary)"
              strokeOpacity="0.72"
              strokeWidth="1.25"
            />
            <circle
              cx="110"
              cy="44"
              r="5"
              fill="var(--background)"
              stroke="var(--primary)"
              strokeWidth="1.25"
            />
          </>
        )}
      </svg>
    </div>
  )
}

export function SetupStepConnector() {
  return (
    <div
      aria-hidden="true"
      className="relative flex h-6 items-center justify-center sm:justify-start sm:pl-10"
    >
      <div className="relative flex h-full flex-col items-center justify-center">
        <span className="h-full w-px bg-linear-to-b from-border via-(--grid-accent)/45 to-border" />
        <span className="absolute top-1/2 size-2.5 -translate-y-1/2 rotate-45 border border-(--primary)/70 bg-background" />
      </div>
      <span className="ml-3 font-mono text-[10px] tracking-[0.2em] text-muted-foreground/80 uppercase">
        Relay handshake
      </span>
    </div>
  )
}

export function FooterPlate() {
  const wordStrokeId = useId()
  const wordFillId = useId()

  return (
    <div
      aria-hidden="true"
      className="relative h-24 w-full overflow-hidden sm:h-28"
    >
      <svg
        viewBox="0 0 1024 96"
        preserveAspectRatio="xMidYMax meet"
        fill="none"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-20 w-full sm:h-24"
      >
        <defs>
          <linearGradient
            id={wordStrokeId}
            x1="0"
            y1="0"
            x2="0"
            y2="96"
            gradientUnits="userSpaceOnUse"
          >
            <stop
              offset="0%"
              stopColor="var(--grid-accent)"
              stopOpacity="0.28"
            />
            <stop
              offset="85%"
              stopColor="var(--grid-accent)"
              stopOpacity="0.06"
            />
            <stop
              offset="100%"
              stopColor="var(--grid-accent)"
              stopOpacity="0"
            />
          </linearGradient>
          <linearGradient
            id={wordFillId}
            x1="0"
            y1="0"
            x2="0"
            y2="96"
            gradientUnits="userSpaceOnUse"
          >
            <stop
              offset="0%"
              stopColor="var(--grid-accent)"
              stopOpacity="0.06"
            />
            <stop
              offset="100%"
              stopColor="var(--grid-accent)"
              stopOpacity="0"
            />
          </linearGradient>
        </defs>
        <text
          x="512"
          y="88"
          textAnchor="middle"
          fontFamily='Georgia, "Times New Roman", serif'
          fontSize="88"
          letterSpacing="11"
          fill={`url(#${wordFillId})`}
          stroke={`url(#${wordStrokeId})`}
          strokeWidth="1.1"
        >
          DEVICE MCP
        </text>
      </svg>
    </div>
  )
}
