import { parseStories } from './stories.js';
import { readFileSync } from 'node:fs';
import { WATCHDOG_RANGES } from '../../backend/services/watchdog-filters.js';
import { RANKING_MEDIA } from '../../backend/services/ranking-media.js';

export const CLI_VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

const HELP_TEXT = `NO BULLSHIT RSS CLI v${CLI_VERSION}

Usage:
  no-bullshit-rss mcp
  no-bullshit-rss stats [--json]
  no-bullshit-rss rss [--rss-url|--amount]
  no-bullshit-rss topics
  no-bullshit-rss lists [--list <name>]
  no-bullshit-rss watchdog [list|show <id>|match <id>|notifications]
  no-bullshit-rss watchdog matches [--watchdog <id>] [--status all|unread|read] [--archived] [--range 24h|7d|month|year|all] [--limit <1-250>] [--before <id>] [--as-of <milliseconds>]
  no-bullshit-rss watchdog create --data '<JSON>'
  no-bullshit-rss watchdog update <id> --data '<JSON>'
  no-bullshit-rss watchdog delete <id>
  no-bullshit-rss watchdog set-match <id> --data '{"read":true,"archived":false}'
  no-bullshit-rss watchdog notifications on|off
  no-bullshit-rss articles last <count> [--topic <slug>|--no-topic] [--choose] [--url] [--title|--titles]
  no-bullshit-rss articles top [count] [--medium <id>] [--list|--json|--url] [--choose]
  no-bullshit-rss articles most-read [count] [--medium <id>] [--list|--json|--url] [--choose]
  no-bullshit-rss articles random [--feed|--digest|--top] [--url] [--title|--titles]
  no-bullshit-rss articles search <count> (--title|--url) <text>
  no-bullshit-rss articles digest <count> [--daily|--weekly|--monthly]

Commands:
  mcp                        Serve read-only library tools over MCP stdio
  stats                      Show article totals and top 10 feeds and topics
  rss                        Show all stored RSS feeds
  topics                     Show all stored topics
  lists                      Show all stored lists
  lists --list <name>        Show all articles in a named list
  stories list|get|timeline|articles|suggestions|export [id] [--archived] [--limit N] [--offset N] [--personal] [--markdown|--json]
  stories create|update|archive|restore|add [id] [--data JSON | article IDs]   Use the running app
  watchdog                   Read Watchdog rules, matches and notification settings as JSON
  articles last <count>      Show the newest stored articles
  articles top [count]       Show saved publisher selections, newest first (default: 40)
  articles most-read [count] Same saved Most read articles and options as articles top
  articles random            Pick one of the newest 50 articles from the selected source
  articles search <count>    Search stored article titles or URLs
  articles digest <count>    Show the newest digest clusters as JSON

Options:
  --json                     Print stats or top articles as JSON
  --medium <id>              Filter top articles by publisher (default: all)
  --list                     Print top articles as a readable text list (default)
  --rss-url                  Print one RSS feed URL per line
  --amount                   Print the number of stored RSS feeds
  --url                      Print one URL per line
  --title, --titles          Print one title per line
  --topic <slug>             Filter newest articles by stored topic slug
  --no-topic                 Show newest articles without an assigned topic
  --choose                   Interactively choose one of the listed articles
  --feed                     Pick a random stored Feed article (default)
  --digest                   Pick a random article from today's stored daily digest
  --top                      Pick a random article from saved Most read selections
  --daily                    Use today's digest (default)
  --weekly                   Use this week's digest
  --monthly                  Use this month's digest
  -v, --version              Show version
  -h, --help                 Show this help

For articles last/random, --url and --title together print URL<TAB>TITLE.
Publisher media: all, ${RANKING_MEDIA.map(item => item.id).join(', ')}.
"articles top" combines saved most-read, most-commented and editorial selections across capture history, deduplicated by article URL.
Without a projection flag, "articles last" prints a JSON array and "articles random" prints one JSON object.
"articles random" chooses uniformly from the newest 50 articles in its source, or all when fewer exist.

Examples:
  no-bullshit-rss stats
  no-bullshit-rss stats --json
  no-bullshit-rss articles top
  no-bullshit-rss articles top 100 --json
  no-bullshit-rss articles top --medium golem --list
  no-bullshit-rss articles top 20 --choose --json
  no-bullshit-rss articles top 100 --choose --url
  no-bullshit-rss rss
  no-bullshit-rss rss --rss-url
  no-bullshit-rss topics
  no-bullshit-rss lists
  no-bullshit-rss lists --list "nvidia"
  no-bullshit-rss articles last 10 --url
  no-bullshit-rss articles last 10 --title
  no-bullshit-rss articles last 10 --url --title
  no-bullshit-rss articles last 10 --choose --url
  no-bullshit-rss articles last 10 --topic ki
  no-bullshit-rss articles last 10 --topic ki --url --title
  no-bullshit-rss articles last 10 --no-topic
  no-bullshit-rss articles random
  no-bullshit-rss articles random --url
  no-bullshit-rss articles random --feed --url
  no-bullshit-rss articles random --digest --url
  no-bullshit-rss articles random --top --url
  no-bullshit-rss articles search 10 --title "nvidia"
  no-bullshit-rss articles search 10 --url "nvidia"
  no-bullshit-rss articles digest 10 --daily
  no-bullshit-rss articles digest 10 --weekly
  no-bullshit-rss articles digest 10 --monthly`;

