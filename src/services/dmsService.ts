import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import {
  dmsApprovalActionSchema,
  dmsApprovalRequestSchema,
  dmsDocumentCreateSchema,
  dmsDocumentUpdateSchema,
  dmsFolderSchema,
  dmsFolderUpdateSchema,
  dmsShareCreateSchema,
} from "../domain/validation.js";
import { DomainError } from "../http/errors.js";
import { resolveProviderOrgAccess } from "./providerService.js";
import { readDmsPrivateFile, saveDmsPrivateFile } from "./uploadService.js";

function formatVersionLabel(num: number): string {
  return `R${String(num).padStart(2, "0")}`;
}

function generateDocNumber(): string {
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  return `DOC-${stamp}-${crypto.randomInt(100, 999)}`;
}

async function appendDmsLog(
  tx: Prisma.TransactionClient | typeof prisma,
  params: {
    providerId: string;
    documentId?: string | null;
    versionId?: string | null;
    actorUserId?: string | null;
    actorName: string;
    action: string;
    details?: Record<string, unknown>;
  }
) {
  await tx.dmsActivityLog.create({
    data: {
      providerId: params.providerId,
      documentId: params.documentId || null,
      versionId: params.versionId || null,
      actorUserId: params.actorUserId || null,
      actorName: params.actorName,
      action: params.action,
      detailsJson: (params.details ?? {}) as Prisma.InputJsonValue,
    },
  });
}

