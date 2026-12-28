import type { JWTPayload } from "jose";
import { z } from "zod";

const optionalString = z.string().optional().catch(undefined);
const mcpClaims = z.object({
  sub: optionalString,
  scope: optionalString,
  azp: optionalString,
  client_id: optionalString,
  exp: z.number().optional().catch(undefined),
});

export function identify(request: Request, claims: JWTPayload, resource: string) {
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  const { sub, scope, azp, client_id, exp } = mcpClaims.parse(claims);
  return {
    userId: sub ?? "",
    oauthAppId: azp,
    authInfo: {
      token,
      clientId: azp ?? client_id ?? "",
      scopes: scope ? scope.split(" ") : [],
      expiresAt: exp,
      resource: new URL(resource),
    },
  };
}
