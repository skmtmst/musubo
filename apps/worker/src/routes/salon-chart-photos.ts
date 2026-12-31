import { Hono } from 'hono';
import {
  deliverSalonChartPhotoContent,
  uploadSalonChartPhoto,
} from '../features/salon-charts/index.js';
import {
  denyReadOnly,
  requirePermission,
  requireRole,
} from '../middleware/role-guard.js';
import type { Env } from '../worker-env.js';

export const salonChartPhotos = new Hono<Env>();

salonChartPhotos.post(
  '/api/friends/:friendId/salon-chart-photos',
  requireRole('owner', 'admin', 'staff'),
  denyReadOnly(),
  requirePermission('/friends'),
  (c) => uploadSalonChartPhoto(c),
);

salonChartPhotos.get(
  '/api/salon-chart-photos/:photoId/content',
  requireRole('owner', 'admin', 'staff'),
  requirePermission('/friends'),
  (c) => deliverSalonChartPhotoContent(c),
);
