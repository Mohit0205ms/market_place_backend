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
import { loginSchema } from "../domain/validation.js";
import { checkRateLimit } from "../security/rateLimit.js";
import { DomainError } from "../http/errors.js";
import {
  getActiveCategories,
  getCities,
  getPublicProviderBySlug,
  searchProviders,
} from "../services/catalogService.js";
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
} from "../services/adminService.js";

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
      return reply.send({ ok: true, data: { categories, cities } });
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

      const result = await submitProjectRequest({
        rawInput: req.body,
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

