// typescript-eslint does not support TypeScript 7 yet, so give it the TypeScript 6 API.
// This must be the first import, as ES modules are evaluated in import order.
import '../../scripts/tooling/use-typescript6-for-tools.cjs';
// For more info, see https://github.com/storybookjs/eslint-plugin-storybook#configuration-flat-config-format
import storybook from "eslint-plugin-storybook";

import js from '@eslint/js'
import globals from 'globals'
import react from 'eslint-plugin-react'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tsParser from '@typescript-eslint/parser'
import designLint from '@vendure-io/design-lint/eslint'
import { builtinRules } from 'eslint/use-at-your-own-risk'

export default [{
  // Generated / build / test-fixture artifacts (all gitignored) — never source, so
  // never linted. storybook-static and __temp fixtures are bundled/minified output
  // that otherwise produces ~12.8k false-positive errors.
  // fake_node_modules dirs are transpiled test fixtures simulating installed npm
  // packages — like real node_modules (default-ignored), they aren't ours to lint.
  ignores: ['dist', 'storybook-static', '.temp', 'coverage', '**/__temp/**', '**/fake_node_modules/**', 'e2e/.dist'],
}, {
  files: ['src/**/*.{ts,tsx,js,jsx}'],
  // Spec files are excluded: issue references like "(#2608)" in test titles are
  // false-positive hex colors, and excluding them beats scattering disable
  // comments through test suites.
  ignores: ['src/**/*.spec.{ts,tsx}'],
  languageOptions: {
    parser: tsParser,
    parserOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
    },
  },
  plugins: {
    '@vendure-io/design': designLint,
  },
  rules: {
    '@vendure-io/design/no-raw-colors': 'error',
    // The theme resets Tailwind's own font size, radius and shadow steps, so a
    // class outside the token scale draws nothing.
    '@vendure-io/design/no-raw-font-sizes': 'error',
    '@vendure-io/design/no-raw-radius': 'error',
    '@vendure-io/design/no-raw-shadow': 'error',
    // A link row built by hand (a router Link or an anchor with its own hover
    // fill) misses the row height, focus ring and "opens" chevron of the design
    // system. Build the row with ListRow + ListRowLink, or DataTableRowLink in a
    // table. Only a plain className string is checked: a cn() call also builds
    // menu items (the collapsed sidebar flyout), which are not rows. Belongs in
    // @vendure-io/design-lint once it has a rule for it.
    'no-restricted-syntax': [
      'error',
      ...[
        "JSXOpeningElement[name.name=/^(Link|a)$/] > JSXAttribute[name.name='className'] > Literal[value=/(^|\\s)hover:bg-/]",
        "JSXOpeningElement[name.name=/^(Link|a)$/] > JSXAttribute[name.name='className'] > JSXExpressionContainer > TemplateLiteral > TemplateElement[value.raw=/(^|\\s)hover:bg-/]",
      ].map(selector => ({
        selector,
        message: 'A link row is ListRow + ListRowLink, or DataTableRowLink in a table. Do not give a Link or <a> its own hover fill.',
      })),
      // A Badge with its own button is a hand-made removable tag. Chip owns the
      // remove button, its hover, focus ring and accessible name.
      {
        selector:
          "JSXElement[openingElement.name.name='Badge'] JSXElement[openingElement.name.name=/^(button|Button)$/]",
        message: 'A removable tag is Chip with onRemove and removeLabel, not a Badge with its own button.',
      },
      // Label/value lists use the design-system DescriptionList, not hand-built dl/dt/dd.
      {
        selector: 'JSXOpeningElement[name.name=/^(dl|dt|dd)$/]',
        message: 'Use DescriptionList, DescriptionItem or DescriptionListItem from @/vdb/components/ui/description-list.js.',
      },
      // transition-all also animates layout properties, and a numeric duration
      // or delay skips the motion tokens. List the properties that change
      // (transition-[box-shadow]) and use duration-fast, ease-default and the
      // other motion tokens. Any string is checked, so cn() arguments count too.
      // Belongs in @vendure-io/design-lint once it has a rule for it.
      ...[
        'Literal[value=/(^|[\\s:])transition-all(\\s|$)|(^|[\\s:])(duration|delay)-\\d+(\\s|$)/]',
        'TemplateElement[value.raw=/(^|[\\s:])transition-all(\\s|$)|(^|[\\s:])(duration|delay)-\\d+(\\s|$)/]',
      ].map(selector => ({
        selector,
        message: 'List the transition properties instead of transition-all, and use a motion token (duration-fast, duration-normal, ease-default…) instead of a numeric duration or delay.',
      })),
      // An icon-only Button has no text, so a screen reader announces it only as
      // "button". Name it with aria-label, with the row's name where there is a
      // row ("Actions for Laptop"). A tooltip does not name it.
      {
        selector:
          "JSXOpeningElement[name.name='Button']:has(> JSXAttribute[name.name='size'][value.value=/^icon/]):not(:has(> JSXAttribute[name.name=/^aria-label(ledby)?$/]))",
        message: 'An icon-only Button needs an accessible name. Add aria-label={t`…`}.',
      },
    ],
  },
}, {
  // Status markers come from the design system: TimelineMarker (a feed or a
  // step list) or StatusBadge (a single state), with a state-dictionary tone.
  // Warn on a small round element in a tone colour drawn by hand, and on the
  // colour-class marker prop of HistoryEntry. Expect the odd false positive.
  // A second copy of no-restricted-syntax under its own name, so this warning
  // does not replace the link-row selectors above.
  files: ['src/**/*.tsx'],
  ignores: ['src/**/*.spec.tsx', 'src/**/*.stories.tsx', 'src/lib/components/ui/**'],
  plugins: {
    'status-marker': { rules: { 'no-restricted-syntax': builtinRules.get('no-restricted-syntax') } },
  },
  rules: {
    'status-marker/no-restricted-syntax': [
      'warn',
      {
        selector:
          "JSXAttribute[name.name='className'] :matches(Literal[value=/\\brounded-full\\b/][value=/(^|\\s)(size|h)-[2-7](\\s|$)/][value=/(^|[\\s:])(bg|border)-(success|warning|destructive|info)/], TemplateElement[value.raw=/\\brounded-full\\b/][value.raw=/(^|\\s)(size|h)-[2-7](\\s|$)/][value.raw=/(^|[\\s:])(bg|border)-(success|warning|destructive|info)/])",
        message:
          'Hand-drawn status marker. Use TimelineMarker or StatusBadge with a state-dictionary tone.',
      },
      {
        selector: ":matches(JSXAttribute[name.name='timelineIconClassName'], ObjectExpression > Property[key.name='timelineIconClassName'])",
        message: 'timelineIconClassName is deprecated. Pass a state-dictionary `tone` to HistoryEntry.',
      },
    ],
  },
}, {
  // A hand-drawn spinner keeps turning under reduced motion and has no role or
  // name: Spinner and LoadingState own both. Shortcut hints use Kbd, which
  // styles the key for tooltips and keeps key names left to right in RTL pages.
  // A copy of no-restricted-syntax under its own name, so these errors do not
  // replace the selectors above.
  files: ['src/**/*.tsx'],
  ignores: [
    'src/**/*.spec.tsx',
    'src/lib/components/ui/**',
  ],
  plugins: {
    'design-primitives': { rules: { 'no-restricted-syntax': builtinRules.get('no-restricted-syntax') } },
  },
  rules: {
    'design-primitives/no-restricted-syntax': [
      'error',
      ...[
        "JSXAttribute[name.name='className'] Literal[value=/(^|\\s)animate-spin(\\s|$)/]",
        "JSXAttribute[name.name='className'] TemplateElement[value.raw=/(^|\\s)animate-spin(\\s|$)/]",
      ].map(selector => ({
        selector,
        message: 'Use Spinner from @/vdb/components/ui/spinner.js, or LoadingState variant="spinner" for a loading region. Do not spin an icon or a border with animate-spin.',
      })),
      {
        selector: "JSXOpeningElement[name.name='kbd']",
        message: 'Use Kbd or KbdGroup from @/vdb/components/ui/kbd.js, not a raw <kbd>.',
      },
      // A heading sets its own size or weight instead of a title role, so its
      // size, tracking and line height differ from the page, card and dialog
      // titles around it. Any string in the className counts, so cn() arguments
      // are checked too. Belongs in @vendure-io/design-lint once it has a rule
      // for it.
      ...[
        'Literal[value=/(^|[\\s:])(text-(xs|sm|base|lg|xl|[2-9]xl)|font-(medium|semibold|bold))(\\s|$)/]',
        'TemplateElement[value.raw=/(^|[\\s:])(text-(xs|sm|base|lg|xl|[2-9]xl)|font-(medium|semibold|bold))(\\s|$)/]',
      ].map(selector => ({
        selector: `JSXOpeningElement[name.name=/^h[1-6]$/] > JSXAttribute[name.name='className'] ${selector}`,
        message: 'A heading takes a title role, not its own size or weight: text-style-page-title, text-style-section-title, text-style-card-title (or PageHeader, CardTitle, DialogTitle). Remove text-* sizes and font-* weights.',
      })),
    ],
  },
}, {
  // A native title is a hover hint the design system does not draw: it opens
  // late, ignores keyboard focus and touch, and looks like the operating system.
  // Use Tooltip, RelativeTime for a time (its tooltip shows the full date), and
  // aria-label plus Tooltip on an icon-only control. Lower-case tags are checked,
  // and so is Button, which passes title through to the native button. Other
  // components (PageTitle, Card…) take title as a prop. iframe and abbr keep
  // title, where it names the frame or expands the abbreviation.
  files: ['src/**/*.tsx'],
  ignores: [
    'src/**/*.spec.tsx',
    'src/lib/components/ui/**',
  ],
  plugins: {
    'native-title': { rules: { 'no-restricted-syntax': builtinRules.get('no-restricted-syntax') } },
  },
  rules: {
    'native-title/no-restricted-syntax': [
      'error',
      {
        selector: "JSXOpeningElement[name.name=/^(?!(iframe|abbr)$)[a-z]/] > JSXAttribute[name.name='title']",
        message: 'Use Tooltip from @/vdb/components/ui/tooltip.js, or RelativeTime for a time. Do not use a native title for a hover hint.',
      },
      {
        selector: "JSXOpeningElement[name.name='Button'] > JSXAttribute[name.name='title']",
        message: 'Button passes title to the native button. An icon-only Button takes aria-label plus Tooltip; a Button with visible text drops the title.',
      },
    ],
  },
}, {
  // A raw <button> sets its own text size, colour, hover, focus ring and click
  // area, so it looks and behaves unlike every other button. Use Button (a
  // `link` variant for a text action), ToggleGroup for a two-way switch, or
  // ListRow / Item for rows and choices. The ignored files are follow-ups of
  // OSS-1375: held by other changes, editor controls with no design-system
  // match, or not yet migrated. Drop a file from the list once it is fixed.
  files: ['src/**/*.tsx'],
  ignores: [
    'src/**/*.spec.tsx',
    'src/**/*.stories.tsx',
    'src/lib/components/ui/**',
    'src/lib/components/data-table/data-table-views-tabs.tsx',
    'src/lib/components/shared/rich-text-editor/resizable-image.tsx',
    'src/lib/components/shared/rich-text-editor/table-grid-picker.tsx',
    'src/lib/components/shared/asset/asset-gallery.tsx',
    'src/lib/components/shared/configurable-operation-sentence.tsx',
    'src/lib/components/data-input/string-list-input.tsx',
    'src/app/routes/_authenticated/_administrators/components/role-assignments-table.tsx',
  ],
  plugins: {
    'raw-button': { rules: { 'no-restricted-syntax': builtinRules.get('no-restricted-syntax') } },
  },
  rules: {
    'raw-button/no-restricted-syntax': [
      'error',
      {
        selector: "JSXOpeningElement[name.name='button']",
        message: 'Use Button from @/vdb/components/ui/button.js (variant="link" for a text action), ToggleGroup for a switch, or ListRow / Item for a row. Do not draw a raw <button>.',
      },
    ],
  },
}, {
  // An avatar takes its corners from Avatar: round for a person (the default),
  // shape="square" for a channel or an account. A rounded-* class on Avatar,
  // AvatarImage or AvatarFallback sets them by hand and misses the ::after
  // border. Any string in the className counts, so cn() arguments are checked too.
  files: ['src/**/*.tsx'],
  ignores: ['src/**/*.spec.tsx', 'src/lib/components/ui/**'],
  plugins: {
    'avatar-radius': { rules: { 'no-restricted-syntax': builtinRules.get('no-restricted-syntax') } },
  },
  rules: {
    'avatar-radius/no-restricted-syntax': [
      'error',
      ...[
        'Literal[value=/(^|[\\s:])rounded(-[a-z0-9]+)?(\\s|$)/]',
        'TemplateElement[value.raw=/(^|[\\s:])rounded(-[a-z0-9]+)?(\\s|$)/]',
      ].map(selector => ({
        selector: `JSXOpeningElement[name.name=/^Avatar(Fallback|Image)?$/] > JSXAttribute[name.name='className'] ${selector}`,
        message: 'Do not round an avatar by hand. Use Avatar shape="square" for a channel or an account; a person keeps the round default.',
      })),
    ],
  },
}, {
  // A Button that sets its own hover colour drifts from the design-system
  // variants. Pick the variant that matches the weight (ghost, outline,
  // destructive-outline) instead. Height, width, padding and text-size classes
  // on Button or Toggle are the `size` prop's job: they drift from the control
  // sizes the same way. w-full, w-fit, w-auto, min-w-0 and max-w-* place the
  // button in its layout, so they stay. The one ignored file is a follow-up:
  // it needs a dev-mode tone.
  files: ['src/**/*.tsx'],
  ignores: [
    'src/**/*.spec.tsx',
    'src/**/*.stories.tsx',
    'src/lib/components/ui/**',
    'src/lib/framework/layout-engine/dev-mode-button.tsx',
  ],
  plugins: {
    'button-repaint': { rules: { 'no-restricted-syntax': builtinRules.get('no-restricted-syntax') } },
  },
  rules: {
    'button-repaint/no-restricted-syntax': [
      'error',
      ...[
        'Literal[value=/(^|[\\s:])hover:(bg|text)-/]',
        'TemplateElement[value.raw=/(^|[\\s:])hover:(bg|text)-/]',
      ].map(selector => ({
        selector: `JSXOpeningElement[name.name='Button'] > JSXAttribute[name.name='className'] ${selector}`,
        message: 'Do not repaint Button with a hover colour. Use a design-system variant: ghost, outline or destructive-outline.',
      })),
      ...[
        ['Literal', 'value'],
        ['TemplateElement', 'value.raw'],
      ].map(([node, text]) => ({
        selector: `JSXOpeningElement[name.name=/^(Button|Toggle)$/] > JSXAttribute[name.name='className'] ${node}[${text}=/(^|[\\s:!])-?((h|size|min-h|max-h|p[xytblrse]?)-|(min-)?w-(?!(0|full|fit|auto)!?(\\s|$))|text-(3xs|2xs|xs|sm|base|lg|xl|[2-9]xl|\\[\\d))/]`,
        message: 'Do not resize Button or Toggle with classes. Use the size prop (xs, sm, default, lg, icon-xs, icon-sm, icon, icon-lg).',
      })),
    ],
  },
}, {
  // A search picker is Combobox (ComboboxChips for several values), not a
  // Popover with a Command list inside: Combobox owns the popup width, the
  // empty state, the loading row, paging, the selected mark and the keyboard
  // behaviour. A copy of no-restricted-syntax under its own name, so it does
  // not replace the selectors above. Belongs in @vendure-io/design-lint once
  // it has a rule for it.
  files: ['src/**/*.tsx'],
  ignores: ['src/**/*.spec.tsx', 'src/**/*.stories.tsx', 'src/lib/components/ui/**'],
  plugins: {
    'search-picker': { rules: { 'no-restricted-syntax': builtinRules.get('no-restricted-syntax') } },
  },
  rules: {
    'search-picker/no-restricted-syntax': [
      'error',
      {
        selector:
          "JSXElement[openingElement.name.name='PopoverContent'] JSXElement[openingElement.name.name='Command']",
        message: 'Use Combobox from @/vdb/components/ui/combobox.js for a search picker, not a Popover with a Command list.',
      },
    ],
  },
}, {
  // A dialog or sheet takes its width from the design-system `size` prop
  // (Dialog: default, lg, xl, full; Sheet: default, xl), not from its own
  // w-*, min-w-* or max-w-* class. A consumer max-w-* overrides the size on a
  // dialog and loses to it on a sheet, so the widths drift apart. Height and
  // layout classes stay. A copy of no-restricted-syntax under its own name, so
  // it does not replace the selectors above.
  files: ['src/**/*.tsx'],
  ignores: ['src/**/*.spec.tsx', 'src/lib/components/ui/**'],
  plugins: {
    'dialog-width': { rules: { 'no-restricted-syntax': builtinRules.get('no-restricted-syntax') } },
  },
  rules: {
    'dialog-width/no-restricted-syntax': [
      'error',
      ...[
        'Literal[value=/(^|[\\s:!])(min-|max-)?w-/]',
        'TemplateElement[value.raw=/(^|[\\s:!])(min-|max-)?w-/]',
      ].map(selector => ({
        selector: `JSXOpeningElement[name.name=/^(DialogContent|SheetContent)$/] > JSXAttribute[name.name='className'] ${selector}`,
        message: 'Set the width with the size prop (DialogContent: default, lg, xl, full; SheetContent: default, xl), not a w-*, min-w-* or max-w-* class.',
      })),
    ],
  },
}, {
  // A count pinned to the top corner of a bell or a filter trigger (absolute,
  // a negative top and end offset, rounded-full) sets its own size, colour and
  // position, so the three in the apps drifted apart. CountBadge owns them:
  // placement="corner" on an icon button, the default inline form inside a
  // button label. Matches only the corner placement. A count built another way
  // is not caught. A copy of no-restricted-syntax under its own name, so it
  // does not replace the selectors above. Belongs in @vendure-io/design-lint
  // once it has a rule for it.
  files: ['src/**/*.tsx'],
  ignores: ['src/**/*.spec.tsx', 'src/**/*.stories.tsx', 'src/lib/components/ui/**'],
  plugins: {
    'count-badge': { rules: { 'no-restricted-syntax': builtinRules.get('no-restricted-syntax') } },
  },
  rules: {
    'count-badge/no-restricted-syntax': [
      'error',
      ...[
        ['Literal', 'value'],
        ['TemplateElement', 'value.raw'],
      ].map(([node, text]) => ({
        selector: `JSXAttribute[name.name='className'] ${node}[${text}=/(^|[\\s:])absolute(\\s|$)/][${text}=/(^|[\\s:])-top-/][${text}=/(^|[\\s:])-(right|end)-/][${text}=/(^|[\\s:])rounded-full(\\s|$)/]`,
        message: 'A count on the corner of an icon button is CountBadge from @/vdb/components/ui/count-badge.js with placement="corner" (and relative on the button). Do not position and colour it by hand.',
      })),
    ],
  },
}, {
  // A component defined inside another component's render is a new component on
  // every render. React unmounts and mounts it each time, so it loses its state
  // and the focus of anything inside it (the Add asset dialog of vendure#5884).
  // Define it at module level and pass what it needs as props. allowAsProps lets
  // a render function sit in a prop or a column definition (cell, header,
  // render={() => …}): the owner calls it as a function, so nothing remounts.
  // Without it the rule flags 112 such column definitions. Spec and story files
  // are skipped: they define throwaway components on purpose.
  files: ['src/**/*.tsx'],
  ignores: ['src/**/*.spec.tsx', 'src/**/*.stories.tsx'],
  languageOptions: {
    parser: tsParser,
    parserOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
    },
  },
  plugins: { react },
  settings: { react: { version: '18.3' } },
  rules: {
    'react/no-unstable-nested-components': ['error', { allowAsProps: true }],
  },
}, {
  files: ['**/*.{js,jsx}'],
  languageOptions: {
    ecmaVersion: 2020,
    // These are Node build/tooling scripts (scripts/, .storybook/, *.config.js),
    // not browser code — they use process, require, __dirname, etc.
    globals: { ...globals.node, ...globals.browser },
    parserOptions: {
      ecmaVersion: 'latest',
      ecmaFeatures: { jsx: true },
      sourceType: 'module',
    },
  },
  settings: { react: { version: '18.3' } },
  plugins: {
    react,
    'react-hooks': reactHooks,
    'react-refresh': reactRefresh,
  },
  rules: {
    ...js.configs.recommended.rules,
    ...react.configs.recommended.rules,
    ...react.configs['jsx-runtime'].rules,
    ...reactHooks.configs.recommended.rules,
    'react/jsx-no-target-blank': 'off',
    // Underscore-prefixed args/vars are intentionally unused (conventional escape hatch).
    'no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
    ],
    'react-refresh/only-export-components': [
      'warn',
      { allowConstantExport: true },
    ],
  },
}, {
  // Storybook TS config files live outside src/, so they need the TS parser to
  // avoid "Parsing error: Unexpected token" on type-only syntax.
  files: ['.storybook/**/*.{ts,tsx}'],
  languageOptions: {
    parser: tsParser,
    parserOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
    },
  },
}, ...storybook.configs["flat/recommended"]];
