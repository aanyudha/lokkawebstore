import type { FastifyInstance } from 'fastify';
import type { Database } from '../../db/client.js';
import { FormError, formatIdr, id } from '../catalog/validation.js';
import {
  adminCustomersPath,
  createBackOfficeCustomers,
  customerFilters,
} from '../customer/back-office.js';
import {
  adminOrdersPath,
  orderLabels,
  paymentLabels,
  shipmentLabels,
} from '../orders/back-office.js';
import { adminJakartaTime, renderAdminError } from './presentation.js';
import type { AdminPage } from './shipment-actions.js';
import {
  balanceDue,
  createPreOrders,
  preOrdersPath,
  statusLabels as poStatusLabels,
} from '../pre-orders/service.js';

export async function registerCustomerAdmin(
  app: FastifyInstance,
  db: Database['db'],
  page: AdminPage,
) {
  const read = createBackOfficeCustomers(db);
  const preOrders = createPreOrders(db);
  const shared = {
    url: adminCustomersPath,
    formatIdr,
    localTime: adminJakartaTime,
    customerStatus: { ACTIVE: 'Active', DISABLED: 'Disabled' },
  };
  await app.register(async (secure) => {
    secure.addHook('onSend', async (_request, reply) => {
      reply.header(
        'Cache-Control',
        'private, no-store, no-cache, must-revalidate',
      );
      reply.header('Referrer-Policy', 'strict-origin');
    });

    secure.get<{ Querystring: Record<string, unknown> }>(
      '/customers',
      async (request, reply) => {
        try {
          return page(request, reply, 'customers', {
            ...shared,
            ...(await read.list(request.query)),
            filters: customerFilters,
            error: null,
          });
        } catch (error) {
          if (!(error instanceof FormError)) throw error;
          return page(request, reply.code(422), 'customers', {
            ...shared,
            rows: [],
            filter: 'all',
            listing: null,
            filters: customerFilters,
            error: error.message,
          });
        }
      },
    );
    secure.get<{
      Params: { customerId: string };
      Querystring: Record<string, unknown>;
    }>('/customers/:customerId', async (request, reply) => {
      let customerId: string;
      try {
        customerId = id(request.params.customerId, 'customer');
      } catch (error) {
        if (!(error instanceof FormError)) throw error;
        return reply.callNotFound();
      }
      try {
        const detail = await read.detail(customerId, request.query);
        if (!detail) return reply.callNotFound();
        return page(request, reply, 'customer-detail', {
          ...shared,
          ...detail,
          adminOrdersPath,
          orderLabels,
          paymentLabels,
          shipmentLabels,
          preOrdersPath,
          balanceDue,
          poStatusLabels,
          preOrders: await preOrders.recentForCustomer(customerId),
        });
      } catch (error) {
        if (!(error instanceof FormError)) throw error;
        return renderAdminError(
          reply,
          422,
          error.message,
          request.internalAdmin,
          request.cookies.lokka_admin_csrf,
        );
      }
    });
  });
}
