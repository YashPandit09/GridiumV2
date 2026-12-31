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
console.log((await lint.loadFormatter('stylish')).format(files))
if (files.some(file => file.errorCount || file.warningCount)) process.exitCode = 1
