import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { ApiRouter } from '../../common/apiRouter';
import { AppError } from '../../common/errors';
import { currentUser } from '../../common/http';
import { z } from '../../common/openapi';
import { Roles } from '../../common/roles';
import { PaginationQuery } from '../../common/validation';
import { env } from '../../config/env';
import { TEMPLATE_CSV } from './importFormat';
import * as svc from './imports.service';

fs.mkdirSync(env.UPLOAD_DIR, { recursive: true });

const ALLOWED_EXTENSIONS = ['.csv', '.xlsx'];

const upload = multer({
  storage: multer.diskStorage({
    destination: env.UPLOAD_DIR,
    filename: (_req, file, cb) => cb(null, svc.newStoredFileName(file.originalname)),
  }),
  limits: { fileSize: svc.MAX_UPLOAD_BYTES(), files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return cb(new AppError(415, 'UNSUPPORTED_FILE_TYPE', `Unsupported file type '${ext || 'none'}'. Upload a .csv or .xlsx file.`));
    }
    cb(null, true);
  },
}).single('file');

const JobParams = z.object({ id: z.string().uuid() });

const api = new ApiRouter('/imports', 'Bulk import');
const HR = [Roles.HR_ADMIN];

api.get('/template', { summary: 'Download the CSV template', roles: HR, produces: 'text/csv' }, async (_req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="employee_import_template.csv"');
  res.send(TEMPLATE_CSV);
});

api.post('/', {
  summary: 'Upload a CSV/XLSX file of employees; processed asynchronously',
  description: `Returns 202 with a QUEUED job. Max ${env.IMPORT_MAX_FILE_MB} MB; only .csv / .xlsx (415 otherwise, 413 when too large).`,
  roles: HR,
  upload: { middleware: upload, schema: z.object({ file: z.any().openapi({ type: 'string', format: 'binary' }) }) },
  status: 202, errors: [401, 403, 413, 415, 422],
}, async (req) => svc.createImportJob(req.file, currentUser(req).employeeId));

api.get('/', { summary: 'Import jobs, newest first', roles: HR, query: PaginationQuery },
  async (req) => svc.listImportJobs((req.query as any).page, (req.query as any).pageSize));

api.get('/:id', { summary: 'Job status and progress (poll this)', roles: HR, params: JobParams, errors: [401, 403, 404] },
  async (req) => svc.getImportJob(req.params.id));

api.get('/:id/rows', {
  summary: 'Failed / skipped rows with reasons', roles: HR, params: JobParams,
  query: PaginationQuery.extend({ outcome: z.enum(['FAILED', 'SKIPPED']).optional() }), errors: [401, 403, 404],
}, async (req) => {
  const q = req.query as any;
  return svc.listRowResults(req.params.id, q.page, q.pageSize, q.outcome);
});

api.get('/:id/failed-rows.csv', {
  summary: 'Download failed rows (original data + error_reason) as CSV',
  roles: HR, params: JobParams, query: z.object({ includeSkipped: z.enum(['true', 'false']).default('false') }),
  produces: 'text/csv', errors: [401, 403, 404],
}, async (req, res) => {
  const { fileName, content } = await svc.failedRowsCsv(req.params.id, (req.query as any).includeSkipped === 'true');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/"/g, '')}"`);
  res.send(content);
});

export const importsRouter = api.router;
