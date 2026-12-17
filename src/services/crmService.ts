import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import {
  crmLeadConvertSchema,
  crmLeadCreateSchema,
  crmLeadUpdateSchema,
  customerContactSchema,
  customerCreateSchema,
} from "../domain/validation.js";
import { DomainError } from "../http/errors.js";
import { resolveProviderOrgAccess } from "./providerService.js";
import { createStandaloneProjectFromTx } from "./constructorOsService.js";

function generateCode(prefix: string): string {
  const rand = crypto.randomInt(1000, 9999);
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  return `${prefix}-${stamp}-${rand}`;
}

export async function listOrgCustomers(userId: string) {
  const { provider } = await resolveProviderOrgAccess(userId, "readWorkspace");
  return prisma.customerRecord.findMany({
    where: { providerId: provider.id },
    orderBy: { createdAt: "desc" },
    include: {
      contacts: { orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }] },
      _count: { select: { projects: true, crmLeads: true } },
    },
  });
}

export async function createOrgCustomer(userId: string, rawInput: unknown) {
  const { provider } = await resolveProviderOrgAccess(userId, "manageCustomers");
  const input = customerCreateSchema.parse(rawInput);

  // Duplicate detection check by email or phone within organization (BRD 6.3)
  if (input.email || input.phone) {
    const orFilters: Prisma.CustomerRecordWhereInput[] = [];
    if (input.email) orFilters.push({ email: input.email });
    if (input.phone) orFilters.push({ phone: input.phone });

    if (orFilters.length > 0) {
      const existing = await prisma.customerRecord.findFirst({
        where: { providerId: provider.id, OR: orFilters },
        select: { id: true, name: true, email: true, phone: true },
      });
      if (existing) {
        throw new DomainError(
          `A customer with matching email or phone already exists (${existing.name}).`,
          409,
          "DUPLICATE_CUSTOMER"
        );
      }
    }
  }

  return prisma.customerRecord.create({
    data: {
      providerId: provider.id,
      customerType: input.customerType,
      name: input.name,
      email: input.email || null,
      phone: input.phone || null,
      companyName: input.companyName || null,
      taxRef: input.taxRef || null,
      billingAddress: input.billingAddress || null,
      city: input.city || null,
      notes: input.notes || null,
    },
    include: {
      contacts: true,
      _count: { select: { projects: true, crmLeads: true } },
    },
  });
}

