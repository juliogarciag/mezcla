import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * What lint holds the code to (AGENTS.md: "Naming", "Conditions", "Functions and exports").
 *
 * Every function's name starts with a verb from the VERBS list below, tests included.
 *
 * `__testing__` exports may only be imported by *.test.ts files.
 *
 * Every `if`, `else` and loop has braces, so each statement is on a line of its own.
 *
 * Violations fail `pnpm lint`. Keep the lists below in step with AGENTS.md.
 *
 * The project's own boundaries (AGENTS.md, "Architecture rules") go here too, as
 * `no-restricted-imports` blocks. For example, to keep `src/core` from importing a feature:
 *
 *   {
 *     files: ['src/core/**\/*.ts'],
 *     rules: {
 *       'no-restricted-imports': [
 *         'error',
 *         { patterns: [{ group: ['**\/features/**'], message: 'core imports no feature.' }] },
 *       ],
 *     },
 *   },
 *
 * A later block replaces a rule's whole setting: a block that sets `no-restricted-syntax` for some
 * files has to repeat READABLE.
 */

const TESTING_IMPORT = {
  selector: 'ImportSpecifier[imported.name="__testing__"]',
  message: '`__testing__` exports are for *.test.ts files only.',
};

/**
 * Every function's name starts with a verb (AGENTS.md, "Naming"): the first word of the name is one
 * of these, followed by a capital, a digit or nothing. `is`, `has`, `are`, `does`, `can` and
 * `should` are for functions that answer yes or no. A new verb is a one-word edit to this list, in
 * the PR that needs it, so the list stays a decision.
 */
const VERBS = [
  'is',
  'has',
  'are',
  'does',
  'can',
  'should',
  'get',
  'set',
  'build',
  'make',
  'create',
  'define',
  'find',
  'measure',
  'count',
  'take',
  'give',
  'put',
  'show',
  'clear',
  'start',
  'stop',
  'send',
  'queue',
  'load',
  'expose',
  'add',
  'remove',
  'replace',
  'select',
  'update',
  'init',
  'handle',
  'restore',
  'reset',
  'read',
  'write',
  'keep',
  'move',
  'copy',
  'hash',
  'assert',
  'expect',
  'refuse',
  'ask',
  'watch',
  'use',
  'destroy',
  'perform',
  'finish',
  'run',
  'convert',
  'record',
  'wrap',
  'clamp',
  'wait',
  'check',
  'summarize',
];
const NOT_A_VERB = `/^(?!_*(?:${VERBS.join('|')})(?:[A-Z0-9_]|$))/`;
const NAME_A_FUNCTION_WITH_A_VERB =
  "A function's name starts with a verb from VERBS in eslint.config.js (getUser, buildQuery, isExpired). Rename it, or add the verb to the list.";
// What lint can see is a function: declarations, consts and properties that hold one, methods, and
// members and parameters whose type is written as a function. A function passed around under a type
// alias is not seen.
const FUNCTIONS_ARE_VERBS = [
  `FunctionDeclaration[id.name=${NOT_A_VERB}]`,
  `VariableDeclarator[id.name=${NOT_A_VERB}] > :matches(ArrowFunctionExpression, FunctionExpression)`,
  `MethodDefinition[kind="method"][key.name=${NOT_A_VERB}]`,
  `PropertyDefinition[key.name=${NOT_A_VERB}] > :matches(ArrowFunctionExpression, FunctionExpression)`,
  `Property[kind="init"][key.name=${NOT_A_VERB}] > :matches(ArrowFunctionExpression, FunctionExpression)`,
  `TSMethodSignature[key.name=${NOT_A_VERB}]`,
  `TSPropertySignature[key.name=${NOT_A_VERB}]:has(> TSTypeAnnotation > TSFunctionType)`,
  `Identifier[name=${NOT_A_VERB}]:has(> TSTypeAnnotation > TSFunctionType)`,
].map((selector) => ({ selector, message: NAME_A_FUNCTION_WITH_A_VERB }));

/**
 * A name is read on one line of a diff, with no way to jump to where it is declared (AGENTS.md,
 * "Naming"). So: a parameter is named, never destructured, and its fields are read through it
 * (`user.name`); a name is a technical term, not part of a sentence: no article or pronoun in it
 * (`getUserAddress`, never `getWhereHeLives`); a name is never a bare preposition or a bare
 * "least"/"most" (`position`, `start`, `end`, `min`, `max`).
 */
const NAME_THE_PARAMETER =
  'Name the parameter and read its fields through it (user.name), so every line says whose field it is. Do not destructure a parameter.';
