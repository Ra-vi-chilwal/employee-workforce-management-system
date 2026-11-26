import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { logger } from './common/logger';
import { generateOpenApiDocument } from './common/openapi';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { authRouter } from './modules/auth/auth.routes';
import { departmentsRouter } from './modules/departments/departments.routes';
import { assignmentsRouter, positionsRouter } from './modules/positions/positions.routes';
import { employeesRouter } from './modules/employees/employees.routes';
import { hierarchyRouter, orgRouter } from './modules/hierarchy/hierarchy.routes';
import { leaveRouter } from './modules/leave/leave.routes';
import { workflowsRouter } from './modules/workflows/workflows.routes';
import { importsRouter } from './modules/imports/imports.routes';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false })); // CSP off so Swagger UI's inline assets load
  app.use(cors({ origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(','), exposedHeaders: ['Content-Disposition'] }));
  app.use(express.json({ limit: '1mb' }));
  if (env.NODE_ENV !== 'test') app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/api/health' } }));

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  // Every router authenticates its own endpoints (see ApiRouter); only /auth/login is public.
  app.use('/api/auth', authRouter);
  app.use('/api/departments', departmentsRouter);
  app.use('/api/positions', positionsRouter);
  app.use('/api/assignments', assignmentsRouter);
  app.use('/api/employees', employeesRouter);
  app.use('/api/employees', hierarchyRouter);
  app.use('/api/org', orgRouter);
  app.use('/api/leave', leaveRouter);
  app.use('/api/workflows', workflowsRouter);
  app.use('/api/imports', importsRouter);

  const openApiDoc = generateOpenApiDocument();
  app.get('/api/openapi.json', (_req, res) => res.json(openApiDoc));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiDoc, { swaggerOptions: { persistAuthorization: true } }));

  app.use('/api', notFoundHandler);
  app.use(errorHandler);
  return app;
}
