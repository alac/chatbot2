// op3na.mjs - Standalone Op3na DSP Policy Engine (Interface & Wrapper)

import { PreTrainedTokenizer  } from "@huggingface/transformers";
import { OP3NA_MODEL_BYTES } from "../op4na/model.js?v=5";
import {
    FEAT_BUF_LEN,
    decodeModelBytes,
    parseModel,
    normalizeStoryText,
    cleanContextForTokenizer,
    extractFeatures,
    inferPolicy,
    injectStyleTags,
} from "../op4na/engine.js?v=5";

// Lazy-load tokenizers once to avoid top-level await lockups in non-ESM environments
let glmTok = null;
let kayraTok = null;

/**
 * Default bridge: extracts the last 512 tokens using the GLM-4.6 vocabulary,
 * decodes them to text, and re-encodes them into Nerdstash-v2 token IDs.
 *
 * @param {string} cleanedText Cleaned context text with style & chat tags removed.
 * @returns {Promise<number[]>} Array of Nerdstash-v2 token IDs (0..65535).
 */
export async function defaultTokenizeBridge(cleanedText) {
    if (!kayraTok) {
        const tokenizerUrl = new URL('./nerdstash-v2/tokenizer.json', import.meta.url).href;
        const resp = await fetch(tokenizerUrl);
        const tokenizerJson = await resp.json();
        kayraTok = new PreTrainedTokenizer (tokenizerJson, {});
    }

    // Slice roughly the last ~2,500 characters (~500-600 tokens)
    const recentText = cleanedText.length > 3000 ? cleanedText.slice(-3000) : cleanedText;
    
    // Encode directly to Nerdstash-v2 IDs and take the trailing 512 tokens
    const ids = kayraTok.encode(recentText, { add_special_tokens: false });
    return ids.length > 512 ? ids.slice(-512) : ids;
}

// ============================================================================
// Types & Annotations
// ============================================================================

/**
 * @typedef {Object} Op3naOptions
 * @property {boolean} [fluid=false]
 *   Increases variety and narrative flow across turns.
 * @property {boolean} [unique=false]
 *   Penalizes cliché and high-frequency style tags to encourage rare tropes.
 * @property {boolean} [dgp=true]
 *   Dynamic Generation Preset. If true, outputs dynamic temperature, top_p, and min_p.
 *   If false, sampler fields will be `null`.
 */

/**
 * @typedef {Object} Op3naResult
 * @property {number[]} ids
 *   Raw internal IDs of the 4 chosen style tags: [tag0, tag1, tag2, tag3].
 *   Slot 0-1 are immediate/inject tags; Slot 2-3 are scene/ambient tags.
 *
 * @property {string} inject
 *   Immediate pacing/style tags for the upcoming sentence/paragraph
 *   (e.g., "fast-paced, dialogue-heavy").
 *
 * @property {string} scene
 *   Broader ambient/setting tags for the scene background
 *   (e.g., "dark atmosphere, rainy").
 *
 * @property {string} steeredText
 *   READY-TO-USE PROMPT: Your input story text with `[ Style: <scene> ]` inserted
 *   ~3 lines back and `[ Style: <inject> ]` inserted right before the final line.
 *   --> SEND THIS directly as the story/assistant context to your LLM.
 *
 * @property {number|null} gap
 *   Model prediction entropy/uncertainty metric. Lower values indicate high confidence;
 *   higher values indicate ambiguous or branching story paths.
 *
 * @property {number|null} temperature
 *   Suggested high-entropy temperature (quantized to 3, 4, 5, 6, or 7).
 *   --> PASS TO LLM SAMPLER: only if your backend applies temperature BEFORE min_p!
 *
 * @property {number|null} top_p
 *   Suggested Top-P cutoff (quantized to 0.5, 0.65, 0.8, or 0.95).
 *   --> PASS TO LLM SAMPLER.
 *
 * @property {number|null} min_p
 *   Suggested Min-P cutoff (computed as Math.exp(-gap / temperature)).
 *   --> PASS TO LLM SAMPLER.
 *   *CAUTION*: If your backend applies min_p BEFORE temperature, use Math.exp(-gap)
 *   instead (~0.05..0.25) to avoid over-truncating candidates.
 */