export async function addCustomerContact(params: {
  userId: string;
  customerId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageCustomers");
  const input = customerContactSchema.parse(params.rawInput);

  const customer = await prisma.customerRecord.findFirst({
    where: { id: params.customerId, providerId: provider.id },
  });
  if (!customer) {
    throw new DomainError("Customer not found in your organization.", 404, "NOT_FOUND");
  }

  return prisma.customerContact.create({
    data: {
      customerId: customer.id,
      name: input.name,
      designation: input.designation || null,
      email: input.email || null,
      phone: input.phone || null,
      isPrimary: input.isPrimary,
    },
  });
}

export async function listOrgCrmLeads(userId: string) {
  const { provider } = await resolveProviderOrgAccess(userId, "readWorkspace");
  return prisma.crmLead.findMany({
    where: { providerId: provider.id },
    orderBy: { createdAt: "desc" },
    include: {
      customer: { select: { id: true, name: true, companyName: true } },
      ownerMember: { select: { id: true, name: true, role: true } },
    },
  });
}

export async function createOrgCrmLead(userId: string, rawInput: unknown) {
  const { provider } = await resolveProviderOrgAccess(userId, "manageLeads");
  const input = crmLeadCreateSchema.parse(rawInput);

  if (input.customerId) {
    const cust = await prisma.customerRecord.findFirst({
      where: { id: input.customerId, providerId: provider.id },
      select: { id: true },
    });
    if (!cust) throw new DomainError("Selected customer not found in organization.", 400, "INVALID_CUSTOMER");
  }

  if (input.ownerMemberId) {
    const member = await prisma.providerMember.findFirst({
      where: { id: input.ownerMemberId, providerId: provider.id },
      select: { id: true },
    });
    if (!member) throw new DomainError("Selected owner member not found in organization.", 400, "INVALID_MEMBER");
  }

  return prisma.crmLead.create({
    data: {
      providerId: provider.id,
      customerId: input.customerId || null,
      ownerMemberId: input.ownerMemberId || null,
      leadCode: generateCode("CRM"),
      source: input.source,
      contactName: input.contactName,
      contactPhone: input.contactPhone || null,
      contactEmail: input.contactEmail || null,
      location: input.location,
      siteAddress: input.siteAddress || null,
      projectType: input.projectType,
      scopeSummary: input.scopeSummary,
      budgetLabel: input.budgetLabel || null,
      expectedTimeline: input.expectedTimeline || null,
      stage: "NEW",
      notesJson: [],
    },
    include: {
      customer: { select: { id: true, name: true, companyName: true } },
      ownerMember: { select: { id: true, name: true, role: true } },
    },
  });
}

export async function updateOrgCrmLead(params: {
  userId: string;
  leadId: string;
  actorName: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageLeads");
  const input = crmLeadUpdateSchema.parse(params.rawInput);

  const lead = await prisma.crmLead.findFirst({
    where: { id: params.leadId, providerId: provider.id },
  });
  if (!lead) {
    throw new DomainError("CRM lead not found in your organization.", 404, "NOT_FOUND");
  }

  if (input.ownerMemberId) {
    const member = await prisma.providerMember.findFirst({
      where: { id: input.ownerMemberId, providerId: provider.id },
      select: { id: true },
    });
    if (!member) throw new DomainError("Selected owner does not belong to organization.", 400, "INVALID_MEMBER");
  }

  const existingNotes = Array.isArray(lead.notesJson)
    ? (lead.notesJson as Array<Record<string, unknown>>)
    : [];
  const nextNotes =
    input.noteText || input.reminderDate
      ? [
          {
            id: crypto.randomUUID(),
            author: params.actorName,
            text: input.noteText || `Stage updated to ${input.stage || lead.stage}`,
            reminderDate: input.reminderDate || null,
            createdAt: new Date().toISOString(),
          },
          ...existingNotes,
        ]
      : existingNotes;

  return prisma.crmLead.update({
    where: { id: lead.id },
    data: {
      ...(input.stage ? { stage: input.stage } : {}),
      ...(input.ownerMemberId !== undefined ? { ownerMemberId: input.ownerMemberId || null } : {}),
      ...(input.quotationAmount !== undefined ? { quotationAmount: input.quotationAmount } : {}),
      ...(input.quotationNotes !== undefined ? { quotationNotes: input.quotationNotes || null } : {}),
      notesJson: nextNotes as Prisma.InputJsonValue,
    },
    include: {
      customer: { select: { id: true, name: true, companyName: true } },
      ownerMember: { select: { id: true, name: true, role: true } },
    },
  });
}

export async function convertCrmLeadToProject(params: {
  userId: string;
  leadId: string;
  rawInput: unknown;
}) {
  const { provider } = await resolveProviderOrgAccess(params.userId, "manageProjects");
  const input = crmLeadConvertSchema.parse(params.rawInput);

  const lead = await prisma.crmLead.findFirst({
    where: { id: params.leadId, providerId: provider.id },
  });
  if (!lead) {
    throw new DomainError("CRM lead not found in your organization.", 404, "NOT_FOUND");
  }
  if (lead.convertedProjectId) {
    throw new DomainError("This lead has already been converted into a project.", 409, "ALREADY_CONVERTED");
  }

  return prisma.$transaction(
    async (tx) => {
      // Avoid duplicate customer creation (BR-14): reuse existing matching email/phone or lead.customerId
      let customerId = lead.customerId;
      if (!customerId) {
        const orFilters: Prisma.CustomerRecordWhereInput[] = [];
        if (lead.contactEmail) orFilters.push({ email: lead.contactEmail });
        if (lead.contactPhone) orFilters.push({ phone: lead.contactPhone });

        const matched =
          orFilters.length > 0
            ? await tx.customerRecord.findFirst({
                where: { providerId: provider.id, OR: orFilters },
                select: { id: true },
              })
            : null;

        if (matched) {
          customerId = matched.id;
        } else {
          const createdCust = await tx.customerRecord.create({
            data: {
              providerId: provider.id,
              customerType: "INDIVIDUAL",
              name: lead.contactName,
              email: lead.contactEmail,
              phone: lead.contactPhone,
              city: lead.location,
              billingAddress: lead.siteAddress,
            },
            select: { id: true },
          });
          customerId = createdCust.id;
        }
      }

      const createdProj = await createStandaloneProjectFromTx(tx, {
        providerId: provider.id,
        countryCode: provider.countryCode,
        currencyCode: provider.currencyCode,
        title: input.projectTitle,
        customerId,
        templateId: input.templateId || null,
        ownerMemberId: input.ownerMemberId || lead.ownerMemberId || null,
        vertical: lead.projectType,
        locationText: lead.location,
        description: lead.scopeSummary,
        contractValue: input.contractValue || lead.quotationAmount || 0,
        targetEndDate: input.targetEndDate || null,
      });

      await tx.crmLead.update({
        where: { id: lead.id },
        data: {
          stage: "WON",
          customerId,
          convertedProjectId: createdProj.project.id,
        },
      });

      return createdProj;
    },
    { maxWait: 10000, timeout: 25000 }
  );
}

