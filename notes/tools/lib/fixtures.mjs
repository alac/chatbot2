/**
 * Fixture data for screenshots. Keep app-internal details out of here;
 * this file is just the content that gets seeded into StoryState.
 */

const MODEL = 'deepseek-v4-prothinking';
const DURATION = '86.5';

export const CHAT_TURNS = [
    {
        role: 'user',
        content: "Is Nabokov being honest when he says in the prologue that it's not about authoritarianism?",
    },
    {
        role: 'assistant',
        content: [
            '## The Accident',
            '',
            '—is Nabokov letting the cause slip in the least melodramatic way possible. It has no antecedent because Krug is not telling us; the narrative is doing what his conscious mind refuses to do: note the place where his wife was fatally hurt.',
            '',
            'Look at the final hallucination aboard the car after David\'s death:',
            '',
            '> “Olga was at the wheel, Krug, a non-driver, sat beside her, his gloved hands folded in her lap; behind sat Ember and an American professor of philosophy…”',
            '',
            'That is not a random pastoral fantasy. It is Krug\'s mind, at the moment of collapse, replaying the accident that killed Olga: mountain road, night, Olga driving, a deer in the headlights.',
            '',
            'The sequence is exact: Olga dies following a car accident on a mountain road; she is taken to the hospital across the river; Krug loses her there. The “Ophelia” material is a parallel Krug and Ember keep drawing — Ophelia as a stand-in for Olga — but the actual line you\'re asking about is not literary: it is the closest Krug gets, before losing his mind, to saying *this is where I lost her*.',
        ].join('\n'),
        markers: [
            { id: 'fx-olga', type: 'point', name: 'Olga', tags: ['character'] },
            { id: 'fx-accident', type: 'interval_start', name: 'Accident', tags: ['event'], intervalId: 'fx-accident' },
        ],
    },
    {
        role: 'user',
        content: 'So the deer is doing the same work as the word “accident” in the earlier passage?',
    },
    {
        role: 'assistant',
        content: [
            'Yes — and the repetition is what makes it feel inevitable rather than clever.',
            '',
            '1. **Earlier**: “Here she had her accident” on the mountain stop with Crystal­sen.',
            '2. **Later**: the deer in the headlights, replayed as hallucination.',
            '3. **In both**: the cause is displaced onto the landscape.',
            '',
            'The line `this is where I lost her` is not a confession. It is the *shape* a confession would take if Krug could still make one.',
        ].join('\n'),
        markers: [
            { id: 'fx-accident-end', type: 'interval_end', name: 'Accident', tags: ['event'], intervalId: 'fx-accident' },
        ],
    },
];

export const CHOICES_TURN = {
    role: 'choices',
    content: '',
    extractedChoices: [
        'Follow the accident thread: compare the deer with the “Here she had her accident” passage.',
        'Stay with Ophelia: trace the parallel Krug keeps drawing between the two women.',
        'Turn to the narrator: ask why the prologue insists the book is not about authoritarianism.',
    ],
};

export { MODEL, DURATION };