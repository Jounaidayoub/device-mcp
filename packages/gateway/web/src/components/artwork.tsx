import { useId, type JSX } from "react"

import { cn } from "@/lib/utils"

export type HeaderArtVariant =
  "devices" | "activity" | "clients" | "setup" | "device"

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

function DevicesHeaderSvg() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 420 120"
      fill="none"
      className="h-full w-full"
    >
      <g stroke="var(--grid-accent)" strokeOpacity="0.24" strokeWidth="1">
        <path d="M0 60h420" strokeDasharray="2 6" />
        <path d="M120 10v100M250 10v100M365 10v100" strokeOpacity="0.14" />
        <circle cx="250" cy="60" r="36" strokeDasharray="3 5" />
        <circle cx="250" cy="60" r="64" strokeOpacity="0.16" />
        <circle
          cx="250"
          cy="60"
          r="96"
          strokeOpacity="0.09"
          strokeDasharray="2 6"
        />
      </g>

      <g stroke="var(--grid-accent)" strokeOpacity="0.34" strokeWidth="1">
        <path d="M148 34h46l18 18h20" />
        <path d="M132 86h64l18-18h18" />
        <path d="M268 60h66" />
      </g>

      <path
        d="M148 34h46l18 18h20M268 60h66"
        stroke="var(--primary)"
        strokeOpacity="0.55"
        strokeWidth="1.25"
        strokeDasharray="6 14"
        className="artwork-signal-flow"
      />

      <g>
        <rect
          x="104"
          y="22"
          width="44"
          height="24"
          rx="3"
          fill="var(--card)"
          stroke="var(--rail-mark-stroke)"
          strokeWidth="1"
        />
        <path
          d="M113 31l4 3-4 3M121 37h7"
          stroke="var(--grid-accent)"
          strokeOpacity="0.6"
          strokeWidth="1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle
          cx="140"
          cy="29"
          r="1.5"
          fill="var(--success)"
          fillOpacity="0.7"
        />
      </g>

      <g>
        <rect
          x="88"
          y="74"
          width="44"
          height="24"
          rx="3"
          fill="var(--card)"
          stroke="var(--border)"
          strokeWidth="1"
        />
        <path
          d="M96 86h28"
          stroke="var(--rail-mark-stroke)"
          strokeOpacity="0.6"
          strokeWidth="1"
          strokeDasharray="2 3"
        />
      </g>

      <g>
        <rect
          x="334"
          y="40"
          width="60"
          height="40"
          rx="4"
          fill="var(--card)"
          stroke="var(--rail-mark-stroke)"
          strokeWidth="1"
        />
        <path
          d="M344 52h40M344 60h26M344 68h18"
          stroke="var(--grid-accent)"
          strokeOpacity="0.35"
          strokeWidth="1"
        />
        <path
          d="M380 65l4 4-4 4-4-4Z"
          fill="var(--action)"
          stroke="var(--primary)"
          strokeOpacity="0.7"
          strokeWidth="1"
        />
      </g>

      <g>
        <path
          d="M250 40 270 60 250 80 230 60Z"
          fill="var(--action)"
          fillOpacity="0.85"
          stroke="var(--primary)"
          strokeOpacity="0.75"
          strokeWidth="1.25"
        />
        <path
          d="M250 51 259 60 250 69 241 60Z"
          fill="var(--primary)"
          fillOpacity="0.85"
        />
      </g>

      <g stroke="var(--rail-mark-stroke)" strokeOpacity="0.5" strokeWidth="1">
        <path d="M180 15v8M176 19h8" />
        <path d="M312 96v8M308 100h8" />
      </g>
    </svg>
  )
}

function ActivityHeaderSvg() {
  const fillId = useId()
  return (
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

      <g stroke="var(--rail-mark-stroke)" strokeOpacity="0.45" strokeWidth="1">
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
  )
}

function ClientsHeaderSvg() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 420 120"
      fill="none"
      className="h-full w-full"
    >
      <g stroke="var(--grid-accent)" strokeOpacity="0.18" strokeWidth="1">
        <circle cx="290" cy="60" r="28" />
        <circle cx="290" cy="60" r="52" strokeDasharray="3 5" />
        <circle cx="290" cy="60" r="82" strokeOpacity="0.11" />
        <path d="M120 60h300" strokeDasharray="2 6" />
        <path d="M290 2v116" strokeDasharray="2 6" strokeOpacity="0.14" />
      </g>

      <g stroke="var(--grid-accent)" strokeOpacity="0.34" strokeWidth="1">
        <path d="M196 30 274 52" />
        <path d="M206 94 274 68" />
        <path d="M366 28 308 50" />
        <path d="M364 92 308 70" />
      </g>

      <g>
        <path
          d="M290 36 314 60 290 84 266 60Z"
          fill="var(--action)"
          stroke="var(--primary)"
          strokeOpacity="0.72"
          strokeWidth="1.25"
        />
        <circle
          cx="290"
          cy="60"
          r="8"
          fill="var(--background)"
          stroke="var(--primary)"
          strokeWidth="1.25"
        />
        <path d="M290 56v8M286 60h8" stroke="var(--primary)" strokeWidth="1" />
      </g>

      {[
        [182, 26],
        [192, 96],
        [378, 24],
        [376, 94],
      ].map(([cx, cy]) => (
        <g key={`${cx}-${cy}`}>
          <rect
            x={cx - 11}
            y={cy - 11}
            width="22"
            height="22"
            rx="5"
            fill="var(--card)"
            stroke="var(--rail-mark-stroke)"
            strokeOpacity="0.75"
            strokeWidth="1"
          />
          <circle
            cx={cx}
            cy={cy}
            r="3"
            fill="var(--grid-accent)"
            fillOpacity="0.55"
          />
        </g>
      ))}
    </svg>
  )
}

