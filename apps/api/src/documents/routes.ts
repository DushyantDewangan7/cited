import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import {
  CompleteUploadBody,
  nameKey,
  StartUploadBody,
  type UploadResultDto,
  type UploadTicketDto,
} from '@cited/shared';
import { type RequestHandler, Router } from 'express';
import multer from 'multer';
import type { AppDeps } from '../app';
import { requireUser } from '../auth/middleware';
import { withUser } from '../db/withUser';
import { sweepFiles } from '../files/sweeper';
import { HttpError } from '../http/errors';
import { enforceDailyLimit } from '../http/limits';
import { idParam } from '../http/params';
import { parseBody } from '../http/validate';
import { detectFileType, MIME_TYPES } from './detect';
import {
  addVersion,
  createDocument,
  deleteDocument,
  enqueueIngest,
  findDuplicate,
  getDocument,
  getVersion,
  issueTicket,
  listDocuments,
  lockDocument,
  requeueVersion,
  useTicket,
  versionDto,
} from './repo';

const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === UNIQUE_VIOLATION || e?.cause?.code === UNIQUE_VIOLATION;
}

/** The file's own name: no directories, no control characters, a sane length. */
function cleanFilename(original: string): string {
  const base = original.split(/[\\/]/).pop() ?? '';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (clean || 'document').slice(0, 200);
}

