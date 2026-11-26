import { Router } from 'express';
import { asyncHandler, currentUser } from '../../common/http';
import { registry, errorResponses } from '../../common/openapi';
import { authenticate } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { LoginRequestSchema, LoginResponseSchema, MeSchema } from './auth.schemas';
import * as authService from './auth.service';

export const authRouter = Router();

registry.registerPath({
  method: 'post',
  path: '/auth/login',
  tags: ['Auth'],
  summary: 'Log in with email and password, returns a JWT',
  request: { body: { content: { 'application/json': { schema: LoginRequestSchema } } } },
  responses: {
    200: { description: 'Logged in', content: { 'application/json': { schema: LoginResponseSchema } } },
    ...errorResponses(401, 422),
  },
});
authRouter.post(
  '/login',
  validate({ body: LoginRequestSchema }),
  asyncHandler(async (req, res) => {
    res.json(await authService.login(req.body));
  }),
);

registry.registerPath({
  method: 'get',
  path: '/auth/me',
  tags: ['Auth'],
  summary: 'Current user and linked employee',
  security: [{ bearerAuth: [] }],
  responses: {
    200: { description: 'Current user', content: { 'application/json': { schema: MeSchema } } },
    ...errorResponses(401),
  },
});
authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    res.json(await authService.getMe(currentUser(req).userId));
  }),
);
