import {
  LeadStatus,
  PortfolioModerationStatus,
  ReportStatus,
  RequestRoutingStatus,
  RoutingType,
  SubscriptionPlanCode,
  SubscriptionStatus,
  UserRole,
  VerificationStatus,
} from "@prisma/client";
import { prisma } from "../db/prisma.js";
import {
  adminCategorySchema,
  adminCitySchema,
  moderationDecisionSchema,
  rerouteSchema,
  resolveReportSchema,
  subscriptionUpdateSchema,
} from "../domain/validation.js";
import { getCountryConfig } from "../domain/regions.js";
import { DomainError } from "../http/errors.js";
import { processPendingOutboxBatch } from "./notificationWorker.js";

export async function getAdminDashboardData() {
  const [
    providers,
    requests,
    reports,
    auditEvents,
    waitlistCount,
    totalAssignments,
    respondedAssignments,
    wonAssignments,
    confirmedConnections,
    categories,
    cities,
  ] = await Promise.all([
    prisma.providerBusiness.findMany({
      orderBy: [{ verificationStatus: "asc" }, { createdAt: "desc" }],
      include: {
        categories: { include: { category: { select: { name: true, slug: true } } } },
        portfolioItems: {
          select: { id: true, title: true, moderationStatus: true, imageUrl: true },
        },
        subscription: true,
        _count: { select: { leadAssignments: true } },
      },
    }),
    prisma.projectRequest.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        category: { select: { name: true, slug: true } },
        assignments: {
          include: { provider: { select: { id: true, businessName: true, slug: true } } },
        },
      },
    }),
    prisma.trustReport.findMany({
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      take: 40,
      include: {
        targetProvider: { select: { id: true, businessName: true, slug: true } },
      },
    }),
    prisma.auditEvent.findMany({
      orderBy: { createdAt: "desc" },
      take: 30,
      include: { actor: { select: { fullName: true, email: true } } },
    }),
    prisma.cityInterestWaitlist.count(),
    prisma.providerLeadAssignment.count(),
    prisma.providerLeadAssignment.count({ where: { status: { not: LeadStatus.NEW } } }),
    prisma.providerLeadAssignment.count({ where: { status: LeadStatus.WON } }),
    prisma.projectRequest.count({ where: { customerConfirmedAt: { not: null } } }),
    prisma.serviceCategory.findMany({ orderBy: { displayOrder: "asc" } }),
    prisma.serviceCity.findMany({ orderBy: { displayOrder: "asc" } }),
  ]);

  const metrics = {
    totalRequests: requests.length,
    routedRequests: requests.filter((r) => r.routingStatus === RequestRoutingStatus.ROUTED).length,
    flaggedDuplicates: requests.filter((r) => r.routingStatus === RequestRoutingStatus.FLAGGED_DUPLICATE).length,
    totalAssignments,
    providerResponseRate:
      totalAssignments > 0 ? Math.round((respondedAssignments / totalAssignments) * 100) : 0,
    providerReportedWins: wonAssignments,
    customerConfirmedConnections: confirmedConnections,
    pendingProvidersCount: providers.filter((p) => p.verificationStatus === VerificationStatus.PENDING_REVIEW).length,
    openReportsCount: reports.filter((r) => r.status === ReportStatus.OPEN || r.status === ReportStatus.INVESTIGATING).length,
    waitlistCount,
  };

  return { metrics, providers, requests, reports, auditEvents, categories, cities };
}

