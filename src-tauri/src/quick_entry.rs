use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use objc2::{MainThreadMarker, rc::Retained, runtime::NSObjectProtocol, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationOptions, NSRunningApplication, NSWorkspace,
};
use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    utils::{WindowEffect, WindowEffectState, config::WindowEffectsConfig},
};
use tempfile::NamedTempFile;

const WINDOW: &str = "quick-entry";
const WIDTH: f64 = 640.0;
const COLLAPSED_HEIGHT: f64 = 148.0;
const EXPANDED_HEIGHT: f64 = 274.0;
const DEFAULT: &str = "Control+Shift+Space";
static APP: OnceLock<AppHandle> = OnceLock::new();

unsafe extern "C" {
    fn pacery_register_hotkey(
        key: u8,
        modifiers: u32,
        id: u32,
        callback: extern "C" fn(u32),
    ) -> usize;
    fn pacery_unregister_hotkey(reference: usize) -> i32;
    fn pacery_configure_entry_window(window: *mut std::ffi::c_void);
    fn pacery_resize_entry_window(window: *mut std::ffi::c_void, height: f64);
    fn pacery_focus_entry_on_activation(window: *mut std::ffi::c_void);
}

pub(crate) struct State {
    settings_path: PathBuf,
    shortcut: Mutex<ShortcutSetting>,
    session: Mutex<Option<Session>>,
}

struct Session {
    previous: Option<Retained<NSRunningApplication>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShortcutStatus {
    accelerator: String,
    registered: bool,
}

#[derive(Clone, Copy, PartialEq)]
struct Shortcut {
    key: u8,
    modifiers: u32,
}

struct ShortcutSetting {
    accelerator: String,
    current: Option<Registration>,
    next_id: u32,
}

struct Registration {
    shortcut: Shortcut,
    id: u32,
    reference: usize,
}

impl ShortcutSetting {
    fn status(&self) -> ShortcutStatus {
        ShortcutStatus {
            accelerator: self.accelerator.clone(),
            registered: self.current.is_some(),
        }
    }

    fn register(&mut self, shortcut: Shortcut, _main: MainThreadMarker) -> Option<Registration> {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        // Carbon’s registration and callback are confined to the macOS main thread.
        let reference = unsafe {
            pacery_register_hotkey(shortcut.key, shortcut.modifiers, id, shortcut_pressed)
        };
        (reference != 0).then_some(Registration {
            shortcut,
            id,
            reference,
        })
    }
}

impl Registration {
    fn unregister(self, _main: MainThreadMarker) {
        // The opaque reference came from a successful registration and is used once.
        let result = unsafe { pacery_unregister_hotkey(self.reference) };
        if result != 0 {
            eprintln!("Could not release the previous Quick Entry shortcut ({result})");
        }
    }
}

extern "C" fn shortcut_pressed(id: u32) {
    if let Some(app) = APP.get()
        && let Some(state) = app.try_state::<State>()
        && state.shortcut.lock().is_ok_and(|setting| {
            setting
                .current
                .as_ref()
                .is_some_and(|current| current.id == id)
        })
        && let Err(error) = open(app)
    {
        eprintln!("Could not open Quick Entry: {error}");
    }
}

pub(crate) fn setup(app: &AppHandle, directory: &Path) -> tauri::Result<()> {
    let settings_path = directory.join("quick-entry-shortcut");
    let accelerator = std::fs::read_to_string(&settings_path)
        .ok()
        .filter(|value| parse_shortcut(value).is_ok())
        .unwrap_or_else(|| DEFAULT.to_owned());
    let main = MainThreadMarker::new().expect("Shortcut setup runs on the main thread");
    let mut shortcut = ShortcutSetting {
        accelerator,
        current: None,
        next_id: 1,
    };
    if let Ok(parsed) = parse_shortcut(&shortcut.accelerator) {
        shortcut.current = shortcut.register(parsed, main);
    }
    app.manage(State {
        settings_path,
        shortcut: Mutex::new(shortcut),
        session: Mutex::new(None),
    });
    let _ = APP.set(app.clone());

    let window = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()))
        .title(crate::desktop::localized("Quick Entry", "快速录入"))
        .inner_size(WIDTH, COLLAPSED_HEIGHT)
        .decorations(false)
        .resizable(false)
        .transparent(true)
        .effects(WindowEffectsConfig {
            effects: vec![WindowEffect::Popover],
            state: Some(WindowEffectState::Active),
            radius: Some(28.0),
            ..Default::default()
        })
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .visible(false)
        .focused(false)
        .center()
        .build()?;
    // The window was just created on the AppKit thread.
    unsafe { pacery_configure_entry_window(window.ns_window()?) };
    let target = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if let Err(error) = target.emit_to(WINDOW, "quick-entry-cancel", true) {
                eprintln!("Could not cancel Quick Entry: {error}");
            }
        }
        WindowEvent::Focused(false) if target.is_visible().unwrap_or(false) => {
            if let Err(error) = target.emit_to(WINDOW, "quick-entry-cancel", false) {
                eprintln!("Could not dismiss Quick Entry: {error}");
            }
        }
        _ => {}
    });
    Ok(())
}

