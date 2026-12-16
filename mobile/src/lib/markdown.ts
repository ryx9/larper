const TAG_REGEX = /(?:^|\s)#([A-Za-z0-9_-]+)/g;

export function extractTagsFromText(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const match of text.matchAll(TAG_REGEX)) {
    const tag = match[1]?.trim();
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

export function buildExcerpt(content: string, maxLength = 140): string {
  const cleaned = content
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/`{1,3}[^`]*`{1,3}/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
}

export function slugifyFilename(title: string): string {
  const clean = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "untitled-note";
}

export function todayIsoDate(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isDateOverdue(dueDate: string | null | undefined, now = new Date()): boolean {
  if (!dueDate) return false;
  return dueDate < todayIsoDate(now);
}

export function formatDueLabel(dueDate: string | null | undefined, now = new Date()): string | null {
  if (!dueDate) return null;
  const today = todayIsoDate(now);
  if (dueDate === today) return "Today";
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (dueDate === todayIsoDate(tomorrow)) return "Tomorrow";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (dueDate === todayIsoDate(yesterday)) return "Yesterday";
  return dueDate;
}

export function formatRelativeTime(isoString: string | null | undefined): string {
  if (!isoString) return "Never";
  const time = Date.parse(isoString);
  if (Number.isNaN(time)) return isoString;
  const diffSec = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (diffSec < 45) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(time).toLocaleDateString();
}

export function toggleMarkdownCheckboxLine(content: string, lineIndex: number): string {
  const lines = content.split("\n");
  if (lineIndex < 0 || lineIndex >= lines.length) return content;
  const line = lines[lineIndex];
  const match = line.match(/^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/);
  if (!match) return content;
  const nextMark = match[2].toLowerCase() === "x" ? " " : "x";
  lines[lineIndex] = `${match[1]}${nextMark}${match[3]}`;
  return lines.join("\n");
}
