import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import {
  changeOrderCreateSchema,
  clientChangeOrderActionSchema,
  clientHandoverConfirmSchema,
  clientMilestoneReviewSchema,
  milestoneCreateSchema,
  milestoneUpdateSchema,
  projectHandoverSchema,
  projectReviewCreateSchema,
  projectStatusUpdateSchema,
  projectUpdateCreateSchema,
  reviewReplySchema,
  snagToggleSchema,
  taskCreateSchema,
  taskUpdateSchema,
} from "../domain/validation.js";
import { formatMoney, getCountryConfig } from "../domain/regions.js";
import { DomainError } from "../http/errors.js";
import { resolveProviderOrgAccess, type PermissionKey } from "./providerService.js";

/**
 * External signature integration boundary.
 * Checks if real external provider credentials are configured; otherwise uses explicit
 * consent-based platform audit trail without pretending external CA certification.
 */
export function getSignatureIntegrationStatus() {
  return {
    builtInAuditConsent: true,
    docusignConfigured: Boolean(process.env.DOCUSIGN_ACCESS_TOKEN && process.env.DOCUSIGN_ACCOUNT_ID),
    digisignerConfigured: Boolean(process.env.DIGISIGNER_API_KEY),
    aadhaarEsignConfigured: Boolean(process.env.AADHAAR_ESIGN_ASP_ID && process.env.AADHAAR_ESIGN_CERT),
  };
}

export async function authorizeClientEnquiry(params: {
  referenceCode: string;
  token?: string | null;
  customerUserId?: string | null;
}) {
  const req = await prisma.projectRequest.findUnique({
    where: { referenceCode: params.referenceCode },
    include: {
      category: { select: { name: true, slug: true } },
      assignments: {
        orderBy: { createdAt: "asc" },
        include: {
          provider: {
            select: {
              id: true,
              ownerUserId: true,
              slug: true,
              businessName: true,
              accountType: true,
              countryCode: true,
              currencyCode: true,
              primaryLocality: true,
              serviceAreasLabel: true,
            },
          },
          messages: { orderBy: { createdAt: "asc" } },
          estimates: { orderBy: { version: "desc" } },
          agreements: { orderBy: { version: "desc" } },
          project: {
            include: {
              milestones: { orderBy: { displayOrder: "asc" } },
              tasks: { orderBy: { createdAt: "asc" } },
              updates: {
                where: { visibility: "SHARED_WITH_CLIENT" },
                orderBy: { createdAt: "desc" },
              },
              changeOrders: { orderBy: { version: "desc" } },
              review: true,
            },
          },
        },
      },
    },
  });

  if (!req) {
    throw new DomainError("Enquiry not found.", 404, "NOT_FOUND");
  }

  const matchesCustomerSession =
    Boolean(params.customerUserId) && req.customerUserId === params.customerUserId;

  let matchesToken = false;
  if (params.token && req.customerConfirmationTokenHash) {
    const tokenHash = crypto.createHash("sha256").update(params.token).digest("hex");
    matchesToken = req.customerConfirmationTokenHash === tokenHash;
  }

  if (!matchesCustomerSession && !matchesToken) {
    throw new DomainError("Invalid or unauthorized enquiry access.", 401, "INVALID_TOKEN");
  }

  return req;
}

/**
 * Ensures an ACTIVE Project record exists once an agreement is dual-signed.
 * Runs inside a Prisma transaction so activation is atomic with agreement signing.
 */
