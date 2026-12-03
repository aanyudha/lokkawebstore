import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '../../db/client.js';
import { FormError, formatIdr, type Form } from '../catalog/validation.js';
import {
  balanceDue,
  createPreOrders,
  itemRows,
  methods,
  preOrderNumber,
  preOrdersPath,
  statusLabels,
  statuses,
} from '../pre-orders/service.js';
import { adminJakartaTime, renderAdminError } from './presentation.js';
import type { AdminPage } from './shipment-actions.js';

const body = (request: FastifyRequest) => (request.body ?? {}) as Form;
type OrderRoute = { Params: { poNumber: string } };
type Query = { Querystring: Record<string, unknown> };

export async function registerPreOrderAdmin(
  app: FastifyInstance,
  db: Database['db'],
  page: AdminPage,
) {
  const po = createPreOrders(db);
  const shared = {
    url: preOrdersPath,
    balanceDue,
    formatIdr,
    localTime: adminJakartaTime,
    statusLabels,
    statuses,
    methods,
  };
  const fail = (r: FastifyRequest, reply: FastifyReply, error: unknown) => {
    if (!(error instanceof FormError)) throw error;
    return renderAdminError(
      reply,
      422,
      error.message,
      r.internalAdmin,
      r.cookies.lokka_admin_csrf,
    );
  };

  await app.register(async (secure) => {
    secure.addHook('onSend', async (_request, reply) => {
      reply.header(
        'Cache-Control',
        'private, no-store, no-cache, must-revalidate',
      );
      reply.header('Referrer-Policy', 'strict-origin');
    });
    secure.get<Query>('/pre-orders', async (r, reply) => {
      try {
        return page(r, reply, 'pre-orders', {
          ...shared,
          ...(await po.list(r.query)),
        });
      } catch (error) {
        return fail(r, reply, error);
      }
    });

    async function renderCreate(
      r: FastifyRequest,
      reply: FastifyReply,
      query: Record<string, unknown>,
      values: Form = {},
      error?: string,
    ) {
      let items;
      try {
        items = itemRows(values);
      } catch (failure) {
        if (!(failure instanceof FormError)) throw failure;
        items = itemRows({});
      }
      let options: Awaited<ReturnType<typeof po.customerOptions>>;
      try {
        options = await po.customerOptions(query);
      } catch (failure) {
        if (!(failure instanceof FormError)) throw failure;
        options = [];
        error ??= failure.message;
        reply.code(422);
      }
      return page(r, reply, 'pre-order-new', {
        ...shared,
        options,
        values,
        items,
        error,
        query,
      });
    }
    secure.get<Query>('/pre-orders/new', (r, reply) =>
      renderCreate(r, reply, r.query),
    );
    secure.post('/pre-orders', async (r, reply) => {
      const values = body(r);
      try {
        const order = await po.create(values, r.internalAdmin!.id);
        return reply.redirect(`${preOrdersPath}/${order.poNumber}`, 303);
      } catch (error) {
        if (!(error instanceof FormError)) throw error;
        return renderCreate(
          r,
          reply.code(422),
          { customerId: values.customerId },
          values,
          error.message,
        );
      }
    });

    async function renderDetail(
      r: FastifyRequest,
      reply: FastifyReply,
      number: string,
      error?: string,
    ) {
      const data = preOrderNumber.test(number) ? await po.detail(number) : null;
      if (!data) return reply.callNotFound();
      return page(r, reply, 'pre-order-detail', {
        ...shared,
        ...data,
        error,
        requestId: randomUUID(),
        paidAt: new Date().toISOString().slice(0, 16),
      });
    }
    secure.get<OrderRoute>('/pre-orders/:poNumber', (r, reply) =>
      renderDetail(r, reply, r.params.poNumber),
    );

    const actions = {
      open: (number, _form, staff) => po.transition(number, 'open', staff),
      produce: (number, _form, staff) =>
        po.transition(number, 'produce', staff),
      complete: (number, _form, staff) =>
        po.transition(number, 'complete', staff),
      cancel: (number, _form, staff) => po.transition(number, 'cancel', staff),
      deposit: (number, form, staff) =>
        po.payment(number, 'DEPOSIT', form, staff),
      'final-payment': (number, form, staff) =>
        po.payment(number, 'FINAL', form, staff),
      'issue-invoice': (number, form, staff) =>
        po.issueInvoice(number, form, staff),
    } satisfies Record<
      string,
      (number: string, form: Form, staff: string) => Promise<unknown>
    >;
    for (const [action, perform] of Object.entries(actions)) {
      secure.post<OrderRoute>(
        `/pre-orders/:poNumber/${action}`,
        async (r, reply) => {
          const number = r.params.poNumber;
          if (!preOrderNumber.test(number)) return reply.callNotFound();
          try {
            await perform(number, body(r), r.internalAdmin!.id);
            return reply.redirect(`${preOrdersPath}/${number}`, 303);
          } catch (error) {
            if (!(error instanceof FormError)) throw error;
            return renderDetail(r, reply.code(422), number, error.message);
          }
        },
      );
    }
    secure.post<{ Params: { poNumber: string; itemId: string } }>(
      '/pre-orders/:poNumber/items/:itemId/cost',
      async (r, reply) => {
        const { poNumber: number, itemId } = r.params;
        if (!preOrderNumber.test(number)) return reply.callNotFound();
        try {
          await po.saveCost(number, itemId, body(r), r.internalAdmin!.id);
          return reply.redirect(`${preOrdersPath}/${number}`, 303);
        } catch (error) {
          if (!(error instanceof FormError)) throw error;
          return renderDetail(r, reply.code(422), number, error.message);
        }
      },
    );
    secure.get<OrderRoute & Query>(
      '/pre-orders/:poNumber/deposit-receipt',
      async (r, reply) => {
        const number = r.params.poNumber;
        const data = preOrderNumber.test(number)
          ? await po.detail(number)
          : null;
        const receipt = data?.payments.find(
          ({ payment }) =>
            payment.kind === 'DEPOSIT' && payment.id === r.query.payment,
        );
        if (!data || !receipt) return reply.callNotFound();
        return page(r, reply, 'pre-order-document', {
          ...shared,
          order: data.order,
          receipt,
          invoice: null,
          documentTitle: 'DP receipt / Nota DP',
        });
      },
    );
    secure.get<OrderRoute>(
      '/pre-orders/:poNumber/invoice',
      async (r, reply) => {
        const number = r.params.poNumber;
        const data = preOrderNumber.test(number)
          ? await po.detail(number)
          : null;
        if (!data?.invoice) return reply.callNotFound();
        return page(r, reply, 'pre-order-document', {
          ...shared,
          order: data.order,
          invoice: data.invoice,
          items: data.items,
          receipt: null,
          documentTitle: 'Final invoice',
        });
      },
    );
  });
}
