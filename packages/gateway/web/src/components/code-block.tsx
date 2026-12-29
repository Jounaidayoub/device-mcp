import { useMemo, useState } from "react"
import { Check, ChevronRight, Copy } from "lucide-react"

import { cn } from "@/lib/utils"

type TokenKind =
  | "plain"
  | "comment"
  | "string"
  | "keyword"
  | "literal"
  | "number"
  | "property"
  | "call"

interface Token {
  kind: TokenKind
  text: string
}

const JS_KEYWORDS = new Set([
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "do",
  "else",
  "export",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "let",
  "new",
  "of",
  "return",
  "switch",
  "throw",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "yield",
])

const JS_LITERALS = new Set(["true", "false", "null", "undefined"])

const JS_TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g

function tokenizeJs(code: string): Token[] {
  const tokens: Token[] = []
  let lastIndex = 0
  JS_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = JS_TOKEN_RE.exec(code)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: "plain", text: code.slice(lastIndex, match.index) })
    }
    const text = match[0]
    let kind: TokenKind = "plain"
    if (text.startsWith("//") || text.startsWith("/*")) {
      kind = "comment"
    } else if (
      text.startsWith('"') ||
      text.startsWith("'") ||
      text.startsWith("`")
    ) {
      kind = "string"
    } else if (/^\d/.test(text)) {
      kind = "number"
    } else if (JS_KEYWORDS.has(text)) {
      kind = "keyword"
    } else if (JS_LITERALS.has(text)) {
      kind = "literal"
    } else {
      const next = code.slice(match.index + text.length).trimStart()
      if (next.startsWith("(")) {
        kind = "call"
      } else if (code[match.index - 1] === ".") {
        kind = "property"
      }
    }
    tokens.push({ kind, text })
    lastIndex = match.index + text.length
  }
  if (lastIndex < code.length) {
    tokens.push({ kind: "plain", text: code.slice(lastIndex) })
  }
  return tokens
}

const JSON_TOKEN_RE =
  /("(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g

function tokenizeJson(code: string): Token[] {
  const tokens: Token[] = []
  let lastIndex = 0
  JSON_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = JSON_TOKEN_RE.exec(code)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: "plain", text: code.slice(lastIndex, match.index) })
    }
    const text = match[0]
    let kind: TokenKind
    if (text.startsWith('"')) {
      const after = code.slice(match.index + text.length).trimStart()
      kind = after.startsWith(":") ? "property" : "string"
    } else if (text === "true" || text === "false" || text === "null") {
      kind = "literal"
    } else {
      kind = "number"
    }
    tokens.push({ kind, text })
    lastIndex = match.index + text.length
  }
  if (lastIndex < code.length) {
    tokens.push({ kind: "plain", text: code.slice(lastIndex) })
  }
  return tokens
}

const tokenClasses: Record<TokenKind, string> = {
  plain: "text-foreground",
  comment: "text-muted-foreground italic",
  string: "text-emerald-700 dark:text-emerald-400",
  keyword: "text-violet-700 dark:text-violet-400 font-medium",
  literal: "text-amber-700 dark:text-amber-400",
  number: "text-sky-700 dark:text-sky-400",
  property: "text-sky-800 dark:text-sky-300",
  call: "text-indigo-700 dark:text-indigo-300",
}

export function formatPayload(value: unknown): {
  code: string
  language: "json" | "text"
} {
  if (typeof value === "string") {
    return { code: value, language: "text" }
  }
  try {
    return { code: JSON.stringify(value, null, 2), language: "json" }
  } catch {
    return { code: String(value), language: "text" }
  }
}

export function CollapsibleCodeBlock({
  label,
  code,
  language = "js",
  tone = "default",
  defaultOpen = false,
}: {
  label: string
  code: string
  language?: "js" | "json" | "text"
  tone?: "default" | "error"
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const [copied, setCopied] = useState(false)
  const lineCount = useMemo(() => code.split("\n").length, [code])
  const tokens = useMemo(() => {
    if (!open || language === "text") return null
    return language === "js" ? tokenizeJs(code) : tokenizeJson(code)
  }, [code, language, open])

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div
      className={cn(
        "overflow-hidden rounded-md border",
        tone === "error"
          ? "border-destructive/30 bg-destructive/5"
          : "border-border bg-muted/35"
      )}
    >
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-foreground/85 transition-colors hover:text-foreground"
        >
          <ChevronRight
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-90"
            )}
          />
          <span>{label}</span>
          <span className="font-mono text-[11px] font-normal text-muted-foreground">
            {language === "text"
              ? `${code.length} chars`
              : `${lineCount} ${lineCount === 1 ? "line" : "lines"}`}
          </span>
        </button>
        {open && (
          <button
            type="button"
            onClick={copyCode}
            aria-label={`Copy ${label.toLowerCase()}`}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {copied ? (
              <>
                <Check className="size-3" />
                Copied
              </>
            ) : (
              <>
                <Copy className="size-3" />
                Copy
              </>
            )}
          </button>
        )}
      </div>
      {open && (
        <div className="border-t border-border/70 bg-background/80">
          <pre className="max-h-96 overflow-auto p-3 font-mono text-[12px] leading-relaxed">
            <code>
              {tokens
                ? tokens.map((token, index) => (
                    <span key={index} className={tokenClasses[token.kind]}>
                      {token.text}
                    </span>
                  ))
                : code}
            </code>
          </pre>
        </div>
      )}
    </div>
  )
}
