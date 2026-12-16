import React from "react";
import { Pressable, TextInput, View, type TextInputProps } from "react-native";

import { Text } from "@/components/ui/Text";
import { cn } from "@/lib/cn";

export interface InputProps extends TextInputProps {
  label?: string;
  hint?: string;
  containerClassName?: string;
}

export function Input({
  label,
  hint,
  containerClassName,
  className,
  placeholderTextColor = "#6F6D68",
  ...props
}: InputProps) {
  return (
    <View className={cn("gap-1.5", containerClassName)}>
      {label ? <Text variant="label">{label}</Text> : null}
      <TextInput
        placeholderTextColor={placeholderTextColor}
        className={cn(
          "rounded-xl border border-border bg-elevated px-3.5 py-2.5 text-[15px] text-ink",
          className
        )}
        {...props}
      />
      {hint ? <Text variant="caption">{hint}</Text> : null}
    </View>
  );
}

export interface ChipProps {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  variant?: "sage" | "amber";
  className?: string;
}

export function Chip({
  label,
  selected = false,
  onPress,
  variant = "sage",
  className,
}: ChipProps) {
  const activeStyle =
    variant === "amber"
      ? "bg-amber-soft border-amber/50"
      : "bg-sage-soft border-sage/50";
  const activeText = variant === "amber" ? "text-amber font-semibold" : "text-sage font-semibold";

  return (
    <Pressable
      onPress={onPress}
      className={cn(
        "rounded-full border px-3 py-1.5 active:opacity-80",
        selected ? activeStyle : "border-border bg-surface",
        className
      )}
    >
      <Text className={cn("text-xs", selected ? activeText : "text-secondary")}>
        {label}
      </Text>
    </Pressable>
  );
}

export function Separator({ className }: { className?: string }) {
  return <View className={cn("h-px w-full bg-border", className)} />;
}