export function getHelpText() {
    return HELP_TEXT;
}

function parseCount(value) {
    if (!/^[1-9]\d*$/u.test(String(value || ''))) {
        throw new Error('<count> must be an integer greater than 0.');
    }

    const count = Number(value);
    if (!Number.isSafeInteger(count)) {
        throw new Error('<count> is too large.');
    }
    return count;
}

function rejectUnknownFlags(flags, allowedFlags) {
    const unknown = flags.find(flag => !allowedFlags.has(flag));
    if (unknown) {
        throw new Error(`Unknown option: ${unknown}`);
    }
}

function parseTopArticlesArgs(args) {
    const options = { command: 'articles-top', count: 40, medium: 'all', list: false, json: false, url: false, choose: false };
    let index = 0;
    if (args[0] !== undefined && !args[0].startsWith('--')) options.count = parseCount(args[index++]);
    const seen = new Set();
    for (; index < args.length; index += 1) {
        const flag = args[index];
        if (seen.has(flag)) throw new Error(`Duplicate option: ${flag}`);
        seen.add(flag);
        if (['--list', '--json', '--url', '--choose'].includes(flag)) {
            options[flag.slice(2)] = true;
            continue;
        }
        if (flag !== '--medium') throw new Error(`Unknown option: ${flag}`);
        const value = args[++index];
        if (!value || !value.trim() || value.startsWith('--')) throw new Error('Missing required medium after --medium.');
        options.medium = value.trim().toLowerCase();
        if (options.medium !== 'all' && !RANKING_MEDIA.some(item => item.id === options.medium)) {
            throw new Error(`Choose a top-articles medium: all, ${RANKING_MEDIA.map(item => item.id).join(', ')}.`);
        }
    }
    if ([options.list, options.json, options.url].filter(Boolean).length > 1) throw new Error('Only one of --list, --json or --url may be used.');
    return options;
}

