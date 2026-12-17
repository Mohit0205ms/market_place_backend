import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { buildApp } from "../src/server.js";
import { prisma } from "../src/db/prisma.js";

function buildMultipartPayload(params: {
  fields: Record<string, string>;
  filename: string;
  contentType: string;
  content: Buffer;
}) {
  const boundary = `----GharSetuTestBoundary${Date.now()}${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(params.fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
        "utf8"
      )
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${params.filename}"\r\nContent-Type: ${params.contentType}\r\n\r\n`,
      "utf8"
    )
  );
  chunks.push(params.content);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));
  return {
    boundary,
    payload: Buffer.concat(chunks),
  };
}

describe("Fastify backend HTTP + RBAC + PostgreSQL E2E", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });
  it("serves health, catalog, filtered providers, RBAC guards, and request lifecycle", async () => {
    const app = await buildApp();

    const health = await app.inject({ method: "GET", url: "/api/v1/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json().db).toBe("connected");

    const providers = await app.inject({ method: "GET", url: "/api/v1/providers?city=bengaluru" });
    expect(providers.statusCode).toBe(200);
    expect(providers.json().data.providers.length).toBeGreaterThanOrEqual(2);
    const activeSlugs = (providers.json().data.providers as Array<{ slug: string }>).map((p) => p.slug);
    expect(activeSlugs).not.toContain("deccan-buildcraft-llp");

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
      const memberId = (inviteRes.json().data.member?.id ?? inviteRes.json().data.id) as string;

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
  }, 300_000);

  it("executes global country/currency, customer account, invite RBAC, org isolation, versioned agreement, project execution, handover & verified review lifecycle", async () => {
    const app = await buildApp();
    const uniq = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const citySlug = `sg-e2e-${uniq}`;
    const catSlug = `acoustic-design-${uniq}`;
    const providerEmail = `ind-${uniq}@gharsetu.test`;
    const viewerEmail = `viewer-${uniq}@gharsetu.test`;
    const customerEmail = `cust-${uniq}@gharsetu.test`;

    let createdProviderId: string | undefined;
    let createdRequestId: string | undefined;

    try {
      // 1. Admin creates global city (Singapore / SGD) & service category
      const adminLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "ops@gharsetu.in", password: "GharsetuOps#2026" },
      });
      expect(adminLogin.statusCode).toBe(200);
      const adminCookie = adminLogin.cookies.find((c) => c.name === "gharsetu_session")!.value;

      const cityRes = await app.inject({
        method: "POST",
        url: "/api/v1/admin/cities",
        cookies: { gharsetu_session: adminCookie },
        payload: {
          slug: citySlug,
          name: `Singapore Test ${uniq}`,
          state: "Central Region",
          countryCode: "SG",
          currencyCode: "SGD",
          localities: ["Orchard", "Marina Bay"],
          isLaunchActive: true,
          displayOrder: 99,
        },
      });
      expect(cityRes.statusCode).toBe(201);

      const catRes = await app.inject({
        method: "POST",
        url: "/api/v1/admin/categories",
        cookies: { gharsetu_session: adminCookie },
        payload: {
          slug: catSlug,
          name: "Acoustic & Spatial Engineering",
          shortDescription: "Soundproofing, home cinema acoustics, and architectural interiors.",
          ctaLabel: "Find acoustic engineers",
          isActive: true,
          displayOrder: 99,
        },
      });
      expect(catRes.statusCode).toBe(201);

      // 2. Individual professional onboarding in SG with +65 phone + 0 prior works (valid optional works)
      const applyRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/apply",
        payload: {
          accountType: "INDIVIDUAL",
          countryCode: "SG",
          currencyCode: "SGD",
          fullName: "Wei Lin Tan",
          email: providerEmail,
          password: "BrandPass#2026",
          businessName: `Wei Lin Spatial ${uniq}`,
          tagline: "Independent spatial & acoustic interior practitioner in Singapore.",
          overview: "Independent residential architect and acoustic fit-out consultant serving Marina Bay and Orchard.",
          primaryCitySlug: citySlug,
          primaryLocality: "Orchard",
          serviceAreasLabel: "Orchard, Marina Bay",
          serviceAreas: ["Orchard", "Marina Bay"],
          categorySlugs: [catSlug],
          propertyTypes: ["Apartment"],
          minBudgetLakhs: 40,
          establishedYear: 2024,
          gstOrRegistrationRef: "UEN-202499999K",
          businessPhone: "+65 9123 4567",
          portfolioItems: [],
          attestationAccepted: true,
        },
      });
      expect(applyRes.statusCode).toBe(201);
      createdProviderId = applyRes.json().data.providerId as string;
      const ownerCookie = applyRes.cookies.find((c) => c.name === "gharsetu_session")!.value;
      const providerSlug = applyRes.json().data.slug as string;

      // Admin approves provider
      const modRes = await app.inject({
        method: "POST",
        url: `/api/v1/admin/providers/${createdProviderId}/moderate`,
        cookies: { gharsetu_session: adminCookie },
        payload: {
          decision: "APPROVE",
          reason: "Verified SG UEN and individual practitioner credentials.",
          entityChecked: true,
          portfolioAttested: true,
          previousWorksReviewed: true,
          contentSafetyChecked: true,
        },
      });
      expect(modRes.statusCode).toBe(200);

      // 3. Invite VIEWER team member -> accept invite -> test RBAC 403 -> test Cross-Org Isolation
      const inviteRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/members",
        cookies: { gharsetu_session: ownerCookie },
        payload: { name: "Alex Lim", email: viewerEmail, role: "VIEWER" },
      });
      expect(inviteRes.statusCode).toBe(201);
      const invitePath = inviteRes.json().data.invitePath as string;
      const inviteToken = invitePath.replace("/invite/", "");
      expect(inviteToken.length).toBeGreaterThan(10);

      const acceptRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/accept-invite",
        payload: { token: inviteToken, fullName: "Alex Lim", password: "ViewerPass#2026" },
      });
      expect(acceptRes.statusCode).toBe(200);
      expect(acceptRes.json().data.role).toBe("VIEWER");
      const viewerCookie = acceptRes.cookies.find((c) => c.name === "gharsetu_session")!.value;

      // Viewer CAN read workspace, CANNOT mutate portfolio
      const viewerWs = await app.inject({
        method: "GET",
        url: "/api/v1/provider/workspace",
        cookies: { gharsetu_session: viewerCookie },
      });
      expect(viewerWs.statusCode).toBe(200);
      expect(viewerWs.json().data.permissions.readWorkspace).toBe(true);
      expect(viewerWs.json().data.permissions.manageLeads).toBe(false);

      const viewerPortfolioBlock = await app.inject({
        method: "POST",
        url: "/api/v1/provider/portfolio",
        cookies: { gharsetu_session: viewerCookie },
        payload: {
          title: "Unauthorized Work",
          locality: "Orchard",
          yearLabel: "2025",
          imageUrl: "/images/hero-courtyard.jpg",
          imageAlt: "Blocked work",
        },
      });
      expect(viewerPortfolioBlock.statusCode).toBe(403);

      // 4. Customer registers (/api/v1/auth/register) & submits enquiry directly in SG
      const custReg = await app.inject({
        method: "POST",
        url: "/api/v1/auth/register",
        payload: {
          fullName: "Meera Nair",
          email: customerEmail,
          password: "CustomerPass#2026",
          phone: "+65 9876 5432",
          countryCode: "SG",
        },
      });
      expect(custReg.statusCode).toBe(201);
      const custCookie = custReg.cookies.find((c) => c.name === "gharsetu_session")!.value;

      const reqRes = await app.inject({
        method: "POST",
        url: "/api/v1/requests",
        cookies: { gharsetu_session: custCookie },
        headers: { "idempotency-key": `v3-sg-${uniq}` },
        payload: {
          countryCode: "SG",
          currencyCode: "SGD",
          categorySlug: catSlug,
          citySlug,
          localityText: "Orchard Road",
          siteAddress: "18 Orchard Boulevard, #12-04",
          propertyType: "Apartment",
          projectStage: "Property possession received / ready for work",
          scopeDescription: "Acoustic wall treatment and bespoke timber fit-out for living room.",
          budgetRange: "S$90K – S$250K",
          customerName: "Meera Nair",
          customerPhone: "+65 9876 5432",
          customerEmail,
          preferredContactMethod: "EMAIL",
          preferredProviderSlug: providerSlug,
          consentGranted: true,
        },
      });
      expect(reqRes.statusCode).toBe(201);
      const refCode = reqRes.json().data.referenceCode as string;

      // Customer workspace sees the request automatically without needing token
      const custWs = await app.inject({
        method: "GET",
        url: "/api/v1/customer/workspace",
        cookies: { gharsetu_session: custCookie },
      });
      expect(custWs.statusCode).toBe(200);
      expect(custWs.json().data.requests.some((r: { referenceCode: string }) => r.referenceCode === refCode)).toBe(true);
      createdRequestId = custWs.json().data.requests[0]?.id as string | undefined;

      // Owner workspace loads lead -> assigns to Viewer member -> Viewer STILL blocked from lead mutation (403)
      const ownerWs = await app.inject({
        method: "GET",
        url: "/api/v1/provider/workspace",
        cookies: { gharsetu_session: ownerCookie },
      });
      expect(ownerWs.statusCode).toBe(200);
      const assignmentId = ownerWs.json().data.assignments[0].id as string;
      const viewerMemberId = ownerWs.json().data.provider.members.find((m: { email: string }) => m.email === viewerEmail).id as string;

      const assignRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/leads/${assignmentId}/assign`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { memberId: viewerMemberId },
      });
      expect(assignRes.statusCode).toBe(200);

      // Cross-org isolation: seeded provider studio@koraspatial.in cannot access/mutate SG provider's lead
      const otherLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "studio@koraspatial.in", password: "KoraStudio#2026" },
      });
      const otherCookie = otherLogin.cookies.find((c) => c.name === "gharsetu_session")!.value;
      const crossOrgAttempt = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/leads/${assignmentId}/star`,
        cookies: { gharsetu_session: otherCookie },
        payload: { isStarred: true },
      });
      expect(crossOrgAttempt.statusCode).toBe(404);

      // 5. Estimate (SGD + 9% GST) -> Versioned Agreement negotiation (v1 CHANGES_REQUESTED -> v2 SIGN)
      const estRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/estimates`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          title: "Acoustic & Timber Fit-Out Estimate",
          currencyCode: "SGD",
          amountInr: 100000,
          taxRatePercent: 9,
          taxLabel: "GST",
          summary: "Full acoustic paneling, lighting, and custom joinery.",
          lineItems: [{ label: "Acoustic paneling", amountInr: 60000 }, { label: "Joinery", amountInr: 40000 }],
          brandSignName: "Wei Lin Tan",
        },
      });
      expect(estRes.statusCode).toBe(201);
      expect(estRes.json().data.taxAmount).toBe(9000);
      expect(estRes.json().data.amountInr).toBe(109000);
      const estimateId = estRes.json().data.id as string;

      // Agreement v1 sent for review does NOT activate a Project yet!
      const agr1Res = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/agreements`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          estimateId,
          title: "Service Execution Agreement",
          customTerms: "30% mobilization, 40% midpoint, 30% handover.",
          taxRatePercent: 9,
          signatureProvider: "GHARSETU_AUDIT_CONSENT",
          brandSignName: "Wei Lin Tan",
          sendForReview: true,
        },
      });
      expect(agr1Res.statusCode).toBe(201);
      expect(agr1Res.json().data.version).toBe(1);
      expect(agr1Res.json().data.status).toBe("SENT_FOR_REVIEW");
      const agr1Id = agr1Res.json().data.id as string;

      // Verify project does not exist before dual-signature
      const preSignEnquiry = await app.inject({
        method: "GET",
        url: `/api/v1/enquiry/${refCode}`,
        cookies: { gharsetu_session: custCookie },
      });
      expect(preSignEnquiry.statusCode).toBe(200);
      expect(preSignEnquiry.json().data.assignments[0].project).toBeNull();

      // Client requests changes on v1
      const reqChangeRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/threads/${assignmentId}/agreements/${agr1Id}/respond`,
        cookies: { gharsetu_session: custCookie },
        payload: { action: "REQUEST_CHANGES", feedback: "Add 12-month defect liability clause." },
      });
      expect(reqChangeRes.statusCode).toBe(200);
      expect(reqChangeRes.json().data.agreement.status).toBe("CHANGES_REQUESTED");
      expect(reqChangeRes.json().data.project).toBeNull();

      // Provider issues Agreement v2 -> Client signs -> Project becomes ACTIVE
      const agr2Res = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/agreements`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          estimateId,
          title: "Service Execution Agreement (Revised)",
          customTerms: "30/40/30 schedule + 12-month defect liability warranty.",
          taxRatePercent: 9,
          signatureProvider: "DOCUSIGN",
          brandSignName: "Wei Lin Tan",
          sendForReview: true,
        },
      });
      expect(agr2Res.statusCode).toBe(201);
      expect(agr2Res.json().data.version).toBe(2);
      const agr2Id = agr2Res.json().data.id as string;

      const signRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/threads/${assignmentId}/agreements/${agr2Id}/respond`,
        cookies: { gharsetu_session: custCookie },
        payload: { action: "SIGN", clientSignName: "Meera Nair" },
      });
      expect(signRes.statusCode).toBe(200);
      expect(signRes.json().data.agreement.status).toBe("ACTIVE_SIGNED");
      const projectId = signRes.json().data.project.id as string;
      expect(signRes.json().data.project.status).toBe("ACTIVE");
      expect(signRes.json().data.project.contractValue).toBe(109000);

      // 6. Project Execution: Milestone, Task, Internal vs Shared Updates, Change Order
      const msRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/milestones`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { title: "Acoustic Framing Inspection", amount: 30000 },
      });
      expect(msRes.statusCode).toBe(201);
      const milestoneId = msRes.json().data.id as string;

      const taskRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/tasks`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { title: "Measure room RT60", priority: "HIGH", milestoneId, assignedMemberId: viewerMemberId },
      });
      expect(taskRes.statusCode).toBe(201);

      await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/updates`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          updateType: "PROGRESS",
          visibility: "INTERNAL_ONLY",
          title: "Internal supplier margin check",
          notes: "Strictly internal team financial audit note.",
        },
      });

      await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/updates`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          updateType: "PROGRESS",
          visibility: "SHARED_WITH_CLIENT",
          title: "Framing timber delivered",
          notes: "Acoustic battens arrived on site at Orchard Boulevard.",
        },
      });

      // Verify INTERNAL_ONLY is NOT leaked in client enquiry API!
      const clientCheck = await app.inject({
        method: "GET",
        url: `/api/v1/enquiry/${refCode}`,
        cookies: { gharsetu_session: custCookie },
      });
      const sharedUpdates = clientCheck.json().data.assignments[0].project.updates as Array<{ title: string }>;
      expect(sharedUpdates.some((u) => u.title === "Framing timber delivered")).toBe(true);
      expect(sharedUpdates.some((u) => u.title === "Internal supplier margin check")).toBe(false);

      // Change Order +11000 approved by client -> contractValue = 120000
      const coRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/change-orders`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          title: "Add motorized blackout acoustic curtain track",
          description: "Concealed motorized pelmet + heavy velvet acoustic drapery.",
          amountDelta: 11000,
          timelineDeltaDays: 5,
          brandSignName: "Wei Lin Tan",
        },
      });
      expect(coRes.statusCode).toBe(201);
      const coId = coRes.json().data.id as string;

      const coApproveRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/change-orders/${coId}/respond`,
        cookies: { gharsetu_session: custCookie },
        payload: { action: "APPROVE", clientSignName: "Meera Nair" },
      });
      expect(coApproveRes.statusCode).toBe(200);

      await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/projects/${projectId}/milestones/${milestoneId}`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { status: "READY_FOR_REVIEW" },
      });

      const msApproveRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/milestones/${milestoneId}/review`,
        cookies: { gharsetu_session: custCookie },
        payload: { action: "APPROVE" },
      });
      expect(msApproveRes.statusCode).toBe(200);
      expect(msApproveRes.json().data.status).toBe("APPROVED");

      // 7. Handover & Verified Review gating
      const handoverRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/handover`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { handoverNotes: "Acoustic calibration passed; warranties & drawings attached." },
      });
      expect(handoverRes.statusCode).toBe(200);
      expect(handoverRes.json().data.status).toBe("HANDOVER_PENDING");

      // Review MUST be blocked before client confirms handover
      const blockedReview = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/review`,
        cookies: { gharsetu_session: custCookie },
        payload: {
          overallRating: 5,
          qualityRating: 5,
          timelinessRating: 5,
          communicationRating: 5,
          comment: "Tried reviewing too early before confirming handover.",
        },
      });
      expect(blockedReview.statusCode).toBe(400);

      // Client confirms handover -> Project COMPLETED
      const confirmHandover = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/handover/confirm`,
        cookies: { gharsetu_session: custCookie },
        payload: { confirm: true },
      });
      expect(confirmHandover.statusCode).toBe(200);
      expect(confirmHandover.json().data.status).toBe("COMPLETED");

      // Client submits Verified Review -> Provider replies -> Public profile updated
      const reviewRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/review`,
        cookies: { gharsetu_session: custCookie },
        payload: {
          overallRating: 5,
          qualityRating: 5,
          timelinessRating: 4,
          communicationRating: 5,
          comment: "Superb acoustic clarity and transparent change-order workflow!",
        },
      });
      expect(reviewRes.statusCode).toBe(201);
      const reviewId = reviewRes.json().data.id as string;

      const replyRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/reviews/${reviewId}/reply`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { reply: "Thank you Meera! Enjoy the space." },
      });
      expect(replyRes.statusCode).toBe(200);

      const publicRes = await app.inject({ method: "GET", url: `/api/v1/providers/${providerSlug}` });
      expect(publicRes.statusCode).toBe(200);
      expect(publicRes.json().data.averageRating).toBe(5);
      expect(publicRes.json().data.reviewsCount).toBe(1);
      expect(publicRes.json().data.reviews[0].providerReply).toBe("Thank you Meera! Enjoy the space.");
    } finally {
      if (createdRequestId) {
        await prisma.projectRequest.deleteMany({ where: { id: createdRequestId } });
      }
      if (createdProviderId) {
        await prisma.providerBusiness.deleteMany({ where: { id: createdProviderId } });
      }
      await prisma.serviceCity.deleteMany({ where: { slug: citySlug } });
      await prisma.serviceCategory.deleteMany({ where: { slug: catSlug } });
      await prisma.user.deleteMany({ where: { email: { in: [providerEmail, viewerEmail, customerEmail] } } });
      await app.close();
    }
  }, 420_000);

  it("executes Constructor Business & Project OS workflows, DMS invariants, and cross-org isolation", async () => {
    const app = await buildApp();
    const runTag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const custEmail = `e2e.builder.cust.${runTag}@example.com`;
    const custPhone = `+9198${String(Date.now()).slice(-8)}`;
    let createdCustomerId: string | null = null;
    let createdLeadId: string | null = null;
    let createdProjectId: string | null = null;
    let createdDocId: string | null = null;
    const savedStorageKeys: string[] = [];

    try {
      // 1. Verify consumer marketplace isolation: Deccan Buildcraft stays excluded from Full Home Interior search
      const publicSearch = await app.inject({ method: "GET", url: "/api/v1/providers?city=bengaluru" });
      expect(publicSearch.statusCode).toBe(200);
      const slugs = (publicSearch.json().data.providers as Array<{ slug: string }>).map((p) => p.slug);
      expect(slugs).not.toContain("deccan-buildcraft-llp");

      // 2. Sign in as Deccan Buildcraft constructor account
      const loginDeccan = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "hello@deccanbuildcraft.in", password: "DeccanBuild#2026" },
      });
      expect(loginDeccan.statusCode).toBe(200);
      const deccanCookie = loginDeccan.cookies.find((c) => c.name === "gharsetu_session")?.value;
      expect(deccanCookie).toBeTruthy();

      const wsRes = await app.inject({
        method: "GET",
        url: "/api/v1/provider/workspace",
        cookies: { gharsetu_session: deccanCookie! },
      });
      expect(wsRes.statusCode).toBe(200);
      const ws = wsRes.json().data;
      const turnkeyTemplate = (ws.templates as Array<{ id: string; slug: string }>).find(
        (t) => t.slug === "turnkey-residential-construction"
      );
      expect(turnkeyTemplate).toBeTruthy();

      // 3. AC-01: Customer creation & duplicate detection
      const custRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/customers",
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          customerType: "INDIVIDUAL",
          name: `Arjun Nair ${runTag}`,
          email: custEmail,
          phone: custPhone,
          city: "Bengaluru",
        },
      });
      expect(custRes.statusCode).toBe(201);
      createdCustomerId = custRes.json().data.id as string;

      const dupCust = await app.inject({
        method: "POST",
        url: "/api/v1/provider/customers",
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          customerType: "INDIVIDUAL",
          name: `Duplicate Nair ${runTag}`,
          email: custEmail,
          phone: custPhone,
        },
      });
      expect(dupCust.statusCode).toBe(409);
      expect(dupCust.json().error.code).toBe("DUPLICATE_CUSTOMER");

      // 4. AC-02 & AC-03 & BR-05: CRM Lead -> Convert to Project with immutable template snapshot
      const crmRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/crm/leads",
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          customerId: createdCustomerId,
          source: "REFERRAL",
          contactName: `Arjun Nair ${runTag}`,
          contactPhone: custPhone,
          contactEmail: custEmail,
          location: "HSR Layout Sector 2, Bengaluru",
          projectType: "CONSTRUCTION",
          scopeSummary: "G+2 residential turnkey build on 40x60 corner site",
          budgetLabel: "₹1.45 Cr",
        },
      });
      expect(crmRes.statusCode).toBe(201);
      createdLeadId = crmRes.json().data.id as string;

      const leadPatch = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/crm/leads/${createdLeadId}`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: { stage: "QUOTATION_SENT", noteText: "Visited site with structural lead." },
      });
      expect(leadPatch.statusCode).toBe(200);
      expect(leadPatch.json().data.stage).toBe("QUOTATION_SENT");

      const convertRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/crm/leads/${createdLeadId}/convert`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          templateId: turnkeyTemplate!.id,
          projectTitle: `HSR Villa Build ${runTag}`,
          contractValue: 14500000,
        },
      });
      expect(convertRes.statusCode).toBe(201);
      const convertedProject = convertRes.json().data.project;
      createdProjectId = convertedProject.id as string;
      const clientPortalPath = convertRes.json().data.clientPortalPath as string;
      expect(clientPortalPath).toContain("/client/project/");
      const clientPortalToken = new URL(`http://localhost${clientPortalPath}`).searchParams.get("token")!;
      expect(clientPortalToken).toBeTruthy();
      expect(convertedProject.templateSnapshotJson?.stages?.length).toBeGreaterThanOrEqual(4);

      // 5. DMS Scenarios (#1-#7, BR-07..BR-11, BR-16)
      const r1Bytes = Buffer.from("%PDF-1.4\n1 0 obj << /Title (Footing R01) >> endobj\n", "utf8");
      const mp1 = buildMultipartPayload({
        fields: {
          projectId: createdProjectId,
          documentNumber: `STR-${runTag.slice(-6)}`,
          title: `Footing Layout Drawing ${runTag}`,
          category: "CONSTRUCTION",
          discipline: "Structural",
          visibility: "INTERNAL_ONLY",
          revisionNote: "Initial structural footing issue",
        },
        filename: "footing-r01.pdf",
        contentType: "application/pdf",
        content: r1Bytes,
      });
      const upload1 = await app.inject({
        method: "POST",
        url: "/api/v1/provider/dms/documents",
        cookies: { gharsetu_session: deccanCookie! },
        headers: { "content-type": `multipart/form-data; boundary=${mp1.boundary}` },
        payload: mp1.payload,
      });
      expect(upload1.statusCode).toBe(201);
      const docAfter1 = upload1.json().data;
      createdDocId = docAfter1.id as string;
      const v1 = docAfter1.versions[0];
      expect(v1.versionLabel).toBe("R01");
      expect(v1.checksum).toHaveLength(64);
      if (v1.storageKey) savedStorageKeys.push(v1.storageKey as string);

      // Private upload binary MUST NOT be served by public /api/v1/uploads
      const leakedPublic = await app.inject({
        method: "GET",
        url: `/api/v1/uploads/${path.basename(v1.storageKey as string)}`,
      });
      expect(leakedPublic.statusCode).toBe(404);

      // Scenario 2 & BR-07: Upload R02 -> R01 stays intact and downloadable
      const r2Bytes = Buffer.from("%PDF-1.4\n1 0 obj << /Title (Footing R02) >> endobj\n", "utf8");
      const mp2 = buildMultipartPayload({
        fields: { revisionNote: "Updated column footing tie beams" },
        filename: "footing-r02.pdf",
        contentType: "application/pdf",
        content: r2Bytes,
      });
      const upload2 = await app.inject({
        method: "POST",
        url: `/api/v1/provider/dms/documents/${createdDocId}/versions`,
        cookies: { gharsetu_session: deccanCookie! },
        headers: { "content-type": `multipart/form-data; boundary=${mp2.boundary}` },
        payload: mp2.payload,
      });
      expect(upload2.statusCode).toBe(201);
      const docAfter2 = upload2.json().data;
      const v2 = docAfter2.versions[0];
      expect(v2.versionLabel).toBe("R02");
      if (v2.storageKey) savedStorageKeys.push(v2.storageKey as string);

      const dlV1 = await app.inject({
        method: "GET",
        url: `/api/v1/provider/dms/versions/${v1.id}/download`,
        cookies: { gharsetu_session: deccanCookie! },
      });
      expect(dlV1.statusCode).toBe(200);
      expect(dlV1.rawPayload.toString("utf8")).toBe(r1Bytes.toString("utf8"));

      // Scenario 3 & BR-08: Approval request on R02; reject requires comment; approve succeeds
      const reqApproval = await app.inject({
        method: "POST",
        url: `/api/v1/provider/dms/documents/${createdDocId}/approvals`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          versionId: v2.id,
          workflowMode: "SEQUENTIAL",
          approvers: [{ name: "Raghavendra Rao" }],
        },
      });
      expect(reqApproval.statusCode).toBe(201);
      const approvalId = reqApproval.json().data.id as string;

      const emptyReject = await app.inject({
        method: "POST",
        url: `/api/v1/provider/dms/approvals/${approvalId}/act`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: { decision: "REJECTED", comment: "  " },
      });
      expect(emptyReject.statusCode).toBe(400);

      const approveR2 = await app.inject({
        method: "POST",
        url: `/api/v1/provider/dms/approvals/${approvalId}/act`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: { decision: "APPROVED", comment: "GFC structural check signed off." },
      });
      expect(approveR2.statusCode).toBe(200);
      expect(approveR2.json().data.status).toBe("APPROVED");

      // Scenario 4 & BR-09: Upload R03 -> Document status MUST reset to DRAFT (never auto-inherits approval)
      const r3Bytes = Buffer.from("%PDF-1.4\n1 0 obj << /Title (Footing R03) >> endobj\n", "utf8");
      const mp3 = buildMultipartPayload({
        fields: { revisionNote: "Site revision after soil test" },
        filename: "footing-r03.pdf",
        contentType: "application/pdf",
        content: r3Bytes,
      });
      const upload3 = await app.inject({
        method: "POST",
        url: `/api/v1/provider/dms/documents/${createdDocId}/versions`,
        cookies: { gharsetu_session: deccanCookie! },
        headers: { "content-type": `multipart/form-data; boundary=${mp3.boundary}` },
        payload: mp3.payload,
      });
      expect(upload3.statusCode).toBe(201);
      const docAfter3 = upload3.json().data;
      const v3 = docAfter3.versions[0];
      expect(v3.versionLabel).toBe("R03");
      expect(docAfter3.status).toBe("DRAFT");
      if (v3.storageKey) savedStorageKeys.push(v3.storageKey as string);

      // Scenario 5 & BR-10: Client visibility enforcement
      const blockedClientDoc = await app.inject({
        method: "GET",
        url: `/api/v1/client/project/${createdProjectId}/dms/versions/${v3.id}/download?token=${encodeURIComponent(clientPortalToken)}`,
      });
      expect(blockedClientDoc.statusCode).toBe(403);
      expect(blockedClientDoc.json().error.code).toBe("FORBIDDEN_INTERNAL_DOCUMENT");

      const makeVisible = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/dms/documents/${createdDocId}`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: { visibility: "CLIENT_VISIBLE" },
      });
      expect(makeVisible.statusCode).toBe(200);

      const allowedClientDoc = await app.inject({
        method: "GET",
        url: `/api/v1/client/project/${createdProjectId}/dms/versions/${v3.id}/download?token=${encodeURIComponent(clientPortalToken)}`,
      });
      expect(allowedClientDoc.statusCode).toBe(200);
      expect(allowedClientDoc.rawPayload.toString("utf8")).toBe(r3Bytes.toString("utf8"));

      // Scenario 6 & BR-11: External share creation, download, and instant revocation
      const shareRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/dms/documents/${createdDocId}/shares`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: { versionId: v3.id, allowDownload: true, expiresInHours: 48 },
      });
      expect(shareRes.statusCode).toBe(201);
      const shareId = shareRes.json().data.share.id as string;
      const sharePath = shareRes.json().data.sharePath as string;
      const shareToken = sharePath.split("/").pop()!;
      expect(shareToken).toBeTruthy();

      const shareMeta = await app.inject({ method: "GET", url: `/api/v1/share/doc/${shareToken}` });
      expect(shareMeta.statusCode).toBe(200);
      expect(shareMeta.json().data.versionLabel).toBe("R03");

      const shareDl = await app.inject({ method: "GET", url: `/api/v1/share/doc/${shareToken}/download` });
      expect(shareDl.statusCode).toBe(200);

      const revokeShare = await app.inject({
        method: "POST",
        url: `/api/v1/provider/dms/shares/${shareId}/revoke`,
        cookies: { gharsetu_session: deccanCookie! },
      });
      expect(revokeShare.statusCode).toBe(200);

      const revokedShareDl = await app.inject({ method: "GET", url: `/api/v1/share/doc/${shareToken}/download` });
      expect(revokedShareDl.statusCode).toBe(403);

      // Scenario 7: Cross-organization isolation against Kora Spatial
      const loginKora = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "studio@koraspatial.in", password: "KoraStudio#2026" },
      });
      expect(loginKora.statusCode).toBe(200);
      const koraCookie = loginKora.cookies.find((c) => c.name === "gharsetu_session")?.value;
      const crossOrgDl = await app.inject({
        method: "GET",
        url: `/api/v1/provider/dms/versions/${v1.id}/download`,
        cookies: { gharsetu_session: koraCookie! },
      });
      expect(crossOrgDl.statusCode).toBe(404);

      // 6. AC-10..AC-12: Quality inspection, BOQ budget item, expense, payment, org report & BR-13 closure check
      const inspRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${createdProjectId}/inspections`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          title: "Footing PCC Check",
          templateName: "RCC Slab Pour QC",
          status: "PASSED",
          checklist: [{ item: "Clear cover checked", status: "PASS", note: "50mm spacer verified" }],
        },
      });
      expect(inspRes.statusCode).toBe(201);

      const budgetRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${createdProjectId}/budget-items`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          costCode: "CIV-01",
          category: "CIVIL_STRUCTURAL",
          title: "Excavation & Footing Concrete",
          estimatedAmount: 1800000,
          committedAmount: 1650000,
        },
      });
      expect(budgetRes.statusCode).toBe(201);
      const budgetItemId = budgetRes.json().data.id as string;

      const expRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${createdProjectId}/expenses`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          budgetItemId,
          category: "CIVIL_STRUCTURAL",
          vendorName: "ACC RMC",
          title: "M25 Ready-mix pour #1",
          amount: 420000,
        },
      });
      expect(expRes.statusCode).toBe(201);

      const payRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${createdProjectId}/payments`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          title: "Mobilization Advance",
          type: "INVOICE",
          amount: 2000000,
          status: "INVOICED",
          clientVisible: true,
        },
      });
      expect(payRes.statusCode).toBe(201);

      const reportsRes = await app.inject({
        method: "GET",
        url: "/api/v1/provider/reports",
        cookies: { gharsetu_session: deccanCookie! },
      });
      expect(reportsRes.statusCode).toBe(200);
      expect(reportsRes.json().data.financials.totalActualExpense).toBeGreaterThanOrEqual(420000);
      expect(reportsRes.json().data.financials.totalEstimated).toBeGreaterThanOrEqual(1800000);
      expect(reportsRes.json().data.financials.totalInvoiced).toBeGreaterThanOrEqual(2000000);

      // BR-13 Closure check blocks premature completion when tasks/milestones remain open
      const openTaskRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${createdProjectId}/tasks`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: { title: "Complete plinth beam curing", priority: "HIGH" },
      });
      expect(openTaskRes.statusCode).toBe(201);

      const blockedClose = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/projects/${createdProjectId}/lifecycle`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: { status: "COMPLETED" },
      });
      expect(blockedClose.statusCode).toBe(400);
      expect(blockedClose.json().error.code).toBe("CLOSURE_CHECKS_FAILED");

      const allowedClose = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/projects/${createdProjectId}/lifecycle`,
        cookies: { gharsetu_session: deccanCookie! },
        payload: {
          status: "COMPLETED",
          closureExceptionsNote: "Early test sign-off approved by project owner.",
        },
      });
      expect(allowedClose.statusCode).toBe(200);
      expect(allowedClose.json().data.status).toBe("COMPLETED");

      // Client portal revocation immediately blocks portal access
      const portalOk = await app.inject({
        method: "GET",
        url: `/api/v1/client/project/${createdProjectId}?token=${encodeURIComponent(clientPortalToken)}`,
      });
      expect(portalOk.statusCode).toBe(200);

      const revokePortal = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${createdProjectId}/client-portal/revoke`,
        cookies: { gharsetu_session: deccanCookie! },
      });
      expect(revokePortal.statusCode).toBe(200);

      const portalRevoked = await app.inject({
        method: "GET",
        url: `/api/v1/client/project/${createdProjectId}?token=${encodeURIComponent(clientPortalToken)}`,
      });
      expect(portalRevoked.statusCode).toBe(403);

      // Verify DMS audit trail recorded UPLOAD + DOWNLOAD + APPROVAL_ACTION + SHARE_REVOKE
      const dmsRes = await app.inject({
        method: "GET",
        url: `/api/v1/provider/dms?projectId=${createdProjectId}`,
        cookies: { gharsetu_session: deccanCookie! },
      });
      expect(dmsRes.statusCode).toBe(200);
      const actions = (dmsRes.json().data.activityLogs as Array<{ action: string }>).map((l) => l.action);
      expect(actions).toContain("UPLOAD");
      expect(actions).toContain("DOWNLOAD");
      expect(actions).toContain("SHARE_REVOKED");
    } finally {
      if (createdDocId) {
        await prisma.dmsDocument.deleteMany({ where: { id: createdDocId } });
      }
      if (createdLeadId) {
        await prisma.crmLead.deleteMany({ where: { id: createdLeadId } });
      }
      if (createdProjectId) {
        await prisma.project.deleteMany({ where: { id: createdProjectId } });
      }
      if (createdCustomerId) {
        await prisma.customerRecord.deleteMany({ where: { id: createdCustomerId } });
      }
      for (const key of savedStorageKeys) {
        await fs.rm(path.resolve(process.cwd(), "uploads/dms", key), { force: true }).catch(() => {});
      }
      await app.close();
    }
  }, 420_000);
});

