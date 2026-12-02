// i18n-ignore-file: re-exports form engine helpers, nothing here is shown to anyone.
// Petto Motor FD1 — Dynamic Forms Engine (bot entry point)
// Written in TypeScript: `npm run build:ts` compiles it over src/engines/fd/index.js, which is what the bot loads.
const forms = require('../../utils/forms');

export const ENGINE_ID = 'FD1' as const;
export const normalizeQuestion = forms.normalizeQuestion;
export const normalizeQuestions = forms.normalizeQuestions;
export const normalizeForm = forms.normalizeForm;
export const collectAnswers = forms.collectAnswers;
export const missingRequired = forms.missingRequired;
export const answerText = forms.answerText;
export const answersAsText = forms.answersAsText;
