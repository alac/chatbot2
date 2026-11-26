// ============================================================================
// 1. Constants
// ============================================================================
const GLM_CTX_TOKENS = 512; // ce
const BAG_MAX_TOKENS = 1024; // ue
export const FEAT_BUF_LEN = BAG_MAX_TOKENS + 8; // fe (1032)
const REMAP_SIZE = 65544; // ge (65536 vocab + 8 special buckets)
const UNK_SENTINEL = 65535; // Ce
const MAX_BASIS = 8; // gn
const NUM_SLOTS = 4; // pn

const FLAG_UPPER = 1;
const FLAG_PREFIX = 2;
const FLAG_PLURAL = 4;
const FLAG_3SG = 8;
const FLAG_PAST = 16;
const FLAG_PROG = 32;
const FLAG_PART = 64;
const FLAG_NONASCII = 128;

const NLS2_MAGIC = "NLS2";
const NLS3_MAGIC = "NLS3";
const NLS4_MAGIC = "NLS4";

const TEMP_GRID = [3, 4, 5, 6, 7];
const TOP_P_GRID = [0.5, 0.65, 0.8, 0.95];
const MIN_GAP = 0.4;

const CHAT_MARKERS = ["<|assistant|>", "<|user|>", "<|system|>", "<sop>", "<think>", "[gMASK]"];
const THINK_CLOSE = "</think>";

// ============================================================================
// 2. Binary Decoders (Base85, Base64, Zlib Inflate, UTF-8)
// ============================================================================
const B85_ALPHABET =
    "!$%&()+,-./0123456789:;<=>@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]_`abcdefghijklmnopqrstuvwxyz{}";
const B85_LUT = (() => {
    const t = new Int16Array(128).fill(0);
    for (let i = 0; i < 85; i += 1) t[B85_ALPHABET.charCodeAt(i)] = i + 1;
    t[126] = t[64]; // '~' -> '@'
    return t;
})();

function decodeBase85(str) {
    const rem = str.length % 5;
    if (rem === 1) throw new Error("Invalid Base85 length");
    const outLen = 4 * Math.floor(str.length / 5) + (rem === 0 ? 0 : rem - 1);
    const out = new Uint8Array(outLen);
    let i = 0;
    let o = 0;

    while (i + 5 <= str.length) {
        const c0 = str.charCodeAt(i);
        const c1 = str.charCodeAt(i + 1);
        const c2 = str.charCodeAt(i + 2);
        const c3 = str.charCodeAt(i + 3);
        const c4 = str.charCodeAt(i + 4);
        if ((c0 | c1 | c2 | c3 | c4) >= 128) throw new Error("Invalid Base85 char");
        const v0 = B85_LUT[c0];
        const v1 = B85_LUT[c1];
        const v2 = B85_LUT[c2];
        const v3 = B85_LUT[c3];
        const v4 = B85_LUT[c4];
        if (!(v0 && v1 && v2 && v3 && v4)) throw new Error("Invalid Base85 char");
        const acc = 85 * (85 * (85 * (85 * (v0 - 1) + (v1 - 1)) + (v2 - 1)) + (v3 - 1)) + (v4 - 1);
        out[o] = acc >>> 24;
        out[o + 1] = (acc >>> 16) & 255;
        out[o + 2] = (acc >>> 8) & 255;
        out[o + 3] = acc & 255;
        o += 4;
        i += 5;
    }

    const tail = str.length - i;
    if (tail > 0) {
        let acc = 0;
        for (let k = 0; k < tail; k += 1) {
            const c = str.charCodeAt(i + k);
            const v = c < 128 ? B85_LUT[c] : 0;
            if (!v) throw new Error("Invalid Base85 char");
            acc = 85 * acc + (v - 1);
        }
        const bytes = tail - 1;
        for (let k = bytes - 1; k >= 0; k -= 1) {
            out[o + k] = acc & 255;
            acc = Math.floor(acc / 256);
        }
    }
    return out;
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LUT = (() => {
    const t = new Int8Array(128).fill(-1);
    for (let i = 0; i < 64; i += 1) t[B64_ALPHABET.charCodeAt(i)] = i;
    return t;
})();

function decodeBase64(str) {
    let len = str.length;
    while (len > 0 && str[len - 1] === "=") len -= 1;
    const rem = len % 4;
    if (rem === 1) throw new Error("Invalid Base64 length");
    const out = new Uint8Array(3 * (len >> 2) + (rem === 2 ? 1 : rem === 3 ? 2 : 0));
    let o = 0;
    for (let i = 0; i < len; i += 4) {
        const a = str.charCodeAt(i) < 128 ? B64_LUT[str.charCodeAt(i)] : -1;
        const b = str.charCodeAt(i + 1) < 128 ? B64_LUT[str.charCodeAt(i + 1)] : -1;
        const c = i + 2 < len ? B64_LUT[str.charCodeAt(i + 2)] : -1;
        const d = i + 3 < len ? B64_LUT[str.charCodeAt(i + 3)] : -1;
        if (a < 0 || b < 0) throw new Error("Invalid Base64 char");
        out[o++] = (a << 2) | (b >> 4);
        if (c >= 0) out[o++] = ((15 & b) << 4) | (c >> 2);
        if (d >= 0) out[o++] = ((3 & c) << 6) | d;
    }
    return out;
}

function buildHuffLut(lengths) {
    let maxBits = 0;
    for (let i = 0; i < lengths.length; i += 1) {
        if (lengths[i] > maxBits) maxBits = lengths[i];
    }
    if (maxBits === 0) return { lut: new Uint16Array(1), maxBits: 0 };
    const counts = new Int32Array(maxBits + 1);
    for (let i = 0; i < lengths.length; i += 1) {
        if (lengths[i] > 0) counts[lengths[i]] += 1;
    }
    const nextCode = new Int32Array(maxBits + 1);
    let code = 0;
    for (let b = 1; b <= maxBits; b += 1) {
        code = (code + counts[b - 1]) << 1;
        nextCode[b] = code;
    }
    const size = 1 << maxBits;
    const lut = new Uint16Array(size);
    for (let sym = 0; sym < lengths.length; sym += 1) {
        const len = lengths[sym];
        if (len > 0) {
            const c = nextCode[len]++;
            let rev = 0;
            for (let b = 0; b < len; b += 1) rev = (rev << 1) | ((c >>> b) & 1);
            const entry = (len << 9) | sym;
            const step = 1 << len;
            for (let idx = rev; idx < size; idx += step) lut[idx] = entry;
        }
    }
    return { lut, maxBits };
}

const LEN_BASE = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
let fixedLit = null;
let fixedDist = null;

function getFixedTables() {
    if (!fixedLit) {
        const lit = new Array(288);
        for (let i = 0; i < 144; i++) lit[i] = 8;
        for (let i = 144; i < 256; i++) lit[i] = 9;
        for (let i = 256; i < 280; i++) lit[i] = 7;
        for (let i = 280; i < 288; i++) lit[i] = 8;
        fixedLit = buildHuffLut(lit);
        fixedDist = buildHuffLut(new Array(30).fill(5));
    }
    return { lit: fixedLit, dist: fixedDist };
}

function inflateZlib(src) {
    if (src.length < 6) throw new Error("Truncated zlib stream");
    if ((src[0] & 15) !== 8 || ((src[0] << 8) | src[1]) % 31 !== 0) {
        throw new Error("Invalid zlib header");
    }
    const data = src.subarray(2);
    let pos = 0;
    let bitBuf = 0;
    let bitCnt = 0;

    const readBits = (n) => {
        while (bitCnt < n) {
            if (pos >= data.length) throw new Error("Unexpected EOF");
            bitBuf |= data[pos++] << bitCnt;
            bitCnt += 8;
        }
        const v = bitBuf & ((1 << n) - 1);
        bitBuf >>>= n;
        bitCnt -= n;
        return v;
    };

    const readSym = (tbl) => {
        const mb = tbl.maxBits;
        while (bitCnt < mb && pos < data.length) {
            bitBuf |= data[pos++] << bitCnt;
            bitCnt += 8;
        }
        const e = tbl.lut[bitBuf & ((1 << mb) - 1)];
        const len = e >>> 9;
        if (len === 0 || bitCnt < len) throw new Error("Invalid Huffman code");
        bitBuf >>>= len;
        bitCnt -= len;
        return e & 511;
    };

    let out = new Uint8Array(Math.max(65536, Math.min(3 << 20, 2 * src.length)));
    let outLen = 0;
    const ensure = (need) => {
        if (outLen + need <= out.length) return;
        let cap = out.length * 2;
        while (cap < outLen + need) cap *= 2;
        const next = new Uint8Array(cap);
        next.set(out.subarray(0, outLen));
        out = next;
    };

    let bfinal = 0;
    do {
        bfinal = readBits(1);
        const btype = readBits(2);
        if (btype === 0) {
            pos -= bitCnt >> 3;
            bitBuf = 0;
            bitCnt = 0;
            const len = data[pos] | (data[pos + 1] << 8);
            const nlen = data[pos + 2] | (data[pos + 3] << 8);
            if ((len ^ 65535) !== nlen) throw new Error("Invalid stored block");
            pos += 4;
            ensure(len);
            out.set(data.subarray(pos, pos + len), outLen);
            outLen += len;
            pos += len;
        } else {
            let litTbl;
            let distTbl;
            if (btype === 1) {
                ({ lit: litTbl, dist: distTbl } = getFixedTables());
            } else if (btype === 2) {
                const hlit = readBits(5) + 257;
                const hdist = readBits(5) + 1;
                const hclen = readBits(4) + 4;
                const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
                const cl = new Array(19).fill(0);
                for (let i = 0; i < hclen; i++) cl[order[i]] = readBits(3);
                const clTbl = buildHuffLut(cl);
                const lens = [];
                while (lens.length < hlit + hdist) {
                    const s = readSym(clTbl);
                    if (s < 16) lens.push(s);
                    else if (s === 16) {
                        const prev = lens[lens.length - 1];
                        const rep = 3 + readBits(2);
                        for (let k = 0; k < rep; k++) lens.push(prev);
                    } else if (s === 17) {
                        const rep = 3 + readBits(3);
                        for (let k = 0; k < rep; k++) lens.push(0);
                    } else {
                        const rep = 11 + readBits(7);
                        for (let k = 0; k < rep; k++) lens.push(0);
                    }
                }
                litTbl = buildHuffLut(lens.slice(0, hlit));
                distTbl = buildHuffLut(lens.slice(hlit));
            } else {
                throw new Error("Invalid deflate block type");
            }

            while (true) {
                const sym = readSym(litTbl);
                if (sym < 256) {
                    ensure(1);
                    out[outLen++] = sym;
                } else if (sym === 256) {
                    break;
                } else {
                    const li = sym - 257;
                    const matchLen = LEN_BASE[li] + (LEN_EXTRA[li] > 0 ? readBits(LEN_EXTRA[li]) : 0);
                    const di = readSym(distTbl);
                    const dist = DIST_BASE[di] + (DIST_EXTRA[di] > 0 ? readBits(DIST_EXTRA[di]) : 0);
                    ensure(matchLen);
                    let srcIdx = outLen - dist;
                    for (let k = 0; k < matchLen; k++) out[outLen++] = out[srcIdx++];
                }
            }
        }
    } while (!bfinal);

    return out.subarray(0, outLen);
}

function decodeUtf8(bytes, start, end) {
    return new TextDecoder("utf-8").decode(bytes.subarray(start, end));
}

export function decodeModelBytes(str) {
    let isL85 = false;
    let allL85 = true;
    const scanEnd = str.indexOf("|") > 0 ? str.indexOf("|") : str.length;
    for (let i = 0; i < scanEnd; i += 1) {
        const c = str.charCodeAt(i);
        if (c >= 128 || !B85_LUT[c]) {
            allL85 = false;
            break;
        }
        if (
            !(
                c === 43 ||
                c === 47 ||
                (c >= 48 && c <= 57) ||
                (c >= 65 && c <= 90) ||
                (c >= 97 && c <= 122) ||
                c === 61
            )
        ) {
            isL85 = true;
        }
    }

    let buf;
    if (allL85 && isL85) {
        buf = decodeBase85(str);
    } else if (str.length >= 4 && str.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(str)) {
        buf = decodeBase64(str);
    } else if (allL85) {
        buf = decodeBase85(str);
    } else {
        const u16 = new Uint16Array(str.length);
        for (let i = 0; i < str.length; i += 1) u16[i] = str.charCodeAt(i);
        buf = new Uint8Array(u16.buffer);
    }

    const magic = String.fromCharCode(buf[0], buf[1], buf[2], buf[3]);
    if (magic === "NLI1" || magic === NLS2_MAGIC || magic === NLS3_MAGIC || magic === NLS4_MAGIC) {
        return buf;
    }
    return inflateZlib(buf);
}

// ============================================================================
// 3. Model Parser (NLS4 / NLS3 / NLS2)
// ============================================================================
function fp16ToFp32(h) {
    const sign = h & 32768 ? -1 : 1;
    const exp = (h >>> 10) & 31;
    const mant = h & 1023;
    if (exp === 0) return mant === 0 ? 0 : sign * Math.pow(2, -14) * (mant / 1024);
    if (exp === 31) return mant === 0 ? sign * Infinity : NaN;
    return sign * Math.pow(2, exp - 15) * (1 + mant / 1024);
}

const INT4_LUT = (() => {
    if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) return null;
    const t = new Int16Array(256);
    const b = new Int8Array(2);
    const w = new Int16Array(b.buffer);
    for (let i = 0; i < 256; i += 1) {
        b[0] = (i << 28) >> 28;
        b[1] = (i << 24) >> 28;
        t[i] = w[0];
    }
    return t;
})();

