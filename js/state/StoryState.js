import { settings } from './AppSettings.js';

export class StoryState {
    constructor(eventBus) {
        this.eventBus = eventBus;
        this.history = []; 
        this.redoStack = []; 
        this.lastRawPayload = null; 
        this.contextBoundaryIndex = -1;

        // Slot-Specific Memory & Story Settings
        this.systemPromptHistory = [];
        this.systemPrompt = "You are a helpful AI assistant.";
        this.anoteTemplate = "[Author's note: <|>]";
        this.anoteContent = "";
        this.anoteUnit = "message"; 
        this.anoteDepth = 0;
        this.anoteHistory = [];

        // Summary State
        this.summary = "";
        this.selectedAutoSumPromptTitle = "Event Log";
        this.selectedAutoSumPromptText = "Summarize the provided unsummarized events. Extract all key character actions, plot points, and dialogue beats. Format as a concise bulleted list.";
        
        // Context Toggle State
        this.disableMemory = false;
        this.disableSummary = false;

        // Slot-Specific Tool Settings
        this.nameTheme = "fantasy";
        this.nameCountMale = 3;
        this.nameCountFemale = 3;
        this.aggregationHistory = [];
        
        // Notes Kanban Board
        this.notes = [{ id: Math.random().toString(36).substr(2, 9), title: 'General Notes', cards: [] }];

        this.pinnedAvatarId = null;
        this.paperdoll_avatar = null;
        
        // Undo Snapshots for Batch Operations
        this.undoSnapshot = null;
        this.isSnapshotActive = false;

        this.trash = [];
        this.editLog = [];
    }

    emitChange() {
        this.updateContextBoundary();
        if (this.eventBus) {
            this.eventBus.dispatchEvent(new CustomEvent('state:change'));
        }
    }

    recordEdit(oldText, newText, source = 'manual') {
        const oldT = oldText.trim();
        const newT = newText.trim();
        if (!oldT && !newT) return;
        if (oldT === newT) return;
        
        this.editLog.push({ old: oldText, new: newText, source, timestamp: Date.now() });
        this.emitChange();
    }

    clearEditLog() {
        this.editLog = [];
        this.emitChange();
    }

    // --- TURN & DRAFT FACTORY (canonical object shapes) ---

    createDraft(model = '', content = '', reasoning = '', overrides = {}) {
        return {
            model,
            content,
            reasoning,
            status: 'done',
            duration: 0,
            markdownOverride: null,
            usage: null,
            isStale: false,
            ...overrides
        };
    }

    createTurn(role, { content = '', reasoning = '', model = '', duration = 0, meta = {}, markers = [], isHidden = false, wasSummarized = false } = {}) {
        return {
            role,
            isHidden,
            isBatch: false,
            activeDraftIndex: 0,
            wasSummarized,
            extractedChoices: null,
            meta,
            markers,
            drafts: [this.createDraft(model, content, reasoning, { duration })]
        };
    }

    // --- CORE DRAFT LIFECYCLE ---

    addDraft(turnIndex, draftData) {
        const turn = this.history[turnIndex];
        if (!turn || !turn.drafts) return -1;
        const draft = this.createDraft();
        Object.assign(draft, draftData);
        turn.drafts.push(draft);
        turn.isBatch = true;
        this.emitChange();
        return turn.drafts.length - 1;
    }

    updateDraftContent(turnIndex, draftIndex, newContent) {
        const turn = this.history[turnIndex];
        if (!turn || !turn.drafts[draftIndex]) return;
        turn.drafts[draftIndex].content = newContent;
        this.emitChange();
    }

    setTurnHidden(turnIndex, isHidden) {
        const turn = this.history[turnIndex];
        if (!turn) return;
        turn.isHidden = !!isHidden;
        this.emitChange();
    }

    setDraftMarkdownOverride(turnIndex, draftIndex, overrideBool) {
        const turn = this.history[turnIndex];
        if (!turn || !turn.drafts[draftIndex]) return;
        turn.drafts[draftIndex].markdownOverride = (overrideBool === null) ? null : !!overrideBool;
        this.emitChange();
    }

    updateAggregationInput(index, newDisplayInput) {
        const msg = this.history[index];
        if (!msg || msg.role !== 'aggregation') return;
        const oldInstructions = msg.meta.displayInput;
        msg.meta.displayInput = newDisplayInput;
        if (oldInstructions && msg.drafts[0]?.content) {
            msg.drafts[0].content = msg.drafts[0].content.replaceAll(oldInstructions, newDisplayInput);
        }
        this.redoStack = [];
        this.emitChange();
    }

    // --- CONTEXT FLAGS & SUMMARIZATION STATE ---

    setSummary(summaryText) {
        this.summary = summaryText;
        this.emitChange();
    }

