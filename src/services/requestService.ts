import crypto from "node:crypto";
import {
  ContactMethod,
  LeadStatus,
  RequestRoutingStatus,
  RoutingType,
  SubscriptionStatus,
  VerificationStatus,
} from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { buildCustomerConsentText, CONSENT_VERSION } from "../domain/constants.js";
import { computeRequestContentHash, generateReferenceCode, rankProviders } from "../domain/marketplace.js";
import { getCountryConfig, normalizeGlobalPhone } from "../domain/regions.js";
import { projectRequestSchema } from "../domain/validation.js";
import { DomainError } from "../http/errors.js";
import { processPendingOutboxBatch } from "./notificationWorker.js";

const DEFAULT_ROUTING_CAP = Number(process.env.DEFAULT_ROUTING_CAP ?? "3");

export async function submitProjectRequest(params: {
  rawInput: unknown;
  customerUserId?: string | null;
  idempotencyKey?: string | null;
  ipHash?: string | null;
  deviceClass?: string;
}) {
  const input = projectRequestSchema.parse(params.rawInput);
  const countryCfg = getCountryConfig(input.countryCode);
  const currencyCode = (input.currencyCode || countryCfg.currencyCode).toUpperCase();

  if (params.idempotencyKey) {
    const existing = await prisma.projectRequest.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
      include: { category: { select: { name: true, slug: true } } },
    });
    if (existing) {
      return {
        id: existing.id,
        referenceCode: existing.referenceCode,
        categoryName: existing.category.name,
        localityText: existing.localityText,
        startTiming: existing.startTiming,
        budgetRange: existing.budgetRange,
        preferredContactMethod: existing.preferredContactMethod,
        routingStatus: existing.routingStatus,
        routedCount: 0,
        idempotentReplay: true,
      };
    }
  }

  const category = await prisma.serviceCategory.findUnique({
    where: { slug: input.categorySlug },
    select: { id: true, name: true, slug: true },
  });
  if (!category) {
    throw new DomainError("Selected service category is unavailable.", 400, "INVALID_CATEGORY");
  }

  let preferredProvider: { id: string; businessName: string; slug: string } | null = null;
  if (input.preferredProviderSlug) {
    preferredProvider = await prisma.providerBusiness.findFirst({
      where: { slug: input.preferredProviderSlug, verificationStatus: VerificationStatus.APPROVED },
      select: { id: true, businessName: true, slug: true },
    });
  }

  const normalizedPhone = normalizeGlobalPhone(input.customerPhone || "", countryCfg.code);
  const contactIdentifier = normalizedPhone || input.customerEmail || input.customerName;
  const contentHash = computeRequestContentHash({
    phoneOrEmail: contactIdentifier,
    citySlug: input.citySlug,
    categoryId: category.id,
    scopeDescription: input.scopeDescription,
  });

  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const likelyDuplicate = await prisma.projectRequest.findFirst({
    where: { contentHash, createdAt: { gte: twentyFourHoursAgo } },
    select: { id: true, referenceCode: true },
  });

  const eligibleCandidates = await prisma.providerBusiness.findMany({
    where: {
      primaryCitySlug: input.citySlug.toLowerCase(),
      verificationStatus: VerificationStatus.APPROVED,
      isAcceptingLeads: true,
      subscription: {
        is: { status: { in: [SubscriptionStatus.PILOT_ACTIVE, SubscriptionStatus.ACTIVE] } },
      },
      categories: { some: { categoryId: category.id } },
    },
    select: {
      id: true,
      ownerUserId: true,
      businessName: true,
      businessEmail: true,
      primaryLocality: true,
      serviceAreas: true,
      propertyTypes: true,
      profileCompletenessScore: true,
      categories: { select: { category: { select: { slug: true } } } },
      _count: { select: { portfolioItems: true } },
    },
  });

  const ranked = rankProviders(
    eligibleCandidates.map((c) => ({
      ...c,
      categorySlugs: c.categories.map((cat) => cat.category.slug),
      approvedPortfolioCount: c._count.portfolioItems,
    })),
    {
      categorySlugs: [category.slug],
      localityQuery: input.localityText,
      propertyTypes: input.propertyType ? [input.propertyType] : undefined,
    }
  );

  const selectedProviders: {
    id: string;
    ownerUserId: string;
    businessName: string;
    businessEmail: string;
    routingType: RoutingType;
    routingReason: string;
  }[] = [];

  if (!likelyDuplicate) {
    if (preferredProvider) {
      const match = eligibleCandidates.find((c) => c.id === preferredProvider!.id);
      if (match) {
        selectedProviders.push({
          id: match.id,
          ownerUserId: match.ownerUserId,
          businessName: match.businessName,
          businessEmail: match.businessEmail,
          routingType: RoutingType.DIRECT_REQUEST,
          routingReason: `Homeowner requested callback via ${match.businessName} profile.`,
        });
      }
    }

    for (const item of ranked) {
      if (selectedProviders.length >= DEFAULT_ROUTING_CAP) break;
      if (selectedProviders.some((s) => s.id === item.provider.id)) continue;
      selectedProviders.push({
        id: item.provider.id,
        ownerUserId: item.provider.ownerUserId,
        businessName: item.provider.businessName,
        businessEmail: item.provider.businessEmail,
        routingType: RoutingType.AUTO,
        routingReason: `Matched on ${item.matchReasons.join(", ")} (cap ${DEFAULT_ROUTING_CAP}).`,
      });
    }
  }

  const referenceCode = generateReferenceCode("GS");
  const rawConfirmToken = crypto.randomBytes(16).toString("hex");
  const confirmTokenHash = crypto.createHash("sha256").update(rawConfirmToken).digest("hex");

  const routingStatus: RequestRoutingStatus = likelyDuplicate
    ? RequestRoutingStatus.FLAGGED_DUPLICATE
    : selectedProviders.length > 0
      ? RequestRoutingStatus.ROUTED
      : RequestRoutingStatus.NEW;

  const created = await prisma.$transaction(
    async (tx) => {
      const reqRecord = await tx.projectRequest.create({
        data: {
          referenceCode,
          idempotencyKey: params.idempotencyKey || null,
          contentHash,
          categoryId: category.id,
          customerUserId: params.customerUserId || null,
          countryCode: countryCfg.code,
          currencyCode,
          citySlug: input.citySlug.toLowerCase(),
          localityText: input.localityText,
          siteAddress: input.siteAddress || null,
          propertyType: input.propertyType || null,
          projectStage: input.projectStage,
          scopeDescription: input.scopeDescription,
          mediaAttachmentsJson: input.mediaAttachments,
          startTiming: input.startTiming,
          budgetRange: input.budgetRange,
          customerName: input.customerName,
          customerPhone: normalizedPhone,
          customerEmail: input.customerEmail || null,
          preferredContactMethod: input.preferredContactMethod as ContactMethod,
          preferredProviderId: preferredProvider?.id ?? null,
          routingStatus,
          duplicateOfRequestId: likelyDuplicate?.id ?? null,
          flagReason: likelyDuplicate
            ? `Possible duplicate of ${likelyDuplicate.referenceCode} within 24h window.`
            : null,
          customerConfirmationTokenHash: confirmTokenHash,
          ...(selectedProviders.length > 0
            ? {
                assignments: {
                  create: selectedProviders.map((sp) => ({
                    providerId: sp.id,
                    status: LeadStatus.NEW,
                    routingType: sp.routingType,
                    routingReason: sp.routingReason,
                    statusHistory: {
                      create: {
                        fromStatus: null,
                        toStatus: LeadStatus.NEW,
                        note: sp.routingReason,
                      },
                    },
                  })),
                },
              }
            : {}),
        },
      });

      const analyticsRows = [
        {
          eventName: "project_request_submitted",
          deviceClass: params.deviceClass || "web",
          citySlug: input.citySlug.toLowerCase(),
          categorySlug: category.slug,
          providerId: preferredProvider?.id ?? null,
          requestId: reqRecord.id,
          metadataJson: {
            routingStatus,
            routedCount: selectedProviders.length,
            consentGranted: true,
          },
        },
        ...(selectedProviders.length > 0
          ? [
              {
                eventName: "project_request_routed",
                citySlug: input.citySlug.toLowerCase(),
                categorySlug: category.slug,
                requestId: reqRecord.id,
                metadataJson: { providerCount: selectedProviders.length, manualOrAuto: "auto" },
              },
            ]
          : []),
      ];

      await Promise.all([
        tx.consentRecord.create({
          data: {
            subjectType: "CUSTOMER_REQUEST",
            subjectId: reqRecord.id,
            consentVersion: CONSENT_VERSION,
            consentText: buildCustomerConsentText(preferredProvider?.businessName),
            granted: true,
            ipHash: params.ipHash || null,
          },
        }),
        selectedProviders.length > 0
          ? tx.notificationOutbox.createMany({
              data: selectedProviders.map((sp) => ({
                channel: "EMAIL",
                recipientType: "PROVIDER",
                recipientAddress: sp.businessEmail,
                templateKey: "new_lead_assigned",
                payloadJson: {
                  referenceCode,
                  categorySlug: category.slug,
                  citySlug: input.citySlug.toLowerCase(),
                  inboxUrl: "/provider/leads",
                },
              })),
            })
          : Promise.resolve(),
        selectedProviders.length > 0
          ? tx.appNotification.createMany({
              data: selectedProviders.map((sp) => ({
                userId: sp.ownerUserId,
                referenceCode,
                title: `New enquiry ${referenceCode}`,
                body: `${input.customerName} submitted a ${category.name} enquiry for ${input.localityText} (${input.budgetRange}).`,
                linkPath: "/provider/dashboard",
                category: "LEAD",
              })),
            })
          : Promise.resolve(),
        tx.analyticsEvent.createMany({ data: analyticsRows }),
      ]);

      return reqRecord;
    },
    { maxWait: 10000, timeout: 20000 }
  );

  void processPendingOutboxBatch(10).catch((err) => {
    console.warn("Outbox flush deferred:", err);
  });

  return {
    id: created.id,
    referenceCode: created.referenceCode,
    categoryName: category.name,
    localityText: created.localityText,
    startTiming: created.startTiming,
    budgetRange: created.budgetRange,
    preferredContactMethod: created.preferredContactMethod,
    routingStatus: created.routingStatus,
    routedCount: selectedProviders.length,
    confirmationPath: `/request/confirm?ref=${encodeURIComponent(created.referenceCode)}&token=${rawConfirmToken}`,
    enquiryPortalPath: `/enquiry/${encodeURIComponent(created.referenceCode)}?token=${rawConfirmToken}`,
    idempotentReplay: false,
  };
}

export async function confirmCustomerConnection(params: {
  referenceCode: string;
  token: string;
  method?: string;
}) {
  const tokenHash = crypto.createHash("sha256").update(params.token).digest("hex");
  const req = await prisma.projectRequest.findUnique({
    where: { referenceCode: params.referenceCode },
    select: {
      id: true,
      referenceCode: true,
      customerConfirmationTokenHash: true,
      customerConfirmedAt: true,
      citySlug: true,
    },
  });

  if (!req || !req.customerConfirmationTokenHash || req.customerConfirmationTokenHash !== tokenHash) {
    throw new DomainError("Invalid or expired confirmation link.", 400, "INVALID_TOKEN");
  }

  if (!req.customerConfirmedAt) {
    await prisma.$transaction(async (tx) => {
      await tx.projectRequest.update({
        where: { id: req.id },
        data: {
          customerConfirmedAt: new Date(),
          customerConfirmationMethod: params.method || "customer_link",
        },
      });

      await tx.analyticsEvent.create({
        data: {
          eventName: "customer_connection_confirmed",
          citySlug: req.citySlug,
          requestId: req.id,
          metadataJson: { method: params.method || "customer_link" },
        },
      });
    });
  }

  return { referenceCode: req.referenceCode, confirmed: true };
}

