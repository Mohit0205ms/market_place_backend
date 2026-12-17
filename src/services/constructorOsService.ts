import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import {
  budgetItemCreateSchema,
  expenseCreateSchema,
  paymentCreateSchema,
  projectLifecycleUpdateSchema,
  siteInspectionCreateSchema,
  standaloneProjectCreateSchema,
} from "../domain/validation.js";
import { DomainError } from "../http/errors.js";
import { resolveProviderOrgAccess } from "./providerService.js";

function generateProjectCode(): string {
  const num = crypto.randomInt(1000, 9999);
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  return `PRJ-${stamp}-${num}`;
}

export async function createStandaloneProjectFromTx(
  tx: Prisma.TransactionClient,
  params: {
    providerId: string;
    countryCode: string;
    currencyCode: string;
    title: string;
    customerId?: string | null;
    templateId?: string | null;
    ownerMemberId?: string | null;
    vertical?: string;
    locationText?: string | null;
    description?: string | null;
    contractValue?: number;
    targetEndDate?: string | null;
  }
) {
  let template: {
    id: string;
    name: string;
    vertical: string;
    stagesJson: unknown;
    enabledModulesJson: unknown;
    defaultMilestonesJson: unknown;
    defaultTasksJson: unknown;
  } | null = null;

  if (params.templateId) {
    template = await tx.projectTemplate.findFirst({
      where: {
        id: params.templateId,
        isActive: true,
        OR: [{ providerId: null }, { providerId: params.providerId }],
      },
    });
    if (!template) {
      throw new DomainError("Selected template is invalid or belongs to another organization.", 400, "INVALID_TEMPLATE");
    }
  } else {
    template = await tx.projectTemplate.findFirst({
      where: {
        isActive: true,
        vertical: params.vertical || "CONSTRUCTION",
        OR: [{ providerId: null }, { providerId: params.providerId }],
      },
      orderBy: { createdAt: "asc" },
    });
  }

  const stages = Array.isArray(template?.stagesJson) && template.stagesJson.length > 0
    ? (template.stagesJson as string[])
    : ["Contract & Initiation", "Site Execution", "Inspections", "Handover"];

  const defaultMilestones = Array.isArray(template?.defaultMilestonesJson)
    ? (template.defaultMilestonesJson as Array<{ title: string; description?: string }>)
    : [
        { title: "Mobilization & Site Setup", description: "Boundary marking, utility hookup, and baseline drawings." },
        { title: "Core Execution Stage", description: "Primary structural / installation deliverables." },
        { title: "Inspection & Final Handover", description: "Snag closure, as-built docs, and handover sign-off." },
      ];

  const defaultTasks = Array.isArray(template?.defaultTasksJson)
    ? (template.defaultTasksJson as Array<{ title: string; stageName?: string; priority?: string }>)
    : [];

  const templateSnapshot = template
    ? {
        templateId: template.id,
        templateName: template.name,
        vertical: template.vertical,
        stages,
        enabledModules: template.enabledModulesJson,
        capturedAt: new Date().toISOString(),
      }
    : {
        templateName: "Custom Project",
        vertical: params.vertical || "CONSTRUCTION",
        stages,
        enabledModules: ["tasks", "milestones", "dms", "site_logs", "inspections", "financials", "client_portal"],
        capturedAt: new Date().toISOString(),
      };

  const rawClientToken = crypto.randomBytes(20).toString("hex");
  const clientAccessTokenHash = crypto.createHash("sha256").update(rawClientToken).digest("hex");

  const projectCode = generateProjectCode();
  const project = await tx.project.create({
    data: {
      projectCode,
      providerId: params.providerId,
      customerId: params.customerId || null,
      ownerMemberId: params.ownerMemberId || null,
      templateId: template?.id || null,
      templateSnapshotJson: templateSnapshot as Prisma.InputJsonValue,
      vertical: template?.vertical || params.vertical || "CONSTRUCTION",
      currentStage: stages[0] || "Initiation",
      locationText: params.locationText || null,
      description: params.description || null,
      title: params.title,
      countryCode: params.countryCode,
      currencyCode: params.currencyCode,
      contractValue: params.contractValue ?? 0,
      status: "ACTIVE",
      clientAccessTokenHash,
      targetEndDate: params.targetEndDate ? new Date(params.targetEndDate) : null,
      milestones: {
        create: defaultMilestones.map((m, idx) => ({
          title: m.title,
          description: m.description || null,
          displayOrder: idx + 1,
          amount: 0,
          status: "PENDING",
        })),
      },
      tasks: {
        create: defaultTasks.map((t) => ({
          title: t.title,
          stageName: t.stageName || stages[0] || null,
          priority: t.priority === "HIGH" || t.priority === "LOW" ? t.priority : "MEDIUM",
          status: "TODO",
        })),
      },
    },
    include: {
      customer: true,
      ownerMember: { select: { id: true, name: true, role: true } },
      milestones: { orderBy: { displayOrder: "asc" } },
      tasks: { orderBy: { createdAt: "asc" } },
    },
  });

  // Create default folder tree inside DMS for this project
  await tx.dmsFolder.createMany({
    data: [
      { providerId: params.providerId, projectId: project.id, name: "01 Legal & Contracts" },
      { providerId: params.providerId, projectId: project.id, name: "02 Drawings & Engineering" },
      { providerId: params.providerId, projectId: project.id, name: "03 BOQ & Financials" },
      { providerId: params.providerId, projectId: project.id, name: "04 Site QC & Handover" },
    ],
  });

  return { project, clientPortalPath: `/client/project/${project.id}?token=${rawClientToken}` };
}

