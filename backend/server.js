import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import feedsRouter from './routes/feeds.js';
import rankingsRouter from './routes/rankings.js';
import fetcharyErrorsRouter from './routes/fetchary-errors.js';
import analyticsRouter from './routes/analytics.js';
import storiesRouter from './routes/stories.js';
import watchdogsRouter from './routes/watchdogs.js';
import articlesRouter from './routes/articles.js';
import listsRouter from './routes/lists.js';
import digestSettingsRouter from './routes/digest-settings.js';
import bullshitRulesRouter from './routes/bullshit-rules.js';
import topicsRouter from './routes/topics.js';
import webhookRouter from './routes/webhook.js';
import { auth, requireLocalApiClient } from './middleware/auth.js';
import { startScheduler } from './services/scheduler.js';
import { getLastFetchStatus, updateAllFeeds } from './services/fetcher.js';
import { subscribe } from './services/events.js';
import { startWatchdogBadge } from './services/desktop-events.js';
import { logLine } from './utils/logger.js';
import { initDatabase } from '../scripts/init-db.js';
import packageInfo from '../package.json' with { type: 'json' };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, '..', 'public');
const designSystemDir = path.join(__dirname, '..', 'node_modules', 'oli-designsystem', 'dist');
const app = express();
const PORT = process.env.PORT || 1377;
const HOST = process.env.HOST || '127.0.0.1';

let isManualFetchRunning = false;
let shuttingDown = false;

function getStartMessage() {
    return `starting pid=${process.pid} node=${process.version} cwd=${process.cwd()}`;
}

function sendSseUpdate(res, payload) {
    res.write('event: update\n');
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function handleHealth(_req, res) {
    return res.json({ ok: true });
}

function handleFetchStatus(_req, res) {
    return res.json(getLastFetchStatus());
}

function handleEvents(req, res) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    sendSseUpdate(res, { event: 'connected', data: { at: new Date().toISOString() } });

    const unsubscribe = subscribe(payload => {
        sendSseUpdate(res, payload);
    });

    const keepAlive = setInterval(() => {
        res.write('event: ping\ndata: {}\n\n');
    }, 25000);

    req.on('close', () => {
        clearInterval(keepAlive);
        unsubscribe();
    });
}

async function handleFetchRun(_req, res) {
    if (isManualFetchRunning) {
        return res.status(409).json({ error: 'Fetch already running' });
    }

    isManualFetchRunning = true;

    try {
        await updateAllFeeds();
        return res.status(200).json({ ok: true });
    } catch (err) {
        return res.status(500).json({ error: err.message || 'Fetch failed' });
    } finally {
        isManualFetchRunning = false;
    }
}

function handleUnhandledError(err, _req, res, _next) {
    console.error('Unhandled error:', err);
    return res.status(500).json({ error: err?.message || 'Unexpected server error' });
}

async function start() {
    const msg = `Server running at http://${HOST}:${PORT}`;
    await initDatabase();

    const server = app.listen(PORT, HOST);
    server.once('listening', () => {
        console.log(msg);
        logLine(msg);
        if (process.env.DESKTOP_PARENT_WATCHDOG === '1') {
            console.log('NBS_DESKTOP_READY');
            const stopWatchdogBadge = startWatchdogBadge();
            server.once('close', stopWatchdogBadge);
        }
        if (process.env.DISABLE_SCHEDULER !== '1') return startScheduler();
    });
    server.on('error', error => {
        console.error('Server listen failed:', error);
        process.exit(1);
    });
}

function registerProcessHandlers() {
    process.on('uncaughtException', err => logLine(`uncaughtException: ${err?.stack || err?.message || String(err)}`));
    process.on('unhandledRejection', err =>
        logLine(`unhandledRejection: ${err?.stack || err?.message || String(err)}`),
    );
}

const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 600,
    standardHeaders: true,
    legacyHeaders: false,
});
const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false,
    skip: req => req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS',
});

app.use(
    helmet({
        contentSecurityPolicy: false,
    }),
);
app.use(express.json({ limit: '1mb' }));
// Serve the distribution together so stylesheet font/icon URLs stay local.
app.use('/vendor/oli-designsystem', express.static(designSystemDir));
app.get('/vendor/i18next.js', (_req, res) => res.sendFile(path.join(__dirname, '..', 'node_modules', 'i18next', 'dist', 'esm', 'i18next.js')));
app.use(express.static(publicDir));
app.use('/api', requireLocalApiClient, apiLimiter, writeLimiter);
app.get('/api/app-info', (_req, res) => res.json({ appName: 'NO BULLSHIT RSS', version: packageInfo.version }));
app.use('/api/feeds', feedsRouter);
app.use('/api/fetchary', fetcharyErrorsRouter);
app.use('/api/stories', storiesRouter);
app.use('/api/watchdogs', watchdogsRouter);
app.use('/api/rankings', (_req, res, next) => {
    if (shuttingDown) return res.status(503).json({ error: 'The app is shutting down.' });
    return next();
}, rankingsRouter);
app.use('/api/articles', articlesRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/lists', listsRouter);
app.use('/api/digest-settings', digestSettingsRouter);
app.use('/api/bullshit-rules', bullshitRulesRouter);
app.use('/api/topics', topicsRouter);
app.use('/api/webhook', webhookRouter);

app.get('/api/health', auth, handleHealth);
app.get('/api/fetch/status', auth, handleFetchStatus);
app.get('/api/events', auth, handleEvents);

app.post('/api/fetch/run', auth, handleFetchRun);

app.use(handleUnhandledError);

logLine(getStartMessage());
registerProcessHandlers();
// The desktop shell owns stdin. Closing it also stops the backend after a shell crash.
if (process.env.DESKTOP_PARENT_WATCHDOG === '1') {
    process.stdin.resume();
    process.stdin.once('end', () => { void shutdown(); });
}
function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    process.exit(0);
}
process.once('SIGINT', () => { void shutdown(); });
process.once('SIGTERM', () => { void shutdown(); });
start().catch(err => {
    console.error('Failed to start server:', err);
    logLine(`Failed to start server: ${err?.stack || err?.message || String(err)}`);
    return process.exit(1);
});
