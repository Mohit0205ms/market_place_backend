import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { UserRole } from "@prisma/client";
import { ZodError, z } from "zod";
import { prisma } from "../db/prisma.js";
import { detectDbProvider, getSupabaseAdmin } from "../db/supabase.js";
import { verifyPassword } from "../auth/password.js";
import {
  AuthError,
  createSessionForUser,
  extractClientIpHash,
  getCurrentUser,
  requireRole,
  revokeSession,
} from "../auth/session.js";
import { SUPPORTED_COUNTRIES } from "../domain/regions.js";
import { loginSchema } from "../domain/validation.js";
import { checkRateLimit } from "../security/rateLimit.js";
import { DomainError } from "../http/errors.js";
import {
  getActiveCategories,
  getCities,
  getPublicProviderBySlug,
  searchProviders,
} from "../services/catalogService.js";
import {
  acceptMemberInvite,
  claimEnquiryForCustomer,
  getCustomerWorkspace,
  registerCustomerAccount,
} from "../services/authService.js";
import { confirmCustomerConnection, submitProjectRequest } from "../services/requestService.js";
import { registerCityInterest, submitTrustReport } from "../services/reportService.js";
import {
  getProviderWorkspaceForUser,
  submitProviderApplication,
  toggleProviderAvailability,
  updateProviderLeadStatus,
  updateProviderProfileDetails,
} from "../services/providerService.js";
import {
  exportFunnelCsv,
  getAdminDashboardData,
  moderateProvider,
  rerouteProjectRequest,
  resolveTrustReport,
  updateProviderSubscription,
  upsertAdminCategory,
  upsertAdminCity,
} from "../services/adminService.js";
import { readLocalUpload, saveUploadedFile } from "../services/uploadService.js";
import {
  actOnClientAgreement,
  actOnClientEstimate,
  addPortfolioWork,
  assignLeadToMember,
  createAgreementVersion,
  createEstimateProposal,
  declineEstimateRevision,
  deletePortfolioWork,
  getClientEnquiryWorkspace,
  inviteProviderMember,
  postBrandMessage,
  postClientMessage,
  recordBrandLeadDecision,
  removeProviderMember,
  requestAccountDeletionQuery,
  scheduleOrCompleteSiteVisit,
  toggleLeadStar,
  updateProviderMemberRole,
} from "../services/workflowService.js";
import {
  confirmProjectHandoverByClient,
  createChangeOrder,
  createProjectMilestone,
  createProjectTask,
  getSignatureIntegrationStatus,
  getUserNotifications,
  initiateProjectHandover,
  markAllNotificationsRead,
  markNotificationRead,
  postProjectUpdate,
  replyToProjectReview,
  respondToChangeOrder,
  reviewProjectMilestoneByClient,
  submitVerifiedProjectReview,
  toggleSnagUpdateStatus,
  updateProjectMilestoneStatus,
  updateProjectStatus,
  updateProjectTask,
} from "../services/projectService.js";
import {
  addCustomerContact,
  convertCrmLeadToProject,
  createOrgCrmLead,
  createOrgCustomer,
  listOrgCrmLeads,
  listOrgCustomers,
  updateOrgCrmLead,
} from "../services/crmService.js";
import { createOrgTemplate, listTemplatesForUser } from "../services/templateService.js";
import {
  actOnDmsApproval,
  createDmsApprovalRequest,
  createDmsDocumentWithVersion,
  createDmsFolder,
  createDmsShareLink,
  downloadByShareToken,
  downloadDmsVersionForClient,
  downloadDmsVersionForProvider,
  getPublicShareMetadata,
  listDmsWorkspace,
  revokeDmsShareLink,
  updateDmsDocumentMeta,
  updateDmsFolder,
  uploadNewDmsVersion,
} from "../services/dmsService.js";
import {
  addProjectBudgetItem,
  createSiteInspection,
  createStandaloneProject,
  getOrganizationReports,
  getStandaloneClientPortal,
  listStandaloneAndManagedProjects,
  markPaymentReceived,
  recordProjectExpense,
  recordProjectPayment,
  revokeStandaloneClientPortal,
  rotateStandaloneClientPortalToken,
  updateProjectLifecycle,
} from "../services/constructorOsService.js";

