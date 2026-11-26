import { OpenAPIRegistry, OpenApiGeneratorV3, extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

extendZodWithOpenApi(z);

/**
 * Single registry: every module registers its routes + zod schemas here, so the Swagger
 * document is generated from the same schemas that validate requests.
 */
export const registry = new OpenAPIRegistry();

export const bearerAuth = registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
});

export const ErrorResponseSchema = registry.register(
  'ErrorResponse',
  z.object({
    error: z.object({
      code: z.string().openapi({ example: 'VALIDATION_ERROR' }),
      message: z.string(),
      details: z.any().optional(),
    }),
  }),
);

/** Standard error responses to attach to a route definition. */
export function errorResponses(...statuses: number[]) {
  const descriptions: Record<number, string> = {
    400: 'Bad request',
    401: 'Not authenticated',
    403: 'Not allowed for this role / record',
    404: 'Not found',
    409: 'Conflict (concurrent change or duplicate)',
    422: 'Validation or business-rule error',
  };
  return Object.fromEntries(
    statuses.map((s) => [
      s,
      { description: descriptions[s] ?? 'Error', content: { 'application/json': { schema: ErrorResponseSchema } } },
    ]),
  );
}

export function generateOpenApiDocument() {
  const generator = new OpenApiGeneratorV3(registry.definitions);
  return generator.generateDocument({
    openapi: '3.0.3',
    info: {
      title: 'Enterprise Workforce Management API',
      version: '1.0.0',
      description: 'All endpoints except /auth/login require a Bearer JWT. Role and data-level checks are enforced server-side.',
    },
    servers: [{ url: '/api' }],
  });
}

export { z };