function parseWatchdogArgs(args) {
    const [action = 'list', ...flags] = args;
    if (action === 'notifications' && flags.length === 1 && ['on', 'off'].includes(flags[0])) {
        return { command: 'watchdog-write', method: 'PATCH', path: '/notifications', body: { enabled: flags[0] === 'on' } };
    }
    if (action === 'delete') {
        if (flags.length !== 1) throw new Error('watchdog delete requires one positive ID.');
        return { command: 'watchdog-write', method: 'DELETE', path: `/${parseCount(flags[0])}` };
    }
    if (['create', 'update', 'set-match'].includes(action)) {
        const id = action === 'create' ? null : parseCount(flags.shift());
        if (flags.length !== 2 || flags[0] !== '--data') throw new Error(`watchdog ${action} requires --data '<JSON>'.`);
        let body;
        try { body = JSON.parse(flags[1]); } catch { throw new Error('--data must contain valid JSON.'); }
        if (!body || Array.isArray(body) || typeof body !== 'object' || !Object.keys(body).length) throw new Error('--data must be a non-empty JSON object.');
        if (Buffer.byteLength(flags[1]) > 100_000) throw new Error('--data is too large.');
        return { command: 'watchdog-write', method: action === 'create' ? 'POST' : 'PATCH',
            path: action === 'create' ? '' : action === 'set-match' ? `/matches/${id}` : `/${id}`, body };
    }
    if (['list', 'notifications'].includes(action)) {
        rejectUnknownFlags(flags, new Set());
        return { command: `watchdog-${action}` };
    }
    if (['show', 'match'].includes(action)) {
        if (flags.length !== 1) throw new Error(`watchdog ${action} requires one positive ID.`);
        return { command: `watchdog-${action}`, id: parseCount(flags[0]) };
    }
    if (action !== 'matches') throw new Error(`Unknown watchdog command: ${action}`);
    const options = { status: 'all', archived: false, range: 'all', limit: 50 };
    const seen = new Set();
    for (let index = 0; index < flags.length; index += 1) {
        const flag = flags[index];
        if (seen.has(flag)) throw new Error(`Duplicate option: ${flag}`);
        seen.add(flag);
        if (flag === '--archived') { options.archived = true; continue; }
        const keyByFlag = { '--watchdog': 'watchdogId', '--status': 'status', '--range': 'range', '--limit': 'limit', '--before': 'before', '--as-of': 'asOf' };
        if (!Object.hasOwn(keyByFlag, flag)) throw new Error(`Unknown option: ${flag}`);
        const key = keyByFlag[flag];
        const value = flags[++index];
        if (!value || value.startsWith('--')) throw new Error(`Missing value after ${flag}.`);
        options[key] = ['watchdogId', 'limit', 'before', 'asOf'].includes(key) ? parseCount(value) : value;
    }
    if (!['all', 'unread', 'read'].includes(options.status)) throw new Error('Invalid Watchdog status.');
    if (!WATCHDOG_RANGES.includes(options.range)) throw new Error('Invalid Watchdog time range.');
    if (options.limit > 250) throw new Error('Watchdog limit must be between 1 and 250.');
    if (options.asOf !== undefined && !Number.isFinite(new Date(options.asOf).getTime())) throw new Error('Invalid Watchdog reference time.');
    return { command: 'watchdog-matches', ...options };
}

