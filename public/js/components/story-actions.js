import { t } from '../i18n.js';
export function articleStoryButton(id, title = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'oj-icon-button article-story-action';
    button.dataset.storyArticle = String(id);
    button.title = t('Add to story');
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-haspopup', 'dialog');
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-timeline';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    button.addEventListener('click', async event => {
        event.stopPropagation();
        const { addToStory } = await import('../views/stories.js');
        await addToStory(Number(button.dataset.storyArticle), title);
    });
    return button;
}