function SetupHeaderSvg() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 420 120"
      fill="none"
      className="h-full w-full"
    >
      <g stroke="var(--grid-accent)" strokeOpacity="0.16" strokeWidth="1">
        <path d="M0 60h420" strokeDasharray="3 5" />
        <path d="M126 14v92M246 14v92M366 14v92" strokeOpacity="0.12" />
      </g>

      <g>
        <rect
          x="74"
          y="36"
          width="88"
          height="48"
          rx="5"
          fill="var(--card)"
          stroke="var(--rail-mark-stroke)"
          strokeWidth="1"
        />
        <path d="M74 47h88" stroke="var(--border)" strokeWidth="1" />
        <path
          d="M88 60l6 5-6 5M100 70h16"
          stroke="var(--primary)"
          strokeOpacity="0.75"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      <path
        d="M162 60h62M268 60h56"
        stroke="var(--grid-accent)"
        strokeOpacity="0.38"
        strokeWidth="1"
      />
      <path
        d="M162 60h62M268 60h56"
        stroke="var(--primary)"
        strokeOpacity="0.8"
        strokeWidth="1.25"
        strokeDasharray="6 10"
        className="artwork-signal-flow"
      />

      <path
        d="M246 38 268 60 246 82 224 60Z"
        fill="var(--action)"
        stroke="var(--primary)"
        strokeOpacity="0.75"
        strokeWidth="1.25"
      />
      <path
        d="M246 50 256 60 246 70 236 60Z"
        fill="var(--primary)"
        fillOpacity="0.8"
      />

      <g>
        <rect
          x="324"
          y="34"
          width="68"
          height="52"
          rx="6"
          fill="var(--card)"
          stroke="var(--rail-mark-stroke)"
          strokeWidth="1"
        />
        <path
          d="M340 50h36M340 60h24M340 70h18"
          stroke="var(--grid-accent)"
          strokeOpacity="0.45"
          strokeWidth="1"
        />
        <circle
          cx="378"
          cy="46"
          r="2.2"
          fill="var(--success)"
          fillOpacity="0.8"
        />
      </g>

      <g stroke="var(--rail-mark-stroke)" strokeOpacity="0.5" strokeWidth="1">
        <path d="M204 20v8M200 24h8" />
        <path d="M294 92v8M290 96h8" />
      </g>
    </svg>
  )
}

function DeviceHeaderSvg() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 420 120"
      fill="none"
      className="h-full w-full"
    >
      <g stroke="var(--grid-accent)" strokeOpacity="0.18" strokeWidth="1">
        <circle cx="316" cy="60" r="26" />
        <circle cx="316" cy="60" r="44" strokeDasharray="3 5" />
        <circle cx="316" cy="60" r="68" strokeOpacity="0.1" />
        <path d="M180 60h220M316 0v120" strokeDasharray="2 6" />
      </g>

      <g stroke="var(--primary)" strokeOpacity="0.5" strokeWidth="1.25">
        <path d="M288 30h-10v10M344 30h10v10M288 90h-10V80M344 90h10V80" />
      </g>

      <path
        d="M316 42 334 60 316 78 298 60Z"
        fill="var(--action)"
        stroke="var(--primary)"
        strokeOpacity="0.72"
        strokeWidth="1.25"
      />
      <circle
        cx="316"
        cy="60"
        r="4.5"
        fill="var(--primary)"
        fillOpacity="0.88"
      />
    </svg>
  )
}

const headerArtMap: Record<HeaderArtVariant, () => JSX.Element> = {
  devices: DevicesHeaderSvg,
  activity: ActivityHeaderSvg,
  clients: ClientsHeaderSvg,
  setup: SetupHeaderSvg,
  device: DeviceHeaderSvg,
}

export function HeaderBackdrop({ variant }: { variant: HeaderArtVariant }) {
  const Art = headerArtMap[variant]
  return (
    <div aria-hidden="true" className="page-header-plate hidden sm:block">
      <Art />
    </div>
  )
}