    appendSummary(summaryText) {
        if (!summaryText) return;
        this.summary = this.summary ? `${this.summary}\n\n${summaryText}` : summaryText;
        this.emitChange();
    }

    markTurnsSummarized(indicesArray) {
        let marked = 0;
        (indicesArray || []).forEach(idx => {
            if (this.history[idx]) {
                this.history[idx].wasSummarized = true;
                marked++;
            }
        });
        if (marked > 0) this.emitChange();
        return marked;
    }

    setMemoryDisabled(isDisabled) {
        this.disableMemory = !!isDisabled;
        this.emitChange();
    }

    setSummaryDisabled(isDisabled) {
        this.disableSummary = !!isDisabled;
        this.emitChange();
    }

    // --- POST-PROCESSING & TEXT SANITIZATION ---

    cleanupRecentTags(targetText, lookbackCount = 8) {
        const searchRange = Math.max(0, this.history.length - lookbackCount);
        let stripped = 0;
        for (let i = this.history.length - 1; i >= searchRange; i--) {
            const msg = this.history[i];
            if (msg.role !== 'assistant' || !msg.drafts) continue;
            msg.drafts.forEach(d => {
                if (!d.content) return;
                // Match <flag> ... </flag> or <fix> ... </fix>
                const tagRegex = /<(flag|fix)>\s*<sentence>([\s\S]*?)<\/sentence>[\s\S]*?<\/\1>/gi;
                d.content = d.content.replace(tagRegex, (match, tagName, sentenceContent) => {
                    // Strip if it matches the explicit <sentence>
                    if (sentenceContent.trim() === targetText) {
                        stripped++;
                        return ''; // Erase the flag block
                    }
                    return match; // Keep it
                });
            });
        }
        if (stripped > 0) this.emitChange();
        return stripped;
    }

    replaceDraftRawText(turnIndex, draftIndex, oldSubstring, newSubstring) {
        const turn = this.history[turnIndex];
        if (!turn || !turn.drafts[draftIndex]) return false;
        const draft = turn.drafts[draftIndex];
        if (!draft.content.includes(oldSubstring)) return false;
        draft.content = draft.content.replace(oldSubstring, newSubstring);
        this.emitChange();
        return true;
    }

    // --- HISTORY SPLICING & SANDBOX SYNC (DIRECTOR MODE) ---

    spliceTurns(afterIndex, turnsArray) {
        if (!Array.isArray(turnsArray) || turnsArray.length === 0) return 0;
        const insertAt = Math.max(0, Math.min(afterIndex + 1, this.history.length));
        this.history.splice(insertAt, 0, ...turnsArray);
        this.flushRedoToTrash();
        this.trimOldDrafts();
        this.emitChange();
        return turnsArray.length;
    }

    prependTurns(turnsArray) {
        if (!Array.isArray(turnsArray) || turnsArray.length === 0) return 0;
        this.history.unshift(...turnsArray);
        this.emitChange();
        return turnsArray.length;
    }

    commitSandboxChanges(targetIndex, modifications, newTurnsToSplice) {
        let changed = 0;

        // 1. Apply edits to existing turns
        (modifications || []).forEach(mod => {
            if (mod.turn && mod.turn._originIndex !== undefined) {
                this.recordEdit(mod.turn._originalContentSnapshot, mod.newText, 'director_mode');
                this.editTurn(mod.turn._originIndex, mod.newText);
                changed++;
            }
        });

        // 2. Splice in the new turns (sandbox-internal underscore fields stripped)
        const turnsToSplice = (newTurnsToSplice || []).map(t => {
            const clean = structuredClone(t);
            delete clean._originIndex;
            delete clean._isTargetTurn;
            delete clean._originalContentSnapshot;
            return clean;
        });
        if (turnsToSplice.length > 0) {
            this.spliceTurns(targetIndex, turnsToSplice);
            changed += turnsToSplice.length;
        }

        if (changed > 0) this.emitChange();
        return changed;
    }

    // --- GALLERY & MEDIA STATE ---

    _getGalleryData(turnIndex) {
        const turn = this.history[turnIndex];
        if (!turn || turn.role !== 'gallery' || !turn.galleryData) return null;
        return turn;
    }

    updateGalleryStatus(turnIndex, status, statusText) {
        const turn = this._getGalleryData(turnIndex);
        if (!turn) return;
        turn.galleryData.status = status;
        if (statusText !== undefined) turn.galleryData.statusText = statusText;
        this.emitChange();
    }

    appendGalleryImage(turnIndex, imageObj) {
        const turn = this._getGalleryData(turnIndex);
        if (!turn) return -1;
        const img = {
            id: 'img_' + Math.random().toString(36).substr(2, 9),
            dataUrl: imageObj?.dataUrl || '',
            model: imageObj?.model || ''
        };
        turn.galleryData.images.push(img);
        this.emitChange();
        return turn.galleryData.images.length - 1;
    }

