import { ChevronLeft, ChevronRight } from "lucide-react-native";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { Chip } from "@/components/ui/Input";
import { Text } from "@/components/ui/Text";
import {
  addDaysIso,
  buildCalendarMonthGrid,
  extractIsoDay,
  formatMonthTitle,
  nextMondayIso,
  parseIsoDateParts,
  shiftYearMonth,
  WEEKDAY_LABELS,
  type CalendarDayMarker,
} from "@/lib/calendar";
import { cn } from "@/lib/cn";
import { todayIsoDate } from "@/lib/markdown";
import { useApp } from "@/providers/AppProvider";

export interface CalendarPickerProps {
  selectedDate: string | null;
  onSelectDate: (isoDate: string | null) => void;
  markers?: Record<string, CalendarDayMarker>;
  showQuickChips?: boolean;
  allowClear?: boolean;
  compact?: boolean;
}

export function CalendarPicker({
  selectedDate,
  onSelectDate,
  markers,
  showQuickChips = false,
  allowClear = true,
  compact = false,
}: CalendarPickerProps) {
  const { palette } = useApp();
  const today = todayIsoDate();
  const selectedDay = extractIsoDay(selectedDate);

  const initialParts = parseIsoDateParts(selectedDay) ?? parseIsoDateParts(today)!;
  const [viewYear, setViewYear] = useState(initialParts.year);
  const [viewMonth, setViewMonth] = useState(initialParts.month);

  useEffect(() => {
    const parts = parseIsoDateParts(selectedDay);
    if (parts) {
      setViewYear(parts.year);
      setViewMonth(parts.month);
    }
  }, [selectedDay]);

  const weeks = useMemo(
    () => buildCalendarMonthGrid(viewYear, viewMonth),
    [viewYear, viewMonth]
  );

  const tomorrow = addDaysIso(1);
  const nextWeek = addDaysIso(7);
  const nextMon = nextMondayIso();

  const jumpToTodayMonth = () => {
    const parts = parseIsoDateParts(today);
    if (parts) {
      setViewYear(parts.year);
      setViewMonth(parts.month);
    }
    onSelectDate(today);
  };

  return (
    <View className="gap-2.5 rounded-2xl border border-border bg-surface p-3">
      {showQuickChips ? (
        <View className="flex-row flex-wrap gap-1.5">
          {allowClear ? (
            <Chip
              label="None"
              selected={!selectedDay}
              onPress={() => onSelectDate(null)}
            />
          ) : null}
          <Chip
            label="Today"
            selected={selectedDay === today}
            onPress={() => onSelectDate(today)}
          />
          <Chip
            label="Tomorrow"
            selected={selectedDay === tomorrow}
            onPress={() => onSelectDate(tomorrow)}
          />
          <Chip
            label="Next Mon"
            selected={selectedDay === nextMon}
            onPress={() => onSelectDate(nextMon)}
          />
          <Chip
            label="+7d"
            selected={selectedDay === nextWeek}
            onPress={() => onSelectDate(nextWeek)}
          />
        </View>
      ) : null}

      {/* Month header */}
      <View className="flex-row items-center justify-between">
        <Pressable
          onPress={() => {
            const next = shiftYearMonth(viewYear, viewMonth, -1);
            setViewYear(next.year);
            setViewMonth(next.month);
          }}
          hitSlop={8}
          className="h-8 w-8 items-center justify-center rounded-xl border border-border bg-elevated active:opacity-75"
        >
          <ChevronLeft size={16} color={palette.ink} />
        </Pressable>

        <Pressable onPress={jumpToTodayMonth} className="flex-row items-center gap-1.5 px-2 py-1">
          <Text className="text-[14px] font-semibold text-ink">
            {formatMonthTitle(viewYear, viewMonth)}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => {
            const next = shiftYearMonth(viewYear, viewMonth, 1);
            setViewYear(next.year);
            setViewMonth(next.month);
          }}
          hitSlop={8}
          className="h-8 w-8 items-center justify-center rounded-xl border border-border bg-elevated active:opacity-75"
        >
          <ChevronRight size={16} color={palette.ink} />
        </Pressable>
      </View>

      {/* Weekday headers */}
      <View className="flex-row">
        {WEEKDAY_LABELS.map((label) => (
          <View key={label} className="flex-1 items-center py-0.5">
            <Text variant="caption" className="text-[11px] font-semibold">
              {label}
            </Text>
          </View>
        ))}
      </View>

      {/* Day cells */}
      <View className="gap-1">
        {weeks.map((week, wIdx) => (
          <View key={wIdx} className="flex-row">
            {week.map((cell) => {
              const isSelected = selectedDay === cell.iso;
              const isToday = today === cell.iso;
              const marker = markers?.[cell.iso];
              const hasOverdue = (marker?.overdue ?? 0) > 0;
              const hasActive = (marker?.active ?? 0) > 0;
              const hasCompleted = (marker?.completed ?? 0) > 0;

              return (
                <Pressable
                  key={cell.iso}
                  onPress={() => {
                    onSelectDate(cell.iso);
                    if (!cell.inCurrentMonth) {
                      const parts = parseIsoDateParts(cell.iso);
                      if (parts) {
                        setViewYear(parts.year);
                        setViewMonth(parts.month);
                      }
                    }
                  }}
                  className={cn(
                    "flex-1 items-center justify-center rounded-xl active:opacity-75",
                    compact ? "py-1.5" : "py-2",
                    isSelected
                      ? "bg-sage"
                      : isToday
                      ? "border border-amber bg-amber-soft/35"
                      : "bg-transparent"
                  )}
                >
                  <Text
                    className={cn(
                      "text-[13px]",
                      isSelected
                        ? "font-bold text-white"
                        : !cell.inCurrentMonth
                        ? "text-muted opacity-45"
                        : isToday
                        ? "font-bold text-amber"
                        : "font-medium text-ink"
                    )}
                  >
                    {cell.day}
                  </Text>

                  {/* Task indicator dots */}
                  <View className="mt-0.5 h-1.5 flex-row items-center gap-0.5">
                    {hasOverdue ? (
                      <View
                        style={{
                          backgroundColor: isSelected ? "#FFFFFF" : palette.danger,
                        }}
                        className="h-1.5 w-1.5 rounded-full"
                      />
                    ) : null}
                    {hasActive && !hasOverdue ? (
                      <View
                        style={{
                          backgroundColor: isSelected ? "#FFFFFF" : palette.sage,
                        }}
                        className="h-1.5 w-1.5 rounded-full"
                      />
                    ) : null}
                    {!hasActive && hasCompleted ? (
                      <View
                        style={{
                          backgroundColor: isSelected
                            ? "rgba(255,255,255,0.65)"
                            : palette.muted,
                        }}
                        className="h-1 w-1 rounded-full"
                      />
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}