export function GatewayBridgeBanner({
  variant,
}: {
  variant: "auth" | "pair" | "consent"
}) {
  return (
    <div
      aria-hidden="true"
      className="relative border-b border-border/70 bg-background/45 px-(--card-spacing) pt-2.5 pb-3"
    >
      <svg
        viewBox="0 0 420 68"
        fill="none"
        className="mx-auto block h-auto w-full max-w-md"
      >
        <g stroke="var(--grid-accent)" strokeOpacity="0.16" strokeWidth="1">
          <path d="M8 34h404" strokeDasharray="2 5" />
          <path d="M68 8v52M210 4v60M352 8v52" strokeOpacity="0.1" />
        </g>

        <g
          stroke="var(--rail-mark-stroke)"
          strokeOpacity="0.45"
          strokeWidth="1"
        >
          <path d="M18 14h6M21 11v6" />
          <path d="M396 54h6M399 51v6" />
        </g>

        <g>
          <rect
            x="40"
            y="14"
            width="56"
            height="40"
            rx="4"
            fill="var(--card)"
            stroke="var(--rail-mark-stroke)"
            strokeWidth="1"
          />
          <path d="M40 23h56" stroke="var(--border)" strokeWidth="1" />
          <path
            d="M52 33l5 4.5-5 4.5M61 42h14"
            stroke="var(--primary)"
            strokeOpacity="0.82"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx="48"
            cy="18.5"
            r="1.25"
            fill="var(--grid-accent)"
            fillOpacity="0.5"
          />
          <circle
            cx="53"
            cy="18.5"
            r="1.25"
            fill="var(--grid-accent)"
            fillOpacity="0.35"
          />
        </g>

        <path
          d="M96 34h88M236 34h88"
          stroke="var(--grid-accent)"
          strokeOpacity="0.32"
          strokeWidth="1"
        />
        <path
          d="M96 34h88M236 34h88"
          stroke="var(--primary)"
          strokeOpacity="0.88"
          strokeWidth="1.5"
          strokeDasharray="8 16"
          className="artwork-signal-flow"
        />

        <path
          d="M140 30l4 4-4 4-4-4Z"
          fill="var(--background)"
          stroke="var(--rail-mark-stroke)"
          strokeWidth="1"
        />
        <path
          d="M280 30l4 4-4 4-4-4Z"
          fill="var(--background)"
          stroke="var(--rail-mark-stroke)"
          strokeWidth="1"
        />

        <g>
          <circle
            cx="210"
            cy="34"
            r="24"
            stroke="var(--grid-accent)"
            strokeOpacity="0.22"
            strokeDasharray="2 4"
          />
          <path
            d="M210 14 230 34 210 54 190 34Z"
            fill="var(--action)"
            stroke="var(--primary)"
            strokeOpacity="0.85"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          {variant === "consent" ? (
            <path
              d="M204 34l4.2 4.2L216.5 29"
              stroke="var(--primary)"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : variant === "pair" ? (
            <path
              d="M204 31h12M204 37h8"
              stroke="var(--primary)"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          ) : (
            <path
              d="M210 26.5 217.5 34 210 41.5 202.5 34Z"
              fill="var(--primary)"
              fillOpacity="0.9"
            />
          )}
        </g>

        <g>
          <rect
            x="324"
            y="14"
            width="56"
            height="40"
            rx="6"
            fill="var(--card)"
            stroke="var(--rail-mark-stroke)"
            strokeWidth="1"
          />
          <circle
            cx="352"
            cy="34"
            r="9.5"
            stroke="var(--grid-accent)"
            strokeOpacity="0.55"
            strokeWidth="1"
            strokeDasharray="2 2.5"
          />
          <path
            d="M352 27.5v13M345.5 34h13"
            stroke="var(--primary)"
            strokeOpacity="0.8"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </g>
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
      className="relative h-36 w-full overflow-hidden sm:h-44"
    >
      <div className="relative z-10 flex flex-col items-center gap-2 pt-7 sm:pt-8">
        <div className="flex w-full max-w-sm items-center justify-center gap-3 px-4">
          <span className="h-px flex-1 bg-linear-to-r from-transparent to-border" />
          <span className="size-1.5 rotate-45 border border-(--rail-mark-stroke) bg-background" />
          <span className="inline-flex items-center gap-2 font-mono text-[11px] tracking-[0.22em] text-muted-foreground uppercase">
            <BrandMark className="size-3.5 text-primary/90" />
            Device MCP
          </span>
          <span className="size-1.5 rotate-45 border border-(--rail-mark-stroke) bg-background" />
          <span className="h-px flex-1 bg-linear-to-l from-transparent to-border" />
        </div>
        <p className="font-mono text-[10px] tracking-[0.26em] text-muted-foreground/75 uppercase">
          Local-to-agent gateway
        </p>
      </div>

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