const PARAMETERS_ARE_NAMED = [
  ':function > ObjectPattern.params',
  ':function > AssignmentPattern.params > ObjectPattern.left',
].map((selector) => ({ selector, message: NAME_THE_PARAMETER }));
const SENTENCE_WORDS = 'The|An?|He|Him|His|Its?|What|Where|While';
const NOT_A_SENTENCE =
  'A name is a technical term, not part of a sentence: no article or pronoun in it (getUserAddress, maxRetryCount, never getWhereHeLives or countOfTheRetries).';
const NAMES_ARE_TERMS = [
  `Identifier[name=/[a-z0-9](${SENTENCE_WORDS})(?=[A-Z]|$)/]`,
  `Identifier[name=/^(${SENTENCE_WORDS})(?=[A-Z][a-z])/]`,
  `Identifier[name=/^(${SENTENCE_WORDS.toLowerCase()})(?=[A-Z])/]`,
  `Identifier[name=/(^|_)(${SENTENCE_WORDS.toUpperCase()})_|_(${SENTENCE_WORDS.toUpperCase()})$/]`,
].map((selector) => ({ selector, message: NOT_A_SENTENCE }));
const NAMING = [...FUNCTIONS_ARE_VERBS, ...PARAMETERS_ARE_NAMED, ...NAMES_ARE_TERMS];
/**
 * A condition is read on one line too (AGENTS.md, "Conditions"): an `if` or a ternary tests one
 * thing. Parts joined with `&&` or `||` go into a boolean constant first, whose name says what
 * the parts mean together (`isRetryAllowed`). A loop's test is evaluated again on every pass, so
 * it cannot be a constant and is not held to this.
 */
const NAME_THE_CONDITION =
  'Name a condition joined with && or ||: put it in a boolean constant first (const isRetryAllowed = ...) and test the name.';
const JOINED = 'LogicalExpression[operator=/^(&&|\\|\\|)$/]';
const CONDITIONS_ARE_NAMED = [
  `IfStatement > ${JOINED}.test`,
  `IfStatement > UnaryExpression.test > ${JOINED}`,
  `ConditionalExpression > ${JOINED}.test`,
  `ConditionalExpression > UnaryExpression.test > ${JOINED}`,
].map((selector) => ({ selector, message: NAME_THE_CONDITION }));
const READABLE = [...NAMING, ...CONDITIONS_ARE_NAMED];
/** Names that mean nothing without their owner or the line before. */
const BARE_WORDS = [
  'at',
  'to',
  'from',
  'by',
  'of',
  'on',
  'in',
  'with',
  'without',
  'about',
  'over',
  'under',
  'along',
  'past',
  'ahead',
  'least',
  'most',
  'what',
  'where',
  'which',
];
const BARE_NAMES = [...BARE_WORDS, ...BARE_WORDS.map((word) => word.toUpperCase())];
/**
 * A boolean's name says it is one: `isReady`, `hasLoaded`, never `ready` or `loaded`. Needs types,
 * so it runs with the project's tsconfig.
 */
const BOOLEANS_SAY_SO = {
  'id-denylist': ['error', ...BARE_NAMES],
  '@typescript-eslint/naming-convention': [
    'error',
    {
      selector: [
        'variable',
        'parameter',
        'classProperty',
        'typeProperty',
        'parameterProperty',
        'accessor',
      ],
      types: ['boolean'],
      format: null,
      custom: { regex: '^_*(is|has|are|was|were|can|should|does|did|will)[A-Z0-9]', match: true },
    },
  ],
};

export default defineConfig([
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '.worktrees/**',
      'tools/**/proof/**',
      'tools/**/node_modules/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The root config files and the verification template run in Node. What `src` runs in is the
    // project's to say: add its globals (globals.browser, globals.node) in a block of its own.
    files: ['*.js', '*.ts', 'tools/**/*.{js,mjs,ts}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/**/*.ts', 'tools/verification-template/**/*.mjs'],
    rules: { 'no-restricted-syntax': ['error', ...READABLE] },
  },
  // `__testing__` exports exist for tests only. This block replaces the rule's whole setting for
  // the files it matches, so it repeats READABLE.
  {
    files: ['src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: { 'no-restricted-syntax': ['error', TESTING_IMPORT, ...READABLE] },
  },
  {
    // Layout is Prettier's (`pnpm format`). Prettier keeps an `if` without braces as it is, so lint
    // asks for the braces.
    rules: {
      curly: ['error', 'all'],
      // The positive case is tested when there is an `else`, and a branch that ends the function
      // returns, so what follows is not nested (AGENTS.md, "Conditions").
      'no-negated-condition': 'error',
      'no-else-return': ['error', { allowElseIf: false }],
      // Prettier does not wrap comments, so lint holds them to the same width as the code.
      'max-len': [
        'error',
        {
          code: 100,
          ignoreStrings: true,
          ignoreTemplateLiterals: true,
          ignoreRegExpLiterals: true,
          ignoreUrls: true,
        },
      ],
    },
  },
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: BOOLEANS_SAY_SO,
  },
]);
