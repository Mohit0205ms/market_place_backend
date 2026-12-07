import {
  LeadStatus,
  PortfolioModerationStatus,
  SubscriptionPlanCode,
  SubscriptionStatus,
  UserRole,
  VerificationStatus,
} from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { hashPassword } from "../auth/password.js";
import { CONSENT_VERSION, type LeadStatusKey } from "../domain/constants.js";
import {
  computeProfileCompleteness,
  isValidLeadTransition,
  slugify,
} from "../domain/marketplace.js";
import { leadStatusUpdateSchema, providerApplicationSchema } from "../domain/validation.js";
import { DomainError } from "../http/errors.js";
import { processPendingOutboxBatch } from "./notificationWorker.js";

export async function submitProviderApplication(rawInput: unknown, ipHash?: string | null) {
  const input = providerApplicationSchema.parse(rawInput);

  const existingUser = await prisma.user.findUnique({
    where: { email: input.email },
    select: { id: true },
  });
  if (existingUser) {
    throw new DomainError(
      "An account with this business email already exists. Please sign in to manage your profile.",
      409,
      "EMAIL_EXISTS"
    );
  }

  const categories = await prisma.serviceCategory.findMany({
    where: { slug: { in: input.categorySlugs }, isActive: true },
    select: { id: true, slug: true },
  });
  if (categories.length === 0) {
    throw new DomainError("Select at least one valid service category.", 400, "INVALID_CATEGORIES");
  }

  const baseSlug = slugify(input.businessName) || "studio";
  const slugCount = await prisma.providerBusiness.count({
    where: { slug: { startsWith: baseSlug } },
  });
  const uniqueSlug = slugCount === 0 ? baseSlug : `${baseSlug}-${slugCount + 1}`;

  const completeness = computeProfileCompleteness({
    businessName: input.businessName,
    tagline: input.tagline,
    overview: input.overview,
    primaryLocality: input.primaryLocality,
    serviceAreas: input.serviceAreas,
    propertyTypes: input.propertyTypes,
    gstOrRegistrationRef: input.gstOrRegistrationRef || null,
    establishedYear: input.establishedYear ?? null,
    categoriesCount: categories.length,
    approvedPortfolioCount: 0,
    attestationAccepted: true,
  });

  const catSlugToId = new Map(categories.map((c) => [c.slug, c.id]));

  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: input.email,
        passwordHash: hashPassword(input.password),
        fullName: input.fullName,
        phone: input.businessPhone,
        role: UserRole.PROVIDER,
      },
    });

    const provider = await tx.providerBusiness.create({
      data: {
        slug: uniqueSlug,
        ownerUserId: user.id,
        businessName: input.businessName,
        tagline: input.tagline,
        overview: input.overview,
        primaryCitySlug: input.primaryCitySlug.toLowerCase(),
        primaryLocality: input.primaryLocality,
        serviceAreasLabel: input.serviceAreasLabel,
        serviceAreas: input.serviceAreas,
        propertyTypes: input.propertyTypes,
        minBudgetLakhs: input.minBudgetLakhs,
        maxBudgetLakhs: input.maxBudgetLakhs ?? null,
        establishedYear: input.establishedYear ?? null,
        gstOrRegistrationRef: input.gstOrRegistrationRef || null,
        businessPhone: input.businessPhone,
        businessEmail: input.email,
        verificationStatus: VerificationStatus.PENDING_REVIEW,
        verificationChecksJson: { entityChecked: false, portfolioAttested: true },
        attestationAcceptedAt: new Date(),
        isAcceptingLeads: true,
        profileCompletenessScore: completeness.score,
      },
    });

    await tx.providerCategory.createMany({
      data: categories.map((c) => ({ providerId: provider.id, categoryId: c.id })),
    });

    for (let i = 0; i < input.portfolioItems.length; i++) {
      const item = input.portfolioItems[i]!;
      await tx.portfolioItem.create({
        data: {
          providerId: provider.id,
          categoryId: item.categorySlug ? catSlugToId.get(item.categorySlug) ?? null : null,
          title: item.title,
          locality: item.locality,
          yearLabel: item.yearLabel,
          summary: item.summary || null,
          imageUrl: item.imageUrl,
          imageAlt: item.imageAlt,
          isFeatured: i === 0,
          moderationStatus: PortfolioModerationStatus.PENDING,
          displayOrder: i + 1,
        },
      });
    }

    await tx.providerSubscription.create({
      data: {
        providerId: provider.id,
        planCode: SubscriptionPlanCode.PILOT_FREE,
        status: SubscriptionStatus.PILOT_ACTIVE,
        priceInr: 0,
        billingCycleDays: 90,
        termsAcceptedAt: new Date(),
        notes: "Initial pilot onboarding entitlement (no payment charged).",
      },
    });

    await tx.consentRecord.create({
      data: {
        subjectType: "PROVIDER_APPLICATION",
        subjectId: provider.id,
        consentVersion: CONSENT_VERSION,
        consentText:
          "I confirm that all business details are accurate and that our firm holds rights to publish all submitted project photographs.",
        granted: true,
        ipHash: ipHash || null,
      },
    });

    await tx.auditEvent.create({
      data: {
        actorUserId: user.id,
        actorRole: UserRole.PROVIDER,
        action: "PROVIDER_APPLICATION_SUBMITTED",
        entityType: "PROVIDER_BUSINESS",
        entityId: provider.id,
        reason: "New studio application submitted for operations review.",
      },
    });

    await tx.analyticsEvent.create({
      data: {
        eventName: "provider_application_submitted",
        citySlug: provider.primaryCitySlug,
        providerId: provider.id,
        metadataJson: {
          categoriesCount: categories.length,
          portfolioCount: input.portfolioItems.length,
        },
      },
    });

    await tx.notificationOutbox.create({
      data: {
        channel: "EMAIL",
        recipientType: "ADMIN",
        recipientAddress: "ops@gharsetu.in",
        templateKey: "provider_application_received",
        payloadJson: { providerSlug: provider.slug, citySlug: provider.primaryCitySlug },
      },
    });

    return { user, provider };
  });

  void processPendingOutboxBatch(5).catch(() => {});

  return {
    userId: created.user.id,
    providerId: created.provider.id,
    slug: created.provider.slug,
    verificationStatus: created.provider.verificationStatus,
  };
}

