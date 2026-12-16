import { describe, expect, it } from "vitest";

import {
  buildExcerpt,
  extractTagsFromText,
  formatDueLabel,
  isDateOverdue,
  slugifyFilename,
  toggleMarkdownCheckboxLine,
} from "@/lib/markdown";

describe("markdown utilities", () => {
  it("extracts deduplicated hashtags cleanly", () => {
    expect(extractTagsFromText("Title #work\nBody with #mobile and #work")).toEqual([
      "work",
      "mobile",
    ]);
  });

  it("toggles markdown checkboxes at target line index", () => {
    const src = "# Checklist\n- [ ] First task\n- [x] Second task";
    const toggled = toggleMarkdownCheckboxLine(src, 1);
    expect(toggled).toBe("# Checklist\n- [x] First task\n- [x] Second task");
    expect(toggleMarkdownCheckboxLine(toggled, 2)).toBe(
      "# Checklist\n- [x] First task\n- [ ] Second task"
    );
  });

  it("builds plain-text excerpt without markdown punctuation", () => {
    expect(buildExcerpt("## Heading\nSee [[Project Spec]] and [docs](https://a.b)")).toBe(
      "Heading See Project Spec and docs"
    );
  });

  it("computes overdue status and friendly date labels", () => {
    const fixedNow = new Date(2026, 11, 16, 12, 0, 0); // 2026-12-16
    expect(isDateOverdue("2026-12-15", fixedNow)).toBe(true);
    expect(isDateOverdue("2026-12-16", fixedNow)).toBe(false);
    expect(formatDueLabel("2026-12-16", fixedNow)).toBe("Today");
    expect(formatDueLabel("2026-12-17", fixedNow)).toBe("Tomorrow");
    expect(slugifyFilename("Hello World! 2026")).toBe("hello-world-2026");
  });
});
