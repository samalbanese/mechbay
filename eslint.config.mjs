import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import eslintConfigPrettier from '@electron-toolkit/eslint-config-prettier'
import eslintPluginReact from 'eslint-plugin-react'
import eslintPluginReactHooks from 'eslint-plugin-react-hooks'
import eslintPluginReactRefresh from 'eslint-plugin-react-refresh'

export default defineConfig(
  { ignores: ['**/node_modules', '**/dist', '**/out', 'artifacts/**', 'coverage/**'] },
  tseslint.configs.recommended,
  eslintPluginReact.configs.flat.recommended,
  eslintPluginReact.configs.flat['jsx-runtime'],
  {
    settings: {
      react: {
        version: 'detect'
      }
    }
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': eslintPluginReactHooks,
      'react-refresh': eslintPluginReactRefresh
    },
    rules: {
      ...eslintPluginReactHooks.configs.recommended.rules,
      ...eslintPluginReactRefresh.configs.vite.rules,
      // A leading underscore marks a parameter or binding as intentionally
      // unused: abstract-method defaults, positional callback arguments,
      // drained async loops.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }
      ]
    }
  },
  {
    // IPC channel names have one source of truth, src/shared/ipc-channels.ts.
    // A hand-typed name compiles fine and fails silently at runtime.
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.property.name=/^(handle|handleOnce|on|once|invoke|send|sendSync|removeHandler|removeListener|removeAllListeners)$/][callee.object.name=/^ipc(Main|Renderer)$/] > :matches(Literal, TemplateLiteral).arguments:first-child',
          message: 'Use a channel from IPC in src/shared/ipc-channels.ts, not a hand-typed string.'
        },
        {
          selector:
            "CallExpression[callee.property.name='send'][callee.object.property.name='webContents'] > :matches(Literal, TemplateLiteral).arguments:first-child",
          message: 'Use a channel from IPC in src/shared/ipc-channels.ts, not a hand-typed string.'
        },
        {
          selector:
            "MemberExpression[object.object.name='Phaser'][object.property.name='Scale'][property.name='RESIZE']",
          message:
            'Scale.RESIZE with a static camera drifts the world on every reflow. Use Scale.FIT at gameSizeFor() from game/render-resolution.ts (device-pixel size, never a fixed 1100x640).'
        }
      ]
    }
  },
  {
    // Shared types cross the IPC boundary through structured clone: plain
    // data only, so no classes, functions, Maps, Sets, Dates or Promises.
    files: ['src/shared/types.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'TSTypeReference[typeName.name=/^(Map|Set|WeakMap|WeakSet|Promise|Date|RegExp|Function)$/]',
          message: 'Shared types cross IPC and must be plain serializable data.'
        },
        {
          selector: 'TSFunctionType, TSMethodSignature, ClassDeclaration',
          message:
            'Shared types cross IPC and must be plain serializable data (no functions or classes).'
        }
      ]
    }
  },
  {
    // The landing page's scripts are plain JS served as-is: JSDoc carries
    // their types, so a TypeScript return-type annotation is impossible.
    files: ['site/**/*.js'],
    rules: { '@typescript-eslint/explicit-function-return-type': 'off' }
  },
  eslintConfigPrettier
)
