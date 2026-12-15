import crypto from "node:crypto";
import { UserRole } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { hashPassword } from "../auth/password.js";
import { acceptInviteSchema, customerRegisterSchema } from "../domain/validation.js";
import { getCountryConfig, normalizeGlobalPhone } from "../domain/regions.js";
import { DomainError } from "../http/errors.js";

export async function registerCustomerAccount(rawInput: unknown) {
  const input = customerRegisterSchema.parse(rawInput);

  const existing = await prisma.user.findUnique({
    where: { email: input.email },
    select: { id: true },
  });
  if (existing) {
    throw new DomainError(
      "An account with this email already exists. Please sign in instead.",
      409,
      "EMAIL_EXISTS"
    );
  }

  const cfg = getCountryConfig(input.countryCode);
  const normalizedPhone = input.phone ? normalizeGlobalPhone(input.phone, cfg.code) : null;

  return prisma.$transaction(
    async (tx) => {
      const user = await tx.user.create({
        data: {
          email: input.email,
          passwordHash: hashPassword(input.password),
          fullName: input.fullName,
          phone: normalizedPhone,
          countryCode: cfg.code,
          role: UserRole.CUSTOMER,
        },
        select: {
          id: true,
          email: true,
          fullName: true,
          role: true,
          countryCode: true,
        },
      });

      // Automatically link any prior guest enquiries submitted with this email or phone
      const matchingRequests = await tx.projectRequest.findMany({
        where: {
          customerUserId: null,
          OR: [
            { customerEmail: input.email },
            ...(normalizedPhone ? [{ customerPhone: normalizedPhone }] : []),
          ],
        },
        select: { id: true },
      });

      if (matchingRequests.length > 0) {
        const reqIds = matchingRequests.map((r) => r.id);
        await tx.projectRequest.updateMany({
          where: { id: { in: reqIds } },
          data: { customerUserId: user.id },
        });
        await tx.project.updateMany({
          where: {
            customerUserId: null,
            assignment: { requestId: { in: reqIds } },
          },
          data: { customerUserId: user.id },
        });
      }

      return user;
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function acceptMemberInvite(rawInput: unknown) {
  const input = acceptInviteSchema.parse(rawInput);
  const tokenHash = crypto.createHash("sha256").update(input.token).digest("hex");

  const member = await prisma.providerMember.findUnique({
    where: { inviteTokenHash: tokenHash },
    include: {
      provider: { select: { id: true, businessName: true, countryCode: true } },
    },
  });

  if (!member || (member.inviteExpiresAt && member.inviteExpiresAt < new Date())) {
    throw new DomainError("Invitation link is invalid or has expired.", 400, "INVALID_INVITE");
  }

  return prisma.$transaction(
    async (tx) => {
      let user = await tx.user.findUnique({
        where: { email: member.email },
        select: { id: true, email: true, fullName: true, role: true },
      });

      if (user) {
        if (user.role === UserRole.CUSTOMER) {
          user = await tx.user.update({
            where: { id: user.id },
            data: { role: UserRole.PROVIDER, passwordHash: hashPassword(input.password) },
            select: { id: true, email: true, fullName: true, role: true },
          });
        }
      } else {
        user = await tx.user.create({
          data: {
            email: member.email,
            passwordHash: hashPassword(input.password),
            fullName: input.fullName?.trim() || member.name,
            phone: member.phone,
            countryCode: member.provider.countryCode,
            role: UserRole.PROVIDER,
          },
          select: { id: true, email: true, fullName: true, role: true },
        });
      }

      await tx.providerMember.update({
        where: { id: member.id },
        data: {
          userId: user.id,
          name: input.fullName?.trim() || member.name,
          status: "ACTIVE",
          inviteTokenHash: null,
          inviteExpiresAt: null,
        },
      });

      await tx.auditEvent.create({
        data: {
          actorUserId: user.id,
          actorRole: UserRole.PROVIDER,
          action: "MEMBER_INVITE_ACCEPTED",
          entityType: "PROVIDER_MEMBER",
          entityId: member.id,
          reason: `${member.email} joined ${member.provider.businessName} as ${member.role}.`,
        },
      });

      return { user, providerName: member.provider.businessName, role: member.role };
    },
    { maxWait: 10000, timeout: 20000 }
  );
}

export async function claimEnquiryForCustomer(params: {
  userId: string;
  referenceCode: string;
  token: string;
}) {
  const tokenHash = crypto.createHash("sha256").update(params.token).digest("hex");
  const req = await prisma.projectRequest.findUnique({
    where: { referenceCode: params.referenceCode },
    select: { id: true, customerConfirmationTokenHash: true, customerUserId: true },
  });

  if (!req || req.customerConfirmationTokenHash !== tokenHash) {
    throw new DomainError("Invalid enquiry reference or token.", 403, "INVALID_TOKEN");
  }

  await prisma.$transaction(
    async (tx) => {
      await tx.projectRequest.update({
        where: { id: req.id },
        data: { customerUserId: params.userId },
      });
      await tx.project.updateMany({
        where: { assignment: { requestId: req.id } },
        data: { customerUserId: params.userId },
      });
    },
    { maxWait: 10000, timeout: 20000 }
  );

  return { linked: true };
}

export async function getCustomerWorkspace(userId: string) {
  const [user, requests, notifications] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, fullName: true, phone: true, countryCode: true },
    }),
    prisma.projectRequest.findMany({
      where: { customerUserId: userId },
      orderBy: { createdAt: "desc" },
      include: {
        category: { select: { name: true, slug: true } },
        assignments: {
          orderBy: { createdAt: "asc" },
          include: {
            provider: {
              select: {
                id: true,
                slug: true,
                businessName: true,
                accountType: true,
                primaryLocality: true,
                serviceAreasLabel: true,
                countryCode: true,
                currencyCode: true,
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
    }),
    prisma.appNotification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
  ]);

  if (!user) {
    throw new DomainError("Customer account not found.", 404, "NOT_FOUND");
  }

  return { user, requests, notifications };
}

