import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { MulterError } from 'multer';
import { AppError } from '../common/errors';
import { logger } from '../common/logger';

/** Maps PostgreSQL constraint violations to HTTP errors, so a race the DB caught is still a clean 409. */
function fromPgError(err: any): AppError | null {
  if (!err || typeof err.code !== 'string' || err.code.length !== 5) return null;
  switch (err.code) {
    case '23505': // unique_violation
      return new AppError(409, 'DUPLICATE', 'A record with the same unique value already exists', { constraint: err.constraint });
    case '23P01': // exclusion_violation
      return new AppError(409, 'CONFLICT', 'The change conflicts with an existing record', { constraint: err.constraint });
    case '23503': // foreign_key_violation
      return new AppError(422, 'INVALID_REFERENCE', 'A referenced record does not exist', { constraint: err.constraint });
    case '23514': // check_violation
      return new AppError(422, 'CONSTRAINT_VIOLATION', 'The change violates a data rule', { constraint: err.constraint });
    case '40001': // serialization_failure
    case '40P01': // deadlock_detected
      return new AppError(409, 'CONCURRENT_UPDATE', 'The record was changed concurrently, please retry');
    case '22P02': // invalid_text_representation
      return new AppError(400, 'BAD_REQUEST', 'Malformed identifier or value');
    default:
      return null;
  }
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ error: { code: 'ROUTE_NOT_FOUND', message: `No route for ${req.method} ${req.path}` } });
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  let appErr: AppError | null = null;

  if (err instanceof AppError) appErr = err;
  else if (err instanceof ZodError)
    appErr = new AppError(422, 'VALIDATION_ERROR', 'Validation failed', err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  else if (err instanceof MulterError)
    appErr = new AppError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, 'UPLOAD_ERROR', err.code === 'LIMIT_FILE_SIZE' ? 'File is too large' : err.message);
  else if (err?.type === 'entity.parse.failed') appErr = new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  else appErr = fromPgError(err);

  if (!appErr) {
    logger.error({ err, path: req.path }, 'Unhandled error');
    appErr = new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  }

  const body: Record<string, unknown> = { code: appErr.code, message: appErr.message };
  if (appErr.details !== undefined) body.details = appErr.details;
  res.status(appErr.status).json({ error: body });
};