    setGalleryActiveIndex(turnIndex, imageIndex) {
        const turn = this._getGalleryData(turnIndex);
        if (!turn) return;
        const images = turn.galleryData.images;
        if (!images || images.length === 0) return;
        // Wrap-around cycle like the old prev/next buttons
        let idx = imageIndex % images.length;
        if (idx < 0) idx += images.length;
        turn.galleryData.activeImageIndex = idx;
        this.emitChange();
    }

    setGalleryPrompt(turnIndex, promptText) {
        const turn = this._getGalleryData(turnIndex);
        if (!turn) return;
        turn.galleryData.imagePrompt = promptText;
        this.emitChange();
    }

    resetGallery(turnIndex, { skipPrompt = false } = {}) {
        const turn = this._getGalleryData(turnIndex);
        if (!turn) return;
        const data = turn.galleryData;
        data.status = (data.imagePrompt || skipPrompt) ? 'generating' : 'prompting';
        data.statusText = data.imagePrompt
            ? 'Regenerating images (elapsed: 0s)...'
            : (skipPrompt ? 'Generating images (elapsed: 0s)...' : 'Regenerating prompt (elapsed: 0s)...');
        data.startTime = Date.now();
        data.images = [];
        data.activeImageIndex = 0;
        this.emitChange();
    }

    // --- TRANSIENT CONTEXT DETACH (retry / additional-draft flows) ---
    // No emit on purpose: these are transient truncations used only for
    // prompt-payload math. The caller reattaches before any real mutation
    // (which emits via its own state method) or renders.

    detachTurnsAt(turnIndex) {
        if (turnIndex < 0 || turnIndex >= this.history.length) return null;
        const tail = this.history.splice(turnIndex + 1);
        const target = this.history.pop();
        return { target, tail };
    }

    reattachTurnsAt(detached) {
        if (!detached || !detached.target) return false;
        this.history.push(detached.target);
        if (detached.tail && detached.tail.length > 0) {
            this.history.push(...detached.tail);
        }
        return true;
    }

    getEditLogAsJsonl() {
        return this.editLog.map(entry => JSON.stringify({ slop: entry.old, human: entry.new })).join('\n');
    }

    clear(resetSettings = false) {
        this.history = [];
        this.redoStack = [];
        this.lastRawPayload = null;
        this.contextBoundaryIndex = -1;
        this.summary = "";
        
        this.undoSnapshot = null;
        this.isSnapshotActive = false;
        
        this.trash = [];
        this.editLog = [];

        if (resetSettings) {
            this.disableMemory = false;
            this.disableSummary = false;
            this.systemPromptHistory = [];
            this.systemPrompt = "You are a helpful AI assistant.";
            this.anoteTemplate = "[Author's note: <|>]";
            this.anoteContent = "";
            this.anoteUnit = "message"; 
            this.anoteDepth = 0;
            this.anoteHistory = [];
            
            this.nameTheme = "fantasy";
            this.nameCountMale = 3;
            this.nameCountFemale = 3;
            this.aggregationHistory = [];
            this.notes = [{ id: Math.random().toString(36).substr(2, 9), title: 'General Notes', cards: [] }];
            this.pinnedAvatarId = null;
            this.paperdoll_avatar = null;
        }
    }

    // --- NOTES KANBAN BOARD METHODS ---
    
    addNoteColumn(title = 'New Column') {
        const id = Math.random().toString(36).substr(2, 9);
        this.notes.push({ id, title, cards: [] });
        this.emitChange();
        return id;
    }

    updateNoteColumnTitle(colId, newTitle) {
        const col = this.notes.find(c => c.id === colId);
        if (col) col.title = newTitle;
        this.emitChange();
    }

    deleteNoteColumn(colId) {
        this.notes = this.notes.filter(c => c.id !== colId);
        this.emitChange();
    }

    addNoteCard(colId, content = '') {
        const col = this.notes.find(c => c.id === colId);
        if (col) {
            const newCard = { id: Math.random().toString(36).substr(2, 9), content };
            col.cards.push(newCard);
            this.emitChange();
            return newCard.id;
        }
        return null;
    }

    updateNoteCard(colId, cardId, content) {
        const col = this.notes.find(c => c.id === colId);
        if (col) {
            const card = col.cards.find(c => c.id === cardId);
            if (card) {
                card.content = content;
                this.emitChange();
            }
        }
    }

    deleteNoteCard(colId, cardId) {
        const col = this.notes.find(c => c.id === colId);
        if (col) {
            col.cards = col.cards.filter(c => c.id !== cardId);
            this.emitChange();
        }
    }

    moveNoteCard(cardId, oldColId, newColId) {
        const oldCol = this.notes.find(c => c.id === oldColId);
        const newCol = this.notes.find(c => c.id === newColId);
        if (oldCol && newCol) {
            const cardIndex = oldCol.cards.findIndex(c => c.id === cardId);
            if (cardIndex !== -1) {
                const [card] = oldCol.cards.splice(cardIndex, 1);
                newCol.cards.push(card);
                this.emitChange();
            }
        }
    }

