export async function clickAppNav(page, view) {
    await page.locator('.oj-app-header:not([inert])').waitFor();
    await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const destination = page.locator(`.oj-app-header .nav-link[data-view="${view}"]`);
    if (!await destination.isVisible()) await page.locator('.oj-app-header-more [data-oj-dropdown-trigger]').click();
    await destination.click();
    await page.locator(`#view-${view}`).waitFor({ state: 'visible' });
}
