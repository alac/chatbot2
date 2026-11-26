// op3na.mjs - Standalone Op3na DSP Policy Engine

import { OP3NA_MODEL_BYTES } from './model.js';
import { FEAT_BUF_LEN, decodeModelBytes, parseModel, normalizeStoryText, cleanContextForTokenizer, extractFeatures, inferPolicy, injectStyleTags } from './engine.js'
import { AutoTokenizer } from "@huggingface/transformers";
import { Op3naPolicy } from "./op3na.mjs";

const glmTok = await AutoTokenizer.from_pretrained("zai-org/GLM-4.6");
const kayraTok = await AutoTokenizer.from_pretrained("NovelAI/nerdstash-tokenizer-v2");

async function tokenizeBridge(cleanedText) {
    // 1. Take last 512 GLM-4.6 tokens (matches Ir() in Op3na)
    const glmIds = glmTok.encode(cleanedText.slice(-12000), { add_special_tokens: false });
    const tail512 = glmIds.slice(-512);
    const tailText = glmTok.decode(tail512, { skip_special_tokens: false });

    // 2. Re-encode with Nerdstash-v2 for the NLS4 remap table
    return kayraTok.encode(tailText, { add_special_tokens: false });
}

// ============================================================================
// 8. Public Wrapper Class
// ============================================================================
export class Op3naPolicy {
    constructor(modelBytesStr = OP3NA_MODEL_BYTES, options = {}) {
        if (!modelBytesStr || modelBytesStr === "PASTE_MODEL_BYTES_HERE") {
            throw new Error("Paste MODEL_BYTES from Op3na-v1.1.1.naiscript.txt before initializing.");
        }
        const raw = decodeModelBytes(modelBytesStr);
        this.model = parseModel(raw, options);
        this.buf = {
            table: this.model.remap,
            idx: new Int32Array(FEAT_BUF_LEN),
            val: new Float32Array(Math.max(1, this.model.basis || 1) * FEAT_BUF_LEN),
            h: new Float32Array(this.model.dim),
            state: new Float32Array(this.model.dim),
            state2: new Float32Array(this.model.dim),
            used: new Uint8Array(this.model.nTags + 1),
        };
    }

    /**
     * @param {string} storyText - Raw story / conversation context
     * @param {(cleanedText: string) => Promise<number[]> | number[]} tokenizeBridgeFn
     *   Must return Nerdstash-v2 token IDs for the last 512 GLM-4.6 tokens of `cleanedText`
     * @param {{ fluid?: boolean, unique?: boolean, dgp?: boolean }} options
     */
    async predict(storyText, tokenizeBridgeFn = tokenizeBridge, options = {}) {
        const normalized = normalizeStoryText(storyText);
        const forModel = normalized.includes("\n") ? normalized : `***\n${normalized}`;
        const cleaned = cleanContextForTokenizer(forModel);
        const nerdstashIds = await tokenizeBridgeFn(cleaned);
        const nBag = extractFeatures(nerdstashIds, this.buf.table, this.buf.idx, this.buf.val);
        const res = inferPolicy(this.model, this.buf, nBag, options);
        return {
            ...res,
            steeredText: injectStyleTags(forModel, res.scene, res.inject),
        };
    }
}
