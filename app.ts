import 'dotenv/config';
import createError from 'http-errors';
import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import cookieParser from 'cookie-parser';
import logger from 'morgan';

import instaOauthRouter from './routes/instaOauth.route';
import userRouter from './routes/user.route'
import mediaRouter from './routes/media.route'
import automationRouter from './routes/automation.route'
import indexRouter from './routes/index';
import metaEventsRouter from './routes/metaEvents.route'
import testRoutes from './routes/test.routes'
import billingRouter from './routes/billing.route'
import adminRouter from './routes/admin.route'
import postRouter from './routes/post.route'
import wellKnownRouter from './routes/well-known.route'
import oauthRouter from './routes/oauth.route'
import mcpRouter from './routes/mcp.route'
import openCors, { isOpenCorsPath } from './middlewares/open-cors.middleware'
import { startOAuthCleanupJob } from './lib/services/oauth/cleanup.service';
import { startWorker } from './workers/outbound.worker';
import { startTokenRefreshJob } from './lib/services/instagram/token.service';
import { MEDIA_DIR, startMediaSweepJob } from './lib/services/publishing/media-storage';
import { startPostSchedulerJob } from './lib/services/publishing/scheduler.service';

const app = express();


// BACKGROUND_JOBS=off runs the API alone: no queue consumers and no timers.
// Local development shares RabbitMQ and Postgres with production, so a local
// worker or scheduler would take production jobs.
if (process.env.BACKGROUND_JOBS === 'off') {
  console.log('BACKGROUND_JOBS=off: workers and background jobs are not started');
} else {
  startWorker().catch((err) => {
    console.error("Failed to start worker", err);
    process.exit(1);
  });
  // Instagram tokens last 60 days; this renews them before they expire.
  startTokenRefreshJob();
  // Deletes post media that no post needs any more.
  startMediaSweepJob();
  // Queues scheduled posts when they are due.
  startPostSchedulerJob();
  // Deletes expired OAuth requests, codes and tokens.
  startOAuthCleanupJob();
}
// Built once at startup instead of on every request.
const ALLOWED_ORIGINS = new Set([
  "http://localhost:3000",
  "https://via-engage-98n76n77b-rudrakshkachhawa-9620s-projects.vercel.app",
  "https://via-engage-fe.vercel.app",
  "https://engage-via-dm.rudrakshkachhawa.workers.dev",
  "https://ezzzdm.org"
]);

// OAuth and MCP endpoints accept any origin; this answers their preflights
// before the app's own CORS policy below.
app.use(openCors);

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (origin && ALLOWED_ORIGINS.has(origin) && !isOpenCorsPath(req.path)) {
    res.header("Access-Control-Allow-Origin", origin);
    res.header("Access-Control-Allow-Credentials", "true");
    res.header(
      "Access-Control-Allow-Methods",
      "GET,POST,PUT,PATCH,DELETE,OPTIONS"
    );
    res.header(
      "Access-Control-Allow-Headers",
      "Origin,X-Requested-With,Content-Type,Accept,Authorization"
    );
  }

  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }

  next();
});

// view engine setup
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'jade');

app.use(logger('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));
// Post media, public: Instagram downloads it from here to publish a post.
app.use('/uploads', express.static(MEDIA_DIR, { maxAge: '1h', index: false, dotfiles: 'deny' }));

app.use('/.well-known', wellKnownRouter);
app.use('/oauth', oauthRouter);
app.use('/mcp', mcpRouter);
app.use('/', indexRouter);
app.use('/insta-oauth', instaOauthRouter);
app.use('/user', userRouter);
app.use('/media', mediaRouter)
app.use('/automation', automationRouter)
app.use('/meta-events', metaEventsRouter)
app.use('/test', testRoutes)
app.use('/billing', billingRouter)
app.use('/admin', adminRouter)
app.use('/posts', postRouter)

// catch 404 and forward to error handler
app.use(function (req: Request, res: Response, next: NextFunction) {
  next(createError(404));
});

// error handler
app.use(function (err: any, req: Request, res: Response, next: NextFunction) {
  // set locals, only providing error in development
  res.locals.message = err.message;
  res.locals.error = req.app.get('env') === 'development' ? err : {};

  // render the error page
  res.status(err.status || 500);
  res.render('error');
});

// const PORT = process.env.PORT || 8080
// app.listen(PORT, () => console.log(`Server running on port ${PORT}`))

export default app;