export async function getProviderWorkspaceForUser(userId: string) {
  const provider = await prisma.providerBusiness.findFirst({
    where: { ownerUserId: userId },
    include: {
      categories: { include: { category: true } },
      portfolioItems: { orderBy: { displayOrder: "asc" } },
      subscription: true,
    },
  });

  if (!provider) return null;

  const assignments = await prisma.providerLeadAssignment.findMany({
    where: { providerId: provider.id },
    orderBy: { createdAt: "desc" },
    include: {
      request: {
        select: {
          id: true,
          referenceCode: true,
          localityText: true,
          citySlug: true,
          propertyType: true,
          projectStage: true,
          scopeDescription: true,
          startTiming: true,
          budgetRange: true,
          customerName: true,
          customerPhone: true,
          customerEmail: true,
          preferredContactMethod: true,
          createdAt: true,
          category: { select: { name: true, slug: true } },
        },
      },
      statusHistory: { orderBy: { createdAt: "desc" }, take: 10 },
    },
  });

  const approvedPortfolioCount = provider.portfolioItems.filter(
    (item) => item.moderationStatus === PortfolioModerationStatus.APPROVED
  ).length;

  const completeness = computeProfileCompleteness({
    businessName: provider.businessName,
    tagline: provider.tagline,
    overview: provider.overview,
    primaryLocality: provider.primaryLocality,
    serviceAreas: provider.serviceAreas,
    propertyTypes: provider.propertyTypes,
    gstOrRegistrationRef: provider.gstOrRegistrationRef,
    establishedYear: provider.establishedYear,
    categoriesCount: provider.categories.length,
    approvedPortfolioCount,
    attestationAccepted: Boolean(provider.attestationAcceptedAt),
  });

  const funnelCounts = {
    total: assignments.length,
    newCount: assignments.filter((a) => a.status === LeadStatus.NEW).length,
    activeCount: assignments.filter((a) =>
      ["CONTACTED", "CONSULTATION_PLANNED", "PROPOSAL_SENT"].includes(a.status)
    ).length,
    wonCount: assignments.filter((a) => a.status === LeadStatus.WON).length,
    closedCount: assignments.filter((a) =>
      ["LOST", "CLOSED_UNQUALIFIED"].includes(a.status)
    ).length,
  };

  return { provider, completeness, assignments, funnelCounts };
}

export async function toggleProviderAvailability(userId: string, isAcceptingLeads: boolean) {
  const provider = await prisma.providerBusiness.findFirst({
    where: { ownerUserId: userId },
    select: { id: true, isAcceptingLeads: true },
  });
  if (!provider) {
    throw new DomainError("Provider business not found.", 404, "NOT_FOUND");
  }

  return prisma.$transaction(async (tx) => {
    const res = await tx.providerBusiness.update({
      where: { id: provider.id },
      data: { isAcceptingLeads },
      select: { id: true, isAcceptingLeads: true },
    });

    await tx.auditEvent.create({
      data: {
        actorUserId: userId,
        actorRole: UserRole.PROVIDER,
        action: isAcceptingLeads ? "PROVIDER_RESUMED_LEADS" : "PROVIDER_PAUSED_LEADS",
        entityType: "PROVIDER_BUSINESS",
        entityId: provider.id,
        reason: isAcceptingLeads
          ? "Provider resumed lead availability."
          : "Provider paused availability for new leads.",
      },
    });

    return res;
  });
}

