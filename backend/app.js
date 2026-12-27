import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { config } from './config/index.js';
import { requireCsrfHeader } from './middleware/auth.middleware.js';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { documentsRouter } from './modules/documents/documents.routes.js';
import { hrRouter } from './modules/hr/index.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { mySigningRouter } from './modules/signing/mySigning.routes.js';
import { publicSigningRouter, signingLinkRouter } from './modules/signing/signing.routes.js';
import { usersRouter } from './modules/users/users.routes.js';
import { zohoSignAuthRouter, zohoSignDocumentRouter, zohoSignWebhookRouter } from './modules/zoho-sign/zohoSign.routes.js';
import { logger } from './utils/logger.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy === 'false' ? false : /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          // pdf.js renders in a web worker loaded from a blob: or same-origin URL.
          workerSrc: ["'self'", 'blob:'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          connectSrc: ["'self'"],
          frameAncestors: ["'self'"],
          // The signing page shows the provider's signing screen in a frame; it may hand over to
          // other HTTPS pages (e.g. the Aadhaar eSign provider) inside that frame.
          // blob: is the template preview, a PDF the page has just received from this server.
          frameSrc: ["'self'", 'https:', 'blob:'],
          objectSrc: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  // Minimal request log (no bodies, no headers: they may contain personal data or secrets).
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api/')) {
        logger.info({ method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - started, user: req.user?.id }, 'request');
      }
    });
    next();
  });

  // Webhooks need the raw body for HMAC verification, so they are mounted before any body parser.
  app.use('/api/webhooks', zohoSignWebhookRouter);

  if (config.corsOrigins.length) {
    app.use('/api', (req, res, next) => {
      const origin = req.get('origin');
      if (origin && config.corsOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') return res.status(204).end();
      return next();
    });
  }

  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', requireCsrfHeader);

  app.get('/api/health', (_req, res) => res.json({ status: 'ok', environment: config.zohoSign.environment }));
  app.use('/api/auth', authRouter);
  app.use('/api/zoho-sign', zohoSignAuthRouter);
  app.use('/api/documents', zohoSignDocumentRouter);
  app.use('/api/documents', documentsRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/public/signing', publicSigningRouter);
  app.use('/api/documents', signingLinkRouter);
  app.use('/api/me/signing', mySigningRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/hr', hrRouter);
  app.use('/api', notFoundHandler);

  // Serve the built frontend (single-page app) when it exists.
  const indexHtml = path.join(config.frontendDist, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use(express.static(config.frontendDist, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(indexHtml);
    });
  }

  app.use(errorHandler);
  return app;
}
