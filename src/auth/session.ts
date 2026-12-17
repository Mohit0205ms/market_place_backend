import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { UserRole } from "@prisma/client";
import { prisma } from "../db/prisma.js";

export const SESSION_COOKIE_NAME = "gharsetu_session";
const SESSION_TTL_DAYS = 14;

function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SESSION_SECRET must be configured in production (min 16 chars).");
    }
    return "gharsetu-dev-fallback-secret-do-not-use-in-prod";
  }
  return secret;
}

export function hashToken(rawToken: string): string {
  return crypto.createHmac("sha256", getSessionSecret()).update(rawToken).digest("hex");
}

export function hashIp(ip: string): string {
  return crypto.createHmac("sha256", getSessionSecret()).update(ip).digest("hex").slice(0, 24);
}

export function extractClientIpHash(request: FastifyRequest): string {
  const forwarded = request.headers["x-forwarded-for"];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(",")[0];
  return hashIp(first?.trim() || request.ip || "unknown");
}

export async function createSessionForUser(
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string
) {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  const userAgent = request.headers["user-agent"]?.slice(0, 250) ?? null;
  const ipHash = extractClientIpHash(request);

  await prisma.session.create({
    data: { userId, tokenHash, expiresAt, userAgent, ipHash },
  });

  const forwardedProto = request.headers["x-forwarded-proto"];
  const protoStr = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  const isHttps = request.protocol === "https" || protoStr?.split(",")[0]?.trim() === "https";

  reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
    expires: expiresAt,
  });

  return { expiresAt };
}

export async function revokeSession(request: FastifyRequest, reply: FastifyReply) {
  const rawToken = request.cookies?.[SESSION_COOKIE_NAME];
  if (rawToken) {
    await prisma.session.deleteMany({
      where: { tokenHash: hashToken(rawToken) },
    });
  }
  reply.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

export async function getCurrentUser(request: FastifyRequest): Promise<AuthenticatedUser | null> {
  const rawToken = request.cookies?.[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          fullName: true,
          role: true,
          isActive: true,
        },
      },
    },
  });

  if (!session || session.expiresAt < new Date() || !session.user.isActive) {
    return null;
  }

  return {
    id: session.user.id,
    email: session.user.email,
    fullName: session.user.fullName,
    role: session.user.role,
  };
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function requireRole(
  request: FastifyRequest,
  allowedRoles: UserRole[]
): Promise<AuthenticatedUser> {
  const user = await getCurrentUser(request);
  if (!user) {
    throw new AuthError("Authentication required.", 401);
  }
  if (!allowedRoles.includes(user.role)) {
    throw new AuthError("You do not have permission to perform this action.", 403);
  }
  return user;
}

