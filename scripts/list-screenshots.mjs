import { ANALYTICS_SCREENSHOTS } from './lib/analytics-screenshots.js';
const files = [
    'feed_compact.webp',
    'feed_cards.webp',
    'digest_month.webp',
    'stories.webp',
    'story_timeline.webp',
    'most_read.webp',
    'watchdog.webp',
    'settings_rss_feeds.webp',
    'settings_topics.webp',
    ...ANALYTICS_SCREENSHOTS,
];
for (const file of files) console.log(file.slice(0, -5).replaceAll('_', '-'), 'public/images/mockups/' + file);
