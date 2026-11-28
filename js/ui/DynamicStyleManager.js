import { settings } from '../state/AppSettings.js';

export class DynamicStyleManager {
    constructor(app) {
        this.app = app;
        this.policy = null;
        this.defaultTokenizeBridge = null;
        this.policyPromise = null;
        this.logs = [];
        this.maxLogs = 20;
        this.lastError = null;

        this.bindEvents();
    }

    bindEvents() {
        const elEnable = document.getElementById('tool-ds-enable');
        const elFormat = document.getElementById('tool-ds-format');
        const elTokens = document.getElementById('tool-ds-tokens');
        const elFluid = document.getElementById('tool-ds-fluid');
        const elUnique = document.getElementById('tool-ds-unique');

        [elEnable, elFormat, elTokens, elFluid, elUnique].forEach(el => {
            if (el) el.addEventListener('change', () => this.saveSettings());
        });

        const btnTest = document.getElementById('btn-tool-ds-test');
        if (btnTest) {
            btnTest.addEventListener('click', () => this.testCurrentContext());
        }

        const btnClear = document.getElementById('btn-tool-ds-clear-log');
        if (btnClear) {
            btnClear.addEventListener('click', () => {
                this.logs = [];
                this.lastError = null;
                this.renderError();
                this.renderLogs();
            });
        }
    }

    saveSettings() {
        settings.dynamicStyleEnabled = document.getElementById('tool-ds-enable').checked;
        settings.dynamicStyleTagFormat = document.getElementById('tool-ds-format').value;

        let tokens = parseInt(document.getElementById('tool-ds-tokens').value, 10);
        if (isNaN(tokens)) tokens = 1000;
        tokens = Math.min(32000, Math.max(64, tokens));
        settings.dynamicStyleContextTokens = tokens;
        document.getElementById('tool-ds-tokens').value = tokens;

        settings.dynamicStyleFluid = document.getElementById('tool-ds-fluid').checked;
        settings.dynamicStyleUnique = document.getElementById('tool-ds-unique').checked;
        settings.save();
    }

    populateUI() {
        document.getElementById('tool-ds-enable').checked = !!settings.dynamicStyleEnabled;
        document.getElementById('tool-ds-format').value = settings.dynamicStyleTagFormat || 'both';
        document.getElementById('tool-ds-tokens').value = settings.dynamicStyleContextTokens || 1000;
        document.getElementById('tool-ds-fluid').checked = !!settings.dynamicStyleFluid;
        document.getElementById('tool-ds-unique').checked = !!settings.dynamicStyleUnique;

        this.renderError();
        this.renderLogs();
    }

    async ensurePolicyLoaded() {
        if (this.policy && this.defaultTokenizeBridge) {
            return { policy: this.policy, defaultTokenizeBridge: this.defaultTokenizeBridge };
        }
        if (!this.policyPromise) {
            this.policyPromise = (async () => {
                // Add a version/timestamp query string to permanently bypass disk/SW cache:
                const mod = await import(`../op4na/op3na.js?v=${Date.now()}`);
                this.policy = new mod.Op3naPolicy();
                await this.policy.init();
                this.defaultTokenizeBridge = mod.defaultTokenizeBridge;
                return { policy: this.policy, defaultTokenizeBridge: this.defaultTokenizeBridge };
            })().catch(err => {
                this.policyPromise = null;
                throw err;
            });
        }
        return this.policyPromise;
    }