export async function moderateProvider(params: {
  adminUserId: string;
  providerId: string;
  rawInput: unknown;
}) {
  const input = moderationDecisionSchema.parse(params.rawInput);

  const provider = await prisma.providerBusiness.findUnique({
    where: { id: params.providerId },
    select: {
      id: true,
      businessEmail: true,
      slug: true,
      primaryCitySlug: true,
      verificationStatus: true,
      verificationChecksJson: true,
    },
  });

  if (!provider) {
    throw new DomainError("Provider not found.", 404, "NOT_FOUND");
  }

  const nextStatusMap: Record<typeof input.decision, VerificationStatus> = {
    APPROVE: VerificationStatus.APPROVED,
    REACTIVATE: VerificationStatus.APPROVED,
    REQUEST_CHANGES: VerificationStatus.CHANGES_REQUESTED,
    SUSPEND: VerificationStatus.SUSPENDED,
    REJECT: VerificationStatus.REJECTED,
  };

  const nextStatus = nextStatusMap[input.decision];
  const existingChecks = (provider.verificationChecksJson ?? {}) as Record<string, unknown>;

  const updated = await prisma.$transaction(async (tx) => {
    const res = await tx.providerBusiness.update({
      where: { id: provider.id },
      data: {
        verificationStatus: nextStatus,
        moderationNotes: input.reason,
        verificationChecksJson: {
          ...existingChecks,
          entityChecked:
            input.entityChecked ??
            (nextStatus === VerificationStatus.APPROVED ? true : Boolean(existingChecks.entityChecked)),
          portfolioAttested: input.portfolioAttested ?? Boolean(existingChecks.portfolioAttested),
          previousWorksReviewed:
            input.previousWorksReviewed ??
            (nextStatus === VerificationStatus.APPROVED ? true : Boolean(existingChecks.previousWorksReviewed)),
          contentSafetyChecked:
            input.contentSafetyChecked ??
            (nextStatus === VerificationStatus.APPROVED ? true : Boolean(existingChecks.contentSafetyChecked)),
          checkedAt: new Date().toISOString(),
        },
      },
    });

    if (nextStatus === VerificationStatus.APPROVED) {
      await tx.portfolioItem.updateMany({
        where: { providerId: provider.id, moderationStatus: PortfolioModerationStatus.PENDING },
        data: { moderationStatus: PortfolioModerationStatus.APPROVED },
      });
    }

    await tx.auditEvent.create({
      data: {
        actorUserId: params.adminUserId,
        actorRole: UserRole.ADMIN,
        action: `PROVIDER_${input.decision}`,
        entityType: "PROVIDER_BUSINESS",
        entityId: provider.id,
        reason: input.reason,
        metadataJson: { fromStatus: provider.verificationStatus, toStatus: nextStatus },
      },
    });

    await tx.analyticsEvent.create({
      data: {
        eventName: nextStatus === VerificationStatus.APPROVED ? "provider_approved" : "moderation_action_taken",
        citySlug: provider.primaryCitySlug,
        providerId: provider.id,
        metadataJson: { decision: input.decision, toStatus: nextStatus },
      },
    });

    await tx.notificationOutbox.create({
      data: {
        channel: "EMAIL",
        recipientType: "PROVIDER",
        recipientAddress: provider.businessEmail,
        templateKey: `provider_status_${nextStatus.toLowerCase()}`,
        payloadJson: { providerSlug: provider.slug, status: nextStatus },
      },
    });

    return res;
  });

  void processPendingOutboxBatch(5).catch(() => {});

  return updated;
}