export async function activateProjectFromAgreementTx(
  tx: Prisma.TransactionClient,
  params: {
    assignmentId: string;
    providerId: string;
    customerUserId: string | null;
    countryCode: string;
    currencyCode: string;
    agreementId: string;
    title: string;
    contractValue: number;
  }
) {
  const existing = await tx.project.findUnique({
    where: { assignmentId: params.assignmentId },
  });

  if (existing) {
    return tx.project.update({
      where: { id: existing.id },
      data: {
        activeAgreementId: params.agreementId,
        contractValue: params.contractValue,
        status: existing.status === "COMPLETED" ? "ACTIVE" : existing.status,
      },
    });
  }

  const projectCode = `PRJ-${new Date().getFullYear()}-${crypto.randomInt(1000, 9999)}`;
  const project = await tx.project.create({
    data: {
      projectCode,
      assignmentId: params.assignmentId,
      providerId: params.providerId,
      customerUserId: params.customerUserId,
      activeAgreementId: params.agreementId,
      title: params.title,
      countryCode: getCountryConfig(params.countryCode).code,
      currencyCode: params.currencyCode,
      contractValue: params.contractValue,
      status: "ACTIVE",
      milestones: {
        create: [
          {
            title: "Project Kickoff & Site Mobilization",
            description: "Initial site measurements, mobilization, and schedule sign-off.",
            displayOrder: 1,
            amount: Math.round(params.contractValue * 0.2),
            status: "IN_PROGRESS",
          },
          {
            title: "Core Execution & Mid-Stage Inspection",
            description: "Primary design/civil execution milestone and quality verification.",
            displayOrder: 2,
            amount: Math.round(params.contractValue * 0.5),
            status: "PENDING",
          },
          {
            title: "Final Finishing & Handover",
            description: "Snag closure, final documentation, and project handover sign-off.",
            displayOrder: 3,
            amount: Math.max(0, params.contractValue - Math.round(params.contractValue * 0.2) - Math.round(params.contractValue * 0.5)),
            status: "PENDING",
          },
        ],
      },
    },
  });

  await tx.projectUpdate.create({
    data: {
      projectId: project.id,
      authorName: "Gharsetu Platform",
      authorRole: "SYSTEM",
      updateType: "PROGRESS",
      visibility: "SHARED_WITH_CLIENT",
      title: `Project ${projectCode} Activated`,
      notes: `Execution workspace created automatically after dual-signed agreement (${formatMoney(params.contractValue, params.currencyCode)}).`,
    },
  });

  return project;
}

async function assertProviderProjectAccess(userId: string, projectId: string, permission: PermissionKey) {
  const { provider } = await resolveProviderOrgAccess(userId, permission);
  const project = await prisma.project.findFirst({
    where: { id: projectId, providerId: provider.id },
    include: {
      assignment: {
        include: {
          request: { select: { referenceCode: true, customerUserId: true, customerName: true } },
        },
      },
    },
  });
  if (!project) {
    throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");
  }
  return { provider, project };
}

export async function updateProjectStatus(params: {
  userId: string;
  projectId: string;
  rawInput: unknown;
}) {
  const input = projectStatusUpdateSchema.parse(params.rawInput);
  const { project } = await assertProviderProjectAccess(params.userId, params.projectId, "manageProjects");

  if (input.status === "COMPLETED" && project.status !== "HANDOVER_PENDING" && project.status !== "COMPLETED") {
    throw new DomainError(
      "Initiate project handover for client confirmation before marking as COMPLETED.",
      400,
      "INVALID_STATE_TRANSITION"
    );
  }

  return prisma.project.update({
    where: { id: project.id },
    data: {
      status: input.status,
      ...(input.targetEndDate ? { targetEndDate: new Date(input.targetEndDate) } : {}),
    },
  });
}

export async function createProjectMilestone(params: {
  userId: string;
  projectId: string;
  rawInput: unknown;
}) {
  const input = milestoneCreateSchema.parse(params.rawInput);
  const { project } = await assertProviderProjectAccess(params.userId, params.projectId, "manageProjects");

  const count = await prisma.projectMilestone.count({ where: { projectId: project.id } });
  return prisma.projectMilestone.create({
    data: {
      projectId: project.id,
      title: input.title,
      description: input.description || null,
      displayOrder: count + 1,
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
      amount: input.amount,
      status: "PENDING",
    },
  });
}

