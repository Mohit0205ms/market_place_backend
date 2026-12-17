import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { slugify } from "../domain/marketplace.js";
import { projectTemplateCreateSchema } from "../domain/validation.js";
import { resolveProviderOrgAccess } from "./providerService.js";

export async function getAvailableTemplatesForOrg(providerId: string) {
  return prisma.projectTemplate.findMany({
    where: {
      isActive: true,
      OR: [{ providerId: null }, { providerId }],
    },
    orderBy: [{ providerId: "asc" }, { createdAt: "asc" }],
  });
}

export async function listTemplatesForUser(userId: string) {
  const { provider } = await resolveProviderOrgAccess(userId, "readWorkspace");
  return getAvailableTemplatesForOrg(provider.id);
}

export async function createOrgTemplate(userId: string, rawInput: unknown) {
  const { provider } = await resolveProviderOrgAccess(userId, "manageProfile");
  const input = projectTemplateCreateSchema.parse(rawInput);

  const base = slugify(input.name) || "template";
  const slug = `${base}-${provider.id.slice(-5)}-${Date.now().toString(36)}`;

  return prisma.projectTemplate.create({
    data: {
      providerId: provider.id,
      slug,
      name: input.name,
      vertical: input.vertical,
      description: input.description,
      stagesJson: input.stages as Prisma.InputJsonValue,
      enabledModulesJson: input.enabledModules as Prisma.InputJsonValue,
      defaultMilestonesJson: input.defaultMilestones as Prisma.InputJsonValue,
      defaultTasksJson: input.defaultTasks as Prisma.InputJsonValue,
      docCategoriesJson: input.docCategories as Prisma.InputJsonValue,
      isActive: true,
    },
  });
}

