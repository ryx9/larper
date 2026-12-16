import { Check } from "lucide-react-native";
import React from "react";
import { Linking, Pressable, View } from "react-native";

import { Text } from "@/components/ui/Text";
import { cn } from "@/lib/cn";
import { useApp } from "@/providers/AppProvider";

export interface MarkdownRendererProps {
  content: string;
  onToggleCheckbox?: (lineIndex: number) => void;
  onPressWikiLink?: (target: string) => void;
}

interface InlineToken {
  type: "text" | "bold" | "italic" | "code" | "link" | "wikilink";
  value: string;
  href?: string;
}

function tokenizeInline(input: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern =
    /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|\[\[[^\]]+\]\])/g;
  let lastIndex = 0;
  for (const match of input.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      tokens.push({ type: "text", value: input.slice(lastIndex, idx) });
    }
    const raw = match[0];
    if (raw.startsWith("**") && raw.endsWith("**")) {
      tokens.push({ type: "bold", value: raw.slice(2, -2) });
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      tokens.push({ type: "italic", value: raw.slice(1, -1) });
    } else if (raw.startsWith("`") && raw.endsWith("`")) {
      tokens.push({ type: "code", value: raw.slice(1, -1) });
    } else if (raw.startsWith("[[") && raw.endsWith("]]")) {
      tokens.push({ type: "wikilink", value: raw.slice(2, -2) });
    } else {
      const linkMatch = raw.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch) {
        tokens.push({ type: "link", value: linkMatch[1], href: linkMatch[2] });
      } else {
        tokens.push({ type: "text", value: raw });
      }
    }
    lastIndex = idx + raw.length;
  }
  if (lastIndex < input.length) {
    tokens.push({ type: "text", value: input.slice(lastIndex) });
  }
  return tokens;
}

function InlineRichText({
  text,
  className,
  onPressWikiLink,
}: {
  text: string;
  className?: string;
  onPressWikiLink?: (target: string) => void;
}) {
  const tokens = tokenizeInline(text);
  return (
    <Text className={cn("text-[15px] leading-[23px] text-ink", className)}>
      {tokens.map((tok, idx) => {
        if (tok.type === "bold") {
          return (
            <Text key={idx} className="font-bold text-ink">
              {tok.value}
            </Text>
          );
        }
        if (tok.type === "italic") {
          return (
            <Text key={idx} className="italic text-ink">
              {tok.value}
            </Text>
          );
        }
        if (tok.type === "code") {
          return (
            <Text
              key={idx}
              className="rounded bg-elevated px-1.5 font-mono text-[13px] text-amber"
            >
              {tok.value}
            </Text>
          );
        }
        if (tok.type === "wikilink") {
          return (
            <Text
              key={idx}
              onPress={() => onPressWikiLink?.(tok.value)}
              className="font-medium text-sage underline"
            >
              {tok.value}
            </Text>
          );
        }
        if (tok.type === "link" && tok.href) {
          return (
            <Text
              key={idx}
              onPress={() => {
                void Linking.openURL(tok.href!);
              }}
              className="font-medium text-sage underline"
            >
              {tok.value}
            </Text>
          );
        }
        return <React.Fragment key={idx}>{tok.value}</React.Fragment>;
      })}
    </Text>
  );
}

