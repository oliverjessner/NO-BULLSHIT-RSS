import assert from 'node:assert/strict';
import path from 'node:path';
import { clickAppNav } from './app-shell-browser.js';

export async function seedStories(db) {
    const { ingestArticle } = await import('../../backend/services/article-ingest.js');
    const { createStory, matchPendingArticles } = await import('../../backend/services/stories.js');
    const { generateDirtyDigestPeriods } = await import('../../backend/services/digest-store.js');
    await createStory({ title: 'Orbital research', keywords: ['Artemis'] });
    const { getDigestPeriodDefinition } = await import('../../backend/services/digest-periods.js');
    const start = Date.parse(getDigestPeriodDefinition('day').startsAt);
    for (const [index, feedId] of [1, 3, 4, 1].entries()) {
        const date = new Date(start + ((8 + index) * 60 + 12 + index) * 60000);
        await ingestArticle({
            feedId,
            externalId: 'artemis-' + index,
            title: index === 3 ? 'Carbon storage funding announced' : 'Artemis launches a new lunar mission',
            url: 'https://example.test/space/' + index,
            teaser: 'A new instrument will measure solar activity during the lunar flight.',
            publishedAt: date.toISOString(),
        });
    }
    await matchPendingArticles();
    await generateDirtyDigestPeriods();
}

