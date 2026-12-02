import type { SkillDef } from './types.js';

// The canonical skill dictionary. Add aliases freely — matching is case-insensitive
// and boundary-aware, so "C#" won't match inside "classic" and "node" won't match
// inside "node.js" (list "node.js" as its own alias instead).
export const SKILLS: SkillDef[] = [
  { id: 'csharp', label: 'C#', aliases: ['c#', 'c-sharp', '.net', 'dotnet', 'asp.net', 'asp net'], group: 'backend' },
  { id: 'node', label: 'Node.js', aliases: ['node.js', 'nodejs', 'node'], group: 'backend' },
  { id: 'typescript', label: 'TypeScript', aliases: ['typescript', 'ts'], group: 'language' },
  { id: 'javascript', label: 'JavaScript', aliases: ['javascript', 'js', 'ecmascript'], group: 'language' },
  { id: 'kotlin', label: 'Kotlin', aliases: ['kotlin'], group: 'backend' },
  { id: 'java', label: 'Java', aliases: ['java'], group: 'backend' },
  { id: 'python', label: 'Python', aliases: ['python'], group: 'backend' },
  { id: 'react', label: 'React', aliases: ['react', 'react.js', 'reactjs'], group: 'frontend' },
  { id: 'angular', label: 'Angular', aliases: ['angular', 'angularjs'], group: 'frontend' },
  { id: 'vue', label: 'Vue', aliases: ['vue', 'vue.js', 'vuejs'], group: 'frontend' },
  { id: 'express', label: 'Express', aliases: ['express', 'express.js'], group: 'backend' },
  { id: 'html', label: 'HTML', aliases: ['html', 'html5'], group: 'frontend' },
  { id: 'css', label: 'CSS', aliases: ['css', 'css3', 'scss', 'sass', 'tailwind'], group: 'frontend' },
  { id: 'sql', label: 'SQL', aliases: ['sql', 'mysql', 'postgres', 'postgresql', 'mssql', 'sql server'], group: 'data' },
  { id: 'mongodb', label: 'MongoDB', aliases: ['mongodb', 'mongo'], group: 'data' },
  { id: 'redis', label: 'Redis', aliases: ['redis'], group: 'data' },
  { id: 'docker', label: 'Docker', aliases: ['docker'], group: 'devops' },
  { id: 'kubernetes', label: 'Kubernetes', aliases: ['kubernetes', 'k8s'], group: 'devops' },
  { id: 'git', label: 'Git', aliases: ['git', 'github', 'gitlab'], group: 'tools' },
  { id: 'rest', label: 'REST', aliases: ['rest', 'rest api', 'restful'], group: 'backend' },
  { id: 'graphql', label: 'GraphQL', aliases: ['graphql'], group: 'backend' },
  { id: 'azure', label: 'Azure', aliases: ['azure'], group: 'cloud' },
  { id: 'aws', label: 'AWS', aliases: ['aws', 'amazon web services'], group: 'cloud' },
];

export const SKILL_BY_ID = new Map(SKILLS.map((s) => [s.id, s]));