export function MarkdownRenderer({
  content,
  onToggleCheckbox,
  onPressWikiLink,
}: MarkdownRendererProps) {
  const { palette } = useApp();
  const lines = content.split("\n");
  const blocks: React.ReactNode[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push(
        <View
          key={`code-${i}`}
          className="my-1.5 rounded-xl border border-border bg-elevated p-3"
        >
          {lang ? (
            <Text variant="caption" className="mb-1 uppercase">
              {lang}
            </Text>
          ) : null}
          <Text className="font-mono text-[13px] leading-[19px] text-ink">
            {codeLines.join("\n")}
          </Text>
        </View>
      );
      i += 1;
      continue;
    }

    // Blank line
    if (!line.trim()) {
      blocks.push(<View key={`sp-${i}`} className="h-2" />);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      blocks.push(<View key={`hr-${i}`} className="my-2 h-px bg-border" />);
      i += 1;
      continue;
    }

    // Headings
    const hMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const cls =
        level === 1
          ? "text-xl font-bold mt-2 mb-1"
          : level === 2
          ? "text-lg font-bold mt-2 mb-1"
          : level === 3
          ? "text-base font-semibold mt-1.5"
          : "text-[15px] font-semibold text-secondary mt-1";
      blocks.push(
        <InlineRichText
          key={`h-${i}`}
          text={hMatch[2]}
          className={cls}
          onPressWikiLink={onPressWikiLink}
        />
      );
      i += 1;
      continue;
    }

    // Checkboxes
    const cbMatch = line.match(/^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (cbMatch) {
      const lineIdx = i;
      const checked = cbMatch[2].toLowerCase() === "x";
      const indent = Math.min(24, Math.floor(cbMatch[1].length / 2) * 12);
      blocks.push(
        <Pressable
          key={`cb-${i}`}
          onPress={() => onToggleCheckbox?.(lineIdx)}
          style={{ paddingLeft: indent }}
          className="my-0.5 flex-row items-start gap-2.5 active:opacity-80"
        >
          <View
            className={cn(
              "mt-0.5 h-5 w-5 items-center justify-center rounded-md border",
              checked ? "border-sage bg-sage" : "border-border bg-elevated"
            )}
          >
            {checked ? <Check size={12} color="#FFFFFF" strokeWidth={3} /> : null}
          </View>
          <View className="flex-1">
            <InlineRichText
              text={cbMatch[3]}
              className={checked ? "text-muted line-through" : undefined}
              onPressWikiLink={onPressWikiLink}
            />
          </View>
        </Pressable>
      );
      i += 1;
      continue;
    }

    // Bullet lists
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (ulMatch) {
      const indent = Math.min(24, Math.floor(ulMatch[1].length / 2) * 12);
      blocks.push(
        <View
          key={`ul-${i}`}
          style={{ paddingLeft: indent }}
          className="my-0.5 flex-row items-start gap-2"
        >
          <Text className="mt-[2px] text-sage">•</Text>
          <View className="flex-1">
            <InlineRichText text={ulMatch[2]} onPressWikiLink={onPressWikiLink} />
          </View>
        </View>
      );
      i += 1;
      continue;
    }

    // Ordered lists
    const olMatch = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
    if (olMatch) {
      const indent = Math.min(24, Math.floor(olMatch[1].length / 2) * 12);
      blocks.push(
        <View
          key={`ol-${i}`}
          style={{ paddingLeft: indent }}
          className="my-0.5 flex-row items-start gap-2"
        >
          <Text className="font-medium text-sage">{olMatch[2]}.</Text>
          <View className="flex-1">
            <InlineRichText text={olMatch[3]} onPressWikiLink={onPressWikiLink} />
          </View>
        </View>
      );
      i += 1;
      continue;
    }

    // Blockquotes
    if (line.trim().startsWith(">")) {
      blocks.push(
        <View
          key={`bq-${i}`}
          style={{ borderLeftColor: palette.sage }}
          className="my-1 border-l-2 bg-elevated/50 px-3 py-1.5"
        >
          <InlineRichText
            text={line.replace(/^\s*>\s?/, "")}
            className="text-secondary"
            onPressWikiLink={onPressWikiLink}
          />
        </View>
      );
      i += 1;
      continue;
    }

    // Normal paragraph line
    blocks.push(
      <InlineRichText
        key={`p-${i}`}
        text={line}
        onPressWikiLink={onPressWikiLink}
      />
    );
    i += 1;
  }

  return <View className="gap-1">{blocks}</View>;
}
