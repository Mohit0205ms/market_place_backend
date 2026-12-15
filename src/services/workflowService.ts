import crypto from "node:crypto";
import { LeadStatus, PortfolioModerationStatus, UserRole, VerificationStatus } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import {
  accountDeletionQuerySchema,
  agreementCreateSchema,
  clientAgreementActionSchema,
  clientEstimateActionSchema,
  estimateCreateSchema,
  leadAssignMemberSchema,
  leadDecisionSchema,
  leadMessageSchema,
  leadStarSchema,
  portfolioItemInputSchema,
  providerMemberInviteSchema,
  providerMemberRoleUpdateSchema,
  siteVisitSchema,
} from "../domain/validation.js";
import { computeProfileCompleteness, generateReferenceCode } from "../domain/marketplace.js";
import { buildAgreementTemplateText, computeTaxBreakdown, formatMoney, getCountryConfig } from "../domain/regions.js";
import { DomainError } from "../http/errors.js";
import { resolveProviderOrgAccess, type PermissionKey } from "./providerService.js";
import { activateProjectFromAgreementTx, authorizeClientEnquiry } from "./projectService.js";

async function assertAssignmentOrgAccess(
  userId: string,
  assignmentId: string,
  permission: PermissionKey
) {
  const { provider, actorRole } = await resolveProviderOrgAccess(userId, permission);
  const assignment = await prisma.providerLeadAssignment.findUnique({
    where: { id: assignmentId },
    include: {
      provider: {
        select: {
          id: true,
          ownerUserId: true,
          businessName: true,
          primaryCitySlug: true,
          countryCode: true,
          currencyCode: true,
        },
      },
      request: {
        select: {
          id: true,
          referenceCode: true,
          customerUserId: true,
          customerName: true,
          localityText: true,
          siteAddress: true,
          countryCode: true,
          currencyCode: true,
        },
      },
    },
  });
  if (!assignment || assignment.provider.id !== provider.id) {
    throw new DomainError("Lead assignment not found.", 404, "NOT_FOUND");
  }
  return { assignment, provider, actorRole };
}

