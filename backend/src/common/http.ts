import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { UnauthorizedError } from './errors';
import type { AuthUser } from './roles';

/** Wraps an async route handler so rejected promises reach the central error handler. */
export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

/** Returns the authenticated user or throws (for handlers behind `authenticate`). */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}
