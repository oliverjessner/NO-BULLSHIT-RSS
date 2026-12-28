import {
    check,
    positive,
    pageOptions,
    storyList,
    storyPage,
    getStory,
    exportStory,
} from '../../backend/services/story-reader.js';

export function parseStories([action = 'list', ...args]) {
    const id = ['create', 'list'].includes(action) ? null : positive(args.shift());
    if (['create', 'update', 'archive', 'restore', 'add'].includes(action)) {
        let body = {};
        if (action === 'add') {
            check(args.length);
            body = { articleIds: args.map(positive) };
        } else if (['create', 'update'].includes(action)) {
            check(args.length === 2 && args[0] === '--data');
            body = JSON.parse(args[1]);
            check(body && typeof body === 'object' && !Array.isArray(body));
        } else check(!args.length);
        return { command: 'story-write', method: 'POST', path: id ? `/${id}/${action}` : '', body };
    }
    check(['list', 'get', 'timeline', 'articles', 'suggestions', 'export'].includes(action));
    const options = {};
    const used = new Set();
    while (args.length) {
        const flag = args.shift();
        check(!used.has(flag));
        used.add(flag);
        if (flag === '--personal' && ['timeline', 'export'].includes(action)) options.personal = true;
        else if (flag === '--archived' && action === 'list') options.status = 'archived';
        else if (
            ['--markdown', '--json'].includes(flag) &&
            !options.format &&
            (action === 'export' || flag === '--json')
        )
            options.format = flag.slice(2);
        else if (['--limit', '--offset'].includes(flag) && args.length && !['export', 'get'].includes(action))
            options[flag.slice(2)] = args.shift();
        else check(false, 'Invalid Stories option');
    }
    pageOptions(options);
    return { command: 'stories', action, id, options };
}

export async function readStories(db, { action, id, options }) {
    if (!(await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='stories'")))
        throw new Error('Stories schema is missing. Open the updated app to migrate this database.');
    if (action === 'get') return getStory(db, id);
    if (action === 'list') return storyList(db, options);
    if (action === 'export') return exportStory(db, id, options);
    return storyPage(db, id, action, options);
}
