import Fastify from "fastify";
import { firstReleaseEnabled, registerReleaseProfile } from "./release-profile.js";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import type { Database } from "./types.js";
import { errorBody } from "./types.js";
import type { WechatGateway } from "./auth/wechat.js";
import { createDefaultWechatGateway } from "./auth/wechat.js";
import { registerAuth } from "./auth/session.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerPilotReadinessRoutes } from "./routes/pilot-readiness.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerFamilyRoutes } from "./routes/families.js";
import { registerMedicineRoutes } from "./routes/medicines.js";
import { registerBatchRoutes } from "./routes/batches.js";
import { registerDosageNoteRoutes } from "./routes/dosage-notes.js";
import { registerExportRoutes } from "./routes/exports.js";
import { registerInvitationRoutes } from "./routes/invitations.js";
import { registerRecognitionRoutes } from "./routes/recognitions.js";
import { registerRecognitionEvidenceRoutes } from "./routes/recognition-evidence.js";
import { registerInventoryRoutes } from "./routes/inventory.js";
import { createDefaultMedicineRecognitionProvider, type MedicineRecognitionProvider } from "./services/medicine-recognition.js";
import { registerMedicineCatalogRoutes } from "./routes/medicine-catalog.js";
import { createDefaultMedicineCatalogProvider, type MedicineCatalogProvider } from "./services/medicine-catalog.js";
import { createDefaultReminderTemplateConfig, type ReminderTemplateConfig } from "./services/subscribe-messages.js";
import { registerReminderRoutes } from "./routes/reminders.js";
import { registerLeafletPhotoRoutes } from "./routes/leaflet-photos.js";
import { registerMedicationPlanRoutes } from "./routes/medication-plans.js";
import { registerBackupRoutes } from "./routes/backups.js";
import { PrivatePhotoStore } from "./services/private-photo-store.js";

export interface BuildServerOptions {
  database: Database;
  wechatGateway?: WechatGateway;
  medicineRecognitionProvider?: MedicineRecognitionProvider;
  medicineCatalogProvider?: MedicineCatalogProvider;
  reminderTemplateConfig?: ReminderTemplateConfig;
  privatePhotoStore?: PrivatePhotoStore;
  firstRelease?: boolean;
  logger?: boolean;
}

export async function buildServer(options: BuildServerOptions) {
  const app = Fastify({ logger: options.logger ?? true });
  app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    if (error.statusCode === 413 || error.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return reply.code(413).send(errorBody("VALIDATION_ERROR", "图片或请求体过大，请缩小后重试"));
    }
    if (error.validation !== undefined || error.statusCode === 400 || error.statusCode === 415) {
      return reply.code(400).send(errorBody("VALIDATION_ERROR", "请求格式不正确"));
    }
    request.log.error({ err: error }, "Unhandled request failure");
    return reply.code(500).send(errorBody("INTERNAL_ERROR", "服务暂时不可用，请稍后重试"));
  });

  registerReleaseProfile(app, options.firstRelease ?? firstReleaseEnabled());
  await registerHealthRoutes(app, options.database);
  await registerAuth(app, options.database);
  // Non-health pilot evidence remains behind the auth lifecycle boundary.
  await registerPilotReadinessRoutes(app);

  const deps = {
    database: options.database,
    wechatGateway: options.wechatGateway ?? createDefaultWechatGateway(),
  };
  await registerAuthRoutes(app, deps);
  await registerFamilyRoutes(app, options.database);
  await registerMedicineRoutes(app, options.database);
  await registerBatchRoutes(app, options.database);
  await registerDosageNoteRoutes(app, options.database);
  await registerExportRoutes(app, options.database);
  await registerInvitationRoutes(app, options.database);
  await registerRecognitionRoutes(app, options.medicineRecognitionProvider ?? createDefaultMedicineRecognitionProvider());
  await registerRecognitionEvidenceRoutes(app, options.database);
  await registerInventoryRoutes(app, options.database);
  await registerMedicineCatalogRoutes(app, options.medicineCatalogProvider ?? createDefaultMedicineCatalogProvider(), options.database);
  await registerReminderRoutes(app, options.database, options.reminderTemplateConfig ?? createDefaultReminderTemplateConfig());
  await registerLeafletPhotoRoutes(app, options.database, options.privatePhotoStore ?? new PrivatePhotoStore());
  await registerMedicationPlanRoutes(app, options.database, options.reminderTemplateConfig ?? createDefaultReminderTemplateConfig());
  await registerBackupRoutes(app, options.database);
  return app;
}