export async function updateProjectMilestoneStatus(params: {
  userId: string;
  projectId: string;
  milestoneId: string;
  rawInput: unknown;
}) {
  const input = milestoneUpdateSchema.parse(params.rawInput);
  const { provider, project } = await assertProviderProjectAccess(
    params.userId,
    params.projectId,
    "manageProjects"
  );

  const milestone = await prisma.projectMilestone.findFirst({
    where: { id: params.milestoneId, projectId: project.id },
  });
  if (!milestone) {
    throw new DomainError("Milestone not found.", 404, "NOT_FOUND");
  }

  const updated = await prisma.projectMilestone.update({
    where: { id: milestone.id },
    data: {
      status: input.status,
      deliverableUrl: input.deliverableUrl !== undefined ? input.deliverableUrl || null : milestone.deliverableUrl,
    },
  });

  if (input.status === "READY_FOR_REVIEW" && project.assignment?.request.customerUserId) {
    await prisma.appNotification.create({
      data: {
        userId: project.assignment.request.customerUserId,
        referenceCode: project.assignment.request.referenceCode,
        title: `Milestone ready for review: ${milestone.title}`,
        body: `${provider.businessName} marked milestone "${milestone.title}" ready for your review.`,
        linkPath: `/customer`,
        category: "PROJECT",
      },
    });
  }

  return updated;
}

export async function reviewProjectMilestoneByClient(params: {
  referenceCode: string;
  projectId: string;
  milestoneId: string;
  customerUserId?: string | null;
  rawInput: unknown;
}) {
  const input = clientMilestoneReviewSchema.parse(params.rawInput);
  const req = await authorizeClientEnquiry({
    referenceCode: params.referenceCode,
    token: input.token,
    customerUserId: params.customerUserId,
  });

  const assignment = req.assignments.find((a) => a.project?.id === params.projectId);
  if (!assignment?.project) {
    throw new DomainError("Project not found for this enquiry.", 404, "NOT_FOUND");
  }

  const milestone = assignment.project.milestones.find((m) => m.id === params.milestoneId);
  if (!milestone) {
    throw new DomainError("Milestone not found.", 404, "NOT_FOUND");
  }

  const nextStatus = input.action === "APPROVE" ? "APPROVED" : "IN_PROGRESS";
  const updated = await prisma.$transaction(
    async (tx) => {
      const m = await tx.projectMilestone.update({
        where: { id: milestone.id },
        data: {
          status: nextStatus,
          clientReviewNote: input.note || null,
          approvedAt: input.action === "APPROVE" ? new Date() : null,
        },
      });

      await tx.appNotification.create({
        data: {
          userId: assignment.provider.ownerUserId,
          referenceCode: req.referenceCode,
          title:
            input.action === "APPROVE"
              ? `Client approved milestone: ${milestone.title}`
              : `Client requested updates on milestone: ${milestone.title}`,
          body: input.note || `${req.customerName} responded to milestone "${milestone.title}".`,
          linkPath: `/provider/dashboard`,
          category: "PROJECT",
        },
      });

      return m;
    },
    { maxWait: 10000, timeout: 20000 }
  );

  return updated;
}

export async function createProjectTask(params: {
  userId: string;
  projectId: string;
  rawInput: unknown;
}) {
  const input = taskCreateSchema.parse(params.rawInput);
  const { provider, project } = await assertProviderProjectAccess(
    params.userId,
    params.projectId,
    "manageProjects"
  );

  if (input.assignedMemberId) {
    const member = await prisma.providerMember.findFirst({
      where: { id: input.assignedMemberId, providerId: provider.id },
      select: { id: true },
    });
    if (!member) {
      throw new DomainError("Assigned member does not belong to your organization.", 400, "INVALID_MEMBER");
    }
  }

  if (input.dependsOnTaskId) {
    const dep = await prisma.projectTask.findFirst({
      where: { id: input.dependsOnTaskId, projectId: project.id },
      select: { id: true },
    });
    if (!dep) {
      throw new DomainError("Dependency task does not belong to this project.", 400, "INVALID_DEPENDENCY");
    }
  }

  return prisma.projectTask.create({
    data: {
      projectId: project.id,
      milestoneId: input.milestoneId || null,
      assignedMemberId: input.assignedMemberId || null,
      dependsOnTaskId: input.dependsOnTaskId || null,
      stageName: input.stageName || null,
      title: input.title,
      description: input.description || null,
      priority: input.priority,
      checklistJson: input.checklist,
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
      status: "TODO",
    },
  });
}

