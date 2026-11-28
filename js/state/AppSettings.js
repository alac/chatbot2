export const DEFAULT_PAPERDOLL_PROMPT = `Read the recent story messages and update the character's visual appearance, outfit, and expression as a single JSON object.

{{promptGuide}}

Current character JSON (preserve existing details unless the recent story changes them):
{{currentSpec}}

Recent story messages:
{{context}}

Answer with the JSON object only.`;

export class AppSettings {
        constructor() {
        this.apiUrl = 'https://api.openai.com/v1';
        this.useChatCompletions = true;
        this.apiKey = '';
        this.model = 'gpt-3.5-turbo';
        this.favoriteModels = []; 
        
        // Batch / Parallel
        this.parallelEnabled = false;
        this.parallelCount = 2;
        this.parallelOverrides = [
            { enabled: false, model: '' }, { enabled: false, model: '' },
            { enabled: false, model: '' }, { enabled: false, model: '' }
        ];

        this.choiceParallelEnabled = false;
        this.choiceParallelCount = 2;
        this.choiceParallelOverrides = [
            { enabled: false, model: '' }, { enabled: false, model: '' },
            { enabled: false, model: '' }, { enabled: false, model: '' }
        ];

        this.forceThink = false;
        this.quickReplies = "::Continue\nContinue the story.\n\n::Describe\nDescribe the surroundings in more detail.";
        this.qrModels = {};

        this.choicesPrompts = "::Plain\nSuggest 5 possible actions the user character could take next. Wrap each option in <choice> and </choice> tags.\n\n::Character Driven\nSuggest 5 possible actions the user character could take next based on their current state of mind and emotions. Wrap each option in <choice> and </choice> tags.\n\n::Context Driven\nSuggest 5 possible actions the user character could take next based on their various abilities, and what is afforded by the situation/location they are in. Wrap each option in <choice> and </choice> tags.\n\n::Dialogue Focused\nSuggest 5 different things the user character could say next, ranging from friendly to hostile. Wrap each option in <choice> and </choice> tags.\n\n::Unexpected Events\nSuggest 3 surprising, impulsive, or chaotic actions the user character could take to completely derail the current situation. Wrap each option in <choice> and </choice> tags.";
        this.activeChoicePromptTitle = "Plain";
        this.activeChoicePromptText = "Suggest 5 possible actions the user character could take next. Wrap each option in <choice> and </choice> tags.";

        this.trackSummary = true;
        this.summarizeModel = '';
        this.autoSummarizePrompts = "::Event Log\nSummarize the provided unsummarized events. Extract all key character actions, plot points, and dialogue beats. Format as a concise bulleted list.\n\n::Story Synopsis\nWrite a prose summary of the recent events, continuing smoothly from the previous summary.";

        // Timeline Generator
        this.timelinePrompt = "Analyze the following story chunks and identify key narrative events.\nOutput your findings as XML tags.\n- msg: the message number where it occurs\n- type: \"point\", \"interval_start\", or \"interval_end\"\n- id: (only for intervals) a unique string linking start and end (no spaces)\n- tags: comma-separated list of tags\n\nExample:\n<marker msg=\"14\" type=\"interval_start\" id=\"club_mtg\" tags=\"school, club\">Club Meeting</marker>\n<marker msg=\"15\" type=\"point\" tags=\"chris, purchase\">Chris Buys A Car</marker>\n<marker msg=\"22\" type=\"interval_end\" id=\"club_mtg\">Club Meeting</marker>";
        this.timelinePromptHistory = [];
        this.timelineChunkSize = 15;
        this.timelineOverlap = 0;

        // Samplers
        this.contextLength = 4096;
        this.charsPerToken = 4.0;
        this.maxTokens = 512;
        this.temperature = 1.0;
        this.minP = 0.0;
        this.topP = 1.0;
        this.topK = 0;
        this.topA = 0.0;
        this.typical = 1.0;
        this.tfs = 1.0;
        this.repPen = 1.0;
        this.stopSequences = "";

        // UX
        this.displayMode = 'chat';
        this.theme = 'kobold';
        this.renderMarkdown = true;
        this.visibleOutOfContext = 5;
        this.enableHaptics = false;
        this.regexes = []; 
        
        // Tools Menu Global Persistence
        this.diceNotation = "1d20";
        this.rewriterModel = 'alac/flan-t5-deslop-onnx'; // NEW
        this.highlightEnabled = false;
        this.highlightBg = '#7f1d1d';
        this.highlightFg = '#ffffff';
        this.highlightList = '';
        this.highlightTurnCount = 3;

        this.recentAdditionalDrafts = []; // Array of Arrays of strings e.g. [["gemma-4"], ["modelA", "modelB"]]

        // Image Generation Settings
        this.imgApiUrl = 'https://api.openai.com/v1';
        this.imgApiKey = '';
        this.imgModelList = 'dall-e-3\ndall-e-2';
        this.imgParallelCount = 1;
        this.imgModelOverrides = ['', '', '', ''];
        this.imgPrompts = "::variables\n{{appearance}}=A detailed character.\n{{style}}=Digital art, highly detailed.\n\n::Protagonist\nDescribe the protagonist's current appearance and emotion based on the text context.\nBase Appearance: {{appearance}}\nContext: {{context}}\n\nOutput JSON format: {\"prompts\": [\"visual description for image generator\"]}";
        this.imgMaxDimension = 512;
        this.imgQuality = 0.8;

        // Paperdoll Avatar Settings
        this.paperdollUpdatePrompt = DEFAULT_PAPERDOLL_PROMPT;
        this.paperdollContextTurns = 4;
        this.paperdollSidebarWidth = 320;
        this.paperdollFinish = 1;

        // Dynamic Style (Op3na) Settings
        this.dynamicStyleEnabled = false;
        this.dynamicStyleTagFormat = 'both';
        this.dynamicStyleContextTokens = 1000;
        this.dynamicStyleFluid = false;
        this.dynamicStyleUnique = false;

        // GitHub Sync State
        this.githubPAT = '';
        this.encryptionKey = '';
        this.gistMapping = {};
        
        // Anti-slop / Edit Tracking
        this.applyEditStats = {}; 
        this.applyEditStatsLastHash = "";

        this.lastEdited = 0;
        this.lastSyncedHash = null;
        this.syncHistory = [];
        this.load();
    }

