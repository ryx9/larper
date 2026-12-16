import { cva, type VariantProps } from "class-variance-authority";
import React from "react";
import {
  ActivityIndicator,
  Pressable,
  View,
  type PressableProps,
} from "react-native";

import { Text } from "@/components/ui/Text";
import { cn } from "@/lib/cn";

const buttonVariants = cva(
  "flex-row items-center justify-center rounded-xl border active:opacity-85",
  {
    variants: {
      variant: {
        primary: "bg-amber border-amber",
        sage: "bg-sage border-sage",
        secondary: "bg-elevated border-border",
        outline: "bg-transparent border-border",
        ghost: "bg-transparent border-transparent",
        danger: "bg-danger-soft border-danger/40",
      },
      size: {
        sm: "px-3 py-2 min-h-[36px]",
        md: "px-4 py-2.5 min-h-[44px]",
        lg: "px-5 py-3.5 min-h-[50px]",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "md",
    },
  }
);

const labelVariants = cva("font-semibold text-sm", {
  variants: {
    variant: {
      primary: "text-white",
      sage: "text-white",
      secondary: "text-ink",
      outline: "text-ink",
      ghost: "text-secondary",
      danger: "text-danger",
    },
  },
  defaultVariants: {
    variant: "primary",
  },
});

export interface ButtonProps
  extends Omit<PressableProps, "children">,
    VariantProps<typeof buttonVariants> {
  label?: string;
  loading?: boolean;
  icon?: React.ReactNode;
  children?: React.ReactNode;
}

export function Button({
  label,
  loading,
  icon,
  children,
  className,
  variant,
  size,
  disabled,
  ...props
}: ButtonProps) {
  const isDisabled = Boolean(disabled || loading);
  return (
    <Pressable
      disabled={isDisabled}
      className={cn(
        buttonVariants({ variant, size }),
        isDisabled && "opacity-50",
        className
      )}
      {...props}
    >
      {loading ? (
        <ActivityIndicator
          size="small"
          color={variant === "primary" || variant === "sage" ? "#FFFFFF" : "#A2A09A"}
          className="mr-2"
        />
      ) : icon ? (
        <View className="mr-2">{icon}</View>
      ) : null}
      {label ? (
        <Text className={cn(labelVariants({ variant }))}>{label}</Text>
      ) : (
        children
      )}
    </Pressable>
  );
}
