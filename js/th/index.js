// Registry of Thai meaning dictionaries (100% coverage across ES1–ES2 and HSK 1–6).

import { TH_ES1 } from './es1.js';
import { TH_ES2 } from './es2.js';
import { TH_HSK1 } from './hsk1.js';
import { TH_HSK2 } from './hsk2.js';
import { TH_HSK3 } from './hsk3.js';
import { TH_HSK4 } from './hsk4.js';
import { TH_HSK5 } from './hsk5.js';
import { TH_HSK6 } from './hsk6.js';

export const TH_MEANINGS = {
  ...TH_HSK6,
  ...TH_HSK5,
  ...TH_HSK4,
  ...TH_HSK3,
  ...TH_HSK2,
  ...TH_HSK1,
  ...TH_ES2,
  ...TH_ES1,
};
