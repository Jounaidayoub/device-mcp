import type { JWTPayload } from "jose";

export function identify(request: Request, claims: JWTPayload, resource: string) {
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  const scope = typeof claims.scope === "string" ? claims.scope : "";
  const clientId =
    typeof claims.azp === "string"
      ? claims.azp
      : typeof claims.client_id === "string"
        ? claims.client_id
        : "";
  return {
    userId: typeof claims.sub === "string" ? claims.sub : "",
    authInfo: {
      token,
      clientId,
      scopes: scope ? scope.split(" ") : [],
      expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
      resource: new URL(resource),
    },
  };
}