export function parseCliArgs(argv) {
    const args = Array.isArray(argv) ? argv.map(value => String(value)) : [];
    if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
        return { command: 'help' };
    }
    if (args.includes('--version') || args.includes('-v')) {
        return { command: 'version' };
    }

    const [resource, action, countValue, ...flags] = args;
    const legacyFlag = args.find(value => ['--most-read', '--most-commented', '--top-news'].includes(value.split('=')[0]));
    if (legacyFlag) throw new Error(`${legacyFlag.split('=')[0]} is no longer supported. Use "articles top [count] [--medium <id>]" instead.`);
    if (resource === 'stories') return parseStories(args.slice(1));
    if (resource === 'watchdog' || resource === 'watchdogs') return parseWatchdogArgs(args.slice(1));
    if (resource === 'stats') {
        rejectUnknownFlags(args.slice(1), new Set(['--json']));
        return { command: 'stats', json: args.includes('--json') };
    }
    if (resource === 'rss') {
        const rssFlags = args.slice(1);
        rejectUnknownFlags(rssFlags, new Set(['--rss-url', '--amount']));
        if (rssFlags.includes('--rss-url') && rssFlags.includes('--amount')) {
            throw new Error('Only one of --rss-url or --amount may be used.');
        }
        return {
            command: 'rss',
            rssUrl: rssFlags.includes('--rss-url'),
            ...(rssFlags.includes('--amount') ? { amount: true } : {}),
        };
    }
    if (resource === 'topics') {
        rejectUnknownFlags(args.slice(1), new Set());
        return { command: 'topics' };
    }
    if (resource === 'lists') {
        const listFlags = args.slice(1);
        if (listFlags.length === 0) return { command: 'lists', listName: null };
        if (listFlags[0] !== '--list') throw new Error(`Unknown option: ${listFlags[0]}`);
        if (!listFlags[1] || !listFlags[1].trim() || listFlags[1].startsWith('--')) {
            throw new Error('Missing required list name after --list.');
        }
        if (listFlags.length > 2) throw new Error(`Unknown option: ${listFlags[2]}`);
        return { command: 'lists', listName: listFlags[1].trim() };
    }
    if (resource !== 'articles') {
        throw new Error(`Unknown resource: ${resource || '(missing)'}`);
    }
    if (action === 'top' || action === 'most-read') return parseTopArticlesArgs(args.slice(2));
    if (!['last', 'random', 'search', 'digest'].includes(action)) {
        throw new Error(`Unknown articles command: ${action || '(missing)'}`);
    }
    if (action === 'random') {
        const randomFlags = args.slice(2);
        rejectUnknownFlags(randomFlags, new Set(['--url', '--title', '--titles', '--feed', '--digest', '--top']));
        const selectedSources = randomFlags.filter(flag => ['--feed', '--digest', '--top'].includes(flag));
        if (selectedSources.length > 1) throw new Error('Only one of --feed, --digest or --top may be used.');
        return {
            command: 'articles-random',
            source: selectedSources[0]?.slice(2) || 'feed',
            url: randomFlags.includes('--url'),
            title: randomFlags.includes('--title') || randomFlags.includes('--titles'),
        };
    }
    if (countValue === undefined || countValue.startsWith('--')) {
        throw new Error('Missing required <count>.');
    }

    const count = parseCount(countValue);
    if (action === 'last') {
        let topic = null;
        const projectionFlags = [];
        for (let index = 0; index < flags.length; index += 1) {
            const flag = flags[index];
            if (flag !== '--topic') {
                projectionFlags.push(flag);
                continue;
            }
            if (topic !== null) {
                throw new Error('Only one --topic may be used.');
            }
            const topicSlug = flags[index + 1];
            if (!topicSlug || !topicSlug.trim() || topicSlug.startsWith('--')) {
                throw new Error('Missing required topic slug after --topic.');
            }
            topic = topicSlug.trim().toLowerCase();
            index += 1;
        }
        rejectUnknownFlags(projectionFlags, new Set(['--url', '--title', '--titles', '--choose', '--no-topic']));
        const noTopic = projectionFlags.includes('--no-topic');
        if (topic !== null && noTopic) {
            throw new Error('Only one of --topic or --no-topic may be used.');
        }
        return {
            command: 'articles-last',
            count,
            url: projectionFlags.includes('--url'),
            title: projectionFlags.includes('--title') || projectionFlags.includes('--titles'),
            choose: projectionFlags.includes('--choose'),
            topic,
            noTopic,
        };
    }

    if (action === 'search') {
        const fieldFlag = flags[0];
        const searchText = flags[1];
        if (!['--title', '--url'].includes(fieldFlag)) {
            throw new Error('Search requires exactly one of --title or --url.');
        }
        if (!searchText || !searchText.trim() || searchText.startsWith('--')) {
            throw new Error(`Missing search text after ${fieldFlag}.`);
        }
        if (flags.length > 2) throw new Error(`Unknown option: ${flags[2]}`);
        return {
            command: 'articles-search',
            count,
            field: fieldFlag === '--title' ? 'title' : 'url',
            text: searchText.trim(),
        };
    }

    rejectUnknownFlags(flags, new Set(['--daily', '--weekly', '--monthly']));
    const selectedRanges = flags.filter(flag => ['--daily', '--weekly', '--monthly'].includes(flag));
    if (selectedRanges.length > 1) {
        throw new Error('Only one of --daily, --weekly or --monthly may be used.');
    }

    const rangeByFlag = {
        '--daily': 'day',
        '--weekly': 'week',
        '--monthly': 'month',
    };
    return {
        command: 'articles-digest',
        count,
        variant: rangeByFlag[selectedRanges[0]] || 'day',
    };
}