export function parseModel(raw, { skipSampler = false } = {}) {
    const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
    if (magic === NLS4_MAGIC) return parseNLS4(raw, skipSampler);
    if (magic === NLS3_MAGIC) return parseNLS3(raw);
    if (magic === NLS2_MAGIC) return parseNLS2(raw);
    throw new Error(`Unsupported model magic: ${magic}`);
}

function parseNLS4(t, skipSampler) {
    const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
    const nFeat = dv.getUint16(4, true);
    const dim = dv.getUint16(6, true);
    const nTags = dv.getUint16(8, true);
    const flags0 = dv.getUint8(10);
    const nSlots = dv.getUint8(11);
    const n0 = dv.getUint16(12, true);
    const d1 = dv.getUint16(14, true);
    const nBi = dv.getUint16(16, true);
    const dBi = dv.getUint16(18, true);
    const nSk = dv.getUint16(20, true);
    const dSk = dv.getUint16(22, true);
    const nTr = dv.getUint16(24, true);
    const dTr = dv.getUint16(26, true);
    const posRank = dv.getUint8(28);
    const slotRank = dv.getUint8(29);
    const dSeq = dv.getUint8(30);
    const dKv = dv.getUint8(31);
    const nRare = dv.getUint16(32, true);
    const dRare = dv.getUint16(34, true);
    const hid = dv.getUint16(36, true);
    const cRank = dv.getUint16(38, true);
    const nSeqVocab = dv.getUint16(40, true);
    const seqLen = dv.getUint16(42, true);
    const basis = 1 + ((flags0 >> 3) & 7);
    const flash = (flags0 & 1) !== 0;
    const flashFlags = flash ? dSeq : 0;
    const n1 = nFeat - n0;

    let ptr = 44;
    const readF32 = () => {
        const v = dv.getFloat32(ptr, true);
        ptr += 4;
        return v;
    };
    const readF32Arr = (n) => {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = readF32();
        return out;
    };
    const readF16Arr = (n) => {
        const out = new Float32Array(n);
        const hi = ptr + n;
        for (let i = 0; i < n; i += 1) out[i] = fp16ToFp32(t[ptr + i] | (t[hi + i] << 8));
        ptr += 2 * n;
        return out;
    };
    const read2BitMat = (rows, cols) => {
        const lut = readF32Arr(4);
        const rowSteps = readF16Arr(rows);
        const bytesLen = rows * (cols >> 2);
        const packed = t.slice(ptr, ptr + bytesLen);
        ptr += bytesLen;
        const byteLut = new Float32Array(1024);
        for (let b = 0; b < 256; b += 1) {
            const o = b << 2;
            byteLut[o] = lut[b & 3];
            byteLut[o + 1] = lut[(b >> 2) & 3];
            byteLut[o + 2] = lut[(b >> 4) & 3];
            byteLut[o + 3] = lut[(b >> 6) & 3];
        }
        return { rows, cols, rowSteps, packed, byteLut };
    };
    const read4BitMat = (rows, cols) => {
        const lut = readF32Arr(16);
        const rowSteps = readF16Arr(rows);
        const stride = (cols + 1) >> 1;
        const bytesLen = rows * stride;
        const data = new Float32Array(rows * cols);
        for (let r = 0; r < rows; r += 1) {
            const s = rowSteps[r];
            const srcBase = ptr + r * stride;
            const dstBase = r * cols;
            let c = 0;
            for (let k = 0; k < stride; k += 1) {
                const b = t[srcBase + k];
                data[dstBase + c] = lut[b & 15] * s;
                if (c + 1 < cols) data[dstBase + c + 1] = lut[b >> 4] * s;
                c += 2;
            }
        }
        ptr += bytesLen;
        return { step: 1, data };
    };
    const readI8Mat = (rows, cols) => {
        const len = rows * cols;
        const scale = readF32();
        const data = new Float32Array(len);
        for (let i = 0; i < len; i += 1) {
            const b = t[ptr + i];
            data[i] = (b > 127 ? b - 256 : b) * scale;
        }
        ptr += len;
        return data;
    };

    const t0 = read4BitMat(n0, dim);
    const t1 = read2BitMat(n1, d1);
    const p1 = read4BitMat(d1, dim);
    const tBi = nBi > 0 ? read2BitMat(nBi, dBi) : null;
    const pBi = nBi > 0 ? read4BitMat(dBi, dim) : null;
    const tSk = nSk > 0 ? read2BitMat(nSk, dSk) : null;
    const pSk = nSk > 0 ? read4BitMat(dSk, dim) : null;
    const tTr = nTr > 0 ? read2BitMat(nTr, dTr) : null;
    const pTr = nTr > 0 ? read4BitMat(dTr, dim) : null;
    const tRare = nRare > 0 ? read2BitMat(nRare, dRare) : null;
    const pRare = nRare > 0 ? read4BitMat(dRare, dim) : null;

    const posU = [];
    const posV = [];
    for (let i = 1; i < basis; i += 1) {
        posU.push(read4BitMat(posRank, dim));
        posV.push(read4BitMat(posRank, dim));
    }

    const styloProj = readI8Mat(dim, 16);
    const poolInDim = 2 * dSeq + 2 * dKv * dKv;
    let seqEmb = null,
        flagProj = null,
        seqDw = null,
        seqPwIn = null,
        seqPwOut = null,
        poolKvg = null,
        poolOut = null;
    if (!flash) {
        seqEmb = read2BitMat(nSeqVocab + 1, dSeq);
        flagProj = readI8Mat(dSeq, 8);
        seqDw = readI8Mat(dSeq, 5);
        seqPwIn = read4BitMat(2 * dSeq, dSeq);
        seqPwOut = read4BitMat(dSeq, dSeq);
        poolKvg = read4BitMat(3 * dKv, dSeq);
        poolOut = read4BitMat(dim, poolInDim);
    }

    const ff0Wg = read4BitMat(hid, dim);
    const ff0Wu = read4BitMat(hid, dim);
    const ff0Wd = read4BitMat(dim, hid);
    const ff1Wg = read4BitMat(hid, dim);
    const ff1Wu = read4BitMat(hid, dim);
    const ff1Wd = read4BitMat(dim, hid);
    const E = read4BitMat(nTags, dim);
    const cDown = cRank > 0 ? read4BitMat(nTags, cRank) : null;
    const cUp = cRank > 0 ? read4BitMat(cRank, dim) : null;

    const U3 = slotRank > 0 ? [] : null;
    const V3 = slotRank > 0 ? [] : null;
    if (slotRank > 0) {
        for (let s = 0; s < nSlots; s += 1) {
            U3.push(read4BitMat(slotRank, dim));
            V3.push(read4BitMat(slotRank, dim));
        }
    }

    const bNull = readF32Arr(nSlots);
    const bTags = readF16Arr(nSlots * nTags);
    const B = new Float32Array(nSlots * (nTags + 1));
    for (let s = 0; s < nSlots; s += 1) {
        const dst = s * (nTags + 1);
        const src = s * nTags;
        B[dst] = bNull[s];
        for (let k = 1; k <= nTags; k += 1) B[dst + k] = bTags[src + k - 1];
    }

    const xBase = readF32(),
        xScale = readF32(),
        biBase = readF32(),
        biScale = readF32();
    const invSdX = new Float32Array(nFeat);
    for (let i = 0; i < nFeat; i += 1) invSdX[i] = Math.exp(xBase + t[ptr + i] * xScale);
    ptr += nFeat;
    const invSdBi = new Float32Array(nBi);
    for (let i = 0; i < nBi; i += 1) invSdBi[i] = Math.exp(biBase + t[ptr + i] * biScale);
    ptr += nBi;

    const b0Folded = readF32Arr(dim);
    const b0LeFolded = readF32Arr(dim);
    const basisW = readF32Arr(basis);
    const styloLnW = readF32Arr(16);
    const styloLnB = readF32Arr(16);
    const seqLnW = flash ? null : readF32Arr(dSeq);
    const seqLnB = flash ? null : readF32Arr(dSeq);
    const poolLnW = flash ? null : readF32Arr(dSeq);
    const poolLnB = flash ? null : readF32Arr(dSeq);
    const ff0LnW = readF32Arr(dim);
    const ff0LnB = readF32Arr(dim);
    const ff0GrnG = readF32Arr(hid);
    const ff0GrnB = readF32Arr(hid);
    const ff1LnW = readF32Arr(dim);
    const ff1LnB = readF32Arr(dim);
    const ff1GrnG = readF32Arr(hid);
    const ff1GrnB = readF32Arr(hid);
    const lnOutW = readF32Arr(dim);
    const lnOutB = readF32Arr(dim);
    const P = readF32Arr(nSlots * dim);
    const G = readF32Arr(nSlots * dim);

    let WT = null,
        Wp = null,
        gapW = null;
    let tBias = 0,
        pBias = 0,
        tFromGap = 0,
        pFromGap = 0,
        pFromT = 0,
        gapB = 0,
        nullBias = 0;
    if (skipSampler) {
        ptr += 4 * dim * 3 + 24;
        nullBias = readF32();
    } else {
        WT = readF32Arr(dim);
        Wp = readF32Arr(dim);
        gapW = readF32Arr(dim);
        tBias = readF32();
        pBias = readF32();
        tFromGap = readF32();
        pFromGap = readF32();
        pFromT = readF32();
        gapB = readF32();
        nullBias = readF32();
    }

    const remap = new Uint16Array(REMAP_SIZE);
    if ((flashFlags & 1) !== 0 && nFeat <= 4095) {
        const len = 3 * (REMAP_SIZE >> 1);
        for (let i = 0, k = ptr; i < REMAP_SIZE; i += 2, k += 3) {
            const b0 = t[k],
                b1 = t[k + 1],
                b2 = t[k + 2];
            const v0 = b0 | ((b2 & 15) << 8);
            const v1 = b1 | ((b2 >> 4) << 8);
            remap[i] = v0 === 4095 ? UNK_SENTINEL : v0;
            remap[i + 1] = v1 === 4095 ? UNK_SENTINEL : v1;
        }
        ptr += len;
    } else {
        const hi = ptr + REMAP_SIZE;
        for (let i = 0; i < REMAP_SIZE; i += 1) remap[i] = t[ptr + i] | (t[hi + i] << 8);
        ptr += 2 * REMAP_SIZE;
    }

    const canonLen = dv.getUint32(ptr, true);
    ptr += 4;
    let canonicalNames = null;
    let punctMask = null;
    if (canonLen > 0) {
        canonicalNames = JSON.parse(decodeUtf8(t, ptr, ptr + canonLen));
        ptr += canonLen;
        punctMask = new Uint8Array(canonicalNames.length);
        const groups = [
            ["\n", "\n\n"],
            [".", "!", "?", "...", "…", '."', '!"', '?"'],
            ['"', "“", "”", ',"', '."', '?"', '!"'],
            ["?", '?"', "?!"],
            ["!", '!"', "?!"],
            [","],
            [";", ":"],
            ["—", "–", "-", "--", "..."],
        ];
        const map = new Map();
        for (let i = 0; i < canonicalNames.length; i += 1) map.set(canonicalNames[i], i);
        for (let g = 0; g < 8; g += 1) {
            const bit = 1 << g;
            for (const tok of groups[g]) {
                const idx = map.get(tok);
                if (idx !== undefined) punctMask[idx] |= bit;
            }
        }
    } else {
        const cnt = dv.getUint16(ptr, true);
        ptr += 2;
        punctMask = new Uint8Array(nFeat);
        for (let i = 0; i < cnt; i += 1) {
            const idx = dv.getUint16(ptr, true);
            const m = t[ptr + 2];
            ptr += 3;
            if (idx < nFeat) punctMask[idx] = m;
        }
    }

    const special = {
        prefixBucket: dv.getUint16(ptr, true),
        upperBucket: dv.getUint16(ptr + 2, true),
        pluralBucket: dv.getUint16(ptr + 4, true),
        verb3sgBucket: dv.getUint16(ptr + 6, true),
        verbPastBucket: dv.getUint16(ptr + 8, true),
        verbProgressiveBucket: dv.getUint16(ptr + 10, true),
        verbParticipleBucket: dv.getUint16(ptr + 12, true),
        notasciiBucket: dv.getUint16(ptr + 14, true),
        unkBucket: dv.getUint16(ptr + 16, true),
    };
    special.wsBucket = special.prefixBucket;
    ptr += 18;

    const rawFlagLen = dv.getUint32(ptr, true);
    ptr += 4;
    let rawFlags;
    if ((flashFlags & 2) !== 0) {
        const dictStart = ptr;
        let bitPos = ptr + 32;
        rawFlags = new Uint8Array(REMAP_SIZE);
        let acc = 0,
            bits = 0;
        for (let i = 0; i < REMAP_SIZE; i += 1) {
            while (bits < 5) {
                acc |= t[bitPos++] << bits;
                bits += 8;
            }
            rawFlags[i] = t[dictStart + (acc & 31)];
            acc >>>= 5;
            bits -= 5;
        }
        ptr += rawFlagLen;
    } else {
        rawFlags = t.slice(ptr, ptr + rawFlagLen);
        ptr += rawFlagLen;
    }

    const tagBytesLen = dv.getUint32(ptr, true);
    ptr += 4;
    const tags = decodeUtf8(t, ptr, ptr + tagBytesLen).split("\n");
    ptr += tagBytesLen;

    let flavourLx = null,
        flavourCy = null;
    if ((flags0 & 4) !== 0) {
        const len = nTags + 1;
        flavourLx = new Uint16Array(len);
        flavourCy = new Uint16Array(len);
        for (let i = 0; i < len; i += 1) flavourLx[i] = dv.getUint16(ptr + 2 * i, true);
        ptr += 2 * len;
        for (let i = 0; i < len; i += 1) flavourCy[i] = dv.getUint16(ptr + 2 * i, true);
        ptr += 2 * len;
    }

    const h0Mean = ptr + 2 * dim <= t.length ? readF16Arr(dim) : null;

    const mkNeg = (len) => {
        const a = new Int32Array(len);
        a.fill(-1);
        return a;
    };
    Object.assign(remap, {
        normalized: true,
        nls4: true,
        nBi,
        nSk,
        nTr,
        nRare,
        seqLen,
        biSeen: nBi > 0 ? mkNeg(nBi) : null,
        biIdx: nBi > 0 ? new Int32Array(BAG_MAX_TOKENS) : null,
        biVal: nBi > 0 ? new Float32Array(BAG_MAX_TOKENS) : null,
        biNnz: 0,
        skSeen: nSk > 0 ? mkNeg(nSk) : null,
        skIdx: nSk > 0 ? new Int32Array(seqLen) : null,
        skVal: nSk > 0 ? new Float32Array(seqLen) : null,
        skNnz: 0,
        trSeen: nTr > 0 ? mkNeg(nTr) : null,
        trIdx: nTr > 0 ? new Int32Array(seqLen) : null,
        trVal: nTr > 0 ? new Float32Array(seqLen) : null,
        trNnz: 0,
        rareSeen: nRare > 0 ? mkNeg(nRare) : null,
        rareIdx: nRare > 0 ? new Int32Array(2 * seqLen) : null,
        rareVal: nRare > 0 ? new Float32Array(2 * seqLen) : null,
        rareNnz: 0,
        seqBkt: new Int32Array(seqLen),
        seqFlg: new Uint8Array(seqLen),
        seqN: 0,
        ...special,
        rawFlags,
    });

    return {
        nls4: true,
        seq: true,
        flash,
        flashFlags,
        nFeat,
        dim,
        nTags,
        n0,
        n1,
        d1,
        nBi,
        dBi,
        nSk,
        dSk,
        nTr,
        dTr,
        nRare,
        dRare,
        posRank,
        slotRank,
        dSeq,
        dKv,
        nSeqVocab,
        hid,
        cRank,
        seqLen,
        basis,
        t0,
        t1,
        p1,
        tBi,
        pBi,
        tSk,
        pSk,
        tTr,
        pTr,
        tRare,
        pRare,
        posU,
        posV,
        styloProj,
        seqEmb,
        flagProj,
        seqDw,
        seqPwIn,
        seqPwOut,
        poolKvg,
        poolInDim,
        poolOut,
        ff0Wg,
        ff0Wu,
        ff0Wd,
        ff0LnW,
        ff0LnB,
        ff0GrnG,
        ff0GrnB,
        ff1Wg,
        ff1Wu,
        ff1Wd,
        ff1LnW,
        ff1LnB,
        ff1GrnG,
        ff1GrnB,
        invSdX,
        invSdBi,
        b0Folded,
        b0LeFolded,
        basisW,
        styloLnW,
        styloLnB,
        seqLnW,
        seqLnB,
        poolLnW,
        poolLnB,
        lnOutW,
        lnOutB,
        punctMask,
        E: E.data,
        eRowSteps: null,
        eStep: 1,
        cDown,
        cUp,
        U3,
        V3,
        B,
        P,
        G,
        WT,
        Wp,
        gapW,
        tBias,
        pBias,
        tFromGap,
        pFromGap,
        pFromT,
        gapB,
        nullBias,
        remap,
        canonicalNames,
        rawFlags,
        special,
        tags,
        flavourLx,
        flavourCy,
        h0Mean,
    };
}

