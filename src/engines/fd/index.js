"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.answersAsText = exports.answerText = exports.missingRequired = exports.collectAnswers = exports.normalizeForm = exports.normalizeQuestions = exports.normalizeQuestion = exports.ENGINE_ID = void 0;
// i18n-ignore-file: re-exports form engine helpers, nothing here is shown to anyone.
// Petto Motor FD1 — Dynamic Forms Engine (bot entry point)
// Written in TypeScript: `npm run build:ts` compiles it over src/engines/fd/index.js, which is what the bot loads.
const forms = require('../../utils/forms');
exports.ENGINE_ID = 'FD1';
exports.normalizeQuestion = forms.normalizeQuestion;
exports.normalizeQuestions = forms.normalizeQuestions;
exports.normalizeForm = forms.normalizeForm;
exports.collectAnswers = forms.collectAnswers;
exports.missingRequired = forms.missingRequired;
exports.answerText = forms.answerText;
exports.answersAsText = forms.answersAsText;