// ============================================================================
// Public Wrapper Class
// ============================================================================

export class Op3naPolicy {
    /**
     * Initializes the policy model and allocates reusable working buffers.
     *
     * @param {string} [modelBytesStr=OP3NA_MODEL_BYTES] Base85/Base64 compressed model string.
     * @param {Object} [options={}]
     * @param {boolean} [options.skipSampler=false] Set true to skip loading sampler regression weights.
     */
    constructor(modelBytesStr = OP3NA_MODEL_BYTES, options = {}) {
        this.modelBytesStr = modelBytesStr;
        this.options = options;
        this.model = null;
        this.buf = null;
    }

    async init() {
        if (this.model) return this;
        if (!this.modelBytesStr || this.modelBytesStr === "PASTE_MODEL_BYTES_HERE") {
            throw new Error("Missing OP3NA_MODEL_BYTES. Ensure model.js contains the model string.");
        }
        const raw = await decodeModelBytes(this.modelBytesStr);
        this.model = parseModel(raw, this.options);

        // Pre-allocated static buffers to avoid GC pressure during inference loops
        this.buf = {
            table: this.model.remap,
            idx: new Int32Array(FEAT_BUF_LEN),
            val: new Float32Array(Math.max(1, this.model.basis || 1) * FEAT_BUF_LEN),
            h: new Float32Array(this.model.dim),
            state: new Float32Array(this.model.dim),
            state2: new Float32Array(this.model.dim),
            used: new Uint8Array(this.model.nTags + 1),
        };
        return this;
    }

    /**
     * Analyzes story/dialogue context and predicts style steering tags + dynamic decoding parameters.
     *
     * @param {string} storyText
     *   The raw story or roleplay buffer. For chatbots, this should be the running prose/dialogue
     *   history (or the assistant turn being continued). Chat markup (<|user|>, <think>, etc.)
     *   will be automatically stripped for feature extraction while preserving story content.
     *
     * @param {(cleanedText: string) => Promise<number[]>|number[]} [tokenizeBridgeFn=defaultTokenizeBridge]
     *   Callback that encodes the last 512 GLM-4.6 tokens into Nerdstash-v2 token IDs.
     *
     * @param {Op3naOptions} [options={}]
     *   Policy steering flags (`fluid`, `unique`, `dgp`).
     *
     * @returns {Promise<Op3naResult>}
     *
     * @example
     * const policy = new Op3naPolicy();
     * const result = await policy.predict(storyBuffer, defaultTokenizeBridge, { dgp: true });
     *
     * // 1. Use the pre-injected prompt:
     * llmPayload.prompt = result.steeredText;
     *
     * // 2. Apply dynamic decoding parameters:
     * if (result.temperature !== null) {
     *   llmPayload.temperature = result.temperature;
     *   llmPayload.top_p = result.top_p;
     *   llmPayload.min_p = result.min_p;
     * }
     */
    async predict(storyText, tokenizeBridgeFn = defaultTokenizeBridge, options = {}) {
        if (!this.model) await this.init();
        // 1. Clean story formatting (strip existing [ Style: ... ] tags, normalize whitespace/quotes)
        // 1. Clean story formatting (strip existing [ Style: ... ] tags, normalize whitespace/quotes)
        const normalized = normalizeStoryText(storyText);
        const forModel = normalized.includes("\n") ? normalized : `***\n${normalized}`;

        // 2. Remove assistant/system chat framing & thinking blocks for feature extraction
        const cleaned = cleanContextForTokenizer(forModel);

        // 3. Extract n-gram and morphological features across Nerdstash-v2 token IDs
        const nerdstashIds = await tokenizeBridgeFn(cleaned);
        const nBag = extractFeatures(nerdstashIds, this.buf.table, this.buf.idx, this.buf.val);

        // 4. Run trunk and 4-slot sequential tag policy + DGP regressions
        const res = inferPolicy(this.model, this.buf, nBag, options);

        // 5. Return predicted tags, parameters, and pre-formatted steered text
        return {
            ...res,
            steeredText: injectStyleTags(forModel, res.scene, res.inject),
        };
    }
}