function parseNLS3(t) {
    const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
    const nFeat = dv.getUint16(4, true),
        dim = dv.getUint16(6, true),
        nTags = dv.getUint16(8, true);
    const flags = dv.getUint8(10),
        n0 = dv.getUint16(12, true),
        n1 = dv.getUint16(14, true);
    const zDim = dv.getUint16(16, true),
        d1 = dv.getUint16(18, true),
        d2 = dv.getUint16(20, true);
    const nSpec = dv.getUint8(22),
        posRank = dv.getUint8(23),
        nExperts = dv.getUint8(24),
        topK = dv.getUint8(25);
    const slotRank = dv.getUint8(26),
        dCtx = dv.getUint16(28, true),
        dShared = dv.getUint16(30, true);
    const dExp = dv.getUint16(32, true),
        cRank = dv.getUint16(34, true);
    const basis = 1 + ((flags >> 3) & 7);
    const n2 = nFeat - n0 - n1;
    let ptr = 36;

    const readF32 = () => {
        const v = dv.getFloat32(ptr, true);
        ptr += 4;
        return v;
    };
    const readF32Arr = (n) => {
        const a = new Float32Array(n);
        for (let i = 0; i < n; i++) a[i] = readF32();
        return a;
    };
    const read4 = (rows, cols) => {
        const stride = (cols + 1) >> 1;
        const step = readF32();
        const data = new Int8Array(rows * cols);
        if ((cols & 1) === 0 && INT4_LUT) {
            const view = new Int16Array(data.buffer);
            for (let i = 0; i < rows * stride; i++) view[i] = INT4_LUT[t[ptr + i]];
        } else {
            for (let r = 0; r < rows; r++) {
                const s = ptr + r * stride,
                    d = r * cols;
                for (let k = 0; k < stride; k++) {
                    const b = t[s + k];
                    data[d + 2 * k] = (b << 28) >> 28;
                    if (2 * k + 1 < cols) data[d + 2 * k + 1] = (b << 24) >> 28;
                }
            }
        }
        ptr += rows * stride;
        return { step, data };
    };
    const read8 = (rows, cols) => {
        const step = readF32();
        const data = new Int8Array(rows * cols);
        for (let i = 0; i < rows * cols; i++) {
            const b = t[ptr + i];
            data[i] = b > 127 ? b - 256 : b;
        }
        ptr += rows * cols;
        return { step, data };
    };
    const readMlp = (h, i, o) => ({ gate: read4(h, i), up: read4(h, i), down: read4(h, o) });

    const tSpec = nSpec > 0 ? read8(nSpec, zDim) : null;
    const t0 = read4(n0 - nSpec, zDim);
    const t1 = read4(n1, d1),
        p1 = read4(d1, zDim);
    const t2 = read4(n2, d2),
        p2 = read4(d2, zDim);
    const posU = [],
        posV = [];
    if (basis > 1 && posRank > 0) {
        for (let i = 1; i < basis; i++) {
            posU.push(read4(posRank, zDim));
            posV.push(read4(posRank, zDim));
        }
    }
    const ctx = dCtx > 0 ? readMlp(dCtx, zDim, zDim) : null;
    const skip = read4(zDim, dim);
    const shared = dShared > 0 ? readMlp(dShared, zDim, dim) : null;
    const experts = [];
    for (let i = 0; i < nExperts; i++) experts.push(readMlp(dExp, zDim, dim));
    const routerW = nExperts > 0 ? read8(nExperts, zDim) : null;
    const E = read4(nTags, dim);
    const cDown = cRank > 0 ? read4(nTags, cRank) : null;
    const cUp = cRank > 0 ? read4(cRank, dim) : null;
    const U3 = [],
        V3 = [];
    if (slotRank > 0) {
        for (let s = 0; s < NUM_SLOTS; s++) {
            U3.push(read4(slotRank, dim));
            V3.push(read4(slotRank, dim));
        }
    }
    const bNull = readF32Arr(NUM_SLOTS),
        bStep = readF32Arr(NUM_SLOTS);
    const B = new Float32Array(NUM_SLOTS * (nTags + 1));
    for (let s = 0; s < NUM_SLOTS; s++) {
        const dst = s * (nTags + 1);
        B[dst] = bNull[s];
        for (let k = 1; k <= nTags; k++) {
            const b = t[ptr++];
            B[dst + k] = b === 128 ? -Infinity : (b > 127 ? b - 256 : b) * bStep[s];
        }
    }
    const basisW = basis > 1 ? readF32Arr((basis - 1) * zDim) : null;
    const rms1 = dCtx > 0 ? readF32Arr(zDim) : null;
    const rms2 = readF32Arr(zDim);
    const routerB = nExperts > 0 ? readF32Arr(nExperts) : null;
    const bal = nExperts > 0 ? readF32Arr(nExperts) : null;
    const hScale = readF32Arr(dim),
        hBias = readF32Arr(dim);
    const P = readF32Arr(NUM_SLOTS * dim),
        G = readF32Arr(NUM_SLOTS * dim);
    const WT = readF32Arr(dim),
        Wp = readF32Arr(dim),
        gapW = readF32Arr(dim);
    const tBias = readF32(),
        pBias = readF32(),
        tFromGap = readF32(),
        pFromGap = readF32(),
        pFromT = readF32(),
        gapB = readF32(),
        nullBias = readF32();

    const remap = new Uint16Array(REMAP_SIZE);
    for (let i = 0; i < REMAP_SIZE; i++) {
        remap[i] = t[ptr] | (t[ptr + 1] << 8);
        ptr += 2;
    }
    const cLen = dv.getUint32(ptr, true);
    ptr += 4;
    const canonicalNames = JSON.parse(decodeUtf8(t, ptr, ptr + cLen));
    ptr += cLen;
    const special = {
        prefixBucket: dv.getUint16(ptr, true),
        upperBucket: dv.getUint16(ptr + 2, true),
        pluralBucket: dv.getUint16(ptr + 4, true),
        verb3sgBucket: dv.getUint16(ptr + 6, true),
        verbPastBucket: dv.getUint16(ptr + 8, true),
        verbProgressiveBucket: dv.getUint16(ptr + 10, true),
        verbParticipleBucket: dv.getUint16(ptr + 12, true),
        notasciiBucket: dv.getUint16(ptr + 14, true),
        unkBucket: dv.getUint16(ptr + 16, true),
    };
    special.wsBucket = special.prefixBucket;
    ptr += 18;
    const rfLen = dv.getUint32(ptr, true);
    ptr += 4;
    const rawFlags = t.slice(ptr, ptr + rfLen);
    ptr += rfLen;
    const tLen = dv.getUint32(ptr, true);
    ptr += 4;
    const tags = decodeUtf8(t, ptr, ptr + tLen).split("\n");
    ptr += tLen;

    let flavourLx = null,
        flavourCy = null;
    if ((flags & 4) !== 0) {
        const len = nTags + 1;
        flavourLx = new Uint16Array(len);
        flavourCy = new Uint16Array(len);
        for (let i = 0; i < len; i++) flavourLx[i] = dv.getUint16(ptr + 2 * i, true);
        ptr += 2 * len;
        for (let i = 0; i < len; i++) flavourCy[i] = dv.getUint16(ptr + 2 * i, true);
    }

    Object.assign(remap, { normalized: true, ...special, rawFlags });
    return {
        nls3: true,
        seq: true,
        nFeat,
        dim,
        nTags,
        zDim,
        n0,
        n1,
        n2,
        d0: zDim,
        d1,
        d2,
        nSpec,
        posRank,
        dCtx,
        nExperts,
        topK,
        slotRank,
        dShared,
        dExp,
        cRank,
        basis,
        tSpec,
        t0,
        t1,
        p1,
        t2,
        p2,
        posU,
        posV,
        ctx,
        skip,
        shared,
        experts,
        routerW,
        routerB,
        bal,
        rms1,
        rms2,
        hScale,
        hBias,
        basisW,
        E: E.data,
        eStep: E.step,
        cDown,
        cUp,
        U3,
        V3,
        B,
        P,
        G,
        WT,
        Wp,
        gapW,
        tBias,
        pBias,
        tFromGap,
        pFromGap,
        pFromT,
        gapB,
        nullBias,
        remap,
        canonicalNames,
        rawFlags,
        special,
        tags,
        flavourLx,
        flavourCy,
    };
}