export async function toggleLeadStar(params: {
  userId: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const input = leadStarSchema.parse(params.rawInput);
  await assertAssignmentOrgAccess(params.userId, params.assignmentId, "manageLeads");

  return prisma.providerLeadAssignment.update({
    where: { id: params.assignmentId },
    data: { isStarred: input.isStarred },
    select: { id: true, isStarred: true },
  });
}

export async function assignLeadToMember(params: {
  userId: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const input = leadAssignMemberSchema.parse(params.rawInput);
  const { provider } = await assertAssignmentOrgAccess(params.userId, params.assignmentId, "manageLeads");

  if (input.memberId) {
    const member = await prisma.providerMember.findFirst({
      where: { id: input.memberId, providerId: provider.id },
      select: { id: true, userId: true, name: true },
    });
    if (!member) {
      throw new DomainError("Selected member is not in your organization.", 400, "INVALID_MEMBER");
    }
    if (member.userId) {
      await prisma.appNotification.create({
        data: {
          userId: member.userId,
          title: "Lead assigned to you",
          body: `You were assigned a project enquiry in ${provider.businessName}.`,
          linkPath: "/provider/dashboard",
          category: "LEAD",
        },
      });
    }
  }

  return prisma.providerLeadAssignment.update({
    where: { id: params.assignmentId },
    data: { assignedMemberId: input.memberId || null },
    select: { id: true, assignedMemberId: true },
  });
}

export async function recordBrandLeadDecision(params: {
  userId: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const input = leadDecisionSchema.parse(params.rawInput);
  const { assignment } = await assertAssignmentOrgAccess(params.userId, params.assignmentId, "manageLeads");

  const nextLeadStatus: LeadStatus =
    input.decision === "ACCEPTED"
      ? LeadStatus.CONTACTED
      : input.decision === "DECLINED"
        ? LeadStatus.CLOSED_UNQUALIFIED
        : input.decision === "NEGOTIATION"
          ? LeadStatus.PROPOSAL_SENT
          : assignment.status;

  const shouldStartChat = input.decision === "ACCEPTED" && !assignment.chatStartedAt;

  return prisma.$transaction(
    async (tx) => {
      const updated = await tx.providerLeadAssignment.update({
        where: { id: assignment.id },
        data: {
          brandDecision: input.decision,
          status: nextLeadStatus,
          acknowledgedAt: assignment.acknowledgedAt ?? new Date(),
          chatStartedAt: shouldStartChat ? new Date() : assignment.chatStartedAt,
          providerNote: input.note !== undefined ? input.note : assignment.providerNote,
        },
      });

      await tx.leadStatusHistory.create({
        data: {
          assignmentId: assignment.id,
          fromStatus: assignment.status,
          toStatus: nextLeadStatus,
          changedByUserId: params.userId,
          note: `Brand marked lead as ${input.decision}${input.note ? `: ${input.note}` : ""}`,
        },
      });

      if (shouldStartChat) {
        await tx.leadMessage.create({
          data: {
            assignmentId: assignment.id,
            senderRole: "SYSTEM",
            senderName: "Gharsetu",
            message: `${assignment.provider.businessName} accepted your enquiry and opened chat to discuss project scope and site visit.`,
          },
        });
      }

      if (assignment.request.customerUserId) {
        await tx.appNotification.create({
          data: {
            userId: assignment.request.customerUserId,
            referenceCode: assignment.request.referenceCode,
            title: `${assignment.provider.businessName} updated enquiry status`,
            body: `Status changed to ${input.decision}.`,
            linkPath: "/customer",
            category: "LEAD",
          },
        });
      }

      return updated;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function postBrandMessage(params: {
  userId: string;
  senderName: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const input = leadMessageSchema.parse(params.rawInput);
  const { assignment } = await assertAssignmentOrgAccess(params.userId, params.assignmentId, "manageLeads");

  return prisma.$transaction(
    async (tx) => {
      if (!assignment.chatStartedAt) {
        await tx.providerLeadAssignment.update({
          where: { id: assignment.id },
          data: {
            chatStartedAt: new Date(),
            brandDecision: assignment.brandDecision === "PENDING" ? "ACCEPTED" : assignment.brandDecision,
            status: assignment.status === LeadStatus.NEW ? LeadStatus.CONTACTED : assignment.status,
            acknowledgedAt: assignment.acknowledgedAt ?? new Date(),
          },
        });
      }

      const msg = await tx.leadMessage.create({
        data: {
          assignmentId: assignment.id,
          senderRole: "BRAND",
          senderName: assignment.provider.businessName || params.senderName,
          message: input.message,
          attachmentsJson: input.attachments,
        },
      });

      if (assignment.request.customerUserId) {
        await tx.appNotification.create({
          data: {
            userId: assignment.request.customerUserId,
            referenceCode: assignment.request.referenceCode,
            title: `New message from ${assignment.provider.businessName}`,
            body: input.message.slice(0, 120),
            linkPath: "/customer",
            category: "MESSAGE",
          },
        });
      }

      return msg;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function scheduleOrCompleteSiteVisit(params: {
  userId: string;
  assignmentId: string;
  action: "SCHEDULE" | "COMPLETE";
  rawInput?: unknown;
}) {
  const { assignment } = await assertAssignmentOrgAccess(params.userId, params.assignmentId, "manageLeads");

  if (params.action === "COMPLETE") {
    return prisma.$transaction(
      async (tx) => {
        const res = await tx.providerLeadAssignment.update({
          where: { id: assignment.id },
          data: { siteVisitCompletedAt: new Date() },
        });
        await tx.leadMessage.create({
          data: {
            assignmentId: assignment.id,
            senderRole: "SYSTEM",
            senderName: "Gharsetu",
            message: `${assignment.provider.businessName} marked the site visit completed and can now share an estimation proposal.`,
          },
        });
        return res;
      },
      { maxWait: 10000, timeout: 20000 }
    );
  }

  const input = siteVisitSchema.parse(params.rawInput);
  const scheduledDate = new Date(input.scheduledAt);
  if (Number.isNaN(scheduledDate.getTime())) {
    throw new DomainError("Invalid site visit date/time.", 400, "INVALID_DATE");
  }

  return prisma.$transaction(
    async (tx) => {
      const res = await tx.providerLeadAssignment.update({
        where: { id: assignment.id },
        data: {
          siteVisitType: input.siteVisitType,
          siteVisitScheduledAt: scheduledDate,
          siteVisitMeetingLink: input.meetingLink || null,
          siteVisitNotes: input.notes || null,
          status: LeadStatus.CONSULTATION_PLANNED,
          brandDecision: assignment.brandDecision === "PENDING" ? "ACCEPTED" : assignment.brandDecision,
          chatStartedAt: assignment.chatStartedAt ?? new Date(),
        },
      });

      const modeLabel =
        input.siteVisitType === "ONLINE_VIDEO"
          ? `Online video walkthrough${input.meetingLink ? ` (${input.meetingLink})` : ""}`
          : `Manual on-site visit at ${assignment.request.localityText}`;

      const cfg = getCountryConfig(assignment.request.countryCode);
      await tx.leadMessage.create({
        data: {
          assignmentId: assignment.id,
          senderRole: "SYSTEM",
          senderName: "Gharsetu",
          message: `Site visit scheduled: ${modeLabel} on ${scheduledDate.toLocaleString(cfg.locale)}.`,
        },
      });

      if (assignment.request.customerUserId) {
        await tx.appNotification.create({
          data: {
            userId: assignment.request.customerUserId,
            referenceCode: assignment.request.referenceCode,
            title: `Site visit scheduled with ${assignment.provider.businessName}`,
            body: `${modeLabel} on ${scheduledDate.toLocaleString(cfg.locale)}.`,
            linkPath: "/customer",
            category: "VISIT",
          },
        });
      }

      return res;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function createEstimateProposal(params: {
  userId: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const input = estimateCreateSchema.parse(params.rawInput);
  const { assignment } = await assertAssignmentOrgAccess(params.userId, params.assignmentId, "sendEstimates");

  const latest = await prisma.estimateProposal.findFirst({
    where: { assignmentId: assignment.id },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const nextVersion = (latest?.version ?? 0) + 1;

  const cfg = getCountryConfig(assignment.request.countryCode || assignment.provider.countryCode);
  const currencyCode = (input.currencyCode || assignment.request.currencyCode || cfg.currencyCode).toUpperCase();
  const taxLabel = input.taxLabel?.trim() || cfg.taxLabel;
  const breakdown = computeTaxBreakdown(input.amountInr, input.taxRatePercent ?? 0);

  return prisma.$transaction(
    async (tx) => {
      const estimate = await tx.estimateProposal.create({
        data: {
          assignmentId: assignment.id,
          version: nextVersion,
          title: input.title,
          currencyCode,
          subtotalAmount: breakdown.subtotalAmount,
          taxRatePercent: breakdown.taxRatePercent,
          taxAmount: breakdown.taxAmount,
          taxLabel,
          amountInr: breakdown.totalAmount,
          summary: input.summary,
          lineItemsJson: input.lineItems,
          documentUrl: input.documentUrl || null,
          status: "SENT",
          brandSignedAt: new Date(),
          brandSignName: input.brandSignName,
        },
      });

      await tx.providerLeadAssignment.update({
        where: { id: assignment.id },
        data: {
          status: LeadStatus.PROPOSAL_SENT,
          brandDecision: "NEGOTIATION",
        },
      });

      await tx.leadMessage.create({
        data: {
          assignmentId: assignment.id,
          senderRole: "SYSTEM",
          senderName: "Gharsetu",
          message: `Estimation Proposal v${nextVersion} ("${input.title}" · ${formatMoney(breakdown.totalAmount, currencyCode)}) shared and e-signed by ${input.brandSignName}.`,
        },
      });

      if (assignment.request.customerUserId) {
        await tx.appNotification.create({
          data: {
            userId: assignment.request.customerUserId,
            referenceCode: assignment.request.referenceCode,
            title: `Estimate v${nextVersion} from ${assignment.provider.businessName}`,
            body: `"${input.title}" for ${formatMoney(breakdown.totalAmount, currencyCode)} is ready for review.`,
            linkPath: "/customer",
            category: "ESTIMATE",
          },
        });
      }

      return estimate;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function declineEstimateRevision(params: {
  userId: string;
  assignmentId: string;
  estimateId: string;
  reason?: string;
}) {
  const { assignment } = await assertAssignmentOrgAccess(params.userId, params.assignmentId, "sendEstimates");
  const est = await prisma.estimateProposal.findFirst({
    where: { id: params.estimateId, assignmentId: assignment.id },
  });
  if (!est) {
    throw new DomainError("Estimate proposal not found.", 404, "NOT_FOUND");
  }

  return prisma.$transaction(
    async (tx) => {
      const updated = await tx.estimateProposal.update({
        where: { id: est.id },
        data: {
          status: "REVISION_DECLINED",
          revisionReason: params.reason || est.revisionReason,
        },
      });

      await tx.leadMessage.create({
        data: {
          assignmentId: assignment.id,
          senderRole: "SYSTEM",
          senderName: "Gharsetu",
          message: `${assignment.provider.businessName} declined the revision request on Estimate v${est.version}${params.reason ? `: ${params.reason}` : "."}`,
        },
      });

      return updated;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

/**
 * Brand creates a versioned agreement (DRAFT or SENT_FOR_REVIEW) for customer review & e-signing.
 * Draft/review agreements DO NOT activate a Project until Client signs -> ACTIVE_SIGNED.
 */
export async function createAgreementVersion(params: {
  userId: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const input = agreementCreateSchema.parse(params.rawInput);
  const { assignment } = await assertAssignmentOrgAccess(
    params.userId,
    params.assignmentId,
    "manageAgreements"
  );

  const estimates = await prisma.estimateProposal.findMany({
    where: { assignmentId: assignment.id },
    orderBy: { version: "desc" },
  });

  const targetEstimate = input.estimateId
    ? estimates.find((e) => e.id === input.estimateId)
    : estimates[0];

  if (!targetEstimate) {
    throw new DomainError(
      "Create an estimation proposal first before preparing a project agreement.",
      400,
      "ESTIMATE_REQUIRED"
    );
  }

  const latestAgr = await prisma.projectAgreement.findFirst({
    where: { assignmentId: assignment.id },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const nextVersion = (latestAgr?.version ?? 0) + 1;
  const agreementCode = `AGR-${new Date().getFullYear()}-${crypto.randomInt(1000, 9999)}`;

  const cfg = getCountryConfig(assignment.request.countryCode || assignment.provider.countryCode);
  const currencyCode = targetEstimate.currencyCode || cfg.currencyCode;
  const subtotal = targetEstimate.subtotalAmount || targetEstimate.amountInr;
  const rate = input.taxRatePercent !== undefined ? input.taxRatePercent : targetEstimate.taxRatePercent;
  const breakdown = computeTaxBreakdown(subtotal, rate);

  const finalTerms =
    input.termsText?.trim() ||
    buildAgreementTemplateText({
      countryCode: cfg.code,
      currencyCode,
      customerName: assignment.request.customerName,
      providerName: assignment.provider.businessName,
      title: input.title,
      siteLocation: assignment.request.siteAddress || assignment.request.localityText,
      version: nextVersion,
      subtotalAmount: breakdown.subtotalAmount,
      taxLabel: targetEstimate.taxLabel || cfg.taxLabel,
      taxRatePercent: breakdown.taxRatePercent,
      taxAmount: breakdown.taxAmount,
      totalAmount: breakdown.totalAmount,
      scopeSummary: targetEstimate.summary,
      customTerms: input.customTerms,
    });

  return prisma.$transaction(
    async (tx) => {
      const agr = await tx.projectAgreement.create({
        data: {
          assignmentId: assignment.id,
          estimateId: targetEstimate.id,
          version: nextVersion,
          agreementCode,
          title: input.title,
          termsText: finalTerms,
          currencyCode,
          subtotalAmount: breakdown.subtotalAmount,
          taxRatePercent: breakdown.taxRatePercent,
          taxAmount: breakdown.taxAmount,
          amountInr: breakdown.totalAmount,
          signatureProvider: input.signatureProvider,
          brandSignedAt: input.sendForReview ? new Date() : null,
          brandSignName: input.brandSignName,
          status: input.sendForReview ? "SENT_FOR_REVIEW" : "DRAFT",
        },
      });

      if (input.sendForReview) {
        await tx.leadMessage.create({
          data: {
            assignmentId: assignment.id,
            senderRole: "SYSTEM",
            senderName: "Gharsetu",
            message: `Agreement ${agreementCode} (v${nextVersion}) sent for client review & signature.`,
          },
        });

        if (assignment.request.customerUserId) {
          await tx.appNotification.create({
            data: {
              userId: assignment.request.customerUserId,
              referenceCode: assignment.request.referenceCode,
              title: `Agreement v${nextVersion} ready for review (${agreementCode})`,
              body: `${assignment.provider.businessName} sent "${input.title}" for your review & e-signature.`,
              linkPath: "/customer",
              category: "AGREEMENT",
            },
          });
        }
      }

      return agr;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function actOnClientAgreement(params: {
  referenceCode: string;
  assignmentId: string;
  agreementId: string;
  customerUserId?: string | null;
  rawInput: unknown;
}) {
  const input = clientAgreementActionSchema.parse(params.rawInput);
  const req = await authorizeClientEnquiry({
    referenceCode: params.referenceCode,
    token: input.token,
    customerUserId: params.customerUserId,
  });

  const assignment = req.assignments.find((a) => a.id === params.assignmentId);
  if (!assignment) {
    throw new DomainError("Studio thread not found.", 404, "NOT_FOUND");
  }
  const agreement = assignment.agreements.find((g) => g.id === params.agreementId);
  if (!agreement) {
    throw new DomainError("Agreement version not found.", 404, "NOT_FOUND");
  }

  if (input.action === "REQUEST_CHANGES") {
    const feedback = input.feedback?.trim() || "Client requested revisions to agreement terms.";
    return prisma.$transaction(
      async (tx) => {
        const updated = await tx.projectAgreement.update({
          where: { id: agreement.id },
          data: { status: "CHANGES_REQUESTED", clientFeedback: feedback },
        });
        await tx.leadMessage.create({
          data: {
            assignmentId: assignment.id,
            senderRole: "SYSTEM",
            senderName: "Gharsetu",
            message: `${req.customerName} requested edits on Agreement ${agreement.agreementCode} (v${agreement.version}): ${feedback}`,
          },
        });
        await tx.appNotification.create({
          data: {
            userId: assignment.provider.ownerUserId,
            referenceCode: req.referenceCode,
            title: `Agreement v${agreement.version} revision requested`,
            body: feedback,
            linkPath: "/provider/dashboard",
            category: "AGREEMENT",
          },
        });
        return { agreement: updated, project: null };
      },
      { maxWait: 10000, timeout: 20000 }
    );
  }

  const signName = input.clientSignName?.trim() || req.customerName;
  return prisma.$transaction(
    async (tx) => {
      const now = new Date();
      await tx.projectAgreement.updateMany({
        where: { assignmentId: assignment.id, status: "ACTIVE_SIGNED" },
        data: { status: "SUPERSEDED" },
      });

      const signed = await tx.projectAgreement.update({
        where: { id: agreement.id },
        data: {
          status: "ACTIVE_SIGNED",
          brandSignedAt: agreement.brandSignedAt ?? now,
          brandSignName: agreement.brandSignName ?? assignment.provider.businessName,
          clientSignedAt: now,
          clientSignName: signName,
        },
      });

      await tx.providerLeadAssignment.update({
        where: { id: assignment.id },
        data: { status: LeadStatus.WON, brandDecision: "ACCEPTED" },
      });

      const project = await activateProjectFromAgreementTx(tx, {
        assignmentId: assignment.id,
        providerId: assignment.provider.id,
        customerUserId: req.customerUserId,
        countryCode: req.countryCode,
        currencyCode: agreement.currencyCode,
        agreementId: signed.id,
        title: signed.title,
        contractValue: signed.amountInr,
      });

      await tx.leadMessage.create({
        data: {
          assignmentId: assignment.id,
          senderRole: "SYSTEM",
          senderName: "Gharsetu",
          message: `${signName} e-signed Agreement ${signed.agreementCode} (v${signed.version}). Project ${project.projectCode} is now ACTIVE.`,
        },
      });

      await tx.appNotification.create({
        data: {
          userId: assignment.provider.ownerUserId,
          referenceCode: req.referenceCode,
          title: `Agreement signed & Project ${project.projectCode} active`,
          body: `${req.customerName} e-signed Agreement ${signed.agreementCode}.`,
          linkPath: "/provider/dashboard",
          category: "PROJECT",
        },
      });

      return { agreement: signed, project };
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function addPortfolioWork(params: { userId: string; rawInput: unknown }) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "managePortfolio");
  const input = portfolioItemInputSchema.parse(params.rawInput);

  let categoryId: string | null = null;
  if (input.categorySlug) {
    const cat = await prisma.serviceCategory.findUnique({
      where: { slug: input.categorySlug },
      select: { id: true },
    });
    categoryId = cat?.id ?? null;
  }

  const allImages = input.images.length > 0 ? input.images : [input.imageUrl];
  const moderationStatus =
    provider.verificationStatus === VerificationStatus.APPROVED
      ? PortfolioModerationStatus.APPROVED
      : PortfolioModerationStatus.PENDING;

  const item = await prisma.portfolioItem.create({
    data: {
      providerId: provider.id,
      categoryId,
      title: input.title,
      locality: input.locality,
      yearLabel: input.yearLabel,
      budgetLabel: input.budgetLabel || null,
      summary: input.summary || null,
      imageUrl: input.imageUrl,
      imageAlt: input.imageAlt,
      imagesJson: allImages,
      proposalDocUrl: input.proposalDocUrl || null,
      estimationDocUrl: input.estimationDocUrl || null,
      agreementDocUrl: input.agreementDocUrl || null,
      completionDocUrl: input.completionDocUrl || null,
      clientTestimonial: input.clientTestimonial || null,
      clientName: input.clientName || null,
      moderationStatus,
      displayOrder: provider.portfolioItems.length + 1,
    },
  });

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
    approvedPortfolioCount: provider.portfolioItems.length + (moderationStatus === PortfolioModerationStatus.APPROVED ? 1 : 0),
    attestationAccepted: Boolean(provider.attestationAcceptedAt),
  });

  await prisma.providerBusiness.update({
    where: { id: provider.id },
    data: { profileCompletenessScore: completeness.score },
  });

  return item;
}

export async function deletePortfolioWork(params: { userId: string; itemId: string }) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "managePortfolio");
  const existing = await prisma.portfolioItem.findFirst({
    where: { id: params.itemId, providerId: provider.id },
  });
  if (!existing) {
    throw new DomainError("Portfolio item not found.", 404, "NOT_FOUND");
  }
  await prisma.portfolioItem.delete({ where: { id: existing.id } });
  return { deleted: true, id: existing.id };
}

export async function inviteProviderMember(params: { userId: string; rawInput: unknown }) {
  const { provider, actorRole } = await resolveProviderOrgAccess(params.userId, "manageMembers");
  const input = providerMemberInviteSchema.parse(params.rawInput);

  if (input.role === "OWNER" && actorRole !== "OWNER") {
    throw new DomainError("Only the organization Owner can grant the OWNER role.", 403, "FORBIDDEN_ROLE");
  }

  const rawInviteToken = crypto.randomBytes(20).toString("hex");
  const inviteTokenHash = crypto.createHash("sha256").update(rawInviteToken).digest("hex");
  const inviteExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  const member = await prisma.providerMember.upsert({
    where: { providerId_email: { providerId: provider.id, email: input.email } },
    update: {
      name: input.name,
      phone: input.phone || null,
      role: input.role,
      inviteTokenHash,
      inviteExpiresAt,
    },
    create: {
      providerId: provider.id,
      name: input.name,
      email: input.email,
      phone: input.phone || null,
      role: input.role,
      status: "INVITED",
      inviteTokenHash,
      inviteExpiresAt,
    },
  });

  await prisma.auditEvent.create({
    data: {
      actorUserId: params.userId,
      actorRole: UserRole.PROVIDER,
      action: "PROVIDER_MEMBER_INVITED",
      entityType: "PROVIDER_MEMBER",
      entityId: member.id,
      reason: `Invited ${input.email} as ${input.role}.`,
    },
  });

  return { member, invitePath: `/invite/${rawInviteToken}` };
}

export async function updateProviderMemberRole(params: {
  userId: string;
  memberId: string;
  rawInput: unknown;
}) {
  const { provider, actorRole } = await resolveProviderOrgAccess(params.userId, "manageMembers");
  const input = providerMemberRoleUpdateSchema.parse(params.rawInput);

  const existing = await prisma.providerMember.findFirst({
    where: { id: params.memberId, providerId: provider.id },
  });
  if (!existing) {
    throw new DomainError("Team member not found.", 404, "NOT_FOUND");
  }
  if ((existing.role === "OWNER" || input.role === "OWNER") && actorRole !== "OWNER") {
    throw new DomainError("Only the organization Owner can modify OWNER roles.", 403, "FORBIDDEN_ROLE");
  }

  return prisma.providerMember.update({
    where: { id: existing.id },
    data: { role: input.role },
  });
}

export async function removeProviderMember(params: { userId: string; memberId: string }) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageMembers");
  const existing = await prisma.providerMember.findFirst({
    where: { id: params.memberId, providerId: provider.id },
  });
  if (!existing) {
    throw new DomainError("Team member not found.", 404, "NOT_FOUND");
  }
  if (existing.role === "OWNER" || existing.userId === provider.ownerUserId) {
    throw new DomainError("Cannot remove the primary organization Owner.", 400, "CANNOT_REMOVE_OWNER");
  }
  await prisma.providerMember.delete({ where: { id: existing.id } });
  return { deleted: true };
}

export async function requestAccountDeletionQuery(params: { userId: string; rawInput: unknown }) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageBillingOrDelete");
  const input = accountDeletionQuerySchema.parse(params.rawInput);

  const refCode = generateReferenceCode("TR");

  await prisma.$transaction(
    async (tx) => {
      await tx.providerBusiness.update({
        where: { id: provider.id },
        data: {
          deletionRequestedAt: new Date(),
          deletionReason: input.reason,
        },
      });

      await tx.trustReport.create({
        data: {
          referenceCode: refCode,
          reporterRole: "PROVIDER",
          reporterContact: provider.businessEmail,
          targetProviderId: provider.id,
          reasonCategory: "Account deletion / closure request",
          details: `Studio requested account deletion review: ${input.reason}`,
        },
      });

      await tx.auditEvent.create({
        data: {
          actorUserId: params.userId,
          actorRole: UserRole.PROVIDER,
          action: "ACCOUNT_DELETION_QUERY_SUBMITTED",
          entityType: "PROVIDER_BUSINESS",
          entityId: provider.id,
          reason: input.reason,
        },
      });
    },
    { maxWait: 10000, timeout: 20000 }
  );

  return { referenceCode: refCode, submitted: true };
}

export async function getClientEnquiryWorkspace(params: {
  referenceCode: string;
  token?: string | null;
  customerUserId?: string | null;
}) {
  const req = await authorizeClientEnquiry(params);
  return {
    referenceCode: req.referenceCode,
    countryCode: req.countryCode,
    currencyCode: req.currencyCode,
    categoryName: req.category.name,
    localityText: req.localityText,
    siteAddress: req.siteAddress,
    propertyType: req.propertyType,
    projectStage: req.projectStage,
    scopeDescription: req.scopeDescription,
    mediaAttachments: req.mediaAttachmentsJson,
    startTiming: req.startTiming,
    budgetRange: req.budgetRange,
    customerName: req.customerName,
    routingStatus: req.routingStatus,
    customerConfirmedAt: req.customerConfirmedAt,
    assignments: req.assignments.map((a) => ({
      id: a.id,
      status: a.status,
      brandDecision: a.brandDecision,
      chatStartedAt: a.chatStartedAt,
      siteVisitType: a.siteVisitType,
      siteVisitScheduledAt: a.siteVisitScheduledAt,
      siteVisitMeetingLink: a.siteVisitMeetingLink,
      siteVisitNotes: a.siteVisitNotes,
      siteVisitCompletedAt: a.siteVisitCompletedAt,
      provider: {
        id: a.provider.id,
        slug: a.provider.slug,
        businessName: a.provider.businessName,
        accountType: a.provider.accountType,
        countryCode: a.provider.countryCode,
        currencyCode: a.provider.currencyCode,
        primaryLocality: a.provider.primaryLocality,
        serviceAreasLabel: a.provider.serviceAreasLabel,
      },
      messages: a.messages,
      estimates: a.estimates,
      agreements: a.agreements,
      agreement: a.agreements[0] ?? null,
      project: a.project,
    })),
  };
}

export async function postClientMessage(params: {
  referenceCode: string;
  token?: string | null;
  customerUserId?: string | null;
  assignmentId: string;
  rawInput: unknown;
}) {
  const req = await authorizeClientEnquiry({
    referenceCode: params.referenceCode,
    token: params.token,
    customerUserId: params.customerUserId,
  });
  const assignment = req.assignments.find((a) => a.id === params.assignmentId);
  if (!assignment) {
    throw new DomainError("Studio thread not found for this request.", 404, "NOT_FOUND");
  }
  const input = leadMessageSchema.parse(params.rawInput);

  return prisma.$transaction(
    async (tx) => {
      const msg = await tx.leadMessage.create({
        data: {
          assignmentId: assignment.id,
          senderRole: "CLIENT",
          senderName: req.customerName,
          message: input.message,
          attachmentsJson: input.attachments,
        },
      });

      await tx.appNotification.create({
        data: {
          userId: assignment.provider.ownerUserId,
          referenceCode: req.referenceCode,
          title: `New message from ${req.customerName}`,
          body: input.message.slice(0, 120),
          linkPath: "/provider/dashboard",
          category: "MESSAGE",
        },
      });

      return msg;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function actOnClientEstimate(params: {
  referenceCode: string;
  assignmentId: string;
  estimateId: string;
  customerUserId?: string | null;
  rawInput: unknown;
}) {
  const input = clientEstimateActionSchema.parse(params.rawInput);
  const req = await authorizeClientEnquiry({
    referenceCode: params.referenceCode,
    token: input.token,
    customerUserId: params.customerUserId,
  });
  const assignment = req.assignments.find((a) => a.id === params.assignmentId);
  if (!assignment) {
    throw new DomainError("Studio thread not found.", 404, "NOT_FOUND");
  }
  const estimate = assignment.estimates.find((e) => e.id === params.estimateId);
  if (!estimate) {
    throw new DomainError("Estimate proposal not found.", 404, "NOT_FOUND");
  }

  if (input.action === "APPROVE") {
    const signName = input.clientSignName?.trim() || req.customerName;
    const agreementCode = `AGR-${new Date().getFullYear()}-${crypto.randomInt(1000, 9999)}`;
    const nextVersion = (assignment.agreements[0]?.version ?? 0) + 1;
    const termsText = buildAgreementTemplateText({
      countryCode: req.countryCode,
      currencyCode: estimate.currencyCode || req.currencyCode,
      customerName: req.customerName,
      providerName: assignment.provider.businessName,
      title: `${estimate.title} — Execution Agreement`,
      siteLocation: req.siteAddress || req.localityText,
      version: nextVersion,
      subtotalAmount: estimate.subtotalAmount || estimate.amountInr,
      taxLabel: estimate.taxLabel || getCountryConfig(req.countryCode).taxLabel,
      taxRatePercent: estimate.taxRatePercent,
      taxAmount: estimate.taxAmount,
      totalAmount: estimate.amountInr,
      scopeSummary: estimate.summary,
    });

    return prisma.$transaction(
      async (tx) => {
        const now = new Date();
        const updatedEst = await tx.estimateProposal.update({
          where: { id: estimate.id },
          data: {
            status: "APPROVED",
            clientSignedAt: now,
            clientSignName: signName,
          },
        });

        await tx.projectAgreement.updateMany({
          where: { assignmentId: assignment.id, status: "ACTIVE_SIGNED" },
          data: { status: "SUPERSEDED" },
        });

        const agreement = await tx.projectAgreement.create({
          data: {
            assignmentId: assignment.id,
            estimateId: estimate.id,
            version: nextVersion,
            agreementCode,
            title: `${estimate.title} — Execution Agreement`,
            termsText,
            currencyCode: estimate.currencyCode || req.currencyCode,
            subtotalAmount: estimate.subtotalAmount || estimate.amountInr,
            taxRatePercent: estimate.taxRatePercent,
            taxAmount: estimate.taxAmount,
            amountInr: estimate.amountInr,
            brandSignedAt: estimate.brandSignedAt ?? now,
            brandSignName: estimate.brandSignName ?? assignment.provider.businessName,
            clientSignedAt: now,
            clientSignName: signName,
            status: "ACTIVE_SIGNED",
          },
        });

        await tx.providerLeadAssignment.update({
          where: { id: assignment.id },
          data: { status: LeadStatus.WON, brandDecision: "ACCEPTED" },
        });

        await tx.projectRequest.update({
          where: { id: req.id },
          data: {
            customerConfirmedAt: req.customerConfirmedAt ?? now,
            customerConfirmationMethod: req.customerConfirmationMethod ?? "estimate_esign",
          },
        });

        const project = await activateProjectFromAgreementTx(tx, {
          assignmentId: assignment.id,
          providerId: assignment.provider.id,
          customerUserId: req.customerUserId,
          countryCode: req.countryCode,
          currencyCode: agreement.currencyCode,
          agreementId: agreement.id,
          title: agreement.title,
          contractValue: agreement.amountInr,
        });

        await tx.leadMessage.create({
          data: {
            assignmentId: assignment.id,
            senderRole: "SYSTEM",
            senderName: "Gharsetu",
            message: `${signName} approved Estimate v${estimate.version}. Agreement ${agreement.agreementCode} and Project ${project.projectCode} are now ACTIVE.`,
          },
        });

        await tx.appNotification.create({
          data: {
            userId: assignment.provider.ownerUserId,
            referenceCode: req.referenceCode,
            title: `Estimate approved! Project ${project.projectCode} active`,
            body: `${signName} signed Agreement ${agreement.agreementCode}.`,
            linkPath: "/provider/dashboard",
            category: "PROJECT",
          },
        });

        return { estimate: updatedEst, agreement, project };
      },
      { maxWait: 10000, timeout: 20000 }
    );
  }

  if (input.action === "REVISION") {
    const reason = input.revisionReason?.trim() || "Client requested a revision to the estimate.";
    return prisma.$transaction(
      async (tx) => {
        const updatedEst = await tx.estimateProposal.update({
          where: { id: estimate.id },
          data: { status: "REVISION_REQUESTED", revisionReason: reason },
        });

        await tx.leadMessage.create({
          data: {
            assignmentId: assignment.id,
            senderRole: "SYSTEM",
            senderName: "Gharsetu",
            message: `${req.customerName} requested a revision on Estimate v${estimate.version}: ${reason}`,
          },
        });

        await tx.appNotification.create({
          data: {
            userId: assignment.provider.ownerUserId,
            referenceCode: req.referenceCode,
            title: `Revision requested on Estimate v${estimate.version}`,
            body: reason,
            linkPath: "/provider/dashboard",
            category: "ESTIMATE",
          },
        });

        return { estimate: updatedEst, agreement: null, project: null };
      },
      { maxWait: 10000, timeout: 20000 }
    );
  }

  const rejectReason = input.revisionReason?.trim() || "Client declined the estimate proposal.";
  return prisma.$transaction(
    async (tx) => {
      const updatedEst = await tx.estimateProposal.update({
        where: { id: estimate.id },
        data: { status: "REJECTED", revisionReason: rejectReason },
      });

      await tx.providerLeadAssignment.update({
        where: { id: assignment.id },
        data: { status: LeadStatus.LOST, lossReason: rejectReason },
      });

      await tx.leadMessage.create({
        data: {
          assignmentId: assignment.id,
          senderRole: "SYSTEM",
          senderName: "Gharsetu",
          message: `${req.customerName} rejected Estimate v${estimate.version}: ${rejectReason}`,
        },
      });

      return { estimate: updatedEst, agreement: null, project: null };
    },
    { maxWait: 10000, timeout: 20000 }
  );
}
