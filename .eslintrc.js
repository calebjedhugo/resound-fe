module.exports = {
  env: {
    browser: true,
    es2021: true,
    jest: true,
  },
  extends: ['airbnb-base', 'prettier'],
  overrides: [
    {
      env: {
        node: true,
      },
      files: ['.eslintrc.{js,cjs}'],
      parserOptions: {
        sourceType: 'script',
      },
    },
    {
      files: ['vite.config.js'],
      rules: {
        'import/no-extraneous-dependencies': 'off',
      },
    },
    {
      files: ['**/__tests__/**/*.js', '**/*.test.js'],
      globals: {
        ctx: 'readonly',
      },
    },
    {
      // Node CLI generators, deploy scripts, the puzzles CLI and the dev
      // server's puzzle store — console output is their job
      files: ['puzzles/**/*.js', 'deploy/**/*.mjs', 'scripts/**/*.mjs', 'server/**/*.js'],
      env: {
        node: true,
      },
      rules: {
        'no-console': 'off',
      },
    },
  ],
  settings: {
    'import/resolver': {
      node: {
        paths: ['src'],
      },
    },
  },
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
  rules: {
    'no-console': ['warn', { allow: ['warn', 'error'] }],
    'no-unused-vars': ['warn', { args: 'after-used', argsIgnorePattern: '^_' }],
    // resound-notation/resound-sound expose subpaths via package `exports`,
    // which the node import resolver can't read — runtime/Vite resolve fine
    'import/no-unresolved': [
      'error',
      { ignore: ['^resound-notation(/|$)', '^resound-sound(/|$)'] },
    ],
    // Function declarations are hoisted; serialize/deserialize pairs read
    // top-down with helpers below their callers
    'no-use-before-define': ['error', { functions: false }],
    'no-plusplus': ['error', { allowForLoopAfterthoughts: true }],
    'no-bitwise': 'off',
    'no-continue': 'off',
    'no-param-reassign': ['error', { props: false }],
    'class-methods-use-this': 'off',
    'max-classes-per-file': 'off',
    'import/prefer-default-export': 'off',
    'no-await-in-loop': 'off',
    'lines-between-class-members': 'off',
    'no-underscore-dangle': 'off',
    'no-restricted-syntax': [
      'error',
      {
        selector: 'ForInStatement',
        message:
          'for..in loops iterate over the entire prototype chain, which is virtually never what you want. Use Object.{keys,values,entries}, and iterate over the resulting array.',
      },
      {
        selector: 'LabeledStatement',
        message:
          'Labels are a form of GOTO; using them makes code confusing and hard to maintain and understand.',
      },
      {
        selector: 'WithStatement',
        message:
          '`with` is disallowed in strict mode because it makes code impossible to predict and optimize.',
      },
    ],
  },
  // The staged build (deploy/build-stage.mjs) is minified output, like dist/
  // (dist-poc/: the old stage's output, if a checkout still has one)
  ignorePatterns: ['deploy/dist-stage/', 'deploy/dist-poc/'],
  root: true,
};
