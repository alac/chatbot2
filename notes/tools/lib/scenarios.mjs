/**
 * Named screenshot scenes. Each setup() returns JavaScript source that is
 * evaluated inside the loaded app. Keep DOM/app coupling here (not in the
 * browser plumbing) so app refactors only require touching this file.
 */
import { CHAT_TURNS, CHOICES_TURN, MODEL, DURATION } from './fixtures.mjs';

function seedBody(turns, { scrollToBottom = false } = {}) {
    return `
        const app = window.settingsUI && window.settingsUI.uiManager;
        if (!app) throw new Error('App not ready: window.settingsUI.uiManager is missing.');
        const state = app.state;
        const turns = ${JSON.stringify(turns)};

        state.history.length = 0;
        for (const turn of turns) {
            const created = state.createTurn(turn.role, {
                content: turn.content || '',
                model: ${JSON.stringify(MODEL)},
                duration: ${JSON.stringify(DURATION)},
                markers: turn.markers || [],
            });
            created.drafts[0].status = 'done';
            created.drafts[0].markdownOverride = true;
            created.meta = { model: ${JSON.stringify(MODEL)}, duration: ${JSON.stringify(DURATION)} };
            if (turn.extractedChoices !== undefined) created.extractedChoices = turn.extractedChoices;
            state.history.push(created);
        }

        app.renderAll();
        if (app.summaryManager) app.summaryManager.updateSummaryMeter();
        const output = document.getElementById('output-container');
        if (output) output.scrollTop = ${scrollToBottom ? 'output.scrollHeight' : '0'};
    `;
}

function modalBody(modalId, selectorId, tabValue) {
    return `
        const modal = document.getElementById(${JSON.stringify(modalId)});
        if (!modal) throw new Error('Missing modal: ' + ${JSON.stringify(modalId)});
        const selector = document.getElementById(${JSON.stringify(selectorId)});
        if (selector && ${JSON.stringify(tabValue)}) {
            selector.value = ${JSON.stringify(tabValue)};
            selector.dispatchEvent(new Event('change', { bubbles: true }));
        }
        modal.classList.remove('hidden');
    `;
}

export const SCENARIOS = {
    empty: {
        description: 'App with no turns (layout/theme baseline).',
        setup: () => `(() => {
            const app = window.settingsUI.uiManager;
            app.state.history.length = 0;
            app.renderAll();
            return 'empty';
        })()`,
    },

    chat: {
        description: 'Multi-turn chat with markdown, blockquote, markers.',
        setup: () => `(() => {
            ${seedBody(CHAT_TURNS)}
            return 'chat';
        })()`,
    },

    choices: {
        description: 'Chat plus a <choice> branching turn.',
        setup: () => `(() => {
            ${seedBody([...CHAT_TURNS, CHOICES_TURN], { scrollToBottom: true })}
            return 'choices';
        })()`,
    },

    settings: {
        description: 'Chat behind the App settings modal (UX/display tab).',
        setup: () => `(() => {
            ${seedBody(CHAT_TURNS)}
            ${modalBody('settings-modal', 'settings-page-selector', 'tab-ux')}
            return 'settings';
        })()`,
    },

    'chat-settings': {
        description: 'Chat behind the Chat settings modal (Memory tab).',
        setup: () => `(() => {
            ${seedBody(CHAT_TURNS)}
            ${modalBody('chat-settings-modal', 'chat-settings-page-selector', 'tab-memory')}
            return 'chat-settings';
        })()`,
    },
};

export const DEFAULT_SCENARIOS = ['empty', 'chat', 'choices', 'settings'];