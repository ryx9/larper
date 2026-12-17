use ratatui::style::{Color, Modifier, Style};

/// Terminal-native ANSI palette.
///
/// Uses only `Color::Reset` and standard ANSI 16 colors so the TUI adapts
/// directly to whatever colorscheme the user's terminal emulator runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Theme {
    pub bg: Color,
    pub fg: Color,
    pub accent: Color,
    pub secondary: Color,
    pub muted: Color,
    pub ok: Color,
    pub warn: Color,
    pub err: Color,
    pub tag: Color,
}

impl Default for Theme {
    fn default() -> Self {
        Self {
            bg: Color::Reset,
            fg: Color::Reset,
            accent: Color::Blue,
            secondary: Color::Cyan,
            muted: Color::DarkGray,
            ok: Color::Green,
            warn: Color::Yellow,
            err: Color::Red,
            tag: Color::Magenta,
        }
    }
}

impl Theme {
    /// Returns true when a color strictly respects the terminal's native palette
    /// (no hardcoded RGB hex colors or extended 256-palette overrides).
    pub fn is_terminal_native_color(color: Color) -> bool {
        !matches!(color, Color::Rgb(_, _, _) | Color::Indexed(_))
    }

    pub fn base(&self) -> Style {
        Style::default().fg(self.fg).bg(self.bg)
    }

    pub fn border(&self, focused: bool) -> Style {
        if focused {
            Style::default()
                .fg(self.accent)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default().fg(self.muted)
        }
    }

    pub fn border_title(&self, focused: bool) -> Style {
        if focused {
            Style::default()
                .fg(self.accent)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default().fg(self.muted)
        }
    }

    pub fn text(&self) -> Style {
        Style::default().fg(self.fg)
    }

    pub fn muted(&self) -> Style {
        Style::default().fg(self.muted)
    }

    pub fn dim(&self) -> Style {
        Style::default().fg(self.muted).add_modifier(Modifier::DIM)
    }

    pub fn accent(&self) -> Style {
        Style::default().fg(self.accent)
    }

    pub fn accent_bold(&self) -> Style {
        Style::default()
            .fg(self.accent)
            .add_modifier(Modifier::BOLD)
    }

    pub fn selection(&self, focused: bool) -> Style {
        if focused {
            Style::default()
                .fg(self.accent)
                .add_modifier(Modifier::REVERSED | Modifier::BOLD)
        } else {
            Style::default()
                .fg(self.muted)
                .add_modifier(Modifier::REVERSED)
        }
    }

    pub fn tab_active(&self, focused: bool) -> Style {
        let color = if focused { self.accent } else { self.secondary };
        Style::default()
            .fg(color)
            .add_modifier(Modifier::BOLD | Modifier::UNDERLINED)
    }

    pub fn tab_inactive(&self) -> Style {
        Style::default().fg(self.muted)
    }

    pub fn mode_badge(&self, mode_name: &str) -> Style {
        let color = match mode_name {
            "INSERT" => self.ok,
            "COMMAND" | "FILTER" => self.warn,
            "SEARCH" | "CALENDAR" | "EDIT" => self.secondary,
            "CONFIRM" => self.err,
            _ => self.accent,
        };
        Style::default()
            .fg(color)
            .add_modifier(Modifier::REVERSED | Modifier::BOLD)
    }

    pub fn priority(&self, priority: Option<&str>) -> Style {
        match priority.map(|p| p.trim().to_ascii_lowercase()).as_deref() {
            Some("high") | Some("p1") | Some("1") => self.err.into_bold(),
            Some("medium") | Some("med") | Some("p2") | Some("2") => Style::default().fg(self.warn),
            Some("low") | Some("p3") | Some("3") => Style::default().fg(self.secondary),
            _ => self.muted(),
        }
    }

    pub fn overdue(&self) -> Style {
        Style::default().fg(self.err).add_modifier(Modifier::BOLD)
    }

    pub fn today(&self) -> Style {
        Style::default().fg(self.ok).add_modifier(Modifier::BOLD)
    }

    pub fn done(&self) -> Style {
        Style::default()
            .fg(self.muted)
            .add_modifier(Modifier::CROSSED_OUT)
    }

    pub fn tag(&self) -> Style {
        Style::default().fg(self.tag)
    }

    pub fn ok(&self) -> Style {
        Style::default().fg(self.ok)
    }

    pub fn warn(&self) -> Style {
        Style::default().fg(self.warn)
    }