export async function listDmsWorkspace(params: {
  userId: string;
  projectId?: string;
  category?: string;
  status?: string;
  q?: string;
  includeArchived?: boolean;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "readWorkspace");
  const query = params.q?.trim();

  const [folders, documents, activityLogs] = await Promise.all([
    prisma.dmsFolder.findMany({
      where: {
        providerId: provider.id,
        ...(params.projectId ? { projectId: params.projectId } : {}),
        ...(params.includeArchived ? {} : { isArchived: false }),
      },
      orderBy: [{ name: "asc" }],
    }),
    prisma.dmsDocument.findMany({
      where: {
        providerId: provider.id,
        ...(params.projectId ? { projectId: params.projectId } : {}),
        ...(params.category ? { category: params.category } : {}),
        ...(params.status ? { status: params.status } : {}),
        ...(params.includeArchived ? {} : { isArchived: false }),
        ...(query
          ? {
              OR: [
                { title: { contains: query, mode: "insensitive" } },
                { documentNumber: { contains: query, mode: "insensitive" } },
                { discipline: { contains: query, mode: "insensitive" } },
                { locationArea: { contains: query, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: { updatedAt: "desc" },
      include: {
        project: { select: { id: true, title: true, projectCode: true } },
        folder: { select: { id: true, name: true } },
        versions: { orderBy: { versionNumber: "desc" } },
        approvals: {
          orderBy: { createdAt: "desc" },
          include: { steps: { orderBy: { sequenceOrder: "asc" } } },
        },
        shares: { orderBy: { createdAt: "desc" } },
      },
    }),
    prisma.dmsActivityLog.findMany({
      where: { providerId: provider.id },
      orderBy: { createdAt: "desc" },
      take: 40,
    }),
  ]);

  return { folders, documents, activityLogs };
}

export async function createDmsFolder(params: {
  userId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageDms");
  const input = dmsFolderSchema.parse(params.rawInput);

  if (input.projectId) {
    const p = await prisma.project.findFirst({
      where: { id: input.projectId, providerId: provider.id },
      select: { id: true },
    });
    if (!p) throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");
  }
  if (input.parentId) {
    const parent = await prisma.dmsFolder.findFirst({
      where: { id: input.parentId, providerId: provider.id },
      select: { id: true },
    });
    if (!parent) throw new DomainError("Parent folder not found.", 404, "NOT_FOUND");
  }

  return prisma.dmsFolder.create({
    data: {
      providerId: provider.id,
      projectId: input.projectId || null,
      parentId: input.parentId || null,
      name: input.name,
      createdByUserId: params.userId,
    },
  });
}

export async function updateDmsFolder(params: {
  userId: string;
  folderId: string;
  actorName: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageDms");
  const input = dmsFolderUpdateSchema.parse(params.rawInput);

  const folder = await prisma.dmsFolder.findFirst({
    where: { id: params.folderId, providerId: provider.id },
  });
  if (!folder) throw new DomainError("Folder not found.", 404, "NOT_FOUND");

  if (input.parentId) {
    if (input.parentId === folder.id) {
      throw new DomainError("Folder cannot be moved inside itself.", 400, "INVALID_PARENT");
    }
    const parent = await prisma.dmsFolder.findFirst({
      where: { id: input.parentId, providerId: provider.id },
      select: { id: true },
    });
    if (!parent) throw new DomainError("Target parent folder not found.", 404, "NOT_FOUND");
  }

  const updated = await prisma.dmsFolder.update({
    where: { id: folder.id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.parentId !== undefined ? { parentId: input.parentId || null } : {}),
      ...(input.isArchived !== undefined ? { isArchived: input.isArchived } : {}),
    },
  });

  await appendDmsLog(prisma, {
    providerId: provider.id,
    actorUserId: params.userId,
    actorName: params.actorName,
    action: input.isArchived === true ? "FOLDER_ARCHIVED" : input.isArchived === false ? "FOLDER_RESTORED" : "FOLDER_UPDATED",
    details: { folderId: folder.id, name: updated.name },
  });

  return updated;
}

export async function createDmsDocumentWithVersion(params: {
  userId: string;
  actorName: string;
  rawInput: unknown;
  file: { buffer: Buffer; mimetype: string; originalName: string };
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageDms");
  const input = dmsDocumentCreateSchema.parse(params.rawInput);

  if (input.projectId) {
    const project = await prisma.project.findFirst({
      where: { id: input.projectId, providerId: provider.id },
      select: { id: true },
    });
    if (!project) throw new DomainError("Project not found in your organization.", 404, "NOT_FOUND");
  }

  if (input.folderId) {
    const folder = await prisma.dmsFolder.findFirst({
      where: { id: input.folderId, providerId: provider.id },
      select: { id: true },
    });
    if (!folder) throw new DomainError("Folder not found in your organization.", 404, "NOT_FOUND");
  }

  const stored = await saveDmsPrivateFile({
    providerId: provider.id,
    buffer: params.file.buffer,
    mimetype: params.file.mimetype,
    originalName: params.file.originalName,
  });

  const documentNumber = input.documentNumber?.trim() || generateDocNumber();

  return prisma.$transaction(
    async (tx) => {
      const doc = await tx.dmsDocument.create({
        data: {
          providerId: provider.id,
          projectId: input.projectId || null,
          folderId: input.folderId || null,
          documentNumber,
          title: input.title,
          category: input.category,
          discipline: input.discipline || null,
          locationArea: input.locationArea || null,
          visibility: input.visibility,
          status: "DRAFT",
          tags: input.tags,
          createdByUserId: params.userId,
        },
      });

      const version = await tx.dmsDocumentVersion.create({
        data: {
          documentId: doc.id,
          versionNumber: 1,
          versionLabel: formatVersionLabel(1),
          storageKey: stored.storageKey,
          originalFilename: stored.originalFilename,
          mimeType: stored.mimeType,
          byteSize: stored.byteSize,
          checksum: stored.checksum,
          revisionNote: input.revisionNote || "Initial revision uploaded",
          uploadedByUserId: params.userId,
          uploadedByName: params.actorName,
        },
      });

      const updatedDoc = await tx.dmsDocument.update({
        where: { id: doc.id },
        data: { currentVersionId: version.id },
        include: {
          versions: { orderBy: { versionNumber: "desc" } },
          approvals: { include: { steps: true } },
          shares: true,
        },
      });

      await appendDmsLog(tx, {
        providerId: provider.id,
        documentId: doc.id,
        versionId: version.id,
        actorUserId: params.userId,
        actorName: params.actorName,
        action: "UPLOAD",
        details: {
          documentNumber,
          versionLabel: version.versionLabel,
          filename: stored.originalFilename,
          byteSize: stored.byteSize,
          checksum: stored.checksum,
        },
      });

      return updatedDoc;
    },
    { maxWait: 10000, timeout: 25000 }
  );
}

export async function uploadNewDmsVersion(params: {
  userId: string;
  actorName: string;
  documentId: string;
  revisionNote?: string;
  file: { buffer: Buffer; mimetype: string; originalName: string };
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageDms");

  const doc = await prisma.dmsDocument.findFirst({
    where: { id: params.documentId, providerId: provider.id },
    include: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } },
  });
  if (!doc) {
    throw new DomainError("Document not found in your organization.", 404, "NOT_FOUND");
  }

  const stored = await saveDmsPrivateFile({
    providerId: provider.id,
    buffer: params.file.buffer,
    mimetype: params.file.mimetype,
    originalName: params.file.originalName,
  });

  const nextNum = (doc.versions[0]?.versionNumber ?? 0) + 1;
  const nextLabel = formatVersionLabel(nextNum);

  return prisma.$transaction(
    async (tx) => {
      const version = await tx.dmsDocumentVersion.create({
        data: {
          documentId: doc.id,
          versionNumber: nextNum,
          versionLabel: nextLabel,
          storageKey: stored.storageKey,
          originalFilename: stored.originalFilename,
          mimeType: stored.mimeType,
          byteSize: stored.byteSize,
          checksum: stored.checksum,
          revisionNote: params.revisionNote?.trim() || `Uploaded revision ${nextLabel}`,
          uploadedByUserId: params.userId,
          uploadedByName: params.actorName,
        },
      });

      // Rule BR-07 & BR-09: never overwrite previous versions, and new version NEVER inherits prior approval automatically
      const updatedDoc = await tx.dmsDocument.update({
        where: { id: doc.id },
        data: {
          currentVersionId: version.id,
          status: "DRAFT",
        },
        include: {
          versions: { orderBy: { versionNumber: "desc" } },
          approvals: {
            orderBy: { createdAt: "desc" },
            include: { steps: { orderBy: { sequenceOrder: "asc" } } },
          },
          shares: { orderBy: { createdAt: "desc" } },
        },
      });

      await appendDmsLog(tx, {
        providerId: provider.id,
        documentId: doc.id,
        versionId: version.id,
        actorUserId: params.userId,
        actorName: params.actorName,
        action: "NEW_VERSION",
        details: {
          previousStatus: doc.status,
          newStatus: "DRAFT",
          versionLabel: nextLabel,
          checksum: stored.checksum,
        },
      });

      return updatedDoc;
    },
    { maxWait: 10000, timeout: 25000 }
  );
}

export async function updateDmsDocumentMeta(params: {
  userId: string;
  actorName: string;
  documentId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageDms");
  const input = dmsDocumentUpdateSchema.parse(params.rawInput);

  const doc = await prisma.dmsDocument.findFirst({
    where: { id: params.documentId, providerId: provider.id },
  });
  if (!doc) throw new DomainError("Document not found in your organization.", 404, "NOT_FOUND");

  const updated = await prisma.dmsDocument.update({
    where: { id: doc.id },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.folderId !== undefined ? { folderId: input.folderId || null } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.discipline !== undefined ? { discipline: input.discipline || null } : {}),
      ...(input.locationArea !== undefined ? { locationArea: input.locationArea || null } : {}),
      ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
      ...(input.isArchived !== undefined ? { isArchived: input.isArchived } : {}),
    },
  });

  await appendDmsLog(prisma, {
    providerId: provider.id,
    documentId: doc.id,
    actorUserId: params.userId,
    actorName: params.actorName,
    action: input.isArchived === true ? "ARCHIVED" : input.isArchived === false ? "RESTORED" : "METADATA_UPDATED",
    details: { beforeVisibility: doc.visibility, afterVisibility: updated.visibility, isArchived: updated.isArchived },
  });

  return updated;
}

export async function createDmsApprovalRequest(params: {
  userId: string;
  actorName: string;
  documentId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageDms");
  const input = dmsApprovalRequestSchema.parse(params.rawInput);

  const doc = await prisma.dmsDocument.findFirst({
    where: { id: params.documentId, providerId: provider.id },
    include: { versions: true },
  });
  if (!doc) throw new DomainError("Document not found in your organization.", 404, "NOT_FOUND");

  const targetVersion = doc.versions.find((v) => v.id === input.versionId);
  if (!targetVersion) {
    throw new DomainError("Document version not found.", 404, "VERSION_NOT_FOUND");
  }

  return prisma.$transaction(
    async (tx) => {
      const approval = await tx.dmsApprovalRequest.create({
        data: {
          documentId: doc.id,
          versionId: targetVersion.id,
          requesterUserId: params.userId,
          requesterName: params.actorName,
          workflowMode: input.workflowMode,
          status: "PENDING",
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
          steps: {
            create: input.approvers.map((ap, idx) => ({
              sequenceOrder: idx + 1,
              approverMemberId: ap.memberId || null,
              approverName: ap.name,
              decision: "PENDING",
            })),
          },
        },
        include: { steps: { orderBy: { sequenceOrder: "asc" } } },
      });

      if (doc.currentVersionId === targetVersion.id) {
        await tx.dmsDocument.update({
          where: { id: doc.id },
          data: { status: "UNDER_REVIEW" },
        });
      }

      await appendDmsLog(tx, {
        providerId: provider.id,
        documentId: doc.id,
        versionId: targetVersion.id,
        actorUserId: params.userId,
        actorName: params.actorName,
        action: "APPROVAL_REQUESTED",
        details: { versionLabel: targetVersion.versionLabel, workflowMode: input.workflowMode },
      });

      return approval;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function actOnDmsApproval(params: {
  userId: string;
  actorName: string;
  approvalId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "approveDms");
  const input = dmsApprovalActionSchema.parse(params.rawInput);

  if ((input.decision === "REJECTED" || input.decision === "CHANGES_REQUESTED") && !input.comment.trim()) {
    throw new DomainError("A comment is required when rejecting or requesting changes.", 400, "COMMENT_REQUIRED");
  }

  const approval = await prisma.dmsApprovalRequest.findFirst({
    where: { id: params.approvalId, document: { providerId: provider.id } },
    include: {
      document: true,
      version: true,
      steps: { orderBy: { sequenceOrder: "asc" } },
    },
  });
  if (!approval) throw new DomainError("Approval request not found in your organization.", 404, "NOT_FOUND");

  const targetStep =
    (input.stepId ? approval.steps.find((s) => s.id === input.stepId) : null) ??
    approval.steps.find((s) => s.decision === "PENDING");
  if (!targetStep) {
    throw new DomainError("No pending approval step remaining on this request.", 400, "ALREADY_DECIDED");
  }

  return prisma.$transaction(
    async (tx) => {
      await tx.dmsApprovalStep.update({
        where: { id: targetStep.id },
        data: {
          decision: input.decision,
          comment: input.comment.trim() || null,
          actedAt: new Date(),
          actedByUserId: params.userId,
        },
      });

      const refreshedSteps = approval.steps.map((s) =>
        s.id === targetStep.id ? { ...s, decision: input.decision } : s
      );

      let nextReqStatus = "PENDING";
      if (refreshedSteps.some((s) => s.decision === "REJECTED")) {
        nextReqStatus = "REJECTED";
      } else if (refreshedSteps.some((s) => s.decision === "CHANGES_REQUESTED")) {
        nextReqStatus = "CHANGES_REQUESTED";
      } else if (refreshedSteps.every((s) => s.decision === "APPROVED")) {
        nextReqStatus = "APPROVED";
      }

      const updatedApproval = await tx.dmsApprovalRequest.update({
        where: { id: approval.id },
        data: { status: nextReqStatus },
        include: { steps: { orderBy: { sequenceOrder: "asc" } } },
      });

      // Rule BR-08: approval applies specifically to this version; update logical status only if currentVersion matches
      if (approval.document.currentVersionId === approval.versionId && nextReqStatus !== "PENDING") {
        await tx.dmsDocument.update({
          where: { id: approval.documentId },
          data: { status: nextReqStatus },
        });
      }

      await appendDmsLog(tx, {
        providerId: provider.id,
        documentId: approval.documentId,
        versionId: approval.versionId,
        actorUserId: params.userId,
        actorName: params.actorName,
        action: input.decision,
        details: {
          versionLabel: approval.version.versionLabel,
          comment: input.comment.trim() || null,
          approvalStatus: nextReqStatus,
        },
      });

      return updatedApproval;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function createDmsShareLink(params: {
  userId: string;
  actorName: string;
  documentId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageDms");
  const input = dmsShareCreateSchema.parse(params.rawInput);

  const doc = await prisma.dmsDocument.findFirst({
    where: { id: params.documentId, providerId: provider.id },
    include: { versions: true },
  });
  if (!doc) throw new DomainError("Document not found in your organization.", 404, "NOT_FOUND");

  const versionId = input.versionId || doc.currentVersionId;
  if (versionId && !doc.versions.some((v) => v.id === versionId)) {
    throw new DomainError("Specified version does not belong to this document.", 400, "INVALID_VERSION");
  }

  const rawToken = crypto.randomBytes(24).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const expiresAt = new Date(Date.now() + input.expiresInHours * 3600_000);

  const share = await prisma.dmsDocumentShare.create({
    data: {
      documentId: doc.id,
      versionId: versionId || null,
      tokenHash,
      recipientEmail: input.recipientEmail || null,
      allowDownload: input.allowDownload,
      expiresAt,
      createdByUserId: params.userId,
    },
  });

  await appendDmsLog(prisma, {
    providerId: provider.id,
    documentId: doc.id,
    versionId: versionId || null,
    actorUserId: params.userId,
    actorName: params.actorName,
    action: "SHARE_CREATED",
    details: { shareId: share.id, expiresAt: expiresAt.toISOString(), recipientEmail: input.recipientEmail || null },
  });

  return { share, sharePath: `/share/doc/${rawToken}`, downloadPath: `/api/v1/share/doc/${rawToken}/download` };
}

export async function revokeDmsShareLink(params: {
  userId: string;
  actorName: string;
  shareId: string;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageDms");
  const share = await prisma.dmsDocumentShare.findFirst({
    where: { id: params.shareId, document: { providerId: provider.id } },
  });
  if (!share) throw new DomainError("Share link not found in your organization.", 404, "NOT_FOUND");

  const updated = await prisma.dmsDocumentShare.update({
    where: { id: share.id },
    data: { revokedAt: new Date() },
  });

  await appendDmsLog(prisma, {
    providerId: provider.id,
    documentId: share.documentId,
    versionId: share.versionId,
    actorUserId: params.userId,
    actorName: params.actorName,
    action: "SHARE_REVOKED",
    details: { shareId: share.id },
  });

  return updated;
}

async function resolveActiveShareByToken(rawToken: string) {
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const share = await prisma.dmsDocumentShare.findUnique({
    where: { tokenHash },
    include: {
      document: {
        include: {
          provider: { select: { id: true, businessName: true } },
          versions: { orderBy: { versionNumber: "desc" } },
        },
      },
    },
  });
  if (!share || share.revokedAt) {
    throw new DomainError("Share link has been revoked or does not exist.", 403, "SHARE_REVOKED");
  }
  if (share.expiresAt && share.expiresAt.getTime() <= Date.now()) {
    throw new DomainError("Share link has expired.", 403, "SHARE_EXPIRED");
  }
  const targetVersion =
    (share.versionId ? share.document.versions.find((v) => v.id === share.versionId) : null) ??
    share.document.versions[0];
  if (!targetVersion) {
    throw new DomainError("No file version attached to this document.", 404, "NOT_FOUND");
  }
  return { share, doc: share.document, version: targetVersion };
}

export async function getPublicShareMetadata(rawToken: string) {
  const { share, doc, version } = await resolveActiveShareByToken(rawToken);
  return {
    providerName: doc.provider.businessName,
    documentNumber: doc.documentNumber,
    title: doc.title,
    category: doc.category,
    status: doc.status,
    versionLabel: version.versionLabel,
    originalFilename: version.originalFilename,
    mimeType: version.mimeType,
    byteSize: version.byteSize,
    checksum: version.checksum,
    allowDownload: share.allowDownload,
    expiresAt: share.expiresAt,
  };
}

export async function downloadByShareToken(rawToken: string) {
  const { share, doc, version } = await resolveActiveShareByToken(rawToken);
  if (!share.allowDownload) {
    throw new DomainError("Download is disabled on this share link.", 403, "DOWNLOAD_DISABLED");
  }
  const buffer = await readDmsPrivateFile(version.storageKey);

  await appendDmsLog(prisma, {
    providerId: doc.providerId,
    documentId: doc.id,
    versionId: version.id,
    actorName: share.recipientEmail || "External Share Recipient",
    action: "DOWNLOAD",
    details: { via: "SHARE_LINK", shareId: share.id, versionLabel: version.versionLabel },
  });

  return {
    buffer,
    filename: version.originalFilename,
    mimeType: version.mimeType,
  };
}

export async function downloadDmsVersionForProvider(params: {
  userId: string;
  actorName: string;
  versionId: string;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "readWorkspace");
  const version = await prisma.dmsDocumentVersion.findFirst({
    where: { id: params.versionId, document: { providerId: provider.id } },
    include: { document: true },
  });
  if (!version) {
    throw new DomainError("Document version not found in your organization.", 404, "NOT_FOUND");
  }

  const buffer = await readDmsPrivateFile(version.storageKey);
  await appendDmsLog(prisma, {
    providerId: provider.id,
    documentId: version.documentId,
    versionId: version.id,
    actorUserId: params.userId,
    actorName: params.actorName,
    action: "DOWNLOAD",
    details: { via: "PROVIDER_WORKSPACE", versionLabel: version.versionLabel },
  });

  return {
    buffer,
    filename: version.originalFilename,
    mimeType: version.mimeType,
  };
}

export async function downloadDmsVersionForClient(params: {
  projectId: string;
  versionId: string;
  token?: string | null;
  customerUserId?: string | null;
}) {
  const project = await prisma.project.findUnique({
    where: { id: params.projectId },
    select: {
      id: true,
      providerId: true,
      customerUserId: true,
      clientAccessTokenHash: true,
      clientRevokedAt: true,
    },
  });
  if (!project || project.clientRevokedAt) {
    throw new DomainError("Client project access unavailable or revoked.", 403, "CLIENT_ACCESS_REVOKED");
  }

  const matchesSession = Boolean(params.customerUserId) && project.customerUserId === params.customerUserId;
  let matchesToken = false;
  if (params.token && project.clientAccessTokenHash) {
    const hash = crypto.createHash("sha256").update(params.token).digest("hex");
    matchesToken = hash === project.clientAccessTokenHash;
  }
  if (!matchesSession && !matchesToken) {
    throw new DomainError("Unauthorized client project access.", 401, "UNAUTHORIZED");
  }

  const version = await prisma.dmsDocumentVersion.findFirst({
    where: {
      id: params.versionId,
      document: { projectId: project.id, providerId: project.providerId },
    },
    include: { document: true },
  });
  if (!version) {
    throw new DomainError("Document version not found for this project.", 404, "NOT_FOUND");
  }

  // Rule BR-10 & Minimum DMS Test Scenario #4: Clients NEVER access INTERNAL_ONLY or PROJECT_TEAM docs
  if (version.document.visibility !== "CLIENT_VISIBLE") {
    throw new DomainError(
      "This document is marked internal and is not shared with the client portal.",
      403,
      "FORBIDDEN_INTERNAL_DOCUMENT"
    );
  }

  const buffer = await readDmsPrivateFile(version.storageKey);
  await appendDmsLog(prisma, {
    providerId: project.providerId,
    documentId: version.documentId,
    versionId: version.id,
    actorUserId: params.customerUserId || null,
    actorName: "Client Portal User",
    action: "DOWNLOAD",
    details: { via: "CLIENT_PORTAL", versionLabel: version.versionLabel },
  });

  return {
    buffer,
    filename: version.originalFilename,
    mimeType: version.mimeType,
  };
}