export async function createStandaloneProject(userId: string, rawInput: unknown) {
  const { provider } = await resolveProviderOrgAccess(userId, "manageProjects");
  const input = standaloneProjectCreateSchema.parse(rawInput);

  if (input.customerId) {
    const cust = await prisma.customerRecord.findFirst({
      where: { id: input.customerId, providerId: provider.id },
      select: { id: true },
    });
    if (!cust) throw new DomainError("Selected customer does not belong to your organization.", 400, "INVALID_CUSTOMER");
  }

  if (input.ownerMemberId) {
    const member = await prisma.providerMember.findFirst({
      where: { id: input.ownerMemberId, providerId: provider.id },
      select: { id: true },
    });
    if (!member) throw new DomainError("Selected project owner does not belong to your organization.", 400, "INVALID_MEMBER");
  }

  return prisma.$transaction(
    (tx) =>
      createStandaloneProjectFromTx(tx, {
        providerId: provider.id,
        countryCode: provider.countryCode,
        currencyCode: provider.currencyCode,
        title: input.title,
        customerId: input.customerId || null,
        templateId: input.templateId || null,
        ownerMemberId: input.ownerMemberId || null,
        vertical: input.vertical,
        locationText: input.locationText || null,
        description: input.description || null,
        contractValue: input.contractValue,
        targetEndDate: input.targetEndDate || null,
      }),
    { maxWait: 10000, timeout: 25000 }
  );
}

export async function listStandaloneAndManagedProjects(userId: string) {
  const { provider } = await resolveProviderOrgAccess(userId, "readWorkspace");
  return prisma.project.findMany({
    where: { providerId: provider.id },
    orderBy: [{ isArchived: "asc" }, { createdAt: "desc" }],
    include: {
      customer: { select: { id: true, name: true, companyName: true, phone: true, email: true } },
      ownerMember: { select: { id: true, name: true, role: true } },
      assignment: {
        select: {
          id: true,
          request: { select: { referenceCode: true, customerName: true } },
        },
      },
      milestones: { orderBy: { displayOrder: "asc" } },
      tasks: {
        orderBy: { createdAt: "asc" },
        include: {
          assignedMember: { select: { id: true, name: true, role: true } },
        },
      },
      updates: { orderBy: { createdAt: "desc" }, take: 25 },
      inspections: { orderBy: { inspectedAt: "desc" } },
      budgetItems: { where: { isArchived: false }, orderBy: { createdAt: "asc" } },
      expenses: { where: { isArchived: false }, orderBy: { expenseDate: "desc" } },
      payments: { where: { isArchived: false }, orderBy: { createdAt: "asc" } },
      changeOrders: { orderBy: { version: "desc" } },
      review: true,
    },
  });
}