function parseNLS2(t) {
    const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
    const nFeat = dv.getUint16(4, true),
        dim = dv.getUint16(6, true),
        nTags = dv.getUint16(8, true);
    const flags = dv.getUint8(10);
    const basis = 1 + ((flags >> 3) & 7);
    let ptr = 12;
    const readF32 = () => {
        const v = dv.getFloat32(ptr, true);
        ptr += 4;
        return v;
    };
    const read4 = (rows, cols, quant) => {
        const stride = (cols + 1) >> 1;
        const step = readF32();
        const out = quant ? new Int8Array(rows * cols) : new Float32Array(rows * cols);
        const mul = quant ? 1 : step;
        for (let r = 0; r < rows; r++) {
            const s = ptr + r * stride,
                d = r * cols;
            for (let k = 0; k < stride; k++) {
                const b = t[s + k];
                const lo = b & 15;
                out[d + 2 * k] = (lo > 7 ? lo - 16 : lo) * mul;
                if (2 * k + 1 < cols) {
                    const hi = b >> 4;
                    out[d + 2 * k + 1] = (hi > 7 ? hi - 16 : hi) * mul;
                }
            }
        }
        ptr += rows * stride;
        return quant ? { out, step } : out;
    };

    const tr = read4(nFeat, dim, true);
    const em = read4(nTags, dim, true);
    const P = read4(NUM_SLOTS, dim);
    const G = read4(NUM_SLOTS, dim);
    const WT = read4(1, dim);
    const Wp = read4(1, dim);
    const gapW = read4(1, dim);
    const tBias = readF32(),
        pBias = readF32(),
        tFromGap = readF32(),
        pFromGap = readF32();
    const pFromT = readF32(),
        gapB = readF32(),
        nullBias = readF32();

    let basisW = null;
    if (basis > 1) {
        basisW = new Float32Array(basis * dim);
        for (let b = 1; b < basis; b++) {
            for (let d = 0; d < dim; d++) basisW[b * dim + d] = readF32();
        }
    }

    let C = null,
        cStep = 1,
        slotRank = 0,
        U = null,
        V = null,
        B = null;
    if ((flags & 64) !== 0) {
        slotRank = dv.getUint8(ptr);
        const subFlags = dv.getUint8(ptr + 1);
        ptr += 4;
        if (subFlags & 1) {
            const c = read4(nTags, dim, true);
            C = c.out;
            cStep = c.step;
        }
        if (slotRank > 0) {
            U = read4(NUM_SLOTS * slotRank, dim);
            V = read4(NUM_SLOTS * slotRank, dim);
        }
        if (subFlags & 2) {
            B = new Float32Array(NUM_SLOTS * (nTags + 1));
            for (let i = 0; i < B.length; i++) B[i] = readF32();
        }
    }
    if (flags & 1) {
        const wc = dv.getUint32(ptr, true);
        ptr += 4;
        for (let i = 0; i < wc; i++) while (t[ptr++] & 128);
    }

    let remap = null,
        canonicalNames = null,
        rawFlags = null,
        special = null;
    if (flags & PE) {
        const cnt = dv.getUint32(ptr, true);
        ptr += 4;
        remap = new Uint16Array(REMAP_SIZE).fill(UNK_SENTINEL);
        for (let i = 0; i < cnt; i++) {
            const k = dv.getUint32(ptr, true);
            const v = dv.getUint16(ptr + 4, true);
            ptr += 6;
            remap[k] = v;
        }
        const cLen = dv.getUint32(ptr, true);
        ptr += 4;
        canonicalNames = JSON.parse(decodeUtf8(t, ptr, ptr + cLen));
        ptr += cLen;
        const ext = (flags & HE) !== 0;
        const readU16 = () => {
            const v = dv.getUint16(ptr, true);
            ptr += 2;
            return v;
        };
        if (ext) {
            special = {
                prefixBucket: readU16(),
                upperBucket: readU16(),
                pluralBucket: readU16(),
                verb3sgBucket: readU16(),
                verbPastBucket: readU16(),
                verbProgressiveBucket: readU16(),
                verbParticipleBucket: readU16(),
                notasciiBucket: readU16(),
                unkBucket: readU16(),
            };
            const rfLen = dv.getUint32(ptr, true);
            ptr += 4;
            rawFlags = t.slice(ptr, ptr + rfLen);
            ptr += rfLen;
        } else {
            special = { prefixBucket: readU16(), upperBucket: readU16(), unkBucket: readU16() };
        }
        special.wsBucket = special.prefixBucket;
        Object.assign(remap, { normalized: true, ...special, rawFlags });
    }

    const tLen = dv.getUint32(ptr, true);
    ptr += 4;
    const tags = decodeUtf8(t, ptr, ptr + tLen).split("\n");
    ptr += tLen;

    let flavourLx = null,
        flavourCy = null;
    if (flags & 4) {
        const len = nTags + 1;
        if (ptr + 4 * len <= t.length) {
            flavourLx = new Uint16Array(len);
            flavourCy = new Uint16Array(len);
            for (let i = 0; i < len; i++) flavourLx[i] = dv.getUint16(ptr + 2 * i, true);
            ptr += 2 * len;
            for (let i = 0; i < len; i++) flavourCy[i] = dv.getUint16(ptr + 2 * i, true);
        } else {
            flavourLx = t.slice(ptr, ptr + len);
            ptr += len;
            flavourCy = t.slice(ptr, ptr + len);
        }
    }

    return {
        seq: true,
        nFeat,
        dim,
        nTags,
        remap,
        canonicalNames,
        rawFlags,
        special,
        tags,
        flavourLx,
        flavourCy,
        trunk: tr.out,
        trunkStep: tr.step,
        E: em.out,
        eStep: em.step,
        C,
        cStep,
        slotRank,
        U,
        V,
        B,
        P,
        G,
        WT,
        Wp,
        gapW,
        gapB,
        tBias,
        pBias,
        pFromT,
        tFromGap,
        pFromGap,
        nullBias,
        basis,
        basisW,
    };
}

// ============================================================================
// 4. Text Normalization, Feature Extraction & Math Helpers
// ============================================================================
function stripStyleTags(text) {
    let idx = text.indexOf("[");
    if (idx < 0) return text;
    let out = "";
    let last = 0;
    while (idx >= 0) {
        let p = idx + 1;
        if (text.charCodeAt(p) === 32) p += 1;
        if (text.startsWith("Style:", p)) {
            let nl = text.indexOf("\n", p + 6);
            if (nl < 0) nl = text.length;
            const close = text.lastIndexOf("]", nl - 1);
            if (close >= p + 6) {
                out += text.slice(last, idx);
                last = close + 1;
                if (text.charCodeAt(last) === 10) last += 1;
                idx = text.indexOf("[", last);
                continue;
            }
        }
        idx = text.indexOf("[", idx + 1);
    }
    return last === 0 ? text : out + text.slice(last);
}

function findChatOrThinkSpan(text) {
    let first = -1;
    for (const m of CHAT_MARKERS) {
        const i = text.indexOf(m);
        if (i >= 0 && (first < 0 || i < first)) first = i;
    }
    const closeFirst = text.indexOf(THINK_CLOSE);
    if (closeFirst >= 0 && (first < 0 || closeFirst < first)) first = closeFirst;
    if (first < 0) return null;

    let last = text.lastIndexOf(THINK_CLOSE);
    if (last >= first) {
        last += THINK_CLOSE.length;
    } else {
        last = -1;
        for (const m of CHAT_MARKERS) {
            const i = text.lastIndexOf(m);
            if (i >= 0 && i + m.length > last) last = i + m.length;
        }
    }
    return last > first ? [first, last] : null;
}

export function normalizeStoryText(text) {
    let s = stripStyleTags(text);
    s = s
        .split("\n")
        .map((line) => line.replace(/^[ \t\r]+|[ \t\r]+$/g, ""))
        .join("\n")
        .replace(/[ \t]{2,}/g, " ");
    s = s.replace(/[\u201C\u201D\u2018\u2019]/g, (c) => (c === "“" || c === "”" ? '"' : "'"));
    if (/\n[ \t\r]*\n|^\n|\n[ \t\r]*$/.test(s)) {
        s = s.replace(/(\n[ \t\r]*)+/g, "\n").replace(/^\n/, "");
    }
    return s;
}

export function cleanContextForTokenizer(text) {
    const span = findChatOrThinkSpan(text);
    if (span === null) return stripStyleTags(text);
    let end = span[1];
    if (text.charCodeAt(end) === 10) end += 1;
    const before = text.slice(0, span[0]);
    const after = text.slice(end);
    const joined =
        before.length && after.length && text.charCodeAt(span[0] - 1) !== 10 && text.charCodeAt(end) !== 10
            ? `${before}\n${after}`
            : before + after;
    return stripStyleTags(joined);
}

function legendre(x, deg) {
    if (deg === 0) return 1;
    let p0 = 1;
    let p1 = x;
    for (let k = 1; k < deg; k += 1) {
        const p2 = ((2 * k + 1) * x * p1 - k * p0) / (k + 1);
        p0 = p1;
        p1 = p2;
    }
    return p1;
}

const posScratch = new Float32Array(FEAT_BUF_LEN);