    importNotesBoard(notesArray) {
        if (Array.isArray(notesArray)) {
            this.notes = notesArray;
            this.emitChange();
        }
    }

    // --- END NOTES METHODS ---

    pushToTrash(turn) {
        if (!turn || !turn.drafts) return;
        if (['gallery', 'choices', 'aggregation'].includes(turn.role)) return;

        // Iterate backwards so draft 1 is pushed after draft 2, placing it higher (newer) in unshift
        for (let i = turn.drafts.length - 1; i >= 0; i--) {
            const d = turn.drafts[i];
            if (!d.content && !d.reasoning) continue;
            
            this.trash.unshift({
                id: Math.random().toString(36).substr(2, 9),
                role: turn.role,
                model: d.model || '',
                content: d.content || '',
                reasoning: d.reasoning || '',
                duration: d.duration || 0,
                deletedAt: Date.now()
            });
        }
        this.trash = this.trash.slice(0, 20); // Keep max 20 flat drafts
        this.emitChange();
    }

    flushRedoToTrash() {
        for (const item of this.redoStack) {
            if (item && item.type !== 'snapshot' && item.drafts) {
                this.pushToTrash(item);
            }
        }
        this.redoStack = [];
        this.undoSnapshot = null;
        this.isSnapshotActive = false;
        this.emitChange();
    }

    restoreFromTrash(trashIndex) {
        const item = this.trash[trashIndex];
        if (!item) return -1;
        this.trash.splice(trashIndex, 1);
        
        this.flushRedoToTrash();

        this.history.push({
            role: item.role,
            isHidden: false,
            isBatch: false,
            activeDraftIndex: 0,
            wasSummarized: false,
            extractedChoices: null,
            meta: { model: item.model },
            drafts: [{
                model: item.model,
                content: item.content,
                reasoning: item.reasoning,
                status: 'done',
                duration: item.duration || 0,
                markdownOverride: null,
                usage: null,
                isStale: false
            }]
        });
        
        this.trimOldDrafts();
        this.emitChange();
        return this.history.length - 1;
    }

    injectTurn(insertIndex, role, content) {
        const wasSummarized = this.history[insertIndex] ? this.history[insertIndex].wasSummarized : false;
        
        const newTurn = {
            role,
            isHidden: false,
            isBatch: false,
            activeDraftIndex: 0,
            wasSummarized: wasSummarized,
            extractedChoices: null,
            meta: {},
            markers: [],
            drafts: [{ model: '', content, reasoning: '', status: 'done', duration: 0, markdownOverride: null, usage: null, isStale: false }]
        };
        
        // Insert right after the specified index
        this.history.splice(insertIndex + 1, 0, newTurn);
        this.flushRedoToTrash();
        this.emitChange();
    }

    addTurn(role, content, reasoning = '', meta = {}) {
        this.history.push({ 
            role, 
            isHidden: false,
            isBatch: false, 
            activeDraftIndex: 0,
            wasSummarized: false,
            extractedChoices: null,
            meta: meta,
            markers: [],
            drafts: [{ model: meta.model || '', content, reasoning, status: 'done', duration: meta.duration || 0, markdownOverride: null, usage: null, isStale: false }]
        });
        this.flushRedoToTrash();
        this.trimOldDrafts();
        this.emitChange();
    }

    addBatchTurn(count, roleOverride = 'assistant') {
        const drafts = [];
        for(let i=0; i<count; i++) {
            drafts.push({ model: '', content: '', reasoning: '', status: 'streaming', duration: 0, markdownOverride: null, usage: null, isStale: false });
        }
        this.history.push({
            role: roleOverride,
            isHidden: false,
            isBatch: true,
            activeDraftIndex: 0,
            wasSummarized: false,
            extractedChoices: null,
            meta: {},
            markers: [],
            drafts: drafts
        });
        this.flushRedoToTrash();
        this.trimOldDrafts();
        this.emitChange();
    }

    addSpecialTurn(turn_dict) {
        this.history.push(turn_dict);
        this.flushRedoToTrash();
        this.trimOldDrafts();
        this.emitChange();
    }

    markDraftsAsStale(msgIndex) {
        if (this.history[msgIndex] && this.history[msgIndex].drafts) {
            this.history[msgIndex].drafts.forEach(d => d.isStale = true);
            this.emitChange();
        }
    }

    appendBatchDrafts(msgIndex, count) {
        if (this.history[msgIndex]) {
            this.history[msgIndex].isBatch = true;
            for(let i=0; i<count; i++) {
                this.history[msgIndex].drafts.push({ model: '', content: '', reasoning: '', status: 'streaming', duration: 0, markdownOverride: null, usage: null, isStale: false });
            }
            this.emitChange();
        }
    }

