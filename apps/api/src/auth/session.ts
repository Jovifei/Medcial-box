// 会话令牌与认证 preHandler：
// - 明文令牌由 crypto.randomBytes 生成，仅在登录响应出现一次；
// - 数据库只存 sha256 哈希与过期时间；
// - 每个受保护请求在 preHandler 中解析 Bearer 令牌并注入 request.auth。
import { disabled } from "../release-profile.js";
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiErrorBody, AuthContext, Database } from "../types.js";
import { errorBody, toIso } from "../types.js";
import {
  asMemberRole,

} from "../repositories/families.js";

import { findMembershipInFamily, listFamilyContextsByUserId } from "../repositories/family-context.js";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天

declare module "fastify" {
  interface FastifyContextConfig {
    localTrialMarker?: boolean;
  }
  interface FastifyRequest {
    auth: AuthContext | null;
    /**
     * Set only for export requests whose family scope failed the per-request
     * membership re-check. The export route may answer 403 for a snapshot the
     * caller still owns under that family; every other case keeps the 404.
     */
    familyScopeRejection: {
      candidateFamilyId: string;
      body: ApiErrorBody;
    } | null;
  }
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface IssuedSession {
  token: string;
  expiresAt: Date;
}

/** Issue a fresh opaque token and persist only its sha256 hash. */
export async function issueSessionToken(
  database: Database,
  userId: string,
  now: Date = new Date(),
): Promise<IssuedSession> {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  const memberships = await listFamilyContextsByUserId(database, userId);
  const familyId = memberships.length === 1 ? memberships[0].family_id : null;
  await database.query(
    "INSERT INTO sessions (user_id, token_hash, expires_at, active_family_id) VALUES ($1, $2, $3, $4)",
    [userId, sha256Hex(token), expiresAt, familyId],
  );
  return { token, expiresAt };
}

/** Revoke one bearer token by deleting only its stored hash. */
export async function revokeSessionToken(
  database: Database,
  token: string,
): Promise<void> {
  await database.query("DELETE FROM sessions WHERE token_hash = $1", [sha256Hex(token)]);
}

export function parseBearerToken(header: string | undefined): string | null {
  if (header === undefined) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

const PUBLIC_PATHS = new Set<string>([
  "/api/v1/auth/wechat",
  "/api/v1/auth/device-links",
  "/api/v1/auth/device-links/exchange",
  "/api/v1/health/live",
  "/api/v1/health/ready",
]);

function isPublicPath(path: string): boolean {
  return PUBLIC_PATHS.has(path);
}

interface SessionLookupRow {
  id: string;
  user_id: string;
  expires_at: Date | string;
  active_family_id: string | null;
}

export async function registerAuth(
  app: FastifyInstance,
  database: Database,
): Promise<void> {
  app.decorateRequest("auth", null);
  app.decorateRequest("familyScopeRejection", null);
  app.addHook("preHandler", async (request, reply) => authenticateRequest(request, reply, database));
}

/** Authenticate on demand. Large-body routes call this from onRequest so
 * unauthenticated requests are rejected before Fastify parses their payload. */
export async function authenticateRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database,
): Promise<void> {
  if (request.auth !== null) return;
  const path = request.url.split("?")[0] ?? request.url;
  if (isPublicPath(path) || (
    request.method === "GET" &&
    path === "/api/v1/health/local-app-trial" &&
    request.routeOptions.config.localTrialMarker === true
  )) return;

  const token = parseBearerToken(request.headers.authorization);
  if (token === null) {
    reply.code(401).send(errorBody("UNAUTHORIZED", "缺少登录凭据，请先登录"));
    return;
  }

  const sessions = await database.query<SessionLookupRow>(
    "SELECT id, user_id, expires_at, active_family_id FROM sessions WHERE token_hash = $1",
    [sha256Hex(token)],
  );
  const session = sessions.rows[0];
  if (session === undefined) {
    reply.code(401).send(errorBody("UNAUTHORIZED", "登录状态无效，请重新登录"));
    return;
  }
  if (new Date(toIso(session.expires_at)).getTime() <= Date.now()) {
    reply.code(401).send(errorBody("SESSION_EXPIRED", "登录已过期，请重新登录"));
    return;
  }

  // 成员关系每次请求都查库：owner 移除成员后其会话立即失去家庭数据访问。
  const requestedFamily = request.headers["x-family-id"];
  if (requestedFamily !== undefined && (typeof requestedFamily !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedFamily))) {
    reply.code(400).send(errorBody("VALIDATION_ERROR", "家庭标识格式不正确")); return;
  }
  // Explicit request scope freezes in-flight writes to their original family.
  // Selection remains session-scoped; every supplied scope is reauthorized.
  if (request.server.firstRelease && requestedFamily && requestedFamily !== session.active_family_id) {
    reply.code(403).send(disabled);
    return;
  }
  const familyId = requestedFamily ?? session.active_family_id;
  const membership = familyId ? await findMembershipInFamily(database, session.user_id, familyId) : null;
  let familyScopeRejection: FastifyRequest["familyScopeRejection"] = null;
  const isExportRequest = request.method === "POST" && path.startsWith("/api/v1/exports/");
  if (requestedFamily && membership === null) {
    const rejection = {
      candidateFamilyId: requestedFamily,
      body: errorBody("FAMILY_NOT_FOUND", "当前成员关系不存在"),
    };
    // Export routes need the request to reach the handler so a still-owned
    // snapshot for a removed membership can map to 403; no family data is read.
    if (isExportRequest) familyScopeRejection = rejection;
    else {
      reply.code(404).send(rejection.body); return;
    }
  } else if (!requestedFamily && familyId && membership === null && isExportRequest) {
    familyScopeRejection = {
      candidateFamilyId: familyId,
      body: errorBody("FAMILY_NOT_FOUND", "尚未创建或加入家庭"),
    };
  }
  request.familyScopeRejection = familyScopeRejection;
  request.auth = {
    userId: session.user_id,
    sessionId: session.id,
    familyId: membership === null ? null : membership.family_id,
    role: membership === null ? null : asMemberRole(membership.role),
  };
}

export interface FamilyContext {
  familyId: string;
  userId: string;
}

/**
 * Guard for endpoints that require family membership. A session without a
 * family gets 404 FAMILY_NOT_FOUND (guides the client to onboarding) — 401 is
 * reserved for token problems only.
 */
export function requireFamily(
  request: FastifyRequest,
  reply: FastifyReply,
): FamilyContext | null {
  const auth = request.auth;
  if (auth === null || auth.familyId === null) {
    reply.code(404).send(errorBody("FAMILY_NOT_FOUND", "尚未创建或加入家庭"));
    return null;
  }
  return { familyId: auth.familyId, userId: auth.userId };
}