    pub fn err(&self) -> Style {
        Style::default().fg(self.err)
    }

    pub fn heading(&self, level: u8) -> Style {
        match level {
            1 => Style::default()
                .fg(self.accent)
                .add_modifier(Modifier::BOLD),
            2 => Style::default()
                .fg(self.secondary)
                .add_modifier(Modifier::BOLD),
            _ => Style::default().fg(self.warn).add_modifier(Modifier::BOLD),
        }
    }

    pub fn code(&self) -> Style {
        Style::default().fg(self.tag)
    }

    pub fn link(&self) -> Style {
        Style::default()
            .fg(self.accent)
            .add_modifier(Modifier::UNDERLINED)
    }

    pub fn role_you(&self) -> Style {
        Style::default().fg(self.ok).add_modifier(Modifier::BOLD)
    }

    pub fn role_agent(&self) -> Style {
        Style::default()
            .fg(self.accent)
            .add_modifier(Modifier::BOLD)
    }
}

trait ColorExt {
    fn into_bold(self) -> Style;
}

impl ColorExt for Color {
    fn into_bold(self) -> Style {
        Style::default().fg(self).add_modifier(Modifier::BOLD)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_theme_uses_only_terminal_native_colors() {
        let theme = Theme::default();
        let all = [
            theme.bg,
            theme.fg,
            theme.accent,
            theme.secondary,
            theme.muted,
            theme.ok,
            theme.warn,
            theme.err,
            theme.tag,
        ];
        for c in all {
            assert!(
                Theme::is_terminal_native_color(c),
                "non-terminal-native color detected: {c:?}"
            );
        }
        assert_eq!(theme.bg, Color::Reset);
        assert_eq!(theme.fg, Color::Reset);
    }

    #[test]
    fn is_terminal_native_color_rejects_rgb_and_indexed() {
        assert!(!Theme::is_terminal_native_color(Color::Rgb(122, 162, 247)));
        assert!(!Theme::is_terminal_native_color(Color::Indexed(141)));
        assert!(Theme::is_terminal_native_color(Color::Reset));
        assert!(Theme::is_terminal_native_color(Color::Blue));
    }

    #[test]
    fn border_and_selection_differentiate_focus() {
        let t = Theme::default();
        assert!(t.border(true).add_modifier.contains(Modifier::BOLD));
        assert_eq!(t.border(false).fg, Some(Color::DarkGray));

        let focused_sel = t.selection(true);
        let unfocused_sel = t.selection(false);
        assert!(focused_sel.add_modifier.contains(Modifier::REVERSED));
        assert!(focused_sel.add_modifier.contains(Modifier::BOLD));
        assert!(unfocused_sel.add_modifier.contains(Modifier::REVERSED));
        assert!(!unfocused_sel.add_modifier.contains(Modifier::BOLD));
    }

    #[test]
    fn mode_badge_maps_modes_distinctly() {
        let t = Theme::default();
        assert_eq!(t.mode_badge("NORMAL").fg, Some(Color::Blue));
        assert_eq!(t.mode_badge("INSERT").fg, Some(Color::Green));
        assert_eq!(t.mode_badge("COMMAND").fg, Some(Color::Yellow));
        assert_eq!(t.mode_badge("SEARCH").fg, Some(Color::Cyan));
        assert_eq!(t.mode_badge("CONFIRM").fg, Some(Color::Red));
    }

    #[test]
    fn priority_styles_cover_all_levels() {
        let t = Theme::default();
        assert_eq!(t.priority(Some("high")).fg, Some(Color::Red));
        assert_eq!(t.priority(Some("medium")).fg, Some(Color::Yellow));
        assert_eq!(t.priority(Some("low")).fg, Some(Color::Cyan));
        assert_eq!(t.priority(None).fg, Some(Color::DarkGray));
    }

    #[test]
    fn text_and_markdown_styles_preserve_terminal_defaults() {
        let t = Theme::default();
        assert_eq!(t.base().bg, Some(Color::Reset));
        assert_eq!(t.base().fg, Some(Color::Reset));
        assert!(t.done().add_modifier.contains(Modifier::CROSSED_OUT));
        assert!(t.link().add_modifier.contains(Modifier::UNDERLINED));
        assert_eq!(t.heading(1).fg, Some(Color::Blue));
        assert_eq!(t.heading(2).fg, Some(Color::Cyan));
        assert_eq!(t.heading(3).fg, Some(Color::Yellow));
        assert_eq!(t.tag().fg, Some(Color::Magenta));
    }
}
