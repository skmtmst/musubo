import { Hono, type MiddlewareHandler } from 'hono';
import {
  archiveFriendSalonChart,
  createFriendSalonChart,
  getFriendSalonChartDetail,
  listFriendSalonCharts,
  putFriendSalonChartNote,
  updateFriendSalonChart,
} from '../features/salon-charts/index.js';
import { inputJsonBoundary } from '../lib/input-errors.js';
import {
  denyReadOnly,
  requirePermission,
  requireRole,
} from '../middleware/role-guard.js';
import type { Env } from '../worker-env.js';

export const salonCharts = new Hono<Env>();

const suppressGenericMutationAudit: MiddlewareHandler<Env> = async (c, next) => {
  c.set('auditRecorded', true);
  await next();
};

const chartBodyMaxBytes = 128 * 1024;

salonCharts.get(
  '/api/friends/:friendId/salon-charts',
  requireRole('owner', 'admin', 'staff'),
  requirePermission('/friends'),
  (c) => listFriendSalonCharts(c),
);

salonCharts.get(
  '/api/friends/:friendId/salon-charts/:chartId',
  requireRole('owner', 'admin', 'staff'),
  requirePermission('/friends'),
  (c) => getFriendSalonChartDetail(c),
);

salonCharts.put(
  '/api/friends/:friendId/salon-chart-note',
  suppressGenericMutationAudit,
  requireRole('owner', 'admin', 'staff'),
  denyReadOnly(),
  requirePermission('/friends'),
  inputJsonBoundary({}, { maxBytes: chartBodyMaxBytes }),
  (c) => putFriendSalonChartNote(c),
);

salonCharts.post(
  '/api/friends/:friendId/salon-charts',
  suppressGenericMutationAudit,
  requireRole('owner', 'admin', 'staff'),
  denyReadOnly(),
  requirePermission('/friends'),
  inputJsonBoundary({}, { maxBytes: chartBodyMaxBytes }),
  (c) => createFriendSalonChart(c),
);

salonCharts.put(
  '/api/friends/:friendId/salon-charts/:chartId',
  suppressGenericMutationAudit,
  requireRole('owner', 'admin', 'staff'),
  denyReadOnly(),
  requirePermission('/friends'),
  inputJsonBoundary({}, { maxBytes: chartBodyMaxBytes }),
  (c) => updateFriendSalonChart(c),
);

salonCharts.delete(
  '/api/friends/:friendId/salon-charts/:chartId',
  suppressGenericMutationAudit,
  requireRole('owner', 'admin', 'staff'),
  denyReadOnly(),
  requirePermission('/friends'),
  (c) => archiveFriendSalonChart(c),
);
