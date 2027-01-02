import { useId } from "react"

import { cn } from "@/lib/utils"

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-4 shrink-0", className)}
    >
      <path
        d="M2.5 12h3.75M17.75 12h3.75"
        stroke="currentColor"
        strokeOpacity="0.6"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M12 4.25 19.75 12 12 19.75 4.25 12Z"
        stroke="currentColor"
        strokeWidth="1.6"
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
      className="size-[9px] text-rail-mark"
    >
      <path d="M4.5 0v9M0 4.5h9" stroke="currentColor" strokeWidth="1" />
    </svg>
  )
  return (
    <div
      aria-hidden="true"
      className={cn("pointer-events-none absolute inset-0 z-10", className)}
    >
      <span className="absolute -top-px -left-px -translate-x-1/2 -translate-y-1/2">
        {plus}
      </span>
      <span className="absolute -top-px -right-px translate-x-1/2 -translate-y-1/2">
        {plus}
      </span>
      <span className="absolute -bottom-px -left-px -translate-x-1/2 translate-y-1/2">
        {plus}
      </span>
      <span className="absolute -right-px -bottom-px translate-x-1/2 translate-y-1/2">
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
            <stop offset="0%" stopColor="var(--foreground)" stopOpacity="0.14" />
            <stop offset="100%" stopColor="var(--foreground)" stopOpacity="0" />
          </linearGradient>
        </defs>

        <g stroke="var(--grid-line)" strokeWidth="1">
          <path d="M24 24h396M24 50h396M24 76h396M24 102h396" />
          <path
            d="M84 18v90M156 18v90M228 18v90M300 18v90M372 18v90"
            strokeDasharray="2 5"
          />
        </g>

        <g stroke="var(--rail-mark)" strokeOpacity="0.55" strokeWidth="1">
          <path d="M48 102v5M72 102v4M96 102v5M120 102v4M144 102v5M168 102v4M192 102v5M216 102v4M240 102v5M264 102v4M288 102v5M312 102v4M336 102v5M360 102v4M384 102v5" />
        </g>

        <path
          d="M24 76h58l14-26 16 40 14-14h42l12-38 14 54 12-16h44l10-12 12 12h28l14-46 14 58 10-12h42v26H24Z"
          fill={`url(#${fillId})`}
        />
        <path
          d="M24 76h58l14-26 16 40 14-14h42l12-38 14 54 12-16h44l10-12 12 12h28l14-46 14 58 10-12h42"
          stroke="var(--foreground)"
          strokeOpacity="0.32"
          strokeWidth="1.2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <path
          d="M24 76h58l14-26 16 40 14-14h42l12-38 14 54 12-16h44l10-12 12 12h28l14-46 14 58 10-12h42"
          stroke="var(--foreground)"
          strokeOpacity="0.72"
          strokeWidth="1.4"
          strokeDasharray="18 120"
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
            d={`M${cx} ${cy - 4} ${cx + 4} ${cy} ${cx} ${cy + 4} ${cx - 4} ${cy}Z`}
            fill="var(--background)"
            stroke="var(--foreground)"
            strokeOpacity="0.65"
            strokeWidth="1.15"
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
        <g stroke="var(--grid-line)" strokeWidth="1">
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
              fill="var(--card)"
              stroke="var(--rail-mark)"
              strokeWidth="1"
            />
            <path d="M26 31h52" stroke="var(--border)" strokeWidth="1" />
            <path
              d="M36 42l5 4-5 4M45 50h12"
              stroke="var(--foreground)"
              strokeOpacity="0.72"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
            <path
              d="M18 62h68"
              stroke="var(--rail-mark)"
              strokeOpacity="0.7"
              strokeWidth="1.25"
              strokeLinecap="round"
            />

            <path
              d="M78 44h64"
              stroke="var(--rail-mark)"
              strokeWidth="1.15"
              strokeDasharray="4 5"
            />
            <path
              d="M110 34 120 44 110 54 100 44Z"
              fill="var(--muted)"
              stroke="var(--foreground)"
              strokeOpacity="0.75"
              strokeWidth="1.1"
            />
            <circle
              cx="110"
              cy="44"
              r="2.2"
              fill="var(--foreground)"
              className="artwork-pulse-dot"
            />

            <rect
              x="142"
              y="22"
              width="52"
              height="40"
              fill="var(--card)"
              stroke="var(--border)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <path
              d="M158 42h20M168 32v20"
              stroke="var(--rail-mark)"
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
              fill="var(--card)"
              stroke="var(--border)"
              strokeWidth="1"
            />
            <path
              d="M40 32h140M40 44h140M40 56h140"
              stroke="var(--grid-line)"
              strokeWidth="1"
            />
            <path
              d="M40 44h48l8-11 10 22 8-11h66"
              stroke="var(--foreground)"
              strokeOpacity="0.68"
              strokeWidth="1.25"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <path
              d="M110 18v52"
              stroke="var(--rail-mark)"
              strokeOpacity="0.45"
              strokeDasharray="2 3"
            />
            <path
              d="M110 38 116 44 110 50 104 44Z"
              fill="var(--card)"
              stroke="var(--foreground)"
              strokeOpacity="0.75"
              strokeWidth="1.1"
            />
          </>
        ) : (
          <>
            <circle
              cx="110"
              cy="44"
              r="30"
              stroke="var(--border)"
              strokeDasharray="3 4"
            />
            <path
              d="M56 44h36M128 44h36"
              stroke="var(--rail-mark)"
              strokeOpacity="0.65"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <rect
              x="34"
              y="33"
              width="22"
              height="22"
              fill="var(--card)"
              stroke="var(--rail-mark)"
              strokeWidth="1"
            />
            <rect
              x="164"
              y="33"
              width="22"
              height="22"
              fill="var(--card)"
              stroke="var(--border)"
              strokeWidth="1"
              strokeDasharray="3 2"
            />
            <path
              d="M110 26 128 44 110 62 92 44Z"
              fill="var(--muted)"
              stroke="var(--foreground)"
              strokeOpacity="0.72"
              strokeWidth="1.15"
            />
            <circle
              cx="110"
              cy="44"
              r="4.5"
              fill="var(--card)"
              stroke="var(--foreground)"
              strokeWidth="1.2"
            />
          </>
        )}
      </svg>
    </div>
  )
}

export function FooterPlate() {
  const wordStrokeId = useId()
  const wordFillId = useId()

  return (
    <div
      aria-hidden="true"
      className="workspace-hatch-band relative h-24 w-full overflow-hidden border-b border-rail-line sm:h-28"
    >
      <svg
        viewBox="0 0 1152 96"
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
            <stop offset="0%" stopColor="var(--rail-mark)" stopOpacity="0.5" />
            <stop offset="85%" stopColor="var(--rail-mark)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--rail-mark)" stopOpacity="0" />
          </linearGradient>
          <linearGradient
            id={wordFillId}
            x1="0"
            y1="0"
            x2="0"
            y2="96"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="var(--foreground)" stopOpacity="0.06" />
            <stop offset="100%" stopColor="var(--foreground)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <text
          x="576"
          y="84"
          textAnchor="middle"
          fontFamily='Georgia, "Iowan Old Style", "Times New Roman", serif'
          fontSize="82"
          letterSpacing="12"
          fill={`url(#${wordFillId})`}
          stroke={`url(#${wordStrokeId})`}
          strokeWidth="1"
        >
          DEVICE MCP
        </text>
      </svg>
    </div>
  )
}