export function extractFeatures(tokens, table, idxOut, valOut) {
    const start = tokens.length > BAG_MAX_TOKENS ? tokens.length - BAG_MAX_TOKENS : 0;
    const spanLen = Math.max(1, tokens.length - start);
    const basis = Math.max(1, Math.min(MAX_BASIS, (valOut.length / FEAT_BUF_LEN) | 0));
    const rawFlags = table.rawFlags;

    let u = 0;
    let prefix = 0,
        upper = 0,
        plural = 0,
        verb3sg = 0,
        verbPast = 0,
        verbProg = 0,
        verbPart = 0,
        notascii = 0;

    for (let i = start; i < tokens.length; i += 1) {
        const tok = tokens[i];
        if (rawFlags) {
            const f = tok < rawFlags.length ? rawFlags[tok] : 0;
            if (f & FLAG_UPPER) upper += 1;
            if (f & FLAG_PREFIX) prefix += 1;
            if (f & FLAG_PLURAL) plural += 1;
            if (f & FLAG_3SG) verb3sg += 1;
            if (f & FLAG_PAST) verbPast += 1;
            if (f & FLAG_PROG) verbProg += 1;
            if (f & FLAG_PART) verbPart += 1;
            if (f & FLAG_NONASCII) notascii += 1;
        }
        let bkt = tok < table.length ? table[tok] : UNK_SENTINEL;
        if (bkt === UNK_SENTINEL) bkt = table.unkBucket;
        if (bkt !== UNK_SENTINEL && bkt !== undefined) {
            idxOut[u] = bkt;
            if (basis > 1) posScratch[u] = (2 * (i - start) + 1) / spanLen - 1;
            u += 1;
        }
    }

    const nTok = u;
    const hasMorph =
        typeof table.prefixBucket === "number" &&
        typeof table.upperBucket === "number" &&
        typeof table.notasciiBucket === "number";

    if (table.nls4) {
        // Bigram hashes
        let biNnz = 0;
        if (table.nBi > 0 && nTok > 1 && table.biSeen) {
            const mask = table.nBi - 1;
            const seen = table.biSeen,
                idx = table.biIdx,
                val = table.biVal;
            const w = 1 / Math.max(64, nTok - 1);
            for (let i = 1; i < nTok; i += 1) {
                const h = ((Math.imul(idxOut[i - 1], 2654435761) ^ Math.imul(idxOut[i], 2246822519)) >>> 0) & mask;
                let slot = seen[h];
                if (slot < 0) {
                    slot = biNnz++;
                    seen[h] = slot;
                    idx[slot] = h;
                    val[slot] = w;
                } else {
                    val[slot] += w;
                }
            }
            for (let i = 0; i < biNnz; i += 1) seen[idx[i]] = -1;
        }
        table.biNnz = biNnz;

        // Sequence + Rare + Skip/Trigrams
        const seqMax = table.seqLen || 512;
        const seqN = nTok > seqMax ? seqMax : nTok;
        const offset = nTok - seqN;
        const tokOffset = start + offset;
        const seqBkt = table.seqBkt,
            seqFlg = table.seqFlg;
        const w = 1 / Math.max(64, seqN);
        const hasRare = table.nRare > 0 && table.rareSeen;
        const rMask = hasRare ? table.nRare - 1 : 0;
        let rareNnz = 0;

        for (let i = 0; i < seqN; i += 1) {
            const tok = tokens[tokOffset + i] & 65535;
            seqBkt[i] = idxOut[offset + i];
            seqFlg[i] = rawFlags && tok < rawFlags.length ? rawFlags[tok] : 0;
            if (hasRare && tok > 3 && (tok >= table.length || table[tok] === UNK_SENTINEL || table[tok] === table.unkBucket)) {
                const h1 = (Math.imul(tok, 2654435761) >>> 0) & rMask;
                const s1 = (Math.imul(tok, 2246822519) >>> 0) & 2147483648 ? -w : w;
                let k1 = table.rareSeen[h1];
                if (k1 < 0) {
                    k1 = rareNnz++;
                    table.rareSeen[h1] = k1;
                    table.rareIdx[k1] = h1;
                    table.rareVal[k1] = s1;
                } else table.rareVal[k1] += s1;

                const h2 = (Math.imul(tok, 3266489909) >>> 0) & rMask;
                const s2 = (Math.imul(tok, 668265263) >>> 0) & 2147483648 ? -w : w;
                let k2 = table.rareSeen[h2];
                if (k2 < 0) {
                    k2 = rareNnz++;
                    table.rareSeen[h2] = k2;
                    table.rareIdx[k2] = h2;
                    table.rareVal[k2] = s2;
                } else table.rareVal[k2] += s2;
            }
        }
        if (hasRare) for (let i = 0; i < rareNnz; i += 1) table.rareSeen[table.rareIdx[i]] = -1;
        table.rareNnz = rareNnz;
        table.seqN = seqN;

        let skNnz = 0,
            trNnz = 0;
        const hasSk = table.nSk > 0 && table.skSeen;
        const hasTr = table.nTr > 0 && table.trSeen;
        if (seqN > 2 && (hasSk || hasTr)) {
            const skMask = hasSk ? table.nSk - 1 : 0;
            const trMask = hasTr ? table.nTr - 1 : 0;
            for (let i = 0; i < seqN - 2; i += 1) {
                const ha = Math.imul(seqBkt[i], 2654435761);
                const hc = Math.imul(seqBkt[i + 2], 2246822519);
                if (hasSk) {
                    const h = ((ha ^ hc) >>> 0) & skMask;
                    let slot = table.skSeen[h];
                    if (slot < 0) {
                        slot = skNnz++;
                        table.skSeen[h] = slot;
                        table.skIdx[slot] = h;
                        table.skVal[slot] = w;
                    } else table.skVal[slot] += w;
                }
                if (hasTr) {
                    const h = ((ha ^ Math.imul(seqBkt[i + 1], 3266489909) ^ hc) >>> 0) & trMask;
                    let slot = table.trSeen[h];
                    if (slot < 0) {
                        slot = trNnz++;
                        table.trSeen[h] = slot;
                        table.trIdx[slot] = h;
                        table.trVal[slot] = w;
                    } else table.trVal[slot] += w;
                }
            }
            if (hasSk) for (let i = 0; i < skNnz; i += 1) table.skSeen[table.skIdx[i]] = -1;
            if (hasTr) for (let i = 0; i < trNnz; i += 1) table.trSeen[table.trIdx[i]] = -1;
        }
        table.skNnz = skNnz;
        table.trNnz = trNnz;
    }

    const totalWeight = nTok + (hasMorph ? prefix + upper + plural + verb3sg + verbPast + verbProg + verbPart + notascii : 0);
    const denom = table.nls4 ? Math.max(64, totalWeight) : totalWeight;
    const inv = nTok > 0 && denom > 0 ? 1 / denom : 0;
    for (let i = 0; i < nTok; i += 1) valOut[i] = inv;

    if (hasMorph) {
        const pushMorph = (bkt, count) => {
            idxOut[u] = bkt;
            valOut[u] = count * inv;
            u += 1;
        };
        pushMorph(table.prefixBucket, prefix);
        pushMorph(table.upperBucket, upper);
        pushMorph(table.pluralBucket, plural);
        pushMorph(table.verb3sgBucket, verb3sg);
        pushMorph(table.verbPastBucket, verbPast);
        pushMorph(table.verbProgressiveBucket, verbProg);
        pushMorph(table.verbParticipleBucket, verbPart);
        pushMorph(table.notasciiBucket, notascii);
    }

    for (let b = 1; b < basis; b += 1) {
        const off = b * u;
        for (let i = 0; i < nTok; i += 1) valOut[off + i] = legendre(posScratch[i], b) * valOut[i];
        for (let i = nTok; i < u; i += 1) valOut[off + i] = 0;
    }
    return u;
}

// ============================================================================
// 5. Neural Network Forward Pass
// ============================================================================
function dot(a, aOff, b, n) {
    let s = 0;
    for (let i = 0; i < n; i += 1) s += a[aOff + i] * b[i];
    return s;
}

function axpy(dst, src, srcOff, scale, n) {
    for (let i = 0; i < n; i += 1) dst[i] += scale * src[srcOff + i];
}

function layerNorm(x, w, b, out, n) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += x[i];
    const mean = sum / n;
    let sq = 0;
    for (let i = 0; i < n; i += 1) {
        const d = x[i] - mean;
        sq += d * d;
    }
    const invStd = 1 / Math.sqrt(sq / n + 1e-5);
    for (let i = 0; i < n; i += 1) out[i] = (x[i] - mean) * invStd * w[i] + b[i];
}

function layerNormOff(x, xOff, w, b, out, oOff, n) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += x[xOff + i];
    const mean = sum / n;
    let sq = 0;
    for (let i = 0; i < n; i += 1) {
        const d = x[xOff + i] - mean;
        sq += d * d;
    }
    const invStd = 1 / Math.sqrt(sq / n + 1e-5);
    for (let i = 0; i < n; i += 1) out[oOff + i] = (x[xOff + i] - mean) * invStd * w[i] + b[i];
}

function accum2Bit(out, mat, row, scale) {
    const s = scale * mat.rowSteps[row];
    if (s === 0) return;
    const chunks = mat.cols >> 2;
    const packed = mat.packed;
    const lut = mat.byteLut;
    let p = row * chunks;
    let c = 0;
    for (let i = 0; i < chunks; i += 1) {
        const b = packed[p + i] << 2;
        out[c] += s * lut[b];
        out[c + 1] += s * lut[b + 1];
        out[c + 2] += s * lut[b + 2];
        out[c + 3] += s * lut[b + 3];
        c += 4;
    }
}

function swiGluGrnBlock(x, lnW, lnB, Wg, Wu, grnG, grnB, Wd, out, scratch) {
    const dim = x.length;
    const hid = grnG.length;
    layerNorm(x, lnW, lnB, scratch.ln, dim);
    let normSq = 0;
    for (let h = 0; h < hid; h += 1) {
        const g = dot(Wg, h * dim, scratch.ln, dim);
        const u = dot(Wu, h * dim, scratch.ln, dim);
        const act = (g / (1 + Math.exp(-g))) * u;
        scratch.hid[h] = act;
        normSq += act * act;
    }
    const norm = Math.sqrt(normSq);
    const nx = norm / (norm + 1e-6);
    for (let h = 0; h < hid; h += 1) scratch.hid[h] += grnG[h] * (scratch.hid[h] * nx) + grnB[h];
    for (let d = 0; d < dim; d += 1) out[d] += dot(Wd, d * hid, scratch.hid, hid);
}

function std8(arr) {
    let s = 0;
    for (let i = 0; i < 8; i += 1) s += arr[i];
    const m = s * 0.125;
    let sq = 0;
    for (let i = 0; i < 8; i += 1) {
        const d = arr[i] - m;
        sq += d * d;
    }
    return Math.sqrt(sq / 7);
}