/** RFC 6266 / 5987: an ASCII fallback plus the exact UTF-8 name. */
function contentDisposition(type: 'inline' | 'attachment', filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

const PROCESSING = new Set(['queued', 'reading', 'transcribing', 'embedding']);

export function documentsRouter(deps: AppDeps): Router {
  const { db, store, config, staging, kick } = deps;
  const router = Router();
  const maxBytes = config.MAX_UPLOAD_MB * 1024 * 1024;
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: 1, fields: 5 },
    // Browsers send UTF-8 file names; multer's default (latin1) would garble "Política.pdf".
    defParamCharset: 'utf8',
  } as multer.Options & { defParamCharset: string });

  const receiveFile: RequestHandler = (req, res, next) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        next(
          new HttpError(413, 'file_too_large', `Files can be up to ${config.MAX_UPLOAD_MB} MB.`),
        );
        return;
      }
      // Several files, a wrong field name, too many fields: the request is malformed.
      if (err instanceof multer.MulterError) {
        next(new HttpError(400, 'invalid_upload', 'Upload one file at a time.'));
        return;
      }
      next(err);
    });
  };

  router.use(requireUser(db));

  router.get('/', async (req, res) => {
    const userId = req.user?.id ?? '';
    const docs = await withUser(db, userId, (tx) => listDocuments(tx));
    // Something still waiting means the worker may need starting (see kickWorker).
    if (docs.some((d) => PROCESSING.has(d.latestVersion.status))) void kick('poll');
    res.json(docs);
  });

  /**
   * Checks a received file and registers it as a new document or a new version: type, size,
   * duplicates, then the file and the queued job. Shared by both ways a file arrives.
   */
  async function register(
    userId: string,
    file: { buffer: Buffer; name: string },
    targetDocument: string | null,
  ): Promise<UploadResultDto> {
    if (file.buffer.length === 0) throw new HttpError(400, 'empty_file', 'That file is empty.');
    const kind = detectFileType(file.buffer, file.name);
    if (!kind) {
      throw new HttpError(
        400,
        'unsupported_type',
        'Upload a PDF, Word (.docx), text or Markdown file.',
      );
    }
    const filename = cleanFilename(file.name);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const versionId = randomUUID();

    // The file lands before the job row commits, so the worker can never claim a job
    // whose file isn't there yet.
    await store.save(userId, versionId, file.buffer);
    try {
      const result: UploadResultDto = await withUser(db, userId, async (tx) => {
        const duplicateOf = await findDuplicate(tx, sha256);
        if (duplicateOf) {
          throw new HttpError(409, 'duplicate', 'This file is already uploaded.', {
            documentId: duplicateOf,
          });
        }
        const doc = targetDocument
          ? await lockDocument(tx, targetDocument)
          : await createDocument(tx, { userId, title: filename, nameKey: nameKey(filename) });
        if (!doc) throw new HttpError(404, 'not_found');
        const version = await addVersion(tx, {
          id: versionId,
          userId,
          documentId: doc.id,
          filename,
          mimeType: MIME_TYPES[kind],
          sizeBytes: file.buffer.length,
          sha256,
        });
        await enqueueIngest(tx, userId, versionId);
        const document = await getDocument(tx, doc.id);
        if (!document) throw new Error('document vanished inside its own transaction');
        return { document, version: versionDto(version) };
      });
      void kick('upload');
      return result;
    } catch (err) {
      await store.removeVersion(userId, versionId).catch(() => undefined);
      if (isUniqueViolation(err)) {
        const existing = await withUser(db, userId, (tx) => findDuplicate(tx, sha256));
        throw new HttpError(409, 'duplicate', 'This file is already uploaded.', {
          documentId: existing,
        });
      }
      throw err;
    }
  }

  router.post('/', receiveFile, async (req, res) => {
    const userId = req.user?.id ?? '';
    const file = req.file;
    if (!file) throw new HttpError(400, 'missing_file', 'Choose a file to upload.');
    await withUser(db, userId, async (tx) => {
      await enforceDailyLimit(tx, 'uploads', config.MAX_UPLOADS_PER_DAY);
      await issueTicket(tx, { id: randomUUID(), userId, used: true });
    });
    const targetDocument = req.body?.documentId ? idParam(req.body.documentId) : null;
    const result = await register(
      userId,
      { buffer: file.buffer, name: file.originalname },
      targetDocument,
    );
    res.status(201).json(result);
  });

  // The serverless deployment: the browser uploads the file to storage with a ticket, then
  // registers it. Requests to a Lambda can't carry more than 6 MB; documents can be 25.
  router.post('/uploads', async (req, res) => {
    const userId = req.user?.id ?? '';
    if (!staging) {
      throw new HttpError(409, 'direct_upload', 'Post the file to /documents instead.');
    }
    const body = parseBody(StartUploadBody, req.body);
    const maxBytes = config.MAX_UPLOAD_MB * 1024 * 1024;
    if (body.size > maxBytes) {
      throw new HttpError(413, 'file_too_large', `Files can be up to ${config.MAX_UPLOAD_MB} MB.`);
    }
    // The ticket counts toward the daily limit as soon as it's handed out.
    const uploadId = randomUUID();
    await withUser(db, userId, async (tx) => {
      await enforceDailyLimit(tx, 'uploads', config.MAX_UPLOADS_PER_DAY);
      await issueTicket(tx, { id: uploadId, userId, used: false });
    });
    const ticket = await staging.createUpload(userId, uploadId, maxBytes);
    const dto: UploadTicketDto = { uploadId, ...ticket };
    res.status(201).json(dto);
  });

  router.post('/uploads/:uploadId/complete', async (req, res) => {
    const userId = req.user?.id ?? '';
    if (!staging) throw new HttpError(404, 'not_found');
    const uploadId = idParam(req.params.uploadId);
    const body = parseBody(CompleteUploadBody, req.body);
    // Only the caller's own prefix is read: another user's upload id finds nothing.
    const buffer = await staging.readUpload(userId, uploadId);
    if (!buffer) throw new HttpError(404, 'not_found');
    // A ticket registers one file. Storage can't enforce that: a POST policy works until it
    // expires, so the same ticket could upload again.
    if (!(await withUser(db, userId, (tx) => useTicket(tx, uploadId)))) {
      await staging.discardUpload(userId, uploadId).catch(() => undefined);
      throw new HttpError(404, 'not_found');
    }
    const result = await register(userId, { buffer, name: body.filename }, body.documentId ?? null);
    await staging.discardUpload(userId, uploadId).catch(() => undefined);
    res.status(201).json(result);
  });

  router.get('/:id', async (req, res) => {
    const userId = req.user?.id ?? '';
    const id = idParam(req.params.id);
    const doc = await withUser(db, userId, (tx) => getDocument(tx, id));
    if (!doc) throw new HttpError(404, 'not_found');
    res.json(doc);
  });

  router.delete('/:id', async (req, res) => {
    const userId = req.user?.id ?? '';
    const id = idParam(req.params.id);
    const receipt = await withUser(db, userId, (tx) => deleteDocument(tx, id));
    if (!receipt) throw new HttpError(404, 'not_found');
    // Rows are gone; now the files. Any the store refuses are retried by the worker's sweep, so a
    // failure here must not turn a delete that already happened into an error. The worker is
    // started before answering: on Lambda nothing runs once the response is sent.
    const left = await sweepFiles(db, store, { userId }).catch(() => 1);
    if (left > 0) await kick('sweep');
    res.json(receipt);
  });

  router.get('/:id/versions/:versionId/file', async (req, res) => {
    const userId = req.user?.id ?? '';
    const id = idParam(req.params.id);
    const versionId = idParam(req.params.versionId);
    const version = await withUser(db, userId, (tx) => getVersion(tx, id, versionId));
    if (!version) throw new HttpError(404, 'not_found');
    // Checked before any header is sent: a missing file is a clear 404, not a dropped connection.
    const size = await store.size(userId, versionId);
    if (size === null) {
      throw new HttpError(
        404,
        'file_missing',
        'This file is missing from storage. Upload it again.',
      );
    }
    res.setHeader('Content-Length', String(size));
    const inline =
      version.mimeType.startsWith('application/pdf') || version.mimeType.startsWith('text/');
    res.setHeader('Content-Type', version.mimeType);
    res.setHeader(
      'Content-Disposition',
      contentDisposition(inline ? 'inline' : 'attachment', version.filename),
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    await pipeline(store.stream(userId, versionId), res);
  });

  router.post('/:id/versions/:versionId/retry', async (req, res) => {
    const userId = req.user?.id ?? '';
    const id = idParam(req.params.id);
    const versionId = idParam(req.params.versionId);
    await withUser(db, userId, async (tx) => {
      const version = await getVersion(tx, id, versionId);
      if (!version) throw new HttpError(404, 'not_found');
      // A ready version whose scanned pages went unread while the service was busy can be read
      // again; it keeps answering until the new run switches on.
      const readAgain =
        version.status === 'ready' && (version.parseReport?.busyPages?.length ?? 0) > 0;
      if (version.status !== 'failed' && !readAgain) {
        throw new HttpError(
          409,
          'not_failed',
          'Only a version that failed, or has pages left to read, can be retried.',
        );
      }
      await requeueVersion(tx, versionId);
    });
    void kick('upload');
    res.status(202).json({ ok: true });
  });

  return router;
}
