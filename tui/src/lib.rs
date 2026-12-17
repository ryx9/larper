pub mod app;
pub mod calendar;
pub mod clipboard;
pub mod config;
pub mod data;
pub mod fuzzy;
pub mod markdown;
pub mod protocol;
pub mod state;
pub mod theme;
pub mod ui;

pub fn crate_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crate_version_is_non_empty() {
        assert!(!crate_version().is_empty());
    }
}
