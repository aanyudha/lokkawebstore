import Fastify, { LogController } from 'fastify';
import helmet from '@fastify/helmet';
import sensible from '@fastify/sensible';
import formbody from '@fastify/formbody';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import view from '@fastify/view';
import ejs from 'ejs';
import { join, resolve } from 'node:path';
import type { AppEnv } from './config/env.js';
import { createDatabase } from './db/client.js';
import { registerRoutes } from './routes/index.js';
import multipart from '@fastify/multipart';
import { createCatalog } from './modules/catalog/service.js';
import { LocalCatalogImageStorage } from './modules/catalog/storage.js';
import { registerCatalog } from './modules/catalog/routes.js';
import { registerAdmin } from './modules/admin/routes.js';
import { renderAdminError } from './modules/admin/presentation.js';
import { registerCustomer } from './modules/customer/routes.js';
import { createEmailProvider } from './modules/email/providers.js';
import { EmailService, type EmailProvider } from './modules/email/service.js';
import { registerCart } from './modules/cart/routes.js';
import { DokuProvider } from './modules/payments/doku-provider.js';
import { LocalPaymentProvider } from './modules/payments/local-provider.js';
import { registerPaymentNotifications } from './modules/payments/routes.js';
import { createPaymentService } from './modules/payments/service.js';
import { registerStorefrontNavigation } from './modules/storefront/navigation.js';
import { registerPos } from './modules/pos/routes.js';
import { renderPosError } from './modules/pos/presentation.js';
import { getAssets, resetAssets } from './config/assets.js';
import { orderedLocales } from './i18n/index.js';
import { t } from './i18n/translator.js';
import type { Database } from './db/client.js';
import { createOriginValidator } from './security/origin.js';
import { createHomepageHero } from './modules/storefront/hero.js';
import type { ImageSize } from './modules/catalog/storage.js';
import { createStorefrontEvents } from './modules/storefront/events.js';
import { createEventMedia } from './modules/storefront/event-media.js';
import { registerStorefrontEvents } from './modules/storefront/event-public.js';
import {
  createDeepLContentTranslationGenerator,
  type ContentTranslationGenerator,
} from './modules/catalog/content-translation-generator.js';
export async function buildApp(
  env: AppEnv,
  options: {
    database?: {
      check: () => Promise<void>;
      close: () => Promise<void>;
      db?: Database['db'];
    };
    logger?: boolean;
    paymentFetch?: typeof fetch;
    shippingFetch?: typeof fetch;
    emailProvider?: EmailProvider;
    contentTranslationGenerator?: ContentTranslationGenerator;
  } = {},
) {
  const app = Fastify({
    routerOptions: { maxParamLength: 200 },
    bodyLimit: 64 * 1024,
    // In tests a browser page is still open while the app closes, and Node's
    // server.close() can then wait forever on a single lingering keep-alive
    // socket (the connection pool itself closes in milliseconds). Test runs
    // must not block on client sockets; production keeps the graceful drain.
    forceCloseConnections: env.nodeEnv === 'test',
    trustProxy: env.trustProxy ? ['127.0.0.1', '::1'] : false,
    logController: new LogController({ disableRequestLogging: true }),
    logger:
      options.logger === false
        ? false
        : {
            level: env.logLevel,
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers.signature',
              'res.headers["set-cookie"]',
            ],
            serializers: {
              err: () => ({
                type: 'Error',
                message: 'Internal error',
                stack: '',
              }),
            },
          },
  });
  const database = options.database ?? createDatabase(env.databaseUrl);
  app.addHook('onClose', async () => {
    await database.close();
  });
  try {
    const publicUrl = new URL(env.appUrl);
    const trustworthyPublicContext =
      publicUrl.protocol === 'https:' ||
      ['localhost', '127.0.0.1', '[::1]'].includes(publicUrl.hostname);
    await app.register(helmet, {
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      // Chromium cannot apply COOP to plain-HTTP LAN development and logs an
      // error on every page. Retain it for production and trustworthy contexts.
      crossOriginOpenerPolicy:
        env.nodeEnv === 'production' || trustworthyPublicContext
          ? { policy: 'same-origin' }
          : false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: env.nodeEnv === 'production' ? [] : null,
        },
      },
      hsts: env.nodeEnv === 'production',
    });
    await app.register(sensible);
    await app.register(formbody);
    await app.register(cookie);
    await app.register(multipart, {
      limits: {
        fileSize: 10 * 1024 * 1024,
        files: 5,
        fields: 4,
        parts: 9,
        fieldSize: 2048,
      },
    });
    await app.register(rateLimit, {
      global: false,
      max: 60,
      timeWindow: '1 minute',
    });
    // ─── Static asset serving with proper cache strategy ────
    // Content-hashed assets get immutable cache; unversioned get no-store.
    await app.register(fastifyStatic, {
      root: resolve('public/build'),
      prefix: '/build/',
      dotfiles: 'deny',
      index: false,
      maxAge: env.nodeEnv === 'production' ? 31536000 : 0,
      immutable: env.nodeEnv === 'production',
      setHeaders: (reply: import('fastify').FastifyReply) => {
        if (env.nodeEnv !== 'production') {
          // Development: prevent ALL browser caching of built assets
          reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
          reply.header('Pragma', 'no-cache');
        }
      },
    });
    await app.register(view, {
      engine: { ejs },
      root: resolve('views'),
      layout: 'layouts/base.ejs',
      defaultContext: {
        admin: false,
        categories: [],
        description: 'LOKKA — Contemporary Indonesian fashion.',
        canonical: env.appUrl,
        ogImage: undefined,
        jsonLd: undefined,
        locale: 'en',
        locales: orderedLocales,
        htmlLang: 'en',
        alternateLinks: '',
        customer: null,
        customerCsrf: '',
        cartCount: '0',
        noindex: false,
        languagePaths: undefined,
        t: (key: string) => key,
        assets: getAssets(),
      },
    });
    // A separate renderer leaves the public global layout/context untouched.
    await app.register(view, {
      engine: { ejs },
      root: resolve('views'),
      propertyName: 'adminView',
    });
    // A separate renderer for POS layout isolation.
    await app.register(view, {
      engine: { ejs },
      root: resolve('views'),
      propertyName: 'posView',
    });
    const validOrigin = createOriginValidator(env);
    // One policy covers every mutation, including login/register/logout, before
    // body processing or domain writes. Existing session/CSRF hooks stay intact.
    app.addHook('onRequest', async (request, reply) => {
      if (
        ['GET', 'HEAD'].includes(request.method) ||
        validOrigin(request.headers.origin)
      )
        return;
      const path = request.url.split('?')[0]!;
      if (path === '/admin' || path.startsWith('/admin/'))
        return renderAdminError(reply, 403, 'Invalid origin.');
      if (path === '/pos' || path.startsWith('/pos/'))
        return reply.code(403).send({ error: 'Invalid origin' });
      return reply.code(403).send('Invalid origin.');
    });
    // ─── Official logo route (original PNG, not for web delivery) ───
    app.get('/images/lokka_logo.png', async (_request, reply) =>
      reply
        .header('Cache-Control', 'public, max-age=86400')
        .sendFile('lokka_logo.png', resolve('public/images')),
    );
    // ─── Optimized brand logo ───
    app.get('/images/brand/lokka-logo.webp', async (_request, reply) =>
      reply
        .header(
          'Cache-Control',
          env.nodeEnv === 'production'
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=3600',
        )
        .sendFile('lokka-logo.webp', resolve('public/images/brand')),
    );
    app.get('/favicon.png', async (_request, reply) =>
      reply
        .header('Cache-Control', 'public, max-age=86400')
        .sendFile('favicon.png', resolve('public/favicon')),
    );
    // ─── HTML cache headers ───
    app.addHook('onSend', async (_request, reply) => {
      const contentType = reply.getHeader('content-type');
      if (contentType && String(contentType).includes('text/html')) {
        if (env.nodeEnv !== 'production') {
          reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
        }
      }
    });
    app.setNotFoundHandler(async (request, reply) => {
      reply.code(404);
      if (
        request.url.split('?')[0] === '/admin' ||
        request.url.startsWith('/admin/')
      )
        return renderAdminError(
          reply,
          404,
          'The requested admin page could not be found.',
          request.internalAdmin,
          request.cookies.lokka_admin_csrf,
        );
      if (
        request.url.split('?')[0] === '/pos' ||
        request.url.startsWith('/pos/')
      )
        return renderPosError(
          reply,
          404,
          'The requested POS page could not be found.',
          request.posPrincipal,
          request.cookies.lokka_pos_csrf,
        );
      if (request.url.startsWith('/api/')) return { error: 'Not found' };
      const locale = request.url.startsWith('/id') ? 'id' : 'en';
      return reply.viewAsync('errors/error.ejs', {
        title: t(locale, 'error.notFound'),
        status: 404,
        message: t(locale, 'error.notFoundMessage'),
        locale,
        locales: orderedLocales,
        htmlLang: locale === 'id' ? 'id-ID' : 'en',
        t: (key: string) => t(locale, key),
      });
    });
    app.setErrorHandler(async (error, request, reply) => {
      const code =
        error instanceof Error && 'statusCode' in error
          ? error.statusCode
          : undefined;
      const status =
        typeof code === 'number' && code >= 400 && code < 500 ? code : 500;
      app.log.error({ requestId: request.id, status }, 'Request failed');
      const locale = request.url.startsWith('/id') ? 'id' : 'en';
      const message =
        status === 500
          ? t(locale, 'error.serverError')
          : status === 429
            ? t(locale, 'error.tooManyRequests')
            : t(locale, 'error.requestError');
      reply.code(status);
      if (
        request.url.split('?')[0] === '/admin' ||
        request.url.startsWith('/admin/')
      )
        return renderAdminError(
          reply,
          status,
          message,
          request.internalAdmin,
          request.cookies.lokka_admin_csrf,
        );
      if (
        request.url.split('?')[0] === '/pos' ||
        request.url.startsWith('/pos/')
      )
        return renderPosError(
          reply,
          status,
          message,
          request.posPrincipal,
          request.cookies.lokka_pos_csrf,
        );
      if (
        request.url.startsWith('/api/') ||
        request.url === '/ready' ||
        request.url === '/health'
      )
        return { error: message };
      return reply.viewAsync('errors/error.ejs', {
        title: t(locale, 'error.notFound'),
        status,
        message,
        locale,
        locales: orderedLocales,
        htmlLang: locale === 'id' ? 'id-ID' : 'en',
        t: (key: string) => t(locale, key),
      });
    });
    const storage = new LocalCatalogImageStorage(env.catalogStorageRoot);
    const catalog = database.db
      ? createCatalog(database.db, storage)
      : undefined;
    const events = database.db
      ? createStorefrontEvents(
          database.db,
          createEventMedia(join(storage.root, 'events'), () =>
            app.log.warn('Event media cleanup failed.'),
          ),
        )
      : undefined;
    if (events) registerStorefrontEvents(app, events, env);
    // Reset asset cache after build
    resetAssets();
    const provider = env.doku
      ? new DokuProvider(env.doku, options.paymentFetch)
      : env.paymentMode === 'local'
        ? new LocalPaymentProvider(env.nodeEnv)
        : undefined;
    const payments =
      database.db && provider
        ? createPaymentService(database.db, provider)
        : undefined;
    if (env.doku && payments) await registerPaymentNotifications(app, payments);
    if (database.db) {
      const emailProvider =
        options.emailProvider ??
        createEmailProvider(
          env.email,
          env.nodeEnv,
          (level, fields, message) => {
            app.log[level](fields, message);
          },
        );
      await registerCustomer(
        app,
        database.db,
        env,
        new EmailService(emailProvider),
      );
    }
    if (database.db)
      await registerCart(
        app,
        database.db,
        env,
        payments,
        options.shippingFetch,
      );
    if (catalog) registerStorefrontNavigation(app, catalog);
    const hero = database.db
      ? createHomepageHero(database.db, storage, () =>
          app.log.warn(
            'Previous homepage media cleanup failed; live reference preserved.',
          ),
        )
      : undefined;
    await registerRoutes(app, database, catalog, env, hero);
    if (hero)
      app.get('/media/homepage/:key/:size', async (request, reply) => {
        const { key, size } = request.params as { key: string; size: string };
        if (
          !/^[a-f0-9-]{36}$/.test(key) ||
          !/^(thumb|card|detail)\.webp$/.test(size)
        )
          return reply.callNotFound();
        const image = await hero.get();
        if (!image || image.storageKey !== key) return reply.callNotFound();
        return reply
          .type('image/webp')
          .header('Cache-Control', 'public, max-age=300')
          .send(
            await storage.read(key, size.replace('.webp', '') as ImageSize),
          );
      });
    if (catalog && database.db) {
      await registerCatalog(app, catalog, storage, env);
      await registerAdmin(
        app,
        database.db,
        catalog,
        env,
        storage,
        hero!,
        events!,
        options.contentTranslationGenerator ??
          (env.deepLApiKey
            ? createDeepLContentTranslationGenerator(env.deepLApiKey)
            : undefined),
      );
      await registerPos(app, database.db, env, storage);
    }
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
