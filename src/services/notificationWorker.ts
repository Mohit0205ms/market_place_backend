import { NotificationStatus } from "@prisma/client";
import { prisma } from "../db/prisma.js";

const MAX_ATTEMPTS = 5;

export async function processPendingOutboxBatch(limit = 20): Promise<{
  processed: number;
  sent: number;
  failed: number;
}> {
  const now = new Date();
  const pending = await prisma.notificationOutbox.findMany({
    where: {
      status: NotificationStatus.PENDING,
      nextAttemptAt: { lte: now },
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });

  let sent = 0;
  let failed = 0;

  for (const job of pending) {
    try {
      if (process.env.NODE_ENV !== "test") {
        console.info(
          JSON.stringify({
            event: "outbox_dispatch",
            id: job.id,
            channel: job.channel,
            templateKey: job.templateKey,
            recipientType: job.recipientType,
          })
        );
      }

      await prisma.notificationOutbox.update({
        where: { id: job.id },
        data: {
          status: NotificationStatus.SENT,
          attempts: job.attempts + 1,
          sentAt: new Date(),
          lastError: null,
        },
      });
      sent += 1;
    } catch (err) {
      const nextAttempts = job.attempts + 1;
      const backoffMs = Math.min(3600_000, Math.pow(2, nextAttempts) * 15_000);
      await prisma.notificationOutbox.update({
        where: { id: job.id },
        data: {
          status: nextAttempts >= MAX_ATTEMPTS ? NotificationStatus.FAILED : NotificationStatus.PENDING,
          attempts: nextAttempts,
          lastError: err instanceof Error ? err.message.slice(0, 300) : "Delivery error",
          nextAttemptAt: new Date(Date.now() + backoffMs),
        },
      });
      failed += 1;
    }
  }

  return { processed: pending.length, sent, failed };
}

