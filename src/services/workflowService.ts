import crypto from "node:crypto";
import { LeadStatus, PortfolioModerationStatus, UserRole, VerificationStatus } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import {
  accountDeletionQuerySchema,
  clientEstimateActionSchema,
  estimateCreateSchema,
  leadDecisionSchema,
  leadMessageSchema,
  leadStarSchema,
  portfolioItemInputSchema,
  providerMemberInviteSchema,
  providerMemberRoleUpdateSchema,
  siteVisitSchema,
} from "../domain/validation.js";
import { computeProfileCompleteness, generateReferenceCode } from "../domain/marketplace.js";
import { DomainError } from "../http/errors.js";

async function assertProviderOwnership(userId: string) {
  const provider = await prisma.providerBusiness.findFirst({
    where: { ownerUserId: userId },
    include: {
      categories: true,
      portfolioItems: { where: { moderationStatus: PortfolioModerationStatus.APPROVED } },
    },
  });
  if (!provider) {
    throw new DomainError("Provider business not found.", 404, "NOT_FOUND");
  }
  return provider;
}

async function assertAssignmentOwnership(userId: string, assignmentId: string) {
  const assignment = await prisma.providerLeadAssignment.findUnique({
    where: { id: assignmentId },
    include: {
      provider: {
        select: { id: true, ownerUserId: true, businessName: true, primaryCitySlug: true },
      },
      request: { select: { id: true, referenceCode: true, customerName: true, localityText: true } },
    },
  });
  if (!assignment || assignment.provider.ownerUserId !== userId) {
    throw new DomainError("Lead assignment not found.", 404, "NOT_FOUND");
  }
  return assignment;
}

