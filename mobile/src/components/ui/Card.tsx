import React from "react";
import { View, type ViewProps } from "react-native";

import { cn } from "@/lib/cn";

export function Card({ className, ...props }: ViewProps) {
  return (
    <View
      className={cn("rounded-2xl border border-border bg-surface p-4", className)}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: ViewProps) {
  return <View className={cn("mb-3 flex-row items-center justify-between", className)} {...props} />;
}

export function CardContent({ className, ...props }: ViewProps) {
  return <View className={cn("gap-2", className)} {...props} />;
}
