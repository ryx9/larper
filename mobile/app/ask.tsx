import { useRouter } from "expo-router";
import { CloudOff, FileText, Send, Sparkles } from "lucide-react-native";
import React, { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";

import { NetworkError } from "@/api/client";
import { ConnectionPill } from "@/components/ConnectionPill";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import { useApp } from "@/providers/AppProvider";
import type { AskHistoryTurn, AskSource } from "@/types/api";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: AskSource[];
  mode?: string;
}

const SAMPLE_PROMPTS = [
  "Summarize my active high-priority tasks",
  "What notes did I update recently?",
  "Find everything related to project roadmap",
];

export default function AskScreen() {
  const router = useRouter();
  const { client, repository, isConfigured, palette } = useApp();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [offlineError, setOfflineError] = useState<string | null>(null);

  const sendQuestion = async (questionText?: string) => {
    const q = (questionText ?? input).trim();
    if (!q || loading) return;

    if (!client || !isConfigured) {
      setOfflineError("Connect your laptop's Tailscale Serve URL in Settings first.");
      return;
    }

    setOfflineError(null);
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: q,
    };
    const history: AskHistoryTurn[] = messages.slice(-6).map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setMessages((prev) => [...prev, userMsg]);
    if (!questionText) setInput("");
    setLoading(true);

    try {
      const resp = await client.ask({ query: q, history, k: 6 });
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: resp.answer,
          sources: resp.sources,
          mode: resp.mode,
        },
      ]);
    } catch (err) {
      const msg =
        err instanceof NetworkError
          ? "Laptop is unreachable over Tailscale. Check that your PC is awake and api_server.py is running."
          : err instanceof Error
          ? err.message
          : "Could not reach LARPer RAG endpoint";
      setOfflineError(msg);
    } finally {
      setLoading(false);
    }
  };

  const openSource = async (src: AskSource) => {
    try {
      if (repository) {
        if (src.note_id != null) {
          const local = await repository.getNoteById(src.note_id);
          if (local) {
            router.push(`/note/${encodeURIComponent(local.local_id)}`);
            return;
          }
        }
        const byPath = await repository.getNoteByPath(src.file_path);
        if (byPath) {
          router.push(`/note/${encodeURIComponent(byPath.local_id)}`);
          return;
        }
      }
      if (src.note_id != null) {
        router.push(`/note/${src.note_id}`);
      }
    } catch (err) {
      setOfflineError(
        err instanceof Error ? err.message : "Could not open source note"
      );
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      className="flex-1 bg-canvas"
    >
      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-3.5 px-4 pb-8 pt-3"
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center gap-2">
            <Sparkles size={18} color={palette.sage} />
            <Text variant="h2">Knowledge Base Q&A</Text>
          </View>
          <ConnectionPill compact />
        </View>

        {offlineError ? (
          <Card className="border-amber/45 bg-amber-soft/35 gap-2">
            <View className="flex-row items-center gap-2">
              <CloudOff size={16} color={palette.amber} />
              <Text variant="h3" className="text-amber">
                Laptop Unavailable
              </Text>
            </View>
            <Text variant="secondary">{offlineError}</Text>
            <View className="flex-row gap-2">
              <Button
                label="Connection Settings"
                variant="secondary"
                size="sm"
                onPress={() => router.push("/settings")}
              />
            </View>
          </Card>
        ) : null}

        {messages.length === 0 ? (
          <Card className="gap-3">
            <Text variant="body">
              Ask questions across your notes, tasks, and workspace graph. Answers are
              synthesized on your laptop and returned with source notes.
            </Text>
            <Text variant="label">Try asking</Text>
            <View className="gap-2">
              {SAMPLE_PROMPTS.map((prompt) => (
                <Pressable
                  key={prompt}
                  onPress={() => void sendQuestion(prompt)}
                  className="rounded-xl border border-border bg-elevated px-3.5 py-2.5 active:opacity-80"
                >
                  <Text className="text-sm text-sage">{prompt}</Text>
                </Pressable>
              ))}
            </View>
          </Card>
        ) : null}

        {messages.map((msg) => (
          <View
            key={msg.id}
            className={
              msg.role === "user"
                ? "self-end max-w-[88%] rounded-2xl border border-amber/35 bg-amber-soft/45 px-4 py-3"
                : "rounded-2xl border border-border bg-surface px-4 py-3 gap-3"
            }
          >
            {msg.role === "user" ? (
              <Text className="text-[15px] text-ink">{msg.content}</Text>
            ) : (
              <>
                <View className="flex-row items-center justify-between">
                  <Badge
                    label={msg.mode === "retrieval_only" ? "Retrieval Mode" : "LARPer Answer"}
                    variant="sage"
                  />
                </View>
                <MarkdownRenderer content={msg.content} />
                {msg.sources && msg.sources.length > 0 ? (
                  <View className="gap-1.5 border-t border-border pt-2.5">
                    <Text variant="label">Sources ({msg.sources.length})</Text>
                    {msg.sources.map((src, idx) => (
                      <Pressable
                        key={`${src.file_path}-${idx}`}
                        onPress={() => void openSource(src)}
                        className="flex-row items-center gap-2 rounded-xl border border-border bg-elevated px-3 py-2 active:opacity-80"
                      >
                        <FileText size={14} color={palette.sage} />
                        <View className="flex-1">
                          <Text className="text-xs font-semibold text-ink" numberOfLines={1}>
                            {src.title}
                          </Text>
                          <Text variant="caption" numberOfLines={1}>
                            {src.file_path}
                          </Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </>
            )}
          </View>
        ))}

        {loading ? (
          <View className="flex-row items-center gap-2 px-2 py-2">
            <ActivityIndicator size="small" color={palette.sage} />
            <Text variant="caption">Querying laptop knowledge graph...</Text>
          </View>
        ) : null}
      </ScrollView>

      {/* Bottom Composer */}
      <View className="flex-row items-end gap-2 border-t border-border bg-surface px-4 py-3">
        <TextInput
          value={input}
          onChangeText={setInput}
          placeholder="Ask your knowledge base..."
          placeholderTextColor={palette.muted}
          multiline
          maxLength={1000}
          className="max-h-[110px] flex-1 rounded-xl border border-border bg-elevated px-3.5 py-2.5 text-[15px] text-ink"
        />
        <Pressable
          disabled={loading || !input.trim()}
          onPress={() => void sendQuestion()}
          className={`h-11 w-11 items-center justify-center rounded-xl ${
            loading || !input.trim() ? "bg-elevated" : "bg-amber"
          }`}
        >
          <Send
            size={18}
            color={loading || !input.trim() ? palette.muted : "#FFFFFF"}
          />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}