export async function rerouteProjectRequest(params: {
  adminUserId: string;
  requestId: string;
  rawInput: unknown;
}) {
  const input = rerouteSchema.parse(params.rawInput);

  const req = await prisma.projectRequest.findUnique({
    where: { id: params.requestId },
    include: { category: { select: { slug: true } }, assignments: true },
  });
  if (!req) {
    throw new DomainError("Project request not found.", 404, "NOT_FOUND");
  }

  const provider = await prisma.providerBusiness.findUnique({
    where: { id: input.providerId },
    select: { id: true, businessName: true, businessEmail: true, verificationStatus: true },
  });
  if (!provider) {
    throw new DomainError("Provider not found.", 404, "NOT_FOUND");
  }

  if (input.action === "ASSIGN") {
    if (provider.verificationStatus !== VerificationStatus.APPROVED) {
      throw new DomainError("Only approved providers can be assigned leads.", 400, "PROVIDER_NOT_APPROVED");
    }
    if (req.assignments.some((a) => a.providerId === provider.id)) {
      throw new DomainError("Provider is already assigned to this request.", 409, "ALREADY_ASSIGNED");
    }

    const cap = Number(process.env.DEFAULT_ROUTING_CAP ?? "3");
    if (req.assignments.length >= cap) {
      throw new DomainError(
        `Routing cap of ${cap} providers reached. Remove an existing assignment before adding another.`,
        400,
        "ROUTING_CAP_REACHED"
      );
    }

    await prisma.$transaction(async (tx) => {
      const assignment = await tx.providerLeadAssignment.create({
        data: {
          requestId: req.id,
          providerId: provider.id,
          status: LeadStatus.NEW,
          routingType: RoutingType.MANUAL,
          routingReason: input.reason,
          assignedByUserId: params.adminUserId,
        },
      });

      await tx.leadStatusHistory.create({
        data: {
          assignmentId: assignment.id,
          fromStatus: null,
          toStatus: LeadStatus.NEW,
          changedByUserId: params.adminUserId,
          note: `Manual assignment by ops: ${input.reason}`,
        },
      });

      await tx.projectRequest.update({
        where: { id: req.id },
        data: { routingStatus: RequestRoutingStatus.ROUTED },
      });

      await tx.auditEvent.create({
        data: {
          actorUserId: params.adminUserId,
          actorRole: UserRole.ADMIN,
          action: "REQUEST_MANUALLY_ROUTED",
          entityType: "PROJECT_REQUEST",
          entityId: req.id,
          reason: input.reason,
          metadataJson: { providerId: provider.id },
        },
      });

      await tx.notificationOutbox.create({
        data: {
          channel: "EMAIL",
          recipientType: "PROVIDER",
          recipientAddress: provider.businessEmail,
          templateKey: "new_lead_assigned",
          payloadJson: {
            referenceCode: req.referenceCode,
            categorySlug: req.category.slug,
            citySlug: req.citySlug,
          },
        },
      });
    });

    void processPendingOutboxBatch(5).catch(() => {});
  } else {
    await prisma.$transaction(async (tx) => {
      await tx.providerLeadAssignment.deleteMany({
        where: { requestId: req.id, providerId: provider.id },
      });

      await tx.auditEvent.create({
        data: {
          actorUserId: params.adminUserId,
          actorRole: UserRole.ADMIN,
          action: "REQUEST_PROVIDER_REMOVED",
          entityType: "PROJECT_REQUEST",
          entityId: req.id,
          reason: input.reason,
          metadataJson: { providerId: provider.id },
        },
      });
    });
  }

  return { ok: true };
}

export async function updateProviderSubscription(params: {
  adminUserId: string;
  providerId: string;
  rawInput: unknown;
}) {
  const input = subscriptionUpdateSchema.parse(params.rawInput);

  const sub = await prisma.providerSubscription.upsert({
    where: { providerId: params.providerId },
    update: {
      planCode: input.planCode as SubscriptionPlanCode,
      status: input.status as SubscriptionStatus,
      priceInr: input.priceInr,
      notes: input.notes ?? null,
      updatedByUserId: params.adminUserId,
    },
    create: {
      providerId: params.providerId,
      planCode: input.planCode as SubscriptionPlanCode,
      status: input.status as SubscriptionStatus,
      priceInr: input.priceInr,
      notes: input.notes ?? null,
      updatedByUserId: params.adminUserId,
    },
  });

  await prisma.auditEvent.create({
    data: {
      actorUserId: params.adminUserId,
      actorRole: UserRole.ADMIN,
      action: "SUBSCRIPTION_ENTITLEMENT_UPDATED",
      entityType: "PROVIDER_SUBSCRIPTION",
      entityId: sub.id,
      reason: input.notes || `Updated plan to ${input.planCode} (${input.status})`,
      metadataJson: { planCode: input.planCode, status: input.status, priceInr: input.priceInr },
    },
  });

  return sub;
}

export async function resolveTrustReport(params: {
  adminUserId: string;
  reportId: string;
  rawInput: unknown;
}) {
  const input = resolveReportSchema.parse(params.rawInput);
  const report = await prisma.trustReport.findUnique({
    where: { id: params.reportId },
    select: { id: true },
  });
  if (!report) {
    throw new DomainError("Report not found.", 404, "NOT_FOUND");
  }

  return prisma.$transaction(async (tx) => {
    const res = await tx.trustReport.update({
      where: { id: report.id },
      data: {
        status: input.status as ReportStatus,
        resolutionNote: input.resolutionNote,
        resolvedByUserId: params.adminUserId,
      },
    });

    await tx.auditEvent.create({
      data: {
        actorUserId: params.adminUserId,
        actorRole: UserRole.ADMIN,
        action: `REPORT_${input.status}`,
        entityType: "TRUST_REPORT",
        entityId: report.id,
        reason: input.resolutionNote,
      },
    });

    return res;
  });
}

