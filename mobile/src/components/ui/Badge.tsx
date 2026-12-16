import { cva, type VariantProps } from "class-variance-authority";
import React from "react";
import { View, type ViewProps } from "react-native";

import { Text } from "@/components/ui/Text";
import { cn } from "@/lib/cn";

const badgeVariants = cva("flex-row items-center rounded-full border px-2.5 py-0.5 self-start", {
  variants: {
    variant: {
      default: "bg-elevated border-border",
      sage: "bg-sage-soft border-sage/30",
      amber: "bg-amber-soft border-amber/30",
      danger: "bg-danger-soft border-danger/35",
      ok: "bg-sage-soft border-ok/35",
    },
  },
  defaultVariants: {
    variant: "default",
  },
});

const badgeTextVariants = cva("text-[11px] font-medium", {
  variants: {
    variant: {
      default: "text-secondary",
      sage: "text-sage",
      amber: "text-amber",
      danger: "text-danger",
      ok: "text-ok",
    },
  },
  defaultVariants: {
    variant: "default",
  },
});

export interface BadgeProps extends ViewProps, VariantProps<typeof badgeVariants> {
  label: string;
  icon?: React.ReactNode;
}

export function Badge({ label, icon, variant, className, ...props }: BadgeProps) {
  return (
    <View className={cn(badgeVariants({ variant }), className)} {...props}>
      {icon ? <View className="mr-1">{icon}</View> : null}
      <Text className={badgeTextVariants({ variant })}>{label}</Text>
    </View>
  );
}
