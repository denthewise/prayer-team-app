import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { csrfProtection, sessionMiddleware } from './auth.js';
import type { Deps } from './deps.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { requestRoutes } from './routes/requests.js';
import { reviewRoutes } from './routes/review.js';
import { CSS, layout } from './views.js';

export function createApp(deps: Deps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  if (deps.config.trustProxy > 0) app.set('trust proxy', deps.config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'none'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: deps.config.baseUrl.startsWith('https://') ? [] : null,
        },
      },
      // The app is only ever used over HTTPS in production.
      strictTransportSecurity: deps.config.baseUrl.startsWith('https://'),
    }),
  );
  // Prayer requests must never be cached by browsers or proxies.
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/static/style.css', (_req, res) => {
    res.type('text/css').setHeader('Cache-Control', 'public, max-age=3600');
    res.send(CSS);
  });

  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(sessionMiddleware(deps));
  app.use(csrfProtection(deps));

  app.use(authRoutes(deps));
  app.use(requestRoutes(deps));
  app.use(reviewRoutes(deps));
  app.use(adminRoutes(deps));

  app.use((req, res) => {
    res.status(404).send(layout({ title: 'Not found', ctx: req.ctx, demo: deps.config.demo, body: '<h1>Not found</h1>' }));
  });

  const onError: ErrorRequestHandler = (err, req, res, _next) => {
    // Log the error type only: messages could contain request content.
    const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : '';
    console.error('Unhandled error:', err instanceof Error ? err.name : 'unknown', code);
    res.status(500).send(layout({ title: 'Error', ctx: req.ctx, demo: deps.config.demo, body: '<h1>Something went wrong</h1><p>Please try again.</p>' }));
  };
  app.use(onError);
  return app;
}
