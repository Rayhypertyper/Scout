import type { IncomingMessage } from "node:http";

import { z } from "zod";

import { scoutEditionFromEnvironment } from "../config/edition.js";
import { isLoopbackRequest, isSameOriginRequest } from "../config/editionSwitcher.js";
import type { AuthUser } from "./types.js";

const emailSchema = z.string().trim().min(1).max(254).email();
const forwardedHeaders = new Set([
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
]);

export function getLocalPersonalUser(
  request: IncomingMessage,
  environment: NodeJS.ProcessEnv = process.env,
): AuthUser | null {
  // Select the configured storage owner independently of login cookies so
  // this installation's existing applications and profiles stay available.
  const id = environment.SCOUT_LOCAL_USER_ID?.trim();
  const email = emailSchema.safeParse(environment.SCOUT_LOCAL_USER_EMAIL);
  const nodeEnvironment = environment.NODE_ENV?.trim().toLowerCase();

  if (!id || id.length > 255 || !email.success
    || scoutEditionFromEnvironment(environment) !== "personal"
    || nodeEnvironment === "production"
    || Object.keys(request.headers).some((name) => forwardedHeaders.has(name.toLowerCase()))
    || !isLoopbackRequest(request)
    || !isSameOriginRequest(request)) {
    return null;
  }

  const displayName = environment.SCOUT_LOCAL_USER_NAME?.trim().replace(/\s+/g, " ").slice(0, 120)
    || "Personal workspace";

  return {
    id,
    email: email.data,
    displayName,
    emailVerified: true,
    createdAt: "",
  };
}
