import { compareCatalogs as compare } from '@quality-center/contract';
export { validateCatalog } from '@quality-center/contract';

// Historical Node baseline runs execute the selectors directly.
export const compareCatalogs = (before, after) => compare(before, after, {importOnly:false});
