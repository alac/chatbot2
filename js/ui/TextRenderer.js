// BEGIN FILE: js/ui/TextRenderer.js
import { settings } from '../state/AppSettings.js';

// Tags that must never pass through as raw HTML regardless of context. They are
// escaped to visible text instead (DOMPurify would strip them anyway, but
// escaping keeps them readable and stops ADD_TAGS from re-enabling them).
const ALWAYS_ESCAPE = new Set([
    'script', 'iframe', 'object', 'embed', 'link', 'meta', 'base',
    'form', 'noscript', 'template', 'style',
]);

export class TextRenderer {
    static TAG_NAME_RE() {
        return /<\/?([a-zA-Z][\w:-]*)[^>]*?>/g;
    }

    /** Tag vocabulary present in a message's raw content, e.g. <action>, </thought>. */
    static collectTagNames(content) {
        const names = new Set();
        const re = TextRenderer.TAG_NAME_RE();
        for (const m of (content || '').matchAll(re)) {
            names.add(m[1].toLowerCase());
        }
        return names;
    }

    /**
     * Tag vocabulary established by the nearest preceding user turn (ignoring
     * visibility and aggregation remapping — those shift over time and would
     * make the decision unstable across re-renders).
     */
    static priorUserTagSet(history, index) {
        if (!Array.isArray(history)) return new Set();
        for (let i = index - 1; i >= 0; i--) {
            const t = history[i];
            if (!t || t.role !== 'user') continue;
            const d = t.drafts?.[t.activeDraftIndex ?? 0];
            return TextRenderer.collectTagNames(d?.content || '');
        }
        return new Set();
    }

    /**
     * Full render decision.
     *
     * Inline HTML is ON by default (SillyTavern-style): assistant output may
     * contain real markup and it renders after sanitization. The previous user
     * message's tag vocabulary is an ESCAPE HATCH, not a trigger: if the user
     * wrote "wrap the change in <edit>", those <edit> tags stay escaped as
     * visible text instead of being interpreted as HTML.
     *
     * ctx = { history, index } | null — callers without turn context (e.g. the
     * trash explorer) simply get no escape hatch.
     */
    static resolveRenderMode(content, draftOverride, ctx = null) {
        const mode = { useMarkdown: false, escapeTags: new Set() };

        // 1. Manual Ⓜ️ override always wins
        if (draftOverride !== undefined && draftOverride !== null) {
            mode.useMarkdown = !!draftOverride;
            return mode;
        }

        // 2. Inline HTML / markdown is default-on; the global setting gates it.
        mode.useMarkdown = settings.renderMarkdown;

        // 3. Escape hatch: tags the previous user message declared are workflow
        //    XML, not HTML — they stay as raw text.
        if (mode.useMarkdown && ctx) {
            mode.escapeTags = TextRenderer.priorUserTagSet(ctx.history, ctx.index);
        }
        return mode;
    }

    static shouldUseMarkdown(content, draftOverride, ctx = null) {
        return TextRenderer.resolveRenderMode(content, draftOverride, ctx).useMarkdown;
    }

    /**
     * Tags in `content` that should render as real HTML (i.e. not escaped).
     * Inline HTML is an assistant-message feature; user/system/aggregation turns
     * keep their tags visible as text.
     */
    static passthroughTags(content, mode, role = 'assistant') {
        const out = new Set();
        if (!mode.useMarkdown || role !== 'assistant') return out;
        for (const tag of TextRenderer.collectTagNames(content || '')) {
            if (!mode.escapeTags.has(tag) && !ALWAYS_ESCAPE.has(tag)) out.add(tag);
        }
        return out;
    }

