import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { AnyZodObject, ZodTypeAny } from 'zod';
import { asyncHandler } from './http';
import { errorResponses, registry } from './openapi';
import type { Role } from './roles';
import { authenticate, requireRole } from '../middleware/auth';
import { validate } from '../middleware/validate';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface RouteOptions {
  summary: string;
  description?: string;
  /** Roles allowed past the coarse gate. Omit => any authenticated user. Data-level checks live in services. */
  roles?: Role[];
  public?: boolean;
  /** Extra middleware run after auth and before schema validation. */
  before?: RequestHandler[];
  params?: AnyZodObject;
  query?: AnyZodObject;
  body?: ZodTypeAny;
  /** For multipart uploads: middleware (e.g. multer) + the documented form schema. */
  upload?: { middleware: RequestHandler; schema: ZodTypeAny };
  response?: ZodTypeAny;
  /** Non-JSON response content type (e.g. text/csv downloads). */
  produces?: string;
  status?: number;
  errors?: number[];
}

type Handler = (req: Request, res: Response) => Promise<unknown>;

/**
 * Thin wrapper over express.Router that, from ONE declaration per endpoint:
 *  - applies authentication (unless public) and the role gate,
 *  - validates params/query/body with zod,
 *  - registers the endpoint in the OpenAPI document,
 *  - serialises the handler's return value as JSON (or 204 when it returns undefined).
 * Having security applied here means an endpoint cannot "forget" to authenticate.
 */
export class ApiRouter {
  readonly router = Router();

  constructor(private readonly basePath: string, private readonly tag: string) {}

  get(path: string, opts: RouteOptions, handler: Handler) { return this.add('get', path, opts, handler); }
  post(path: string, opts: RouteOptions, handler: Handler) { return this.add('post', path, opts, handler); }
  put(path: string, opts: RouteOptions, handler: Handler) { return this.add('put', path, opts, handler); }
  patch(path: string, opts: RouteOptions, handler: Handler) { return this.add('patch', path, opts, handler); }
  delete(path: string, opts: RouteOptions, handler: Handler) { return this.add('delete', path, opts, handler); }

  private add(method: Method, path: string, opts: RouteOptions, handler: Handler) {
    const middleware: RequestHandler[] = [];
    if (!opts.public) middleware.push(authenticate);
    if (opts.roles) middleware.push(requireRole(...opts.roles));
    if (opts.upload) middleware.push(opts.upload.middleware);
    if (opts.before) middleware.push(...opts.before);
    if (opts.params || opts.query || opts.body) {
      middleware.push(validate({ params: opts.params, query: opts.query, body: opts.body }));
    }

    const status = opts.status ?? (method === 'post' ? 201 : 200);
    this.router[method](
      path,
      ...middleware,
      asyncHandler(async (req, res) => {
        const result = await handler(req, res);
        if (res.headersSent) return;
        if (result === undefined) res.status(204).end();
        else res.status(status).json(result);
      }),
    );

    this.document(method, path, opts, status);
    return this;
  }

  private document(method: Method, path: string, opts: RouteOptions, status: number) {
    const fullPath = `${this.basePath}${path}`.replace(/:(\w+)/g, '{$1}').replace(/(.)\/$/, '$1');
    const roleNote = opts.public ? 'Public.' : `Roles: ${opts.roles ? opts.roles.join(', ') : 'any authenticated user'}.`;
    const errors = opts.errors ?? (opts.public ? [422] : [401, 403, 422]);

    const content = opts.produces
      ? { [opts.produces]: { schema: { type: 'string' as const } } }
      : opts.response
        ? { 'application/json': { schema: opts.response } }
        : undefined;

    registry.registerPath({
      method,
      path: fullPath,
      tags: [this.tag],
      summary: opts.summary,
      description: [opts.description, roleNote].filter(Boolean).join('\n\n'),
      security: opts.public ? [] : [{ bearerAuth: [] }],
      request: {
        params: opts.params,
        query: opts.query,
        body: opts.upload
          ? { content: { 'multipart/form-data': { schema: opts.upload.schema } } }
          : opts.body
            ? { content: { 'application/json': { schema: opts.body } } }
            : undefined,
      },
      responses: {
        [status]: { description: 'Success', content },
        ...errorResponses(...errors),
      },
    });
  }
}