async function readMultipartFileAndFields(req: FastifyRequest): Promise<{
  fields: Record<string, string>;
  file: { buffer: Buffer; mimetype: string; originalName: string };
}> {
  const fields: Record<string, string> = {};
  let uploaded: { buffer: Buffer; mimetype: string; originalName: string } | null = null;
  for await (const part of req.parts()) {
    if (part.type === "file") {
      if (!uploaded) {
        const buffer = await part.toBuffer();
        uploaded = { buffer, mimetype: part.mimetype, originalName: part.filename || "document" };
      } else {
        await part.toBuffer();
      }
    } else {
      fields[part.fieldname] = String(part.value ?? "");
    }
  }
  if (!uploaded) {
    throw new DomainError("Please attach a document file.", 400, "MISSING_FILE");
  }
  return { fields, file: uploaded };
}

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof ZodError) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of err.issues) {
      const key = issue.path.join(".") || "form";
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return reply.status(400).send({
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Please review the highlighted fields.",
        fieldErrors,
      },
    });
  }

  if (err instanceof AuthError) {
    return reply.status(err.status).send({
      ok: false,
      error: {
        code: err.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
        message: err.message,
      },
    });
  }

  if (err instanceof DomainError) {
    return reply.status(err.status).send({
      ok: false,
      error: { code: err.code, message: err.message },
    });
  }

  console.error("Unhandled backend error:", err);
  return reply.status(500).send({
    ok: false,
    error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred. Please try again." },
  });
}

function toStringArray(val: unknown): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val.map(String).filter(Boolean);
  return [String(val)].filter(Boolean);
}