pub(crate) fn open(app: &AppHandle) -> tauri::Result<()> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Err(error) = show(&handle) {
            eprintln!("Could not show Quick Entry: {error}");
        }
    })
}

fn show(app: &AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(WINDOW) else {
        return Ok(());
    };
    let store = app.state::<State>();
    let mut session = store.session.lock().expect("Quick Entry session");
    let first_open = session.is_none();
    let was_hidden = !window.is_visible()?;
    if first_open {
        let previous = NSWorkspace::sharedWorkspace().frontmostApplication();
        // The Tauri window owns the NSWindow. The observer only keeps a weak reference.
        unsafe { pacery_focus_entry_on_activation(window.ns_window()?) };
        window.show()?;
        *session = Some(Session { previous });
    } else if was_hidden {
        window.show()?;
    }
    window.set_focus()?;
    if first_open || was_hidden {
        window.emit_to(WINDOW, "quick-entry-shown", ())?;
    }
    Ok(())
}

fn finish(app: &AppHandle, restore_focus: bool) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(WINDOW) else {
        return Ok(());
    };
    let store = app.state::<State>();
    let mut session = store.session.lock().expect("Quick Entry session");
    let restore_focus = restore_focus && window.is_focused()?;
    window.hide()?;
    if let Ok(reference) = window.ns_window() {
        unsafe { pacery_resize_entry_window(reference, COLLAPSED_HEIGHT) };
    }
    if let Some(Session { previous }) = session.take().filter(|_| restore_focus) {
        let current = NSRunningApplication::currentApplication();
        match previous {
            Some(previous) if !previous.isEqual(Some(&current)) && !previous.isTerminated() => {
                let mtm =
                    MainThreadMarker::new().expect("AppKit focus must run on the main thread");
                let app = NSApplication::sharedApplication(mtm);
                if app.respondsToSelector(sel!(yieldActivationToApplication:)) {
                    app.yieldActivationToApplication(&previous);
                    previous.activateFromApplication_options(
                        &current,
                        NSApplicationActivationOptions::empty(),
                    );
                } else {
                    #[allow(deprecated)]
                    previous.activateWithOptions(
                        NSApplicationActivationOptions::ActivateIgnoringOtherApps,
                    );
                }
            }
            _ => {
                if let Some(main) = app.get_webview_window("main")
                    && main.is_visible()?
                    && !main.is_minimized()?
                {
                    main.set_focus()?;
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn check_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == WINDOW {
        Ok(())
    } else {
        Err("Quick Entry is only available from its capture window.".into())
    }
}

#[tauri::command]
pub(crate) fn open_quick_entry(app: AppHandle) -> Result<(), String> {
    open(&app).map_err(|_| "Quick Entry couldn’t open.".into())
}

#[tauri::command]
pub(crate) fn set_quick_entry_expanded(
    window: WebviewWindow,
    expanded: bool,
    viewport_width: f64,
) -> Result<(), String> {
    check_window(&window)?;
    let zoom = (WIDTH / viewport_width.max(1.0)).clamp(1.0, 2.0);
    let height = if expanded {
        EXPANDED_HEIGHT * zoom
    } else {
        COLLAPSED_HEIGHT
    };
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            if target.is_visible().unwrap_or(false)
                && let Ok(reference) = target.ns_window()
            {
                unsafe { pacery_resize_entry_window(reference, height) };
            }
        })
        .map_err(|_| "Couldn’t resize Quick Entry.".into())
}

#[tauri::command]
pub(crate) async fn finish_quick_entry(
    window: WebviewWindow,
    restore_focus: bool,
) -> Result<(), String> {
    check_window(&window)?;
    let app = window.app_handle().clone();
    let handle = app.clone();
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let _ = send.send(finish(&handle, restore_focus));
    })
    .map_err(|_| "Quick Entry couldn’t close.")?;
    tauri::async_runtime::spawn_blocking(move || receive.recv())
        .await
        .map_err(|_| "Quick Entry couldn’t close.")?
        .map_err(|_| "Quick Entry couldn’t close.")?
        .map_err(|_| "Quick Entry couldn’t close.".into())
}

