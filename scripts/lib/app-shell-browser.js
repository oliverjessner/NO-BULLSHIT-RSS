export async function clickAppNav(page, view) {
    await page.locator('.oj-sidebar:not([inert])').waitFor();
    await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const destination = page.locator(`.oj-sidebar .nav-link[data-view="${view}"]`);
    await destination.click();
    await page.locator(`#view-${view}`).waitFor({ state: 'visible' });
}
