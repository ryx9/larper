## Summary

<!-- Briefly describe what this PR changes and why. -->

## Verification

- [ ] `cargo fmt --manifest-path tui/Cargo.toml --check`
- [ ] `cargo test --manifest-path tui/Cargo.toml`
- [ ] `cargo clippy --manifest-path tui/Cargo.toml --all-targets -- -D warnings`
- [ ] Relevant `uv run pytest` tests pass
- [ ] Relevant `mobile` Vitest tests pass (if mobile files changed)