    extractStoryContext() {
        const history = this.app.state.history || [];
        const charsRatio = parseFloat(settings.charsPerToken) || 4.0;
        const maxTokens = Math.min(32000, Math.max(64, parseInt(settings.dynamicStyleContextTokens, 10) || 1000));
        const maxChars = Math.floor(maxTokens * charsRatio);

        const chunks = [];
        let totalChars = 0;

        for (let i = history.length - 1; i >= 0; i--) {
            const msg = history[i];
            if (!msg || msg.isHidden || msg.role !== 'assistant') continue;

            // Rule: If a user message includes "OOC:", exclude the following Assistant message.
            let excludeByOOC = false;
            for (let j = i - 1; j >= 0; j--) {
                const prev = history[j];
                if (prev.role === 'assistant') break;
                if (prev.role === 'user') {
                    const userText = this.app.state.getContent(j) || '';
                    if (/\booc\s*:/i.test(userText)) {
                        excludeByOOC = true;
                    }
                    break;
                }
            }
            if (excludeByOOC) continue;

            let content = this.app.state.getContent(i) || '';
            // Rule: Exclude markdown code blocks from Assistant messages.
            content = content.replace(/```[\s\S]*?```/g, '');
            content = content.replace(/\n{3,}/g, '\n\n').trim();
            if (!content) continue;

            const sepCost = chunks.length > 0 ? 2 : 0;
            const remaining = maxChars - totalChars - sepCost;
            if (remaining <= 0) break;

            if (content.length <= remaining) {
                chunks.unshift(content);
                totalChars += content.length + sepCost;
            } else {
                let sliced = content.slice(-remaining);
                const firstSpace = sliced.search(/\s/);
                if (firstSpace > 0 && firstSpace < 40) {
                    sliced = sliced.slice(firstSpace + 1);
                }
                sliced = sliced.trim();
                if (sliced) {
                    chunks.unshift(sliced);
                }
                break;
            }
        }

        return chunks.join('\n\n');
    }

    formatStyleTag(result) {
        if (!result) return '';
        const mode = settings.dynamicStyleTagFormat || 'both';
        const parts = [];

        if (mode === 'scene') {
            if (result.scene) parts.push(result.scene);
        } else if (mode === 'inject') {
            if (result.inject) parts.push(result.inject);
        } else {
            if (result.scene) parts.push(result.scene);
            if (result.inject) parts.push(result.inject);
        }

        return parts.length > 0 ? `[ Style: ${parts.join(', ')} ]` : '';
    }

    async runPrediction({ isTest = false } = {}) {
        this.lastError = null;
        const contextText = this.extractStoryContext();

        if (!contextText) {
            if (isTest) {
                this.lastError = 'No eligible Assistant prose found in current history.';
                this.renderError();
            }
            return null;
        }

        try {
            const { policy, defaultTokenizeBridge } = await this.ensurePolicyLoaded();
            const result = await policy.predict(contextText, defaultTokenizeBridge, {
                fluid: !!settings.dynamicStyleFluid,
                unique: !!settings.dynamicStyleUnique,
                dgp: true
            });

            const tagString = this.formatStyleTag(result);

            this.logs.unshift({
                timestamp: Date.now(),
                isTest,
                error: null,
                tagString,
                scene: result.scene || '',
                inject: result.inject || '',
                gap: result.gap,
                inputChars: contextText.length,
                inputSnippet: contextText.slice(-160)
            });
            if (this.logs.length > this.maxLogs) this.logs.length = this.maxLogs;

            this.renderError();
            this.renderLogs();

            return { tagString, result, contextText };
        } catch (err) {
            const errMsg = err?.message || String(err);
            this.lastError = `Dynamic Style Error: ${errMsg}`;
            console.error(this.lastError, err);

            this.logs.unshift({
                timestamp: Date.now(),
                isTest,
                error: errMsg,
                tagString: '',
                scene: '',
                inject: '',
                gap: null,
                inputChars: contextText.length,
                inputSnippet: contextText.slice(-160)
            });
            if (this.logs.length > this.maxLogs) this.logs.length = this.maxLogs;

            this.renderError();
            this.renderLogs();
            return null;
        }
    }

