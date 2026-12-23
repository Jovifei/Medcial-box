import type { FastifyInstance } from "fastify";
import type { Database } from "../types.js";
import { errorBody } from "../types.js";
import { requireFamily } from "../auth/session.js";
import type { MarkdownExportOptions } from "../services/markdown-export.js";
import { renderMarkdownExport } from "../services/markdown-export.js";
import { ExportSnapshotStore, readInventoryExportSnapshot } from "../services/export-snapshot.js";
import { findMembershipInFamily } from "../repositories/family-context.js";
import { renderCsvExport } from "../services/csv-export.js";
import { renderPdfExport } from "../services/pdf-export.js";

function optionsFor(body: Record<string, unknown>): MarkdownExportOptions {
 return { includePersonalDosage: body.includePersonalDosage === true, includeArchived: body.includeArchived === true, includeStorageLocation: body.includeStorageLocation !== false, includeMatched: body.includeMatched === true };
}

/** True only when this caller owns the snapshot but is no longer a member of its family. */
async function isStaleOwnedSnapshot(
 database: Database,
 store: ExportSnapshotStore,
 userId: string,
 authorizedFamilyId: string | null,
 snapshotId: unknown,
): Promise<boolean> {
 if (typeof snapshotId !== "string") return false;
 const ownerFamily = store.ownerFamily(snapshotId, userId);
 if (ownerFamily === null || ownerFamily === authorizedFamilyId) return false;
 return (await findMembershipInFamily(database, userId, ownerFamily)) === null;
}
export async function registerExportRoutes(app: FastifyInstance, database: Database): Promise<void> {
 const store = new ExportSnapshotStore();
 app.addHook("onClose", async () => { store.clear(); });
 for (const format of ["snapshot", "markdown", "csv", "pdf"] as const) {
  app.post(`/api/v1/exports/${format}`, async (request, reply) => {
   const auth = request.auth;
   if (auth === null) return reply.code(401).send(errorBody("UNAUTHORIZED", "缺少登录凭据，请先登录"));
   const body = (request.body ?? {}) as Record<string, unknown>;
   const rejection = request.familyScopeRejection;
   if (rejection !== null) {
    // 成员关系已失效：仅当该会话本人仍持有属于已失效家庭的导出快照时，才返回
    // 规范要求的 403「当前家庭权限已失效」。非成员/未知快照保持原 404，
    // 不泄露家庭或快照是否存在，也不读取任何药品数据。
    if (await isStaleOwnedSnapshot(database, store, auth.userId, null, body.snapshotId)) {
     return reply.code(403).send(errorBody("FORBIDDEN", "当前家庭权限已失效"));
    }
    return reply.code(404).send(rejection.body);
   }
   // 会话 active_family 已被回退到其他家庭/NULL 时，旧快照同样按归属识别为失效权限。
   if (auth.familyId === null && await isStaleOwnedSnapshot(database, store, auth.userId, null, body.snapshotId)) {
    return reply.code(403).send(errorBody("FORBIDDEN", "当前家庭权限已失效"));
   }
   const ctx = requireFamily(request, reply); if (ctx === null) return;
   if (await isStaleOwnedSnapshot(database, store, auth.userId, ctx.familyId, body.snapshotId)) {
    return reply.code(403).send(errorBody("FORBIDDEN", "当前家庭权限已失效"));
   }
   if (typeof body !== "object" || Array.isArray(body) || ["includePersonalDosage", "includeArchived", "includeStorageLocation", "includeMatched"].some((key) => body[key] !== undefined && typeof body[key] !== "boolean")) return reply.code(400).send(errorBody("VALIDATION_ERROR", "导出选项不合法"));
   const options = optionsFor(body);
   let snapshot;
   if (body.snapshotId !== undefined) {
    if (typeof body.snapshotId !== "string" || format === "snapshot") return reply.code(400).send(errorBody("VALIDATION_ERROR", "快照标识不合法"));
    snapshot = store.get(body.snapshotId, ctx.userId, ctx.familyId);
    if (snapshot === null) return reply.code(404).send(errorBody("NOT_FOUND", "导出快照已失效，请重新生成"));
    if (JSON.stringify(options) !== JSON.stringify(snapshot.options)) return reply.code(400).send(errorBody("VALIDATION_ERROR", "选项已变化，请重新生成导出快照"));
   } else {
    const medicines = await readInventoryExportSnapshot(database, ctx.userId, ctx.familyId, options);
    if (medicines === null) return reply.code(403).send(errorBody("FORBIDDEN", "当前家庭权限已失效"));
    snapshot = store.put(ctx.userId, ctx.familyId, medicines, options);
   }
   if (format === "snapshot") return snapshot;
   const metadata = { generatedAt: snapshot.generatedAt, snapshotId: snapshot.snapshotId };
   if (format === "markdown") return { markdown: renderMarkdownExport(snapshot.medicines, snapshot.options, new Date(snapshot.generatedAt)), ...metadata };
   const date = snapshot.generatedAt.slice(0, 10);
   if (format === "csv") return { content: renderCsvExport(snapshot), fileName: `家庭药箱-${date}.csv`, mimeType: "text/csv; charset=utf-8", ...metadata };
   const content = await renderPdfExport(snapshot);
   return { contentBase64: Buffer.from(content).toString("base64"), fileName: `家庭药箱-${date}.pdf`, mimeType: "application/pdf", ...metadata };
  });
 }
}