    undo() {
        if (this.isSnapshotActive && this.undoSnapshot) {
            this.redoStack.push({ type: 'snapshot', data: structuredClone(this.history) });
            this.history = this.undoSnapshot;
            this.undoSnapshot = null;
            this.isSnapshotActive = false;
            this.emitChange();
            return true;
        }
        if (this.history.length > 0) {
            this.redoStack.push(this.history.pop());
            this.emitChange();
            return true;
        }
        return false;
    }

    redo() {
        if (this.redoStack.length > 0) {
            const item = this.redoStack.pop();
            if (item && item.type === 'snapshot') {
                this.undoSnapshot = structuredClone(this.history);
                this.isSnapshotActive = true;
                this.history = item.data;
                this.emitChange();
                return true;
            }
            this.history.push(item);
            this.emitChange();
            return true;
        }
        return false;
    }

    batchSetHidden(startIdx, endIdx, roleFilter, hiddenState) {
        this.undoSnapshot = structuredClone(this.history);
        this.isSnapshotActive = true;
        this.redoStack = [];
        
        let count = 0;
        for (let i = startIdx; i <= endIdx; i++) {
            if (!this.history[i]) continue;
            if (roleFilter === 'all' || this.history[i].role === roleFilter) {
                this.history[i].isHidden = hiddenState;
                count++;
            }
        }
        this.emitChange();
        return count;
    }

    batchDelete(startIdx, endIdx, roleFilter) {
        this.undoSnapshot = structuredClone(this.history);
        this.isSnapshotActive = true;
        this.redoStack = [];
        
        const toDelete = new Set();
        for (let i = startIdx; i <= endIdx; i++) {
            if (!this.history[i]) continue;
            if (roleFilter === 'all' || this.history[i].role === roleFilter) {
                toDelete.add(i);
            }
        }
        
        this.history = this.history.filter((_, i) => !toDelete.has(i));
        this.emitChange();
        return toDelete.size;
    }

    updateBatchDraft(msgIndex, draftIndex, data) {
        if (this.history[msgIndex] && this.history[msgIndex].drafts[draftIndex]) {
            Object.assign(this.history[msgIndex].drafts[draftIndex], data);
        }
    }

    setActiveDraft(msgIndex, draftIndex) {
        if (this.history[msgIndex] && this.history[msgIndex].isBatch) {
            this.history[msgIndex].activeDraftIndex = draftIndex;
            this.emitChange();
        }
    }

    getContent(index) {
        const msg = this.history[index];
        if (!msg || !msg.drafts[msg.activeDraftIndex]) return "";
        return msg.drafts[msg.activeDraftIndex].content;
    }

    getReasoning(index) {
        const msg = this.history[index];
        if (!msg || !msg.drafts[msg.activeDraftIndex]) return "";
        return msg.drafts[msg.activeDraftIndex].reasoning;
    }

    deleteTurn(index) {
        if (index >= 0 && index < this.history.length) {
            this.pushToTrash(this.history[index]);
            this.history.splice(index, 1);

            this.emitChange();
        }
    }

    editTurn(index, newContent) {
        if (index >= 0 && index < this.history.length) {
            const msg = this.history[index];
            msg.drafts[msg.activeDraftIndex].content = newContent;
            // Purposely NOT setting msg.isBatch = false so parallel drafts remain accessible
            this.flushRedoToTrash();

            this.emitChange();
        }
    }

    trimOldDrafts(keepCount = 4) {
        if (this.history.length <= keepCount) return;
        const cutoffIdx = this.history.length - keepCount;

        for (let i = 0; i < cutoffIdx; i++) {
            const msg = this.history[i];
            if (msg.isBatch) {
                const activeDraft = msg.drafts[msg.activeDraftIndex];
                msg.isBatch = false;
                msg.activeDraftIndex = 0;
                msg.drafts = [activeDraft];
                this.emitChange();
            }
        }
    }