function runTrunk(m, idx, val, nBag, outH) {
    if (m.nls4) {
        const dim = m.dim;
        const useSeq = !m.flash && !!m.seqEmb;
        if (!m.s4) {
            const seen = new Int32Array(m.nFeat).fill(-1);
            m.s4 = {
                seen,
                uIdx: new Int32Array(FEAT_BUF_LEN),
                uVal: new Float32Array(m.basis * FEAT_BUF_LEN),
                pool1: new Float32Array(m.d1),
                poolBi: m.nBi > 0 ? new Float32Array(m.dBi) : null,
                poolSk: m.nSk > 0 ? new Float32Array(m.dSk) : null,
                poolTr: m.nTr > 0 ? new Float32Array(m.dTr) : null,
                poolRare: m.dRare > 0 ? new Float32Array(m.dRare) : null,
                plane: new Float32Array(dim),
                acc: new Float32Array(dim),
                ln: new Float32Array(dim),
                hid: new Float32Array(m.hid),
                stylo: new Float32Array(16),
                styloN: new Float32Array(16),
                pCnt: new Float32Array(8),
                flCnt: new Float32Array(8),
                sentCh: new Float32Array(8),
                quoteCh: new Float32Array(8),
                sx: useSeq ? new Float32Array(m.dSeq) : null,
                hcRing: useSeq ? new Float32Array(5 * m.dSeq) : null,
                conv: useSeq ? new Float32Array(m.dSeq) : null,
                pwBuf: useSeq ? new Float32Array(2 * m.dSeq) : null,
                kvgBuf: useSeq ? new Float32Array(3 * m.dKv) : null,
                act: useSeq ? new Float32Array(m.dSeq) : null,
                sxOut: useSeq ? new Float32Array(m.dSeq) : null,
                hp: useSeq ? new Float32Array(m.dSeq) : null,
                kVec: useSeq ? new Float32Array(m.dKv) : null,
                vVec: useSeq ? new Float32Array(m.dKv) : null,
                feat: useSeq ? new Float32Array(m.poolInDim) : null,
            };
        }
        const s4 = m.s4;
        const acc = s4.acc;
        for (let d = 0; d < dim; d += 1) acc[d] = m.b0Folded[d];

        if (nBag > 0) {
            const seen = s4.seen,
                uIdx = s4.uIdx,
                uVal = s4.uVal;
            let nUniq = 0;
            for (let i = 0; i < nBag; i += 1) {
                const f = idx[i];
                if (seen[f] < 0) {
                    seen[f] = nUniq;
                    uIdx[nUniq] = f;
                    nUniq += 1;
                }
            }
            for (let b = 0; b < m.basis; b += 1) {
                const dstOff = b * FEAT_BUF_LEN;
                for (let i = 0; i < nUniq; i += 1) uVal[dstOff + i] = 0;
                const srcOff = b * nBag;
                for (let i = 0; i < nBag; i += 1) uVal[dstOff + seen[idx[i]]] += val[srcOff + i];
            }
            for (let i = 0; i < nUniq; i += 1) seen[uIdx[i]] = -1;

            for (let b = 0; b < m.basis; b += 1) {
                const off = b * FEAT_BUF_LEN;
                s4.plane.fill(0);
                s4.pool1.fill(0);
                for (let i = 0; i < nUniq; i += 1) {
                    const v = uVal[off + i];
                    if (v === 0) continue;
                    const f = uIdx[i];
                    const w = v * m.invSdX[f];
                    if (f < m.n0) axpy(s4.plane, m.t0.data, f * dim, w, dim);
                    else accum2Bit(s4.pool1, m.t1, f - m.n0, w);
                }
                for (let i = 0; i < m.d1; i += 1) {
                    if (s4.pool1[i] !== 0) axpy(s4.plane, m.p1.data, i * dim, s4.pool1[i], dim);
                }
                const bw = m.basisW[b];
                for (let d = 0; d < dim; d += 1) acc[d] += bw * s4.plane[d];
                if (b > 0 && m.posRank > 0) {
                    const uMat = m.posU[b - 1].data;
                    const vMat = m.posV[b - 1].data;
                    for (let r = 0; r < m.posRank; r += 1) {
                        const z = dot(uMat, r * dim, s4.plane, dim);
                        if (z !== 0) axpy(acc, vMat, r * dim, z, dim);
                    }
                }
            }
        }

        const rm = m.remap;
        if (rm.biNnz > 0 && m.tBi && m.pBi) {
            s4.poolBi.fill(0);
            for (let i = 0; i < rm.biNnz; i += 1) {
                const h = rm.biIdx[i];
                accum2Bit(s4.poolBi, m.tBi, h, rm.biVal[i] * m.invSdBi[h]);
            }
            for (let i = 0; i < m.dBi; i += 1) {
                if (s4.poolBi[i] !== 0) axpy(acc, m.pBi.data, i * dim, s4.poolBi[i], dim);
            }
        }
        if (rm.rareNnz > 0 && m.tRare && m.pRare) {
            s4.poolRare.fill(0);
            for (let i = 0; i < rm.rareNnz; i += 1) {
                if (rm.rareVal[i] !== 0) accum2Bit(s4.poolRare, m.tRare, rm.rareIdx[i], 240 * rm.rareVal[i]);
            }
            for (let i = 0; i < m.dRare; i += 1) {
                if (s4.poolRare[i] !== 0) axpy(acc, m.pRare.data, i * dim, s4.poolRare[i], dim);
            }
        }

        const seqN = (nBag > 0 && rm.seqN) || 0;
        if (seqN > 0) {
            const invN = 1 / Math.max(64, seqN);
            const ratio = seqN * invN;
            s4.pCnt.fill(0);
            s4.flCnt.fill(0);
            s4.sentCh.fill(0);
            s4.quoteCh.fill(0);
            let w1 = 0,
                w2 = 0;
            for (let i = 0; i < seqN; i += 1) {
                const bkt = rm.seqBkt[i];
                if (bkt >= 1024) {
                    w1 += 1;
                    if (bkt >= 4096) w2 += 1;
                }
                const pm = bkt >= 0 && bkt < m.punctMask.length ? m.punctMask[bkt] : 0;
                if (pm !== 0) {
                    const chunk = i >> 6;
                    if (pm & 1) s4.pCnt[0] += 1;
                    if (pm & 2) {
                        s4.pCnt[1] += 1;
                        s4.sentCh[chunk] += 1;
                    }
                    if (pm & 4) {
                        s4.pCnt[2] += 1;
                        s4.quoteCh[chunk] += 1;
                    }
                    if (pm & 8) s4.pCnt[3] += 1;
                    if (pm & 16) s4.pCnt[4] += 1;
                    if (pm & 32) s4.pCnt[5] += 1;
                    if (pm & 64) s4.pCnt[6] += 1;
                    if (pm & 128) s4.pCnt[7] += 1;
                }
                const fl = rm.seqFlg[i];
                if (fl !== 0) {
                    for (let k = 0; k < 8; k += 1) if (fl & (1 << k)) s4.flCnt[k] += 1;
                }
            }
            for (let i = 0; i < 8; i += 1) s4.stylo[i] = s4.pCnt[i] * invN * 15;
            s4.stylo[8] = w1 * invN * 5;
            s4.stylo[9] = w2 * invN * 8;
            s4.stylo[10] = std8(s4.sentCh) * ratio * 0.5;
            s4.stylo[11] = std8(s4.quoteCh) * ratio * 0.5;
            s4.stylo[12] = (s4.flCnt[4] - s4.flCnt[3] - s4.flCnt[5]) * invN * 10;
            s4.stylo[13] = (1 - s4.flCnt[1] * invN) * ratio * 2;
            s4.stylo[14] = s4.flCnt[0] * invN * 8;
            s4.stylo[15] = (s4.flCnt[5] + s4.flCnt[6]) * invN * 12;

            layerNorm(s4.stylo, m.styloLnW, m.styloLnB, s4.styloN, 16);
            for (let i = 0; i < 16; i += 1) s4.styloN[i] *= ratio;
            for (let d = 0; d < dim; d += 1) acc[d] += dot(m.styloProj, 16 * d, s4.styloN, 16);
            if (!useSeq) {
                for (let d = 0; d < dim; d += 1) acc[d] += ratio * m.b0LeFolded[d];
            }
        }

        if (rm.skNnz > 0 && m.tSk && m.pSk) {
            s4.poolSk.fill(0);
            for (let i = 0; i < rm.skNnz; i += 1) accum2Bit(s4.poolSk, m.tSk, rm.skIdx[i], 180 * rm.skVal[i]);
            for (let i = 0; i < m.dSk; i += 1) {
                if (s4.poolSk[i] !== 0) axpy(acc, m.pSk.data, i * dim, s4.poolSk[i], dim);
            }
        }
        if (rm.trNnz > 0 && m.tTr && m.pTr) {
            s4.poolTr.fill(0);
            for (let i = 0; i < rm.trNnz; i += 1) accum2Bit(s4.poolTr, m.tTr, rm.trIdx[i], 220 * rm.trVal[i]);
            for (let i = 0; i < m.dTr; i += 1) {
                if (s4.poolTr[i] !== 0) axpy(acc, m.pTr.data, i * dim, s4.poolTr[i], dim);
            }
        }

        if (useSeq && seqN > 0) {
            const dSeq = m.dSeq,
                dKv = m.dKv;
            const ring = s4.hcRing;
            ring.fill(0);
            s4.feat.fill(0);
            const invSeq = 1 / seqN;
            const p0 = 2 * dSeq;
            const p1 = p0 + dKv * dKv;

            for (let i = 0; i < seqN; i += 1) {
                const b = rm.seqBkt[i];
                const tokIdx = b >= 0 && b < m.nSeqVocab ? b : m.nSeqVocab;
                s4.sx.fill(0);
                accum2Bit(s4.sx, m.seqEmb, tokIdx, 1);
                const fl = rm.seqFlg[i];
                if (fl !== 0) {
                    for (let k = 0; k < 8; k += 1) {
                        if (fl & (1 << k)) for (let d = 0; d < dSeq; d += 1) s4.sx[d] += m.flagProj[8 * d + k];
                    }
                }
                const cur = (i % 5) * dSeq;
                layerNormOff(s4.sx, 0, m.seqLnW, m.seqLnB, ring, cur, dSeq);
                const r0 = ((i + 1) % 5) * dSeq,
                    r1 = ((i + 2) % 5) * dSeq,
                    r2 = ((i + 3) % 5) * dSeq,
                    r3 = ((i + 4) % 5) * dSeq;
                for (let d = 0; d < dSeq; d += 1) {
                    const o = 5 * d;
                    s4.conv[d] =
                        m.seqDw[o] * ring[r0 + d] +
                        m.seqDw[o + 1] * ring[r1 + d] +
                        m.seqDw[o + 2] * ring[r2 + d] +
                        m.seqDw[o + 3] * ring[r3 + d] +
                        m.seqDw[o + 4] * ring[cur + d];
                }
                for (let d = 0; d < dSeq; d += 1) {
                    const g = dot(m.seqPwIn.data, d * dSeq, s4.conv, dSeq);
                    const u = dot(m.seqPwIn.data, (dSeq + d) * dSeq, s4.conv, dSeq);
                    s4.act[d] = (g / (1 + Math.exp(-g))) * u;
                }
                for (let d = 0; d < dSeq; d += 1) s4.sxOut[d] = s4.sx[d] + dot(m.seqPwOut.data, d * dSeq, s4.act, dSeq);
                layerNormOff(s4.sxOut, 0, m.poolLnW, m.poolLnB, s4.hp, 0, dSeq);

                const q = (i + 1) * invSeq;
                const q2 = q * q;
                for (let d = 0; d < dSeq; d += 1) {
                    const v = s4.hp[d];
                    s4.feat[d] += v;
                    s4.feat[dSeq + d] += v * q2;
                }
                for (let k = 0; k < 3 * dKv; k += 1) s4.kvgBuf[k] = dot(m.poolKvg.data, k * dSeq, s4.hp, dSeq);
                for (let k = 0; k < dKv; k += 1) {
                    const kf = s4.kvgBuf[k];
                    const vf = s4.kvgBuf[dKv + k];
                    const gf = s4.kvgBuf[2 * dKv + k];
                    s4.kVec[k] = kf / (1 + Math.exp(-kf));
                    s4.vVec[k] = Math.tanh(vf) / (1 + Math.exp(-gf));
                }
                for (let r = 0; r < dKv; r += 1) {
                    const kr = s4.kVec[r];
                    const kr2 = kr * q2;
                    const o0 = p0 + r * dKv;
                    const o1 = p1 + r * dKv;
                    for (let c = 0; c < dKv; c += 1) {
                        const vc = s4.vVec[c];
                        s4.feat[o0 + c] += kr * vc;
                        s4.feat[o1 + c] += kr2 * vc;
                    }
                }
            }
            const invPool = 1 / Math.max(64, seqN);
            for (let i = 0; i < p0; i += 1) s4.feat[i] *= invPool;
            const s0 = 4 * invPool,
                s1 = 6 * invPool;
            for (let i = 0; i < dKv * dKv; i += 1) {
                s4.feat[p0 + i] *= s0;
                s4.feat[p1 + i] *= s1;
            }
            for (let d = 0; d < dim; d += 1) acc[d] += dot(m.poolOut.data, d * m.poolInDim, s4.feat, m.poolInDim);
        }

        swiGluGrnBlock(acc, m.ff0LnW, m.ff0LnB, m.ff0Wg.data, m.ff0Wu.data, m.ff0GrnG, m.ff0GrnB, m.ff0Wd.data, acc, s4);
        swiGluGrnBlock(acc, m.ff1LnW, m.ff1LnB, m.ff1Wg.data, m.ff1Wu.data, m.ff1GrnG, m.ff1GrnB, m.ff1Wd.data, acc, s4);
        layerNorm(acc, m.lnOutW, m.lnOutB, outH, dim);
        return outH;
    }

    if (m.nls3) {
        const dim = m.dim,
            zDim = m.zDim;
        if (nBag <= 0) {
            for (let d = 0; d < dim; d += 1) outH[d] = m.hBias[d];
            return outH;
        }
        if (!m.s3) {
            m.s3 = {
                seen: new Int32Array(m.nFeat).fill(-1),
                uIdx: new Int32Array(FEAT_BUF_LEN),
                uVal: new Float32Array(m.basis * FEAT_BUF_LEN),
                pool0: new Float32Array(zDim),
                pool1: new Float32Array(m.d1),
                pool2: new Float32Array(m.d2),
                plane: new Float32Array(zDim),
                z: new Float32Array(zDim),
                zn: new Float32Array(zDim),
                hRaw: new Float32Array(dim),
                probs: new Float32Array(Math.max(1, m.nExperts)),
                top: new Int32Array(Math.max(1, m.topK)),
            };
        }
        const s3 = m.s3;
        let nUniq = 0;
        for (let i = 0; i < nBag; i += 1) {
            const f = idx[i];
            if (s3.seen[f] < 0) {
                s3.seen[f] = nUniq;
                s3.uIdx[nUniq] = f;
                nUniq += 1;
            }
        }
        for (let b = 0; b < m.basis; b += 1) {
            const dst = b * FEAT_BUF_LEN,
                src = b * nBag;
            for (let i = 0; i < nUniq; i++) s3.uVal[dst + i] = 0;
            for (let i = 0; i < nBag; i++) s3.uVal[dst + s3.seen[idx[i]]] += val[src + i];
        }
        for (let i = 0; i < nUniq; i++) s3.seen[s3.uIdx[i]] = -1;

        s3.z.fill(0);
        const s1 = m.t1.step * m.p1.step,
            s2 = m.t2.step * m.p2.step;
        for (let b = 0; b < m.basis; b++) {
            const off = b * FEAT_BUF_LEN;
            s3.plane.fill(0);
            s3.pool0.fill(0);
            s3.pool1.fill(0);
            s3.pool2.fill(0);
            for (let i = 0; i < nUniq; i++) {
                const v = s3.uVal[off + i];
                if (v === 0) continue;
                const f = s3.uIdx[i];
                if (f < m.nSpec) {
                    if (b === 0 && m.tSpec) axpy(s3.plane, m.tSpec.data, f * zDim, v * m.tSpec.step, zDim);
                } else if (f < m.n0) axpy(s3.pool0, m.t0.data, (f - m.nSpec) * zDim, v, zDim);
                else if (f < m.n0 + m.n1) axpy(s3.pool1, m.t1.data, (f - m.n0) * m.d1, v, m.d1);
                else axpy(s3.pool2, m.t2.data, (f - m.n0 - m.n1) * m.d2, v, m.d2);
            }
            for (let d = 0; d < zDim; d++) s3.plane[d] += s3.pool0[d] * m.t0.step;
            for (let d = 0; d < m.d1; d++) if (s3.pool1[d] !== 0) axpy(s3.plane, m.p1.data, d * zDim, s3.pool1[d] * s1, zDim);
            for (let d = 0; d < m.d2; d++) if (s3.pool2[d] !== 0) axpy(s3.plane, m.p2.data, d * zDim, s3.pool2[d] * s2, zDim);

            if (b === 0) for (let d = 0; d < zDim; d++) s3.z[d] = s3.plane[d];
            else {
                const bwOff = (b - 1) * zDim;
                for (let d = 0; d < zDim; d++) s3.z[d] += m.basisW[bwOff + d] * s3.plane[d];
                if (m.posRank > 0) {
                    const u = m.posU[b - 1],
                        v = m.posV[b - 1],
                        sc = u.step * v.step;
                    for (let r = 0; r < m.posRank; r++) {
                        const z = dot(u.data, r * zDim, s3.plane, zDim) * sc;
                        if (z !== 0) axpy(s3.z, v.data, r * zDim, z, zDim);
                    }
                }
            }
        }
        const rmsNorm = (src, w, dst, n) => {
            let sq = 0;
            for (let i = 0; i < n; i++) sq += src[i] * src[i];
            const inv = 1 / Math.sqrt(sq / n + 1e-6);
            for (let i = 0; i < n; i++) dst[i] = src[i] * inv * w[i];
        };
        const runMlp = (mlp, x, sc, dst, inD, outD) => {
            const gD = mlp.gate.data,
                uD = mlp.up.data,
                dD = mlp.down.data;
            const gs = mlp.gate.step,
                us = mlp.up.step,
                ds = mlp.down.step * sc;
            const h = gD.length / inD;
            for (let i = 0; i < h; i++) {
                const g = dot(gD, i * inD, x, inD) * gs;
                const u = dot(uD, i * inD, x, inD) * us;
                const act = (g / (1 + Math.exp(-g))) * u;
                if (act !== 0) axpy(dst, dD, i * outD, act * ds, outD);
            }
        };
        if (m.ctx) {
            rmsNorm(s3.z, m.rms1, s3.zn, zDim);
            runMlp(m.ctx, s3.zn, 1, s3.z, zDim, zDim);
        }
        rmsNorm(s3.z, m.rms2, s3.zn, zDim);
        s3.hRaw.fill(0);
        for (let d = 0; d < zDim; d++) {
            if (s3.z[d] !== 0) axpy(s3.hRaw, m.skip.data, d * dim, s3.z[d] * m.skip.step, dim);
        }
        if (m.shared) runMlp(m.shared, s3.zn, 1, s3.hRaw, zDim, dim);
        if (m.nExperts > 0 && m.topK > 0) {
            let maxL = -Infinity;
            for (let e = 0; e < m.nExperts; e++) {
                const v = m.routerB[e] + dot(m.routerW.data, e * zDim, s3.zn, zDim) * m.routerW.step;
                s3.probs[e] = v;
                if (v > maxL) maxL = v;
            }
            let sumE = 0;
            for (let e = 0; e < m.nExperts; e++) sumE += s3.probs[e] = Math.exp(s3.probs[e] - maxL);
            for (let e = 0; e < m.nExperts; e++) s3.probs[e] /= sumE;
            const k = Math.min(m.topK, m.nExperts);
            for (let i = 0; i < k; i++) {
                let best = -1,
                    bestV = -Infinity;
                for (let e = 0; e < m.nExperts; e++) {
                    let dup = false;
                    for (let j = 0; j < i; j++) if (s3.top[j] === e) dup = true;
                    if (!dup && s3.probs[e] + m.bal[e] > bestV) {
                        bestV = s3.probs[e] + m.bal[e];
                        best = e;
                    }
                }
                s3.top[i] = best;
            }
            let sumK = 0;
            for (let i = 0; i < k; i++) sumK += s3.probs[s3.top[i]];
            const invK = 1 / Math.max(1e-8, sumK);
            for (let i = 0; i < k; i++) runMlp(m.experts[s3.top[i]], s3.zn, s3.probs[s3.top[i]] * invK, s3.hRaw, zDim, dim);
        }
        let sq = 0;
        for (let d = 0; d < dim; d++) sq += s3.hRaw[d] * s3.hRaw[d];
        if (sq > 1e-12) {
            const inv = 1 / Math.sqrt(sq / dim + 1e-6);
            for (let d = 0; d < dim; d++) outH[d] = s3.hRaw[d] * inv * m.hScale[d] + m.hBias[d];
        } else {
            for (let d = 0; d < dim; d++) outH[d] = m.hBias[d];
        }
        return outH;
    }

    // NLS2 fallback
    const dim = m.dim;
    outH.fill(0);
    for (let i = 0; i < nBag; i++) axpy(outH, m.trunk, idx[i] * dim, val[i] * m.trunkStep, dim);
    if ((m.basis || 1) > 1) {
        const tmp = m._tmp || (m._tmp = new Float32Array(dim));
        for (let b = 1; b < m.basis; b++) {
            tmp.fill(0);
            const off = b * nBag;
            for (let i = 0; i < nBag; i++) axpy(tmp, m.trunk, idx[i] * dim, val[off + i] * m.trunkStep, dim);
            const bOff = b * dim;
            for (let d = 0; d < dim; d++) outH[d] += tmp[d] * m.basisW[bOff + d];
        }
    }
    return outH;
}

