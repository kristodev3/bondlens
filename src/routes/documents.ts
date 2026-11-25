import { createHash } from "node:crypto";
import path from "node:path";
import multipart from "@fastify/multipart";
import { z } from "zod";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { pool } from "../db.js";
import { isPdf } from "../lib/pdf.js";
import { enqueueIngestion } from "../services/ingestion.js";
import { ErrorResponse, IdParams } from "./schemas.js";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

interface UploadedFile {
  filename: string;
  data: Buffer;
}

function isUploadedFile(value: unknown): value is UploadedFile {
  return typeof value === "object" && value !== null && "data" in value && Buffer.isBuffer(value.data);
}

const Title = z.string().trim().min(1).max(200);

const UploadBody = z.object({
  // Rendered as a file picker in Swagger UI; validated as the object set in onFile below.
  file: z
    .custom<UploadedFile>(isUploadedFile, { message: "A PDF file is required" })
    .meta({ type: "string", format: "binary", description: "PDF, max 20 MB" }),
  // An empty form field means "not provided". The empty example keeps Swagger UI
  // from pre-filling (and submitting) its "string" placeholder.
  title: z
    .preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), Title.optional())
    .meta({ description: "Defaults to the file name", example: "" }),
});

const UpdateBody = z.object({ title: Title });

const Document = z.object({
  id: z.uuid(),
  title: z.string(),
  filename: z.string(),
  status: z.enum(["processing", "ready", "failed"]),
  error: z.string().nullable(),
  progress: z.number().int().min(0).max(100).meta({ description: "Ingestion progress in percent" }),
  pageCount: z.number().int().nullable(),
  chunkCount: z.number().int(),
  sizeBytes: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const DuplicateResponse = ErrorResponse.extend({ documentId: z.uuid() });

interface DocumentRow {
  id: string;
  title: string;
  filename: string;
  status: "processing" | "ready" | "failed";
  error: string | null;
  progress: number;
  page_count: number | null;
  chunk_count: number;
  size_bytes: number;
  created_at: Date;
  updated_at: Date;
}

// Never select the `file` column here: it holds the whole PDF.
const DOCUMENT_COLUMNS = `
  d.id, d.title, d.filename, d.status, d.error, d.progress, d.page_count, d.size_bytes, d.created_at, d.updated_at,
  (SELECT count(*)::int FROM chunks c WHERE c.document_id = d.id) AS chunk_count`;

function toDocument(row: DocumentRow): z.infer<typeof Document> {
  return {
    id: row.id,
    title: row.title,
    filename: row.filename,
    status: row.status,
    error: row.error,
    progress: row.progress,
    pageCount: row.page_count,
    chunkCount: row.chunk_count,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const notFound = { error: "not_found", message: "Document not found" } as const;

export const documentRoutes: FastifyPluginAsyncZod = async (app) => {
  // Registered inside this plugin so multipart parsing applies to these routes only.
  await app.register(multipart, {
    attachFieldsToBody: "keyValues",
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 },
    async onFile(part) {
      // toBuffer() throws a 413 once the file exceeds limits.fileSize.
      const file: UploadedFile = { filename: part.filename, data: await part.toBuffer() };
      (part as unknown as { value: UploadedFile }).value = file;
    },
  });

  app.post(
    "/api/documents",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
      schema: {
        tags: ["documents"],
        summary: "Upload a prospectus PDF; it is processed in the background",
        consumes: ["multipart/form-data"],
        body: UploadBody,
        response: { 202: Document, 409: DuplicateResponse, 415: ErrorResponse },
      },
    },
    async (request, reply) => {
      const { file, title } = request.body;
      if (!isPdf(file.data)) {
        return reply.code(415).send({ error: "unsupported_media_type", message: "Only PDF files are accepted" });
      }

      const filename = path.basename(file.filename).slice(0, 255) || "document.pdf";
      const sha256 = createHash("sha256").update(file.data).digest("hex");

      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO documents (title, filename, sha256, size_bytes, file)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (sha256) DO NOTHING
         RETURNING id`,
        [title ?? filename.replace(/\.pdf$/i, ""), filename, sha256, file.data.length, file.data],
      );
      const id = inserted.rows[0]?.id;
      if (!id) {
        const existing = await pool.query<{ id: string }>("SELECT id FROM documents WHERE sha256 = $1", [sha256]);
        return reply.code(409).send({
          error: "duplicate_document",
          message: "This PDF has already been uploaded",
          documentId: existing.rows[0]!.id,
        });
      }

      enqueueIngestion(id, file.data, request.log);

      const { rows } = await pool.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM documents d WHERE d.id = $1`, [id]);
      return reply.code(202).send(toDocument(rows[0]!));
    },
  );

  app.get(
    "/api/documents",
    {
      schema: {
        tags: ["documents"],
        summary: "List uploaded documents, newest first",
        response: { 200: z.object({ documents: z.array(Document) }) },
      },
    },
    async () => {
      const { rows } = await pool.query<DocumentRow>(
        `SELECT ${DOCUMENT_COLUMNS} FROM documents d ORDER BY d.created_at DESC LIMIT 100`,
      );
      return { documents: rows.map(toDocument) };
    },
  );

  app.get(
    "/api/documents/:id",
    {
      schema: {
        tags: ["documents"],
        summary: "Get a document and its processing status",
        params: IdParams,
        response: { 200: Document, 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const { rows } = await pool.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM documents d WHERE d.id = $1`, [
        request.params.id,
      ]);
      const row = rows[0];
      return row ? toDocument(row) : reply.code(404).send(notFound);
    },
  );

  app.patch(
    "/api/documents/:id",
    {
      schema: {
        tags: ["documents"],
        summary: "Rename a document",
        params: IdParams,
        body: UpdateBody,
        response: { 200: Document, 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const { rows } = await pool.query<DocumentRow>(
        `WITH updated AS (
           UPDATE documents SET title = $2, updated_at = now() WHERE id = $1 RETURNING *
         )
         SELECT ${DOCUMENT_COLUMNS} FROM updated d`,
        [request.params.id, request.body.title],
      );
      const row = rows[0];
      return row ? toDocument(row) : reply.code(404).send(notFound);
    },
  );

  app.get(
    "/api/documents/:id/file",
    {
      schema: {
        tags: ["documents"],
        summary: "Download the original PDF (append #page=N to open a cited page)",
        produces: ["application/pdf"],
        params: IdParams,
        // Buffers bypass the serializer; this entry only types the reply and documents it.
        response: {
          200: z.instanceof(Buffer).meta({ type: "string", format: "binary" }),
          404: ErrorResponse,
        },
      },
    },
    async (request, reply) => {
      const { rows } = await pool.query<{ filename: string; file: Buffer }>(
        "SELECT filename, file FROM documents WHERE id = $1",
        [request.params.id],
      );
      const row = rows[0];
      if (!row) return reply.code(404).send(notFound);
      return reply
        .type("application/pdf")
        .header("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`)
        .send(row.file);
    },
  );

  app.delete(
    "/api/documents/:id",
    {
      schema: {
        tags: ["documents"],
        summary: "Delete a document and its chunks",
        params: IdParams,
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const { rowCount } = await pool.query("DELETE FROM documents WHERE id = $1", [request.params.id]);
      return rowCount ? reply.code(204).send(null) : reply.code(404).send(notFound);
    },
  );
};