    _calculateContextInclusion(isSummarizing = false, summarizePromptText = "", ephemeralAnoteSuffix = "") {
        const charsRatio = parseFloat(settings.charsPerToken) || 4.0;
        
        let sysAnoteString = "";
        if (!this.disableMemory) {
            sysAnoteString += this.systemPrompt.trim();
        }

        let combinedAnote = this.anoteContent.trim();
        const suffix = (ephemeralAnoteSuffix || '').trim();
        if (suffix) {
            combinedAnote = combinedAnote ? `${combinedAnote}\n${suffix}` : suffix;
        }
        
        if (!this.disableMemory && !isSummarizing && this.anoteUnit === "message" && combinedAnote) {
            if (sysAnoteString) sysAnoteString += "\n";
            sysAnoteString += this.anoteTemplate.replace('<|>', combinedAnote);
        }

        let sumLength = 0;
        if (!this.disableSummary && this.summary.trim()) {
            sumLength = Math.ceil((this.summary.trim().length + 20) / charsRatio);
        }

        let summarizerPromptTokens = 0;
        if (isSummarizing) {
            summarizerPromptTokens = Math.ceil(summarizePromptText.length / charsRatio);
        }

        let unchangingTokens = Math.ceil(sysAnoteString.length / charsRatio) + parseInt(settings.maxTokens) + sumLength + summarizerPromptTokens;
        let budget = parseInt(settings.contextLength) - unchangingTokens;

        let includedHistoryMsgs = [];
        let includedIndices = [];
        let boundaryIndex = -1;

        let skipIndices = new Set();
        for (let i = 0; i < this.history.length; i++) {
            if (this.history[i].role === 'aggregation' && this.history[i].meta && this.history[i].meta.aggregatedMsgIndex !== undefined) {
                skipIndices.add(this.history[i].meta.aggregatedMsgIndex);
            }
        }

        for (let i = this.history.length - 1; i >= 0; i--) {
            if (this.history[i].role === 'choices' || this.history[i].role === 'gallery' || skipIndices.has(i) || this.history[i].isHidden) {
                continue;
            }

            let msgContent = this.getContent(i);
            msgContent = settings.applyRegexes(msgContent, 'outgoing');
            
            let T = Math.ceil(msgContent.length / charsRatio); 
            if (budget - T >= 0) {
                budget -= T;
                
                let outputRole = this.history[i].role;
                if (outputRole === 'aggregation' || outputRole === 'system') {
                    outputRole = 'user'; 
                }
                
                includedHistoryMsgs.unshift({ role: outputRole, content: msgContent });
                includedIndices.unshift(i);
            } else {
                boundaryIndex = i; // This is where the context gets chopped off
                break; // Stop looking further back
            }
        }

        return { includedHistoryMsgs, includedIndices, boundaryIndex };
    }

    updateContextBoundary() {
        // Just run the math and grab the boundary index
        const { boundaryIndex } = this._calculateContextInclusion();
        this.contextBoundaryIndex = boundaryIndex;
    }

    buildPromptPayload(isSummarizing = false, summarizePromptText = "", ephemeralAnoteSuffix = "") {
        // 1. Get the included messages using the shared logic
        const { includedHistoryMsgs, includedIndices } = this._calculateContextInclusion(isSummarizing, summarizePromptText, ephemeralAnoteSuffix);
        const messages = [];

        // 2. Prepend System Prompt & Summary
        if (!this.disableMemory && this.systemPrompt.trim() !== "") {
            messages.push({ role: "system", content: this.systemPrompt.trim() });
        }

        if (!this.disableSummary && this.summary.trim()) {
            messages.push({ role: "system", content: `<summary>\n${this.summary.trim()}\n</summary>` });
        }

        // 3. Merge consecutive turns with the same role
        let mergedHistory = [];
        for (let i = 0; i < includedHistoryMsgs.length; i++) {
            const m = includedHistoryMsgs[i];
            if (mergedHistory.length > 0 && mergedHistory[mergedHistory.length - 1].role === m.role) {
                mergedHistory[mergedHistory.length - 1].content += "\n\n" + m.content;
            } else {
                mergedHistory.push({ ...m });
            }
        }

        mergedHistory.forEach(m => messages.push(m));

        // 4. Inject Author's Note
        if (!this.disableMemory && !isSummarizing) {
            let anote = this.anoteContent.trim();
            const suffix = (ephemeralAnoteSuffix || '').trim();
            if (suffix) {
                anote = anote ? `${anote}\n${suffix}` : suffix;
            }
            if (anote !== "") {
                const formattedAnote = this.anoteTemplate.replace('<|>', anote);
                const depth = parseInt(this.anoteDepth, 10);

                if (this.anoteUnit === "message") {
                    const insertIndex = Math.max((this.summary.trim() ? 2 : 1), messages.length - depth);
                    messages.splice(insertIndex, 0, { role: "system", content: formattedAnote });
                } 
                else if (this.anoteUnit === "sentence") {
                    for (let i = messages.length - 1; i >= 0; i--) {
                        if (messages[i].role === 'user') {
                            let text = messages[i].content;
                            const sentenceRegex = /(?<=[.!?\n])\s+/;
                            let sentences = text.split(sentenceRegex);
                            if (sentences.length === 1) sentences = [text]; 
                            
                            const targetIdx = Math.max(0, sentences.length - depth);
                            sentences.splice(targetIdx, 0, `\n${formattedAnote}\n`);
                            messages[i].content = sentences.join(' ').trim();
                            break;
                        }
                    }
                }
            }
        }

        // 5. Append trailing instructions/formatting
        if (isSummarizing) {
            messages.push({ role: "user", content: summarizePromptText });
        } else {
            if (settings.forceThink) {
                messages.push({ role: 'assistant', content: '<think>\n' });
            }
        }

        return { messages, includedIndices };
    }