    static setNodeContent(node, content, draft, isWithinHighlightRange = false, ctx = null) {
        const mode = TextRenderer.resolveRenderMode(content, draft?.markdownOverride, ctx);
        const useMarkdown = mode.useMarkdown;
        const role = ctx?.history?.[ctx.index]?.role || 'assistant';
        const passthrough = TextRenderer.passthroughTags(content, mode, role);

        // 1. Get raw tokens via AST to maintain a 1:1 mapping with Surgical Edit
        const tokens = marked.lexer(content || '');
        let finalHtml = '';

        tokens.forEach((token, idx) => {
            // 2. Global Visual Regexes applied to the token's exact raw text
            let processed = settings.applyRegexes(token.raw, 'visually');

            // 3. Stash raw HTML blocks (used by AI Edits). Sanitized individually
            //    because each <html> block is self-contained.
            let htmlBlocks = [];
            processed = processed.replace(/<html>([\s\S]*?)<\/html>/gi, (m, inner) => {
                const clean = window.DOMPurify ? window.DOMPurify.sanitize(inner) : inner;
                htmlBlocks.push(clean);
                return `%%HTML_BLOCK_${idx}_${htmlBlocks.length - 1}%%`;
            });

            // 4. Escape everything that is not a passthrough tag.
            processed = processed.replace(/<(\/?)([a-zA-Z][\w:-]*)([^>]*)>/g, (m, slash, name, attrs) => {
                return passthrough.has(name.toLowerCase())
                    ? m
                    : '&lt;' + slash + name + attrs + '&gt;';
            });

            // 5. Markdown Rendering per block
            let blockHtml;
            if (useMarkdown) {
                blockHtml = marked.parse(processed);
            } else {
                blockHtml = processed.replace(/\n/g, '<br>');
            }

            // 6. Restore HTML Blocks
            htmlBlocks.forEach((block, i) => {
                blockHtml = blockHtml.replace(`%%HTML_BLOCK_${idx}_${i}%%`, block);
            });

            // 7. Emit a sentinel, not a wrapper. Markup that spans several AST
            //    tokens must be parsed as ONE document, otherwise tags left open
            //    at a block boundary get auto-closed and nesting breaks. The
            //    per-token .md-block wrappers are created after parsing (see
            //    splitBlockSentinels), so the 1:1 AST mapping is preserved.
            finalHtml += `<div data-md-split="${idx}"></div>${blockHtml}`;
        });

        // 8. Sanitize the whole message once so multi-token markup is parsed as a
        //    single well-formed document and dangerous content is stripped.
        if (window.DOMPurify && passthrough.size) {
            finalHtml = window.DOMPurify.sanitize(finalHtml, {
                ADD_TAGS: [...passthrough],
                ADD_ATTR: ['class', 'style'],
            });
        }

        if (useMarkdown) {
            node.classList.add('markdown-body');
        } else {
            node.classList.remove('markdown-body');
        }

        node.innerHTML = finalHtml;
        TextRenderer.splitBlockSentinels(node);

        // 9. Apply Slop Highlighting safely on rendered DOM text nodes
        if (isWithinHighlightRange && settings.highlightEnabled && settings.highlightList.trim()) {
            TextRenderer.applySlopHighlighting(node);
        }

        // 10. Inject Code Block Copy Buttons
        const preElements = node.querySelectorAll('pre');
        preElements.forEach(pre => {
            if (pre.parentElement.classList.contains('code-block-wrapper')) return;
            
            const wrapper = document.createElement('div');
            wrapper.className = 'code-block-wrapper';
            pre.parentNode.insertBefore(wrapper, pre);
            
            const topBar = document.createElement('div');
            topBar.className = 'code-top-bar';
            
            const copyBtn = document.createElement('button');
            copyBtn.className = 'code-copy-btn';
            copyBtn.title = 'Copy code';
            copyBtn.innerHTML = '📋';
            copyBtn.addEventListener('click', () => {
                const code = pre.innerText || pre.textContent;
                navigator.clipboard.writeText(code).then(() => {
                    copyBtn.innerHTML = '✅';
                    setTimeout(() => copyBtn.innerHTML = '📋', 2000);
                });
            });
            
            topBar.appendChild(copyBtn);
            wrapper.appendChild(topBar);
            wrapper.appendChild(pre);
        });
    }

    /**
     * Turn `[data-md-split="N"]` sentinels into per-token `.md-block` wrappers.
     * Runs after the message HTML has been parsed as one document. Nodes are
     * moved until the next *sibling* sentinel, which keeps nested markup intact
     * (e.g. an outer <div> whose children arrived in later AST tokens).
     */
    static splitBlockSentinels(node) {
        const sentinels = [...node.querySelectorAll('[data-md-split]')];
        for (const sentinel of sentinels) {
            const raw = sentinel.getAttribute('data-md-split');
            if (!/^\d+$/.test(raw)) { sentinel.remove(); continue; }

            const wrapper = document.createElement('div');
            wrapper.className = 'md-block';
            wrapper.dataset.blockIdx = raw;
            sentinel.parentNode.insertBefore(wrapper, sentinel);

            let next = sentinel.nextSibling;
            while (next) {
                if (next.nodeType === 1 && next.hasAttribute('data-md-split')) break;
                const after = next.nextSibling;
                wrapper.appendChild(next);
                next = after;
            }
            sentinel.remove();
        }
    }

    static applySlopHighlighting(containerNode) {
        const lines = settings.highlightList.split('\n').map(l => l.trim()).filter(l => l);
        if (lines.length === 0) return;

        const regexes = [];
        for (const line of lines) {
            try {
                const match = line.match(/^\/(.+)\/([a-z]*)$/i);
                if (match) {
                    const flags = match[2].includes('g') ? match[2] : match[2] + 'g';
                    regexes.push(new RegExp(match[1], flags));
                } else {
                    const escaped = line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    regexes.push(new RegExp(escaped, 'gi'));
                }
            } catch (e) {}
        }
        if (regexes.length === 0) return;

        const walker = document.createTreeWalker(containerNode, NodeFilter.SHOW_TEXT, null);
        const textNodes = [];
        let currentNode;
        while ((currentNode = walker.nextNode())) {
            const parentTag = currentNode.parentElement ? currentNode.parentElement.tagName.toLowerCase() : '';
            if (parentTag === 'code' || parentTag === 'pre' || parentTag === 'mark') continue;
            if (currentNode.nodeValue.trim().length > 0) {
                textNodes.push(currentNode);
            }
        }

        for (const textNode of textNodes) {
            let text = textNode.nodeValue;
            let hasMatch = false;
            for (const re of regexes) {
                re.lastIndex = 0;
                if (re.test(text)) {
                    hasMatch = true;
                    break;
                }
            }
            if (!hasMatch) continue;

            let safeText = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            for (const re of regexes) {
                re.lastIndex = 0;
                safeText = safeText.replace(re, (m) => `<mark style="background:${settings.highlightBg}; color:${settings.highlightFg};">${m}</mark>`);
            }

            const tempSpan = document.createElement('span');
            tempSpan.innerHTML = safeText;

            const parent = textNode.parentNode;
            if (parent) {
                while (tempSpan.firstChild) {
                    parent.insertBefore(tempSpan.firstChild, textNode);
                }
                parent.removeChild(textNode);
            }
        }
    }
}
// END FILE: js/ui/TextRenderer.js