// ============================================================================
// 6. Decoding Head, Flavour Steering & Sampler Prediction
// ============================================================================
function getFlavourLogVector(m, bits) {
    const mask = bits & 7;
    if (!mask || !m.flavourLx) return null;
    if (!m._flavCache) m._flavCache = new Array(8).fill(null);
    if (m._flavCache[mask]) return m._flavCache[mask];

    const scaleLx = m.flavourLx instanceof Uint8Array ? 2.5 / 254 : 2.5 / 65534;
    const scaleCy = m.flavourCy instanceof Uint8Array ? 2.5 / 254 : 2.5 / 65534;
    const cyBits = mask & 6;
    let cyStats = null;
    if (cyBits === 6) {
        let n = 0,
            sum = 0;
        for (let t = 1; t <= m.nTags; t++) {
            if (m.flavourCy[t] > 0) {
                sum += (m.flavourCy[t] - 1) * scaleCy - 1.25;
                n++;
            }
        }
        const mu = n > 0 ? sum / n : 0;
        let absSum = 0;
        for (let t = 1; t <= m.nTags; t++) {
            if (m.flavourCy[t] > 0) absSum += Math.abs((m.flavourCy[t] - 1) * scaleCy - 1.25 - mu);
        }
        const absMu = n > 0 ? absSum / n : 0;
        let sq = 0;
        for (let t = 1; t <= m.nTags; t++) {
            if (m.flavourCy[t] > 0) {
                const d = Math.abs((m.flavourCy[t] - 1) * scaleCy - 1.25 - mu) - absMu;
                sq += d * d;
            }
        }
        cyStats = { mu, absMu, absSd: n > 1 && sq > 1e-12 ? Math.sqrt(sq / n) : 1 };
    }

    const out = new Float64Array(m.nTags + 1);
    for (let t = 1; t <= m.nTags; t++) {
        let v = 0;
        if (mask & 1) {
            if (m.flavourLx[t] === 0) {
                out[t] = -Infinity;
                continue;
            }
            v += (m.flavourLx[t] - 1) * scaleLx - 1.25;
        }
        if (cyBits) {
            if (m.flavourCy[t] === 0) {
                out[t] = -Infinity;
                continue;
            }
            const cy = (m.flavourCy[t] - 1) * scaleCy - 1.25;
            if (cyBits === 2) v += cy;
            else if (cyBits === 4) v -= cy;
            else v += ((Math.abs(cy - cyStats.mu) - cyStats.absMu) / cyStats.absSd) * 0.35;
        }
        out[t] = v;
    }
    m._flavCache[mask] = out;
    return out;
}