    // --- TIMELINE MARKER METHODS ---
    
    addMarker(msgIndex, markerData) {
        if (msgIndex < 0 || msgIndex >= this.history.length) return;
        const msg = this.history[msgIndex];
        if (!msg.markers) msg.markers = [];
        msg.markers.push(markerData);
        this.emitChange();
    }

    updateMarker(msgIndex, markerId, newData) {
        if (msgIndex < 0 || msgIndex >= this.history.length) return;
        const msg = this.history[msgIndex];
        if (!msg.markers) return;
        
        const marker = msg.markers.find(m => m.id === markerId);
        if (!marker) return;

        // Partner sync logic (if name or tags changed on an interval)
        if (marker.intervalId && marker.intervalId !== 'manual' && (newData.name !== undefined || newData.tags !== undefined)) {
            this.history.forEach(otherMsg => {
                if (!otherMsg.markers) return;
                otherMsg.markers.forEach(partner => {
                    if (partner.intervalId === marker.intervalId && partner.id !== marker.id) {
                        if (newData.name !== undefined) partner.name = newData.name;
                        if (newData.tags !== undefined) partner.tags = [...newData.tags];
                    }
                });
            });
        }

        Object.assign(marker, newData);
        this.emitChange();
    }

    deleteMarker(msgIndex, markerId, deletePartner = false) {
        if (msgIndex < 0 || msgIndex >= this.history.length) return;
        const msg = this.history[msgIndex];
        if (!msg.markers) return;

        const targetIdx = msg.markers.findIndex(m => m.id === markerId);
        if (targetIdx === -1) return;

        const marker = msg.markers[targetIdx];
        
        if (deletePartner && marker.intervalId && marker.intervalId !== 'manual') {
            this.history.forEach(otherMsg => {
                if (!otherMsg.markers) return;
                const pIdx = otherMsg.markers.findIndex(m => m.intervalId === marker.intervalId && m.id !== marker.id);
                if (pIdx !== -1) {
                    otherMsg.markers.splice(pIdx, 1);
                }
            });
        }

        msg.markers.splice(targetIdx, 1);
        this.emitChange();
    }

    convertMarkerToPoint(msgIndex, markerId) {
        if (msgIndex < 0 || msgIndex >= this.history.length) return;
        const msg = this.history[msgIndex];
        if (!msg.markers) return;
        
        const marker = msg.markers.find(m => m.id === markerId);
        if (marker) {
            marker.type = 'point';
            delete marker.intervalId;
            this.emitChange();
        }
    }

    applyTimelineGeneratorMarkers(markersToApply) {
        let appliedCount = 0;
        markersToApply.forEach(mk => {
            const arrIndex = mk.msgNum - 1;
            if (arrIndex >= 0 && arrIndex < this.history.length) {
                const msg = this.history[arrIndex];
                if (!msg.markers) msg.markers = [];
                
                msg.markers.push({
                    id: Math.random().toString(36).substr(2, 9),
                    type: mk.type,
                    name: mk.name,
                    tags: mk.tags,
                    intervalId: mk.intervalId
                });
                appliedCount++;
            }
        });
        if (appliedCount > 0) this.emitChange();
        return appliedCount;
    }

    moveMarkers(fromIndex, toIndex) {
        if (fromIndex < 0 || fromIndex >= this.history.length) return;
        if (toIndex < 0 || toIndex >= this.history.length) return;
        
        const fromMsg = this.history[fromIndex];
        const toMsg = this.history[toIndex];
        
        if (fromMsg.markers && fromMsg.markers.length > 0) {
            if (!toMsg.markers) toMsg.markers = [];
            toMsg.markers.push(...fromMsg.markers);
            fromMsg.markers = [];
            this.emitChange();
        }
    }

    // --- END TIMELINE MARKER METHODS ---

