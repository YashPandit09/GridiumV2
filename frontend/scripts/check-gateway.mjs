// Run from the repository root using the same audited ESLint install as the UI.
import { ESLint } from 'eslint'
import js from '@eslint/js'
import globals from 'globals'

const lint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: {
    ...js.configs.recommended,
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
    rules: { ...js.configs.recommended.rules, 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
})
const files = await lint.lintFiles(['backend/**/*.{js,cjs}'])
const esmLint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: {
    ...js.configs.recommended,
    languageOptions: { sourceType: 'module', globals: { ...globals.browser, ...globals.node } },
    rules: { ...js.configs.recommended.rules, 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
})
const esmFiles = await esmLint.lintFiles(['shared/**/*.mjs', 'frontend/scripts/**/*.mjs'])
const all = [...files, ...esmFiles]
console.log((await lint.loadFormatter('stylish')).format(all))
if (all.some(file => file.errorCount || file.warningCount)) process.exitCode = 1