    async testCurrentContext() {
        const btn = document.getElementById('btn-tool-ds-test');
        const box = document.getElementById('tool-ds-test-result');
        const origLabel = btn.textContent;

        btn.disabled = true;
        btn.textContent = 'Running...';
        box.classList.add('hidden');

        try {
            const res = await this.runPrediction({ isTest: true });
            if (!res) return;

            const charsRatio = parseFloat(settings.charsPerToken) || 4.0;
            const estTokens = Math.ceil(res.contextText.length / charsRatio);
            const gapStr = res.result.gap !== null && res.result.gap !== undefined
                ? res.result.gap.toFixed(3)
                : 'N/A';

            box.innerHTML = '';

            const lineTag = document.createElement('div');
            const strongTag = document.createElement('strong');
            strongTag.textContent = 'Injected Line: ';
            const spanTag = document.createElement('span');
            spanTag.className = 'ds-log-tag';
            spanTag.textContent = res.tagString || '(empty)';
            lineTag.appendChild(strongTag);
            lineTag.appendChild(spanTag);

            const lineMeta = document.createElement('div');
            lineMeta.style.color = 'var(--text-muted)';
            lineMeta.textContent = `Scene: "${res.result.scene || '-'}" • Inject: "${res.result.inject || '-'}" • Gap: ${gapStr} • Input: ${res.contextText.length} chars (~${estTokens}t)`;

            const preview = document.createElement('div');
            preview.className = 'ds-test-preview';
            preview.textContent = res.contextText;

            box.appendChild(lineTag);
            box.appendChild(lineMeta);
            box.appendChild(preview);
            box.classList.remove('hidden');
        } finally {
            btn.disabled = false;
            btn.textContent = origLabel;
        }
    }

    renderError() {
        const banner = document.getElementById('tool-ds-error');
        if (!banner) return;
        if (this.lastError) {
            banner.textContent = this.lastError;
            banner.classList.remove('hidden');
        } else {
            banner.textContent = '';
            banner.classList.add('hidden');
        }
    }

    renderLogs() {
        const container = document.getElementById('tool-ds-log');
        const countEl = document.getElementById('tool-ds-log-count');
        if (!container) return;

        if (countEl) {
            countEl.textContent = `${this.logs.length} ${this.logs.length === 1 ? 'entry' : 'entries'}`;
        }

        container.innerHTML = '';
        if (this.logs.length === 0) {
            const empty = document.createElement('div');
            empty.style.color = 'var(--text-muted)';
            empty.style.fontSize = '0.85em';
            empty.style.textAlign = 'center';
            empty.style.padding = '12px';
            empty.textContent = 'No inferences recorded yet.';
            container.appendChild(empty);
            return;
        }

        this.logs.forEach(entry => {
            const card = document.createElement('div');
            card.className = `ds-log-item${entry.error ? ' ds-log-error' : ''}`;

            const header = document.createElement('div');
            header.className = 'ds-log-header';
            const timeStr = new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            const modeBadge = entry.isTest ? 'Test' : 'Send';
            const gapStr = entry.gap !== null && entry.gap !== undefined ? ` • gap ${entry.gap.toFixed(2)}` : '';
            header.textContent = `${timeStr} [${modeBadge}] • ${entry.inputChars} chars${gapStr}`;
            card.appendChild(header);

            if (entry.error) {
                const errLine = document.createElement('div');
                errLine.style.color = 'var(--danger)';
                errLine.textContent = `Error: ${entry.error}`;
                card.appendChild(errLine);
            } else {
                const tagLine = document.createElement('div');
                tagLine.className = 'ds-log-tag';
                tagLine.textContent = entry.tagString || '(no tags predicted)';
                card.appendChild(tagLine);

                const detailLine = document.createElement('div');
                detailLine.style.fontSize = '0.85em';
                detailLine.style.color = 'var(--text-muted)';
                detailLine.textContent = `Scene: ${entry.scene || '-'} | Inject: ${entry.inject || '-'}`;
                card.appendChild(detailLine);
            }

            const snippet = document.createElement('div');
            snippet.className = 'ds-log-snippet';
            snippet.title = entry.inputSnippet;
            snippet.textContent = `...${entry.inputSnippet.replace(/\n+/g, ' ')}`;
            card.appendChild(snippet);

            container.appendChild(card);
        });
    }
}