    load() {
        const saved = localStorage.getItem('ai_proto_settings');
        if (saved) {
            Object.assign(this, JSON.parse(saved));
            if (!Array.isArray(this.favoriteModels)) this.favoriteModels = [];
            if (!Array.isArray(this.parallelOverrides)) this.parallelOverrides = [{enabled:false, model:''},{enabled:false, model:''},{enabled:false, model:''},{enabled:false, model:''}];
            if (!Array.isArray(this.choiceParallelOverrides)) this.choiceParallelOverrides = [{enabled:false, model:''},{enabled:false, model:''},{enabled:false, model:''},{enabled:false, model:''}];
            if (!this.quickReplies) this.quickReplies = "::Continue\nContinue the story.\n\n::Describe\nDescribe the surroundings in more detail.";
            if (!this.qrModels) this.qrModels = {};
            if (!Array.isArray(this.regexes)) this.regexes = [];
            if (!this.charsPerToken) this.charsPerToken = 4.0;
            if (this.visibleOutOfContext === undefined) this.visibleOutOfContext = 5;
            if (this.enableHaptics === undefined) this.enableHaptics = false;
            if (!this.autoSummarizePrompts) this.autoSummarizePrompts = "::Event Log\nSummarize the provided unsummarized events. Extract all key character actions, plot points, and dialogue beats. Format as a concise bulleted list.\n\n::Story Synopsis\nWrite a prose summary of the recent events, continuing smoothly from the previous summary.";
            
            if (!this.timelinePrompt) this.timelinePrompt = "Analyze the following story chunks and identify key narrative events.\nOutput your findings as XML tags.\n- msg: the message number where it occurs\n- type: \"point\", \"interval_start\", or \"interval_end\"\n- id: (only for intervals) a unique string linking start and end (no spaces)\n- tags: comma-separated list of tags\n\nExample:\n<marker msg=\"14\" type=\"interval_start\" id=\"club_mtg\" tags=\"school, club\">Club Meeting</marker>\n<marker msg=\"15\" type=\"point\" tags=\"chris, purchase\">Chris Buys A Car</marker>\n<marker msg=\"22\" type=\"interval_end\" id=\"club_mtg\">Club Meeting</marker>";
            if (!Array.isArray(this.timelinePromptHistory)) this.timelinePromptHistory = [];
            if (this.timelineChunkSize === undefined) this.timelineChunkSize = 15;
            if (this.timelineOverlap === undefined) this.timelineOverlap = 0;

            if (!this.choicesPrompts) {
                this.choicesPrompts = "::Plain\nSuggest 5 possible actions the user character could take next. Wrap each option in <choice> and </choice> tags.\n\n::Character Driven\nSuggest 5 possible actions the user character could take next based on their current state of mind and emotions. Wrap each option in <choice> and </choice> tags.\n\n::Context Driven\nSuggest 5 possible actions the user character could take next based on their various abilities, and what is afforded by the situation/location they are in. Wrap each option in <choice> and </choice> tags.\n\n::Dialogue Focused\nSuggest 5 different things the user character could say next, ranging from friendly to hostile. Wrap each option in <choice> and </choice> tags.\n\n::Unexpected Events\nSuggest 3 surprising, impulsive, or chaotic actions the user character could take to completely derail the current situation. Wrap each option in <choice> and </choice> tags.";
                this.activeChoicePromptTitle = "Plain";
                this.activeChoicePromptText = "Suggest 5 possible actions the user character could take next. Wrap each option in <choice> and </choice> tags.";
            }

            if (!this.diceNotation) this.diceNotation = "1d20";
            if (!this.rewriterModel) this.rewriterModel = 'alac/flan-t5-deslop-onnx';
            
            if (this.highlightEnabled === undefined) this.highlightEnabled = false;
            if (!this.highlightBg) this.highlightBg = '#7f1d1d';
            if (!this.highlightFg) this.highlightFg = '#ffffff';
            if (!this.highlightList) this.highlightList = '';
            if (!this.highlightTurnCount) this.highlightTurnCount = 3;
            if (!Array.isArray(this.recentAdditionalDrafts)) this.recentAdditionalDrafts = [];

            if (!this.imgApiUrl) this.imgApiUrl = 'https://api.openai.com/v1';
            if (this.imgApiKey === undefined) this.imgApiKey = '';
            if (!this.imgModelList) this.imgModelList = 'dall-e-3\ndall-e-2';
            if (!this.imgParallelCount) this.imgParallelCount = 1;
            if (!Array.isArray(this.imgModelOverrides)) this.imgModelOverrides = ['', '', '', ''];
            if (!this.imgPrompts) this.imgPrompts = "::variables\n{{appearance}}=A detailed character.\n{{style}}=Digital art, highly detailed.\n\n::Protagonist\nDescribe the protagonist's current appearance and emotion based on the text context.\nBase Appearance: {{appearance}}\nContext: {{context}}\n\nOutput JSON format: {\"prompts\": [\"visual description for image generator\"]}";
            if (!this.imgMaxDimension) this.imgMaxDimension = 512;
            if (!this.imgQuality) this.imgQuality = 0.8;

            if (!this.paperdollUpdatePrompt) this.paperdollUpdatePrompt = DEFAULT_PAPERDOLL_PROMPT;
            if (!this.paperdollContextTurns) this.paperdollContextTurns = 4;
            if (!this.paperdollSidebarWidth) this.paperdollSidebarWidth = 320;
            if (this.paperdollFinish === undefined) this.paperdollFinish = 1;

            if (this.dynamicStyleEnabled === undefined) this.dynamicStyleEnabled = false;
            if (!this.dynamicStyleTagFormat) this.dynamicStyleTagFormat = 'both';
            if (this.dynamicStyleContextTokens === undefined) this.dynamicStyleContextTokens = 1000;
            if (this.dynamicStyleFluid === undefined) this.dynamicStyleFluid = false;
            if (this.dynamicStyleUnique === undefined) this.dynamicStyleUnique = false;

            if (!this.gistMapping) this.gistMapping = {};
            
            if (!this.applyEditStats) this.applyEditStats = {};
            if (!this.applyEditStatsLastHash) this.applyEditStatsLastHash = "";
            
            const syncSaved = localStorage.getItem('ai_proto_settings_sync');
            if (syncSaved) {
                const parsed = JSON.parse(syncSaved);
                this.lastSyncedHash = parsed.lastSyncedHash || null;
                this.syncHistory = parsed.syncHistory || [];
            } else {
                this.lastSyncedHash = null;
                this.syncHistory = [];
            }

            if (!this.lastEdited) this.lastEdited = Date.now();
        } else {
            this.lastEdited = Date.now();
            this.lastSyncedHash = null;
            this.syncHistory = [];
        }
    }

