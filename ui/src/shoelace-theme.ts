import { css } from 'lit';
import '@shoelace-style/shoelace/dist/themes/light.css';
// Applies under the `sl-theme-dark` class, which theme.ts sets when Moss is drawn dark.
import '@shoelace-style/shoelace/dist/themes/dark.css';
import SlButton from '@shoelace-style/shoelace/dist/components/button/button.js';
import SlRadioButton from '@shoelace-style/shoelace/dist/components/radio-button/radio-button.js';
import SlBadge from '@shoelace-style/shoelace/dist/components/badge/badge.js';
import SlCheckbox from '@shoelace-style/shoelace/dist/components/checkbox/checkbox.js';
import './theme.css';

/**
 * Shoelace draws text on an accent color in neutral-0, which a theme sets to
 * its surface color. The theme has its own color for that text. The buttons are
 * in many shadow roots, also of other libraries, where a page style does not
 * reach, so the rule is added to the components. Import this before any of them
 * is created.
 */
const onAccent = css`
  .button--standard.button--primary,
  .button--outline.button--checked,
  .badge--primary,
  .checkbox--checked .checkbox__control {
    color: var(--nb-text-on-accent, var(--sl-color-neutral-0)) !important;
  }
`;

for (const component of [SlButton, SlRadioButton, SlBadge, SlCheckbox]) component.elementStyles.push(onAccent);
