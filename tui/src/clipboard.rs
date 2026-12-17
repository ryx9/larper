use std::io::Write;
use std::process::{Command, Stdio};

/// Encode arbitrary UTF-8 bytes as standard Base64 (no external dependency needed).
pub fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;

        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Format an OSC 52 terminal clipboard escape sequence.
pub fn format_osc52_sequence(text: &str) -> String {
    let encoded = encode_base64(text.as_bytes());
    format!("\x1b]52;c;{encoded}\x07")
}

/// Ordered candidate clipboard commands based on environment variables.
pub fn candidate_clipboard_commands(
    wayland_display: Option<&str>,
    display: Option<&str>,
    os: &str,
) -> Vec<(&'static str, &'static [&'static str])> {
    let mut cmds: Vec<(&'static str, &'static [&'static str])> = Vec::new();
    if wayland_display.is_some_and(|v| !v.trim().is_empty()) {
        cmds.push(("wl-copy", &[]));
    }
    if display.is_some_and(|v| !v.trim().is_empty()) {
        cmds.push(("xclip", &["-selection", "clipboard"]));
        cmds.push(("xsel", &["--clipboard", "--input"]));
    }
    if os == "macos" {
        cmds.push(("pbcopy", &[]));
    }
    if cmds.is_empty() && os == "linux" {
        cmds.push(("wl-copy", &[]));
        cmds.push(("xclip", &["-selection", "clipboard"]));
        cmds.push(("xsel", &["--clipboard", "--input"]));
    }
    cmds
}

/// Copy text to system clipboard using OS tools when available, plus OSC 52 fallback.
pub fn copy_to_clipboard(text: &str) -> Result<&'static str, String> {
    let wayland = std::env::var("WAYLAND_DISPLAY").ok();
    let x11 = std::env::var("DISPLAY").ok();
    let candidates =
        candidate_clipboard_commands(wayland.as_deref(), x11.as_deref(), std::env::consts::OS);

    for (bin, args) in candidates {
        if let Ok(mut child) = Command::new(bin)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            if let Ok(status) = child.wait()
                && status.success()
            {
                return Ok(bin);
            }
        }
    }

    // Fallback: emit OSC 52 to stdout so terminal emulators (kitty, alacritty, ghostty, foot) copy it.
    let osc = format_osc52_sequence(text);
    let mut out = std::io::stdout().lock();
    out.write_all(osc.as_bytes()).map_err(|e| e.to_string())?;
    out.flush().map_err(|e| e.to_string())?;
    Ok("osc52")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_base64_handles_empty_ascii_padding_and_utf8() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(encode_base64("✓".as_bytes()), "4pyT");
    }

    #[test]
    fn format_osc52_sequence_wraps_base64_payload() {
        let seq = format_osc52_sequence("hello");
        assert_eq!(seq, "\x1b]52;c;aGVsbG8=\x07");
    }

    #[test]
    fn candidate_clipboard_commands_orders_wayland_then_x11_then_macos() {
        let wl = candidate_clipboard_commands(Some("wayland-1"), Some(":0"), "linux");
        assert_eq!(wl[0].0, "wl-copy");
        assert_eq!(wl[1].0, "xclip");

        let x11 = candidate_clipboard_commands(None, Some(":0"), "linux");
        assert_eq!(x11[0].0, "xclip");
        assert_eq!(x11[1].0, "xsel");

        let mac = candidate_clipboard_commands(None, None, "macos");
        assert_eq!(mac[0].0, "pbcopy");
    }
}
