import type { Profile } from './types.js';

// The user's own skills. Edit this list (or PUT /profile at runtime) to match
// what you actually bring. Ids must exist in skills.ts.
export const defaultProfile: Profile = {
  name: 'Me',
  skillIds: [
    'node', 'typescript', 'javascript', 'csharp', 'kotlin',
    'angular', 'react', 'express', 'html', 'css', 'sql', 'redis', 'rest', 'git',
  ],
};