export async function toggleLeadStar(params: {
  userId: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const input = leadStarSchema.parse(params.rawInput);
  await assertAssignmentOwnership(params.userId, params.assignmentId);

  return prisma.providerLeadAssignment.update({
    where: { id: params.assignmentId },
    data: { isStarred: input.isStarred },
    select: { id: true, isStarred: true },
  });
}

export async function recordBrandLeadDecision(params: {
  userId: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const input = leadDecisionSchema.parse(params.rawInput);
  const assignment = await assertAssignmentOwnership(params.userId, params.assignmentId);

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
  const assignment = await assertAssignmentOwnership(params.userId, params.assignmentId);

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

      return tx.leadMessage.create({
        data: {
          assignmentId: assignment.id,
          senderRole: "BRAND",
          senderName: assignment.provider.businessName || params.senderName,
          message: input.message,
          attachmentsJson: input.attachments,
        },
      });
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
  const assignment = await assertAssignmentOwnership(params.userId, params.assignmentId);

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

      await tx.leadMessage.create({
        data: {
          assignmentId: assignment.id,
          senderRole: "SYSTEM",
          senderName: "Gharsetu",
          message: `Site visit scheduled: ${modeLabel} on ${scheduledDate.toLocaleString("en-IN")}.`,
        },
      });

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
  const assignment = await assertAssignmentOwnership(params.userId, params.assignmentId);

  const latest = await prisma.estimateProposal.findFirst({
    where: { assignmentId: assignment.id },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const nextVersion = (latest?.version ?? 0) + 1;

  return prisma.$transaction(
    async (tx) => {
      const estimate = await tx.estimateProposal.create({
        data: {
          assignmentId: assignment.id,
          version: nextVersion,
          title: input.title,
          amountInr: input.amountInr,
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
          message: `Estimation Proposal v${nextVersion} ("${input.title}" · ₹${input.amountInr.toLocaleString("en-IN")}) shared and e-signed by ${input.brandSignName}.`,
        },
      });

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
  const assignment = await assertAssignmentOwnership(params.userId, params.assignmentId);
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

export async function addPortfolioWork(params: { userId: string; rawInput: unknown }) {
  const provider = await assertProviderOwnership(params.userId);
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
  const provider = await assertProviderOwnership(params.userId);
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
  const provider = await assertProviderOwnership(params.userId);
  const input = providerMemberInviteSchema.parse(params.rawInput);

  const member = await prisma.providerMember.upsert({
    where: { providerId_email: { providerId: provider.id, email: input.email } },
    update: { name: input.name, phone: input.phone || null, role: input.role },
    create: {
      providerId: provider.id,
      name: input.name,
      email: input.email,
      phone: input.phone || null,
      role: input.role,
      status: "INVITED",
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

  return member;
}

export async function updateProviderMemberRole(params: {
  userId: string;
  memberId: string;
  rawInput: unknown;
}) {
  const provider = await assertProviderOwnership(params.userId);
  const input = providerMemberRoleUpdateSchema.parse(params.rawInput);

  const existing = await prisma.providerMember.findFirst({
    where: { id: params.memberId, providerId: provider.id },
  });
  if (!existing) {
    throw new DomainError("Team member not found.", 404, "NOT_FOUND");
  }

  return prisma.providerMember.update({
    where: { id: existing.id },
    data: { role: input.role },
  });
}

export async function removeProviderMember(params: { userId: string; memberId: string }) {
  const provider = await assertProviderOwnership(params.userId);
  const existing = await prisma.providerMember.findFirst({
    where: { id: params.memberId, providerId: provider.id },
  });
  if (!existing) {
    throw new DomainError("Team member not found.", 404, "NOT_FOUND");
  }
  await prisma.providerMember.delete({ where: { id: existing.id } });
  return { deleted: true };
}

export async function requestAccountDeletionQuery(params: { userId: string; rawInput: unknown }) {
  const provider = await assertProviderOwnership(params.userId);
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

async function verifyClientRequestToken(referenceCode: string, token: string) {
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const req = await prisma.projectRequest.findUnique({
    where: { referenceCode },
    include: {
      category: { select: { name: true, slug: true } },
      assignments: {
        orderBy: { createdAt: "asc" },
        include: {
          provider: {
            select: { id: true, slug: true, businessName: true, primaryLocality: true, serviceAreasLabel: true },
          },
          messages: { orderBy: { createdAt: "asc" } },
          estimates: { orderBy: { version: "desc" } },
          agreement: true,
        },
      },
    },
  });

  if (!req || !req.customerConfirmationTokenHash || req.customerConfirmationTokenHash !== tokenHash) {
    throw new DomainError("Invalid or expired client enquiry link.", 401, "INVALID_TOKEN");
  }
  return req;
}

export async function getClientEnquiryWorkspace(params: { referenceCode: string; token: string }) {
  const req = await verifyClientRequestToken(params.referenceCode, params.token);
  return {
    referenceCode: req.referenceCode,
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
      provider: a.provider,
      messages: a.messages,
      estimates: a.estimates,
      agreement: a.agreement,
    })),
  };
}

export async function postClientMessage(params: {
  referenceCode: string;
  token: string;
  assignmentId: string;
  rawInput: unknown;
}) {
  const req = await verifyClientRequestToken(params.referenceCode, params.token);
  const assignment = req.assignments.find((a) => a.id === params.assignmentId);
  if (!assignment) {
    throw new DomainError("Studio thread not found for this request.", 404, "NOT_FOUND");
  }
  const input = leadMessageSchema.parse(params.rawInput);

  return prisma.leadMessage.create({
    data: {
      assignmentId: assignment.id,
      senderRole: "CLIENT",
      senderName: req.customerName,
      message: input.message,
      attachmentsJson: input.attachments,
    },
  });
}

export async function actOnClientEstimate(params: {
  referenceCode: string;
  assignmentId: string;
  estimateId: string;
  rawInput: unknown;
}) {
  const input = clientEstimateActionSchema.parse(params.rawInput);
  const req = await verifyClientRequestToken(params.referenceCode, input.token);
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
    const termsText = `Project Agreement between ${req.customerName} ("Client") and ${assignment.provider.businessName} ("Brand") for ${estimate.title} at ${req.siteAddress || req.localityText}. Approved Estimate v${estimate.version} total: ₹${estimate.amountInr.toLocaleString("en-IN")}. Scope: ${estimate.summary}`;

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

        const agreement = await tx.projectAgreement.upsert({
          where: { assignmentId: assignment.id },
          update: {
            estimateId: estimate.id,
            title: `${estimate.title} — Execution Agreement`,
            termsText,
            amountInr: estimate.amountInr,
            brandSignedAt: estimate.brandSignedAt ?? now,
            brandSignName: estimate.brandSignName ?? assignment.provider.businessName,
            clientSignedAt: now,
            clientSignName: signName,
            status: "ACTIVE_SIGNED",
          },
          create: {
            assignmentId: assignment.id,
            estimateId: estimate.id,
            agreementCode,
            title: `${estimate.title} — Execution Agreement`,
            termsText,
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

        await tx.leadMessage.create({
          data: {
            assignmentId: assignment.id,
            senderRole: "SYSTEM",
            senderName: "Gharsetu",
            message: `${signName} approved and e-signed Estimate v${estimate.version}. Agreement ${agreement.agreementCode} has been generated with dual e-signatures.`,
          },
        });

        return { estimate: updatedEst, agreement };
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

        return { estimate: updatedEst, agreement: null };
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

      return { estimate: updatedEst, agreement: null };
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