export async function updateProjectTask(params: {
  userId: string;
  projectId: string;
  taskId: string;
  rawInput: unknown;
}) {
  const input = taskUpdateSchema.parse(params.rawInput);
  const { provider, project } = await assertProviderProjectAccess(
    params.userId,
    params.projectId,
    "manageProjects"
  );

  const task = await prisma.projectTask.findFirst({
    where: { id: params.taskId, projectId: project.id },
  });
  if (!task) {
    throw new DomainError("Task not found.", 404, "NOT_FOUND");
  }

  if (input.assignedMemberId) {
    const member = await prisma.providerMember.findFirst({
      where: { id: input.assignedMemberId, providerId: provider.id },
      select: { id: true },
    });
    if (!member) {
      throw new DomainError("Assigned member does not belong to your organization.", 400, "INVALID_MEMBER");
    }
  }

  if (input.dependsOnTaskId) {
    if (input.dependsOnTaskId === task.id) {
      throw new DomainError("A task cannot depend on itself.", 400, "INVALID_DEPENDENCY");
    }
    const dep = await prisma.projectTask.findFirst({
      where: { id: input.dependsOnTaskId, projectId: project.id },
      select: { id: true },
    });
    if (!dep) {
      throw new DomainError("Dependency task does not belong to this project.", 400, "INVALID_DEPENDENCY");
    }
  }

  return prisma.projectTask.update({
    where: { id: task.id },
    data: {
      ...(input.status ? { status: input.status } : {}),
      ...(input.priority ? { priority: input.priority } : {}),
      ...(input.assignedMemberId !== undefined ? { assignedMemberId: input.assignedMemberId || null } : {}),
      ...(input.dependsOnTaskId !== undefined ? { dependsOnTaskId: input.dependsOnTaskId || null } : {}),
      ...(input.stageName !== undefined ? { stageName: input.stageName || null } : {}),
      ...(input.checklist !== undefined ? { checklistJson: input.checklist } : {}),
    },
  });
}

export async function postProjectUpdate(params: {
  userId: string;
  authorName: string;
  projectId: string;
  rawInput: unknown;
}) {
  const input = projectUpdateCreateSchema.parse(params.rawInput);
  const { provider, project } = await assertProviderProjectAccess(
    params.userId,
    params.projectId,
    "manageProjects"
  );

  const snagStatus = input.updateType === "SNAG" ? input.snagStatus || "OPEN" : null;
  const update = await prisma.projectUpdate.create({
    data: {
      projectId: project.id,
      authorName: `${params.authorName} (${provider.businessName})`,
      authorRole: "BRAND",
      updateType: input.updateType,
      visibility: input.visibility,
      title: input.title,
      notes: input.notes,
      attachmentsJson: input.attachments,
      snagStatus,
    },
  });

  if (input.visibility === "SHARED_WITH_CLIENT" && project.assignment?.request.customerUserId) {
    await prisma.appNotification.create({
      data: {
        userId: project.assignment.request.customerUserId,
        referenceCode: project.assignment.request.referenceCode,
        title: `Project update: ${input.title}`,
        body: `${provider.businessName} posted a ${input.updateType.toLowerCase()} update.`,
        linkPath: "/customer",
        category: "PROJECT",
      },
    });
  }

  return update;
}

