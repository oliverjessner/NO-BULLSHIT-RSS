import express from 'express';
import { auth } from '../middleware/auth.js';
import { getFetcharyErrors } from '../services/fetchary-errors.js';

export function createFetcharyErrorsRouter({ read = getFetcharyErrors } = {}) {
    const router = express.Router();
    router.use(auth);
    router.get('/errors', (_req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json(read());
    });
    return router;
}

export default createFetcharyErrorsRouter();
