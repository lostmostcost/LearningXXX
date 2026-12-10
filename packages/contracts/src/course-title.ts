/** LMS reports the section as a suffix in the course title. Keep its leading zeros. */
export function courseTitleParts(title: string): { name: string; section?: string } {
  const trimmed = title.trim();
  const suffix = /(?:\(\s*(\d+)\s*분반\s*\)|\[\s*(\d+)\s*분반\s*\]|(?<!\d)(\d+)\s*분반)$/u.exec(trimmed);
  if (!suffix) return { name: trimmed };

  const name = trimmed.slice(0, suffix.index).trimEnd().replace(/(?:[,·]|\s[-–—])$/u, '').trimEnd();
  if (!name) return { name: trimmed };
  return { name, section: `${suffix[1] ?? suffix[2] ?? suffix[3]}분반` };
}

export function qualifiedCourseTitle(title: string): string {
  const { name, section } = courseTitleParts(title);
  return section ? `${name} (${section})` : name;
}

export function duplicateCourseNames(courses: readonly { title: string }[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { title } of courses) {
    const { name } = courseTitleParts(title);
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return duplicates;
}

export function courseLabel(title: string, duplicateNames: ReadonlySet<string>): string {
  const { name, section } = courseTitleParts(title);
  return section && duplicateNames.has(name) ? `${name} (${section})` : name;
}