export async function registerV1Routes(app: FastifyInstance) {
  app.get("/api/v1/health", async (_req, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      const supabaseConfigured = Boolean(getSupabaseAdmin());
      return reply.send({
        ok: true,
        service: "gharsetu-backend",
        db: "connected",
        dbProvider: detectDbProvider(),
        supabaseClientConfigured: supabaseConfigured,
        timestamp: new Date().toISOString(),
      });
    } catch {
      return reply.status(503).send({ ok: false, service: "gharsetu-backend", db: "disconnected" });
    }
  });

  app.get("/api/v1/catalog", async (_req, reply) => {
    try {
      const [categories, cities] = await Promise.all([getActiveCategories(), getCities()]);
      return reply.send({
        ok: true,
        data: {
          categories,
          cities,
          countries: SUPPORTED_COUNTRIES,
          signatureProviders: getSignatureIntegrationStatus(),
        },
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/providers", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const q = (req.query ?? {}) as Record<string, unknown>;
      const result = await searchProviders({
        citySlug: typeof q.city === "string" ? q.city : "bengaluru",
        localityQuery: typeof q.q === "string" ? q.q : "",
        categorySlugs: toStringArray(q.category),
        propertyTypes: toStringArray(q.propertyType),
        previewEmpty: q.previewEmpty === "1",
      });
      return reply.send({ ok: true, data: result });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/providers/:slug", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const { slug } = req.params as { slug: string };
      const provider = await getPublicProviderBySlug(slug);
      if (!provider) throw new DomainError("Provider not found.", 404, "NOT_FOUND");
      return reply.send({ ok: true, data: provider });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/requests", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const ipHash = extractClientIpHash(req);
      const rate = checkRateLimit(`req:${ipHash}`, 15, 60 * 60 * 1000);
      if (!rate.allowed) {
        return reply.status(429).send({
          ok: false,
          error: {
            code: "RATE_LIMITED",
            message: "Too many requests submitted recently. Please wait before trying again.",
          },
        });
      }

      const idempotencyKeyHeader = req.headers["idempotency-key"];
      const idempotencyKey = Array.isArray(idempotencyKeyHeader)
        ? idempotencyKeyHeader[0]
        : idempotencyKeyHeader;
      const ua = req.headers["user-agent"] ?? "";
      const deviceClass = /mobile|android|iphone/i.test(ua) ? "mobile" : "desktop";

      const currentUser = await getCurrentUser(req);
      const result = await submitProjectRequest({
        rawInput: req.body,
        customerUserId: currentUser?.id ?? null,
        idempotencyKey,
        ipHash,
        deviceClass,
      });

      return reply.status(result.idempotentReplay ? 200 : 201).send({ ok: true, data: result });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/requests/confirm", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const schema = z.object({
        referenceCode: z.string().trim().min(4),
        token: z.string().trim().min(8),
        method: z.string().trim().max(40).optional(),
      });
      const input = schema.parse(req.body);
      const res = await confirmCustomerConnection(input);
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/reports", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const ipHash = extractClientIpHash(req);
      const rate = checkRateLimit(`report:${ipHash}`, 10, 60 * 60 * 1000);
      if (!rate.allowed) {
        return reply.status(429).send({
          ok: false,
          error: { code: "RATE_LIMITED", message: "Too many reports submitted. Please try later." },
        });
      }
      const user = await getCurrentUser(req);
      const res = await submitTrustReport(req.body, user?.role ?? "CUSTOMER");
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/waitlist", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const res = await registerCityInterest(req.body);
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/analytics", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const allowed = new Set([
        "customer_landing_viewed",
        "service_category_selected",
        "provider_search_performed",
        "provider_profile_viewed",
        "project_request_started",
        "project_request_step_completed",
      ]);
      const schema = z.object({
        eventName: z.string().refine((v) => allowed.has(v), "Unsupported event"),
        source: z.string().max(80).optional(),
        deviceClass: z.enum(["mobile", "desktop", "web"]).optional(),
        citySlug: z.string().max(64).optional(),
        categorySlug: z.string().max(64).optional(),
        providerId: z.string().max(64).optional(),
        metadata: z.record(z.union([z.string().max(80), z.number(), z.boolean()])).optional(),
      });
      const parsed = schema.parse(req.body);
      await prisma.analyticsEvent.create({
        data: {
          eventName: parsed.eventName,
          source: parsed.source ?? null,
          deviceClass: parsed.deviceClass ?? "web",
          citySlug: parsed.citySlug ?? null,
          categorySlug: parsed.categorySlug ?? null,
          providerId: parsed.providerId ?? null,
          metadataJson: parsed.metadata ?? {},
        },
      });
      return reply.status(201).send({ ok: true, data: { recorded: true } });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/auth/login", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const ipHash = extractClientIpHash(req);
      const rate = checkRateLimit(`login:${ipHash}`, 20, 15 * 60 * 1000);
      if (!rate.allowed) {
        return reply.status(429).send({
          ok: false,
          error: { code: "RATE_LIMITED", message: "Too many login attempts. Try again in 15 minutes." },
        });
      }

      const input = loginSchema.parse(req.body);
      const user = await prisma.user.findUnique({
        where: { email: input.email },
        select: { id: true, email: true, fullName: true, role: true, isActive: true, passwordHash: true },
      });

      if (!user || !user.isActive || !verifyPassword(input.password, user.passwordHash)) {
        throw new DomainError("Invalid email or password.", 401, "INVALID_CREDENTIALS");
      }

      await createSessionForUser(req, reply, user.id);

      return reply.send({
        ok: true,
        data: { user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role } },
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/auth/dev-business-login", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      if (process.env.NODE_ENV === "production") {
        throw new DomainError("Debug business login is disabled in production.", 403, "FORBIDDEN_IN_PRODUCTION");
      }
      const parsed = z.object({ target: z.enum(["deccan", "kora"]).default("deccan") }).parse(req.body ?? {});
      const preferredEmail =
        parsed.target === "kora" ? "studio@koraspatial.in" : "hello@deccanbuildcraft.in";

      let user = await prisma.user.findFirst({
        where: { email: preferredEmail, role: UserRole.PROVIDER, isActive: true },
        select: { id: true, email: true, fullName: true, role: true },
      });
      if (!user) {
        user = await prisma.user.findFirst({
          where: { role: UserRole.PROVIDER, isActive: true, ownedBusinesses: { some: {} } },
          select: { id: true, email: true, fullName: true, role: true },
        });
      }
      if (!user) {
        throw new DomainError(
          "No active seeded business account found. Run npm run db:seed in backend.",
          404,
          "NOT_FOUND"
        );
      }

      await createSessionForUser(req, reply, user.id);

      return reply.send({
        ok: true,
        data: { user },
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/auth/logout", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await revokeSession(req, reply);
      return reply.send({ ok: true, data: { loggedOut: true } });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/auth/me", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await getCurrentUser(req);
      return reply.send({ ok: true, data: { user } });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/auth/register", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await registerCustomerAccount(req.body);
      await createSessionForUser(req, reply, user.id);
      return reply.status(201).send({ ok: true, data: { user } });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/auth/accept-invite", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const res = await acceptMemberInvite(req.body);
      await createSessionForUser(req, reply, res.user.id);
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/customer/workspace", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.CUSTOMER, UserRole.PROVIDER, UserRole.ADMIN]);
      const data = await getCustomerWorkspace(user.id);
      return reply.send({ ok: true, data });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/customer/claim", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.CUSTOMER, UserRole.PROVIDER, UserRole.ADMIN]);
      const body = z
        .object({ referenceCode: z.string().trim().min(4), token: z.string().trim().min(8) })
        .parse(req.body);
      const res = await claimEnquiryForCustomer({
        userId: user.id,
        referenceCode: body.referenceCode,
        token: body.token,
      });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/notifications", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.CUSTOMER, UserRole.PROVIDER, UserRole.ADMIN]);
      const items = await getUserNotifications(user.id);
      return reply.send({ ok: true, data: { notifications: items } });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/notifications/:notificationId/read", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.CUSTOMER, UserRole.PROVIDER, UserRole.ADMIN]);
      const { notificationId } = req.params as { notificationId: string };
      const res = await markNotificationRead(user.id, notificationId);
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/notifications/read-all", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.CUSTOMER, UserRole.PROVIDER, UserRole.ADMIN]);
      const res = await markAllNotificationsRead(user.id);
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/apply", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const ipHash = extractClientIpHash(req);
      const res = await submitProviderApplication(req.body, ipHash);
      await createSessionForUser(req, reply, res.userId);
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/provider/workspace", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const workspace = await getProviderWorkspaceForUser(user.id);
      if (!workspace) {
        throw new DomainError("No provider profile linked to this account.", 404, "NOT_FOUND");
      }
      return reply.send({ ok: true, data: workspace });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/availability", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { isAcceptingLeads } = z.object({ isAcceptingLeads: z.boolean() }).parse(req.body);
      const updated = await toggleProviderAvailability(user.id, isAcceptingLeads);
      return reply.send({ ok: true, data: updated });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/profile", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const schema = z.object({
        tagline: z.string().trim().min(10).max(200),
        overview: z.string().trim().min(30).max(2500),
        serviceAreasLabel: z.string().trim().min(3).max(180),
        serviceAreas: z.array(z.string().trim().min(2)).min(1),
        minBudgetLakhs: z.coerce.number().int().min(1).max(500),
        maxBudgetLakhs: z.coerce.number().int().min(1).max(2000).nullable().optional(),
      });
      const input = schema.parse(req.body);
      const updated = await updateProviderProfileDetails({
        userId: user.id,
        tagline: input.tagline,
        overview: input.overview,
        serviceAreasLabel: input.serviceAreasLabel,
        serviceAreas: input.serviceAreas,
        minBudgetLakhs: input.minBudgetLakhs,
        maxBudgetLakhs: input.maxBudgetLakhs ?? null,
      });
      return reply.send({ ok: true, data: updated });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/leads/:assignmentId", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { assignmentId } = req.params as { assignmentId: string };
      const updated = await updateProviderLeadStatus({
        userId: user.id,
        assignmentId,
        rawInput: req.body,
      });
      return reply.send({ ok: true, data: updated });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // --- v2 Media Uploads ---
  app.post("/api/v1/uploads", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const file = await req.file();
      if (!file) {
        throw new DomainError("No file provided.", 400, "MISSING_FILE");
      }
      const buffer = await file.toBuffer();
      const saved = await saveUploadedFile({
        buffer,
        mimetype: file.mimetype,
        originalName: file.filename,
      });
      return reply.status(201).send({ ok: true, data: saved });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/uploads/:filename", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const { filename } = req.params as { filename: string };
      const { buffer, contentType } = await readLocalUpload(filename);
      return reply.header("Content-Type", contentType).header("Cache-Control", "public, max-age=31536000").send(buffer);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // --- v2 Provider Dashboard Workflows ---
  app.post("/api/v1/provider/portfolio", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const item = await addPortfolioWork({ userId: user.id, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: item });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.delete("/api/v1/provider/portfolio/:itemId", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { itemId } = req.params as { itemId: string };
      const res = await deletePortfolioWork({ userId: user.id, itemId });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/members", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const member = await inviteProviderMember({ userId: user.id, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: member });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/members/:memberId", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { memberId } = req.params as { memberId: string };
      const member = await updateProviderMemberRole({ userId: user.id, memberId, rawInput: req.body });
      return reply.send({ ok: true, data: member });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.delete("/api/v1/provider/members/:memberId", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { memberId } = req.params as { memberId: string };
      const res = await removeProviderMember({ userId: user.id, memberId });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/account-deletion", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const res = await requestAccountDeletionQuery({ userId: user.id, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/leads/:assignmentId/star", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { assignmentId } = req.params as { assignmentId: string };
      const res = await toggleLeadStar({ userId: user.id, assignmentId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/leads/:assignmentId/decision", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { assignmentId } = req.params as { assignmentId: string };
      const res = await recordBrandLeadDecision({ userId: user.id, assignmentId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/leads/:assignmentId/messages", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { assignmentId } = req.params as { assignmentId: string };
      const msg = await postBrandMessage({
        userId: user.id,
        senderName: user.fullName,
        assignmentId,
        rawInput: req.body,
      });
      return reply.status(201).send({ ok: true, data: msg });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/leads/:assignmentId/site-visit", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { assignmentId } = req.params as { assignmentId: string };
      const res = await scheduleOrCompleteSiteVisit({
        userId: user.id,
        assignmentId,
        action: "SCHEDULE",
        rawInput: req.body,
      });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/leads/:assignmentId/site-visit/complete", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { assignmentId } = req.params as { assignmentId: string };
      const res = await scheduleOrCompleteSiteVisit({
        userId: user.id,
        assignmentId,
        action: "COMPLETE",
      });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/leads/:assignmentId/estimates", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { assignmentId } = req.params as { assignmentId: string };
      const est = await createEstimateProposal({ userId: user.id, assignmentId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: est });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post(
    "/api/v1/provider/leads/:assignmentId/estimates/:estimateId/decline-revision",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
        const { assignmentId, estimateId } = req.params as { assignmentId: string; estimateId: string };
        const body = (req.body ?? {}) as { reason?: string };
        const res = await declineEstimateRevision({
          userId: user.id,
          assignmentId,
          estimateId,
          reason: body.reason,
        });
        return reply.send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.patch("/api/v1/provider/leads/:assignmentId/assign", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { assignmentId } = req.params as { assignmentId: string };
      const res = await assignLeadToMember({ userId: user.id, assignmentId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/leads/:assignmentId/agreements", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { assignmentId } = req.params as { assignmentId: string };
      const agr = await createAgreementVersion({ userId: user.id, assignmentId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: agr });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // --- Project Execution & Handover Routes (Provider Org Scoped) ---
  app.patch("/api/v1/provider/projects/:projectId/status", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await updateProjectStatus({ userId: user.id, projectId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/projects/:projectId/milestones", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await createProjectMilestone({ userId: user.id, projectId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch(
    "/api/v1/provider/projects/:projectId/milestones/:milestoneId",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
        const { projectId, milestoneId } = req.params as { projectId: string; milestoneId: string };
        const res = await updateProjectMilestoneStatus({
          userId: user.id,
          projectId,
          milestoneId,
          rawInput: req.body,
        });
        return reply.send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.post("/api/v1/provider/projects/:projectId/tasks", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await createProjectTask({ userId: user.id, projectId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch(
    "/api/v1/provider/projects/:projectId/tasks/:taskId",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
        const { projectId, taskId } = req.params as { projectId: string; taskId: string };
        const res = await updateProjectTask({ userId: user.id, projectId, taskId, rawInput: req.body });
        return reply.send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.post("/api/v1/provider/projects/:projectId/updates", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await postProjectUpdate({
        userId: user.id,
        authorName: user.fullName,
        projectId,
        rawInput: req.body,
      });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch(
    "/api/v1/provider/projects/:projectId/updates/:updateId/snag",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
        const { projectId, updateId } = req.params as { projectId: string; updateId: string };
        const res = await toggleSnagUpdateStatus({
          userId: user.id,
          projectId,
          updateId,
          rawInput: req.body,
        });
        return reply.send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.post("/api/v1/provider/projects/:projectId/change-orders", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await createChangeOrder({ userId: user.id, projectId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/projects/:projectId/handover", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await initiateProjectHandover({ userId: user.id, projectId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/reviews/:reviewId/reply", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { reviewId } = req.params as { reviewId: string };
      const res = await replyToProjectReview({ userId: user.id, reviewId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // --- Constructor Business & Project OS Routes (Org-Isolated CRM, Templates, DMS, Inspections, Financials) ---
  app.get("/api/v1/provider/customers", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const data = await listOrgCustomers(user.id);
      return reply.send({ ok: true, data: { customers: data } });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/customers", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const res = await createOrgCustomer(user.id, req.body);
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/customers/:customerId/contacts", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { customerId } = req.params as { customerId: string };
      const res = await addCustomerContact({ userId: user.id, customerId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/provider/crm/leads", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const data = await listOrgCrmLeads(user.id);
      return reply.send({ ok: true, data: { leads: data } });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/crm/leads", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const res = await createOrgCrmLead(user.id, req.body);
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/crm/leads/:leadId", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { leadId } = req.params as { leadId: string };
      const res = await updateOrgCrmLead({ userId: user.id, leadId, actorName: user.fullName, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/crm/leads/:leadId/convert", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { leadId } = req.params as { leadId: string };
      const res = await convertCrmLeadToProject({ userId: user.id, leadId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/provider/templates", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const data = await listTemplatesForUser(user.id);
      return reply.send({ ok: true, data: { templates: data } });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/templates", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const res = await createOrgTemplate(user.id, req.body);
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/provider/projects", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const data = await listStandaloneAndManagedProjects(user.id);
      return reply.send({ ok: true, data: { projects: data } });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/projects", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const res = await createStandaloneProject(user.id, req.body);
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/projects/:projectId/lifecycle", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await updateProjectLifecycle({ userId: user.id, projectId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/projects/:projectId/inspections", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await createSiteInspection({ userId: user.id, actorName: user.fullName, projectId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/projects/:projectId/budget-items", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await addProjectBudgetItem({ userId: user.id, projectId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/projects/:projectId/expenses", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await recordProjectExpense({ userId: user.id, actorName: user.fullName, projectId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/projects/:projectId/payments", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await recordProjectPayment({ userId: user.id, projectId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/payments/:paymentId/mark-received", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { paymentId } = req.params as { paymentId: string };
      const body = (req.body ?? {}) as { referenceNo?: string };
      const res = await markPaymentReceived({ userId: user.id, paymentId, referenceNo: body.referenceNo });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/projects/:projectId/client-portal/rotate", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await rotateStandaloneClientPortalToken(user.id, projectId);
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/projects/:projectId/client-portal/revoke", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { projectId } = req.params as { projectId: string };
      const res = await revokeStandaloneClientPortal(user.id, projectId);
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/provider/reports", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const data = await getOrganizationReports(user.id);
      return reply.send({ ok: true, data });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // --- Document Management System (DMS) ---
  app.get("/api/v1/provider/dms", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const q = (req.query ?? {}) as { projectId?: string; category?: string; status?: string; q?: string; includeArchived?: string };
      const data = await listDmsWorkspace({
        userId: user.id,
        projectId: q.projectId,
        category: q.category,
        status: q.status,
        q: q.q,
        includeArchived: q.includeArchived === "1",
      });
      return reply.send({ ok: true, data });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/dms/folders", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const res = await createDmsFolder({ userId: user.id, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/dms/folders/:folderId", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { folderId } = req.params as { folderId: string };
      const res = await updateDmsFolder({ userId: user.id, folderId, actorName: user.fullName, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/dms/documents", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { fields, file } = await readMultipartFileAndFields(req);
      const rawTags = fields.tags ? fields.tags.split(",").map((s) => s.trim()).filter(Boolean) : [];
      const doc = await createDmsDocumentWithVersion({
        userId: user.id,
        actorName: user.fullName,
        rawInput: {
          projectId: fields.projectId || null,
          folderId: fields.folderId || null,
          documentNumber: fields.documentNumber || undefined,
          title: fields.title || file.originalName,
          category: fields.category || "CONSTRUCTION",
          discipline: fields.discipline || "",
          locationArea: fields.locationArea || "",
          visibility: fields.visibility || "INTERNAL_ONLY",
          revisionNote: fields.revisionNote || "",
          tags: rawTags,
        },
        file,
      });
      return reply.status(201).send({ ok: true, data: doc });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/dms/documents/:documentId/versions", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { documentId } = req.params as { documentId: string };
      const { fields, file } = await readMultipartFileAndFields(req);
      const doc = await uploadNewDmsVersion({
        userId: user.id,
        actorName: user.fullName,
        documentId,
        revisionNote: fields.revisionNote,
        file,
      });
      return reply.status(201).send({ ok: true, data: doc });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch("/api/v1/provider/dms/documents/:documentId", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { documentId } = req.params as { documentId: string };
      const res = await updateDmsDocumentMeta({ userId: user.id, actorName: user.fullName, documentId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/dms/documents/:documentId/approvals", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { documentId } = req.params as { documentId: string };
      const res = await createDmsApprovalRequest({ userId: user.id, actorName: user.fullName, documentId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/dms/approvals/:approvalId/act", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { approvalId } = req.params as { approvalId: string };
      const res = await actOnDmsApproval({ userId: user.id, actorName: user.fullName, approvalId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/dms/documents/:documentId/shares", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { documentId } = req.params as { documentId: string };
      const res = await createDmsShareLink({ userId: user.id, actorName: user.fullName, documentId, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/provider/dms/shares/:shareId/revoke", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { shareId } = req.params as { shareId: string };
      const res = await revokeDmsShareLink({ userId: user.id, actorName: user.fullName, shareId });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/provider/dms/versions/:versionId/download", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = await requireRole(req, [UserRole.PROVIDER, UserRole.ADMIN]);
      const { versionId } = req.params as { versionId: string };
      const file = await downloadDmsVersionForProvider({ userId: user.id, actorName: user.fullName, versionId });
      return reply
        .header("Content-Type", file.mimeType)
        .header("Content-Disposition", `inline; filename="${file.filename.replace(/"/g, "")}"`)
        .send(file.buffer);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // --- Public Share Token & Standalone Client Project Portal Routes ---
  app.get("/api/v1/share/doc/:token", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const { token } = req.params as { token: string };
      const data = await getPublicShareMetadata(token);
      return reply.send({ ok: true, data });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/share/doc/:token/download", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const { token } = req.params as { token: string };
      const file = await downloadByShareToken(token);
      return reply
        .header("Content-Type", file.mimeType)
        .header("Content-Disposition", `attachment; filename="${file.filename.replace(/"/g, "")}"`)
        .send(file.buffer);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/client/project/:projectId", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const { projectId } = req.params as { projectId: string };
      const q = (req.query ?? {}) as { token?: string };
      const user = await getCurrentUser(req);
      const data = await getStandaloneClientPortal({ projectId, token: q.token, customerUserId: user?.id ?? null });
      return reply.send({ ok: true, data });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/client/project/:projectId/dms/versions/:versionId/download", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const { projectId, versionId } = req.params as { projectId: string; versionId: string };
      const q = (req.query ?? {}) as { token?: string };
      const user = await getCurrentUser(req);
      const file = await downloadDmsVersionForClient({
        projectId,
        versionId,
        token: q.token,
        customerUserId: user?.id ?? null,
      });
      return reply
        .header("Content-Type", file.mimeType)
        .header("Content-Disposition", `inline; filename="${file.filename.replace(/"/g, "")}"`)
        .send(file.buffer);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // --- Client Enquiry & Execution Portal (Token OR Customer Session Authenticated) ---
  app.get("/api/v1/enquiry/:referenceCode", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const { referenceCode } = req.params as { referenceCode: string };
      const q = (req.query ?? {}) as { token?: string };
      const user = await getCurrentUser(req);
      const data = await getClientEnquiryWorkspace({
        referenceCode,
        token: q.token,
        customerUserId: user?.id ?? null,
      });
      return reply.send({ ok: true, data });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post(
    "/api/v1/enquiry/:referenceCode/threads/:assignmentId/messages",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const { referenceCode, assignmentId } = req.params as {
          referenceCode: string;
          assignmentId: string;
        };
        const body = (req.body ?? {}) as { token?: string };
        const user = await getCurrentUser(req);
        const msg = await postClientMessage({
          referenceCode,
          token: body.token,
          customerUserId: user?.id ?? null,
          assignmentId,
          rawInput: req.body,
        });
        return reply.status(201).send({ ok: true, data: msg });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.post(
    "/api/v1/enquiry/:referenceCode/threads/:assignmentId/estimates/:estimateId/respond",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const { referenceCode, assignmentId, estimateId } = req.params as {
          referenceCode: string;
          assignmentId: string;
          estimateId: string;
        };
        const user = await getCurrentUser(req);
        const res = await actOnClientEstimate({
          referenceCode,
          assignmentId,
          estimateId,
          customerUserId: user?.id ?? null,
          rawInput: req.body,
        });
        return reply.send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.post(
    "/api/v1/enquiry/:referenceCode/threads/:assignmentId/agreements/:agreementId/respond",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const { referenceCode, assignmentId, agreementId } = req.params as {
          referenceCode: string;
          assignmentId: string;
          agreementId: string;
        };
        const user = await getCurrentUser(req);
        const res = await actOnClientAgreement({
          referenceCode,
          assignmentId,
          agreementId,
          customerUserId: user?.id ?? null,
          rawInput: req.body,
        });
        return reply.send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.post(
    "/api/v1/enquiry/:referenceCode/projects/:projectId/change-orders/:changeOrderId/respond",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const { referenceCode, projectId, changeOrderId } = req.params as {
          referenceCode: string;
          projectId: string;
          changeOrderId: string;
        };
        const user = await getCurrentUser(req);
        const res = await respondToChangeOrder({
          referenceCode,
          projectId,
          changeOrderId,
          customerUserId: user?.id ?? null,
          rawInput: req.body,
        });
        return reply.send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.post(
    "/api/v1/enquiry/:referenceCode/projects/:projectId/milestones/:milestoneId/review",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const { referenceCode, projectId, milestoneId } = req.params as {
          referenceCode: string;
          projectId: string;
          milestoneId: string;
        };
        const user = await getCurrentUser(req);
        const res = await reviewProjectMilestoneByClient({
          referenceCode,
          projectId,
          milestoneId,
          customerUserId: user?.id ?? null,
          rawInput: req.body,
        });
        return reply.send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.post(
    "/api/v1/enquiry/:referenceCode/projects/:projectId/handover/confirm",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const { referenceCode, projectId } = req.params as {
          referenceCode: string;
          projectId: string;
        };
        const user = await getCurrentUser(req);
        const res = await confirmProjectHandoverByClient({
          referenceCode,
          projectId,
          customerUserId: user?.id ?? null,
          rawInput: req.body,
        });
        return reply.send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.post(
    "/api/v1/enquiry/:referenceCode/projects/:projectId/review",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const { referenceCode, projectId } = req.params as {
          referenceCode: string;
          projectId: string;
        };
        const user = await getCurrentUser(req);
        const res = await submitVerifiedProjectReview({
          referenceCode,
          projectId,
          customerUserId: user?.id ?? null,
          rawInput: req.body,
        });
        return reply.status(201).send({ ok: true, data: res });
      } catch (err) {
        return sendError(reply, err);
      }
    }
  );

  app.get("/api/v1/admin/overview", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await requireRole(req, [UserRole.ADMIN]);
      const data = await getAdminDashboardData();
      return reply.send({ ok: true, data });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/admin/providers/:providerId/moderate", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const admin = await requireRole(req, [UserRole.ADMIN]);
      const { providerId } = req.params as { providerId: string };
      const res = await moderateProvider({ adminUserId: admin.id, providerId, rawInput: req.body });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/admin/providers/:providerId/subscription", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const admin = await requireRole(req, [UserRole.ADMIN]);
      const { providerId } = req.params as { providerId: string };
      const res = await updateProviderSubscription({
        adminUserId: admin.id,
        providerId,
        rawInput: req.body,
      });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/admin/requests/:requestId/route", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const admin = await requireRole(req, [UserRole.ADMIN]);
      const { requestId } = req.params as { requestId: string };
      const res = await rerouteProjectRequest({
        adminUserId: admin.id,
        requestId,
        rawInput: req.body,
      });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/admin/reports/:reportId/resolve", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const admin = await requireRole(req, [UserRole.ADMIN]);
      const { reportId } = req.params as { reportId: string };
      const res = await resolveTrustReport({
        adminUserId: admin.id,
        reportId,
        rawInput: req.body,
      });
      return reply.send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/admin/categories", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const admin = await requireRole(req, [UserRole.ADMIN]);
      const res = await upsertAdminCategory({ adminUserId: admin.id, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post("/api/v1/admin/cities", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const admin = await requireRole(req, [UserRole.ADMIN]);
      const res = await upsertAdminCity({ adminUserId: admin.id, rawInput: req.body });
      return reply.status(201).send({ ok: true, data: res });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get("/api/v1/admin/export", async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await requireRole(req, [UserRole.ADMIN]);
      const csv = await exportFunnelCsv();
      return reply
        .header("Content-Type", "text/csv; charset=utf-8")
        .header("Content-Disposition", 'attachment; filename="gharsetu-funnel-anonymized.csv"')
        .send(csv);
    } catch (err) {
      return sendError(reply, err);
    }
  });
}

