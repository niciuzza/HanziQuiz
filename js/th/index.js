// Registry of incremental Thai meaning dictionaries.
// Add HSK1..HSK6 modules here step-by-step as they are translated.

import { TH_ES1 } from './es1.js';
import { TH_ES2 } from './es2.js';

export const TH_MEANINGS = {
  ...TH_ES2,
  ...TH_ES1,
};