export async function exportFunnelCsv(): Promise<string> {
  const requests = await prisma.projectRequest.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      referenceCode: true,
      citySlug: true,
      routingStatus: true,
      startTiming: true,
      budgetRange: true,
      customerConfirmedAt: true,
      createdAt: true,
      category: { select: { slug: true } },
      assignments: {
        select: { status: true, routingType: true, contactAttemptsCount: true },
      },
    },
  });

  const headers = [
    "reference_code",
    "created_at",
    "city_slug",
    "category_slug",
    "routing_status",
    "start_timing",
    "budget_range",
    "assigned_providers",
    "responded_providers",
    "won_count",
    "customer_confirmed",
  ];

  const escapeCsv = (val: string | number | boolean) => {
    const s = String(val);
    if (s.includes(",") || s.includes('"') || s.includes("\n")) {
      return `"${s.replaceAll('"', '""')}"`;
    }
    return s;
  };

  const rows = requests.map((r) => {
    const assigned = r.assignments.length;
    const responded = r.assignments.filter((a) => a.status !== LeadStatus.NEW).length;
    const won = r.assignments.filter((a) => a.status === LeadStatus.WON).length;
    return [
      r.referenceCode,
      r.createdAt.toISOString(),
      r.citySlug,
      r.category.slug,
      r.routingStatus,
      r.startTiming,
      r.budgetRange,
      assigned,
      responded,
      won,
      Boolean(r.customerConfirmedAt),
    ]
      .map(escapeCsv)
      .join(",");
  });

  return [headers.join(","), ...rows].join("\n");
}

export async function upsertAdminCategory(params: { adminUserId: string; rawInput: unknown }) {
  const input = adminCategorySchema.parse(params.rawInput);
  const category = await prisma.serviceCategory.upsert({
    where: { slug: input.slug },
    update: {
      name: input.name,
      shortDescription: input.shortDescription,
      ctaLabel: input.ctaLabel,
      imageUrl: input.imageUrl,
      imageAlt: input.imageAlt,
      displayOrder: input.displayOrder,
      isActive: input.isActive,
    },
    create: {
      slug: input.slug,
      name: input.name,
      shortDescription: input.shortDescription,
      ctaLabel: input.ctaLabel,
      imageUrl: input.imageUrl,
      imageAlt: input.imageAlt,
      displayOrder: input.displayOrder,
      isActive: input.isActive,
    },
  });

  await prisma.auditEvent.create({
    data: {
      actorUserId: params.adminUserId,
      actorRole: UserRole.ADMIN,
      action: "CATALOG_CATEGORY_UPSERTED",
      entityType: "SERVICE_CATEGORY",
      entityId: category.id,
      reason: `Saved category "${category.name}" (active=${category.isActive}).`,
    },
  });

  return category;
}

export async function upsertAdminCity(params: { adminUserId: string; rawInput: unknown }) {
  const input = adminCitySchema.parse(params.rawInput);
  const cfg = getCountryConfig(input.countryCode);
  const city = await prisma.serviceCity.upsert({
    where: { slug: input.slug },
    update: {
      name: input.name,
      state: input.state,
      countryCode: cfg.code,
      currencyCode: (input.currencyCode || cfg.currencyCode).toUpperCase(),
      localities: input.localities,
      isLaunchActive: input.isLaunchActive,
      displayOrder: input.displayOrder,
    },
    create: {
      slug: input.slug,
      name: input.name,
      state: input.state,
      countryCode: cfg.code,
      currencyCode: (input.currencyCode || cfg.currencyCode).toUpperCase(),
      localities: input.localities,
      isLaunchActive: input.isLaunchActive,
      displayOrder: input.displayOrder,
    },
  });

  await prisma.auditEvent.create({
    data: {
      actorUserId: params.adminUserId,
      actorRole: UserRole.ADMIN,
      action: "CATALOG_CITY_UPSERTED",
      entityType: "SERVICE_CITY",
      entityId: city.id,
      reason: `Saved city "${city.name}" (${cfg.code}, active=${city.isLaunchActive}).`,
    },
  });

  return city;
}

