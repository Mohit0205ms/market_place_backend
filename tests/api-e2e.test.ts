import { describe, expect, it } from "vitest";
import { buildApp } from "../src/server.js";
import { prisma } from "../src/db/prisma.js";

describe("Fastify backend HTTP + RBAC + PostgreSQL E2E", () => {
  it("serves health, catalog, filtered providers, RBAC guards, and request lifecycle", async () => {
    const app = await buildApp();

    const health = await app.inject({ method: "GET", url: "/api/v1/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json().db).toBe("connected");

    const providers = await app.inject({ method: "GET", url: "/api/v1/providers?city=bengaluru" });
    expect(providers.statusCode).toBe(200);
    expect(providers.json().data.providers.length).toBeGreaterThanOrEqual(3);

    const unauthAdmin = await app.inject({ method: "GET", url: "/api/v1/admin/overview" });
    expect(unauthAdmin.statusCode).toBe(401);

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: "studio@koraspatial.in", password: "KoraStudio#2026" },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = loginRes.cookies.find((c) => c.name === "gharsetu_session");
    expect(cookie?.value).toBeTruthy();

    const workspaceRes = await app.inject({
      method: "GET",
      url: "/api/v1/provider/workspace",
      cookies: { gharsetu_session: cookie!.value },
    });
    expect(workspaceRes.statusCode).toBe(200);
    expect(workspaceRes.json().data.provider.slug).toBe("kora-spatial-studio");

    const forbiddenAdmin = await app.inject({
      method: "GET",
      url: "/api/v1/admin/overview",
      cookies: { gharsetu_session: cookie!.value },
    });
    expect(forbiddenAdmin.statusCode).toBe(403);

    // Request submission + idempotency + cleanup
    const idem = `backend-e2e-${Date.now()}`;
    const reqRes = await app.inject({
      method: "POST",
      url: "/api/v1/requests",
      headers: { "idempotency-key": idem },
      payload: {
        categorySlug: "full-home-interiors",
        citySlug: "bengaluru",
        localityText: "Indiranagar, Bengaluru",
        projectStage: "Property possession received / ready for work",
        scopeDescription: `Fastify integration test 3BHK scope ${idem}`,
        customerName: "Test Homeowner",
        customerPhone: "9845099887",
        preferredContactMethod: "PHONE",
        consentGranted: true,
      },
    });
    expect(reqRes.statusCode).toBe(201);
    const refCode = reqRes.json().data.referenceCode;
    expect(refCode).toMatch(/^GS-/);

    await prisma.projectRequest.deleteMany({ where: { referenceCode: refCode } });
    await app.close();
  });
});

