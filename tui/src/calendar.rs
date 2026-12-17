use chrono::{Datelike, Duration, Local, NaiveDate};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalendarCell {
    pub date: NaiveDate,
    pub in_current_month: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DayMarker {
    pub active: usize,
    pub overdue: usize,
    pub completed: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DueUrgency {
    None,
    Done,
    Overdue,
    Today,
    Tomorrow,
    Soon,
    Later,
}

const MONTH_NAMES: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

pub fn today_date() -> NaiveDate {
    Local::now().date_naive()
}

pub fn parse_iso_day(value: &str) -> Option<NaiveDate> {
    let trimmed = value.trim();
    if trimmed.len() < 10 {
        return None;
    }
    let prefix = trimmed.get(..10)?;
    NaiveDate::parse_from_str(prefix, "%Y-%m-%d").ok()
}

pub fn format_iso_day(day: NaiveDate) -> String {
    day.format("%Y-%m-%d").to_string()
}

pub fn shift_month(year: i32, month: u32, delta_months: i32) -> (i32, u32) {
    let m0 = month.clamp(1, 12) as i32 - 1;
    let total = year * 12 + m0 + delta_months;
    let new_year = total.div_euclid(12);
    let new_month = total.rem_euclid(12) as u32 + 1;
    (new_year, new_month)
}

pub fn days_in_month(year: i32, month: u32) -> u32 {
    let (ny, nm) = shift_month(year, month, 1);
    let first_cur = NaiveDate::from_ymd_opt(year, month.clamp(1, 12), 1).unwrap_or(NaiveDate::MIN);
    let first_next = NaiveDate::from_ymd_opt(ny, nm, 1).unwrap_or(NaiveDate::MIN);
    (first_next - first_cur).num_days().max(1) as u32
}

pub fn month_title(year: i32, month: u32) -> String {
    let idx = month.saturating_sub(1).min(11) as usize;
    format!("{} {}", MONTH_NAMES[idx], year)
}

/// Build a Monday-first calendar grid of 7-day weeks covering `year`-`month`.
pub fn build_month_grid(year: i32, month: u32) -> Vec<[CalendarCell; 7]> {
    let m = month.clamp(1, 12);
    let first = match NaiveDate::from_ymd_opt(year, m, 1) {
        Some(d) => d,
        None => return Vec::new(),
    };
    let start_offset = first.weekday().num_days_from_monday() as i64;
    let dim = days_in_month(year, m) as i64;
    let total_cells = ((start_offset + dim + 6) / 7) * 7;

    let mut weeks = Vec::with_capacity((total_cells / 7) as usize);
    let start_date = first - Duration::days(start_offset);

    for week_idx in 0..(total_cells / 7) {
        let mut row = [CalendarCell {
            date: start_date,
            in_current_month: false,
        }; 7];
        for (col, slot) in row.iter_mut().enumerate() {
            let d = start_date + Duration::days(week_idx * 7 + col as i64);
            *slot = CalendarCell {
                date: d,
                in_current_month: d.year() == year && d.month() == m,
            };
        }
        weeks.push(row);
    }
    weeks
}

pub fn next_monday(from: NaiveDate) -> NaiveDate {
    let wd = from.weekday().num_days_from_monday(); // Mon=0..Sun=6
    let delta = 7 - wd as i64;
    from + Duration::days(delta)
}

pub fn is_overdue(due_date: Option<&str>, is_done: bool, today: NaiveDate) -> bool {
    if is_done {
        return false;
    }
    let Some(raw) = due_date else {
        return false;
    };
    match parse_iso_day(raw) {
        Some(d) => d < today,
        None => false,
    }
}

pub fn format_due_badge(
    due_date: Option<&str>,
    is_done: bool,
    today: NaiveDate,
) -> (String, DueUrgency) {
    let Some(raw) = due_date.map(str::trim).filter(|s| !s.is_empty()) else {
        return (String::new(), DueUrgency::None);
    };
    let Some(day) = parse_iso_day(raw) else {
        return (raw.to_string(), DueUrgency::Later);
    };
    let time_suffix = extract_time_suffix(raw);

    if is_done {
        let base = day.format("%m-%d").to_string();
        return (append_time(base, time_suffix), DueUrgency::Done);
    }

    let diff = (day - today).num_days();
    if diff < 0 {
        let label = format!("{} ({}d)", day.format("%m-%d"), -diff);
        (append_time(label, time_suffix), DueUrgency::Overdue)
    } else if diff == 0 {
        (
            append_time("today".to_string(), time_suffix),
            DueUrgency::Today,
        )
    } else if diff == 1 {
        (
            append_time("tmrw".to_string(), time_suffix),
            DueUrgency::Tomorrow,
        )
    } else if diff <= 7 {
        (
            append_time(day.format("%a %m-%d").to_string(), time_suffix),
            DueUrgency::Soon,
        )
    } else {
        (
            append_time(day.format("%m-%d").to_string(), time_suffix),
            DueUrgency::Later,
        )
    }
}

fn extract_time_suffix(raw: &str) -> Option<&str> {
    let idx = raw.find('T').or_else(|| raw.find(' '))?;
    let rest = raw[idx + 1..].trim();
    if rest.len() >= 5 && rest.as_bytes()[2] == b':' {
        Some(&rest[..5])
    } else {
        None
    }
}

fn append_time(base: String, time: Option<&str>) -> String {
    match time {
        Some(t) if t != "00:00" => format!("{base} {t}"),
        _ => base,
    }
}

pub fn build_day_markers<'a, I>(tasks: I, today: NaiveDate) -> BTreeMap<NaiveDate, DayMarker>
where
    I: IntoIterator<Item = (Option<&'a str>, bool)>,
{
    let mut map: BTreeMap<NaiveDate, DayMarker> = BTreeMap::new();
    for (due_opt, is_done) in tasks {
        let Some(day) = due_opt.and_then(parse_iso_day) else {
            continue;
        };
        let entry = map.entry(day).or_default();
        if is_done {
            entry.completed += 1;
        } else {
            entry.active += 1;
            if day < today {
                entry.overdue += 1;
            }
        }
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_iso_day_handles_dates_timestamps_and_invalid() {
        assert_eq!(
            parse_iso_day("2026-12-17"),
            NaiveDate::from_ymd_opt(2026, 12, 17)
        );
        assert_eq!(
            parse_iso_day(" 2026-12-17T09:30:00Z "),
            NaiveDate::from_ymd_opt(2026, 12, 17)
        );
        assert_eq!(parse_iso_day("2026-02-29"), None);
        assert_eq!(
            parse_iso_day("2028-02-29"),
            NaiveDate::from_ymd_opt(2028, 2, 29)
        );
        assert_eq!(parse_iso_day("bad"), None);
    }

    #[test]
    fn shift_month_rolls_years_correctly() {
        assert_eq!(shift_month(2026, 1, -1), (2025, 12));
        assert_eq!(shift_month(2026, 12, 1), (2027, 1));
        assert_eq!(shift_month(2026, 6, 14), (2027, 8));
        assert_eq!(month_title(2026, 12), "December 2026");
        assert_eq!(days_in_month(2026, 2), 28);
        assert_eq!(days_in_month(2028, 2), 29);
    }

    #[test]
    fn build_month_grid_is_monday_first_and_complete() {
        // April 2026: 2026-04-01 is Wednesday -> 2 leading days (Mar 30, Mar 31)
        let weeks = build_month_grid(2026, 4);
        assert_eq!(weeks.len(), 5);
        assert_eq!(
            weeks[0][0],
            CalendarCell {
                date: NaiveDate::from_ymd_opt(2026, 3, 30).unwrap(),
                in_current_month: false,
            }
        );
        assert_eq!(
            weeks[0][2],
            CalendarCell {
                date: NaiveDate::from_ymd_opt(2026, 4, 1).unwrap(),
                in_current_month: true,
            }
        );
        let in_month: Vec<_> = weeks
            .iter()
            .flatten()
            .filter(|c| c.in_current_month)
            .collect();
        assert_eq!(in_month.len(), 30);
    }

    #[test]
    fn next_monday_calculates_upcoming_monday() {
        let wed = NaiveDate::from_ymd_opt(2026, 4, 15).unwrap();
        let sun = NaiveDate::from_ymd_opt(2026, 4, 19).unwrap();
        let mon = NaiveDate::from_ymd_opt(2026, 4, 20).unwrap();
        assert_eq!(
            next_monday(wed),
            NaiveDate::from_ymd_opt(2026, 4, 20).unwrap()
        );
        assert_eq!(
            next_monday(sun),
            NaiveDate::from_ymd_opt(2026, 4, 20).unwrap()
        );
        assert_eq!(
            next_monday(mon),
            NaiveDate::from_ymd_opt(2026, 4, 27).unwrap()
        );
    }

    #[test]
    fn due_badge_and_overdue_classify_dates() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        assert!(is_overdue(Some("2026-12-16"), false, today));
        assert!(!is_overdue(Some("2026-12-16"), true, today));
        assert!(!is_overdue(Some("2026-12-17"), false, today));

        assert_eq!(
            format_due_badge(Some("2026-12-17T14:30:00"), false, today),
            ("today 14:30".into(), DueUrgency::Today)
        );
        assert_eq!(
            format_due_badge(Some("2026-12-18"), false, today),
            ("tmrw".into(), DueUrgency::Tomorrow)
        );
        assert_eq!(
            format_due_badge(Some("2026-12-15"), false, today),
            ("12-15 (2d)".into(), DueUrgency::Overdue)
        );
        assert_eq!(
            format_due_badge(None, false, today),
            (String::new(), DueUrgency::None)
        );
    }

    #[test]
    fn build_day_markers_aggregates_counts() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        let markers = build_day_markers(
            [
                (Some("2026-12-15"), false),
                (Some("2026-12-15T12:00:00"), true),
                (Some("2026-12-17"), false),
                (Some("2026-12-17"), false),
                (None, false),
            ],
            today,
        );
        let d15 = NaiveDate::from_ymd_opt(2026, 12, 15).unwrap();
        let d17 = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        assert_eq!(
            markers.get(&d15),
            Some(&DayMarker {
                active: 1,
                overdue: 1,
                completed: 1
            })
        );
        assert_eq!(
            markers.get(&d17),
            Some(&DayMarker {
                active: 2,
                overdue: 0,
                completed: 0
            })
        );
    }
}