export async function toggleSnagUpdateStatus(params: {
  userId: string;
  projectId: string;
  updateId: string;
  rawInput: unknown;
}) {
  const input = snagToggleSchema.parse(params.rawInput);
  const { project } = await assertProviderProjectAccess(params.userId, params.projectId, "manageProjects");

  const existing = await prisma.projectUpdate.findFirst({
    where: { id: params.updateId, projectId: project.id, updateType: "SNAG" },
  });
  if (!existing) {
    throw new DomainError("Snag item not found.", 404, "NOT_FOUND");
  }

  return prisma.projectUpdate.update({
    where: { id: existing.id },
    data: { snagStatus: input.snagStatus },
  });
}

export async function createChangeOrder(params: {
  userId: string;
  projectId: string;
  rawInput: unknown;
}) {
  const input = changeOrderCreateSchema.parse(params.rawInput);
  const { provider, project } = await assertProviderProjectAccess(
    params.userId,
    params.projectId,
    "manageAgreements"
  );

  const agreementId = project.activeAgreementId;
  if (!agreementId) {
    throw new DomainError("No active signed agreement found for change order.", 400, "NO_ACTIVE_AGREEMENT");
  }

  const latest = await prisma.changeOrder.findFirst({
    where: { projectId: project.id },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const nextVersion = (latest?.version ?? 0) + 1;

  const co = await prisma.changeOrder.create({
    data: {
      projectId: project.id,
      agreementId,
      version: nextVersion,
      title: input.title,
      description: input.description,
      currencyCode: project.currencyCode,
      amountDelta: input.amountDelta,
      timelineDeltaDays: input.timelineDeltaDays,
      status: "SENT",
      brandSignName: input.brandSignName,
      brandSignedAt: new Date(),
    },
  });

  if (project.assignment?.request.customerUserId) {
    await prisma.appNotification.create({
      data: {
        userId: project.assignment.request.customerUserId,
        referenceCode: project.assignment.request.referenceCode,
        title: `Change Order v${nextVersion}: ${input.title}`,
        body: `${provider.businessName} proposed a change order (${input.amountDelta >= 0 ? "+" : ""}${formatMoney(input.amountDelta, project.currencyCode)}).`,
        linkPath: "/customer",
        category: "AGREEMENT",
      },
    });
  }

  return co;
}

export async function respondToChangeOrder(params: {
  referenceCode: string;
  projectId: string;
  changeOrderId: string;
  customerUserId?: string | null;
  rawInput: unknown;
}) {
  const input = clientChangeOrderActionSchema.parse(params.rawInput);
  const req = await authorizeClientEnquiry({
    referenceCode: params.referenceCode,
    token: input.token,
    customerUserId: params.customerUserId,
  });

  const assignment = req.assignments.find((a) => a.project?.id === params.projectId);
  const project = assignment?.project;
  if (!assignment || !project) {
    throw new DomainError("Project not found.", 404, "NOT_FOUND");
  }

  const co = project.changeOrders.find((c) => c.id === params.changeOrderId);
  if (!co) {
    throw new DomainError("Change order not found.", 404, "NOT_FOUND");
  }
  if (co.status !== "SENT") {
    throw new DomainError("This change order has already been finalized.", 400, "ALREADY_FINALIZED");
  }

  return prisma.$transaction(
    async (tx) => {
      const now = new Date();
      const updatedCo = await tx.changeOrder.update({
        where: { id: co.id },
        data: {
          status: input.action === "APPROVE" ? "APPROVED" : "REJECTED",
          clientSignName: input.action === "APPROVE" ? input.clientSignName?.trim() || req.customerName : null,
          clientSignedAt: input.action === "APPROVE" ? now : null,
          clientFeedback: input.feedback || null,
        },
      });

      if (input.action === "APPROVE") {
        const nextValue = Math.max(0, project.contractValue + co.amountDelta);
        const nextEndDate =
          project.targetEndDate && co.timelineDeltaDays !== 0
            ? new Date(project.targetEndDate.getTime() + co.timelineDeltaDays * 86400_000)
            : project.targetEndDate;

        await tx.project.update({
          where: { id: project.id },
          data: {
            contractValue: nextValue,
            ...(nextEndDate ? { targetEndDate: nextEndDate } : {}),
          },
        });

        await tx.projectUpdate.create({
          data: {
            projectId: project.id,
            authorName: req.customerName,
            authorRole: "CLIENT",
            updateType: "PROGRESS",
            visibility: "SHARED_WITH_CLIENT",
            title: `Change Order v${co.version} Approved`,
            notes: `Revised contract value: ${formatMoney(nextValue, project.currencyCode)} (${co.amountDelta >= 0 ? "+" : ""}${formatMoney(co.amountDelta, project.currencyCode)}, timeline ${co.timelineDeltaDays >= 0 ? "+" : ""}${co.timelineDeltaDays} days).`,
          },
        });
      }

      await tx.appNotification.create({
        data: {
          userId: assignment.provider.ownerUserId,
          referenceCode: req.referenceCode,
          title: `Change Order v${co.version} ${input.action === "APPROVE" ? "Approved" : "Rejected"}`,
          body: `${req.customerName} ${input.action === "APPROVE" ? "approved & signed" : "declined"} "${co.title}".`,
          linkPath: "/provider/dashboard",
          category: "AGREEMENT",
        },
      });

      return updatedCo;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function initiateProjectHandover(params: {
  userId: string;
  projectId: string;
  rawInput: unknown;
}) {
  const input = projectHandoverSchema.parse(params.rawInput);
  const { provider, project } = await assertProviderProjectAccess(
    params.userId,
    params.projectId,
    "manageProjects"
  );

  return prisma.$transaction(
    async (tx) => {
      const updated = await tx.project.update({
        where: { id: project.id },
        data: {
          status: "HANDOVER_PENDING",
          handoverRequestedAt: new Date(),
          handoverNotes: input.handoverNotes,
          handoverCertUrl: input.handoverCertUrl || null,
        },
      });

      await tx.projectUpdate.create({
        data: {
          projectId: project.id,
          authorName: provider.businessName,
          authorRole: "BRAND",
          updateType: "HANDOVER_PACK",
          visibility: "SHARED_WITH_CLIENT",
          title: "Project Handover Submitted for Client Confirmation",
          notes: input.handoverNotes,
          attachmentsJson: input.handoverCertUrl
            ? [{ url: input.handoverCertUrl, mediaType: "DOCUMENT", name: "Handover Certificate" }]
            : [],
        },
      });

      if (project.assignment?.request.customerUserId) {
        await tx.appNotification.create({
          data: {
            userId: project.assignment.request.customerUserId,
            referenceCode: project.assignment.request.referenceCode,
            title: `Handover ready for confirmation (${project.projectCode})`,
            body: `${provider.businessName} submitted the handover pack for final sign-off.`,
            linkPath: "/customer",
            category: "PROJECT",
          },
        });
      }

      return updated;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function confirmProjectHandoverByClient(params: {
  referenceCode: string;
  projectId: string;
  customerUserId?: string | null;
  rawInput: unknown;
}) {
  const input = clientHandoverConfirmSchema.parse(params.rawInput);
  const req = await authorizeClientEnquiry({
    referenceCode: params.referenceCode,
    token: input.token,
    customerUserId: params.customerUserId,
  });

  const assignment = req.assignments.find((a) => a.project?.id === params.projectId);
  const project = assignment?.project;
  if (!assignment || !project) {
    throw new DomainError("Project not found.", 404, "NOT_FOUND");
  }

  return prisma.$transaction(
    async (tx) => {
      const now = new Date();
      const updated = await tx.project.update({
        where: { id: project.id },
        data: { status: "COMPLETED", completedAt: now },
      });

      if (project.activeAgreementId) {
        await tx.projectAgreement.updateMany({
          where: { id: project.activeAgreementId, status: "ACTIVE_SIGNED" },
          data: { status: "COMPLETED" },
        });
      }

      await tx.projectUpdate.create({
        data: {
          projectId: project.id,
          authorName: req.customerName,
          authorRole: "CLIENT",
          updateType: "HANDOVER_PACK",
          visibility: "SHARED_WITH_CLIENT",
          title: "Handover Confirmed & Project Completed",
          notes: `${req.customerName} confirmed final project handover.`,
        },
      });

      await tx.appNotification.create({
        data: {
          userId: assignment.provider.ownerUserId,
          referenceCode: req.referenceCode,
          title: `Project completed (${project.projectCode})`,
          body: `${req.customerName} confirmed project handover completion.`,
          linkPath: "/provider/dashboard",
          category: "PROJECT",
        },
      });

      return updated;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function submitVerifiedProjectReview(params: {
  referenceCode: string;
  projectId: string;
  customerUserId?: string | null;
  rawInput: unknown;
}) {
  const input = projectReviewCreateSchema.parse(params.rawInput);
  const req = await authorizeClientEnquiry({
    referenceCode: params.referenceCode,
    token: input.token,
    customerUserId: params.customerUserId,
  });

  const assignment = req.assignments.find((a) => a.project?.id === params.projectId);
  const project = assignment?.project;
  if (!assignment || !project) {
    throw new DomainError("Project not found.", 404, "NOT_FOUND");
  }
  if (project.status !== "COMPLETED") {
    throw new DomainError(
      "Verified reviews can only be submitted after confirming project handover completion.",
      400,
      "PROJECT_NOT_COMPLETED"
    );
  }
  if (project.review) {
    throw new DomainError("You have already submitted a verified review for this project.", 409, "ALREADY_REVIEWED");
  }

  return prisma.$transaction(
    async (tx) => {
      const review = await tx.projectReview.create({
        data: {
          projectId: project.id,
          providerId: assignment.provider.id,
          authorUserId: params.customerUserId || req.customerUserId || null,
          reviewerName: req.customerName,
          overallRating: input.overallRating,
          qualityRating: input.qualityRating,
          timelinessRating: input.timelinessRating,
          communicationRating: input.communicationRating,
          comment: input.comment,
          isVerified: true,
        },
      });

      const agg = await tx.projectReview.aggregate({
        where: { providerId: assignment.provider.id },
        _avg: { overallRating: true },
        _count: { id: true },
      });

      await tx.providerBusiness.update({
        where: { id: assignment.provider.id },
        data: {
          averageRating: Number((agg._avg.overallRating ?? input.overallRating).toFixed(2)),
          reviewsCount: agg._count.id,
        },
      });

      await tx.appNotification.create({
        data: {
          userId: assignment.provider.ownerUserId,
          referenceCode: req.referenceCode,
          title: `New ${input.overallRating}-star verified review`,
          body: `${req.customerName} posted a verified review on your public profile.`,
          linkPath: "/provider/dashboard",
          category: "REVIEW",
        },
      });

      return review;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function replyToProjectReview(params: {
  userId: string;
  reviewId: string;
  rawInput: unknown;
}) {
  const input = reviewReplySchema.parse(params.rawInput);
  const { provider } = await resolveProviderOrgAccess(params.userId, "managePortfolio");

  const existing = await prisma.projectReview.findFirst({
    where: { id: params.reviewId, providerId: provider.id },
  });
  if (!existing) {
    throw new DomainError("Review not found.", 404, "NOT_FOUND");
  }

  return prisma.projectReview.update({
    where: { id: existing.id },
    data: { providerReply: input.reply, providerRepliedAt: new Date() },
  });
}

export async function getUserNotifications(userId: string) {
  return prisma.appNotification.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 40,
  });
}

export async function markNotificationRead(userId: string, notificationId: string) {
  await prisma.appNotification.updateMany({
    where: { id: notificationId, userId },
    data: { isRead: true },
  });
  return { ok: true };
}

export async function markAllNotificationsRead(userId: string) {
  await prisma.appNotification.updateMany({
    where: { userId, isRead: false },
    data: { isRead: true },
  });
  return { ok: true };
}
