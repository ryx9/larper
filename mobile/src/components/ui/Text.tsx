import { cva, type VariantProps } from "class-variance-authority";
import React from "react";
import { Text as RNText, type TextProps as RNTextProps } from "react-native";

import { cn } from "@/lib/cn";

const textVariants = cva("text-ink", {
  variants: {
    variant: {
      display: "text-2xl font-bold tracking-tight text-ink",
      h1: "text-xl font-bold tracking-tight text-ink",
      h2: "text-lg font-semibold text-ink",
      h3: "text-base font-semibold text-ink",
      body: "text-[15px] leading-[22px] text-ink",
      secondary: "text-[14px] leading-[20px] text-secondary",
      caption: "text-xs leading-[16px] text-muted",
      label: "text-[11px] font-semibold uppercase tracking-[0.8px] text-secondary",
      mono: "font-mono text-xs text-secondary",
    },
  },
  defaultVariants: {
    variant: "body",
  },
});

export interface TextProps extends RNTextProps, VariantProps<typeof textVariants> {}

export function Text({ className, variant, ...props }: TextProps) {
  return <RNText className={cn(textVariants({ variant }), className)} {...props} />;
}
