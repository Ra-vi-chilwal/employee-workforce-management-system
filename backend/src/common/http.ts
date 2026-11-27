import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { UnauthorizedError } from './errors';
import type { AuthUser } from './roles';

export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}