#[tauri::command]
pub(crate) fn quick_entry_shortcut(state: tauri::State<'_, State>) -> ShortcutStatus {
    state
        .shortcut
        .lock()
        .expect("Quick Entry shortcut")
        .status()
}

fn parse_shortcut(accelerator: &str) -> Result<Shortcut, String> {
    let invalid = "Use the form Control+Shift+Space with a letter, number, Space, or F1–F12.";
    let mut parts = accelerator.split('+').map(str::trim);
    let key = parts.next_back().ok_or(invalid)?.to_ascii_uppercase();
    let key = match key.as_bytes() {
        [letter @ (b'A'..=b'Z' | b'0'..=b'9')] => *letter,
        b"SPACE" => b' ',
        [b'F', ..] => key[1..]
            .parse()
            .ok()
            .filter(|key| (1..=12).contains(key))
            .ok_or(invalid)?,
        _ => return Err(invalid.into()),
    };
    let mut modifiers = 0;
    for part in parts {
        let flag = match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => 1,
            "alt" | "option" => 2,
            "cmd" | "command" => 4,
            "shift" => 8,
            _ => return Err(invalid.into()),
        };
        if modifiers & flag != 0 {
            return Err(invalid.into());
        }
        modifiers |= flag;
    }
    if modifiers & 7 == 0 {
        return Err("Include Control, Option, or Command in the shortcut.".into());
    }
    Ok(Shortcut { key, modifiers })
}

fn save_shortcut(path: &Path, value: &str) -> io::Result<()> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut temporary = NamedTempFile::new_in(parent)?;
    temporary.write_all(value.as_bytes())?;
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[tauri::command]
pub(crate) fn change_quick_entry_shortcut(
    state: tauri::State<'_, State>,
    accelerator: String,
) -> Result<ShortcutStatus, String> {
    let accelerator = accelerator.trim();
    let next = parse_shortcut(accelerator)?;
    let mut current = state
        .shortcut
        .lock()
        .map_err(|_| "Shortcut settings are unavailable.")?;
    if current
        .current
        .as_ref()
        .is_some_and(|registered| registered.shortcut == next)
    {
        return Ok(current.status());
    }
    let main = MainThreadMarker::new().ok_or("Couldn’t register the shortcut.")?;
    let registration = current.register(next, main).ok_or(
        "That shortcut is unavailable. Choose another or open Quick Entry from the File menu.",
    )?;
    if save_shortcut(&state.settings_path, accelerator).is_err() {
        registration.unregister(main);
        return Err("Couldn’t save the shortcut. Try again.".into());
    }
    if let Some(previous) = current.current.replace(registration) {
        previous.unregister(main);
    }
    current.accelerator = accelerator.to_owned();
    Ok(current.status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_shortcuts_and_persists_only_the_saved_value() {
        assert!(parse_shortcut(DEFAULT).is_ok());
        assert!(parse_shortcut("Control+Alt+E").is_ok());
        assert!(parse_shortcut("Space").is_err());
        assert!(parse_shortcut("Shift+Space").is_err());
        assert!(parse_shortcut("Control+NotAKey").is_err());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shortcut");
        save_shortcut(&path, DEFAULT).unwrap();
        save_shortcut(&path, "Control+Alt+E").unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "Control+Alt+E");
    }
}
