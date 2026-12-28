import express from 'express';
import { auth } from '../middleware/auth.js';
import { requestSchema, positiveIdParamsSchema } from '../middleware/validate-request.js';
import * as db from '../database/datenbank.js';
import { getStory, storyList, storyPage, exportStory, positive } from '../services/story-reader.js';
import {
    createStory,
    mutateStory,
    searchLibrary,
    suggestedStories,
    previewArticles,
    previewMerge,
} from '../services/stories.js';

const router = express.Router();
router.use(auth);
const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const ids = { type: 'array', items: id, maxItems: 50000 };
const string = { type: 'string' };
const tags = { type: 'array', items: string, maxItems: 200 };
const fields = {
    title: string,
    description: string,
    keywords: tags,
    topics: tags,
    mode: { type: 'string', enum: ['manual', 'suggested', 'automatic'] },
    feedIds: ids,
};
const validate = (properties, required = [], params = true) =>
    requestSchema.validate({
        ...(params ? { params: positiveIdParamsSchema } : {}),
        body: {
            type: 'object',
            properties,
            required,
            additionalProperties: false,
            ...(Object.keys(properties).length ? { minProperties: 1 } : {}),
        },
    });
const decision = { articleId: id, all: { type: 'boolean' } };
const actions = {
    update: validate(fields),
    add: validate({ articleIds: ids }, ['articleIds']),
    entry: validate({ kind: string, title: string, text: string, url: string, at: string, entryId: id }, [
        'kind',
        'title',
        'text',
        'at',
    ]),
    'delete-entry': validate({ entryId: id }, ['entryId']),
    merge: validate({ target: id }, ['target']),
    remove: validate({ articleId: id }, ['articleId']),
    accept: validate(decision),
    dismiss: validate(decision),
    archive: validate({}),
    restore: validate({}),
    delete: validate({}),
    seen: validate({}),
};
router.get('/', async ({ query }, res) => res.json(await storyList(db, { ...query, id: undefined })));
router.get('/library', async ({ query }, res) => res.json(await searchLibrary(query)));
router.get('/suggested', async ({ query }, res) => res.json(await suggestedStories(query)));
router.post('/preview', validate({ articleIds: ids }, ['articleIds'], false), async ({ body }, res) =>
    res.json(await previewArticles(body.articleIds))
);
router.post(
    '/',
    validate({ ...fields, articleIds: ids, follow: { type: 'boolean' } }, ['title'], false),
    async ({ body }, res) => res.json(await createStory(body))
);
router.get('/:id', async ({ params }, res) => res.json(await getStory(db, positive(params.id))));
router.get('/:id/merge', async ({ params, query }, res) => res.json(await previewMerge(params.id, query.target)));
router.get('/:id/export', async ({ params, query }, res) =>
    res.json(
        await db.transaction(
            () => exportStory(db, params.id, { format: query.format, personal: query.personal === 'true' }),
            { mode: 'DEFERRED' }
        )
    )
);
router.get('/:id/:section', async ({ params, query }, res) =>
    res.json(
        await storyPage(db, params.id, params.section, {
            ...query,
            personal: query.personal === 'true',
            reverse: query.reverse === 'true',
        })
    )
);
for (const [action, validator] of Object.entries(actions)) {
    router.post('/:id/' + action, validator, async ({ params, body }, res) =>
        res.json(await mutateStory(params.id, action, body))
    );
}
router.use((error, req, res, next) => {
    if ([400, 404, 409].includes(error.status)) return res.status(error.status).json({ error: error.message });
    next(error);
});
export default router;
