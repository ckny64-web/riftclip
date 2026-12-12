//! Hotkey text such as "F9" or "Ctrl+Alt+M", parsed into a Windows virtual
//! key code and modifiers. The app watches these keys by polling the
//! keyboard state, which still works while League (an elevated program) has
//! focus, unlike registered system hotkeys.

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct KeySpec {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub win: bool,
    /// Windows virtual-key code.
    pub vk: u16,
}

fn key_code(name: &str) -> Option<u16> {
    let n = name.to_ascii_lowercase();
    if let Some(num) = n.strip_prefix('f').and_then(|d| d.parse::<u16>().ok()) {
        return (1..=24).contains(&num).then_some(0x70 + num - 1);
    }
    if let Some(num) = n.strip_prefix("numpad").and_then(|d| d.parse::<u16>().ok()) {
        return (num <= 9).then_some(0x60 + num);
    }
    if n.len() == 1 {
        let c = n.as_bytes()[0];
        return match c {
            b'a'..=b'z' => Some(c.to_ascii_uppercase() as u16),
            b'0'..=b'9' => Some(c as u16),
            b'`' => Some(0xC0),
            _ => None,
        };
    }
    Some(match n.as_str() {
        "space" => 0x20,
        "tab" => 0x09,
        "insert" => 0x2D,
        "delete" => 0x2E,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "up" => 0x26,
        "down" => 0x28,
        "left" => 0x25,
        "right" => 0x27,
        "backquote" => 0xC0,
        "pause" => 0x13,
        "scrolllock" => 0x91,
        _ => return None,
    })
}

/// Parse "F9", "ctrl+f8", "Alt + M". Exactly one non-modifier key.
pub fn parse(text: &str) -> Result<KeySpec, String> {
    let mut spec = KeySpec { ctrl: false, alt: false, shift: false, win: false, vk: 0 };
    for part in text.split('+').map(str::trim) {
        match part.to_ascii_lowercase().as_str() {
            "" => return Err(format!("'{text}' is not a valid hotkey")),
            "ctrl" | "control" => spec.ctrl = true,
            "alt" => spec.alt = true,
            "shift" => spec.shift = true,
            "win" | "super" | "meta" | "cmd" => spec.win = true,
            _ => {
                if spec.vk != 0 {
                    return Err(format!("'{text}' has more than one key"));
                }
                spec.vk = key_code(part).ok_or_else(|| format!("'{part}' in '{text}' is not a key Riftclips knows"))?;
            }
        }
    }
    if spec.vk == 0 {
        return Err(format!("'{text}' needs a key, not only modifiers"));
    }
    Ok(spec)
}

/// Whether the hotkey is held, given which keys are down. Modifiers must
/// match exactly, so F10 does not fire for Alt+F10 (used by other tools).
pub fn is_held(spec: &KeySpec, key_down: impl Fn(u16) -> bool) -> bool {
    let ctrl = key_down(0x11);
    let alt = key_down(0x12);
    let shift = key_down(0x10);
    let win = key_down(0x5B) || key_down(0x5C);
    key_down(spec.vk) && ctrl == spec.ctrl && alt == spec.alt && shift == spec.shift && win == spec.win
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses() {
        assert_eq!(parse("F9").unwrap(), KeySpec { ctrl: false, alt: false, shift: false, win: false, vk: 0x78 });
        assert_eq!(parse("F1").unwrap().vk, 0x70);
        assert_eq!(parse("f24").unwrap().vk, 0x87);
        let c = parse("Ctrl + Alt+m").unwrap();
        assert!(c.ctrl && c.alt && !c.shift && !c.win);
        assert_eq!(c.vk, b'M' as u16);
        assert_eq!(parse("Shift+7").unwrap().vk, b'7' as u16);
        assert_eq!(parse("Numpad3").unwrap().vk, 0x63);
        assert_eq!(parse("PageDown").unwrap().vk, 0x22);
        assert!(parse("Ctrl").is_err());
        assert!(parse("F25").is_err());
        assert!(parse("A+B").is_err());
        assert!(parse("").is_err());
        assert!(parse("Ctrl++").is_err());
        assert!(parse("Hyper+X").is_err());
    }

    #[test]
    fn modifiers_must_match() {
        let f10 = parse("F10").unwrap();
        let down = |keys: &'static [u16]| move |vk: u16| keys.contains(&vk);
        assert!(is_held(&f10, down(&[0x79])));
        assert!(!is_held(&f10, down(&[0x79, 0x12]))); // Alt+F10 is not F10
        assert!(!is_held(&f10, down(&[0x12])));
        let ctrl_f8 = parse("Ctrl+F8").unwrap();
        assert!(is_held(&ctrl_f8, down(&[0x77, 0x11])));
        assert!(!is_held(&ctrl_f8, down(&[0x77])));
    }
}
