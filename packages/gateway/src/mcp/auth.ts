import { createResourceServerChallenge } from "@better-auth/oauth-provider";
import { APIError } from "better-auth/api";
import {
  getDpopJktFromPayload,
  verifyJwsAccessToken,
} from "better-auth/oauth2";
import { errors as joseErrors } from "jose";
import type { JWTPayload } from "jose";
import type { createAuth } from "../auth";

type Auth = ReturnType<typeof createAuth>;

interface Options {
  resource: string;
  issuer: string;
}

const jwksCacheKey = {};

const jwksInfrastructureCodes = new Set<string>([
  joseErrors.JWKSTimeout.code,
  joseErrors.JWKSInvalid.code,
  joseErrors.JWKSMultipleMatchingKeys.code,
]);

function toAuthError(error: unknown): unknown {
  const invalid = () =>
    new APIError("UNAUTHORIZED", { message: "invalid access token" });
  if (error instanceof joseErrors.JWTExpired) {
    return new APIError("UNAUTHORIZED", { message: "token expired" });
  }
  if (
    error instanceof joseErrors.JOSEError &&
    !jwksInfrastructureCodes.has(error.code)
  ) {
    return invalid();
  }
  if (error instanceof TypeError) return invalid();
  return error;
}

function challengeResponse(error: unknown, resource: string): Response {
  const challenge = createResourceServerChallenge(error, resource);
  if (!challenge) throw error;
  const headers = new Headers(challenge.headers);
  headers.set("Content-Type", "application/json");
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32000, message: challenge.message },
      id: null,
    }),
    { status: challenge.statusCode, headers },
  );
}

export function requireMcpAuthInProcess(
  auth: Auth,
  handler: (request: Request, claims: JWTPayload) => Response | Promise<Response>,
  options: Options,
) {
  return async (request: Request): Promise<Response> => {
    const match = /^Bearer ([^\s]+)$/.exec(
      request.headers.get("authorization") ?? "",
    );
    if (!match) {
      return challengeResponse(
        new APIError("UNAUTHORIZED", { message: "missing bearer token" }),
        options.resource,
      );
    }
    let claims: JWTPayload;
    try {
      claims = await verifyJwsAccessToken(match[1]!, {
        jwksFetch: async () => auth.api.getJwks(),
        jwksCacheKey,
        verifyOptions: {
          issuer: options.issuer,
          audience: options.resource,
          requiredClaims: ["azp"],
        },
      });
      if (getDpopJktFromPayload(claims)) {
        throw new APIError("UNAUTHORIZED", {
          message: "DPoP-bound tokens are not supported",
        });
      }
    } catch (error) {
      return challengeResponse(toAuthError(error), options.resource);
    }
    return handler(request, claims);
  };
}
