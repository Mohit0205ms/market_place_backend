import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getSupabaseAdmin } from "../db/supabase.js";
import { DomainError } from "../http/errors.js";

const UPLOAD_DIR = path.resolve(process.cwd(), "uploads");
const MAX_BYTES = 15 * 1024 * 1024; // 15 MB

const ALLOWED_MIME_EXT: Record<string, { ext: string; mediaType: "IMAGE" | "VIDEO" | "DOCUMENT" }> = {
  "image/jpeg": { ext: ".jpg", mediaType: "IMAGE" },
  "image/jpg": { ext: ".jpg", mediaType: "IMAGE" },
  "image/png": { ext: ".png", mediaType: "IMAGE" },
  "image/webp": { ext: ".webp", mediaType: "IMAGE" },
  "video/mp4": { ext: ".mp4", mediaType: "VIDEO" },
  "video/webm": { ext: ".webm", mediaType: "VIDEO" },
  "application/pdf": { ext: ".pdf", mediaType: "DOCUMENT" },
};

export async function saveUploadedFile(params: {
  buffer: Buffer;
  mimetype: string;
  originalName: string;
}): Promise<{
  url: string;
  mediaType: "IMAGE" | "VIDEO" | "DOCUMENT";
  name: string;
  byteSize: number;
  checksum: string;
  storage: "supabase" | "local";
}> {
  const spec = ALLOWED_MIME_EXT[params.mimetype.toLowerCase()];
  if (!spec) {
    throw new DomainError(
      "Unsupported file type. Allowed: JPG, PNG, WebP, MP4, WebM, PDF.",
      400,
      "UNSUPPORTED_MEDIA_TYPE"
    );
  }
  if (params.buffer.length === 0 || params.buffer.length > MAX_BYTES) {
    throw new DomainError("File size must be between 1 byte and 15 MB.", 400, "FILE_TOO_LARGE");
  }

  const checksum = crypto.createHash("sha256").update(params.buffer).digest("hex");
  const byteSize = params.buffer.length;
  const safeName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${spec.ext}`;
  const cleanOriginal = params.originalName.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 120) || safeName;

  // Try Supabase Storage if configured, otherwise store cleanly in local uploads/
  const supabase = getSupabaseAdmin();
  const bucket = process.env.SUPABASE_STORAGE_BUCKET || "gharsetu-media";
  if (supabase) {
    try {
      const { error } = await supabase.storage.from(bucket).upload(`uploads/${safeName}`, params.buffer, {
        contentType: params.mimetype,
        upsert: false,
      });
      if (!error) {
        const { data } = supabase.storage.from(bucket).getPublicUrl(`uploads/${safeName}`);
        if (data?.publicUrl) {
          return {
            url: data.publicUrl,
            mediaType: spec.mediaType,
            name: cleanOriginal,
            byteSize,
            checksum,
            storage: "supabase",
          };
        }
      }
    } catch {
      // Fallback safely to local storage
    }
  }

  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.writeFile(path.join(UPLOAD_DIR, safeName), params.buffer);

  return {
    url: `/api/v1/uploads/${safeName}`,
    mediaType: spec.mediaType,
    name: cleanOriginal,
    byteSize,
    checksum,
    storage: "local",
  };
}

const DMS_ALLOWED_EXTS: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "text/csv": ".csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/acad": ".dwg",
  "image/vnd.dwg": ".dwg",
  "application/octet-stream": "",
};

const DMS_DIR = path.resolve(process.cwd(), "uploads", "dms");

export async function saveDmsPrivateFile(params: {
  providerId: string;
  buffer: Buffer;
  mimetype: string;
  originalName: string;
}): Promise<{
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
}> {
  if (params.buffer.length === 0 || params.buffer.length > MAX_BYTES) {
    throw new DomainError("File size must be between 1 byte and 15 MB.", 400, "FILE_TOO_LARGE");
  }
  const cleanOriginal = params.originalName.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 140) || "document";
  const rawExt = path.extname(cleanOriginal).toLowerCase();
  const allowedExtSet = new Set([".pdf", ".jpg", ".jpeg", ".png", ".webp", ".csv", ".xlsx", ".docx", ".dwg", ".dxf", ".txt"]);
  const mimeExt = DMS_ALLOWED_EXTS[params.mimetype.toLowerCase()];
  const resolvedExt = allowedExtSet.has(rawExt) ? rawExt : mimeExt || "";
  if (!resolvedExt) {
    throw new DomainError(
      "Unsupported DMS file format. Allowed: PDF, JPG, PNG, WebP, CSV, XLSX, DOCX, DWG, DXF, TXT.",
      400,
      "UNSUPPORTED_MEDIA_TYPE"
    );
  }

  const checksum = crypto.createHash("sha256").update(params.buffer).digest("hex");
  const byteSize = params.buffer.length;
  const safeFilename = `${Date.now()}-${crypto.randomUUID().slice(0, 10)}${resolvedExt}`;
  const storageKey = `${params.providerId}/${safeFilename}`;

  const orgDir = path.join(DMS_DIR, params.providerId);
  await fs.mkdir(orgDir, { recursive: true });
  await fs.writeFile(path.join(orgDir, safeFilename), params.buffer);

  return {
    storageKey,
    originalFilename: cleanOriginal,
    mimeType: params.mimetype || "application/octet-stream",
    byteSize,
    checksum,
  };
}

export async function readDmsPrivateFile(storageKey: string): Promise<Buffer> {
  const normalized = storageKey.replace(/^\/+/, "");
  const parts = normalized.split("/");
  if (parts.length !== 2 || !/^[a-zA-Z0-9_-]+$/.test(parts[0]!) || !/^[a-zA-Z0-9._-]+$/.test(parts[1]!)) {
    throw new DomainError("Invalid DMS storage key.", 400, "INVALID_STORAGE_KEY");
  }
  const fullPath = path.join(DMS_DIR, parts[0]!, parts[1]!);
  const buffer = await fs.readFile(fullPath).catch(() => null);
  if (!buffer) {
    throw new DomainError("Stored document version file not found.", 404, "FILE_NOT_FOUND");
  }
  return buffer;
}

export async function readLocalUpload(filename: string): Promise<{ buffer: Buffer; contentType: string }> {
  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
    throw new DomainError("Invalid filename.", 400, "INVALID_FILENAME");
  }
  const fullPath = path.join(UPLOAD_DIR, filename);
  const buffer = await fs.readFile(fullPath).catch(() => null);
  if (!buffer) {
    throw new DomainError("File not found.", 404, "NOT_FOUND");
  }

  const ext = path.extname(filename).toLowerCase();
  const contentType =
    ext === ".jpg" || ext === ".jpeg"
      ? "image/jpeg"
      : ext === ".png"
        ? "image/png"
        : ext === ".webp"
          ? "image/webp"
          : ext === ".mp4"
            ? "video/mp4"
            : ext === ".webm"
              ? "video/webm"
              : ext === ".pdf"
                ? "application/pdf"
                : "application/octet-stream";

  return { buffer, contentType };
}