function steerLogits(m, slot, logits, priors, tokLen) {
    if (!priors || !priors.length) return;
    if (!m._steerBuf || m._steerBuf.n !== m.nTags) {
        const n = m.nTags;
        m._steerBuf = {
            n,
            cands: new Int32Array(n + 1),
            vals: new Float64Array(n + 1),
            topPost: new Int32Array(n + 1),
            lift: new Float64Array(n + 1),
            pool: new Int32Array(n + 1),
            sortBuf: new Int32Array(n + 1),
            fBuf: new Float64Array(n + 1),
            logUF: new Float64Array(n + 1),
            uPmi: new Float64Array(n + 1),
            inPool: new Int32Array(n + 1),
            stamp: 1,
        };
    }
    const sb = m._steerBuf;
    let f = 0,
        maxV = -Infinity;
    for (let t = 1; t <= m.nTags; t++) {
        const v = logits[t];
        if (v === -Infinity) continue;
        let banned = false;
        for (const p of priors) {
            if (p[t] === -Infinity && (slot === 0 || (m.flavourLx && m.flavourLx[t] === 0))) {
                banned = true;
                break;
            }
        }
        if (banned) logits[t] = -Infinity;
        else {
            sb.cands[f] = t;
            sb.vals[f] = v;
            f++;
            if (v > maxV) maxV = v;
        }
    }
    if (f <= 1 || maxV === -Infinity) return;

    const len = tokLen >= 0 ? tokLen : m.remap?.seqN ?? 512;
    const g = !m.h0Mean || len <= 4 ? 0 : len >= 52 ? 1 : (len - 4) / 48;
    const d = Math.min(1, Math.max(0, len / 96));
    const w = Math.min(f, Math.max(2, Math.round(220 * (1 - g) + 48 * g)));
    const sorted = sb.vals.subarray(0, f);
    sorted.sort();
    const thresh = sorted[f - w];
    const span = Math.max(m.h0Mean ? 0.02 : 0.05, maxV - thresh);

    let muPair = null;
    if (g > 0 && m.h0Mean && m.B) {
        if (!m._muPair) {
            if (!m._h0Empty) {
                m._h0Empty = new Float32Array(m.dim);
                runTrunk(m, new Int32Array(0), new Float32Array(0), 0, m._h0Empty);
            }
            const evalPrior = (h) => {
                const out = new Float32Array(NUM_SLOTS * (m.nTags + 1));
                const st = new Float32Array(m.dim);
                const st2 = new Float32Array(m.dim);
                for (let i = 0; i < m.dim; i++) st[i] = h[i] + m.P[i];
                for (let s = 0; s < NUM_SLOTS; s++) {
                    slotStep(m, s, st, st2, m.dim, m.eStep || 1);
                    const bOff = s * (m.nTags + 1);
                    out[bOff] = m.B[bOff];
                    for (let t = 1; t <= m.nTags; t++) {
                        const b = m.B[bOff + t];
                        out[bOff + t] = b === -Infinity ? -Infinity : b + dot(m.E, (t - 1) * m.dim, st2, m.dim);
                    }
                    if (s + 1 < NUM_SLOTS) {
                        for (let i = 0; i < m.dim; i++) st[i] += m.P[(s + 1) * m.dim + i];
                    }
                }
                return out;
            };
            m._muPair = { full: evalPrior(m.h0Mean), empty: evalPrior(m._h0Empty) };
        }
        muPair = m._muPair;
    }

    const xOff = slot * (m.nTags + 1);
    let M = 0;
    for (let i = 0; i < f; i++) {
        const t = sb.cands[i];
        const v = logits[t];
        if (v < thresh) continue;
        const lift = muPair ? v - ((1 - d) * muPair.empty[xOff + t] + d * muPair.full[xOff + t]) : v;
        let k = M;
        while (k > 0 && lift > sb.lift[sb.topPost[k - 1]]) {
            sb.topPost[k] = sb.topPost[k - 1];
            k--;
        }
        sb.topPost[k] = t;
        sb.lift[t] = lift;
        M++;
    }
    if (M <= 1) return;

    const E = g > 0.1 && muPair ? Math.min(M, Math.max(16, Math.round(M * (1 - 0.4 * g)))) : M;
    if (E <= 1) return;

    sb.stamp = (sb.stamp + 1) | 0;
    if (sb.stamp <= 0) {
        sb.inPool.fill(0);
        sb.stamp = 1;
    }
    const stamp = sb.stamp;
    const denom = E - 1;
    for (let i = 0; i < E; i++) {
        const t = sb.topPost[i];
        sb.pool[i] = t;
        sb.inPool[t] = stamp;
        sb.logUF[t] = 0;
        sb.uPmi[t] = 0.06 + ((denom - i) / denom) * 0.94;
    }

    const invP = 1 / priors.length;
    for (const p of priors) {
        let n = 0;
        for (let i = 0; i < E; i++) {
            const t = sb.pool[i];
            const val = Number.isNaN(p[t]) || p[t] === -Infinity ? 0 : p[t];
            let k = n;
            while (k > 0 && val < sb.fBuf[k - 1]) {
                sb.fBuf[k] = sb.fBuf[k - 1];
                sb.sortBuf[k] = sb.sortBuf[k - 1];
                k--;
            }
            sb.fBuf[k] = val;
            sb.sortBuf[k] = t;
            n++;
        }
        let i = 0;
        while (i < E) {
            let j = i;
            const v = sb.fBuf[i];
            while (j + 1 < E && Math.abs(sb.fBuf[j + 1] - v) <= 1e-12) j++;
            const rankLog = Math.log(0.06 + ((0.5 * (i + j)) / denom) * 0.94) * invP;
            for (let k = i; k <= j; k++) sb.logUF[sb.sortBuf[k]] += rankLog;
            i = j + 1;
        }
    }

    const invSpan = 1 / span;
    const z = muPair ? 0.7 * g : 0;
    let poolMax = -Infinity;
    for (let i = 0; i < E; i++) {
        const t = sb.pool[i];
        const a = (1 - z) * Math.exp(-0.5 * (maxV - logits[t]) * invSpan) + z * sb.uPmi[t];
        const b = Math.exp(sb.logUF[t]);
        const v = maxV + 2.2 * span * (Math.pow(a, 0.38) * Math.pow(b, 0.62) - 1);
        logits[t] = v;
        if (v > poolMax) poolMax = v;
    }
    let outMax = poolMax;
    const cap = poolMax - 0.35 * span;
    for (let i = 0; i < f; i++) {
        const t = sb.cands[i];
        if (sb.inPool[t] === stamp) continue;
        let v = logits[t];
        if (v > cap) {
            v = cap - 0.15 * (maxV - v);
            logits[t] = v;
        }
        if (v > outMax) outMax = v;
    }
    const shift = maxV - outMax;
    if (shift !== 0 && Number.isFinite(shift)) {
        for (let i = 0; i < f; i++) logits[sb.cands[i]] += shift;
    }
}

function slotStep(m, slot, state, out, dim, eStep) {
    const gOff = slot * dim;
    for (let d = 0; d < dim; d++) out[d] = m.G[gOff + d] * state[d];
    if ((m.slotRank || 0) > 0) {
        if (m.U3) {
            const u = m.U3[slot],
                v = m.V3[slot],
                sc = u.step * v.step;
            for (let r = 0; r < m.slotRank; r++) {
                const z = dot(u.data, r * dim, state, dim) * sc;
                if (z !== 0) axpy(out, v.data, r * dim, z, dim);
            }
        } else {
            const tmp = m._uTmp || (m._uTmp = new Float32Array(m.slotRank));
            const base = slot * m.slotRank * dim;
            for (let r = 0; r < m.slotRank; r++) tmp[r] = dot(m.U, base + r * dim, state, dim);
            for (let r = 0; r < m.slotRank; r++) if (tmp[r] !== 0) axpy(out, m.V, base + r * dim, tmp[r], dim);
        }
    }
    for (let d = 0; d < dim; d++) out[d] *= eStep;
}

function addChosenTag(m, tagId, state, dim) {
    if (m.cDown && m.cUp) {
        const sc = m.cDown.step * m.cUp.step;
        const off = (tagId - 1) * m.cRank;
        for (let r = 0; r < m.cRank; r++) {
            const v = m.cDown.data[off + r];
            if (v !== 0) axpy(state, m.cUp.data, r * dim, v * sc, dim);
        }
    } else {
        axpy(state, m.C || m.E, (tagId - 1) * dim, m.C ? m.cStep || 1 : m.eStep || 1, dim);
    }
}

function scoreSlot(m, slot, state, logits, used, allowMask, bOff, nullScore) {
    logits[0] = slot !== 0 ? nullScore : -Infinity;
    for (let t = 1; t <= m.nTags; t++) {
        if ((used && used[t] !== 0) || (allowMask && allowMask[t] === 0)) {
            logits[t] = -Infinity;
            continue;
        }
        const b = bOff >= 0 ? m.B[bOff + t] : 0;
        if (b === -Infinity) {
            logits[t] = -Infinity;
            continue;
        }
        logits[t] = b + dot(m.E, (t - 1) * m.dim, state, m.dim);
    }
}

function snapToGrid(val, grid) {
    let best = grid[0];
    let bestDist = Math.abs(val - best);
    for (let i = 1; i < grid.length; i++) {
        const d = Math.abs(val - grid[i]);
        if (d < bestDist) {
            bestDist = d;
            best = grid[i];
        }
    }
    return best;
}

export function inferPolicy(m, buf, nBag, { fluid = false, unique = false, dgp = true } = {}) {
    runTrunk(m, buf.idx, buf.val, nBag, buf.h);

    const flavBits = (fluid ? 2 : 0) | (unique ? 4 : 0);
    const priors = [];
    if ((flavBits & 1) && m.flavourLx) priors.push(getFlavourLogVector(m, 1));
    if ((flavBits & 6) && m.flavourCy) priors.push(getFlavourLogVector(m, flavBits & 6));
    const tokLen = typeof m.remap?.seqN === "number" ? m.remap.seqN : 512;

    const logits = new Float64Array(m.nTags + 1);
    const state = buf.state;
    const state2 = buf.state2;
    const used = buf.used;

    // Slot 0
    for (let d = 0; d < m.dim; d++) state[d] = buf.h[d] + m.P[d];
    slotStep(m, 0, state, state2, m.dim, m.eStep || 1);
    const allow0 = m.B && m.flavourLx ? m.flavourLx : null;
    scoreSlot(m, 0, state2, logits, null, allow0, m.B ? 0 : -1, -Infinity);
    if (priors.length) steerLogits(m, 0, logits, priors, tokLen);

    let pick0 = 1,
        best0 = -Infinity;
    for (let t = 1; t <= m.nTags; t++) {
        if (logits[t] > best0) {
            best0 = logits[t];
            pick0 = t;
        }
    }

    // Slots 1..3
    used.fill(0);
    if (pick0 !== 0) {
        used[pick0] = 1;
        addChosenTag(m, pick0, state, m.dim);
    }
    for (let d = 0; d < m.dim; d++) state[d] += m.P[m.dim + d];

    const ids13 = [0, 0, 0];
    const noSampler = !(dgp && m.WT && m.Wp && m.gapW);
    for (let s = 1; s < NUM_SLOTS; s++) {
        if (s === 3 && ids13[1] === 0) break;
        slotStep(m, s, state, state2, m.dim, m.eStep || 1);
        const bOff = m.B ? s * (m.nTags + 1) : -1;
        const nullScore = bOff >= 0 ? m.B[bOff] + (m.nullBias || 0) : m.nullBias || 0;
        scoreSlot(m, s, state2, logits, used, null, bOff, nullScore);
        if (priors.length) steerLogits(m, s, logits, priors, tokLen);

        let pick = 0,
            best = nullScore;
        for (let t = 1; t <= m.nTags; t++) {
            if (logits[t] > best) {
                best = logits[t];
                pick = t;
            }
        }
        ids13[s - 1] = pick;
        if (pick !== 0) {
            used[pick] = 1;
            if (s + 1 < NUM_SLOTS || !noSampler) addChosenTag(m, pick, state, m.dim);
        }
        if (s + 1 < NUM_SLOTS) {
            const pOff = (s + 1) * m.dim;
            for (let d = 0; d < m.dim; d++) state[d] += m.P[pOff + d];
        }
    }

    const ids = [pick0, ids13[0], ids13[1], ids13[2]];
    const injectTags = [];
    const sceneTags = [];
    if (ids[0] > 0) injectTags.push(m.tags[ids[0] - 1]);
    if (ids[1] > 0) injectTags.push(m.tags[ids[1] - 1]);
    if (ids[2] > 0) sceneTags.push(m.tags[ids[2] - 1]);
    if (ids[3] > 0) sceneTags.push(m.tags[ids[3] - 1]);

    let gap = null,
        temperature = null,
        top_p = null,
        min_p = null;
    if (!noSampler) {
        const rawGap = m.gapB + dot(m.gapW, 0, buf.h, m.dim);
        gap = rawGap >= MIN_GAP ? rawGap : MIN_GAP;
        let t = m.tBias + m.tFromGap * gap + dot(m.WT, 0, state, m.dim);
        if (!(t >= 3 && t <= 7)) t = t < 3 ? 3 : 7;
        temperature = snapToGrid(t, TEMP_GRID);

        let p = m.pBias + m.pFromGap * gap + dot(m.Wp, 0, state, m.dim) + m.pFromT * temperature;
        if (!(p >= 0.5 && p <= 0.95)) p = p < 0.5 ? 0.5 : 0.95;
        top_p = snapToGrid(p, TOP_P_GRID);

        min_p = Math.min(1, Math.max(1e-6, Math.exp(-gap / temperature)));
    }

    return {
        ids,
        inject: injectTags.join(", "),
        scene: sceneTags.join(", "),
        gap,
        temperature,
        top_p,
        min_p,
    };
}

// ============================================================================
// 7. Tag Injection Into Prompt
// ============================================================================
export function injectStyleTags(text, scene, inject) {
    const fmt = (t) => `[ Style: ${t} ]`;
    const sceneLine = scene ? fmt(scene) : null;
    const injectLine = inject ? fmt(inject) : null;
    let out = text;

    if (sceneLine !== null) {
        let pos = text.length,
            nlCount = 0,
            fourthNl = -1;
        while (nlCount < 4 && pos > 0) {
            const idx = text.lastIndexOf("\n", pos - 1);
            if (idx < 0) break;
            pos = idx;
            nlCount++;
            if (nlCount === 4) fourthNl = idx;
        }
        const cand = nlCount > 3 ? fourthNl + 1 : nlCount === 3 ? 0 : null;
        let insertAt;
        if (cand !== null && text.length - cand >= 750) {
            insertAt = cand;
        } else {
            const back = text.length - 801;
            if (back < 0) insertAt = 0;
            else {
                const nl = text.lastIndexOf("\n", back);
                insertAt = nl < 0 ? 0 : nl + 1;
            }
        }
        out = out.slice(0, insertAt) + sceneLine + "\n" + out.slice(insertAt);
        const lastNl = out.lastIndexOf("\n");
        if (lastNl !== -1 && lastNl >= sceneLine.length && out.slice(lastNl - sceneLine.length, lastNl) === sceneLine) {
            out = `${sceneLine}\n${text}`;
        }
    }

    if (injectLine === null) return out;
    const lastNl = out.lastIndexOf("\n");
    if (lastNl === -1) {
        if (sceneLine !== null) return injectStyleTags(text, "", inject);
        return out ? `${injectLine}\n${out}` : injectLine;
    }
    if (sceneLine !== null && lastNl >= sceneLine.length && out.slice(lastNl - sceneLine.length, lastNl) === sceneLine) {
        return injectStyleTags(text, "", inject);
    }
    return `${out.slice(0, lastNl)}\n${injectLine}\n${out.slice(lastNl + 1)}`;
}
