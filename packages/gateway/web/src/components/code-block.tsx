import { useMemo, useState } from "react"
import { ChevronRightIcon } from "lucide-react"

import { CopyButton } from "@/components/page-chrome"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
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
  string: "text-syntax-string",
  keyword: "text-syntax-keyword font-medium",
  literal: "text-syntax-boolean",
  number: "text-syntax-number",
  property: "text-syntax-key",
  call: "text-syntax-key",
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
  const lineCount = useMemo(() => code.split("\n").length, [code])
  const tokens = useMemo(() => {
    if (!open || language === "text") return null
    return language === "js" ? tokenizeJs(code) : tokenizeJson(code)
  }, [code, language, open])

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn(
        "overflow-hidden rounded-lg border",
        tone === "error"
          ? "border-destructive/30 bg-destructive/5"
          : "border-border bg-code-bg"
      )}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-xs font-medium text-foreground transition-opacity hover:opacity-80">
          <ChevronRightIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-panel-open:rotate-90"
          />
          <span>{label}</span>
          <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">
            {language === "text"
              ? `${code.length} chars`
              : `${lineCount} ${lineCount === 1 ? "line" : "lines"}`}
          </span>
        </CollapsibleTrigger>
        {open ? (
          <CopyButton
            value={code}
            label="Copy"
            copiedLabel="Copied"
            fallbackLabel={`${label} to copy`}
            size="xs"
            variant="ghost"
          />
        ) : null}
      </div>
      <CollapsibleContent
        className={cn(
          "border-t bg-code-bg",
          tone === "error" ? "border-destructive/20" : "border-border"
        )}
      >
        <pre className="max-h-96 overflow-auto p-3 font-mono text-xs leading-relaxed">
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
      </CollapsibleContent>
    </Collapsible>
  )
}