    loadFromData(data) {
        this.history = data.history || [];
        this.history.forEach(m => { 
            if(m.wasSummarized === undefined) m.wasSummarized = false;
            if(m.isHidden === undefined) m.isHidden = false;
            if(!m.meta) m.meta = {};
            if(!m.markers) m.markers = [];
            if(m.drafts) {
                m.drafts.forEach(d => {
                    if (d.isStale === undefined) d.isStale = false;
                });
            }
        });
        this.redoStack = data.redoStack || [];
        this.contextBoundaryIndex = data.contextBoundaryIndex !== undefined ? data.contextBoundaryIndex : -1;
        
        this.summary = data.summary || "";
        this.selectedAutoSumPromptTitle = data.selectedAutoSumPromptTitle || "Event Log";
        this.selectedAutoSumPromptText = data.selectedAutoSumPromptText || "Summarize the provided unsummarized events. Extract all key character actions, plot points, and dialogue beats. Format as a concise bulleted list.";

        this.systemPromptHistory = data.systemPromptHistory || [];
        this.systemPrompt = data.systemPrompt !== undefined ? data.systemPrompt : "You are a helpful AI assistant.";
        this.anoteTemplate = data.anoteTemplate !== undefined ? data.anoteTemplate : "[Author's note: <|>]";
        this.anoteContent = data.anoteContent !== undefined ? data.anoteContent : "";
        this.anoteUnit = data.anoteUnit !== undefined ? data.anoteUnit : "message";
        this.anoteDepth = data.anoteDepth !== undefined ? data.anoteDepth : 0;
        this.anoteHistory = data.anoteHistory || [];
        
        this.trash = data.trash || [];
        this.editLog = data.editLog || [];

        this.nameTheme = data.nameTheme !== undefined ? data.nameTheme : "fantasy";
        this.nameCountMale = data.nameCountMale !== undefined ? data.nameCountMale : 3;
        this.nameCountFemale = data.nameCountFemale !== undefined ? data.nameCountFemale : 3;
        this.aggregationHistory = data.aggregationHistory || [];
        
        this.notes = data.notes || [{ id: Math.random().toString(36).substr(2, 9), title: 'General Notes', cards: [] }];
        this.disableMemory = data.disableMemory || false;
        this.disableSummary = data.disableSummary || false;
        this.pinnedAvatarId = data.pinnedAvatarId || null;
        this.paperdoll_avatar = data.paperdoll_avatar !== undefined ? data.paperdoll_avatar : null;

        // Do not emitChange here since the storyState may not be ready
    }

    exportData(forSync = false) {
        const exportedHistory = this.history.map(m => {
            if (forSync && m.role === 'gallery') {
                const clone = structuredClone(m);
                if (clone.galleryData && clone.galleryData.images) {
                    // Blank out the heavy dataUrls for cloud sync, keep local IndexedDB intact
                    clone.galleryData.images.forEach(img => img.dataUrl = ""); 
                }
                return clone;
            }
            return m;
        });

        return { 
            history: exportedHistory, 
            redoStack: this.redoStack, 
            contextBoundaryIndex: this.contextBoundaryIndex,
            summary: this.summary,
            selectedAutoSumPromptTitle: this.selectedAutoSumPromptTitle,
            selectedAutoSumPromptText: this.selectedAutoSumPromptText,
            systemPromptHistory: this.systemPromptHistory,
            systemPrompt: this.systemPrompt,
            anoteTemplate: this.anoteTemplate,
            anoteContent: this.anoteContent,
            anoteUnit: this.anoteUnit,
            anoteDepth: this.anoteDepth,
            anoteHistory: this.anoteHistory,
            trash: this.trash,
            editLog: this.editLog,
            nameTheme: this.nameTheme,
            nameCountMale: this.nameCountMale,
            nameCountFemale: this.nameCountFemale,
            aggregationHistory: this.aggregationHistory,
            notes: this.notes,
            disableMemory: this.disableMemory,
            disableSummary: this.disableSummary,
            pinnedAvatarId: this.pinnedAvatarId,
            paperdoll_avatar: this.paperdoll_avatar
        };
    }

    exportAssetBundle() {
        const bundle = { images: {} };
        this.history.forEach(msg => {
            if (msg.role === 'gallery' && msg.galleryData && msg.galleryData.images) {
                msg.galleryData.images.forEach(img => {
                    if (img.dataUrl) bundle.images[img.id] = img.dataUrl;
                });
            }
        });
        return bundle;
    }

    importAssetBundle(bundle) {
        if (!bundle || !bundle.images) return;
        this.history.forEach(msg => {
            if (msg.role === 'gallery' && msg.galleryData && msg.galleryData.images) {
                msg.galleryData.images.forEach(img => {
                    if (bundle.images[img.id]) {
                        img.dataUrl = bundle.images[img.id];
                    }
                });
            }
        });
    }

    cleanState() {
        // 1. Clear the redo stack
        this.redoStack = [];
        // 2. Trim ALL messages down to just their single active draft
        this.trimOldDrafts(0);
        // 3. Clear out all AI "thinking/reasoning" strings and unselected gallery images
        this.history.forEach(msg => {
            if (msg.drafts) {
                msg.drafts.forEach(d => { d.reasoning = ''; });
            }
            if (msg.role === 'gallery' && msg.galleryData && msg.galleryData.images) {
                const activeIdx = msg.galleryData.activeImageIndex || 0;
                if (msg.galleryData.images.length > 0 && msg.galleryData.images[activeIdx]) {
                    msg.galleryData.images = [msg.galleryData.images[activeIdx]];
                    msg.galleryData.activeImageIndex = 0;
                }
            }
        });
    }
}