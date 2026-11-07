import { createAuthClient } from "better-auth/react";
import { gatewayUrl } from "./gateway.js";

export const authClient = createAuthClient({ baseURL: gatewayUrl });
export const { useSession, signIn, signOut } = authClient;