    save() {
        this.lastEdited = Date.now();
        localStorage.setItem('ai_proto_settings', JSON.stringify(this));
    }

    updateSyncState(hash, history) {
        this.lastSyncedHash = hash;
        this.syncHistory = history;
        localStorage.setItem('ai_proto_settings_sync', JSON.stringify({
            lastSyncedHash: this.lastSyncedHash,
            syncHistory: this.syncHistory
        }));
    }

    // Includes all auth keys (useful for manual local export/import across devices)
    exportSettings() {
        return JSON.parse(JSON.stringify(this));
    }

    // Strips out sensitive/host-specific data and timestamps for Cloud Syncing hash stability
    getCloudSyncPayload() {
        const payload = this.exportSettings();
        delete payload.githubPAT;
        delete payload.encryptionKey;
        delete payload.gistMapping;
        delete payload.lastEdited;
        delete payload.lastSyncedHash;
        delete payload.syncHistory;
        delete payload.applyEditStatsLastHash;
        return payload;
    }

    importSettings(data) {
        Object.assign(this, data);
        if (!this.gistMapping) this.gistMapping = {};
        this.save();
    }

    neutralizeSamplers() {
        this.temperature = 1.0;
        this.minP = 0.0;
        this.topP = 1.0;
        this.topK = 0;
        this.topA = 0.0;
        this.typical = 1.0;
        this.tfs = 1.0;
        this.repPen = 1.0;
    }

    applyRegexes(text, type) {
        if (!text) return text;
        let res = text;
        this.regexes.forEach(rx => {
            if ((type === 'outgoing' && rx.applyOutgoing) || (type === 'visually' && rx.applyVisually)) {
                if (rx.pattern) {
                    try {
                        let r;
                        const match = rx.pattern.match(/^\/(.+)\/([a-z]*)$/i);
                        if (match) {
                            r = new RegExp(match[1], match[2] || 'g');
                        } else {
                            r = new RegExp(rx.pattern, 'g');
                        }
                        res = res.replace(r, rx.replacement);
                    } catch (e) {}
                }
            }
        });
        return res;
    }
}

export const settings = new AppSettings();