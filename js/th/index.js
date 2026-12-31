// Registry of incremental Thai meaning dictionaries.
// Add HSK6 module here when translated.

import { TH_ES1 } from './es1.js';
import { TH_ES2 } from './es2.js';
import { TH_HSK1 } from './hsk1.js';
import { TH_HSK2 } from './hsk2.js';
import { TH_HSK3 } from './hsk3.js';
import { TH_HSK4 } from './hsk4.js';
import { TH_HSK5 } from './hsk5.js';

export const TH_MEANINGS = {
  ...TH_HSK5,
  ...TH_HSK4,
  ...TH_HSK3,
  ...TH_HSK2,
  ...TH_HSK1,
  ...TH_ES2,
  ...TH_ES1,
};
