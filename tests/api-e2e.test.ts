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

  it(
    "supports full v2 onboarding, moderation checks, client-to-brand chat, site visit, estimate revision & agreement",
    async () => {
      const app = await buildApp();
      const uniq = Date.now();
      const founderEmail = `e2e-brand-${uniq}@gharsetu.test`;
      let providerId: string | null = null;
      let requestRefCode: string | null = null;

      try {
        // 1. Brand Onboarding with optional previous works omitted
        const applyRes = await app.inject({
          method: "POST",
          url: "/api/v1/provider/apply",
          payload: {
            fullName: "Rohan Verma",
            email: founderEmail,
            password: "BrandPassword#2026",
            coFounderName: "Ananya Verma",
            coFounderPhone: "9845099111",
            coFounderEmail: `cofounder-${uniq}@gharsetu.test`,
            businessName: `Verma Design Lab ${uniq}`,
            websiteUrl: "https://vermalab.example.in",
            tagline: "Residential architecture and turnkey home interiors",
            overview:
              "Full-stack residential architecture and interior execution studio working across Bengaluru apartments and villas.",
            primaryCitySlug: "bengaluru",
            primaryLocality: "Koramangala",
            serviceAreasLabel: "South & East Bengaluru",
            serviceAreas: ["Koramangala", "Indiranagar"],
            categorySlugs: ["full-home-interiors"],
            propertyTypes: ["Apartment", "Villa"],
            minBudgetLakhs: 12,
            maxBudgetLakhs: 80,
            establishedYear: 2024,
            gstOrRegistrationRef: "29AABCV1234D1Z5",
            businessPhone: "9845099222",
            portfolioItems: [],
            attestationAccepted: true,
          },
        });
        expect(applyRes.statusCode).toBe(201);
        providerId = applyRes.json().data.providerId as string;

      // Verify brand logs in & receives session
      const brandLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: founderEmail, password: "BrandPassword#2026" },
      });
      expect(brandLogin.statusCode).toBe(200);
      const brandCookie = brandLogin.cookies.find((c) => c.name === "gharsetu_session")!.value;

      // 2. Admin reviews previous works + content safety + GST/owner and approves
      const adminLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "ops@gharsetu.in", password: "GharsetuOps#2026" },
      });
      expect(adminLogin.statusCode).toBe(200);
      const adminCookie = adminLogin.cookies.find((c) => c.name === "gharsetu_session")!.value;

      const modRes = await app.inject({
        method: "POST",
        url: `/api/v1/admin/providers/${providerId}/moderate`,
        cookies: { gharsetu_session: adminCookie },
        payload: {
          decision: "APPROVE",
          reason: "GST, founder KYC, portfolio and NSFW checks passed",
          entityChecked: true,
          previousWorksReviewed: true,
          contentSafetyChecked: true,
        },
      });
      expect(modRes.statusCode).toBe(200);

      // 3. Brand Showcase Add + Delete & Invites + Role Edit
      const addWork = await app.inject({
        method: "POST",
        url: "/api/v1/provider/portfolio",
        cookies: { gharsetu_session: brandCookie },
        payload: {
          title: "Koramangala 3BHK Courtyard",
          locality: "Koramangala",
          yearLabel: "2025",
          budgetLabel: "₹28L",
          imageUrl: "/images/portfolio-courtyard-villa.jpg",
          imageAlt: "Courtyard villa interior view",
          images: ["/images/portfolio-courtyard-villa.jpg", "/images/hero-courtyard.jpg"],
        },
      });
      expect(addWork.statusCode).toBe(201);
      const workId = addWork.json().data.id as string;

      const delWork = await app.inject({
        method: "DELETE",
        url: `/api/v1/provider/portfolio/${workId}`,
        cookies: { gharsetu_session: brandCookie },
      });
      expect(delWork.statusCode).toBe(200);

      const inviteRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/members",
        cookies: { gharsetu_session: brandCookie },
        payload: {
          name: "Priya Rao",
          email: `priya-${uniq}@gharsetu.test`,
          role: "MANAGER",
        },
      });
      expect(inviteRes.statusCode).toBe(201);
      const memberId = inviteRes.json().data.id as string;

      const roleRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/members/${memberId}`,
        cookies: { gharsetu_session: brandCookie },
        payload: { role: "ADMIN" },
      });
      expect(roleRes.statusCode).toBe(200);
      expect(roleRes.json().data.role).toBe("ADMIN");

      // 4. Client selects brand & submits query with address + media attachment
      const clientReqRes = await app.inject({
        method: "POST",
        url: "/api/v1/requests",
        headers: { "idempotency-key": `v2-client-${uniq}` },
        payload: {
          categorySlug: "full-home-interiors",
          citySlug: "bengaluru",
          localityText: "Koramangala 4th Block",
          siteAddress: "Flat 402, Lotus Enclave, Koramangala 4th Block",
          propertyType: "Apartment",
          projectStage: "Property possession received / ready for work",
          scopeDescription: `Complete 3BHK interior design and modular carpentry test ${uniq}`,
          mediaAttachments: [
            { url: "/images/hero-courtyard.jpg", mimeType: "image/jpeg", name: "living-room.jpg" },
          ],
          budgetRange: "₹15L - ₹30L",
          customerName: "Siddharth Menon",
          customerPhone: "9845099333",
          customerEmail: `client-${uniq}@gharsetu.test`,
          preferredContactMethod: "PHONE",
          preferredProviderId: providerId,
          consentGranted: true,
        },
      });
      expect(clientReqRes.statusCode).toBe(201);
      const reqData = clientReqRes.json().data as {
        referenceCode: string;
        enquiryPortalPath: string;
      };
      requestRefCode = reqData.referenceCode;
      const portalUrl = new URL(reqData.enquiryPortalPath, "http://localhost");
      const token = portalUrl.searchParams.get("token")!;
      expect(token).toBeTruthy();

      // Fetch brand workspace to get assignmentId
      const wsRes = await app.inject({
        method: "GET",
        url: "/api/v1/provider/workspace",
        cookies: { gharsetu_session: brandCookie },
      });
      expect(wsRes.statusCode).toBe(200);
      const assignmentId = wsRes.json().data.assignments[0].id as string;

      // 5. Star lead -> Accept lead (starts chat) -> Message -> Online Video Site Visit -> Complete
      const starRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/leads/${assignmentId}/star`,
        cookies: { gharsetu_session: brandCookie },
        payload: { isStarred: true },
      });
      expect(starRes.statusCode).toBe(200);

      const acceptRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/leads/${assignmentId}/decision`,
        cookies: { gharsetu_session: brandCookie },
        payload: { decision: "ACCEPTED", note: "Fits our turnkey capacity" },
      });
      expect(acceptRes.statusCode).toBe(200);

      const brandMsgRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/messages`,
        cookies: { gharsetu_session: brandCookie },
        payload: { message: "Hello Siddharth, let us schedule a video walkthrough first." },
      });
      expect(brandMsgRes.statusCode).toBe(201);

      const visitRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/site-visit`,
        cookies: { gharsetu_session: brandCookie },
        payload: {
          siteVisitType: "ONLINE_VIDEO",
          scheduledAt: new Date(Date.now() + 86400000).toISOString(),
          meetingLink: "https://meet.example.com/vermalab-walkthrough",
        },
      });
      expect(visitRes.statusCode).toBe(200);

      const visitDoneRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/site-visit/complete`,
        cookies: { gharsetu_session: brandCookie },
      });
      expect(visitDoneRes.statusCode).toBe(200);

      // 6. Estimate v1 -> Client Revision -> Estimate v2 -> Client Approve & Dual E-Sign Agreement
      const est1Res = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/estimates`,
        cookies: { gharsetu_session: brandCookie },
        payload: {
          title: "Turnkey 3BHK Interiors v1",
          amountInr: 2250000,
          summary: "Kitchen, wardrobes, false ceiling, lighting and painting.",
          lineItems: [
            { label: "Modular Kitchen & Wardrobes", amountInr: 1450000 },
            { label: "Civil, Ceiling & Lighting", amountInr: 800000 },
          ],
          brandSignName: "Rohan Verma",
        },
      });
      expect(est1Res.statusCode).toBe(201);
      const est1Id = est1Res.json().data.id as string;

      const revRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${reqData.referenceCode}/threads/${assignmentId}/estimates/${est1Id}/respond`,
        payload: {
          token,
          action: "REVISION",
          revisionReason: "Please adjust ceiling budget by 1.5L",
        },
      });
      expect(revRes.statusCode).toBe(200);
      expect(revRes.json().data.estimate.status).toBe("REVISION_REQUESTED");

      const est2Res = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/estimates`,
        cookies: { gharsetu_session: brandCookie },
        payload: {
          title: "Turnkey 3BHK Interiors v2",
          amountInr: 2100000,
          summary: "Revised ceiling lighting specification as requested.",
          brandSignName: "Rohan Verma",
        },
      });
      expect(est2Res.statusCode).toBe(201);
      const est2Id = est2Res.json().data.id as string;

      const approveRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${reqData.referenceCode}/threads/${assignmentId}/estimates/${est2Id}/respond`,
        payload: {
          token,
          action: "APPROVE",
          clientSignName: "Siddharth Menon",
        },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json().data.agreement.agreementCode).toMatch(/^AGR-/);
      expect(approveRes.json().data.agreement.status).toBe("ACTIVE_SIGNED");

      // 7. Delete Account Query (does NOT delete user directly)
      const delQueryRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/account-deletion",
        cookies: { gharsetu_session: brandCookie },
        payload: { reason: "Closing seasonal intake temporarily via operations team." },
      });
      expect(delQueryRes.statusCode).toBe(201);
      expect(delQueryRes.json().data.referenceCode).toMatch(/^TR-/);
      expect(delQueryRes.json().data.submitted).toBe(true);

      const stillExists = await prisma.user.findUnique({ where: { email: founderEmail } });
      expect(stillExists).toBeTruthy();
    } finally {
      if (providerId) {
        await prisma.trustReport.deleteMany({ where: { targetProviderId: providerId } });
      }
      if (requestRefCode) {
        await prisma.projectRequest.deleteMany({ where: { referenceCode: requestRefCode } });
      }
      if (providerId) {
        await prisma.providerBusiness.deleteMany({ where: { id: providerId } });
      }
      await prisma.user.deleteMany({ where: { email: founderEmail } });
      await app.close();
    }
  }, 120_000);
});