export async function updateProviderLeadStatus(params: {
  userId: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const input = leadStatusUpdateSchema.parse(params.rawInput);

  const assignment = await prisma.providerLeadAssignment.findUnique({
    where: { id: params.assignmentId },
    include: {
      provider: { select: { id: true, ownerUserId: true, primaryCitySlug: true } },
      request: { select: { id: true, referenceCode: true } },
    },
  });

  if (!assignment || assignment.provider.ownerUserId !== params.userId) {
    throw new DomainError("Lead assignment not found.", 404, "NOT_FOUND");
  }

  if (!isValidLeadTransition(assignment.status as LeadStatusKey, input.status)) {
    throw new DomainError(
      `Cannot move lead from ${assignment.status} to ${input.status}.`,
      400,
      "INVALID_STATUS_TRANSITION"
    );
  }

  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const res = await tx.providerLeadAssignment.update({
      where: { id: assignment.id },
      data: {
        status: input.status as LeadStatus,
        providerNote: input.providerNote !== undefined ? input.providerNote : assignment.providerNote,
        lossReason: input.lossReason !== undefined ? input.lossReason : assignment.lossReason,
        acknowledgedAt: assignment.acknowledgedAt ?? now,
        contactAttemptsCount: input.recordContactAttempt
          ? assignment.contactAttemptsCount + 1
          : assignment.contactAttemptsCount,
        lastContactedAt: input.recordContactAttempt ? now : assignment.lastContactedAt,
      },
    });

    await tx.leadStatusHistory.create({
      data: {
        assignmentId: assignment.id,
        fromStatus: assignment.status,
        toStatus: input.status as LeadStatus,
        changedByUserId: params.userId,
        note:
          input.providerNote ||
          (input.recordContactAttempt ? "Contact attempt logged." : `Status updated to ${input.status}.`),
      },
    });

    await tx.analyticsEvent.create({
      data: {
        eventName: input.recordContactAttempt
          ? "provider_contact_attempt_recorded"
          : "provider_lead_status_changed",
        citySlug: assignment.provider.primaryCitySlug,
        providerId: assignment.provider.id,
        requestId: assignment.request.id,
        metadataJson: { fromStatus: assignment.status, toStatus: input.status },
      },
    });

    return res;
  });
}

export async function updateProviderProfileDetails(params: {
  userId: string;
  tagline: string;
  overview: string;
  serviceAreasLabel: string;
  serviceAreas: string[];
  minBudgetLakhs: number;
  maxBudgetLakhs: number | null;
}) {
  const provider = await prisma.providerBusiness.findFirst({
    where: { ownerUserId: params.userId },
    include: {
      categories: true,
      portfolioItems: { where: { moderationStatus: PortfolioModerationStatus.APPROVED } },
    },
  });

  if (!provider) {
    throw new DomainError("Provider business not found.", 404, "NOT_FOUND");
  }

  const completeness = computeProfileCompleteness({
    businessName: provider.businessName,
    tagline: params.tagline,
    overview: params.overview,
    primaryLocality: provider.primaryLocality,
    serviceAreas: params.serviceAreas,
    propertyTypes: provider.propertyTypes,
    gstOrRegistrationRef: provider.gstOrRegistrationRef,
    establishedYear: provider.establishedYear,
    categoriesCount: provider.categories.length,
    approvedPortfolioCount: provider.portfolioItems.length,
    attestationAccepted: Boolean(provider.attestationAcceptedAt),
  });

  return prisma.$transaction(async (tx) => {
    const res = await tx.providerBusiness.update({
      where: { id: provider.id },
      data: {
        tagline: params.tagline.trim(),
        overview: params.overview.trim(),
        serviceAreasLabel: params.serviceAreasLabel.trim(),
        serviceAreas: params.serviceAreas,
        minBudgetLakhs: params.minBudgetLakhs,
        maxBudgetLakhs: params.maxBudgetLakhs,
        profileCompletenessScore: completeness.score,
      },
    });

    await tx.auditEvent.create({
      data: {
        actorUserId: params.userId,
        actorRole: UserRole.PROVIDER,
        action: "PROVIDER_PROFILE_UPDATED",
        entityType: "PROVIDER_BUSINESS",
        entityId: provider.id,
        reason: "Provider updated business overview, service areas, or typical budget range.",
      },
    });

    return res;
  });
}

