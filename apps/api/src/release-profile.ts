import type { FastifyInstance } from "fastify";
import type { QueryRunner } from "./types.js";
import { errorBody } from "./types.js";

declare module "fastify" {
  interface FastifyInstance {
    firstRelease: boolean;
  }
}

// Keep the existing internal acceptance environment distinct from the first release.
export function firstReleaseEnabled(profile = process.env.MEDBOX_RELEASE_PROFILE): boolean {
  if (profile === undefined || profile === "internal") return false;
  if (profile === "first") return true;
  throw new Error("Invalid MEDBOX_RELEASE_PROFILE");
}

export const disabled = errorBody("FORBIDDEN", "首发版本未开放此功能");

export function registerReleaseProfile(app: FastifyInstance, firstRelease: boolean): void {
  app.decorate("firstRelease", firstRelease);
  if (!firstRelease) return;
  // Match the route selected by Fastify, independent of query strings and request headers.
  app.addHook("onRequest", async (request, reply) => {
    const route = request.routeOptions.url;
    if (!route) return;
    const group = route.split("/")[3];
    if (["recognitions", "care-profiles", "medication-plans", "dose-occurrences",
      "notification-preferences", "notifications"].includes(group ?? "") ||
      route === "/api/v1/families/:familyId/switch" ||
      route === "/api/v1/backups/preview" || route === "/api/v1/backups/restore" ||
      (route.endsWith("/recognition-evidence") && request.method !== "GET")) {
      return reply.code(403).send(disabled);
    }
  });
}

// Serialize first-family creation and invite acceptance for the same user.
// A separate query after acquiring the lock sees a concurrent commit under READ COMMITTED.
export async function canJoinFirstFamily(tx: QueryRunner, userId: string, target?: string): Promise<boolean> {
  const locked = await tx.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
  if (locked.rows.length !== 1) return false;
  const existing = await tx.query<{ family_id: string }>("SELECT family_id FROM family_members WHERE user_id = $1", [userId]);
  return existing.rows.length === 0 || (target !== undefined && existing.rows.length === 1 && existing.rows[0]?.family_id === target);
}
