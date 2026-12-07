export async function clickAppNav(page, view) {
    const destination = page.locator(`.oj-app-header .nav-link[data-view="${view}"]`);
    if (!await destination.isVisible()) await page.locator('.oj-app-header-more [data-oj-dropdown-trigger]').click();
    await destination.click();
    await page.locator(`#view-${view}`).waitFor({ state: 'visible' });
}