export async function updateProjectLifecycle(params: {
  userId: string;
  projectId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageProjects");
  const input = projectLifecycleUpdateSchema.parse(params.rawInput);

  const project = await prisma.project.findFirst({
    where: { id: params.projectId, providerId: provider.id },
    include: {
      tasks: { where: { status: { not: "DONE" } }, select: { id: true, title: true } },
      updates: { where: { updateType: "SNAG", snagStatus: "OPEN" }, select: { id: true, title: true } },
      inspections: { where: { status: "FAILED_ACTION_REQUIRED" }, select: { id: true, title: true } },
      dmsDocuments: { where: { status: "UNDER_REVIEW", isArchived: false }, select: { id: true, title: true } },
    },
  });
  if (!project) throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");

  if (input.ownerMemberId) {
    const member = await prisma.providerMember.findFirst({
      where: { id: input.ownerMemberId, providerId: provider.id },
      select: { id: true },
    });
    if (!member) throw new DomainError("Owner member does not belong to your organization.", 400, "INVALID_MEMBER");
  }

  // Rule BR-13: closure readiness checks with explicit accepted exceptions when overriding open items
  if (input.status === "COMPLETED") {
    const blockers: string[] = [];
    if (project.tasks.length > 0) blockers.push(`${project.tasks.length} incomplete task(s)`);
    if (project.updates.length > 0) blockers.push(`${project.updates.length} open snag item(s)`);
    if (project.inspections.length > 0) blockers.push(`${project.inspections.length} failed QC inspection(s)`);
    if (project.dmsDocuments.length > 0) blockers.push(`${project.dmsDocuments.length} pending DMS approval(s)`);

    if (blockers.length > 0 && !input.closureExceptionsNote?.trim()) {
      throw new DomainError(
        `Completion checks flagged: ${blockers.join(", ")}. Resolve them or record accepted exceptions before closing.`,
        400,
        "CLOSURE_CHECKS_FAILED"
      );
    }
  }

  return prisma.project.update({
    where: { id: project.id },
    data: {
      ...(input.currentStage ? { currentStage: input.currentStage } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.status === "COMPLETED" ? { completedAt: new Date() } : {}),
      ...(input.ownerMemberId !== undefined ? { ownerMemberId: input.ownerMemberId || null } : {}),
      ...(input.isArchived !== undefined ? { isArchived: input.isArchived } : {}),
      ...(input.closureExceptionsNote !== undefined
        ? { closureExceptionsNote: input.closureExceptionsNote.trim() || null }
        : {}),
      ...(input.targetEndDate ? { targetEndDate: new Date(input.targetEndDate) } : {}),
    },
  });
}

export async function createSiteInspection(params: {
  userId: string;
  actorName: string;
  projectId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageProjects");
  const input = siteInspectionCreateSchema.parse(params.rawInput);

  const project = await prisma.project.findFirst({
    where: { id: params.projectId, providerId: provider.id },
    select: { id: true },
  });
  if (!project) throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");

  const hasFail = input.checklist.some((c) => c.status === "FAIL");
  const allClearWithPass = !hasFail && input.checklist.some((c) => c.status === "PASS");
  const effectiveStatus =
    input.status === "OPEN"
      ? hasFail
        ? "FAILED_ACTION_REQUIRED"
        : allClearWithPass
          ? "PASSED"
          : "OPEN"
      : input.status;

  return prisma.siteInspection.create({
    data: {
      projectId: project.id,
      providerId: provider.id,
      title: input.title,
      templateName: input.templateName,
      locationArea: input.locationArea || null,
      inspectorName: params.actorName,
      status: effectiveStatus,
      checklistJson: input.checklist as Prisma.InputJsonValue,
      findings: input.findings || null,
      correctiveAction: input.correctiveAction || null,
      linkedDocumentId: input.linkedDocumentId || null,
    },
  });
}

export async function addProjectBudgetItem(params: {
  userId: string;
  projectId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageFinancials");
  const input = budgetItemCreateSchema.parse(params.rawInput);

  const project = await prisma.project.findFirst({
    where: { id: params.projectId, providerId: provider.id },
    select: { id: true },
  });
  if (!project) throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");

  return prisma.projectBudgetItem.create({
    data: {
      projectId: project.id,
      providerId: provider.id,
      costCode: input.costCode,
      category: input.category,
      title: input.title,
      estimatedAmount: input.estimatedAmount,
      committedAmount: input.committedAmount,
    },
  });
}

export async function recordProjectExpense(params: {
  userId: string;
  actorName: string;
  projectId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageFinancials");
  const input = expenseCreateSchema.parse(params.rawInput);

  const project = await prisma.project.findFirst({
    where: { id: params.projectId, providerId: provider.id },
    select: { id: true },
  });
  if (!project) throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");

  if (input.budgetItemId) {
    const bi = await prisma.projectBudgetItem.findFirst({
      where: { id: input.budgetItemId, projectId: project.id, isArchived: false },
      select: { id: true },
    });
    if (!bi) throw new DomainError("Budget line item not found.", 400, "INVALID_BUDGET_ITEM");
  }

  return prisma.projectExpense.create({
    data: {
      projectId: project.id,
      providerId: provider.id,
      budgetItemId: input.budgetItemId || null,
      category: input.category,
      vendorName: input.vendorName || null,
      title: input.title,
      amount: input.amount,
      expenseDate: input.expenseDate ? new Date(input.expenseDate) : new Date(),
      linkedDocumentId: input.linkedDocumentId || null,
      notes: input.notes || null,
      recordedByName: params.actorName,
    },
  });
}

export async function recordProjectPayment(params: {
  userId: string;
  projectId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageFinancials");
  const input = paymentCreateSchema.parse(params.rawInput);

  const project = await prisma.project.findFirst({
    where: { id: params.projectId, providerId: provider.id },
    select: { id: true },
  });
  if (!project) throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");

  return prisma.projectPayment.create({
    data: {
      projectId: project.id,
      providerId: provider.id,
      title: input.title,
      type: input.type,
      amount: input.amount,
      status: input.status,
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
      receivedAt: input.status === "RECEIVED" ? new Date() : null,
      referenceNo: input.referenceNo || null,
      clientVisible: input.clientVisible,
    },
  });
}

export async function markPaymentReceived(params: {
  userId: string;
  paymentId: string;
  referenceNo?: string;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageFinancials");
  const payment = await prisma.projectPayment.findFirst({
    where: { id: params.paymentId, providerId: provider.id, isArchived: false },
  });
  if (!payment) throw new DomainError("Payment record not found.", 404, "NOT_FOUND");

  return prisma.projectPayment.update({
    where: { id: payment.id },
    data: {
      status: "RECEIVED",
      receivedAt: new Date(),
      ...(params.referenceNo ? { referenceNo: params.referenceNo } : {}),
    },
  });
}

export async function rotateStandaloneClientPortalToken(userId: string, projectId: string) {
  const { provider } = await resolveProviderOrgAccess(userId, "manageProjects");
  const project = await prisma.project.findFirst({
    where: { id: projectId, providerId: provider.id },
    select: { id: true },
  });
  if (!project) throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");

  const rawToken = crypto.randomBytes(20).toString("hex");
  const hash = crypto.createHash("sha256").update(rawToken).digest("hex");

  await prisma.project.update({
    where: { id: project.id },
    data: { clientAccessTokenHash: hash, clientRevokedAt: null },
  });

  return { clientPortalPath: `/client/project/${project.id}?token=${rawToken}` };
}

export async function revokeStandaloneClientPortal(userId: string, projectId: string) {
  const { provider } = await resolveProviderOrgAccess(userId, "manageProjects");
  const project = await prisma.project.findFirst({
    where: { id: projectId, providerId: provider.id },
    select: { id: true },
  });
  if (!project) throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");

  await prisma.project.update({
    where: { id: project.id },
    data: { clientRevokedAt: new Date(), clientAccessTokenHash: null },
  });
  return { revoked: true };
}

export async function getStandaloneClientPortal(params: {
  projectId: string;
  token?: string | null;
  customerUserId?: string | null;
}) {
  const project = await prisma.project.findUnique({
    where: { id: params.projectId },
    include: {
      provider: { select: { id: true, businessName: true, primaryLocality: true, businessPhone: true } },
      customer: { select: { name: true, companyName: true } },
      milestones: { orderBy: { displayOrder: "asc" } },
      updates: { where: { visibility: "SHARED_WITH_CLIENT" }, orderBy: { createdAt: "desc" } },
      dmsDocuments: {
        where: { visibility: "CLIENT_VISIBLE", isArchived: false },
        orderBy: { updatedAt: "desc" },
        include: {
          versions: { orderBy: { versionNumber: "desc" } },
        },
      },
      payments: { where: { clientVisible: true, isArchived: false }, orderBy: { createdAt: "asc" } },
      inspections: {
        where: { status: { in: ["PASSED", "FAILED_ACTION_REQUIRED"] } },
        orderBy: { inspectedAt: "desc" },
        select: { id: true, title: true, templateName: true, locationArea: true, status: true, inspectedAt: true },
      },
    },
  });

  if (!project || project.clientRevokedAt) {
    throw new DomainError("Client portal link is unavailable or has been revoked.", 403, "CLIENT_ACCESS_REVOKED");
  }

  const matchesSession = Boolean(params.customerUserId) && project.customerUserId === params.customerUserId;
  let matchesToken = false;
  if (params.token && project.clientAccessTokenHash) {
    const hash = crypto.createHash("sha256").update(params.token).digest("hex");
    matchesToken = hash === project.clientAccessTokenHash;
  }
  if (!matchesSession && !matchesToken) {
    throw new DomainError("Invalid client project portal link.", 401, "INVALID_TOKEN");
  }

  return project;
}

export async function getOrganizationReports(userId: string) {
  const { provider } = await resolveProviderOrgAccess(userId, "readWorkspace");
  const now = new Date();

  const [projects, tasks, crmLeads, marketplaceLeads, docs, budgetItems, expenses, payments] = await Promise.all([
    prisma.project.findMany({ where: { providerId: provider.id, isArchived: false }, select: { id: true, status: true, contractValue: true } }),
    prisma.projectTask.findMany({ where: { project: { providerId: provider.id, isArchived: false } }, select: { status: true, dueDate: true, assignedMemberId: true } }),
    prisma.crmLead.findMany({ where: { providerId: provider.id }, select: { stage: true, source: true } }),
    prisma.providerLeadAssignment.findMany({ where: { providerId: provider.id }, select: { status: true } }),
    prisma.dmsDocument.findMany({ where: { providerId: provider.id, isArchived: false }, select: { category: true, status: true } }),
    prisma.projectBudgetItem.findMany({ where: { providerId: provider.id, isArchived: false }, select: { estimatedAmount: true, committedAmount: true } }),
    prisma.projectExpense.findMany({ where: { providerId: provider.id, isArchived: false }, select: { amount: true } }),
    prisma.projectPayment.findMany({ where: { providerId: provider.id, isArchived: false }, select: { amount: true, status: true } }),
  ]);

  const overdueTasks = tasks.filter((t) => t.status !== "DONE" && t.dueDate && t.dueDate < now).length;
  const blockedTasks = tasks.filter((t) => t.status === "BLOCKED").length;
  const completedTasks = tasks.filter((t) => t.status === "DONE").length;

  const totalEstimated = budgetItems.reduce((s, b) => s + b.estimatedAmount, 0);
  const totalCommitted = budgetItems.reduce((s, b) => s + b.committedAmount, 0);
  const totalActualExpense = expenses.reduce((s, e) => s + e.amount, 0);
  const totalInvoiced = payments.filter((p) => p.status !== "SCHEDULED").reduce((s, p) => s + p.amount, 0);
  const totalReceived = payments.filter((p) => p.status === "RECEIVED").reduce((s, p) => s + p.amount, 0);

  return {
    projects: {
      total: projects.length,
      active: projects.filter((p) => p.status === "ACTIVE").length,
      handoverPending: projects.filter((p) => p.status === "HANDOVER_PENDING").length,
      completed: projects.filter((p) => p.status === "COMPLETED").length,
      totalContractValue: projects.reduce((s, p) => s + p.contractValue, 0),
    },
    tasks: {
      total: tasks.length,
      completed: completedTasks,
      overdue: overdueTasks,
      blocked: blockedTasks,
    },
    dms: {
      totalDocuments: docs.length,
      underReview: docs.filter((d) => d.status === "UNDER_REVIEW").length,
      approved: docs.filter((d) => d.status === "APPROVED").length,
      changesRequested: docs.filter((d) => d.status === "CHANGES_REQUESTED").length,
    },
    financials: {
      currencyCode: provider.currencyCode,
      totalEstimated,
      totalCommitted,
      totalActualExpense,
      totalInvoiced,
      totalReceived,
      outstandingInvoiced: Math.max(0, totalInvoiced - totalReceived),
    },
    crm: {
      manualTotal: crmLeads.length,
      manualWon: crmLeads.filter((l) => l.stage === "WON").length,
      marketplaceTotal: marketplaceLeads.length,
      marketplaceWon: marketplaceLeads.filter((l) => l.status === "WON").length,
    },
  };
}

