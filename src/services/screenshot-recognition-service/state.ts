import { and, asc, eq } from "drizzle-orm";

import type { Database } from "@/db/client";
import { recognitionItems, recognitionJobs } from "@/db/schema";
import { ScreenshotRecognitionServiceError } from "@/services/screenshot-recognition-service/error";

export function ownedRecognitionJob(userId: string, jobId: string) {
  return and(eq(recognitionJobs.id, jobId), eq(recognitionJobs.userId, userId));
}

export function ownedRecognitionItems(userId: string, jobId: string) {
  return and(
    eq(recognitionItems.userId, userId),
    eq(recognitionItems.jobId, jobId),
  );
}

export function ownedRecognitionItem(
  userId: string,
  jobId: string,
  itemId: string,
) {
  return and(
    ownedRecognitionItems(userId, jobId),
    eq(recognitionItems.id, itemId),
  );
}

export function notEditableError() {
  return new ScreenshotRecognitionServiceError(
    "RECOGNITION_JOB_NOT_EDITABLE",
    "This recognition task cannot be edited",
    409,
  );
}

export function getRecognitionJobRow(
  database: Database,
  userId: string,
  jobId: string,
) {
  return database
    .select()
    .from(recognitionJobs)
    .where(ownedRecognitionJob(userId, jobId))
    .get();
}

export function requireRecognitionJob(
  database: Database,
  userId: string,
  jobId: string,
) {
  const job = getRecognitionJobRow(database, userId, jobId);
  if (!job) {
    throw new ScreenshotRecognitionServiceError(
      "RECOGNITION_JOB_NOT_FOUND",
      "Recognition task not found",
      404,
    );
  }
  return job;
}

export function listRecognitionItems(
  database: Database,
  userId: string,
  jobId: string,
) {
  return database
    .select()
    .from(recognitionItems)
    .where(ownedRecognitionItems(userId, jobId))
    .orderBy(asc(recognitionItems.position))
    .all();
}

export function requireRecognitionItem(
  database: Database,
  userId: string,
  jobId: string,
  itemId: string,
) {
  const item = database
    .select()
    .from(recognitionItems)
    .where(ownedRecognitionItem(userId, jobId, itemId))
    .get();
  if (!item) {
    throw new ScreenshotRecognitionServiceError(
      "RECOGNITION_ITEM_NOT_FOUND",
      "Recognition item not found",
      404,
    );
  }
  return item;
}