export async function checkStories({ page, origin, screenshots, engine }) {
    page.setDefaultTimeout(7500);
    const find = selector => page.locator(selector).first();
    const click = async selector => find(selector).click();
    const btn = (name, root = page) => root.getByRole('button', { name, exact: true }).first();
    const modal = () => page.locator('dialog[open]').last();
    const save = async () => {
        await click('dialog[open] [type=submit]');
        await page.locator('dialog[open]').waitFor({ state: 'hidden' });
    };
    async function shot(key) {
        await page.screenshot({ path: path.join(screenshots, key + '.png'), animations: 'disabled' });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), key + ' overflow');
    }
    const list = async () => (await (await page.request.get(origin + '/api/stories')).json()).items;
    await click('#articles-list .article-story-action');
    await btn('Create new story', modal()).waitFor();
    await btn('Cancel', modal()).click();
    await clickAppNav(page, 'stories');
    await click('#story-tab-suggested');
    await find('#story-panel-suggested .story-title').waitFor();
    await click('#story-tab-active');
    await clickAppNav(page, 'digest');
    const group = page.locator('.digest-cluster').filter({ hasText: 'Artemis' }).first();
    await group.waitFor();
    assert.equal(await group.locator('.digest-item-teaser').count(), 0);
    const before = await group.boundingBox();
    await group.hover();
    assert.equal((await group.boundingBox()).height, before.height);
    await shot('digest');
    const count = (await list()).length;
    await group.locator('[data-action=story]').press('Enter');
    await find('#story-panel-timeline .story-entry').waitFor();
    assert.equal((await list()).length, count);
    assert.equal(await page.locator('.story-moment').count(), 3);
    await btn('Follow story').click();
    await btn('Add entry').waitFor();
    assert.equal((await list()).length, count + 1);
    await shot('timeline');
    await click('.story-entry .story-title');
    await find('#stories-article-viewer-frame').waitFor();
    await click('#stories-article-viewer [data-viewer-width="50"]');
    await shot('viewer');
    await click('#stories-article-viewer .article-story-action');
    await btn('Create new story', modal()).waitFor();
    await btn('Cancel', modal()).click();
    await click('#stories-article-viewer-hide');
    for (const kind of ['note', 'event', 'quote']) {
        await btn('Add entry').click();
        await btn(kind[0].toUpperCase() + kind.slice(1), modal()).click();
        await find('#story-entry-title').fill('Research ' + kind);
        await find('#story-text').fill('Personal ' + kind);
        await save();
        await page
            .getByText('Personal ' + kind, { exact: true })
            .first()
            .waitFor();
    }
    const dates = () => page.locator('.story-moment time').evaluateAll(nodes => nodes.map(x => x.dateTime));
    const old = await dates();
    assert.deepEqual(old, [...old].sort());
    await btn('Oldest first').click();
    await find('.story-moment').waitFor();
    assert.deepEqual(await dates(), old.reverse());
    await btn('Export').click();
    const downloaded = page.waitForEvent('download');
    await save();
    assert.match((await downloaded).suggestedFilename(), /\.md$/);
    await btn('Back').click();
    await group.locator('[data-action=follow]').getByText('Following').first().waitFor();
    await clickAppNav(page, 'stories');
    await find('.story-card').waitFor();
    await shot('overview');
    await btn('New Story').press('Enter');
    await find('#story-title').fill('Local investigation');
    await save();
    await page.getByText('Local investigation', { exact: true }).first().waitFor();
    assert.equal((await list()).find(s => s.title === 'Local investigation').articleCount, 0);
    await btn('Add entry').click();
    await btn('Existing article', modal()).click();
    await find('.story-options input').check();
    await save();
    await find('.story-entry').waitFor();
    await click('.story-entry .oj-icon-button');
    await btn('Remove article', modal()).click();
    await btn('Remove article', modal()).click();
    await find('.story-panel .state').waitFor();
    await btn('Add entry').click();
    await btn('URL', modal()).click();
    await find('#story-url').fill('https://example.test/press-release?utm_source=tracking');
    await save();
    await find('.story-entry').waitFor();
    await page.getByText('First captured · publication unknown', { exact: true }).first().waitFor();
    await btn('Back').click();
    await page.getByText('Orbital research', { exact: true }).first().click();
    await click('#story-tab-suggestions');
    await find('.story-entry').waitFor();
    await btn('Accept').click();
    await btn('Dismiss').click();
    await btn('Accept all').click();
    await find('.story-panel .state').waitFor();
    await click('#story-tab-settings');
    await btn('Merge stories').click();
    await find('.story-options input').check();
    const preview = modal().locator('.story-fields [role="status"]').filter({ hasText: 'duplicates' });
    await preview.waitFor();
    assert.match(
        await preview.textContent(),
        /\d+ articles · \d+ duplicates · \d+ notes · \d+ events · \d+ quotes · \d+ pending/i
    );
    await saveMerge();
    async function saveMerge() {
        await click('dialog[open] [type=submit]');
        await btn('Merge stories', modal()).click();
        await page.locator('dialog[open]').waitFor({ state: 'hidden' });
    }
    await find('.story-entry').waitFor();
    await click('#stories-header [aria-label="More actions"]');
    await btn('Archive story', modal()).click();
    await find('#stories-header .oj-tag').getByText('Archived').waitFor();
    await click('#stories-header [aria-label="More actions"]');
    await btn('Restore story', modal()).click();
    await btn('Add entry').waitFor();
    await btn('Back').click();
    for (let n = 0; n < 6; n++) {
        const created = await page.request.post(origin + '/api/stories', {
            data: { title: 'Case archive ' + n, mode: 'manual' },
        });
        assert.ok(created.ok());
    }
    await page.setViewportSize({ width: 1150, height: 480 });
    await page.getByText('Case archive 5', { exact: true }).waitFor();
    const search = find('#stories-header input[type=search]');
    await Promise.all([page.waitForResponse(r => r.url().includes('q=a&')), search.fill('a')]);
    await page.getByText('Case archive 5', { exact: true }).waitFor();
    const last = page.locator('.story-card .story-title').last();
    await find('#stories-scroll').evaluate(el => {
        el.scrollTop = el.scrollHeight;
    });
    await last.focus();
    await last.scrollIntoViewIfNeeded();
    const scrollTop = () => find('#stories-scroll').evaluate(el => el.scrollTop);
    const top = await scrollTop();
    assert.ok(top > 0, 'Results must scroll');
    await last.press('Enter');
    await btn('Back').click();
    await last.waitFor();
    assert.equal(await search.inputValue(), 'a');
    const restored = await scrollTop();
    assert.ok(Math.abs(restored - top) < 2, 'Back preserves the results scroll position ' + top + ' -> ' + restored);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => localStorage.setItem('oj-language', 'de'));
    await page.reload();
    await clickAppNav(page, 'stories');
    const toggle = find('[data-oj-sidebar-toggle]');
    if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click();
    await btn('Neue Story').waitFor();
    await find('.story-card').waitFor();
    await page.mouse.move(350, 800);
    await page.keyboard.press('Escape');
    await shot('narrow');
    await page.getByText('Local investigation', { exact: true }).first().click();
    await find('.story-entry').waitFor();
    await shot('narrow-detail');
    const bounds = await page.evaluate(() => {
        const n = document.querySelector('#stories-scroll');
        return [
            n.scrollWidth,
            n.clientWidth,
            ...[...n.querySelectorAll('*')]
                .filter(el => el.getBoundingClientRect().right > n.getBoundingClientRect().right + 1)
                .slice(0, 8)
                .map(el => el.className),
        ];
    });
    assert.ok(bounds[0] <= bounds[1] + 1, engine.name() + ' timeline fits ' + JSON.stringify(bounds));
}
